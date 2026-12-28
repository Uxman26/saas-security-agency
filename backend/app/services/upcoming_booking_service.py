"""Upcoming bookings: client work recorded before the rota for it exists.

A booking asks for a number of officers, some of whom may already be named. Each one is a
slot. Adding a booking to a rota writes one planner shift per slot — on the named officer's
row, or on the rota's "Open shifts" row when nobody is named — and stamps it with the slot
(``bookingSlot``). Whether a booking is on a rota is always read back from those stamps, so
it cannot disagree with the rotas, and a slot that is already on one is never added twice.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Iterable, Optional

from fastapi import HTTPException
from sqlalchemy.orm import Session, joinedload

from app.models import Assignment, Client, Guard, RotaPlan, Site, UpcomingBooking
from app.schemas import (
    UpcomingBookingConflict,
    UpcomingBookingCreate,
    UpcomingBookingGuard,
    UpcomingBookingImport,
    UpcomingBookingImportResult,
    UpcomingBookingResponse,
    UpcomingBookingUpdate,
)
from app.services import audit_service, shift_audit_service
from app.services.company_service import get_company_by_user_id
from app.services.rota_service import infer_shift_type_from_start
from app.services.staff_request_service import OPEN_EMP, OPEN_EMP_ID, SHIFT_COLOR

_AVATAR_COLORS = ("#f59e0b", "#3b82f6", "#10b981", "#8b5cf6", "#ef4444", "#14b8a6")


# --- reading bookings and the rotas they are on ----------------------------------------


@dataclass
class _SlotPlace:
    plan_id: int
    plan_name: str
    emp_id: str


def _guard_ids(b: UpcomingBooking) -> list[int]:
    try:
        raw = json.loads(b.guard_ids or "[]")
    except (json.JSONDecodeError, TypeError):
        return []
    return [int(g) for g in raw if isinstance(g, int)] if isinstance(raw, list) else []


def _name(b: UpcomingBooking) -> str:
    """What to call a booking in a message: its shift notes are optional."""
    return b.title or (b.site.name if b.site else "") or "Booking"


def _slot_key(booking_id: int, n: int) -> str:
    return f"{booking_id}:{n}"


def _planner(plan: RotaPlan) -> dict:
    try:
        data = json.loads(plan.planner_data or "{}")
    except (json.JSONDecodeError, TypeError):
        return {}
    return data if isinstance(data, dict) else {}


def _iter_shifts(data: dict):
    for emp_id, by_d in (data.get("shifts") or {}).items():
        for dk, blocks in (by_d or {}).items():
            for sh in blocks or []:
                if isinstance(sh, dict):
                    yield str(emp_id), str(dk)[:10], sh


def _slots_on_rotas(db: Session, company_id: int) -> dict[str, _SlotPlace]:
    plans = (
        db.query(RotaPlan)
        .filter(
            RotaPlan.company_id == company_id,
            RotaPlan.deleted_at.is_(None),
            RotaPlan.planner_data.contains('"bookingSlot"'),
        )
        .all()
    )
    out: dict[str, _SlotPlace] = {}
    for plan in plans:
        for emp_id, _dk, sh in _iter_shifts(_planner(plan)):
            slot = sh.get("bookingSlot")
            if slot:
                out.setdefault(str(slot), _SlotPlace(plan.id, plan.name, emp_id))
    return out


def _guard_map(db: Session, company_id: int) -> dict[int, Guard]:
    return {g.id: g for g in db.query(Guard).filter(Guard.company_id == company_id).all()}


def _to_response(
    b: UpcomingBooking, placed: dict[str, _SlotPlace], guards: dict[int, Guard]
) -> UpcomingBookingResponse:
    named = _guard_ids(b)
    on_rota = 0
    allocated: list[UpcomingBookingGuard] = []
    rotas: dict[int, str] = {}
    for n in range(b.officers_required):
        place = placed.get(_slot_key(b.id, n))
        gid: Optional[int] = named[n] if n < len(named) else None
        if place:
            on_rota += 1
            rotas[place.plan_id] = place.plan_name
            # Once on a rota the rota decides who is working it.
            gid = int(place.emp_id) if place.emp_id.isdigit() else None
        if gid is not None and gid in guards:
            allocated.append(UpcomingBookingGuard(id=gid, name=guards[gid].full_name))
    if b.cancelled_at:
        status = "cancelled"
    elif on_rota >= b.officers_required:
        status = "added"
    elif on_rota:
        status = "partial"
    else:
        status = "pending"
    if len(allocated) >= b.officers_required:
        allocation = "allocated"
    else:
        allocation = "partial" if allocated else "unallocated"
    return UpcomingBookingResponse(
        id=b.id,
        client_id=b.client_id,
        client_name=b.client.name if b.client else "",
        site_id=b.site_id,
        site_name=b.site.name if b.site else "",
        title=b.title,
        date=b.date,
        shift_start=b.shift_start,
        shift_end=b.shift_end,
        officers_required=b.officers_required,
        role=b.role,
        break_minutes=b.break_minutes or 0,
        notes=b.notes,
        client_reference=b.client_reference,
        guard_ids=[g for g in named if g in guards],
        guards=allocated,
        officers_on_rota=on_rota,
        status=status,
        allocation=allocation,
        rotas=[{"id": i, "name": n} for i, n in rotas.items()],
        created_at=b.created_at,
    )


def list_bookings(
    db: Session, user_id: int, start: Optional[date] = None, end: Optional[date] = None
) -> list[UpcomingBookingResponse]:
    company = get_company_by_user_id(db, user_id)
    q = (
        db.query(UpcomingBooking)
        .options(joinedload(UpcomingBooking.client), joinedload(UpcomingBooking.site))
        .filter(UpcomingBooking.company_id == company.id)
    )
    if start:
        q = q.filter(UpcomingBooking.date >= start)
    if end:
        q = q.filter(UpcomingBooking.date <= end)
    rows = q.order_by(UpcomingBooking.date, UpcomingBooking.shift_start, UpcomingBooking.id).all()
    if not rows:
        return []
    placed = _slots_on_rotas(db, company.id)
    guards = _guard_map(db, company.id)
    return [_to_response(b, placed, guards) for b in rows]


def _get(db: Session, company_id: int, booking_id: int) -> UpcomingBooking:
    b = (
        db.query(UpcomingBooking)
        .filter(UpcomingBooking.id == booking_id, UpcomingBooking.company_id == company_id)
        .first()
    )
    if not b:
        raise HTTPException(status_code=404, detail="Booking not found")
    return b


def _one(db: Session, b: UpcomingBooking) -> UpcomingBookingResponse:
    return _to_response(b, _slots_on_rotas(db, b.company_id), _guard_map(db, b.company_id))


# --- clashes ---------------------------------------------------------------------------


@dataclass
class _Busy:
    """One stretch of work someone already has."""

    guard_id: int
    start: datetime
    end: datetime
    what: str
    booking_id: Optional[int] = None


def _window(day: date, start: str, end: str) -> Optional[tuple[datetime, datetime]]:
    """A shift's real start and end. An end at or before the start is the next day."""
    try:
        sh, sm = (int(x) for x in str(start).split(":")[:2])
        eh, em = (int(x) for x in str(end).split(":")[:2])
    except ValueError:
        return None
    base = datetime(day.year, day.month, day.day)
    a = base + timedelta(hours=sh, minutes=sm)
    z = base + timedelta(hours=eh, minutes=em)
    return a, z if z > a else z + timedelta(days=1)


def _booked_work(
    db: Session, company_id: int, guard_ids: set[int], dates: Iterable[date], skip_bookings: set[int]
) -> list[_Busy]:
    """Everything these officers already have around these dates.

    Rotas (draft or published), one-off assignments, and other bookings that name them.
    Shifts and bookings belonging to ``skip_bookings`` are left out.
    """
    days = list(dates)
    if not guard_ids or not days:
        return []
    lo, hi = min(days) - timedelta(days=1), max(days) + timedelta(days=1)
    out: list[_Busy] = []

    def _add(gid: int, day: date, start, end, what: str, booking_id: Optional[int] = None) -> None:
        w = _window(day, start or "", end or "")
        if w:
            out.append(_Busy(gid, w[0], w[1], f"{what} ({start}–{end})", booking_id))

    plans = (
        db.query(RotaPlan)
        .filter(
            RotaPlan.company_id == company_id,
            RotaPlan.deleted_at.is_(None),
            RotaPlan.start_date <= hi,
            RotaPlan.end_date >= lo,
        )
        .all()
    )
    placed: set[str] = set()
    for plan in plans:
        for emp_id, dk, sh in _iter_shifts(_planner(plan)):
            slot = str(sh.get("bookingSlot") or "")
            if slot:
                placed.add(slot)
                if slot.split(":")[0].isdigit() and int(slot.split(":")[0]) in skip_bookings:
                    continue
            if not emp_id.isdigit() or int(emp_id) not in guard_ids:
                continue
            try:
                day = date.fromisoformat(dk)
            except ValueError:
                continue
            if lo <= day <= hi:
                _add(int(emp_id), day, sh.get("start"), sh.get("end"), f"{sh.get('site') or 'a shift'} on rota “{plan.name}”")

    # Published rota shifts are assignments too, and were counted from their rota above.
    singles = (
        db.query(Assignment)
        .options(joinedload(Assignment.site))
        .filter(
            Assignment.guard_id.in_(guard_ids),
            Assignment.rota_plan_id.is_(None),
            Assignment.date >= lo,
            Assignment.date <= hi,
        )
        .all()
    )
    for a in singles:
        _add(a.guard_id, a.date, a.shift_start, a.shift_end, f"{a.site.name if a.site else 'a shift'}")

    others = (
        db.query(UpcomingBooking)
        .filter(
            UpcomingBooking.company_id == company_id,
            UpcomingBooking.cancelled_at.is_(None),
            UpcomingBooking.date >= lo,
            UpcomingBooking.date <= hi,
        )
        .all()
    )
    for b in others:
        if b.id in skip_bookings:
            continue
        for n, gid in enumerate(_guard_ids(b)[: b.officers_required]):
            if gid in guard_ids and _slot_key(b.id, n) not in placed:
                _add(gid, b.date, b.shift_start, b.shift_end, f"booking “{_name(b)}”", b.id)
    return out


def _clash(busy: list[_Busy], gid: int, window: Optional[tuple[datetime, datetime]]) -> Optional[_Busy]:
    if not window:
        return None
    return next((x for x in busy if x.guard_id == gid and x.start < window[1] and window[0] < x.end), None)


def _conflict(gid: int, guards: dict[int, Guard], title: str, day: date, with_: _Busy, booking_id=None):
    return UpcomingBookingConflict(
        booking_id=booking_id,
        title=title,
        date=day,
        guard_id=gid,
        guard_name=guards[gid].full_name if gid in guards else "",
        clashes_with=with_.what,
    )


def _raise_conflicts(conflicts: list[UpcomingBookingConflict]) -> None:
    raise HTTPException(
        status_code=409,
        detail={
            "code": "booking_conflicts",
            "message": "Some officers are already booked at that time.",
            "conflicts": [c.model_dump(mode="json") for c in conflicts],
        },
    )


# --- creating and changing -------------------------------------------------------------


def _check_place(db: Session, company_id: int, client_id: Optional[int], site_id: Optional[int]) -> None:
    """Client and site are both optional; whichever is given must be live and belong together."""
    if client_id is not None:
        client = db.query(Client).filter(Client.id == client_id, Client.company_id == company_id).first()
        if not client:
            raise HTTPException(status_code=404, detail="Client not found")
        if client.deleted_at is not None:
            raise HTTPException(
                status_code=409, detail=f"“{client.name}” is archived. Restore it before booking work."
            )
    if site_id is None:
        return
    site = db.query(Site).filter(Site.id == site_id, Site.company_id == company_id).first()
    if not site:
        raise HTTPException(status_code=404, detail="Site not found")
    if site.deleted_at is not None:
        raise HTTPException(status_code=409, detail=f"“{site.name}” is archived. Restore it before booking work.")
    if client_id is not None and site.client_id and site.client_id != client_id:
        raise HTTPException(status_code=400, detail=f"“{site.name}” belongs to a different client.")


def _check_shift(start: str, end: str, break_minutes: int) -> None:
    w = _window(date(2000, 1, 1), start, end)
    if start == end or not w:
        raise HTTPException(status_code=400, detail="The shift must finish at a different time from when it starts.")
    if timedelta(minutes=break_minutes) >= w[1] - w[0]:
        raise HTTPException(status_code=400, detail="The break must be shorter than the shift.")


def _check_guards(guards: dict[int, Guard], ids: list[int], officers: int, keep: Iterable[int] = ()) -> None:
    if len(set(ids)) != len(ids):
        raise HTTPException(status_code=400, detail="The same officer is allocated twice.")
    if len(ids) > officers:
        raise HTTPException(status_code=400, detail="More officers are allocated than the booking needs.")
    for gid in ids:
        g = guards.get(gid)
        if not g:
            raise HTTPException(status_code=404, detail="Staff member not found")
        if g.deleted_at is not None and gid not in keep:
            raise HTTPException(status_code=409, detail=f"“{g.full_name}” is archived. Restore them before booking work.")


def _check_future(day: date) -> None:
    # A day's grace: the server runs on UTC and a company behind it is still on "yesterday".
    if day < datetime.now(timezone.utc).date() - timedelta(days=1):
        raise HTTPException(status_code=400, detail="Bookings are for today or a future date.")


def create_bookings(db: Session, user_id: int, data: UpcomingBookingCreate) -> list[UpcomingBookingResponse]:
    company = get_company_by_user_id(db, user_id)
    _check_place(db, company.id, data.client_id, data.site_id)
    _check_shift(data.shift_start, data.shift_end, data.break_minutes)
    dates = sorted(set(data.dates))
    for day in dates:
        _check_future(day)
    guards = _guard_map(db, company.id)
    _check_guards(guards, data.guard_ids, data.officers_required)
    if not data.allow_conflicts and data.guard_ids:
        busy = _booked_work(db, company.id, set(data.guard_ids), dates, set())
        conflicts = []
        for day in dates:
            for gid in data.guard_ids:
                hit = _clash(busy, gid, _window(day, data.shift_start, data.shift_end))
                if hit:
                    conflicts.append(_conflict(gid, guards, data.title or "Booking", day, hit))
        if conflicts:
            _raise_conflicts(conflicts)
    rows = [
        UpcomingBooking(
            company_id=company.id,
            client_id=data.client_id,
            site_id=data.site_id,
            title=data.title,
            date=day,
            shift_start=data.shift_start,
            shift_end=data.shift_end,
            officers_required=data.officers_required,
            role=data.role or None,
            break_minutes=data.break_minutes,
            notes=data.notes or None,
            client_reference=data.client_reference or None,
            guard_ids=json.dumps(data.guard_ids),
            created_by_user_id=user_id,
        )
        for day in dates
    ]
    db.add_all(rows)
    db.flush()
    for b in rows:
        _log(db, user_id, b, "create")
    db.commit()
    placed = _slots_on_rotas(db, company.id)
    return [_to_response(b, placed, guards) for b in rows]


def _log(db: Session, user_id: int, b: UpcomingBooking, action: str, **meta) -> None:
    audit_service.log_action(
        db,
        company_id=b.company_id,
        user_id=user_id,
        action=action,
        entity_type="upcoming_booking",
        entity_id=b.id,
        meta={"title": _name(b), "date": b.date.isoformat(), **meta},
    )


def _require_off_rota(db: Session, b: UpcomingBooking, verb: str) -> None:
    current = _one(db, b)
    if current.officers_on_rota:
        names = ", ".join(f"“{r.name}”" for r in current.rotas)
        raise HTTPException(
            status_code=409,
            detail=f"This booking is already on {names}. Remove its shifts from the rota before you {verb} it.",
        )


def update_booking(
    db: Session, user_id: int, booking_id: int, data: UpcomingBookingUpdate
) -> UpcomingBookingResponse:
    company = get_company_by_user_id(db, user_id)
    b = _get(db, company.id, booking_id)
    if b.cancelled_at:
        raise HTTPException(status_code=409, detail="This booking is cancelled. Reopen it before you change it.")
    _require_off_rota(db, b, "change")
    _check_place(db, company.id, data.client_id, data.site_id)
    _check_shift(data.shift_start, data.shift_end, data.break_minutes)
    if data.date != b.date:
        _check_future(data.date)
    guards = _guard_map(db, company.id)
    _check_guards(guards, data.guard_ids, data.officers_required, keep=_guard_ids(b))
    if not data.allow_conflicts and data.guard_ids:
        busy = _booked_work(db, company.id, set(data.guard_ids), [data.date], {b.id})
        window = _window(data.date, data.shift_start, data.shift_end)
        hits = [(gid, _clash(busy, gid, window)) for gid in data.guard_ids]
        conflicts = [_conflict(gid, guards, data.title or "Booking", data.date, hit, b.id) for gid, hit in hits if hit]
        if conflicts:
            _raise_conflicts(conflicts)
    b.client_id = data.client_id
    b.site_id = data.site_id
    b.title = data.title
    b.date = data.date
    b.shift_start = data.shift_start
    b.shift_end = data.shift_end
    b.officers_required = data.officers_required
    b.role = data.role or None
    b.break_minutes = data.break_minutes
    b.notes = data.notes or None
    b.client_reference = data.client_reference or None
    b.guard_ids = json.dumps(data.guard_ids)
    _log(db, user_id, b, "update")
    db.commit()
    db.refresh(b)
    return _one(db, b)


def cancel_booking(db: Session, user_id: int, booking_id: int) -> UpcomingBookingResponse:
    company = get_company_by_user_id(db, user_id)
    b = _get(db, company.id, booking_id)
    if not b.cancelled_at:
        _require_off_rota(db, b, "cancel")
        b.cancelled_at = datetime.now(timezone.utc)
        _log(db, user_id, b, "cancel")
        db.commit()
        db.refresh(b)
    return _one(db, b)


def reopen_booking(db: Session, user_id: int, booking_id: int) -> UpcomingBookingResponse:
    company = get_company_by_user_id(db, user_id)
    b = _get(db, company.id, booking_id)
    if b.cancelled_at:
        b.cancelled_at = None
        _log(db, user_id, b, "reopen")
        db.commit()
        db.refresh(b)
    return _one(db, b)


def delete_booking(db: Session, user_id: int, booking_id: int) -> None:
    company = get_company_by_user_id(db, user_id)
    b = _get(db, company.id, booking_id)
    # A booking already on a rota can still go: its shifts stay on the rota as ordinary
    # shifts. Their bookingSlot stamps only ever match this booking's id, which is never
    # reused, so they are harmless once it is gone.
    _log(db, user_id, b, "delete")
    db.delete(b)
    db.commit()


# --- adding to a rota ------------------------------------------------------------------


def fill_shift_types(planner: dict) -> bool:
    """Give booking shifts added before the type was set one from their start time."""
    changed = False
    for _emp, _dk, sh in _iter_shifts(planner):
        if sh.get("bookingSlot") and not sh.get("shiftType") and sh.get("start"):
            sh["shiftType"] = infer_shift_type_from_start(sh["start"])
            changed = True
    return changed


def clear_booking_text(db: Session, company_id: int, planner: dict) -> bool:
    """Blank the booking's own wording on shifts that were added before it stopped being copied.

    Only text that is still exactly what was copied goes; anything typed on the shift stays.
    """
    blocks = [sh for _emp, _dk, sh in _iter_shifts(planner) if sh.get("bookingSlot") and (sh.get("notes") or sh.get("label"))]
    ids = {int(n) for n in (str(sh["bookingSlot"]).split(":")[0] for sh in blocks) if n.isdigit()}
    if not ids:
        return False
    rows = db.query(UpcomingBooking).filter(UpcomingBooking.company_id == company_id, UpcomingBooking.id.in_(ids)).all()
    by_id = {str(b.id): b for b in rows}
    changed = False
    for sh in blocks:
        b = by_id.get(str(sh["bookingSlot"]).split(":")[0])
        if not b:
            continue
        head = " · ".join(
            x for x in (b.title, b.role, f"Ref {b.client_reference}" if b.client_reference else "") if x
        )
        if sh.get("notes") and sh["notes"] == (f"{head}\n{b.notes}" if b.notes else head)[:500]:
            sh["notes"] = ""
            changed = True
        if sh.get("label") and sh["label"] == (b.title or "")[:20]:
            sh["label"] = ""
            changed = True
    return changed


def import_to_rota(db: Session, user_id: int, data: UpcomingBookingImport) -> UpcomingBookingImportResult:
    """Put the chosen bookings on a rota as unpublished shifts.

    When an officer already has work at that time nothing is changed and the clashes are
    returned, until the caller says what to do with them: ``vacant`` adds the shift with
    nobody on it, ``skip`` leaves that officer's place on the booking.
    """
    from app.services.rota_plan_service import _block_portal_roles, _employee_profile_rate, _load_rate_lookups
    from app.services.rate_service import profile_pay_type

    _block_portal_roles(db, user_id)
    company = get_company_by_user_id(db, user_id)
    # Locked so two people adding the same booking at once cannot both find it free.
    bookings = (
        db.query(UpcomingBooking)
        .filter(UpcomingBooking.company_id == company.id, UpcomingBooking.id.in_(set(data.booking_ids)))
        .order_by(UpcomingBooking.date, UpcomingBooking.shift_start, UpcomingBooking.id)
        .with_for_update()
        .all()
    )
    if len(bookings) != len(set(data.booking_ids)):
        raise HTTPException(status_code=404, detail="A booking no longer exists. Refresh and try again.")
    plan = (
        db.query(RotaPlan)
        .filter(RotaPlan.id == data.rota_plan_id, RotaPlan.company_id == company.id, RotaPlan.deleted_at.is_(None))
        .populate_existing()
        .with_for_update()
        .first()
    )
    if not plan:
        raise HTTPException(status_code=404, detail="Rota not found")

    planner = _planner(plan)
    days = [str(d)[:10] for d in planner.get("days") or []] or [
        (plan.start_date + timedelta(days=i)).isoformat() for i in range(max(1, plan.day_count))
    ]
    # A booking after the rota's last day (the rota dialog offers a month ahead) extends the
    # rota's days up to it, as "Add days" would. Earlier dates, or a gap past 90 days, are refused.
    last_day = date.fromisoformat(days[-1])
    first_day = date.fromisoformat(days[0])
    for b in bookings:
        if b.date.isoformat() in days or b.date <= last_day:
            continue
        if (b.date - first_day).days + 1 > 90:
            continue
        d = last_day + timedelta(days=1)
        while d <= b.date:
            days.append(d.isoformat())
            d += timedelta(days=1)
        last_day = b.date
    for b in bookings:
        if b.cancelled_at:
            raise HTTPException(status_code=409, detail=f"“{_name(b)}” is cancelled.")
        if b.date.isoformat() not in days:
            raise HTTPException(
                status_code=400, detail=f"“{_name(b)}” on {b.date.isoformat()} is outside this rota’s dates."
            )
        if b.site_id is None:
            raise HTTPException(
                status_code=400, detail=f"“{_name(b)}” has no site yet. Edit the booking and pick a site first."
            )
        if b.site is None or b.site.deleted_at is not None:
            raise HTTPException(status_code=409, detail=f"The site for “{_name(b)}” is archived. Restore it first.")

    placed = _slots_on_rotas(db, company.id)
    guards_by_id, rates_by_guard = _load_rate_lookups(db, company.id)
    ids = {b.id for b in bookings}
    named = {g for b in bookings for g in _guard_ids(b)}
    busy = _booked_work(db, company.id, named, [b.date for b in bookings], ids)

    conflicts: list[UpcomingBookingConflict] = []
    work: list[tuple[UpcomingBooking, int, Optional[int]]] = []
    left = 0
    for b in bookings:
        officers = _guard_ids(b)
        window = _window(b.date, b.shift_start, b.shift_end)
        for n in range(b.officers_required):
            slot = _slot_key(b.id, n)
            place = placed.get(slot)
            if place:
                # Already on a rota: nothing to add, but that officer is taken for it.
                if window and place.emp_id.isdigit():
                    busy.append(_Busy(int(place.emp_id), *window, f"booking “{_name(b)}”", b.id))
                continue
            gid = officers[n] if n < len(officers) else None
            guard = guards_by_id.get(gid) if gid is not None else None
            if guard is None or guard.deleted_at is not None:
                work.append((b, n, None))
                continue
            hit = _clash(busy, gid, window)
            if hit:
                conflicts.append(_conflict(gid, guards_by_id, _name(b), b.date, hit, b.id))
                if data.on_conflict == "skip":
                    left += 1
                    continue
                work.append((b, n, None))
                continue
            if window:
                busy.append(_Busy(gid, *window, f"booking “{_name(b)}”", b.id))
            work.append((b, n, gid))
    if conflicts and data.on_conflict is None:
        db.rollback()
        _raise_conflicts(conflicts)
    if not work:
        db.rollback()
        if left:
            return UpcomingBookingImportResult(added=0, vacant=0, left_on_booking=left)
        raise HTTPException(status_code=409, detail="These bookings are already on a rota.")

    before = plan.planner_data
    employees = [e for e in planner.get("employees") or [] if isinstance(e, dict)]
    have = {str(e.get("id")) for e in employees}
    shifts = planner.get("shifts") if isinstance(planner.get("shifts"), dict) else {}
    vacant = 0
    for b, n, gid in work:
        emp_id = OPEN_EMP_ID if gid is None else str(gid)
        if emp_id not in have:
            have.add(emp_id)
            if gid is None:
                employees.append(dict(OPEN_EMP))
            else:
                g = guards_by_id[gid]
                employees.append(
                    {
                        "id": emp_id,
                        "name": g.full_name,
                        "role": g.job_title or "Staff",
                        "avatarColor": _AVATAR_COLORS[gid % len(_AVATAR_COLORS)],
                    }
                )
        block = {
            "start": b.shift_start,
            "end": b.shift_end,
            "site": b.site.name,
            # The booking's notes stay on the booking; the shift starts with none of its own.
            "notes": "",
            "breakH": (b.break_minutes or 0) // 60,
            "breakM": (b.break_minutes or 0) % 60,
            "color": b.site.color or SHIFT_COLOR,
            "label": "",
            # As the shift form does; it can be changed on the shift.
            "shiftType": infer_shift_type_from_start(b.shift_start),
            "bookingSlot": _slot_key(b.id, n),
            "awaitingPublish": True,
        }
        if gid is None:
            vacant += 1
        else:
            pay_type = profile_pay_type(guards_by_id[gid])
            rate = _employee_profile_rate(
                db,
                company.id,
                gid,
                b.date,
                guards_by_id=guards_by_id,
                rates_by_guard=rates_by_guard,
                pay_type=pay_type,
            )
            block["payType"] = pay_type
            if rate is not None:
                block["shiftRate"] = rate
        by_day = shifts.setdefault(emp_id, {})
        by_day.setdefault(b.date.isoformat(), []).append(block)
    planner["employees"] = employees
    planner["shifts"] = shifts
    planner["days"] = days
    plan.planner_data = json.dumps(planner)
    if len(days) != plan.day_count:
        plan.start_date = date.fromisoformat(days[0])
        plan.day_count = len(days)
        plan.end_date = date.fromisoformat(days[-1])
    shift_audit_service.log_planner_change(
        db,
        company_id=company.id,
        user_id=user_id,
        plan=plan,
        old_planner_json=before,
        new_planner_json=plan.planner_data,
        created_action="shift_added_to_rota",
    )
    for b in bookings:
        _log(db, user_id, b, "add_to_rota", rota=plan.name)
    db.commit()
    return UpcomingBookingImportResult(added=len(work), vacant=vacant, left_on_booking=left)
