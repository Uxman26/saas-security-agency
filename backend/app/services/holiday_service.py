"""Holidays: the company-wide view of annual leave, embargoes, accrual and TOIL.

Leave itself is still an ``AbsenceRecord`` (kind ``annual_leave``, or ``toil`` when time
off in lieu is taken), so the employee's Absence tab and this page always agree. What
this module adds:

* an overview of every employee's allowance, used, pending and remaining for their own
  leave year, shown in days or hours per their ``entitlement_unit``;
* embargoes, date ranges where leave is barred or capped at N staff a day;
* optional accrual, where allowance builds up pro rata through the leave year;
* TOIL earned (``ToilEntry``) against TOIL taken.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta
from typing import Optional

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.services.timezone_service import today_in_zone as _today_in_zone
from app.models import AbsenceRecord, Guard, LeaveEmbargo, LeaveSettings, ToilEntry
from app.services import absence_service, audit_service
from app.services.company_service import get_company_by_user_id

#: Absence kinds that count as someone being "off" for embargo head-counts.
LEAVE_KINDS = ("annual_leave", "toil")


def _r(x: float) -> float:
    return round(float(x or 0), 2)


# --- settings -------------------------------------------------------------------------


def get_settings_row(db: Session, company_id: int) -> LeaveSettings:
    row = db.query(LeaveSettings).filter(LeaveSettings.company_id == company_id).first()
    if row is None:
        row = LeaveSettings(company_id=company_id, accrual_enabled=False)
        db.add(row)
        db.flush()
    return row


def get_settings(db: Session, user_id: int) -> dict:
    company = get_company_by_user_id(db, user_id)
    row = get_settings_row(db, company.id)
    db.commit()
    return {"accrual_enabled": bool(row.accrual_enabled)}


def update_settings(db: Session, user_id: int, data: dict) -> dict:
    company = get_company_by_user_id(db, user_id)
    row = get_settings_row(db, company.id)
    if data.get("accrual_enabled") is not None:
        row.accrual_enabled = bool(data["accrual_enabled"])
    db.commit()
    return {"accrual_enabled": bool(row.accrual_enabled)}


# --- overview -------------------------------------------------------------------------


def _active_guards(db: Session, company_id: int, on: date) -> list[Guard]:
    rows = db.query(Guard).filter(Guard.company_id == company_id).order_by(Guard.full_name).all()
    # A leaver still shows in the year they left, so their final balance can be settled.
    return [
        g
        for g in rows
        if not g.termination_date or g.termination_date >= absence_service.leave_year_bounds(g, on)[0]
    ]


def _unit(guard: Guard) -> str:
    return "hours" if (guard.entitlement_unit or "").lower() == "hours" else "days"


def accrued_hours(entitlement: float, start: date, end: date, on: date) -> float:
    """Pro-rata share of the year's entitlement earned by ``on``, inclusive."""
    total = (end - start).days + 1
    elapsed = (min(max(on, start), end) - start).days + 1
    if total <= 0:
        return entitlement
    return entitlement * elapsed / total


def overview(db: Session, user_id: int, on: Optional[date] = None) -> dict:
    company = get_company_by_user_id(db, user_id)
    on = on or _today_in_zone()
    settings = get_settings_row(db, company.id)
    guards = _active_guards(db, company.id, on)
    if not guards:
        db.commit()
        return {"on": on, "accrual_enabled": bool(settings.accrual_enabled), "staff": [], "pending": []}

    bounds = {g.id: absence_service.leave_year_bounds(g, on) for g in guards}
    lo = min(b[0] for b in bounds.values())
    hi = max(b[1] for b in bounds.values())

    leave = (
        db.query(AbsenceRecord)
        .filter(
            AbsenceRecord.company_id == company.id,
            AbsenceRecord.kind == "annual_leave",
            AbsenceRecord.end_date >= lo,
            AbsenceRecord.start_date <= hi,
        )
        .all()
    )
    by_guard: dict[int, list[AbsenceRecord]] = defaultdict(list)
    for r in leave:
        by_guard[r.guard_id].append(r)

    # TOIL is a running balance, not tied to a leave year.
    toil_earned: dict[int, float] = defaultdict(float)
    for e in db.query(ToilEntry).filter(ToilEntry.company_id == company.id).all():
        toil_earned[e.guard_id] += e.hours or 0
    toil_taken: dict[int, float] = defaultdict(float)
    for r in (
        db.query(AbsenceRecord)
        .filter(
            AbsenceRecord.company_id == company.id,
            AbsenceRecord.kind == "toil",
            AbsenceRecord.status == "approved",
        )
        .all()
    ):
        toil_taken[r.guard_id] += r.hours or 0

    today = _today_in_zone()
    staff = []
    for g in guards:
        start, end = bounds[g.id]
        rows = [r for r in by_guard.get(g.id, []) if r.end_date >= start and r.start_date <= end]
        entitlement = absence_service.entitlement_hours(g)
        accrued = accrued_hours(entitlement, start, end, on) if settings.accrual_enabled else entitlement
        approved = [r for r in rows if r.status == "approved"]
        used = sum(r.hours or 0 for r in approved)
        taken = sum(r.hours or 0 for r in approved if r.start_date <= today)
        pending = sum(r.hours or 0 for r in rows if r.status == "pending")
        staff.append(
            {
                "guard_id": g.id,
                "name": g.full_name,
                "job_title": g.job_title,
                "unit": _unit(g),
                "hours_per_day": _r(absence_service.hours_per_day(g)),
                "year_start": start,
                "year_end": end,
                "entitlement_hours": _r(entitlement),
                "accrued_hours": _r(accrued),
                "used_hours": _r(used),
                "taken_hours": _r(taken),
                "booked_hours": _r(used - taken),
                "pending_hours": _r(pending),
                "remaining_hours": _r(accrued - used),
                "toil_earned_hours": _r(toil_earned.get(g.id, 0)),
                "toil_taken_hours": _r(toil_taken.get(g.id, 0)),
                "toil_balance_hours": _r(toil_earned.get(g.id, 0) - toil_taken.get(g.id, 0)),
            }
        )

    db.commit()
    return {
        "on": on,
        "accrual_enabled": bool(settings.accrual_enabled),
        "staff": staff,
        "pending": pending_requests(db, company.id),
    }


def pending_requests(db: Session, company_id: int) -> list[dict]:
    rows = (
        db.query(AbsenceRecord)
        .filter(
            AbsenceRecord.company_id == company_id,
            AbsenceRecord.kind.in_(LEAVE_KINDS),
            AbsenceRecord.status == "pending",
        )
        .order_by(AbsenceRecord.start_date)
        .all()
    )
    out = []
    for r in rows:
        g = r.guard
        per_day = absence_service.hours_per_day(g) if g else 8.0
        out.append(
            {
                "id": r.id,
                "guard_id": r.guard_id,
                "guard_name": g.full_name if g else None,
                "kind": r.kind,
                "start_date": r.start_date,
                "end_date": r.end_date,
                "hours": _r(r.hours),
                "days": _r((r.hours or 0) / per_day) if per_day else None,
                "unit": _unit(g) if g else "days",
                "notes": r.notes or r.reason,
                "conflicts": check_embargo(db, company_id, r.guard_id, r.start_date, r.end_date, exclude_id=r.id),
            }
        )
    return out


def calendar(db: Session, user_id: int, start: date, end: date) -> dict:
    company = get_company_by_user_id(db, user_id)
    if end < start:
        raise HTTPException(status_code=400, detail="End date cannot be before start date")
    if (end - start).days > 62:
        raise HTTPException(status_code=400, detail="The calendar shows at most two months at a time")
    rows = (
        db.query(AbsenceRecord)
        .filter(
            AbsenceRecord.company_id == company.id,
            AbsenceRecord.kind.in_(LEAVE_KINDS + ("sickness", "other")),
            AbsenceRecord.status.in_(("approved", "pending")),
            AbsenceRecord.end_date >= start,
            AbsenceRecord.start_date <= end,
        )
        .all()
    )
    embargoes = (
        db.query(LeaveEmbargo)
        .filter(
            LeaveEmbargo.company_id == company.id,
            LeaveEmbargo.end_date >= start,
            LeaveEmbargo.start_date <= end,
        )
        .all()
    )
    return {
        "start_date": start,
        "end_date": end,
        "absences": [
            {
                "id": r.id,
                "guard_id": r.guard_id,
                "guard_name": r.guard.full_name if r.guard else None,
                "kind": r.kind,
                "status": r.status,
                "start_date": r.start_date,
                "end_date": r.end_date,
                "hours": _r(r.hours),
            }
            for r in rows
        ],
        "embargoes": [_embargo_out(e) for e in embargoes],
    }


# --- embargoes ------------------------------------------------------------------------


def _embargo_out(e: LeaveEmbargo) -> dict:
    return {
        "id": e.id,
        "name": e.name,
        "start_date": e.start_date,
        "end_date": e.end_date,
        "max_off": e.max_off,
        "notes": e.notes,
    }


def list_embargoes(db: Session, user_id: int) -> list[dict]:
    company = get_company_by_user_id(db, user_id)
    rows = (
        db.query(LeaveEmbargo)
        .filter(LeaveEmbargo.company_id == company.id)
        .order_by(LeaveEmbargo.start_date.desc())
        .all()
    )
    return [_embargo_out(e) for e in rows]


def _apply_embargo(e: LeaveEmbargo, data: dict) -> None:
    name = (data.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Give the embargo a name")
    start, end = data.get("start_date"), data.get("end_date") or data.get("start_date")
    if not start:
        raise HTTPException(status_code=400, detail="Start date is required")
    if end < start:
        raise HTTPException(status_code=400, detail="End date cannot be before start date")
    max_off = data.get("max_off")
    if max_off is not None and int(max_off) < 0:
        raise HTTPException(status_code=400, detail="Maximum staff off cannot be negative")
    e.name = name
    e.start_date = start
    e.end_date = end
    e.max_off = None if max_off is None else int(max_off)
    e.notes = (data.get("notes") or None)


def create_embargo(db: Session, user_id: int, data: dict) -> dict:
    company = get_company_by_user_id(db, user_id)
    e = LeaveEmbargo(company_id=company.id, created_by_user_id=user_id)
    _apply_embargo(e, data)
    db.add(e)
    db.commit()
    db.refresh(e)
    audit_service.log_action(
        db, company_id=company.id, user_id=user_id, action="leave_embargo_created",
        entity_type="leave_embargo", entity_id=e.id, meta={"name": e.name},
    )
    db.commit()
    return _embargo_out(e)


def _embargo(db: Session, company_id: int, embargo_id: int) -> LeaveEmbargo:
    e = (
        db.query(LeaveEmbargo)
        .filter(LeaveEmbargo.id == embargo_id, LeaveEmbargo.company_id == company_id)
        .first()
    )
    if not e:
        raise HTTPException(status_code=404, detail="Embargo not found")
    return e


def update_embargo(db: Session, user_id: int, embargo_id: int, data: dict) -> dict:
    company = get_company_by_user_id(db, user_id)
    e = _embargo(db, company.id, embargo_id)
    _apply_embargo(e, data)
    db.commit()
    return _embargo_out(e)


def delete_embargo(db: Session, user_id: int, embargo_id: int) -> None:
    company = get_company_by_user_id(db, user_id)
    e = _embargo(db, company.id, embargo_id)
    audit_service.log_action(
        db, company_id=company.id, user_id=user_id, action="leave_embargo_deleted",
        entity_type="leave_embargo", entity_id=e.id, meta={"name": e.name},
    )
    db.delete(e)
    db.commit()


def check_embargo(
    db: Session,
    company_id: int,
    guard_id: int,
    start: date,
    end: date,
    exclude_id: Optional[int] = None,
) -> list[dict]:
    """Ways the booking ``start``..``end`` for ``guard_id`` would break an embargo."""
    embargoes = (
        db.query(LeaveEmbargo)
        .filter(
            LeaveEmbargo.company_id == company_id,
            LeaveEmbargo.end_date >= start,
            LeaveEmbargo.start_date <= end,
        )
        .order_by(LeaveEmbargo.start_date)
        .all()
    )
    if not embargoes:
        return []
    conflicts: list[dict] = []
    others = None
    for e in embargoes:
        lo, hi = max(start, e.start_date), min(end, e.end_date)
        if e.max_off is None or e.max_off <= 0:
            conflicts.append(
                {
                    "embargo_id": e.id,
                    "name": e.name,
                    "start_date": lo,
                    "end_date": hi,
                    "message": f"No leave allowed during {e.name}",
                }
            )
            continue
        if others is None:
            q = db.query(AbsenceRecord).filter(
                AbsenceRecord.company_id == company_id,
                AbsenceRecord.kind.in_(LEAVE_KINDS),
                AbsenceRecord.status.in_(("approved", "pending")),
                AbsenceRecord.guard_id != guard_id,
                AbsenceRecord.end_date >= start,
                AbsenceRecord.start_date <= end,
            )
            if exclude_id:
                q = q.filter(AbsenceRecord.id != exclude_id)
            others = q.all()
        full_days = []
        d = lo
        while d <= hi:
            off = {r.guard_id for r in others if r.start_date <= d <= r.end_date}
            if len(off) + 1 > e.max_off:
                full_days.append(d)
            d += timedelta(days=1)
        if full_days:
            conflicts.append(
                {
                    "embargo_id": e.id,
                    "name": e.name,
                    "start_date": full_days[0],
                    "end_date": full_days[-1],
                    "message": (
                        f"{e.name} allows {e.max_off} off a day; already full on "
                        f"{len(full_days)} day{'s' if len(full_days) != 1 else ''}"
                    ),
                }
            )
    return conflicts


def check(db: Session, user_id: int, guard_id: int, start: date, end: date, exclude_id: Optional[int]) -> list[dict]:
    company = get_company_by_user_id(db, user_id)
    return check_embargo(db, company.id, guard_id, start, end or start, exclude_id)


def book(db: Session, user_id: int, data: dict) -> tuple[AbsenceRecord, list[dict]]:
    """Book leave or TOIL, refusing an embargo clash unless ``override`` is set."""
    company = get_company_by_user_id(db, user_id)
    kind = absence_service.normalize_kind(data.get("kind") or "annual_leave")
    if kind not in LEAVE_KINDS:
        raise HTTPException(status_code=400, detail="Holidays books annual leave or TOIL only")
    start = data["start_date"]
    end = data.get("end_date") or start
    conflicts = check_embargo(db, company.id, int(data["guard_id"]), start, end)
    if conflicts and not data.get("override"):
        raise HTTPException(
            status_code=409,
            detail={"message": conflicts[0]["message"], "conflicts": conflicts},
        )
    payload = {k: data.get(k) for k in ("guard_id", "start_date", "end_date", "hours", "status", "notes", "reason")}
    payload["kind"] = kind
    row = absence_service.create_absence(db, user_id, payload)
    return row, conflicts


# --- TOIL -----------------------------------------------------------------------------


def _toil_out(e: ToilEntry) -> dict:
    return {
        "id": e.id,
        "guard_id": e.guard_id,
        "guard_name": e.guard.full_name if e.guard else None,
        "earned_on": e.earned_on,
        "hours": _r(e.hours),
        "reason": e.reason,
        "created_at": e.created_at,
    }


def list_toil(db: Session, user_id: int, guard_id: Optional[int] = None) -> list[dict]:
    company = get_company_by_user_id(db, user_id)
    q = db.query(ToilEntry).filter(ToilEntry.company_id == company.id)
    if guard_id:
        q = q.filter(ToilEntry.guard_id == guard_id)
    return [_toil_out(e) for e in q.order_by(ToilEntry.earned_on.desc(), ToilEntry.id.desc()).all()]


def add_toil(db: Session, user_id: int, data: dict) -> dict:
    company = get_company_by_user_id(db, user_id)
    guard = (
        db.query(Guard)
        .filter(Guard.id == int(data["guard_id"]), Guard.company_id == company.id)
        .first()
    )
    if not guard:
        raise HTTPException(status_code=404, detail="Employee not found")
    hours = float(data.get("hours") or 0)
    if hours <= 0:
        raise HTTPException(status_code=400, detail="Hours earned must be more than zero")
    e = ToilEntry(
        company_id=company.id,
        guard_id=guard.id,
        earned_on=data.get("earned_on") or _today_in_zone(),
        hours=hours,
        reason=(data.get("reason") or None),
        created_by_user_id=user_id,
    )
    db.add(e)
    db.commit()
    db.refresh(e)
    audit_service.log_action(
        db, company_id=company.id, user_id=user_id, action="toil_earned",
        entity_type="toil_entry", entity_id=e.id, meta={"guard_id": guard.id, "hours": hours},
    )
    db.commit()
    return _toil_out(e)


def delete_toil(db: Session, user_id: int, entry_id: int) -> None:
    company = get_company_by_user_id(db, user_id)
    e = (
        db.query(ToilEntry)
        .filter(ToilEntry.id == entry_id, ToilEntry.company_id == company.id)
        .first()
    )
    if not e:
        raise HTTPException(status_code=404, detail="TOIL entry not found")
    audit_service.log_action(
        db, company_id=company.id, user_id=user_id, action="toil_deleted",
        entity_type="toil_entry", entity_id=e.id, meta={"guard_id": e.guard_id, "hours": e.hours},
    )
    db.delete(e)
    db.commit()
