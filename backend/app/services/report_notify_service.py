"""Tell Controllers and Admins when an Incident or Daily Occurrence report is submitted.

Event-driven from the create paths (no cron). Reuses the AppNotification inbox row plus
``fcm_push_service`` so delivery works in the foreground, background and terminated
states exactly like clock-in/out alerts: the FCM message carries both a
``notification`` block (the OS shows it with the app closed) and a ``data`` block (the
app routes the tap).

Recipients are deliberately narrow:

* the company admin and users whose role is Admin or Controller (managers and
  supervisors receive clock alerts but not report submissions);
* only if their role may actually view the module the report belongs to, so a role
  stripped of ``incidents.view`` is never told about an incident it cannot open;
* never the submitter;
* site-pinned users only for their own sites (``_oversight_user_ids`` handles this).

Dedupe is per (recipient, kind, report): one notification per report, ever, so a retried
request or a later status change cannot notify the same person twice.
"""

from __future__ import annotations

import logging
from typing import Optional

from sqlalchemy.orm import Session

from app.models import AppNotification, Company, Site, User

logger = logging.getLogger(__name__)

KIND_INCIDENT = "incident_submitted"
KIND_OCCURRENCE = "occurrence_submitted"

_ROLE_TOKENS = ("admin", "controller")


def _is_admin_or_controller(company: Company, user: User) -> bool:
    if user.id == company.admin_id:
        return True
    role_row = getattr(user, "role_row", None)
    blob = " ".join(
        [
            (getattr(role_row, "slug", None) or ""),
            (getattr(role_row, "name", None) or ""),
            (getattr(user, "role", None) or ""),
        ]
    ).lower()
    return any(token in blob for token in _ROLE_TOKENS)


def recipient_user_ids(
    db: Session,
    *,
    company: Company,
    site_id: Optional[int],
    module_view_code: str,
    exclude_user_id: Optional[int] = None,
) -> list[int]:
    from app.rbac import user_has_permission_db
    from app.services.shift_reminder_service import _oversight_user_ids

    out: list[int] = []
    seen: set[int] = set()
    for uid in _oversight_user_ids(db, company, site_id):
        if uid in seen or uid == exclude_user_id:
            continue
        seen.add(uid)
        user = db.query(User).filter(User.id == uid).first()
        if user is None or not _is_admin_or_controller(company, user):
            continue
        if not user_has_permission_db(db, user, module_view_code):
            continue
        out.append(uid)
    return out


def _already_notified(
    db: Session, *, company_id: int, user_id: int, kind: str, entity_type: str, entity_id: int
) -> bool:
    return (
        db.query(AppNotification.id)
        .filter(
            AppNotification.company_id == company_id,
            AppNotification.user_id == user_id,
            AppNotification.kind == kind,
            AppNotification.entity_type == entity_type,
            AppNotification.entity_id == entity_id,
        )
        .first()
        is not None
    )


def _notify(
    db: Session,
    *,
    company: Company,
    kind: str,
    entity_type: str,
    entity_id: int,
    site_id: Optional[int],
    module_view_code: str,
    title: str,
    body: str,
    submitter_user_id: Optional[int],
    extra: Optional[dict] = None,
) -> int:
    from app.services import fcm_push_service

    delivered = 0
    for uid in recipient_user_ids(
        db,
        company=company,
        site_id=site_id,
        module_view_code=module_view_code,
        exclude_user_id=submitter_user_id,
    ):
        if _already_notified(
            db,
            company_id=company.id,
            user_id=uid,
            kind=kind,
            entity_type=entity_type,
            entity_id=entity_id,
        ):
            continue
        row = AppNotification(
            company_id=company.id,
            user_id=uid,
            kind=kind,
            title=title,
            body=body,
            entity_type=entity_type,
            entity_id=entity_id,
        )
        db.add(row)
        db.flush()
        delivered += 1
        user = db.query(User).filter(User.id == uid).first()
        muted = bool(getattr(user, "notification_sound_muted", False))
        try:
            fcm_push_service.notify_after_app_notification(
                db,
                user_id=uid,
                notification_id=row.id,
                kind=kind,
                title=title,
                body=body,
                entity_type=entity_type,
                entity_id=entity_id,
                sound=not muted,
                tag=f"{kind}-{entity_id}",
                data=extra,
            )
        except Exception:
            logger.exception("%s FCM failed entity=%s user=%s", kind, entity_id, uid)
    return delivered


def _site_name(db: Session, site_id: Optional[int]) -> str:
    if not site_id:
        return "no site"
    site = db.query(Site).filter(Site.id == site_id).first()
    return (site.name if site else None) or "site"


def notify_incident_submitted(db: Session, *, company: Company, incident, submitter: User) -> int:
    """Best effort: a failure here must never fail the incident that was just saved."""
    try:
        site = _site_name(db, incident.site_id)
        who = (getattr(submitter, "full_name", None) or "Staff").strip()
        n = _notify(
            db,
            company=company,
            kind=KIND_INCIDENT,
            entity_type="incident",
            entity_id=incident.id,
            site_id=incident.site_id,
            module_view_code="incidents.view",
            title="New incident report",
            body=f"{who} submitted an incident at {site}.",
            submitter_user_id=submitter.id,
            extra={"site": site},
        )
        db.commit()
        return n
    except Exception:
        logger.exception("incident notification failed incident=%s", getattr(incident, "id", None))
        db.rollback()
        return 0


def notify_occurrence_submitted(db: Session, *, company: Company, sheet, submitter: User) -> int:
    try:
        site = _site_name(db, sheet.site_id)
        who = (getattr(submitter, "full_name", None) or "Staff").strip()
        n = _notify(
            db,
            company=company,
            kind=KIND_OCCURRENCE,
            entity_type="occurrence_sheet",
            entity_id=sheet.id,
            site_id=sheet.site_id,
            module_view_code="occurrence_sheets.view",
            title="Daily occurrence submitted",
            body=f"{who} submitted a daily occurrence sheet for {site}.",
            submitter_user_id=submitter.id,
            extra={"site": site},
        )
        db.commit()
        return n
    except Exception:
        logger.exception("occurrence notification failed sheet=%s", getattr(sheet, "id", None))
        db.rollback()
        return 0
