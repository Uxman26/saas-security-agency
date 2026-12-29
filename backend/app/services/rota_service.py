from __future__ import annotations

import json
import re
from datetime import date, datetime, time, timezone
from typing import List, Optional
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session, joinedload

from app.models import Assignment, Attendance, Client, Guard, RotaPlan, ShiftEarlyFinishLog, ShiftLateLog, ShiftOvertimeLog, Site, User
from app.schemas import RotaDetailResponse, RotaSummaryRow
from app.services.attendance_service import (
    AGREED_HOURS_STATUSES,
    CANCELLED_PAID,
    LAST_MIN_COVER,
    CANCELLED_STATUSES,
    _company_zone,
    compute_worked_hours,
    recorded_overtime,
    gps_verified_for,
    parse_gps_accuracy_m,
)
from app.services.company_service import get_company_by_user_id
from app.services.early_finish_hours import agreed_hours_apply
from app.services.rate_service import normalize_pay_type
from app.services.shift_clock import attendance_if_unmarked, local_now, shift_has_started
from app.services.work_filters import EMPTY_SCOPE, WorkScope, resolve_work_scope

_CANONICAL_SHIFT_TYPES = frozenset({"morning", "afternoon", "evening", "night"})


def infer_shift_type_from_start(shift_start: Optional[str]) -> str:
    """Morning / Afternoon / Evening / Night from start clock (matches mobile + web)."""
    mins = parse_shift_minutes(shift_start)
    if mins is None:
        return "morning"
    hour = mins // 60
    if 5 <= hour < 12:
        return "morning"
    if 12 <= hour < 17:
        return "afternoon"
    if 17 <= hour < 21:
        return "evening"
    return "night"


def normalize_shift_type(st: Optional[str], shift_start: Optional[str] = None) -> str:
    """Canonical shift types: morning, afternoon, evening, night.

    Legacy ``day`` is remapped via start time (or morning). ``weekend`` / ``holiday``
    are kept only when explicitly stored for rate tables.
    """
    if not st:
        return infer_shift_type_from_start(shift_start)
    s = st.lower().strip().replace("-", "_").replace(" ", "_")
    if s == "holiday":
        return "weekend"
    if s == "day":
        return infer_shift_type_from_start(shift_start)
    if s in _CANONICAL_SHIFT_TYPES or s == "weekend":
        return s
    return infer_shift_type_from_start(shift_start)


def parse_shift_minutes(t: Optional[str]) -> Optional[int]:
    """Parse a clock time into minutes from midnight. Returns None if blank/unparseable."""
    if t is None:
        return None
    raw = str(t).strip()
    if not raw:
        return None
    # ISO datetime / datetime-local → take time portion
    if "T" in raw:
        raw = raw.split("T", 1)[1]
    raw = raw.split("Z")[0].split("+")[0].split(".")[0].strip()
    # 09:00 / 9:00 / 09:00:00
    m = re.match(r"^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?$", raw)
    if m:
        h, mi = int(m.group(1)), int(m.group(2))
        ampm = m.group(4)
        if ampm:
            ampm = ampm.upper()
            if ampm == "PM" and h < 12:
                h += 12
            elif ampm == "AM" and h == 12:
                h = 0
        if 0 <= h <= 23 and 0 <= mi <= 59:
            return h * 60 + mi
        return None
    # Compact HHMM
    m2 = re.match(r"^(\d{2})(\d{2})$", raw)
    if m2:
        h, mi = int(m2.group(1)), int(m2.group(2))
        if 0 <= h <= 23 and 0 <= mi <= 59:
            return h * 60 + mi
    return None


def calc_shift_hours(start: Optional[str], end: Optional[str], break_minutes: Optional[int] = 0) -> float:
    """Net hours from start/end clock times, deducting unpaid break. Overnight shifts supported."""
    start_mins = parse_shift_minutes(start)
    end_mins = parse_shift_minutes(end)
    if start_mins is None or end_mins is None:
        return 0.0
    if end_mins <= start_mins:
        end_mins += 24 * 60
    brk = max(0, int(break_minutes or 0))
    mins = end_mins - start_mins - brk
    return max(0.0, mins / 60.0)


def shift_hours(a: Assignment) -> float:
    return calc_shift_hours(a.shift_start, a.shift_end, a.break_minutes)


def _assignment_base_query(db: Session, company_id: int):
    return (
        db.query(Assignment)
        .join(Guard)
        .join(Site)
        .options(joinedload(Assignment.guard), joinedload(Assignment.site).joinedload(Site.client))
        .filter(Guard.company_id == company_id)
    )


def _scope_for_portal_user(db: Session, user_id: int, q):
    """Narrow a rota query to what a portal login is allowed to see.

    guard_id/site_id/client_id on the rota endpoints come straight from the query
    string, so they select *within* a scope and can never establish one. Without this
    a Client login granted the Rota module would read every shift in the company,
    including other clients' sites.
    """
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        return q
    from app.services.portal_access import filter_assignments_for_user, is_portal_role

    if is_portal_role(user):
        return filter_assignments_for_user(db, user, q)
    return q


def _apply_rota_filters(q, guard_id, site_id, client_id, start_date, end_date, scope: WorkScope = EMPTY_SCOPE):
    """Date window plus the shared Client/Site/Contractor/Staff/Job-title scope.

    guard_id/site_id/client_id are already folded into ``scope`` by the callers below;
    they stay in the signature so the older positional call sites keep working, and are
    applied here only when no scope was resolved for them.
    """
    if not scope.active:
        if guard_id:
            q = q.filter(Assignment.guard_id == guard_id)
        if site_id:
            q = q.filter(Assignment.site_id == site_id)
        if client_id:
            q = q.filter(Site.client_id == client_id)
    else:
        q = scope.apply(q, Assignment.site_id, Assignment.guard_id)
    if start_date:
        q = q.filter(Assignment.date >= start_date)
    if end_date:
        q = q.filter(Assignment.date <= end_date)
    return q


def _attendance_status(
    a: Assignment,
    att: Optional[Attendance],
    late_log: Optional[ShiftLateLog],
    today: date,
    now: Optional[datetime] = None,
) -> str:
    # A cancellation is a decision about whether the shift happens at all, so it outranks
    # the calendar, a book-on that was recorded before it was called off, and any lateness
    # logged against the original start.
    recorded = (att.status or "").strip() if att else ""
    # Last minute cover is settled by its agreed hours (paid from arrival, client billed
    # in full), so it is reported as such rather than as a plain book-on.
    if recorded in CANCELLED_STATUSES or recorded == LAST_MIN_COVER:
        return recorded
    if att and att.booked_off_at:
        raw = recorded.lower()
        if raw in {"early_leave", "early_finish", "completed", "booked_off"}:
            return "early_leave" if raw == "early_finish" else raw
        return "booked_off"
    if late_log:
        return "late"
    # A mark wins over the calendar: attendance recorded ahead of the shift date, or
    # while an overnight shift is still running, is still worked time.
    if att and att.booked_at:
        return "late" if att.status == "late" else "on_time"
    clock = now or local_now()
    return attendance_if_unmarked(a.date, a.shift_start, clock)


def _late_minutes(
    a: Optional[Assignment],
    att: Optional[Attendance],
    late_log: Optional[ShiftLateLog],
    zone: Optional[ZoneInfo] = None,
) -> Optional[int]:
    if late_log and late_log.late_minutes is not None:
        mins = int(late_log.late_minutes)
        return mins if 1 <= mins <= 16 * 60 else None
    if not a or not att or not att.booked_at or not a.shift_start:
        return None
    try:
        parts = str(a.shift_start).split(":")
        sh, sm = int(parts[0]), int(parts[1]) if len(parts) > 1 else 0
        tz = zone or _company_zone(None)
        due = datetime.combine(a.date, time(sh, sm), tzinfo=tz)
        booked = att.booked_at
        if booked.tzinfo is None:
            booked = booked.replace(tzinfo=timezone.utc)
        diff = (booked.astimezone(tz) - due).total_seconds() / 60.0
        if 1 <= diff <= 16 * 60:
            return int(diff)
    except (ValueError, IndexError, TypeError):
        pass
    return None


def list_rota_details(
    db: Session,
    user_id: int,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    guard_id: Optional[int] = None,
    site_id: Optional[int] = None,
    client_id: Optional[int] = None,
    *,
    contractor_id: Optional[str] = None,
    sub_contractor_id: Optional[str] = None,
    job_title: Optional[str] = None,
    unmarked_only: bool = False,
    rota_plan_ids: Optional[List[int]] = None,
) -> List[RotaDetailResponse]:
    """Every rota'd shift in the window, filtered by any combination of client, site,
    contractor, sub-contractor, staff member and job title.

    Picking a client covers all of that client's sites — the scope resolves the client
    to its site ids before anything queries.

    ``unmarked_only`` keeps started shifts with no attendance mark, using the same
    same clock (the requesting user's timezone) as rota-plan unmarked counts so "Show only these" matches the banner.
    """
    company = get_company_by_user_id(db, user_id)
    scope = resolve_work_scope(
        db,
        company.id,
        client_id=client_id,
        site_id=site_id,
        contractor_id=contractor_id,
        sub_contractor_id=sub_contractor_id,
        guard_id=guard_id,
        job_title=job_title,
    )
    q = _assignment_base_query(db, company.id)
    q = _scope_for_portal_user(db, user_id, q)
    q = _apply_rota_filters(q, guard_id, site_id, client_id, start_date, end_date, scope)
    if rota_plan_ids:
        q = q.filter(Assignment.rota_plan_id.in_(rota_plan_ids))
    rows = q.order_by(Assignment.date, Guard.full_name).all()
    # One clock for everything below — the user's own timezone — so the "unmarked" filter,
    # the rota plan badges and the displayed status can never disagree about "now".
    zone = _company_zone(company)
    now = datetime.now(zone)
    today = now.date()
    mark_clock = now
    att_map = {}
    late_map = {}
    ot_map = {}
    ef_map = {}
    if rows:
        ids = [r.id for r in rows]
        for att in db.query(Attendance).filter(Attendance.assignment_id.in_(ids)).all():
            if att.assignment_id not in att_map:
                att_map[att.assignment_id] = att
        for log in db.query(ShiftLateLog).filter(ShiftLateLog.assignment_id.in_(ids)).all():
            if log.assignment_id not in late_map:
                late_map[log.assignment_id] = log
        for log in (
            db.query(ShiftOvertimeLog)
            .filter(ShiftOvertimeLog.assignment_id.in_(ids))
            .order_by(ShiftOvertimeLog.id.desc())
            .all()
        ):
            if log.assignment_id not in ot_map:
                ot_map[log.assignment_id] = log
        for log in (
            db.query(ShiftEarlyFinishLog)
            .filter(ShiftEarlyFinishLog.assignment_id.in_(ids))
            .order_by(ShiftEarlyFinishLog.id.desc())
            .all()
        ):
            if log.assignment_id not in ef_map:
                ef_map[log.assignment_id] = log
    out: List[RotaDetailResponse] = []
    # Fingerprints to avoid double-counting draft planner rows already published as assignments
    seen = set()
    from app.models import User as _User
    from app.services.portal_access import is_client_portal_user, is_portal_role

    caller = db.query(_User).filter(_User.id == user_id).first()
    redact_rates = bool(caller and is_client_portal_user(caller))
    skip_drafts = bool(caller and is_portal_role(caller))
    for a in rows:
        att = att_map.get(a.id)
        late_log = late_map.get(a.id)
        ot_log = recorded_overtime(ot_map.get(a.id), att)
        ef_log = ef_map.get(a.id)
        # Same rules as rota_plan_service._unmarked_counts.
        marked = bool(late_log) or bool(att and (att.booked_at or (att.status or "").strip()))
        if unmarked_only:
            if marked:
                continue
            if not shift_has_started(a.date, a.shift_start, mark_clock):
                continue
        g = a.guard
        site = a.site
        cli: Optional[Client] = site.client if site else None
        hrs = shift_hours(a)
        st = normalize_shift_type(a.shift_type, a.shift_start)
        status = _attendance_status(a, att, late_log, today, now=mark_clock if unmarked_only else now)
        if unmarked_only:
            # Nobody has marked these yet; the calendar fallback reads a past shift as
            # "absent", which is a guess, not a recorded outcome.
            status = "pending"
        late_m = _late_minutes(a, att, late_log, zone=zone)
        actual = compute_worked_hours(
            shift_date=a.date,
            shift_start=a.shift_start,
            shift_end=a.shift_end,
            break_minutes=a.break_minutes or 0,
            booked_at=att.booked_at if att else None,
            booked_off_at=att.booked_off_at if att else None,
            overtime_end=ot_log.new_end if ot_log else None,
            early_finish_end=ef_log.actual_end if ef_log else None,
        )
        payable = compute_worked_hours(
            shift_date=a.date,
            shift_start=a.shift_start,
            shift_end=a.shift_end,
            break_minutes=a.break_minutes or 0,
            booked_at=att.booked_at if att else None,
            booked_off_at=att.booked_off_at if att else None,
            overtime_end=ot_log.new_end if ot_log else None,
            early_finish_end=ef_log.actual_end if ef_log else None,
            cap_early_start=True,
        )
        agreed_early = None
        agreed_early_client = None
        # The recorded mark, not `status`: an unmarked past shift also reads as absent there.
        if agreed_hours_apply(att.status if att else None):
            agreed_early = a.early_payable_hours
            agreed_early_client = a.early_chargeable_hours
        if agreed_early is not None:
            payable = agreed_early
        scheduled_end = a.shift_end
        overtime_end = ot_log.new_end if ot_log and ot_log.new_end else None
        out.append(
            RotaDetailResponse(
                id=a.id,
                guard_id=a.guard_id,
                guard_name=g.full_name if g else "",
                site_id=a.site_id,
                site_name=site.name if site else "",
                client_id=site.client_id if site else None,
                client_name=cli.name if cli else None,
                date=a.date,
                shift_start=a.shift_start,
                # Show the approved finish. The assignment row itself stays on the
                # original scheduled end so payroll and the request history can audit it.
                shift_end=overtime_end or scheduled_end,
                scheduled_end=scheduled_end,
                overtime_end=overtime_end,
                has_overtime=bool(overtime_end),
                break_minutes=a.break_minutes or 0,
                shift_type=st,
                hours=round(hrs, 2),
                actual_hours=actual,
                payable_hours=payable,
                attendance_status=status,
                attendance_marked=marked,
                late_minutes=late_m,
                shift_rate=None if redact_rates else a.shift_rate,
                pay_type=None if redact_rates else a.pay_type,
                rota_plan_id=a.rota_plan_id,
                paid_hours=(
                    att.paid_hours if att and status in AGREED_HOURS_STATUSES else None if redact_rates else agreed_early
                ),
                client_hours=att.client_hours if att and status in AGREED_HOURS_STATUSES else agreed_early_client,
                cancel_reason=att.cancel_reason if att else None,
                note=(att.note if att and att.note else None),
                gps_verified=gps_verified_for(
                    getattr(att, "latitude", None),
                    getattr(att, "longitude", None),
                    parse_gps_accuracy_m(att.note, getattr(att, "accuracy_m", None)),
                    site,
                )
                if att
                else None,
            )
        )
        seen.add(_shift_fingerprint(a.guard_id, a.date, a.shift_start, a.shift_end, a.site_id))

    # Draft planner shifts are for internal controllers only. Portal logins see published
    # assignments (and open slots already mirrored as assignments), matching the rota-plan
    # portal path that hides unpublished trees. Unmarked attendance only applies to published
    # assignments, so skip drafts when filtering for that list.
    if start_date and end_date and not skip_drafts and not unmarked_only:
        out.extend(
            _planner_shift_details(
                db,
                company.id,
                start_date,
                end_date,
                seen,
                today,
                scope=scope,
                now=now,
            )
        )
    out.sort(key=lambda d: (d.date, (d.guard_name or "").lower(), d.shift_start or ""))
    return out


def _shift_fingerprint(guard_id, dk, start, end, site_id) -> tuple:
    return (
        int(guard_id),
        str(dk),
        str(start or "").strip(),
        str(end or "").strip(),
        int(site_id) if site_id is not None else 0,
    )


def _parse_planner_json(raw) -> dict:
    if not raw:
        return {}
    if isinstance(raw, dict):
        return raw
    try:
        data = json.loads(raw)
        return data if isinstance(data, dict) else {}
    except (TypeError, ValueError, json.JSONDecodeError):
        return {}


def _planner_rate(raw) -> Optional[float]:
    try:
        v = float(raw)
    except (TypeError, ValueError):
        return None
    return v if v >= 0 else None


def _planner_shift_details(
    db: Session,
    company_id: int,
    start_date: date,
    end_date: date,
    seen: set,
    today: date,
    scope: WorkScope = EMPTY_SCOPE,
    now: Optional[datetime] = None,
) -> List[RotaDetailResponse]:
    """Load shifts from unpublished rota plans overlapping the report period."""
    plans = (
        db.query(RotaPlan)
        .filter(
            RotaPlan.company_id == company_id,
            RotaPlan.start_date <= end_date,
            RotaPlan.end_date >= start_date,
            RotaPlan.status != "published",
        )
        .all()
    )
    if not plans:
        return []

    sites = {s.id: s for s in db.query(Site).filter(Site.company_id == company_id).all()}
    site_by_name = {(s.name or "").strip().lower(): s for s in sites.values() if s.name}
    guards = {g.id: g for g in db.query(Guard).filter(Guard.company_id == company_id).all()}
    out: List[RotaDetailResponse] = []
    synthetic_id = -1

    for plan in plans:
        data = _parse_planner_json(plan.planner_data)
        shifts = data.get("shifts") or {}
        for emp_id, by_d in shifts.items():
            is_open = str(emp_id) == "__open__"
            if is_open:
                gid = 0
                guard_name = "Open shifts"
            else:
                try:
                    gid = int(emp_id)
                except (TypeError, ValueError):
                    continue
                guard = guards.get(gid)
                if not guard:
                    continue
                guard_name = guard.full_name or ""
            for dk, day_shifts in (by_d or {}).items():
                try:
                    d = date.fromisoformat(str(dk)[:10])
                except ValueError:
                    continue
                if d < start_date or d > end_date:
                    continue
                for sh in day_shifts or []:
                    start_t = (sh.get("start") or "").strip()
                    end_t = (sh.get("end") or "").strip()
                    # Fingerprint against the scheduled end so an approved extension,
                    # which moves planner ``end`` but not the assignment's scheduled end,
                    # does not list the same shift twice.
                    scheduled_t = (sh.get("scheduledEnd") or end_t or "").strip()
                    site_name = (sh.get("site") or "").strip()
                    site = site_by_name.get(site_name.lower()) if site_name else None
                    sid = site.id if site else None
                    # Open shifts have no assigned guard; only site-side filters apply.
                    match_gid = None if is_open else gid
                    if not scope.matches(sid, match_gid):
                        continue
                    fp = ("open", d, start_t, scheduled_t, sid) if is_open else _shift_fingerprint(gid, d, start_t, scheduled_t, sid)
                    if fp in seen:
                        continue
                    seen.add(fp)
                    break_m = int(sh.get("breakM") or 0) + int(sh.get("breakH") or 0) * 60
                    hrs = calc_shift_hours(start_t, end_t, break_m)
                    status = attendance_if_unmarked(d, start_t, now or local_now())
                    cli = site.client if site else None
                    out.append(
                        RotaDetailResponse(
                            id=synthetic_id,
                            guard_id=gid,
                            guard_name=guard_name,
                            site_id=sid or 0,
                            site_name=site.name if site else site_name,
                            client_id=site.client_id if site else None,
                            client_name=cli.name if cli else None,
                            date=d,
                            shift_start=start_t or None,
                            shift_end=end_t or None,
                            scheduled_end=scheduled_t or None,
                            break_minutes=break_m,
                            shift_type=normalize_shift_type(
                                sh.get("shiftType") or sh.get("shift_type"),
                                start_t,
                            ),
                            hours=round(hrs, 2),
                            attendance_status=status,
                            late_minutes=None,
                            shift_rate=_planner_rate(sh.get("shiftRate")),
                            pay_type=normalize_pay_type(sh.get("payType")),
                            rota_plan_id=plan.id,
                        )
                    )
                    synthetic_id -= 1
    return out


def rota_summary(
    db: Session,
    user_id: int,
    start_date: date,
    end_date: date,
    guard_id: Optional[int] = None,
    site_id: Optional[int] = None,
    client_id: Optional[int] = None,
    *,
    contractor_id: Optional[str] = None,
    sub_contractor_id: Optional[str] = None,
    job_title: Optional[str] = None,
) -> List[RotaSummaryRow]:
    details = list_rota_details(
        db,
        user_id,
        start_date,
        end_date,
        guard_id,
        site_id,
        client_id,
        contractor_id=contractor_id,
        sub_contractor_id=sub_contractor_id,
        job_title=job_title,
    )
    by_guard: dict[int, list] = {}
    for d in details:
        by_guard.setdefault(d.guard_id, []).append(d)
    days = (end_date - start_date).days + 1
    if days < 1:
        days = 1
    rows: List[RotaSummaryRow] = []
    for gid, items in sorted(by_guard.items(), key=lambda x: x[1][0].guard_name.lower()):
        g = db.query(Guard).filter(Guard.id == gid).first()
        name = items[0].guard_name
        wh = float(g.weekly_contracted_hours) if g and g.weekly_contracted_hours is not None else 40.0
        committed = wh * (days / 7.0)
        total_h = sum(x.hours for x in items)
        late_c = sum(1 for x in items if x.attendance_status == "late")
        ot = max(0.0, total_h - committed)
        rows.append(
            RotaSummaryRow(
                guard_id=gid,
                guard_name=name,
                total_hours=round(total_h, 2),
                late_arrivals=late_c,
                overtime_hours=round(ot, 2),
                committed_hours=round(committed, 2),
            )
        )
    return rows
