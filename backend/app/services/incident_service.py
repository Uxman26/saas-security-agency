from __future__ import annotations

import os
from datetime import date, datetime, time, timezone
from typing import Optional

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.orm import Session, joinedload

from app.authz import assert_owned_by_company
from app.models import Assignment, Client, Guard, Incident, IncidentAttachment, Site, User
from app.schemas import (
    IncidentAttachmentResponse,
    IncidentCreate,
    IncidentResponse,
    IncidentSummaryRow,
    IncidentUpdate,
)
from app.services.company_service import get_company_by_user_id
from app.services.signature_service import normalize_signature_data
from app.services.report_validation import assert_submission_complete, touches_content
from app.incident_catalog import (
    CATEGORY_KEYS,
    INCIDENT_CATEGORIES,
    SERVICE_FLAGS,
    category_label,
    normalize_category,
)
from app.services.portal_access import (
    assert_site_visible,
    get_linked_guard,
    is_client_portal_user,
    is_portal_role,
    is_staff_portal_user,
    pinned_site_ids,
    visible_assignment_or_404,
)
from app.services import audit_service
from app.storage_paths import resolve_storage_path

STATUSES = ("open", "reviewing", "reported", "closed")


def _normalize_status(raw: Optional[str]) -> Optional[str]:
    if raw is None:
        return None
    s = str(raw).strip().lower().replace(" ", "_")
    if s == "under_review":
        s = "reviewing"
    if s == "submit" or s == "submitted":
        s = "reported"
    return s if s in STATUSES else None


def _apply_client_portal_scope(db: Session, user: User, q):
    """Narrow incidents for client portal logins, including site-only (no client_id) pins."""
    if not is_client_portal_user(user):
        return q
    if user.client_id:
        q = q.filter(Incident.client_id == user.client_id)
        pinned = pinned_site_ids(db, user)
        if pinned is not None:
            q = q.filter(Incident.site_id.in_(pinned))
        return q
    pinned = pinned_site_ids(db, user)
    if pinned is not None:
        return q.filter(Incident.site_id.in_(pinned or {0}))
    return q.filter(Incident.id < 0)


def _apply_staff_portal_scope(db: Session, user: User, q):
    if not is_staff_portal_user(user):
        return q
    linked = get_linked_guard(db, user)
    if linked:
        return q.filter(
            (Incident.reported_by_user_id == user.id) | (Incident.guard_id == linked.id)
        )
    return q.filter(Incident.reported_by_user_id == user.id)


def _assert_portal_can_access_incident(db: Session, user: User, inc: Incident) -> None:
    if is_client_portal_user(user):
        if user.client_id:
            if inc.client_id != user.client_id:
                raise HTTPException(status_code=404, detail="Incident not found")
            pinned = pinned_site_ids(db, user)
            if pinned is not None and inc.site_id not in pinned:
                raise HTTPException(status_code=404, detail="Incident not found")
            return
        pinned = pinned_site_ids(db, user)
        if pinned is None or inc.site_id not in pinned:
            raise HTTPException(status_code=404, detail="Incident not found")
        return
    if is_staff_portal_user(user):
        linked = get_linked_guard(db, user)
        linked_id = linked.id if linked else None
        if inc.reported_by_user_id != user.id and (not linked_id or inc.guard_id != linked_id):
            raise HTTPException(status_code=404, detail="Incident not found")


def _att_out(a: IncidentAttachment) -> IncidentAttachmentResponse:
    # Points at an authenticated endpoint, not the raw file. Incident photos used to be
    # served from a public static mount, so anyone with the path could read another
    # tenant's evidence without logging in.
    return IncidentAttachmentResponse(
        id=a.id,
        file_path=a.file_path,
        mime_type=a.mime_type,
        url=f"/incidents/{a.incident_id}/attachments/{a.id}/file",
        created_at=a.created_at,
    )


def attachment_file(db: Session, user: User, incident_id: int, attachment_id: int) -> tuple[str, str]:
    """Resolve an attachment to an on-disk path, scoped to the caller's tenant.

    Goes through get_incident so the client-portal and staff-portal narrowing applies
    here exactly as it does when listing incidents.
    """
    incident = get_incident(db, user, incident_id)
    att = (
        db.query(IncidentAttachment)
        .filter(
            IncidentAttachment.id == attachment_id,
            IncidentAttachment.incident_id == incident.id,
        )
        .first()
    )
    if not att or not att.file_path:
        raise HTTPException(status_code=404, detail="Attachment not found")
    path = resolve_storage_path(att.file_path)
    if not path or not os.path.exists(path):
        raise HTTPException(status_code=404, detail="Attachment not found")
    return path, (att.mime_type or "application/octet-stream")


def _out(inc: Incident) -> IncidentResponse:
    return IncidentResponse(
        id=inc.id,
        company_id=inc.company_id,
        client_id=inc.client_id,
        client_name=inc.client.name if inc.client else None,
        site_id=inc.site_id,
        site_name=inc.site.name if inc.site else None,
        reported_by_user_id=inc.reported_by_user_id,
        reported_by_name=inc.reported_by.full_name if inc.reported_by else None,
        guard_id=inc.guard_id,
        assignment_id=inc.assignment_id,
        notes=inc.notes,
        category=normalize_category(inc.category),
        category_label=category_label(inc.category),
        police_called=bool(inc.police_called),
        ambulance_called=bool(inc.ambulance_called),
        fire_brigade_called=bool(inc.fire_brigade_called),
        action_taken=getattr(inc, "action_taken", None),
        checked_by=getattr(inc, "checked_by", None),
        signature_name=getattr(inc, "signature_name", None),
        signature_data=getattr(inc, "signature_data", None),
        reviewer_signature_data=getattr(inc, "reviewer_signature_data", None),
        latitude=inc.latitude,
        longitude=inc.longitude,
        accuracy=inc.accuracy,
        occurred_at=inc.occurred_at,
        status=_normalize_status(inc.status) or (inc.status or "open"),
        created_at=inc.created_at,
        attachments=[_att_out(a) for a in (inc.attachments or [])],
    )


def create_incident(
    db: Session,
    user: User,
    data: IncidentCreate,
    attachment_paths: Optional[list[tuple[str, Optional[str]]]] = None,
) -> IncidentResponse:
    try:
        return _create_incident(db, user, data, attachment_paths)
    except Exception:
        # Photos are written to disk before the row exists; a rejected submission (for
        # example a missing signature) must not leave them orphaned.
        db.rollback()
        for path, _mime in attachment_paths or []:
            try:
                os.remove(path)
            except OSError:
                pass
        raise


def _create_incident(
    db: Session,
    user: User,
    data: IncidentCreate,
    attachment_paths: Optional[list[tuple[str, Optional[str]]]] = None,
) -> IncidentResponse:
    staff_sig = normalize_signature_data(getattr(data, "signature_data", None))
    reviewer_sig = normalize_signature_data(getattr(data, "reviewer_signature_data", None))
    assert_submission_complete(
        action_taken=data.action_taken,
        checked_by=data.checked_by,
        signature_data=staff_sig,
        reviewer_signature_data=reviewer_sig,
    )
    company = get_company_by_user_id(db, user.id)
    client_id = data.client_id
    if is_client_portal_user(user):
        client_id = user.client_id
    if data.site_id:
        site = db.query(Site).filter(Site.id == data.site_id, Site.company_id == company.id).first()
        if not site:
            raise HTTPException(status_code=404, detail="Site not found")
        if is_portal_role(user):
            assert_site_visible(db, user, site.id)
        if client_id is None:
            client_id = site.client_id
    guard_id = data.guard_id
    if is_staff_portal_user(user):
        linked = get_linked_guard(db, user)
        if not linked:
            raise HTTPException(status_code=400, detail="Staff account is not linked to a staff profile")
        guard_id = linked.id
    assert_owned_by_company(db, Guard, guard_id, company.id, field_name="guard_id")
    assert_owned_by_company(db, Client, client_id, company.id, field_name="client_id")
    if data.assignment_id is not None:
        if is_portal_role(user):
            visible_assignment_or_404(db, user, data.assignment_id, company.id)
        else:
            owns_assignment = (
                db.query(Assignment.id)
                .join(Guard, Assignment.guard_id == Guard.id)
                .filter(Assignment.id == data.assignment_id, Guard.company_id == company.id)
                .first()
            )
            if not owns_assignment:
                raise HTTPException(status_code=422, detail="Invalid assignment_id")
    occurred = data.occurred_at or datetime.now(timezone.utc)
    inc = Incident(
        company_id=company.id,
        client_id=client_id,
        site_id=data.site_id,
        reported_by_user_id=user.id,
        guard_id=guard_id,
        assignment_id=data.assignment_id,
        notes=data.notes.strip(),
        category=normalize_category(data.category),
        police_called=bool(data.police_called),
        ambulance_called=bool(data.ambulance_called),
        fire_brigade_called=bool(data.fire_brigade_called),
        action_taken=(data.action_taken or "").strip() or None,
        checked_by=(data.checked_by or "").strip() or None,
        signature_name=(data.signature_name or "").strip() or None,
        signature_data=staff_sig,
        reviewer_signature_data=reviewer_sig,
        latitude=data.latitude,
        longitude=data.longitude,
        accuracy=data.accuracy,
        occurred_at=occurred,
        status="open",
    )
    db.add(inc)
    db.flush()
    for path, mime in attachment_paths or []:
        db.add(IncidentAttachment(incident_id=inc.id, file_path=path, mime_type=mime))
    db.commit()
    # After the commit so a notification problem can never undo or fail the report.
    from app.services import report_notify_service

    report_notify_service.notify_incident_submitted(db, company=company, incident=inc, submitter=user)
    return get_incident(db, user, inc.id)


def list_incidents(
    db: Session,
    user: User,
    *,
    status: Optional[str] = None,
    site_id: Optional[int] = None,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
) -> list[IncidentResponse]:
    company = get_company_by_user_id(db, user.id)
    q = (
        db.query(Incident)
        .options(
            joinedload(Incident.client),
            joinedload(Incident.site),
            joinedload(Incident.reported_by),
            joinedload(Incident.attachments),
        )
        .filter(Incident.company_id == company.id)
    )
    if status:
        wanted = _normalize_status(status)
        if not wanted:
            raise HTTPException(status_code=422, detail=f"status must be one of {', '.join(STATUSES)}")
        q = q.filter(Incident.status == wanted)
    if site_id:
        q = q.filter(Incident.site_id == site_id)
    q = _apply_client_portal_scope(db, user, q)
    q = _apply_staff_portal_scope(db, user, q)
    if start_date:
        q = q.filter(Incident.occurred_at >= datetime.combine(start_date, time.min))
    if end_date:
        q = q.filter(Incident.occurred_at <= datetime.combine(end_date, time.max))
    rows = q.order_by(Incident.occurred_at.desc()).limit(300).all()
    return [_out(r) for r in rows]


def get_incident(db: Session, user: User, incident_id: int) -> IncidentResponse:
    company = get_company_by_user_id(db, user.id)
    inc = (
        db.query(Incident)
        .options(
            joinedload(Incident.client),
            joinedload(Incident.site),
            joinedload(Incident.reported_by),
            joinedload(Incident.attachments),
        )
        .filter(Incident.id == incident_id, Incident.company_id == company.id)
        .first()
    )
    if not inc:
        raise HTTPException(status_code=404, detail="Incident not found")
    _assert_portal_can_access_incident(db, user, inc)
    return _out(inc)


def update_incident(db: Session, user: User, incident_id: int, data: IncidentUpdate) -> IncidentResponse:
    company = get_company_by_user_id(db, user.id)
    inc = db.query(Incident).filter(Incident.id == incident_id, Incident.company_id == company.id).first()
    if not inc:
        raise HTTPException(status_code=404, detail="Incident not found")
    _assert_portal_can_access_incident(db, user, inc)
    if is_client_portal_user(user) or is_staff_portal_user(user):
        if is_staff_portal_user(user) and inc.reported_by_user_id != user.id:
            raise HTTPException(status_code=404, detail="Incident not found")
        if data.status is not None:
            raise HTTPException(status_code=403, detail="Insufficient permissions to change status")
    payload = data.model_dump(exclude_unset=True)
    for sig_key in ("signature_data", "reviewer_signature_data"):
        if sig_key in payload:
            payload[sig_key] = normalize_signature_data(payload.get(sig_key))
    if "notes" in payload and not (payload.get("notes") or "").strip():
        raise HTTPException(status_code=422, detail="Details of Incident are required.")
    if touches_content(payload):
        # An edit is a re-submission: the record as it would be saved must still carry
        # the action, the reviewer and both signatures. Fields absent from the PATCH
        # keep their stored value, so a partial edit of a complete report passes.
        def _merged(key: str):
            return payload[key] if key in payload else getattr(inc, key, None)

        assert_submission_complete(
            action_taken=_merged("action_taken"),
            checked_by=_merged("checked_by"),
            signature_data=_merged("signature_data"),
            reviewer_signature_data=_merged("reviewer_signature_data"),
        )
    prev_status = (inc.status or "open").strip().lower()
    if "category" in payload:
        payload["category"] = normalize_category(payload["category"])
    if "status" in payload:
        wanted = _normalize_status(payload.get("status"))
        if not wanted:
            raise HTTPException(status_code=422, detail=f"status must be one of {', '.join(STATUSES)}")
        payload["status"] = wanted
    for k, v in payload.items():
        setattr(inc, k, v.strip() if isinstance(v, str) else v)
    if "status" in payload and payload["status"] != prev_status:
        audit_service.log_action(
            db,
            company_id=company.id,
            user_id=user.id,
            action="status_change",
            entity_type="incident",
            entity_id=inc.id,
            meta={"from": prev_status, "to": payload["status"]},
        )
    db.commit()
    return get_incident(db, user, incident_id)


def matrix_report(
    db: Session,
    user: User,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    site_id: Optional[int] = None,
) -> "IncidentMatrixReport":
    """Incident Reports Summary: one row per site, one column per category.

    Mirrors the sheet the client already receives on paper — supplier, site, a count for
    every category, then the three services-called columns and a row total. Sites with no
    incidents in the window are left out; a row of zeros carries no information.
    """
    from app.schemas import IncidentMatrixReport, IncidentMatrixRow

    company = get_company_by_user_id(db, user.id)
    q = (
        db.query(Incident)
        .options(joinedload(Incident.site))
        .filter(Incident.company_id == company.id)
    )
    if site_id:
        q = q.filter(Incident.site_id == site_id)
    q = _apply_client_portal_scope(db, user, q)
    q = _apply_staff_portal_scope(db, user, q)
    if start_date:
        q = q.filter(Incident.occurred_at >= datetime.combine(start_date, time.min))
    if end_date:
        q = q.filter(Incident.occurred_at <= datetime.combine(end_date, time.max))

    def blank(site_id_: Optional[int], name: str, supplier: str) -> "IncidentMatrixRow":
        return IncidentMatrixRow(
            site_id=site_id_,
            site_name=name,
            supplier=supplier,
            categories={k: 0 for k in CATEGORY_KEYS},
            services={s.key: 0 for s in SERVICE_FLAGS},
            total_incidents=0,
        )

    rows: dict[Optional[int], IncidentMatrixRow] = {}
    totals = blank(None, "Total", "")

    for inc in q.all():
        site = inc.site
        name = (site.name if site else "") or "Unassigned"
        supplier = _supplier_name(site, company)
        row = rows.get(inc.site_id)
        if row is None:
            row = blank(inc.site_id, name, supplier)
            rows[inc.site_id] = row
        cat = normalize_category(inc.category)
        for bucket in (row, totals):
            bucket.categories[cat] = bucket.categories.get(cat, 0) + 1
            bucket.total_incidents += 1
            if inc.police_called:
                bucket.services["police_called"] += 1
            if inc.ambulance_called:
                bucket.services["ambulance_called"] += 1
            if inc.fire_brigade_called:
                bucket.services["fire_brigade_called"] += 1

    ordered = sorted(rows.values(), key=lambda r: (r.supplier.lower(), r.site_name.lower()))
    return IncidentMatrixReport(
        period_start=start_date,
        period_end=end_date,
        company_name=company.name or "",
        category_columns=[{"key": c.key, "label": c.label} for c in INCIDENT_CATEGORIES],
        service_columns=[{"key": s.key, "label": s.label} for s in SERVICE_FLAGS],
        rows=ordered,
        totals=totals,
    )


def _supplier_name(site, company) -> str:
    """The "Supplier" column: whoever provides the guarding at that site.

    Falls back through sub-contractor, main contractor, contractor, then the tenant's own
    name — a directly staffed site is supplied by the company itself.
    """
    for attr in ("sub_contractor", "main_contractor", "contractor"):
        linked = getattr(site, attr, None) if site else None
        name = (getattr(linked, "name", "") or "").strip()
        if name:
            return name
    return (company.name or "").strip()


def summary_report(
    db: Session,
    user: User,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
) -> list[IncidentSummaryRow]:
    company = get_company_by_user_id(db, user.id)
    q = (
        db.query(Incident.status, Incident.site_id, func.count(Incident.id))
        .filter(Incident.company_id == company.id)
        .group_by(Incident.status, Incident.site_id)
    )
    q = _apply_client_portal_scope(db, user, q)
    q = _apply_staff_portal_scope(db, user, q)
    if start_date:
        q = q.filter(Incident.occurred_at >= datetime.combine(start_date, time.min))
    if end_date:
        q = q.filter(Incident.occurred_at <= datetime.combine(end_date, time.max))
    rows = q.all()
    site_ids = {r[1] for r in rows if r[1]}
    sites = {s.id: s.name for s in db.query(Site).filter(Site.id.in_(site_ids)).all()} if site_ids else {}
    return [
        IncidentSummaryRow(status=st, count=cnt, site_id=sid, site_name=sites.get(sid) if sid else None)
        for st, sid, cnt in rows
    ]
