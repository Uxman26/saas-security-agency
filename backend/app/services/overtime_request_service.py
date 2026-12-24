"""Overtime requests: staff ask, a manager approves or rejects.

A request changes nothing until it is approved. Approval does what recording overtime on
the rota does: it writes a ShiftOvertimeLog (payable hours run to its end, see
attendance_service.compute_worked_hours) and moves the shift's end on the rota, keeping
the scheduled end beside it. Scheduled times on the assignment and the clock records are
never rewritten.

Rules:
  * One pending request per shift.
  * Each request runs on from where the shift currently ends (its scheduled end, or the
    end of overtime already recorded), so approved periods cannot overlap.
  * A request is decided once. Approval takes a row lock and sets ``overtime_log_id``,
    so approving twice cannot pay twice.
  * Approval and rejection both need a reason, kept on the request with who decided and when.
  * Rejection leaves hours alone and flags the time for payroll review.
  * The assignment keeps its original scheduled end. The approved end is the shift's
    current end everywhere times are shown, and the original start and end stay on the request.
"""

from __future__ import annotations

import json
import logging
from datetime import date, datetime, timedelta, timezone
from typing import Iterable, Optional

from fastapi import HTTPException
from sqlalchemy.orm import Session, joinedload

from app.models import (
    AppNotification,
    Assignment,
    Attendance,
    Company,
    Guard,
    OvertimeRequest,
    RotaPlan,
    ShiftOvertimeLog,
    Site,
    User,
)
from app.services.company_service import get_company_by_user_id
from app.services.shift_adjustment_service import _elapsed_mins, _norm_hhmm

logger = logging.getLogger(__name__)

PENDING, APPROVED, REJECTED, CANCELLED = "pending", "approved", "rejected", "cancelled"
STATUSES = (PENDING, APPROVED, REJECTED, CANCELLED)

KIND_REQUESTED = "overtime_request"
KIND_APPROVED = "overtime_approved"
KIND_REJECTED = "overtime_rejected"
ENTITY = "overtime_request"

# Longest single request. A whole extra shift is not overtime; it is a new shift.
MAX_OVERTIME_MINUTES = 12 * 60
# Clocks differ a little between phones and the server.
FUTURE_TOLERANCE = timedelta(minutes=5)


# --- small helpers ----------------------------------------------------------------------


def _user(db: Session, user_id: int) -> Optional[User]:
    return db.query(User).filter(User.id == user_id).first()


def _user_name(u: Optional[User]) -> Optional[str]:
    if u is None:
        return None
    return (getattr(u, "full_name", None) or getattr(u, "name", None) or u.email or "").strip() or None


def _is_portal(user: Optional[User]) -> bool:
    from app.services.portal_access import is_portal_role

    return bool(user and is_portal_role(user))


def _parse_hhmm(t: Optional[str]) -> Optional[str]:
    """'9:5' / '09:05:00' → '09:05'; None when it is not a time of day."""
    raw = (t or "").strip()
    if not raw:
        return None
    try:
        parts = raw.split(":")
        h, m = int(parts[0]), int(parts[1]) if len(parts) > 1 else 0
    except (ValueError, IndexError):
        return None
    if not (0 <= h <= 23 and 0 <= m <= 59):
        return None
    return f"{h:02d}:{m:02d}"


def _shift_minutes(start: Optional[str], end: Optional[str], break_minutes: int) -> int:
    span = _elapsed_mins(start, end, full_day_on_zero=True)
    return max(0, span - max(0, int(break_minutes or 0)))


def _end_datetime(shift_date: date, start: Optional[str], end: str) -> datetime:
    """Wall-clock datetime of ``end`` on the shift that starts ``start`` on ``shift_date``."""
    h, m = (int(x) for x in (_norm_hhmm(start) or "00:00").split(":"))
    begin = datetime(shift_date.year, shift_date.month, shift_date.day, h, m)
    return begin + timedelta(minutes=_elapsed_mins(start, end))


def _add_history(r: OvertimeRequest, user: Optional[User], action: str, detail: str = "") -> None:
    try:
        rows = json.loads(r.history or "[]")
        if not isinstance(rows, list):
            rows = []
    except (TypeError, ValueError):
        rows = []
    rows.append(
        {
            "at": datetime.now(timezone.utc).isoformat(),
            "by": user.id if user else None,
            "by_name": _user_name(user),
            "action": action,
            "detail": detail or None,
        }
    )
    r.history = json.dumps(rows)


def _mins_label(m: int) -> str:
    m = max(0, int(m or 0))
    h, mm = divmod(m, 60)
    if h and mm:
        return f"{h}h {mm}m"
    return f"{h}h" if h else f"{mm} minutes"


# --- where a shift ends now -------------------------------------------------------------


def _latest_recorded_overtime(db: Session, assignment: Assignment) -> Optional[ShiftOvertimeLog]:
    from app.services.attendance_service import recorded_overtime

    log = (
        db.query(ShiftOvertimeLog)
        .filter(ShiftOvertimeLog.assignment_id == assignment.id)
        .order_by(ShiftOvertimeLog.id.desc())
        .first()
    )
    att = _attendance(db, assignment)
    return recorded_overtime(log, att)


def _attendance(db: Session, assignment: Assignment) -> Optional[Attendance]:
    return (
        db.query(Attendance)
        .filter(Attendance.assignment_id == assignment.id, Attendance.guard_id == assignment.guard_id)
        .first()
    )


def current_end(db: Session, assignment: Assignment) -> str:
    """Where the shift ends today: recorded overtime's end, else the scheduled end."""
    log = _latest_recorded_overtime(db, assignment)
    if log and log.new_end:
        return _norm_hhmm(log.new_end)
    return _norm_hhmm(assignment.shift_end)


# --- loading and access -----------------------------------------------------------------


def _assignment_for(db: Session, company: Company, user: User, assignment_id: int) -> Assignment:
    from app.services.portal_access import (
        assert_not_client_portal,
        filter_assignments_for_user,
        is_staff_portal_user,
        get_linked_guard,
    )

    assert_not_client_portal(user)
    q = (
        db.query(Assignment)
        .join(Guard)
        .options(joinedload(Assignment.guard), joinedload(Assignment.site))
        .filter(Assignment.id == assignment_id, Guard.company_id == company.id)
    )
    if _is_portal(user):
        q = filter_assignments_for_user(db, user, q)
    a = q.first()
    if not a:
        raise HTTPException(status_code=404, detail="Shift not found")
    if _is_portal(user) and is_staff_portal_user(user):
        linked = get_linked_guard(db, user)
        if not linked or linked.id != a.guard_id:
            raise HTTPException(status_code=404, detail="Shift not found")
    return a


def _get(db: Session, company_id: int, request_id: int, *, lock: bool = False) -> OvertimeRequest:
    q = db.query(OvertimeRequest).filter(OvertimeRequest.id == request_id, OvertimeRequest.company_id == company_id)
    if lock:
        q = q.with_for_update()
    r = q.first()
    if not r:
        raise HTTPException(status_code=404, detail="Overtime request not found")
    return r


def _require_manager(user: Optional[User]) -> None:
    if user is None or _is_portal(user):
        raise HTTPException(status_code=403, detail="Only managers can decide overtime requests")


# --- responses --------------------------------------------------------------------------


def _clock_out_label(company: Company, at: Optional[datetime]) -> Optional[str]:
    if at is None:
        return None
    from app.services import timezone_service

    aware = at if at.tzinfo is not None else at.replace(tzinfo=timezone.utc)
    zone = timezone_service.zone_for_company(company)
    return aware.astimezone(zone).strftime("%H:%M")


def to_response(db: Session, company: Company, r: OvertimeRequest, users: Optional[dict] = None):
    from app.schemas import OvertimeRequestHistoryEntry, OvertimeRequestResponse

    users = users if users is not None else {}

    def name_of(uid: Optional[int]) -> Optional[str]:
        if uid is None:
            return None
        if uid not in users:
            users[uid] = _user(db, uid)
        return _user_name(users[uid])

    try:
        hist = [OvertimeRequestHistoryEntry(**h) for h in json.loads(r.history or "[]") if isinstance(h, dict)]
    except (TypeError, ValueError):
        hist = []
    brk = int(r.break_minutes or 0)
    final_end = r.approved_end if r.status == APPROVED and r.approved_end else r.requested_end
    return OvertimeRequestResponse(
        id=r.id,
        assignment_id=r.assignment_id,
        guard_id=r.guard_id,
        guard_name=(r.guard.full_name if r.guard else "") or "",
        site_id=r.site_id,
        site_name=(r.site.name if r.site else "") or "",
        rota_plan_id=r.rota_plan_id,
        shift_date=r.shift_date,
        shift_start=r.shift_start,
        scheduled_end=r.scheduled_end,
        base_end=r.base_end,
        break_minutes=brk,
        requested_end=r.requested_end,
        requested_minutes=r.requested_minutes,
        reason=r.reason,
        clock_out_at=r.clock_out_at,
        clock_out=_clock_out_label(company, r.clock_out_at),
        status=r.status,
        requested_by=r.requested_by,
        requested_by_name=name_of(r.requested_by),
        created_at=r.created_at,
        approved_end=r.approved_end,
        approved_minutes=r.approved_minutes,
        bill_client=r.bill_client,
        reviewed_by=r.reviewed_by,
        reviewed_by_name=name_of(r.reviewed_by),
        reviewed_at=r.reviewed_at,
        review_note=r.review_note,
        payroll_review=bool(r.payroll_review),
        payroll_reviewed_at=r.payroll_reviewed_at,
        original_hours=round(_shift_minutes(r.shift_start, r.base_end, brk) / 60, 2),
        revised_hours=round(_shift_minutes(r.shift_start, final_end, brk) / 60, 2),
        history=hist,
    )


# --- staff: ask -------------------------------------------------------------------------


def create_request(db: Session, user_id: int, assignment_id: int, actual_end: str, reason: str) -> OvertimeRequest:
    company = get_company_by_user_id(db, user_id)
    user = _user(db, user_id)
    if user is None:
        raise HTTPException(status_code=401, detail="Not signed in")
    reason = (reason or "").strip()
    if not reason:
        raise HTTPException(status_code=400, detail="A reason is required")
    end = _parse_hhmm(actual_end)
    if not end:
        raise HTTPException(status_code=400, detail="Enter the time you finished, as HH:MM")

    a = _assignment_for(db, company, user, assignment_id)
    # Lock the shift so two requests sent at once cannot both get past the duplicate check.
    db.query(Assignment).filter(Assignment.id == a.id).with_for_update().first()

    open_one = (
        db.query(OvertimeRequest)
        .filter(OvertimeRequest.assignment_id == a.id, OvertimeRequest.status == PENDING)
        .first()
    )
    if open_one:
        raise HTTPException(
            status_code=409,
            detail="There is already an overtime request waiting for this shift. Wait for a decision, or cancel it first.",
        )

    base = current_end(db, a)
    start = _norm_hhmm(a.shift_start)
    base_elapsed = _elapsed_mins(start, base, full_day_on_zero=True)
    end_elapsed = _elapsed_mins(start, end)
    minutes = end_elapsed - base_elapsed
    if minutes <= 0:
        raise HTTPException(
            status_code=400,
            detail=f"The finish time must be after the end of the shift ({base}).",
        )
    if minutes > MAX_OVERTIME_MINUTES:
        raise HTTPException(
            status_code=400,
            detail=f"Overtime cannot be more than {MAX_OVERTIME_MINUTES // 60} hours. Ask a manager to add a shift instead.",
        )

    from app.services import timezone_service

    zone = timezone_service.zone_for_company(company)
    now_local = datetime.now(timezone.utc).astimezone(zone).replace(tzinfo=None)
    att = _attendance(db, a)
    still_on_shift = bool(att and att.booked_at and not att.booked_off_at)
    shift_started = _end_datetime(a.date, start, start) <= now_local + FUTURE_TOLERANCE
    # Extend Time is asked for while the guard is still clocked in, so the new finish
    # is allowed to be later today. After clock-out, only time already worked can be claimed.
    if _end_datetime(a.date, start, end) > now_local + FUTURE_TOLERANCE and not (still_on_shift and shift_started):
        raise HTTPException(status_code=400, detail="Overtime can only be requested once it has been worked.")

    r = OvertimeRequest(
        company_id=company.id,
        assignment_id=a.id,
        guard_id=a.guard_id,
        site_id=a.site_id,
        rota_plan_id=a.rota_plan_id,
        shift_date=a.date,
        shift_start=start,
        scheduled_end=_norm_hhmm(a.shift_end),
        base_end=base,
        break_minutes=int(a.break_minutes or 0),
        requested_end=end,
        requested_minutes=minutes,
        reason=reason[:1000],
        clock_out_at=att.booked_off_at if att else None,
        status=PENDING,
        requested_by=user.id,
    )
    _add_history(r, user, "requested", f"{base} → {end} (+{_mins_label(minutes)}): {reason[:300]}")
    db.add(r)
    db.flush()
    _notify_managers(db, company, r, a)
    db.commit()
    db.refresh(r)
    return r


def cancel_request(db: Session, user_id: int, request_id: int) -> OvertimeRequest:
    company = get_company_by_user_id(db, user_id)
    user = _user(db, user_id)
    r = _get(db, company.id, request_id, lock=True)
    if _is_portal(user) and r.requested_by != user_id:
        raise HTTPException(status_code=404, detail="Overtime request not found")
    if r.status != PENDING:
        raise HTTPException(status_code=409, detail="Only a request that is still waiting can be cancelled.")
    r.status = CANCELLED
    _add_history(r, user, "cancelled")
    db.commit()
    db.refresh(r)
    return r


# --- managers: decide -------------------------------------------------------------------


def approve_request(
    db: Session,
    user_id: int,
    request_id: int,
    *,
    approved_end: Optional[str],
    bill_client: bool,
    note: Optional[str],
) -> OvertimeRequest:
    company = get_company_by_user_id(db, user_id)
    user = _user(db, user_id)
    _require_manager(user)
    r = _get(db, company.id, request_id, lock=True)
    if r.status != PENDING:
        raise HTTPException(status_code=409, detail=f"This request has already been {r.status}.")
    note = (note or "").strip()
    if not note:
        raise HTTPException(status_code=400, detail="A reason is required to approve overtime")
    a = None
    if r.assignment_id:
        a = db.query(Assignment).options(joinedload(Assignment.site)).filter(Assignment.id == r.assignment_id).first()
    if a is None:
        raise HTTPException(status_code=409, detail="The shift for this request no longer exists. Reject it instead.")

    # Someone may have recorded or approved other overtime since this was asked for.
    now_end = current_end(db, a)
    if now_end != r.base_end:
        raise HTTPException(
            status_code=409,
            detail=(
                f"The shift's end has changed since this was requested (it now ends at {now_end}). "
                "Reject this request and ask for a new one."
            ),
        )

    end = _parse_hhmm(approved_end) if approved_end else r.requested_end
    if not end:
        raise HTTPException(status_code=400, detail="Enter the approved finish time as HH:MM")
    start = r.shift_start
    minutes = _elapsed_mins(start, end) - _elapsed_mins(start, r.base_end, full_day_on_zero=True)
    if minutes <= 0:
        raise HTTPException(status_code=400, detail=f"The approved finish must be after {r.base_end}.")
    if minutes > MAX_OVERTIME_MINUTES:
        raise HTTPException(status_code=400, detail=f"Overtime cannot be more than {MAX_OVERTIME_MINUTES // 60} hours.")

    if end != r.requested_end:
        _add_history(
            r,
            user,
            "amended",
            f"{r.requested_end} (+{_mins_label(r.requested_minutes)}) → {end} (+{_mins_label(minutes)})",
        )

    log = ShiftOvertimeLog(
        company_id=company.id,
        assignment_id=a.id,
        guard_id=a.guard_id,
        site_id=a.site_id,
        shift_date=a.date,
        shift_start=a.shift_start,
        scheduled_end=r.scheduled_end,
        new_end=end,
        reason=f"{r.reason} (overtime request #{r.id})"[:1000],
        recorded_by=user.id,
    )
    db.add(log)
    db.flush()

    _apply_to_rota(db, company, user, r, a, end, bill_client)

    r.status = APPROVED
    r.approved_end = end
    r.approved_minutes = minutes
    r.bill_client = bool(bill_client)
    r.reviewed_by = user.id
    r.reviewed_at = datetime.now(timezone.utc)
    r.review_note = note[:1000]
    r.overtime_log_id = log.id
    _add_history(
        r,
        user,
        "approved",
        f"+{_mins_label(minutes)} to {end}; client {'billed' if bill_client else 'not billed'}"
        + (f"; {r.review_note}" if r.review_note else ""),
    )
    _notify_staff(db, company, r, approved=True)
    db.commit()
    db.refresh(r)
    return r


def reject_request(db: Session, user_id: int, request_id: int, reason: str) -> OvertimeRequest:
    company = get_company_by_user_id(db, user_id)
    user = _user(db, user_id)
    _require_manager(user)
    reason = (reason or "").strip()
    if not reason:
        raise HTTPException(status_code=400, detail="A reason is required to reject overtime")
    r = _get(db, company.id, request_id, lock=True)
    if r.status != PENDING:
        raise HTTPException(status_code=409, detail=f"This request has already been {r.status}.")
    r.status = REJECTED
    r.reviewed_by = user.id
    r.reviewed_at = datetime.now(timezone.utc)
    r.review_note = reason[:1000]
    # The time was still worked (or claimed): payroll decides what the law requires.
    r.payroll_review = True
    _add_history(r, user, "rejected", reason[:300])
    _notify_staff(db, company, r, approved=False)
    db.commit()
    db.refresh(r)
    return r


def mark_payroll_reviewed(db: Session, user_id: int, request_id: int) -> OvertimeRequest:
    company = get_company_by_user_id(db, user_id)
    user = _user(db, user_id)
    _require_manager(user)
    r = _get(db, company.id, request_id, lock=True)
    if not r.payroll_review:
        return r
    r.payroll_review = False
    r.payroll_reviewed_by = user.id
    r.payroll_reviewed_at = datetime.now(timezone.utc)
    _add_history(r, user, "payroll_reviewed")
    db.commit()
    db.refresh(r)
    return r


# --- lists ------------------------------------------------------------------------------


def list_requests(
    db: Session,
    user_id: int,
    *,
    status: Optional[str] = None,
    payroll_review: Optional[bool] = None,
    guard_id: Optional[int] = None,
    rota_plan_id: Optional[int] = None,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    limit: int = 500,
) -> list[OvertimeRequest]:
    company = get_company_by_user_id(db, user_id)
    user = _user(db, user_id)
    q = (
        db.query(OvertimeRequest)
        .options(joinedload(OvertimeRequest.guard), joinedload(OvertimeRequest.site))
        .filter(OvertimeRequest.company_id == company.id)
    )
    if _is_portal(user):
        from app.services.portal_access import get_linked_guard, is_staff_portal_user

        linked = get_linked_guard(db, user) if is_staff_portal_user(user) else None
        if linked is None:
            return []
        q = q.filter(OvertimeRequest.guard_id == linked.id)
    if status and status != "all":
        if status not in STATUSES:
            raise HTTPException(status_code=400, detail="Unknown status")
        q = q.filter(OvertimeRequest.status == status)
    if payroll_review is not None:
        q = q.filter(OvertimeRequest.payroll_review.is_(bool(payroll_review)))
    if guard_id:
        q = q.filter(OvertimeRequest.guard_id == guard_id)
    if rota_plan_id:
        q = q.filter(OvertimeRequest.rota_plan_id == rota_plan_id)
    if start_date:
        q = q.filter(OvertimeRequest.shift_date >= start_date)
    if end_date:
        q = q.filter(OvertimeRequest.shift_date <= end_date)
    return q.order_by(OvertimeRequest.created_at.desc(), OvertimeRequest.id.desc()).limit(max(1, min(limit, 2000))).all()


def counts(db: Session, user_id: int) -> dict[str, int]:
    from sqlalchemy import func

    company = get_company_by_user_id(db, user_id)
    rows = (
        db.query(OvertimeRequest.status, func.count(OvertimeRequest.id))
        .filter(OvertimeRequest.company_id == company.id)
        .group_by(OvertimeRequest.status)
        .all()
    )
    out = {s: 0 for s in (PENDING, APPROVED, REJECTED)}
    for st, n in rows:
        if st in out:
            out[st] = int(n)
    out["payroll_review"] = (
        db.query(func.count(OvertimeRequest.id))
        .filter(OvertimeRequest.company_id == company.id, OvertimeRequest.payroll_review.is_(True))
        .scalar()
        or 0
    )
    return out


# --- the rota ---------------------------------------------------------------------------


def _apply_to_rota(
    db: Session, company: Company, user: User, r: OvertimeRequest, a: Assignment, end: str, bill_client: bool
) -> bool:
    """Move the shift's end on its rota to the approved end, as recording overtime there does.

    The scheduled end is kept in ``scheduledEnd``. ``billEnd`` on the adjustment tells the
    invoice where to stop billing: the approved end when the client pays for it, otherwise
    the end before this overtime. Returns False when the shift is not on a rota.
    """
    from app.services import shift_audit_service

    plan_id = a.rota_plan_id or r.rota_plan_id
    if not plan_id:
        return False
    plan = (
        db.query(RotaPlan)
        .filter(RotaPlan.id == plan_id, RotaPlan.company_id == company.id)
        .with_for_update()
        .first()
    )
    if plan is None or not plan.planner_data:
        return False
    try:
        data = json.loads(plan.planner_data)
    except (TypeError, ValueError):
        return False
    if not isinstance(data, dict):
        return False
    blocks = ((data.get("shifts") or {}).get(str(a.guard_id)) or {}).get(a.date.isoformat()) or []
    site_key = " ".join(((a.site.name if a.site else "") or "").lower().split())
    want_start = _norm_hhmm(a.shift_start)
    match = None
    candidates = [
        sh
        for sh in blocks
        if isinstance(sh, dict) and (not site_key or " ".join(str(sh.get("site") or "").lower().split()) == site_key)
    ]
    for sh in candidates:
        if want_start in (_norm_hhmm(sh.get("start")), _norm_hhmm(sh.get("scheduledStart"))):
            match = sh
            break
    if match is None and len(candidates) == 1:
        match = candidates[0]
    if match is None:
        logger.warning("overtime request %s: shift not found on rota %s", r.id, plan.id)
        return False

    before_json = plan.planner_data
    prev_end = _norm_hhmm(match.get("end")) or r.base_end
    scheduled = _norm_hhmm(match.get("scheduledEnd")) or prev_end
    match["scheduledEnd"] = scheduled
    match["end"] = end
    adjustments = [x for x in (match.get("adjustments") or []) if isinstance(x, dict)]
    adjustments.append(
        {
            "type": "overtime",
            "scheduledEnd": scheduled,
            "actualEnd": end,
            "reason": r.reason[:500],
            "at": datetime.now(timezone.utc).isoformat(),
            # The ShiftOvertimeLog is written above; the rota's own sync must not add another.
            "synced": True,
            "requestId": r.id,
            "billEnd": end if bill_client else prev_end,
        }
    )
    match["adjustments"] = adjustments
    plan.planner_data = json.dumps(data)
    shift_audit_service.log_planner_change(
        db,
        company_id=company.id,
        user_id=user.id,
        plan=plan,
        old_planner_json=before_json,
        new_planner_json=plan.planner_data,
    )
    return True


def pending_by_shift(db: Session, company_id: int, plan_id: int) -> list[OvertimeRequest]:
    return (
        db.query(OvertimeRequest)
        .filter(
            OvertimeRequest.company_id == company_id,
            OvertimeRequest.rota_plan_id == plan_id,
            OvertimeRequest.status == PENDING,
        )
        .all()
    )


# --- notifications ----------------------------------------------------------------------


def _push(
    db: Session,
    company: Company,
    user_ids: Iterable[int],
    *,
    kind: str,
    title: str,
    body: str,
    r: OvertimeRequest,
) -> None:
    from app.services import fcm_push_service

    for uid in user_ids:
        row = AppNotification(
            company_id=company.id,
            user_id=uid,
            kind=kind,
            title=title,
            body=body[:500],
            entity_type=ENTITY,
            entity_id=r.id,
        )
        db.add(row)
        db.flush()
        u = _user(db, uid)
        try:
            fcm_push_service.notify_after_app_notification(
                db,
                user_id=uid,
                notification_id=row.id,
                kind=kind,
                title=title,
                body=body[:500],
                entity_type=ENTITY,
                entity_id=r.id,
                sound=not bool(getattr(u, "notification_sound_muted", False)),
                tag=f"{kind}-{r.id}",
                data={
                    "type": kind,
                    "overtime_request_id": str(r.id),
                    "shift_date": r.shift_date.isoformat(),
                    "status": r.status,
                },
            )
        except Exception:
            logger.exception("overtime push failed request=%s user=%s", r.id, uid)


def _notify_managers(db: Session, company: Company, r: OvertimeRequest, a: Assignment) -> None:
    from app.services.shift_reminder_service import _oversight_user_ids

    staff = (a.guard.full_name if a.guard else "") or "A staff member"
    site = (a.site.name if a.site else "") or "site"
    reason = (r.reason or "").strip()
    body = (
        f"Status: pending. {staff} requested {_mins_label(r.requested_minutes)} overtime / extend time · "
        f"{site} · {r.shift_date.strftime('%d %b %Y')} · shift {r.shift_start}–{r.scheduled_end}, "
        f"requested finish {r.requested_end}"
    )
    if reason:
        body += f" · {reason}"
    ids = [uid for uid in _oversight_user_ids(db, company, a.site_id) if uid != r.requested_by]
    # Anyone who can decide rota changes, including controllers and admins whose role
    # name does not contain an oversight word, still needs the request.
    from app.rbac import user_has_permission_db
    from app.services import membership_service
    from app.services.portal_access import is_portal_role, pinned_site_ids

    seen = set(ids)
    for user in membership_service.users_in_company(db, company.id):
        if user.id in seen or user.id == r.requested_by or getattr(user, "is_active", True) is False:
            continue
        if is_portal_role(user):
            continue
        pinned = pinned_site_ids(db, user)
        if pinned is not None and a.site_id not in pinned and user.id != company.admin_id:
            continue
        if user.id == company.admin_id or user_has_permission_db(db, user, "rota.edit"):
            ids.append(user.id)
            seen.add(user.id)
    try:
        _push(db, company, ids, kind=KIND_REQUESTED, title="New extend time request", body=body, r=r)
    except Exception:
        logger.exception("could not notify managers of overtime request %s", r.id)


def _notify_staff(db: Session, company: Company, r: OvertimeRequest, *, approved: bool) -> None:
    from app.services.shift_reminder_service import _staff_user_id

    guard = r.guard or db.query(Guard).filter(Guard.id == r.guard_id).first()
    uid = _staff_user_id(db, company, guard) if guard else None
    if uid is None:
        uid = r.requested_by if r.requested_by and _is_portal(_user(db, r.requested_by)) else None
    if uid is None:
        return
    site = (r.site.name if r.site else "") or "your shift"
    day = r.shift_date.strftime("%d %b %Y")
    if approved:
        title = "Extend time approved"
        body = (
            f"Status: approved. {_mins_label(r.approved_minutes or 0)} overtime / extend time approved · "
            f"{site} · {day} · shift now ends {r.approved_end}"
        )
        if r.review_note:
            body += f" · {r.review_note}"
        kind = KIND_APPROVED
    else:
        title = "Extend time rejected"
        body = (
            f"Status: rejected. Your overtime / extend time request for {site} on {day} "
            f"was rejected: {r.review_note}"
        )
        kind = KIND_REJECTED
    try:
        _push(db, company, [uid], kind=kind, title=title, body=body, r=r)
    except Exception:
        logger.exception("could not notify staff of overtime decision %s", r.id)
