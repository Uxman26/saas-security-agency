"""Notify staff when published rota shifts change (email, SMS, in-app)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Dict, Iterable, List, Optional, Set, Tuple

from sqlalchemy.orm import Session, joinedload

from app.models import AppNotification, Assignment, Guard, RotaPlan, User
from app.services import email_trigger_service, sms_trigger_service
from app.services.company_service import get_company_by_user_id


ShiftKey = Tuple[int, str, str, str, str, int]  # guard_id, date, start, end, site_lower, break_mins


@dataclass
class ShiftChange:
    guard_id: int
    kind: str  # added | removed | time_changed | site_changed | changed
    date: str
    detail: str


def _norm_site(name: Optional[str]) -> str:
    return (name or "").strip().lower()


def fingerprint_from_assignments(
    db: Session, plan_id: int, guard_id: Optional[int] = None
) -> Set[ShiftKey]:
    q = (
        db.query(Assignment)
        .options(joinedload(Assignment.site))
        .filter(Assignment.rota_plan_id == plan_id)
    )
    if guard_id is not None:
        q = q.filter(Assignment.guard_id == guard_id)
    out: Set[ShiftKey] = set()
    for a in q.all():
        site = a.site.name if a.site else ""
        out.add(
            (
                int(a.guard_id),
                a.date.isoformat() if isinstance(a.date, date) else str(a.date),
                (a.shift_start or "").strip(),
                (a.shift_end or "").strip(),
                _norm_site(site),
                int(a.break_minutes or 0),
            )
        )
    return out


def fingerprint_from_planner_shifts(
    shifts: Optional[dict], guard_id: Optional[int] = None
) -> Set[ShiftKey]:
    out: Set[ShiftKey] = set()
    for emp_id, by_d in (shifts or {}).items():
        try:
            gid = int(emp_id)
        except (TypeError, ValueError):
            continue
        if guard_id is not None and gid != guard_id:
            continue
        for dk, day_shifts in (by_d or {}).items():
            for sh in day_shifts or []:
                if not isinstance(sh, dict):
                    continue
                # Added from a booking since the last publish: not part of what is published.
                if sh.get("awaitingPublish"):
                    continue
                break_m = int(sh.get("breakM") or 0) + int(sh.get("breakH") or 0) * 60
                out.add(
                    (
                        gid,
                        str(dk)[:10],
                        str(sh.get("start") or "").strip(),
                        str(sh.get("end") or "").strip(),
                        _norm_site(sh.get("site")),
                        break_m,
                    )
                )
    return out


def diff_shift_fingerprints(before: Set[ShiftKey], after: Set[ShiftKey]) -> List[ShiftChange]:
    """Classify adds/removes and try to pair same-day changes (time/site)."""
    changes: List[ShiftChange] = []
    removed = before - after
    added = after - before

    rem_by: Dict[Tuple[int, str], List[ShiftKey]] = {}
    add_by: Dict[Tuple[int, str], List[ShiftKey]] = {}
    for k in removed:
        rem_by.setdefault((k[0], k[1]), []).append(k)
    for k in added:
        add_by.setdefault((k[0], k[1]), []).append(k)

    paired_rem: Set[ShiftKey] = set()
    paired_add: Set[ShiftKey] = set()

    for key in set(rem_by) | set(add_by):
        rlist = rem_by.get(key, [])
        alist = add_by.get(key, [])
        while rlist and alist:
            old = rlist.pop(0)
            new = alist.pop(0)
            paired_rem.add(old)
            paired_add.add(new)
            gid, dk = key
            if old[2] != new[2] or old[3] != new[3]:
                kind = "time_changed"
                detail = f"{_display_date(dk)}: {old[2]}–{old[3]} → {new[2]}–{new[3]}"
                if old[4] != new[4]:
                    detail += f" · site {old[4] or '—'} → {new[4] or '—'}"
                    kind = "changed"
            elif old[4] != new[4]:
                kind = "site_changed"
                detail = f"{_display_date(dk)} {new[2]}–{new[3]}: site {old[4] or '—'} → {new[4] or '—'}"
            else:
                kind = "changed"
                detail = f"{_display_date(dk)}: {new[2]}–{new[3]} at {new[4] or 'site'}"
            changes.append(ShiftChange(guard_id=gid, kind=kind, date=dk, detail=detail))

    for k in removed - paired_rem:
        changes.append(
            ShiftChange(
                guard_id=k[0],
                kind="removed",
                date=k[1],
                detail=f"{_display_date(k[1])}: {k[2]}–{k[3]} at {k[4] or 'site'} cancelled",
            )
        )
    for k in added - paired_add:
        changes.append(
            ShiftChange(
                guard_id=k[0],
                kind="added",
                date=k[1],
                detail=f"{_display_date(k[1])}: {k[2]}–{k[3]} at {k[4] or 'site'}",
            )
        )
    return changes



def _display_date(iso_day: str) -> str:
    """``2026-12-09`` → ``09-12-2026`` for human-readable notification bodies."""
    s = (iso_day or "").strip()
    if len(s) >= 10 and s[4] == "-" and s[7] == "-":
        return f"{s[8:10]}-{s[5:7]}-{s[0:4]}"
    return s


_KIND_TITLES = {
    "added": "New shift added",
    "removed": "Shift cancelled",
    "time_changed": "Shift time changed",
    "site_changed": "Shift location changed",
    "changed": "Shift updated",
}


def _guard_user_id(db: Session, company_id: int, guard_id: int) -> Optional[int]:
    from app.services import membership_service

    ids = membership_service.user_ids_for_guard(db, company_id, guard_id)
    return next(iter(ids), None)


def _oversight_recipient_ids(
    db: Session,
    company,
    *,
    actor_user_id: int,
    site_id: Optional[int] = None,
) -> list[int]:
    """Controllers / Tenant Admins who should see rota change alerts (not the actor).

    When ``site_id`` is set, respect site-pin scoping. When unset (plan-level
    summary), include all active oversight users in the company.
    """
    from app.services.shift_reminder_service import is_shift_oversight_user
    from app.services import membership_service
    from app.services.portal_access import pinned_site_ids

    ids: list[int] = []
    seen: set[int] = set()
    for user in membership_service.users_in_company(db, company.id):
        if user.id == actor_user_id or user.id in seen:
            continue
        if getattr(user, "is_active", True) is False:
            continue
        if not (user.id == company.admin_id or is_shift_oversight_user(user)):
            continue
        if site_id is not None:
            pinned = pinned_site_ids(db, user)
            if pinned is not None and site_id not in pinned and user.id != company.admin_id:
                continue
        ids.append(user.id)
        seen.add(user.id)
    return ids


def _oversight_change_summary(plan_name: str, changes: Iterable[ShiftChange]) -> tuple[str, str]:
    items = list(changes)
    counts: Dict[str, int] = {}
    for c in items:
        counts[c.kind] = counts.get(c.kind, 0) + 1
    parts = []
    for kind, label in (
        ("removed", "cancelled"),
        ("added", "added"),
        ("time_changed", "time changed"),
        ("site_changed", "site changed"),
        ("changed", "updated"),
    ):
        n = counts.get(kind, 0)
        if n:
            parts.append(f"{n} {label}")
    detail = ", ".join(parts) if parts else f"{len(items)} change(s)"
    title = f"Rota update — {plan_name}"
    body = f"{detail} on {plan_name}."
    return title, body


def _send_channels(
    db: Session,
    actor_user_id: int,
    guard: Guard,
    subject: str,
    body: str,
    date_str: str,
    site: str,
    shift: str,
) -> None:
    """Email + SMS to the guard (reaches their phone)."""
    try:
        email_trigger_service._safe_send(
            db,
            actor_user_id,
            email_trigger_service._guard_email(guard),
            subject,
            "rota_change",
            date=date_str,
            site=site or "site",
            shift=shift or body,
            message=body,
        )
    except Exception:
        pass
    try:
        sms_trigger_service._safe_send(
            db,
            actor_user_id,
            sms_trigger_service._guard_phone(guard),
            "rota_change",
            date=date_str,
            site=site or "site",
            shift=shift or body,
            message=body,
        )
    except Exception:
        pass


def notify_shift_changes(
    db: Session,
    actor_user_id: int,
    plan: RotaPlan,
    changes: Iterable[ShiftChange],
) -> None:
    company = get_company_by_user_id(db, actor_user_id)
    by_guard: Dict[int, List[ShiftChange]] = {}
    for c in changes:
        by_guard.setdefault(c.guard_id, []).append(c)

    if not by_guard:
        return

    guard_ids = list(by_guard.keys())
    guards = {
        g.id: g
        for g in db.query(Guard)
        .filter(
            Guard.company_id == company.id,
            Guard.deleted_at.is_(None),
            Guard.id.in_(guard_ids),
        )
        .all()
    }
    # Prefer User.guard_id, then fall back to email-linked staff accounts
    # (same rule as portal_access.get_linked_guard) so publish notifications
    # reach staff who were never back-filled with guard_id.
    from app.services.portal_access import get_linked_guard, is_staff_portal_user
    from app.services import membership_service

    portal_users: Dict[int, int] = {}
    for gid in guard_ids:
        for uid in membership_service.user_ids_for_guard(db, company.id, gid):
            portal_users[int(gid)] = uid
    staff_candidates = membership_service.users_in_company(db, company.id)
    for u in staff_candidates:
        if u.id in portal_users.values():
            continue
        if not is_staff_portal_user(u):
            continue
        linked = get_linked_guard(db, u)
        if linked and linked.id in by_guard and linked.id not in portal_users:
            portal_users[int(linked.id)] = u.id

    fcm_jobs: list[tuple[int, str, str]] = []
    for gid, items in by_guard.items():
        guard = guards.get(gid)
        if not guard:
            continue
        lines = []
        for c in items[:8]:
            title = _KIND_TITLES.get(c.kind, "Rota updated")
            lines.append(f"{title}: {c.detail}")
        if len(items) > 8:
            lines.append(f"…and {len(items) - 8} more change(s)")
        body = "\n".join(lines)
        title = f"Rota update — {plan.name}"
        if len(items) == 1:
            title = f"{_KIND_TITLES.get(items[0].kind, 'Rota updated')} — {plan.name}"

        uid = portal_users.get(gid)
        if uid:
            db.add(
                AppNotification(
                    company_id=company.id,
                    user_id=uid,
                    kind="rota_change",
                    title=title,
                    body=body[:500],
                    entity_type="rota",
                    entity_id=plan.id,
                )
            )
            fcm_jobs.append((uid, title, body[:500]))

        first = items[0]
        _send_channels(
            db,
            actor_user_id,
            guard,
            title,
            body,
            first.date,
            "",
            first.detail,
        )

    # One summary for Controllers / Tenant Admins (excluding the actor who made the change).
    all_changes = [c for items in by_guard.values() for c in items]
    oversight_title, oversight_body = _oversight_change_summary(plan.name, all_changes)
    staff_uids = set(portal_users.values())
    for uid in _oversight_recipient_ids(db, company, actor_user_id=actor_user_id):
        if uid in staff_uids:
            continue
        db.add(
            AppNotification(
                company_id=company.id,
                user_id=uid,
                kind="rota_change",
                title=oversight_title,
                body=oversight_body[:500],
                entity_type="rota",
                entity_id=plan.id,
            )
        )
        fcm_jobs.append((uid, oversight_title, oversight_body[:500]))

    try:
        db.commit()
    except Exception:
        db.rollback()
        return

    try:
        from app.services import fcm_push_service

        for uid, title, body in fcm_jobs:
            sent = fcm_push_service.send_to_user(
                db,
                uid,
                title=title,
                body=body,
                data={
                    "type": "rota_change",
                    "entity_type": "rota",
                    "entity_id": plan.id,
                    "screen": "rota",
                },
            )
            if sent == 0:
                logger = __import__("logging").getLogger(__name__)
                logger.info("FCM rota notify user=%s sent=0 (no token or Firebase not configured)", uid)
        # Persist any invalid-token deletes performed during send (session already committed).
        try:
            db.commit()
        except Exception:
            db.rollback()
    except Exception:
        pass


def notify_guard_shift_removed(
    db: Session,
    actor_user_id: int,
    *,
    guard_id: int,
    assignment_id: int,
    date_str: str,
    start: str,
    end: str,
    site_name: str,
) -> None:
    """Tell one staff member that their own shift was taken off them. No other names."""
    company = get_company_by_user_id(db, actor_user_id)
    guard = db.query(Guard).filter(Guard.id == guard_id, Guard.company_id == company.id).first()
    if not guard:
        return
    uid = _guard_user_id(db, company.id, guard.id)
    if not uid:
        return
    title = "Shift removed"
    body = f"{date_str}: {start}–{end} at {site_name or 'site'}"
    row = AppNotification(
        company_id=company.id,
        user_id=uid,
        kind="rota_change",
        title=title,
        body=body[:500],
        entity_type="assignment",
        entity_id=assignment_id,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    try:
        from app.services import fcm_push_service

        fcm_push_service.notify_after_app_notification(
            db,
            user_id=uid,
            notification_id=row.id,
            kind="rota_change",
            title=title,
            body=body[:500],
            entity_type="assignment",
            entity_id=assignment_id,
        )
        db.commit()
    except Exception:
        db.rollback()


def notify_assignment_event(
    db: Session,
    actor_user_id: int,
    assignment: Assignment,
    kind: str,
) -> None:
    """Push + in-app + email/SMS when a single assignment is created/updated/removed."""
    company = get_company_by_user_id(db, actor_user_id)
    guard = assignment.guard or db.query(Guard).filter(Guard.id == assignment.guard_id).first()
    if not guard or guard.company_id != company.id:
        return
    site = assignment.site
    if site is None and assignment.site_id:
        from app.models import Site

        site = db.query(Site).filter(Site.id == assignment.site_id).first()
    date_str = assignment.date.isoformat() if isinstance(assignment.date, date) else str(assignment.date or "")[:10]
    start = (assignment.shift_start or "").strip()
    end = (assignment.shift_end or "").strip()
    site_name = site.name if site else ""
    detail = f"{date_str}: {start}–{end} at {site_name or 'site'}"
    title = _KIND_TITLES.get(kind, "Rota updated")
    body = f"{title}: {detail}"

    from app.services.portal_access import get_linked_guard, is_staff_portal_user

    uid = _guard_user_id(db, company.id, guard.id)
    if uid is None:
        from app.services import membership_service

        for u in membership_service.users_in_company(db, company.id):
            if not is_staff_portal_user(u):
                continue
            g = get_linked_guard(db, u)
            if g and g.id == guard.id:
                uid = u.id
                break

    fcm_jobs: list[tuple[int, Optional[object], str, str]] = []
    if uid:
        row = AppNotification(
            company_id=company.id,
            user_id=uid,
            kind="rota_change",
            title=title,
            body=body[:500],
            entity_type="assignment",
            entity_id=assignment.id,
        )
        db.add(row)
        fcm_jobs.append((uid, row, title, body[:500]))

    # Controllers / Tenant Admins (except the actor) get the same assignment alert.
    for oversight_uid in _oversight_recipient_ids(
        db, company, actor_user_id=actor_user_id, site_id=assignment.site_id
    ):
        if uid is not None and oversight_uid == uid:
            continue
        row = AppNotification(
            company_id=company.id,
            user_id=oversight_uid,
            kind="rota_change",
            title=title,
            body=body[:500],
            entity_type="assignment",
            entity_id=assignment.id,
        )
        db.add(row)
        fcm_jobs.append((oversight_uid, row, title, body[:500]))

    try:
        db.commit()
        for _, row, _, _ in fcm_jobs:
            try:
                db.refresh(row)
            except Exception:
                pass
    except Exception:
        db.rollback()
        fcm_jobs = []

    try:
        from app.services import fcm_push_service

        for target_uid, row, t, b in fcm_jobs:
            fcm_push_service.notify_after_app_notification(
                db,
                user_id=target_uid,
                notification_id=getattr(row, "id", None),
                kind="rota_change",
                title=t,
                body=b,
                entity_type="assignment",
                entity_id=assignment.id,
            )
        try:
            db.commit()
        except Exception:
            db.rollback()
    except Exception:
        pass

    _send_channels(db, actor_user_id, guard, title, body, date_str, site_name, f"{start}–{end}")
