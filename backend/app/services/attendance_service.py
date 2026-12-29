import json
import logging
import re
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload
from fastapi import HTTPException
from typing import List, Optional
from datetime import datetime, date, timezone, timedelta, time
from zoneinfo import ZoneInfo
from app.models import Attendance, Assignment, Guard, Site, User, ShiftOvertimeLog, ShiftEarlyFinishLog, ShiftLateLog
from app.schemas import AttendanceCreate, BookingOnOff, AttendanceUpdate, AttendanceByShiftRequest, AttendanceClearByShiftRequest, AttendanceResponse
from app.services.cancel_reasons import planner_cancel_reason, validated_cancel_reason
from app.services.company_service import get_company_by_user_id
from app.services.shift_adjustment_service import find_assignment

logger = logging.getLogger(__name__)

# A cancelled shift is recorded as one of two statuses rather than a status plus a
# separate paid flag. Every consumer already branches on the status string alone — the
# payable set in payroll, the planner's status map, the report tallies — so splitting
# paid from unpaid here means none of them can read a paid cancellation as an unpaid one
# by forgetting to check a second field.
CANCELLED_UNPAID = "cancelled"
CANCELLED_PAID = "cancelled_paid"
CANCELLED_STATUSES = frozenset({CANCELLED_UNPAID, CANCELLED_PAID})
# Last-minute booking (stored as "last_min_cover"): someone was booked at short notice and
# is already on site, so it counts as present. The client is charged client_hours, the
# guard is paid paid_hours, and booked_at holds the time they actually got there.
LAST_MIN_COVER = "last_min_cover"
# Statuses whose pay and billing come from the agreed paid_hours / client_hours figures
# instead of the shift's span.
AGREED_HOURS_STATUSES = frozenset({CANCELLED_PAID, LAST_MIN_COVER})

ALLOWED_STATUS = {
    "on_time",
    "late",
    "absent",
    "early_leave",
    "no_show",
    "present",
    CANCELLED_UNPAID,
    CANCELLED_PAID,
    LAST_MIN_COVER,
}
STATUS_ALIASES = {"present": "on_time", "cancelled_unpaid": CANCELLED_UNPAID}

NOTE_REQUIRED_DETAIL = "Note is required for Late, Absent, No show, and Others"
# Keep in sync with mobile `BookOnRules.earlyWindow` (5 minutes).
EARLY_BOOK_ON_MINUTES = 5
# Late only after the scheduled start minute has fully passed (11:15 → late from 11:16).
LATE_GRACE = timedelta(minutes=1)
# Booking off a few minutes after the end is normal; the early-finish check allows the same.
LATE_BOOK_OFF_GRACE = timedelta(minutes=5)
GPS_VERIFIED_ACCURACY_M = 25.0
GPS_MAX_ACCEPTED_ACCURACY_M = 75.0
_GPS_ACCURACY_RE = re.compile(r"±\s*([0-9]+(?:\.[0-9]+)?)\s*m", re.IGNORECASE)


def _company_zone(company) -> ZoneInfo:
    """The zone to read shift wall-clock times in: the requesting device's, else the
    account / company setting. Never an implicit region — see timezone_service."""
    from app.services import timezone_service

    return timezone_service.zone_for_company(company)


def _naive_company_now(company=None) -> datetime:
    """Wall-clock now in the tenant timezone (naive), matching shift start/end strings."""
    return datetime.now(_company_zone(company)).replace(tzinfo=None)


def is_late_clock_in(now: datetime, shift_start: datetime) -> bool:
    """True from the first minute after scheduled start (inclusive of HH:MM+1:00)."""
    now_n = now.replace(tzinfo=None) if now.tzinfo else now
    start_n = shift_start.replace(tzinfo=None) if shift_start.tzinfo else shift_start
    return now_n >= start_n + LATE_GRACE


def _assignment_shift_start_dt(assignment: Assignment):
    shift_start = getattr(assignment, "shift_start", None)
    day = getattr(assignment, "date", None)
    if not shift_start or not day:
        return None
    try:
        parts = str(shift_start).split(":")
        h = int(parts[0])
        m = int(parts[1]) if len(parts) > 1 else 0
        return datetime.combine(day, time(h, m))
    except (ValueError, IndexError, TypeError):
        return None


def _assignment_shift_end_dt(assignment: Assignment):
    shift_end = getattr(assignment, "shift_end", None)
    day = getattr(assignment, "date", None)
    if not shift_end or not day:
        return None
    try:
        parts = str(shift_end).split(":")
        h = int(parts[0])
        m = int(parts[1]) if len(parts) > 1 else 0
        end = datetime.combine(day, time(h, m))
        start = _assignment_shift_start_dt(assignment)
        if start is not None and end <= start:
            end = end + timedelta(days=1)
        return end
    except (ValueError, IndexError, TypeError):
        return None


def _hhmm(dt: datetime) -> str:
    return f"{dt.hour:02d}:{dt.minute:02d}"


def _site_location_label(site) -> str:
    if not site:
        return ""
    parts = [
        (getattr(site, "name", None) or "").strip(),
        (getattr(site, "address", None) or "").strip(),
        (getattr(site, "postcode", None) or "").strip(),
    ]
    return ", ".join(p for p in parts if p)


def overtime_end_for(db: Session, assignment: Assignment) -> Optional[str]:
    """Approved or recorded overtime finish for this shift, if any."""
    if assignment is None:
        return None
    log = (
        db.query(ShiftOvertimeLog)
        .filter(ShiftOvertimeLog.assignment_id == assignment.id)
        .order_by(ShiftOvertimeLog.id.desc())
        .first()
    )
    att = (
        db.query(Attendance)
        .filter(Attendance.assignment_id == assignment.id, Attendance.guard_id == assignment.guard_id)
        .first()
    )
    ot = recorded_overtime(log, att)
    return (ot.new_end or "").strip() or None if ot else None


def effective_shift_end_dt(db: Session, assignment: Assignment):
    """Wall-clock end used for clock-out and missed book-off: overtime finish if recorded."""
    end = _assignment_shift_end_dt(assignment)
    overtime_end = overtime_end_for(db, assignment)
    if overtime_end:
        return _combine_hhmm(assignment.date, overtime_end, after=_assignment_shift_start_dt(assignment)) or end
    return end


def scheduled_shift_hours(assignment) -> Optional[float]:
    start = _assignment_shift_start_dt(assignment)
    end = _assignment_shift_end_dt(assignment)
    if not start or not end:
        return None
    brk = max(0, int(getattr(assignment, "break_minutes", 0) or 0))
    mins = (end - start).total_seconds() / 60.0 - brk
    return round(max(0.0, mins / 60.0), 2)


def _combine_hhmm(day, hhmm, *, after: Optional[datetime] = None):
    if not hhmm or not day:
        return None
    try:
        parts = str(hhmm).split(":")
        h = int(parts[0])
        m = int(parts[1]) if len(parts) > 1 else 0
        dt = datetime.combine(day, time(h, m))
        if after is not None and dt <= after:
            dt = dt + timedelta(days=1)
        return dt
    except (ValueError, IndexError, TypeError):
        return None


def compute_worked_hours(
    *,
    shift_date,
    shift_start=None,
    shift_end=None,
    break_minutes=0,
    booked_at=None,
    booked_off_at=None,
    overtime_end=None,
    early_finish_end=None,
    cap_early_start: bool = False,
):
    """Actual (or payable) hours from clock-in to the end of the shift.

    Scheduled assignment times are never rewritten. Late arrival shortens the span from
    the real clock-in. Staying on past the scheduled end adds nothing by itself: only
    overtime somebody recorded (``overtime_end``) moves the end later. A missed clock-out
    counts to the scheduled end.
    """
    if booked_at is None:
        return None
    start = booked_at.replace(tzinfo=None)
    sched_start = _combine_hhmm(shift_date, shift_start)
    sched_end = _combine_hhmm(shift_date, shift_end, after=sched_start or start)
    if cap_early_start and sched_start is not None and start < sched_start:
        start = sched_start
    if overtime_end:
        end = _combine_hhmm(shift_date, overtime_end, after=sched_start or start)
    elif booked_off_at is not None:
        end = booked_off_at.replace(tzinfo=None)
        if sched_end is not None and end > sched_end:
            end = sched_end
    elif early_finish_end:
        end = _combine_hhmm(shift_date, early_finish_end, after=sched_start or start)
    else:
        end = sched_end
    if end is None:
        return None
    if start >= end and sched_start is not None and sched_start < end:
        # Booked on after the shift had finished: it was marked afterwards, so the clock
        # time is when that was typed in, not an arrival. Use the shift's own start.
        start = sched_start
    brk = max(0, int(break_minutes or 0))
    mins = (end - start).total_seconds() / 60.0 - brk
    return round(max(0.0, mins / 60.0), 2)


def _wall_clock(dt: datetime, zone: ZoneInfo) -> datetime:
    """A stored UTC clock time as naive local time, comparable with shift HH:MM strings."""
    aware = dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)
    return aware.astimezone(zone).replace(tzinfo=None)


def recorded_overtime(log: Optional[ShiftOvertimeLog], att: Optional[Attendance]) -> Optional[ShiftOvertimeLog]:
    """The overtime entry if somebody recorded it, None if a late clock-out made it.

    Until 2026-12-16 clocking out after the end wrote an overtime entry by itself. Those
    rows are still there; they are the ones saved in the same moment as the clock-out, or
    with no reason (recording overtime by hand always requires one).
    """
    if log is None:
        return None
    if not (log.reason or "").strip():
        return None
    if att is not None and att.booked_off_at is not None and log.created_at is not None:
        gap = abs((_as_utc_naive(log.created_at) - _as_utc_naive(att.booked_off_at)).total_seconds())
        if gap < 60:
            return None
    return log


def late_book_off(assignment, att, *, overtime_end=None, now: datetime, zone: ZoneInfo) -> tuple[bool, Optional[int]]:
    """Whether a shift was booked off late, and by how many minutes.

    Never booking off counts as late once the shift is over; there are no minutes to give
    for that, so they come back as None. ``now`` is wall-clock time in ``zone``.
    """
    if assignment is None or att is None or not att.booked_at:
        return False, None
    status = (att.status or "").strip().lower()
    if status in CANCELLED_STATUSES or status in ("absent", "no_show"):
        return False, None
    end = _assignment_shift_end_dt(assignment)
    if overtime_end:
        end = _combine_hhmm(assignment.date, overtime_end, after=_assignment_shift_start_dt(assignment)) or end
    if end is None:
        return False, None
    if att.booked_off_at is None:
        return now > end + LATE_BOOK_OFF_GRACE, None
    over = _wall_clock(att.booked_off_at, zone) - end
    if over <= LATE_BOOK_OFF_GRACE:
        return False, None
    return True, int(over.total_seconds() // 60)


def _append_note(existing: Optional[str], addition: str) -> Optional[str]:
    addition = (addition or "").strip()
    base = (existing or "").strip()
    if not addition:
        return base or None
    if not base:
        return addition
    if addition in base:
        return base
    return f"{base} | {addition}"


def _validated_cancel_hours(status: str, raw, *, label: str) -> Optional[float]:
    if status not in AGREED_HOURS_STATUSES:
        return None
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        what = "a last-minute booking" if status == LAST_MIN_COVER else "a paid cancellation"
        raise HTTPException(status_code=400, detail=f"{label} are required for {what}")
    try:
        hours = float(raw)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail=f"{label} must be a number")
    if hours < 0 or hours > 24:
        raise HTTPException(status_code=400, detail=f"{label} must be between 0 and 24")
    return round(hours, 2)


def validated_paid_hours(status: str, raw) -> Optional[float]:
    return _validated_cancel_hours(status, raw, label="Agreed paid hours")


def validated_client_hours(status: str, raw) -> Optional[float]:
    return _validated_cancel_hours(status, raw, label="Agreed client hours")


def _hm_minutes(raw) -> Optional[int]:
    m = re.fullmatch(r"\s*(\d{1,2}):(\d{2})\s*", str(raw or ""))
    if not m:
        return None
    h, mi = int(m.group(1)), int(m.group(2))
    if h > 23 or mi > 59:
        return None
    return h * 60 + mi


def arrival_booked_at(shift_date: date, shift_start, arrived_at, zone: Optional[ZoneInfo] = None) -> Optional[datetime]:
    """Book-on time (naive UTC) for a last-minute booking from its HH:MM arrival time.

    The arrival is taken on the shift date in the company's zone. An arrival far earlier
    in the clock than the shift start (more than 12 hours) is the small hours of an
    overnight shift, so it falls on the next day.
    """
    arrived = _hm_minutes(arrived_at)
    if arrived is None or not isinstance(shift_date, date):
        return None
    day = shift_date
    start = _hm_minutes(shift_start)
    if start is not None and start - arrived > 12 * 60:
        day = day + timedelta(days=1)
    tz = zone or _company_zone(None)
    local = datetime.combine(day, time(arrived // 60, arrived % 60), tzinfo=tz)
    return local.astimezone(timezone.utc).replace(tzinfo=None)


def clock_out_at(assignment, clock_out, zone: Optional[ZoneInfo] = None) -> Optional[datetime]:
    """Book-off time (naive UTC) from an HH:MM, on whichever day puts it nearest the shift end."""
    mins = _hm_minutes(clock_out)
    end = _assignment_shift_end_dt(assignment)
    if mins is None or end is None:
        return None
    local = datetime.combine(end.date(), time(mins // 60, mins % 60))
    if local - end > timedelta(hours=12):
        local -= timedelta(days=1)
    elif end - local > timedelta(hours=12):
        local += timedelta(days=1)
    tz = zone or _company_zone(None)
    return local.replace(tzinfo=tz).astimezone(timezone.utc).replace(tzinfo=None)


def _utc_now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _as_utc_naive(dt: datetime) -> datetime:
    if dt.tzinfo is not None:
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


def _normalize_status(status: str) -> str:
    s = str(status or "").strip().lower().replace(" ", "_")
    s = STATUS_ALIASES.get(s, s)
    if s not in ALLOWED_STATUS:
        raise HTTPException(status_code=400, detail="Invalid attendance status")
    return s


def parse_gps_accuracy_m(note: Optional[str], explicit=None) -> Optional[float]:
    if explicit is not None:
        try:
            return float(explicit)
        except (TypeError, ValueError):
            pass
    if not note:
        return None
    match = _GPS_ACCURACY_RE.search(str(note))
    return float(match.group(1)) if match else None


def gps_verified_for(
    latitude,
    longitude,
    accuracy_m: Optional[float],
    site=None,
) -> Optional[bool]:
    if latitude is None or longitude is None:
        return False if accuracy_m is not None else None
    if accuracy_m is not None and accuracy_m > GPS_VERIFIED_ACCURACY_M:
        return False
    if site is not None and getattr(site, "latitude", None) is not None and getattr(site, "longitude", None) is not None:
        from app.services.patrol_schedule_service import site_geofence_ok

        ok, _dist = site_geofence_ok(site, float(latitude), float(longitude), default_radius_m=150.0)
        return bool(ok) and (accuracy_m is None or accuracy_m <= GPS_VERIFIED_ACCURACY_M)
    if accuracy_m is None:
        return None
    return accuracy_m <= GPS_VERIFIED_ACCURACY_M


def _apply_gps_fields(att: Attendance, site=None, accuracy=None) -> None:
    acc = parse_gps_accuracy_m(getattr(att, "note", None), accuracy if accuracy is not None else getattr(att, "accuracy_m", None))
    if acc is not None:
        try:
            att.accuracy_m = acc
        except Exception:
            pass
    setattr(att, "accuracy_m", acc if acc is not None else getattr(att, "accuracy_m", None))
    setattr(
        att,
        "gps_verified",
        gps_verified_for(
            getattr(att, "latitude", None),
            getattr(att, "longitude", None),
            getattr(att, "accuracy_m", None),
            site,
        ),
    )


def _att_out(att: Attendance, site=None, accuracy=None) -> Attendance:
    if att.updated_by is not None:
        setattr(att, "updated_by_name", att.updated_by.full_name)
    else:
        setattr(att, "updated_by_name", None)
    if site is None:
        assignment = getattr(att, "assignment", None)
        site = getattr(assignment, "site", None) if assignment is not None else None
    _apply_gps_fields(att, site=site, accuracy=accuracy)
    return att


def _enrich_attendance_rows(db: Session, rows: List[Attendance], company=None) -> List[AttendanceResponse]:
    if not rows:
        return []
    zone = _company_zone(company)
    now = _naive_company_now(company)
    assignment_ids = {a.assignment_id for a in rows if a.assignment_id}
    assignments = {
        a.id: a
        for a in db.query(Assignment)
        .options(joinedload(Assignment.site), joinedload(Assignment.guard))
        .filter(Assignment.id.in_(assignment_ids))
        .all()
    } if assignment_ids else {}

    ot_by_a: dict[int, ShiftOvertimeLog] = {}
    ef_by_a: dict[int, ShiftEarlyFinishLog] = {}
    late_by_a: dict[int, ShiftLateLog] = {}
    if assignment_ids:
        for row in (
            db.query(ShiftOvertimeLog)
            .filter(ShiftOvertimeLog.assignment_id.in_(assignment_ids))
            .order_by(ShiftOvertimeLog.id.desc())
            .all()
        ):
            if row.assignment_id and row.assignment_id not in ot_by_a:
                ot_by_a[row.assignment_id] = row
        for row in (
            db.query(ShiftEarlyFinishLog)
            .filter(ShiftEarlyFinishLog.assignment_id.in_(assignment_ids))
            .order_by(ShiftEarlyFinishLog.id.desc())
            .all()
        ):
            if row.assignment_id and row.assignment_id not in ef_by_a:
                ef_by_a[row.assignment_id] = row
        for row in (
            db.query(ShiftLateLog)
            .filter(ShiftLateLog.assignment_id.in_(assignment_ids))
            .order_by(ShiftLateLog.id.desc())
            .all()
        ):
            if row.assignment_id and row.assignment_id not in late_by_a:
                late_by_a[row.assignment_id] = row

    out: List[AttendanceResponse] = []
    for att in rows:
        _att_out(att)
        a = assignments.get(att.assignment_id)
        ot = recorded_overtime(ot_by_a.get(att.assignment_id), att)
        ef = ef_by_a.get(att.assignment_id)
        late = late_by_a.get(att.assignment_id)
        late_off, late_off_minutes = late_book_off(a, att, overtime_end=ot.new_end if ot else None, now=now, zone=zone)
        out.append(
            AttendanceResponse(
                id=att.id,
                assignment_id=att.assignment_id,
                guard_id=att.guard_id,
                booked_at=att.booked_at,
                booked_off_at=att.booked_off_at,
                status=att.status,
                note=att.note,
                paid_hours=att.paid_hours,
                client_hours=att.client_hours,
                cancel_reason=att.cancel_reason,
                created_at=att.created_at,
                updated_at=att.updated_at,
                updated_by_user_id=att.updated_by_user_id,
                updated_by_name=getattr(att, "updated_by_name", None),
                guard_name=(a.guard.full_name if a and a.guard else None),
                site_id=a.site_id if a else None,
                site_name=(a.site.name if a and a.site else None),
                shift_date=a.date if a else None,
                shift_start=a.shift_start if a else None,
                shift_end=(ot.new_end if ot and ot.new_end else (a.shift_end if a else None)),
                scheduled_end=a.shift_end if a else None,
                has_overtime=bool(ot),
                has_early_finish=bool(ef),
                overtime_end=ot.new_end if ot else None,
                early_finish_end=ef.actual_end if ef else None,
                late_minutes=late.late_minutes if late else None,
                late_book_off=late_off,
                late_off_minutes=late_off_minutes,
                scheduled_hours=scheduled_shift_hours(a) if a else None,
                actual_hours=compute_worked_hours(
                    shift_date=a.date if a else None,
                    shift_start=a.shift_start if a else None,
                    shift_end=a.shift_end if a else None,
                    break_minutes=(a.break_minutes or 0) if a else 0,
                    booked_at=att.booked_at,
                    booked_off_at=att.booked_off_at,
                    overtime_end=ot.new_end if ot else None,
                    early_finish_end=ef.actual_end if ef else None,
                )
                if a
                else None,
                location_name=getattr(att, "location_name", None),
                latitude=getattr(att, "latitude", None),
                longitude=getattr(att, "longitude", None),
                accuracy_m=getattr(att, "accuracy_m", None),
                gps_verified=getattr(att, "gps_verified", None),
                clock_in_method=att.clock_in_method,
                clock_out_method=att.clock_out_method,
                clock_in_distance_m=att.clock_in_distance_m,
                clock_out_distance_m=att.clock_out_distance_m,
            )
        )
    return out


def _get_owned_attendance(db: Session, attendance_id: int, user_id: int) -> Attendance:
    company = get_company_by_user_id(db, user_id)
    att = (
        db.query(Attendance)
        .options(joinedload(Attendance.updated_by))
        .join(Assignment)
        .join(Guard)
        .filter(Attendance.id == attendance_id, Guard.company_id == company.id)
        .first()
    )
    if not att:
        raise HTTPException(status_code=404, detail="Attendance record not found")
    return att


def _scope_for_portal_user(db: Session, user_id: int, q):
    from app.services.portal_access import filter_assignments_for_user, is_portal_role

    user = db.query(User).filter(User.id == user_id).first()
    if user and is_portal_role(user):
        return filter_assignments_for_user(db, user, q)
    return q


def get_all_attendance(
    db: Session,
    user_id: int,
    guard_id: Optional[int] = None,
    site_id: Optional[int] = None,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    limit: Optional[int] = None,
) -> List[AttendanceResponse]:
    company = get_company_by_user_id(db, user_id)
    q = (
        db.query(Attendance)
        .options(joinedload(Attendance.updated_by))
        .join(Assignment)
        .join(Guard)
        .join(Site, Assignment.site_id == Site.id)
        .filter(Guard.company_id == company.id)
    )
    q = _scope_for_portal_user(db, user_id, q)
    if guard_id:
        q = q.filter(Attendance.guard_id == guard_id)
    if site_id:
        q = q.filter(Assignment.site_id == site_id)
    if start_date:
        q = q.filter(Assignment.date >= start_date)
    if end_date:
        q = q.filter(Assignment.date <= end_date)
    q = q.order_by(Attendance.updated_at.desc(), Attendance.created_at.desc())
    # Optional cap for mobile pulls; omitted keeps the previous unbounded behaviour.
    if limit is not None:
        lim = max(1, min(int(limit), 1000))
        q = q.limit(lim)
    rows = q.all()
    return _enrich_attendance_rows(db, rows, company)


def create_attendance(db: Session, data: AttendanceCreate, user_id: int) -> Attendance:
    company = get_company_by_user_id(db, user_id)
    user = db.query(User).filter(User.id == user_id).first()
    from app.services.portal_access import assert_not_portal_role, visible_assignment_or_404

    if user:
        assert_not_portal_role(user)
    a = visible_assignment_or_404(db, user, data.assignment_id, company.id) if user else None
    if not a:
        a = db.query(Assignment).join(Guard).filter(
            Assignment.id == data.assignment_id,
            Guard.company_id == company.id
        ).first()
    if not a:
        raise HTTPException(status_code=404, detail="Assignment not found")
    guard = db.query(Guard).filter(Guard.id == data.guard_id, Guard.company_id == company.id).first()
    if not guard:
        raise HTTPException(status_code=404, detail="Guard not found")
    payload = data.model_dump() if hasattr(data, "model_dump") else data.dict()
    if payload.get("status"):
        payload["status"] = _normalize_status(payload["status"])
    status = payload.get("status") or ""
    payload["paid_hours"] = validated_paid_hours(status, payload.get("paid_hours"))
    payload["client_hours"] = validated_client_hours(status, payload.get("client_hours"))
    payload["cancel_reason"] = validated_cancel_reason(status, payload.get("cancel_reason"))
    note = (payload.get("note") or "").strip()
    if payload.get("status") and payload["status"] != "on_time" and not note:
        # require note for non-default statuses when creating with status
        pass
    att = Attendance(**payload, updated_by_user_id=user_id)
    db.add(att)
    db.commit()
    db.refresh(att)
    att = (
        db.query(Attendance)
        .options(joinedload(Attendance.updated_by))
        .filter(Attendance.id == att.id)
        .first()
    )
    return _att_out(att)


def get_attendance_for_assignment(db: Session, assignment_id: int, user_id: int) -> List[Attendance]:
    company = get_company_by_user_id(db, user_id)
    user = db.query(User).filter(User.id == user_id).first()
    from app.services.portal_access import visible_assignment_or_404

    if user:
        visible_assignment_or_404(db, user, assignment_id, company.id)
    else:
        a = db.query(Assignment).join(Guard).filter(
            Assignment.id == assignment_id,
            Guard.company_id == company.id
        ).first()
        if not a:
            raise HTTPException(status_code=404, detail="Assignment not found")
    rows = (
        db.query(Attendance)
        .options(joinedload(Attendance.updated_by))
        .filter(Attendance.assignment_id == assignment_id)
        .all()
    )
    return [_att_out(r) for r in rows]


def book_on_off(db: Session, data: BookingOnOff, user_id: int) -> Attendance:
    company = get_company_by_user_id(db, user_id)
    user = db.query(User).filter(User.id == user_id).first()
    from app.services.portal_access import (
        assert_not_client_portal,
        is_staff_portal_user,
        visible_assignment_or_404,
    )
    from app.services.patrol_schedule_service import site_geofence_ok

    if user:
        assert_not_client_portal(user)
        a = visible_assignment_or_404(db, user, data.assignment_id, company.id)
    else:
        a = db.query(Assignment).join(Guard).filter(
            Assignment.id == data.assignment_id,
            Guard.company_id == company.id
        ).first()
    if not a:
        raise HTTPException(status_code=404, detail="Assignment not found")

    staff_portal = bool(user and is_staff_portal_user(user))
    site = db.query(Site).filter(Site.id == a.site_id).first() if a.site_id else None
    now_utc = datetime.now(timezone.utc)
    now = _naive_company_now(company)
    shift_dt = _assignment_shift_start_dt(a)
    if data.at_shift_time and not staff_portal:
        # Marked from the office: on time, at the rota'd start or end.
        at = effective_shift_end_dt(db, a) if data.book_off else shift_dt
        if at is not None:
            now = at.replace(tzinfo=None)
            now_utc = now.replace(tzinfo=_company_zone(company)).astimezone(timezone.utc)

    if not data.book_off and staff_portal and shift_dt is not None:
        earliest = shift_dt - timedelta(minutes=EARLY_BOOK_ON_MINUTES)
        if now < earliest.replace(tzinfo=None):
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "too_early",
                    "message": (
                        f"Clock In opens {EARLY_BOOK_ON_MINUTES} minutes before "
                        f"the {a.shift_start} start."
                    ),
                    "earliest_at": earliest.isoformat(),
                    "shift_start": shift_dt.isoformat(),
                },
            )

    lat = data.latitude
    lng = data.longitude
    accuracy = data.accuracy_m if data.accuracy_m is not None else data.accuracy
    site_has_coords = bool(
        site and site.latitude is not None and site.longitude is not None
    )
    from app.services import clock_location_service

    # The door QR code proves presence by itself, so it stands in for every GPS check.
    qr_ok = clock_location_service.check_site_qr(site, data.site_qr_token)
    must_be_on_site = not staff_portal or clock_location_service.location_required(
        company, book_off=data.book_off
    )
    if staff_portal and site_has_coords and must_be_on_site and not qr_ok and (lat is None or lng is None):
        raise HTTPException(
            status_code=400,
            detail={
                "code": "gps_required",
                "message": "GPS location is required to Clock In/Out at this site.",
            },
        )
    acc_val = None
    if accuracy is not None:
        try:
            acc_val = float(accuracy)
        except (TypeError, ValueError):
            acc_val = None
    too_inaccurate = acc_val is not None and acc_val > GPS_MAX_ACCEPTED_ACCURACY_M
    if staff_portal and too_inaccurate and not qr_ok and (must_be_on_site or not site_has_coords):
        raise HTTPException(
            status_code=400,
            detail={
                "code": "gps_inaccurate",
                "message": (
                    f"GPS accuracy is ±{acc_val:.1f}m, which is too uncertain "
                    "for attendance verification. Move outdoors and retry."
                ),
                "accuracy_m": acc_val,
            },
        )
    inside, distance_m = True, None
    if lat is not None and lng is not None:
        inside, distance_m = site_geofence_ok(site, float(lat), float(lng), default_radius_m=150.0)
        if not inside and must_be_on_site and not qr_ok:
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "outside_geofence",
                    "message": f"You are outside the site boundary ({distance_m}m away).",
                    "distance_m": distance_m,
                },
            )
    if not staff_portal:
        clock_method = "office"
    elif qr_ok:
        clock_method = "qr"
    elif distance_m is not None and inside and not too_inaccurate:
        clock_method = "gps"
    else:
        clock_method = "unverified"

    reason = (getattr(data, "note", None) or "").strip()
    shift_end_dt = effective_shift_end_dt(db, a)
    is_late_arrival = (
        not data.book_off
        and shift_dt is not None
        and is_late_clock_in(now, shift_dt)
    )
    is_early_finish = (
        data.book_off
        and shift_end_dt is not None
        and now < (shift_end_dt - timedelta(minutes=5)).replace(tzinfo=None)
    )
    is_late_finish = (
        data.book_off
        and shift_end_dt is not None
        and now > shift_end_dt.replace(tzinfo=None)
    )
    logger.info(
        "clock %s assignment=%s user=%s local_now=%s start=%s late=%s early_finish=%s late_finish=%s",
        "out" if data.book_off else "in",
        data.assignment_id,
        user_id,
        now.isoformat(timespec="seconds"),
        shift_dt.isoformat(timespec="minutes") if shift_dt else None,
        is_late_arrival,
        is_early_finish,
        is_late_finish,
    )
    if staff_portal and (is_late_arrival or is_early_finish or is_late_finish) and not reason:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "reason_required",
                "message": (
                    "A reason is required for late arrival."
                    if is_late_arrival
                    else "A reason is required for finishing early."
                    if is_early_finish
                    else "A reason is required for booking off late."
                ),
            },
        )

    att = (
        db.query(Attendance)
        .filter(Attendance.assignment_id == data.assignment_id, Attendance.guard_id == a.guard_id)
        .order_by(Attendance.id.asc())
        .first()
    )
    if not att:
        try:
            with db.begin_nested():
                att = Attendance(assignment_id=data.assignment_id, guard_id=a.guard_id, status="on_time")
                db.add(att)
                db.flush()
        except IntegrityError:
            att = (
                db.query(Attendance)
                .filter(Attendance.assignment_id == data.assignment_id, Attendance.guard_id == a.guard_id)
                .order_by(Attendance.id.asc())
                .first()
            )
            if att is None:
                raise
    from app.middleware.client_source import get_client_source

    mobile_client = get_client_source() == "mobile"
    clock_event: Optional[str] = None  # "in" | "out" when a first successful transition happens
    if data.book_off:
        if att.booked_off_at:
            if mobile_client:
                return _att_out(att, site=site, accuracy=accuracy)
            out = _att_out(att, site=site, accuracy=accuracy)
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "already_clocked_out",
                    "message": "This shift is already clocked out.",
                    "attendance_id": out.id,
                    "assignment_id": out.assignment_id,
                    "status": out.status,
                    "booked_at": out.booked_at.isoformat() if out.booked_at else None,
                    "booked_off_at": out.booked_off_at.isoformat() if out.booked_off_at else None,
                },
            )
        if not att.booked_at and staff_portal:
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "not_clocked_in",
                    "message": "Clock In before Clock Out.",
                },
            )
        att.booked_off_at = now_utc
        att.clock_out_method = clock_method
        att.clock_out_distance_m = distance_m
        clock_event = "out"
        if is_early_finish:
            att.status = "early_leave"
            existing_ef = (
                db.query(ShiftEarlyFinishLog)
                .filter(ShiftEarlyFinishLog.assignment_id == a.id)
                .first()
            )
            actual_end = _hhmm(now)
            if existing_ef:
                existing_ef.actual_end = actual_end
                existing_ef.reason = reason
                existing_ef.recorded_by = user_id
            else:
                db.add(
                    ShiftEarlyFinishLog(
                        company_id=company.id,
                        assignment_id=a.id,
                        guard_id=a.guard_id,
                        site_id=a.site_id,
                        shift_date=a.date,
                        shift_start=a.shift_start,
                        scheduled_end=a.shift_end,
                        actual_end=actual_end,
                        reason=reason,
                        recorded_by=user_id,
                    )
                )
        # A late finish adds no overtime: the hours stop at the shift's end unless
        # overtime is recorded by hand. The record shows as booked off late instead.
    else:
        recorded = (att.status or "").strip().lower()
        if recorded in CANCELLED_STATUSES:
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "shift_cancelled",
                    "message": "This shift has been cancelled.",
                },
            )
        if att.booked_off_at:
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "already_completed",
                    "message": "This shift is already clocked out.",
                },
            )
        if att.booked_at:
            if mobile_client:
                return _att_out(att, site=site, accuracy=accuracy)
            out = _att_out(att, site=site, accuracy=accuracy)
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "already_clocked_in",
                    "message": "This shift is already clocked in.",
                    "attendance_id": out.id,
                    "assignment_id": out.assignment_id,
                    "status": out.status,
                    "booked_at": out.booked_at.isoformat() if out.booked_at else None,
                    "booked_off_at": out.booked_off_at.isoformat() if out.booked_off_at else None,
                },
            )
        att.booked_at = now_utc
        att.clock_in_method = clock_method
        att.clock_in_distance_m = distance_m
        clock_event = "in"
        if is_late_arrival:
            att.status = "late"
            late_mins = max(
                1,
                int((now - shift_dt.replace(tzinfo=None)).total_seconds() // 60),
            )
            existing_late = (
                db.query(ShiftLateLog)
                .filter(ShiftLateLog.assignment_id == a.id)
                .first()
            )
            actual_start = _hhmm(now)
            if existing_late:
                existing_late.actual_start = actual_start
                existing_late.late_minutes = late_mins
                existing_late.note = reason or existing_late.note
                existing_late.recorded_by = user_id
            else:
                db.add(
                    ShiftLateLog(
                        company_id=company.id,
                        assignment_id=a.id,
                        guard_id=a.guard_id,
                        site_id=a.site_id,
                        shift_date=a.date,
                        scheduled_start=a.shift_start or _hhmm(shift_dt),
                        actual_start=actual_start,
                        late_minutes=late_mins,
                        note=reason or None,
                        recorded_by=user_id,
                    )
                )
        else:
            # Preserve a status already set by an authorised web user when it is
            # already a booked-on status; otherwise mark on time.
            if (att.status or "").strip().lower() not in {"on_time", "late", "present", "booked_on"}:
                att.status = "on_time"

    if reason:
        att.note = _append_note(att.note, reason)

    if lat is not None and lng is not None:
        captured = data.captured_at.isoformat() if data.captured_at else now_utc.isoformat()
        acc_part = f" ±{float(accuracy):.1f}m" if accuracy is not None else ""
        loc_name = (getattr(data, "location_name", None) or "").strip()
        # Keep the GPS place name only when the phone resolved this fix. Substituting
        # the site address would label a distant coordinate as if it were on site.
        if not data.book_off:
            att.latitude = float(lat)
            att.longitude = float(lng)
            if loc_name:
                att.location_name = loc_name[:255]
            if accuracy is not None:
                try:
                    att.accuracy_m = float(accuracy)
                except (TypeError, ValueError, AttributeError):
                    pass
        gps_label = f"{loc_name} ({float(lat):.6f},{float(lng):.6f})" if loc_name else f"{float(lat):.6f},{float(lng):.6f}"
        gps_note = f"GPS {gps_label}{acc_part} @ {captured}"
        if data.device_id:
            gps_note = f"{gps_note} device={data.device_id}"
        att.note = _append_note(att.note, gps_note)

    att.updated_by_user_id = user_id

    if clock_event is not None:
        try:
            from app.services.clock_event_notify_service import notify_oversight_clock_event

            # Ensure relationships are available for recipient/site labels.
            if a.guard is None and a.guard_id:
                a.guard = db.query(Guard).filter(Guard.id == a.guard_id).first()
            if a.site is None and a.site_id:
                a.site = site
            notify_oversight_clock_event(
                db,
                company=company,
                assignment=a,
                book_off=clock_event == "out",
                event_at_utc=now_utc,
                actor_user_id=user_id,
                late=bool(is_late_arrival and clock_event == "in"),
                early_finish=bool(is_early_finish and clock_event == "out"),
                late_off=bool(is_late_finish and clock_event == "out"),
            )
        except Exception:
            # Attendance must succeed even if oversight push fails.
            logger.exception(
                "clock_event notify failed assignment=%s event=%s",
                a.id,
                clock_event,
            )

    db.commit()
    db.refresh(att)
    att = (
        db.query(Attendance)
        .options(joinedload(Attendance.updated_by))
        .filter(Attendance.id == att.id)
        .first()
    )
    return _att_out(att, site=site, accuracy=accuracy)


def get_late_summary(db: Session, user_id: int, start: Optional[date] = None, end: Optional[date] = None) -> List[Attendance]:
    company = get_company_by_user_id(db, user_id)
    q = (
        db.query(Attendance)
        .options(joinedload(Attendance.updated_by))
        .join(Assignment)
        .join(Guard)
        .join(Site, Assignment.site_id == Site.id)
        .filter(
            Guard.company_id == company.id,
            Attendance.status == "late",
        )
    )
    q = _scope_for_portal_user(db, user_id, q)
    if start:
        q = q.filter(Assignment.date >= start)
    if end:
        q = q.filter(Assignment.date <= end)
    return [_att_out(a) for a in q.all()]


def update_attendance(db: Session, attendance_id: int, data: AttendanceUpdate, user_id: int) -> Attendance:
    user = db.query(User).filter(User.id == user_id).first()
    from app.services.portal_access import assert_not_portal_role

    if user:
        assert_not_portal_role(user)
    att = _get_owned_attendance(db, attendance_id, user_id)
    payload = data.model_dump(exclude_unset=True) if hasattr(data, "model_dump") else data.dict(exclude_unset=True)
    if "status" in payload and payload["status"] is not None:
        payload["status"] = _normalize_status(payload["status"])
    if "note" in payload and payload["note"] is not None:
        payload["note"] = str(payload["note"]).strip() or None
    if "status" in payload:
        note = payload.get("note", att.note)
        status = payload.get("status", att.status)
        if status != "on_time" and not (note or "").strip():
            raise HTTPException(status_code=400, detail=NOTE_REQUIRED_DETAIL)
        # Re-derive the agreed hours from the status being saved, so switching a shift
        # off "cancelled_paid" clears the figures even when the caller left them out.
        payload["paid_hours"] = validated_paid_hours(
            status, payload.get("paid_hours", att.paid_hours)
        )
        payload["client_hours"] = validated_client_hours(
            status, payload.get("client_hours", att.client_hours)
        )
    if "status" in payload or "cancel_reason" in payload:
        payload["cancel_reason"] = validated_cancel_reason(
            payload.get("status", att.status), payload.get("cancel_reason", att.cancel_reason)
        )
    now = _utc_now()
    if "booked_at" in payload and payload["booked_at"] is not None:
        if _as_utc_naive(payload["booked_at"]) > now:
            raise HTTPException(status_code=400, detail="Booked on cannot be in the future")
    if "booked_off_at" in payload and payload["booked_off_at"] is not None:
        if _as_utc_naive(payload["booked_off_at"]) > now:
            raise HTTPException(status_code=400, detail="Booked off cannot be in the future")
    # A time typed in by the office is no longer the one GPS or the QR code vouched for.
    for field, event in (("booked_at", "clock_in"), ("booked_off_at", "clock_out")):
        if field not in payload:
            continue
        old, new = getattr(att, field), payload[field]
        if (old and _as_utc_naive(old)) != (new and _as_utc_naive(new)):
            setattr(att, f"{event}_method", "office" if new else None)
            setattr(att, f"{event}_distance_m", None)
    for k, v in payload.items():
        setattr(att, k, v)
    att.updated_by_user_id = user_id
    db.commit()
    db.refresh(att)
    att = (
        db.query(Attendance)
        .options(joinedload(Attendance.updated_by))
        .filter(Attendance.id == att.id)
        .first()
    )
    return _att_out(att)


def upsert_attendance_by_shift(db: Session, user_id: int, data: AttendanceByShiftRequest) -> Attendance:
    company = get_company_by_user_id(db, user_id)
    user = db.query(User).filter(User.id == user_id).first()
    from app.services.portal_access import assert_not_client_portal, visible_assignment_or_404

    if user:
        assert_not_client_portal(user)
    status = _normalize_status(data.status)
    note = (data.note or "").strip()
    if status != "on_time" and not note:
        raise HTTPException(status_code=400, detail=NOTE_REQUIRED_DETAIL)
    paid_hours = validated_paid_hours(status, data.paid_hours)
    client_hours = validated_client_hours(status, data.client_hours)
    cancel_reason = validated_cancel_reason(status, data.cancel_reason)
    a = find_assignment(db, company.id, data.guard_id, data.date, data.shift_start, data.site_name or "")
    if not a:
        a = _ensure_assignment_from_published_rota(
            db, user_id, company.id, data.guard_id, data.date, data.shift_start, data.site_name or ""
        )
    if not a:
        raise HTTPException(status_code=404, detail="Assignment not found for this shift (publish the rota first)")
    if user:
        visible_assignment_or_404(db, user, a.id, company.id)
    att = (
        db.query(Attendance)
        .filter(Attendance.assignment_id == a.id, Attendance.guard_id == a.guard_id)
        .first()
    )
    if not att:
        att = Attendance(assignment_id=a.id, guard_id=a.guard_id)
        db.add(att)
        db.flush()
    att.status = status
    att.note = note or None
    att.paid_hours = paid_hours
    att.client_hours = client_hours
    # A caller that does not send a reason leaves the recorded one alone.
    att.cancel_reason = cancel_reason if data.cancel_reason else validated_cancel_reason(status, att.cancel_reason)
    att.updated_by_user_id = user_id
    if status != "late":
        # No longer late (e.g. Late corrected to On time): drop the lateness and put the
        # rota'd start back, so the status and the hours are the full shift again.
        scheduled = None
        for log in db.query(ShiftLateLog).filter(ShiftLateLog.assignment_id == a.id).all():
            if not scheduled and (log.scheduled_start or "").strip():
                scheduled = log.scheduled_start.strip()
            db.delete(log)
        if scheduled and (a.shift_start or "").strip() != scheduled:
            a.shift_start = scheduled
    arrived = (
        arrival_booked_at(a.date, a.shift_start, data.arrived_at, _company_zone(company))
        if status == LAST_MIN_COVER
        else None
    )
    if status in ("absent", "no_show") or status in CANCELLED_STATUSES:
        pass
    elif arrived is not None:
        # A last-minute booking states when they got there: that is the book-on.
        att.booked_at = arrived
        att.clock_in_method = "office"
        att.clock_in_distance_m = None
    elif status in ("late", LAST_MIN_COVER) and not att.booked_at:
        att.booked_at = datetime.utcnow()
    elif status == "on_time" and not att.booked_at:
        att.booked_at = datetime.utcnow()
    if status in ("absent", "no_show") or status in CANCELLED_STATUSES or data.clear_clock_out:
        att.booked_off_at = None
        att.clock_out_method = None
        att.clock_out_distance_m = None
    elif (data.clock_out or "").strip():
        off = clock_out_at(a, data.clock_out, _company_zone(company))
        if off is None:
            raise HTTPException(status_code=400, detail="Enter the clock out time as HH:MM")
        att.booked_off_at = off
        att.clock_out_method = "office"
        att.clock_out_distance_m = None
    db.commit()
    db.refresh(att)
    att = (
        db.query(Attendance)
        .options(joinedload(Attendance.updated_by))
        .filter(Attendance.id == att.id)
        .first()
    )
    return _att_out(att)


def _ensure_assignment_from_published_rota(
    db: Session,
    user_id: int,
    company_id: int,
    guard_id: int,
    shift_date: date,
    shift_start: str,
    site_name: str,
):
    from app.models import RotaPlan
    from app.services import rota_plan_service

    # Prefer plans that already have assignments for this guard (actively published).
    plan_ids = [
        int(r[0])
        for r in (
            db.query(Assignment.rota_plan_id)
            .filter(
                Assignment.guard_id == guard_id,
                Assignment.rota_plan_id.isnot(None),
            )
            .distinct()
            .all()
        )
        if r[0] is not None
    ]
    # Also consider published plans covering this date (in case assignments were wiped).
    covering = (
        db.query(RotaPlan)
        .filter(
            RotaPlan.company_id == company_id,
            RotaPlan.status == "published",
            RotaPlan.start_date <= shift_date,
            RotaPlan.end_date >= shift_date,
        )
        .all()
    )
    for p in covering:
        if p.id not in plan_ids:
            plan_ids.append(p.id)

    for plan_id in plan_ids:
        try:
            rota_plan_service.publish_rota_plan(db, user_id, plan_id, guard_id=guard_id)
        except HTTPException:
            continue
        a = find_assignment(db, company_id, guard_id, shift_date, shift_start, site_name)
        if a:
            return a
    return None


def sync_published_plan_attendance(db: Session, user_id: int, plan) -> None:
    if plan.status != "published" or not plan.planner_data:
        return
    try:
        payload = json.loads(plan.planner_data)
    except (json.JSONDecodeError, TypeError):
        return
    company = get_company_by_user_id(db, user_id)
    shifts = payload.get("shifts") or {}
    changed = False
    records = (payload.get("attendance") or {}).items()
    # Every save of a published rota runs this, so the lookups are loaded in bulk rather
    # than two queries per marked shift.
    from app.services.shift_adjustment_service import AssignmentFinder

    want_guards: set[int] = set()
    want_dates: set[date] = set()
    for key, _rec in records:
        parts = str(key).split(":", 2)
        try:
            want_guards.add(int(parts[0]))
            want_dates.add(date.fromisoformat(parts[1]))
        except (TypeError, ValueError, IndexError):
            continue
    finder = AssignmentFinder(db, company.id, want_guards, want_dates)
    found_ids = finder.assignment_ids()
    existing: dict[tuple[int, int], Attendance] = {}
    if found_ids:
        for att in (
            db.query(Attendance)
            .filter(Attendance.assignment_id.in_(found_ids))
            .order_by(Attendance.id.desc())
            .all()
        ):
            existing[(att.assignment_id, att.guard_id)] = att
    for key, record in records:
        if not isinstance(record, dict):
            continue
        parts = str(key).split(":", 2)
        if len(parts) != 3:
            continue
        guard_raw, day_raw, index_raw = parts
        try:
            guard_id = int(guard_raw)
            shift_date = date.fromisoformat(day_raw)
            shift_index = int(index_raw)
            shift = shifts[guard_raw][day_raw][shift_index]
        except (TypeError, ValueError, KeyError, IndexError):
            continue
        if not isinstance(shift, dict):
            continue
        status_raw = str(record.get("status") or "").strip()
        if not status_raw:
            continue
        try:
            status = _normalize_status(status_raw)
        except HTTPException:
            continue
        # A missing note is not a reason to drop the status. The note is required at the
        # point of entry; dropping it here instead left the shift reading as unmarked
        # everywhere and prompting to be marked all over again.
        note = (record.get("note") or "").strip()
        scheduled_start = shift.get("scheduledStart") or shift.get("start") or ""
        assignment = finder.find(guard_id, shift_date, scheduled_start, shift.get("site") or "")
        if not assignment:
            continue
        attendance = existing.get((assignment.id, guard_id))
        if not attendance:
            attendance = Attendance(assignment_id=assignment.id, guard_id=guard_id)
            db.add(attendance)
            existing[(assignment.id, guard_id)] = attendance
        attendance.status = status
        attendance.note = note or None
        attendance.cancel_reason = planner_cancel_reason(
            status, record.get("cancelReason") or attendance.cancel_reason
        )
        attendance.updated_by_user_id = user_id
        if status in {"on_time", "late"} and not attendance.booked_at:
            attendance.booked_at = datetime.utcnow()
        changed = True
    if changed:
        db.commit()


def _purge_attendance_for_assignment(
    db: Session, user_id: int, company_id: int, assignment: Assignment
) -> bool:
    from app.services import shift_audit_service
    from app.services.rota_plan_service import strip_assignment_attendance

    late_logs = (
        db.query(ShiftLateLog).filter(ShiftLateLog.assignment_id == assignment.id).all()
    )
    att = (
        db.query(Attendance)
        .filter(Attendance.assignment_id == assignment.id, Attendance.guard_id == assignment.guard_id)
        .first()
    )
    if not att and not late_logs:
        return False
    before = shift_audit_service.snapshot_from_assignment(assignment)
    if att:
        before["attendance_status"] = att.status
        before["booked_at"] = att.booked_at.isoformat() if att.booked_at else None
        before["booked_off_at"] = att.booked_off_at.isoformat() if att.booked_off_at else None
        before["paid_hours"] = att.paid_hours
    scheduled = None
    for log in late_logs:
        if not scheduled and (log.scheduled_start or "").strip():
            scheduled = log.scheduled_start.strip()
        db.delete(log)
    if att:
        db.delete(att)
    if scheduled and (assignment.shift_start or "").strip() != scheduled:
        assignment.shift_start = scheduled
    strip_assignment_attendance(db, assignment)
    shift_audit_service.log_assignment_event(
        db,
        company_id=company_id,
        user_id=user_id,
        action="attendance_cleared",
        assignment=assignment,
        before=before,
        after=shift_audit_service.snapshot_from_assignment(assignment),
    )
    return True


def clear_attendance_by_shift(db: Session, user_id: int, data: AttendanceClearByShiftRequest) -> None:
    from app.services.portal_access import assert_not_portal_role

    user = db.query(User).filter(User.id == user_id).first()
    if user:
        assert_not_portal_role(user)
    company = get_company_by_user_id(db, user_id)
    starts = []
    raw = (data.shift_start or "").strip()
    if raw:
        starts.append(raw)
        if len(raw) >= 5:
            starts.append(raw[:5])
    a = None
    seen = set()
    for start in starts:
        if start in seen:
            continue
        seen.add(start)
        a = find_assignment(db, company.id, data.guard_id, data.date, start, data.site_name or "")
        if a:
            break
    if not a:
        return
    if user:
        from app.services.portal_access import visible_assignment_or_404

        visible_assignment_or_404(db, user, a.id, company.id)
    _purge_attendance_for_assignment(db, user_id, company.id, a)
    db.commit()


def delete_attendance(db: Session, attendance_id: int, user_id: int) -> None:
    user = db.query(User).filter(User.id == user_id).first()
    from app.services.portal_access import assert_not_portal_role

    if user:
        assert_not_portal_role(user)
    att = _get_owned_attendance(db, attendance_id, user_id)
    assignment = (
        db.query(Assignment)
        .options(joinedload(Assignment.guard), joinedload(Assignment.site))
        .filter(Assignment.id == att.assignment_id)
        .first()
    )
    company = get_company_by_user_id(db, user_id)
    if assignment:
        _purge_attendance_for_assignment(db, user_id, company.id, assignment)
    else:
        db.delete(att)
    db.commit()
