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
    ReportReviewRequest,
)
from app.services.company_service import get_company_by_user_id
from app.services.signature_service import normalize_signature_data
from app.services.report_validation import (
    MSG_ALREADY_REVIEWED,
    MSG_NOT_SUBMITTED,
    MSG_REPORT_LOCKED,
    assert_report_reviewable,
    assert_staff_submission_complete,
    touches_content,
)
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
from app.services.recycle_bin import archive as _bin_archive
from app.storage_paths import resolve_storage_path

STATUSES = ("open", "reviewing", "reported", "reviewed", "closed")
# open = Draft; reported / reviewing = Pending (submitted, awaiting the manager);
# reviewed = signed off and locked.
PENDING_STATUSES = ("reported", "reviewing")
# Once reviewed the report is final: its content can no longer be rewritten. Until then
# (draft or submitted-for-manager) the staff member who filed it can keep editing.
FINAL_STATUSES = ("reviewed", "closed")


def _now() -> datetime:
    return datetime.now(timezone.utc)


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
    # Reports submitted for the manager are visible company-wide to Staff accounts
    # (the manager reviews through their own Staff login, as for occurrence sheets), and
    # the one they signed off stays readable afterwards. Viewing never grants editing.
    review_visible = Incident.status.in_(PENDING_STATUSES) | (Incident.reviewed_by_user_id == user.id)
    if linked:
        return q.filter(
            (Incident.reported_by_user_id == user.id) | (Incident.guard_id == linked.id) | review_visible
        )
    return q.filter((Incident.reported_by_user_id == user.id) | review_visible)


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
            if _normalize_status(inc.status) in PENDING_STATUSES or inc.reviewed_by_user_id == user.id:
                return  # readable so the manager can review it; writes re-check ownership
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
        police_time_informed=getattr(inc, "police_time_informed", None),
        ambulance_time_informed=getattr(inc, "ambulance_time_informed", None),
        fire_brigade_time_informed=getattr(inc, "fire_brigade_time_informed", None),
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
        submitted_at=getattr(inc, "submitted_at", None),
        reviewed_at=getattr(inc, "reviewed_at", None),
        reviewed_by_user_id=getattr(inc, "reviewed_by_user_id", None),
        reviewed_by_name=inc.reviewed_by.full_name if getattr(inc, "reviewed_by", None) else None,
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
    police_time = (getattr(data, "police_time_informed", None) or "").strip() or None
    ambulance_time = (getattr(data, "ambulance_time_informed", None) or "").strip() or None
    fire_time = (getattr(data, "fire_brigade_time_informed", None) or "").strip() or None
    submit = bool(getattr(data, "submit", False))
    if submit:
        # Stage one: site, action taken, informed times and the staff signature. Checked
        # By and the reviewer's signature belong to the manager's review (stage two).
        assert_staff_submission_complete(
            site_id=data.site_id,
            action_taken=data.action_taken,
            signature_data=staff_sig,
            emergency_services=[
                (bool(data.police_called), police_time),
                (bool(data.ambulance_called), ambulance_time),
                (bool(data.fire_brigade_called), fire_time),
            ],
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
        police_time_informed=police_time if data.police_called else None,
        ambulance_time_informed=ambulance_time if data.ambulance_called else None,
        fire_brigade_time_informed=fire_time if data.fire_brigade_called else None,
        action_taken=(data.action_taken or "").strip() or None,
        # checked_by / reviewer_signature_data are stage two: only review_incident writes them.
        signature_name=(data.signature_name or "").strip() or None,
        signature_data=staff_sig,
        latitude=data.latitude,
        longitude=data.longitude,
        accuracy=data.accuracy,
        occurred_at=occurred,
        status="reported" if submit else "open",
        submitted_at=_now() if submit else None,
    )
    db.add(inc)
    db.flush()
    for path, mime in attachment_paths or []:
        db.add(IncidentAttachment(incident_id=inc.id, file_path=path, mime_type=mime))
    db.commit()
    if submit:
        _announce_submission(db, company, inc, user)
    return get_incident(db, user, inc.id)


def _announce_submission(db: Session, company, inc: Incident, user: User) -> None:
    """Tell the reviewers a report is ready. After the commit so a notification problem
    can never undo or fail the report; report_notify_service dedupes per report."""
    from app.services import report_notify_service

    report_notify_service.notify_incident_submitted(db, company=company, incident=inc, submitter=user)


def delete_incident(db: Session, user: User, incident_id: int) -> None:
    """Soft-delete into the recycle bin (same pattern as accident / occurrence)."""
    company = get_company_by_user_id(db, user.id)
    inc = db.query(Incident).filter(Incident.id == incident_id, Incident.company_id == company.id).first()
    if not inc:
        raise HTTPException(status_code=404, detail="Incident not found")
    _assert_portal_can_access_incident(db, user, inc)
    _bin_archive(inc, user.id)
    db.commit()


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
            joinedload(Incident.reviewed_by),
            joinedload(Incident.attachments),
        )
        .filter(Incident.company_id == company.id)
    )
    if status:
        wanted = _normalize_status(status)
        if not wanted:
            raise HTTPException(status_code=422, detail=f"status must be one of {', '.join(STATUSES)}")
        if wanted in PENDING_STATUSES:
            # "Pending Awaiting" covers both spellings of submitted-for-the-manager.
            q = q.filter(Incident.status.in_(PENDING_STATUSES))
        else:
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
            joinedload(Incident.reviewed_by),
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
    prev_status = _normalize_status(inc.status) or "open"
    staff = is_staff_portal_user(user)
    if is_client_portal_user(user) or staff:
        if staff and inc.reported_by_user_id != user.id:
            # Visible for review, but only the staff member who filed it can edit it.
            raise HTTPException(status_code=404, detail="Incident not found")
        # A staff member may submit their own draft (status "reported"); every other
        # status is management's.
        submitting_own_draft = (
            staff
            and prev_status == "open"
            and _normalize_status(data.status) == "reported"
        )
        if data.status is not None and not submitting_own_draft:
            raise HTTPException(status_code=403, detail="Insufficient permissions to change status")
    payload = data.model_dump(exclude_unset=True)
    submit = bool(payload.pop("submit", None))
    # Stage two (Checked By + reviewer signature) is only ever written by review_incident.
    payload.pop("checked_by", None)
    payload.pop("reviewer_signature_data", None)
    if "signature_data" in payload:
        payload["signature_data"] = normalize_signature_data(payload.get("signature_data"))
    if "notes" in payload and not (payload.get("notes") or "").strip():
        raise HTTPException(status_code=422, detail="Details of Incident are required.")
    content_edit = touches_content(payload)
    if (content_edit or submit) and prev_status in FINAL_STATUSES:
        raise HTTPException(status_code=409, detail=MSG_REPORT_LOCKED)
    if "category" in payload:
        payload["category"] = normalize_category(payload["category"])
    new_status = prev_status
    if "status" in payload:
        wanted = _normalize_status(payload.get("status"))
        if not wanted:
            raise HTTPException(status_code=422, detail=f"status must be one of {', '.join(STATUSES)}")
        new_status = wanted
        if wanted == "reviewed" and prev_status != "reviewed":
            if not ((inc.checked_by or "").strip() and (inc.reviewer_signature_data or "").strip()):
                raise HTTPException(
                    status_code=422,
                    detail="Use the review step: Checked By and the reviewer's signature are required.",
                )
    submitting = prev_status == "open" and (submit or new_status == "reported")
    if submitting:
        new_status = "reported"
    if "site_id" in payload and payload["site_id"] is not None:
        site = db.query(Site).filter(Site.id == payload["site_id"], Site.company_id == company.id).first()
        if not site:
            raise HTTPException(status_code=404, detail="Site not found")
        if is_portal_role(user):
            assert_site_visible(db, user, site.id)
        if site.client_id and not is_client_portal_user(user):
            inc.client_id = site.client_id
    if submitting or (content_edit and prev_status != "open"):
        # A submission, or an edit to one already submitted, must leave a complete
        # stage-one report. Fields absent from the PATCH keep their stored value. A draft
        # (open) can be saved incomplete.
        def _merged(key: str):
            return payload[key] if key in payload else getattr(inc, key, None)

        assert_staff_submission_complete(
            site_id=_merged("site_id"),
            action_taken=_merged("action_taken"),
            signature_data=_merged("signature_data"),
            emergency_services=[
                (bool(_merged("police_called")), _merged("police_time_informed")),
                (bool(_merged("ambulance_called")), _merged("ambulance_time_informed")),
                (bool(_merged("fire_brigade_called")), _merged("fire_brigade_time_informed")),
            ],
        )
    payload.pop("status", None)
    for time_key, flag_key in (
        ("police_time_informed", "police_called"),
        ("ambulance_time_informed", "ambulance_called"),
        ("fire_brigade_time_informed", "fire_brigade_called"),
    ):
        if time_key in payload and isinstance(payload[time_key], str):
            payload[time_key] = payload[time_key].strip() or None
        flag = payload[flag_key] if flag_key in payload else getattr(inc, flag_key, False)
        if not flag:
            payload[time_key] = None
    for k, v in payload.items():
        setattr(inc, k, v.strip() if isinstance(v, str) else v)
    if new_status != prev_status:
        inc.status = new_status
        if submitting:
            inc.submitted_at = _now()
        elif new_status == "open":
            # Sent back for amendment: the report must be signed off afresh.
            inc.submitted_at = None
            inc.reviewed_at = None
            inc.reviewed_by_user_id = None
            inc.checked_by = None
            inc.reviewer_signature_data = None
        elif new_status == "reviewed" and inc.reviewed_at is None:
            inc.reviewed_at = _now()
            inc.reviewed_by_user_id = user.id
        audit_service.log_action(
            db,
            company_id=company.id,
            user_id=user.id,
            action="status_change",
            entity_type="incident",
            entity_id=inc.id,
            meta={"from": prev_status, "to": new_status},
        )
    db.commit()
    if submitting:
        _announce_submission(db, company, inc, user)
    return get_incident(db, user, incident_id)


def review_incident(
    db: Session, user: User, incident_id: int, data: ReportReviewRequest
) -> IncidentResponse:
    """Stage two: record Checked By and the reviewer's signature on a submitted report.

    Only those fields (and the review audit trail) are written — the staff member's
    content and signature are left exactly as submitted. A report is reviewed once; a
    repeat attempt is refused rather than overwriting the first reviewer, and afterwards
    the content is locked.
    """
    if is_client_portal_user(user):
        raise HTTPException(status_code=403, detail="Insufficient permissions to review reports")
    company = get_company_by_user_id(db, user.id)
    inc = db.query(Incident).filter(Incident.id == incident_id, Incident.company_id == company.id).first()
    if not inc:
        raise HTTPException(status_code=404, detail="Incident not found")
    # Staff accounts can open a report submitted for the manager (that is how the manager
    # reviews it); anything they could not see is a 404, and tenants never mix.
    _assert_portal_can_access_incident(db, user, inc)
    status = _normalize_status(inc.status) or "open"
    if status == "reviewed" or (status == "closed" and inc.reviewed_at is not None):
        raise HTTPException(status_code=409, detail=MSG_ALREADY_REVIEWED)
    if status not in PENDING_STATUSES:
        raise HTTPException(status_code=409, detail=MSG_NOT_SUBMITTED)
    signature = normalize_signature_data(data.reviewer_signature_data)
    checked_by = (data.checked_by or "").strip()
    assert_report_reviewable(checked_by=checked_by, reviewer_signature_data=signature)
    inc.checked_by = checked_by
    inc.reviewer_signature_data = signature
    inc.reviewed_at = _now()
    inc.reviewed_by_user_id = user.id
    inc.status = "reviewed"
    audit_service.log_action(
        db,
        company_id=company.id,
        user_id=user.id,
        action="review",
        entity_type="incident",
        entity_id=inc.id,
        meta={"from": status, "to": "reviewed", "checked_by": checked_by},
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
