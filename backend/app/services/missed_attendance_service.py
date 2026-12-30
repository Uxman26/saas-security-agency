"""Detect missed clock-in / clock-out after a grace window and notify recipients.

Runs from the minute cron (`sweep_missed_attendance`). Mirrors the recipient and
dedupe patterns in ``shift_reminder_service`` so Tenant Admin / Controller /
linked staff get one push+inbox row per event.
"""

from __future__ import annotations

import logging
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from sqlalchemy.orm import Session, joinedload

from app.models import AppNotification, Assignment, Attendance, Company, Guard, Site, User
from app.services.attendance_service import (
    CANCELLED_STATUSES,
    _assignment_shift_end_dt,
    _company_zone,
)
from app.services.company_service import get_company_by_user_id
from app.services.shift_reminder_service import (
    _guard_zone,
    _oversight_user_ids,
    _staff_user_id,
    assignment_start_utc,
)

logger = logging.getLogger(__name__)

MISSED_GRACE_MINUTES = 5
# How long after the grace threshold we still attempt delivery (dedupe prevents repeats).
MISSED_NOTIFY_WINDOW_HOURS = 12
KIND_CLOCK_IN = "missed_clock_in"
KIND_CLOCK_OUT = "missed_clock_out"


def assignment_end_utc(assignment: Assignment, zone, db=None) -> Optional[datetime]:
    if db is not None:
        from app.services.attendance_service import effective_shift_end_dt

        end = effective_shift_end_dt(db, assignment)
    else:
        end = _assignment_shift_end_dt(assignment)
    if end is None:
        return None
    if end.tzinfo is None:
        return end.replace(tzinfo=zone).astimezone(timezone.utc)
    return end.astimezone(timezone.utc)


def should_flag_missed_clock_in(
    *,
    now_utc: datetime,
    start_utc: datetime,
    grace_minutes: int = MISSED_GRACE_MINUTES,
    window_hours: int = MISSED_NOTIFY_WINDOW_HOURS,
) -> bool:
    """True once start+grace has passed, until the notify window closes."""
    due = start_utc + timedelta(minutes=grace_minutes)
    until = due + timedelta(hours=window_hours)
    return due <= now_utc < until


def should_flag_missed_clock_out(
    *,
    now_utc: datetime,
    end_utc: datetime,
    grace_minutes: int = MISSED_GRACE_MINUTES,
    window_hours: int = MISSED_NOTIFY_WINDOW_HOURS,
) -> bool:
    due = end_utc + timedelta(minutes=grace_minutes)
    until = due + timedelta(hours=window_hours)
    return due <= now_utc < until


def sweep_missed_attendance(db: Session) -> dict:
    now_utc = datetime.now(timezone.utc)
    clock_in_sent = 0
    clock_out_sent = 0
    skipped = 0
    companies = (
        db.query(Company)
        .filter((Company.account_status == None) | (Company.account_status == "active"))  # noqa: E711
        .all()
    )
    for company in companies:
        # Each shift is read in the assigned staff member's own timezone (see
        # shift_reminder_service._guard_zone); staff may sit in different zones, so the
        # candidate window comes from the UTC date. Yesterday covers overnight ends that
        # spill past midnight; tomorrow covers early starts near midnight.
        today = now_utc.date()
        days = [today - timedelta(days=1), today, today + timedelta(days=1)]
        guard_zones: dict[int, object] = {}
        rows = (
            db.query(Assignment)
            .options(
                joinedload(Assignment.site),
                joinedload(Assignment.guard),
                joinedload(Assignment.attendances),
                joinedload(Assignment.rota_plan),
            )
            .join(Guard, Assignment.guard_id == Guard.id)
            .filter(Guard.company_id == company.id, Assignment.date.in_(days))
            .all()
        )
        for assignment in rows:
            # One bad assignment must not stop every later missed alert (the sweep used
            # to abort and roll back, re-sending already-delivered pushes next minute).
            assignment_id = getattr(assignment, "id", None)
            try:
                c_in, c_out, c_skip = _sweep_assignment(
                    db, company, assignment, guard_zones, now_utc
                )
            except Exception:
                db.rollback()
                logger.exception("missed attendance failed assignment=%s", assignment_id)
                continue
            clock_in_sent += c_in
            clock_out_sent += c_out
            skipped += c_skip

    # Deliver anything whose push could not go out when its inbox row was created.
    retry = {"retried": 0, "delivered": 0}
    try:
        retry = retry_pending_pushes(db, now_utc=now_utc)
    except Exception:
        db.rollback()
        logger.exception("missed attendance push retry failed")

    if clock_in_sent or clock_out_sent:
        db.commit()
    return {
        "missed_clock_in_sent": clock_in_sent,
        "missed_clock_out_sent": clock_out_sent,
        "skipped": skipped,
        "push_retried": retry["retried"],
        "push_retry_delivered": retry["delivered"],
    }


def _sweep_assignment(
    db: Session,
    company: Company,
    assignment: Assignment,
    guard_zones: dict,
    now_utc: datetime,
) -> tuple[int, int, int]:
    """Returns (clock_in_sent, clock_out_sent, skipped) for one assignment."""
    if not _assignment_is_live(assignment):
        return 0, 0, 1
    clock_in_sent = clock_out_sent = skipped = 0
    zone = _guard_zone(db, company, assignment, guard_zones)
    start_utc = assignment_start_utc(assignment, zone)
    end_utc = assignment_end_utc(assignment, zone, db)
    att = _attendance_for(assignment)

    if start_utc is not None and should_flag_missed_clock_in(now_utc=now_utc, start_utc=start_utc):
        # Alert only — do not auto-write absent/no_show. Existing late
        # Clock-In, payroll, and inferred unmarked status stay authoritative.
        if _is_cancelled(att) or _has_confirmed_absence(att) or (att is not None and att.booked_at):
            skipped += 1
        elif _notify(
            db,
            company=company,
            assignment=assignment,
            kind=KIND_CLOCK_IN,
            zone=zone,
            now_utc=now_utc,
            scheduled_label=(assignment.shift_start or "").strip(),
            scheduled_utc=start_utc,
        ):
            clock_in_sent += 1

    if end_utc is not None and should_flag_missed_clock_out(now_utc=now_utc, end_utc=end_utc):
        if _is_cancelled(att) or att is None or not att.booked_at or att.booked_off_at:
            skipped += 1
        elif _notify(
            db,
            company=company,
            assignment=assignment,
            kind=KIND_CLOCK_OUT,
            zone=zone,
            now_utc=now_utc,
            scheduled_label=(assignment.shift_end or "").strip(),
            scheduled_utc=end_utc,
        ):
            clock_out_sent += 1
    return clock_in_sent, clock_out_sent, skipped


# A missed alert is only useful for a while; stop retrying once the notify window closes.
PUSH_RETRY_WINDOW_HOURS = 6
PUSH_RETRY_MAX_ATTEMPTS = 10
PUSH_RETRY_BATCH = 200


OVERTIME_PUSH_KINDS = ("overtime_request", "overtime_approved", "overtime_rejected")
_OVERTIME_STATUS = {
    "overtime_request": "pending",
    "overtime_approved": "approved",
    "overtime_rejected": "rejected",
}


def retry_pending_pushes(db: Session, *, now_utc: Optional[datetime] = None) -> dict:
    """Re-send pushes whose first delivery did not reach any device.

    Covers missed Clock-In/Out and overtime / extend-time request, approval and
    rejection alerts. The inbox row is the dedupe key, so without this a push that
    failed at creation time (device token registered later, FCM/Firebase briefly
    unavailable) was lost for good while the in-app item still appeared. A row is
    retried until FCM accepts it for at least one device, the window closes, or it
    has been attempted too often. The recipient set is unchanged because each row
    already belongs to one user. The same notification tag is reused so a later
    success replaces the alert instead of stacking a second one.
    """
    from app.services import fcm_push_service

    now_utc = now_utc or datetime.now(timezone.utc)
    since = now_utc - timedelta(hours=PUSH_RETRY_WINDOW_HOURS)
    pending = (
        db.query(AppNotification)
        .filter(
            AppNotification.kind.in_((KIND_CLOCK_IN, KIND_CLOCK_OUT, *OVERTIME_PUSH_KINDS)),
            AppNotification.push_sent_at == None,  # noqa: E711
            AppNotification.cleared_at == None,  # noqa: E711
            AppNotification.created_at >= since,
            AppNotification.push_attempts < PUSH_RETRY_MAX_ATTEMPTS,
        )
        .order_by(AppNotification.id.asc())
        .limit(PUSH_RETRY_BATCH)
        .all()
    )
    retried = delivered = 0
    if not pending:
        return {"retried": 0, "delivered": 0}
    if not fcm_push_service.firebase_ready():
        # Logged (throttled) by the service; rows stay pending for the next tick.
        return {"retried": 0, "delivered": 0}

    snapshot = [
        (r.id, r.user_id, r.kind, r.title, r.body or "", r.entity_type, r.entity_id)
        for r in pending
    ]
    for nid, uid, kind, title, body, entity_type, entity_id in snapshot:
        try:
            user = db.query(User).filter(User.id == uid).first()
            muted = bool(getattr(user, "notification_sound_muted", False))
            outcome = fcm_push_service.notify_after_app_notification(
                db,
                user_id=uid,
                notification_id=nid,
                kind=kind,
                title=title,
                body=body,
                entity_type=entity_type,
                entity_id=entity_id,
                sound=not muted,
                tag=f"{kind}-{entity_id}",
                data=_retry_push_data(kind, entity_id),
            )
            db.commit()
            if outcome.tokens:
                retried += 1
            if outcome.success:
                delivered += 1
        except Exception:
            db.rollback()
            logger.exception("missed attendance push retry failed notification=%s", nid)
    if retried or delivered:
        logger.info("missed attendance push retry: retried=%s delivered=%s", retried, delivered)
    return {"retried": retried, "delivered": delivered}


def _retry_push_data(kind: str, entity_id: Optional[int]) -> dict:
    if kind in _OVERTIME_STATUS:
        return {
            "type": kind,
            "overtime_request_id": str(entity_id) if entity_id is not None else "",
            "status": _OVERTIME_STATUS[kind],
        }
    return {
        "type": kind,
        "missed_event": "clock_in" if kind == KIND_CLOCK_IN else "clock_out",
    }


def _assignment_is_live(assignment: Assignment) -> bool:
    """Skip draft/unpublished rota plan rows; standalone assignments still count.

    If ``rota_plan_id`` is set but the plan failed to join (hard-deleted / stale FK),
    still treat the assignment as live so missed Clock-In/Out is not silently zeroed.
    Soft-deleted and draft plans remain excluded.
    """
    plan = getattr(assignment, "rota_plan", None)
    if plan is None:
        return True
    if getattr(plan, "deleted_at", None) is not None:
        return False
    status = (getattr(plan, "status", None) or "").strip().lower()
    if status in ("published", "active", "live") or getattr(plan, "published_at", None) is not None:
        return True
    return False


def _attendance_for(assignment: Assignment) -> Optional[Attendance]:
    rows = list(getattr(assignment, "attendances", None) or [])
    if not rows:
        return None
    rows.sort(key=lambda r: r.id or 0)
    return rows[0]


def _is_cancelled(att: Optional[Attendance]) -> bool:
    if att is None:
        return False
    return (att.status or "").strip().lower() in CANCELLED_STATUSES


def _has_confirmed_absence(att: Optional[Attendance]) -> bool:
    """Manual absence / no-show already recorded — no missed Clock-In alert."""
    if att is None:
        return False
    return (att.status or "").strip().lower() in ("absent", "no_show")


def _already_sent(
    db: Session,
    *,
    company_id: int,
    user_id: int,
    assignment_id: int,
    kind: str,
    now_utc: datetime,
) -> bool:
    since = now_utc - timedelta(hours=36)
    return (
        db.query(AppNotification.id)
        .filter(
            AppNotification.company_id == company_id,
            AppNotification.user_id == user_id,
            AppNotification.kind == kind,
            AppNotification.entity_type == "assignment",
            AppNotification.entity_id == assignment_id,
            AppNotification.created_at >= since,
        )
        .first()
        is not None
    )


def _notify(
    db: Session,
    *,
    company: Company,
    assignment: Assignment,
    kind: str,
    zone,
    now_utc: datetime,
    scheduled_label: str,
    scheduled_utc: Optional[datetime] = None,
) -> bool:
    from app.models import User
    from app.services import fcm_push_service, timezone_service

    guard = assignment.guard or db.query(Guard).filter(Guard.id == assignment.guard_id).first()
    if not guard:
        return False
    site = assignment.site
    if site is None and assignment.site_id:
        site = db.query(Site).filter(Site.id == assignment.site_id).first()
    site_name = site.name if site else "site"
    staff_name = (getattr(guard, "full_name", None) or getattr(guard, "name", None) or "Staff").strip()
    shift_date = assignment.date
    date_str = shift_date.isoformat() if shift_date else ""
    date_label = shift_date.strftime("%d/%m/%Y") if shift_date else date_str
    start = (assignment.shift_start or "").strip()
    from app.services.attendance_service import overtime_end_for

    end = (overtime_end_for(db, assignment) or assignment.shift_end or "").strip()
    zone_key = getattr(zone, "key", "local")
    event = "Clock-In" if kind == KIND_CLOCK_IN else "Clock-Out"
    title = f"Missed {event}"
    when = scheduled_label or (start if kind == KIND_CLOCK_IN else end) or "scheduled time"

    staff_uid = _staff_user_id(db, company, guard)
    recipients: list[int] = []
    seen: set[int] = set()
    if staff_uid:
        recipients.append(staff_uid)
        seen.add(staff_uid)
    for uid in _oversight_user_ids(db, company, assignment.site_id):
        if uid in seen:
            continue
        recipients.append(uid)
        seen.add(uid)
    if not recipients:
        return False

    delivered = False
    assignment_id = assignment.id
    pending: list[tuple] = []
    for uid in recipients:
        user = db.query(User).filter(User.id == uid).first()
        # The scheduled time is an instant: each recipient reads it in their own zone.
        rzone = zone if uid == staff_uid else timezone_service.zone_for_user(user, company)
        rkey = getattr(rzone, "key", "local")
        rwhen = (
            scheduled_utc.astimezone(rzone).strftime("%H:%M")
            if scheduled_utc is not None
            else when
        )
        if uid == staff_uid:
            body = (
                f"Missed {event}: you have not clocked "
                f"{'in' if kind == KIND_CLOCK_IN else 'out'} for {site_name} on {date_label} "
                f"(scheduled {rwhen})."
            )
        else:
            body = (
                f"Missed {event}: {staff_name} at {site_name} on {date_label} "
                f"(scheduled {rwhen})."
            )
        if _already_sent(
            db,
            company_id=company.id,
            user_id=uid,
            assignment_id=assignment.id,
            kind=kind,
            now_utc=now_utc,
        ):
            continue
        row = AppNotification(
            company_id=company.id,
            user_id=uid,
            kind=kind,
            title=title,
            body=body[:500],
            entity_type="assignment",
            entity_id=assignment.id,
            push_attempts=0,
        )
        db.add(row)
        db.flush()
        delivered = True
        muted = bool(getattr(user, "notification_sound_muted", False))
        pending.append(
            (
                row,
                uid,
                title,
                body[:500],
                not muted,
                {
                    "type": kind,
                    "shift_date": date_str,
                    "shift_start": start,
                    "shift_end": end,
                    "site": site_name,
                    "staff": staff_name,
                    "timezone": rkey,
                    "missed_event": "clock_in" if kind == KIND_CLOCK_IN else "clock_out",
                },
            )
        )

    if not pending:
        return delivered

    # Persist the inbox rows BEFORE any push goes out. The row is the dedupe key, so if
    # anything later in the sweep raised and rolled back, pushes already sent would be
    # re-sent on the next tick (duplicates) with no row to stop them.
    ids = [(r.id, uid_, t, b, s, d) for (r, uid_, t, b, s, d) in pending]
    db.commit()

    for notification_id, uid, push_title, push_body, sound, data in ids:
        try:
            fcm_push_service.notify_after_app_notification(
                db,
                user_id=uid,
                notification_id=notification_id,
                kind=kind,
                title=push_title,
                body=push_body,
                entity_type="assignment",
                entity_id=assignment_id,
                sound=sound,
                tag=f"{kind}-{assignment_id}",
                data=data,
            )
            db.commit()
        except Exception:
            db.rollback()
            logger.exception("%s FCM failed assignment=%s user=%s", kind, assignment_id, uid)
    return delivered


def list_missed_attendance(
    db: Session,
    user_id: int,
    *,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    limit: int = 500,
) -> dict:
    """Return unresolved missed Clock-In / Clock-Out rows for live (active) rotas.

    Active = published rota plan (or standalone assignment). A miss is counted once
    the 5-minute grace after scheduled start/end has passed and the book-on / book-off
    is still missing. Tenant + portal site/staff scope are applied.
    """
    from app.schemas import MissedAttendanceItem, MissedAttendanceSummary
    from app.services.portal_access import (
        filter_assignments_for_user,
        get_linked_guard,
        is_portal_role,
        is_staff_portal_user,
    )

    company = get_company_by_user_id(db, user_id)
    zone = _company_zone(company)
    now_utc = datetime.now(timezone.utc)
    local_today = now_utc.astimezone(zone).date()
    start = start_date or (local_today - timedelta(days=60))
    end = end_date or (local_today + timedelta(days=1))
    if end < start:
        start, end = end, start

    q = (
        db.query(Assignment)
        .options(
            joinedload(Assignment.site),
            joinedload(Assignment.guard),
            joinedload(Assignment.attendances),
            joinedload(Assignment.rota_plan),
        )
        .join(Guard, Assignment.guard_id == Guard.id)
        .join(Site, Assignment.site_id == Site.id)
        .filter(
            Guard.company_id == company.id,
            Assignment.date >= start,
            Assignment.date <= end,
        )
    )
    user = db.query(User).filter(User.id == user_id).first()
    # Staff / guard portal users: hard-scope to the linked guard only (never peers).
    if user and is_staff_portal_user(user):
        guard = get_linked_guard(db, user)
        if not guard:
            return MissedAttendanceSummary().model_dump()
        q = q.filter(Assignment.guard_id == guard.id)
    elif user and is_portal_role(user):
        q = filter_assignments_for_user(db, user, q)

    clock_ins: list[MissedAttendanceItem] = []
    clock_outs: list[MissedAttendanceItem] = []
    grace = timedelta(minutes=MISSED_GRACE_MINUTES)

    for assignment in q.order_by(Assignment.date.desc(), Assignment.id.desc()).all():
        if not _assignment_is_live(assignment):
            continue
        att = _attendance_for(assignment)
        if _is_cancelled(att):
            continue

        start_utc = assignment_start_utc(assignment, zone)
        end_utc = assignment_end_utc(assignment, zone, db)
        guard = assignment.guard
        site = assignment.site
        staff_name = (
            (getattr(guard, "full_name", None) or getattr(guard, "name", None) or "")
            if guard
            else ""
        ).strip()
        site_name = (site.name if site else "") or ""

        def _item(kind: str) -> MissedAttendanceItem:
            return MissedAttendanceItem(
                assignment_id=assignment.id,
                guard_id=assignment.guard_id,
                guard_name=staff_name,
                site_id=assignment.site_id,
                site_name=site_name,
                date=assignment.date,
                shift_start=(assignment.shift_start or None),
                shift_end=(overtime_end_for(db, assignment) or assignment.shift_end or None),
                kind=kind,
                attendance_id=att.id if att else None,
            )

        if (
            start_utc is not None
            and now_utc >= (start_utc + grace)
            and not _has_confirmed_absence(att)
            and (att is None or not att.booked_at)
            and len(clock_ins) < limit
        ):
            clock_ins.append(_item(KIND_CLOCK_IN))

        if (
            end_utc is not None
            and now_utc >= (end_utc + grace)
            and att is not None
            and att.booked_at
            and not att.booked_off_at
            and len(clock_outs) < limit
        ):
            clock_outs.append(_item(KIND_CLOCK_OUT))

        if len(clock_ins) >= limit and len(clock_outs) >= limit:
            break

    return MissedAttendanceSummary(
        missed_clock_in_count=len(clock_ins),
        missed_clock_out_count=len(clock_outs),
        missed_clock_ins=clock_ins,
        missed_clock_outs=clock_outs,
    ).model_dump()


__all__ = [
    "MISSED_GRACE_MINUTES",
    "KIND_CLOCK_IN",
    "KIND_CLOCK_OUT",
    "assignment_end_utc",
    "should_flag_missed_clock_in",
    "should_flag_missed_clock_out",
    "sweep_missed_attendance",
    "list_missed_attendance",
]
