"""Accident Report Log — the digital form behind X-FORM-077.

Kept separate from incidents on purpose. An incident is an operational event a guard
logs during a shift and is counted in the monthly summary; an accident report is an
HSE-facing record about a person being hurt, with its own supervisor sign-off, SIA
number and emergency-services timings. Merging them would force every incident to carry
twenty accident fields it never uses.
"""

from __future__ import annotations

from datetime import date, datetime, time, timezone
from typing import Optional

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.orm import Session, joinedload

from app.models import AccidentAttachment, AccidentReport, Client, Guard, Site, User
from app.schemas import (
    AccidentAttachmentResponse,
    AccidentReportCreate,
    AccidentReportResponse,
    AccidentReportUpdate,
    ReportReviewRequest,
)
from app.storage_paths import resolve_storage_path
import os
from app.services import audit_service
from app.services.company_service import get_company_by_user_id
from app.services.portal_access import (
    get_linked_guard,
    is_client_portal_user,
    is_portal_role,
    is_staff_portal_user,
    pinned_site_ids,
)
from app.services.signature_service import normalize_signature_data
from app.services.report_validation import (
    MSG_ALREADY_REVIEWED,
    MSG_NOT_SUBMITTED,
    MSG_REPORT_LOCKED,
    assert_report_reviewable,
    assert_staff_submission_complete,
    touches_content,
)
from app.services.recycle_bin import archive as _bin_archive
from app.services.soft_delete import active_only

STATUSES = ("open", "reported", "under_review", "reviewed", "closed")
# open = Draft; reported / under_review = Pending (submitted, awaiting the manager);
# reviewed = signed off and locked. Staff submissions are stored as "reported".
PENDING_STATUSES = ("reported", "under_review")
FINAL_STATUSES = ("reviewed", "closed")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _status_of(row: AccidentReport) -> str:
    return (row.status or "open").strip().lower()


def _reference(db: Session, company_id: int, when: date) -> str:
    """ACC-<year>-<sequence>, unique per company per year."""
    year = when.year
    prefix = f"ACC-{year}-"
    count = (
        db.query(func.count(AccidentReport.id))
        .filter(
            AccidentReport.company_id == company_id,
            AccidentReport.reference.like(f"{prefix}%"),
        )
        .scalar()
        or 0
    )
    seq = count + 1
    ref = f"{prefix}{seq:04d}"
    # A deleted row leaves a gap, so step past any collision rather than reusing an id.
    while (
        db.query(AccidentReport.id)
        .filter(AccidentReport.company_id == company_id, AccidentReport.reference == ref)
        .first()
    ):
        seq += 1
        ref = f"{prefix}{seq:04d}"
    return ref


def _att_out(a: AccidentAttachment) -> AccidentAttachmentResponse:
    return AccidentAttachmentResponse(
        id=a.id,
        file_path=a.file_path,
        mime_type=a.mime_type,
        url=f"/accident-reports/{a.accident_report_id}/attachments/{a.id}/file",
        created_at=a.created_at,
    )


def _out(row: AccidentReport) -> AccidentReportResponse:
    data = AccidentReportResponse.model_validate(row)
    return data.model_copy(
        update={
            "site_name": row.site.name if row.site else None,
            "guard_name": row.guard.full_name if row.guard else None,
            "created_by_name": row.created_by.full_name if row.created_by else None,
            "reviewed_by_name": row.reviewed_by.full_name if row.reviewed_by else None,
            "attachments": [_att_out(a) for a in (row.attachments or [])],
        }
    )


def attachment_file(db: Session, user: User, report_id: int, attachment_id: int) -> tuple[str, str]:
    report = get_report(db, user, report_id)
    att = (
        db.query(AccidentAttachment)
        .filter(
            AccidentAttachment.id == attachment_id,
            AccidentAttachment.accident_report_id == report.id,
        )
        .first()
    )
    if not att or not att.file_path:
        raise HTTPException(status_code=404, detail="Attachment not found")
    path = resolve_storage_path(att.file_path)
    if not path or not os.path.exists(path):
        raise HTTPException(status_code=404, detail="Attachment not found")
    return path, (att.mime_type or "application/octet-stream")


def _scope(db: Session, user: User, q, *, writing: bool = False):
    """Narrow to what this login may see. Mirrors incident_service.

    A Staff account sees the reports it filed. Reading (not writing) also admits reports
    submitted for the manager, company-wide, because the manager reviews through their own
    Staff login — plus the one they signed off. Only the author can ever edit.
    """
    if is_client_portal_user(user) and user.client_id:
        q = q.filter(AccidentReport.client_id == user.client_id)
        pinned = pinned_site_ids(db, user)
        if pinned is not None:
            q = q.filter(AccidentReport.site_id.in_(pinned))
    if is_staff_portal_user(user):
        if writing:
            q = q.filter(AccidentReport.created_by_user_id == user.id)
        else:
            q = q.filter(
                (AccidentReport.created_by_user_id == user.id)
                | AccidentReport.status.in_(PENDING_STATUSES)
                | (AccidentReport.reviewed_by_user_id == user.id)
            )
    return q


def _resolve_site(db: Session, user: User, company_id: int, site_id: Optional[int]):
    if site_id is None:
        return None
    site = db.query(Site).filter(Site.id == site_id, Site.company_id == company_id).first()
    if not site:
        raise HTTPException(status_code=404, detail="Site not found")
    if is_client_portal_user(user):
        if user.client_id and site.client_id != user.client_id:
            raise HTTPException(status_code=403, detail="Site not assigned to your client")
        pinned = pinned_site_ids(db, user)
        if pinned is not None and site.id not in pinned:
            raise HTTPException(status_code=403, detail="Site not assigned to your login")
    elif is_portal_role(user):
        from app.services.portal_access import assert_site_visible
        assert_site_visible(db, user, site.id)
    return site


def create_report(
    db: Session,
    user: User,
    data: AccidentReportCreate,
    attachment_paths: Optional[list[tuple[str, Optional[str]]]] = None,
) -> AccidentReportResponse:
    company = get_company_by_user_id(db, user.id)
    site = _resolve_site(db, user, company.id, data.site_id)
    guard_id = data.guard_id
    if is_staff_portal_user(user):
        linked = get_linked_guard(db, user)
        if linked:
            guard_id = linked.id
        elif user.guard_id:
            guard_id = user.guard_id
        else:
            guard_id = None
    if guard_id is not None:
        owned = db.query(Guard.id).filter(Guard.id == guard_id, Guard.company_id == company.id).first()
        if not owned:
            raise HTTPException(status_code=404, detail="Employee not found")

    payload = data.model_dump()
    submit = bool(payload.pop("submit", False))
    payload.pop("site_id", None)
    payload.pop("guard_id", None)
    # Stage two (Checked By + reviewer signature) is only ever written by review_report.
    payload["checked_by"] = None
    payload["reviewer_signature_data"] = None
    payload["signature_data"] = normalize_signature_data(payload.get("signature_data"))
    if submit:
        assert_staff_submission_complete(
            site_id=data.site_id,
            action_taken=payload.get("action_taken"),
            signature_data=payload.get("signature_data"),
            emergency_services=[
                (bool(payload.get("police_informed")), payload.get("police_time_informed")),
                (bool(payload.get("fire_informed")), payload.get("fire_time_informed")),
                (bool(payload.get("ambulance_informed")), payload.get("ambulance_time_informed")),
            ],
        )
    payload["action_taken"] = (payload.get("action_taken") or "").strip() or None
    for time_key, flag_key in (
        ("police_time_informed", "police_informed"),
        ("fire_time_informed", "fire_informed"),
        ("ambulance_time_informed", "ambulance_informed"),
    ):
        if not payload.get(flag_key):
            payload[time_key] = None
        elif isinstance(payload.get(time_key), str):
            payload[time_key] = payload[time_key].strip() or None
    row = AccidentReport(
        company_id=company.id,
        site_id=site.id if site else None,
        client_id=site.client_id if site else None,
        guard_id=guard_id,
        created_by_user_id=user.id,
        reference=_reference(db, company.id, data.report_date),
        status="reported" if submit else "open",
        submitted_at=_now() if submit else None,
        **payload,
    )
    db.add(row)
    db.flush()
    for path, mime in attachment_paths or []:
        db.add(AccidentAttachment(accident_report_id=row.id, file_path=path, mime_type=mime))
    db.commit()
    db.refresh(row)
    return get_report(db, user, row.id)


def list_reports(
    db: Session,
    user: User,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    site_id: Optional[int] = None,
    status: Optional[str] = None,
) -> list[AccidentReportResponse]:
    company = get_company_by_user_id(db, user.id)
    q = active_only(
        db.query(AccidentReport)
        .options(
            joinedload(AccidentReport.site),
            joinedload(AccidentReport.guard),
            joinedload(AccidentReport.created_by),
            joinedload(AccidentReport.reviewed_by),
            joinedload(AccidentReport.attachments),
        )
        .filter(AccidentReport.company_id == company.id),
        AccidentReport,
    )
    q = _scope(db, user, q)
    if site_id:
        q = q.filter(AccidentReport.site_id == site_id)
    if status:
        wanted = status.strip().lower().replace(" ", "_")
        if wanted in PENDING_STATUSES:
            # "Pending Awaiting" covers both spellings of submitted-for-the-manager.
            q = q.filter(AccidentReport.status.in_(PENDING_STATUSES))
        else:
            q = q.filter(AccidentReport.status == wanted)
    if start_date:
        q = q.filter(AccidentReport.report_date >= start_date)
    if end_date:
        q = q.filter(AccidentReport.report_date <= end_date)
    rows = q.order_by(AccidentReport.report_date.desc(), AccidentReport.id.desc()).limit(500).all()
    return [_out(r) for r in rows]


def get_report(db: Session, user: User, report_id: int) -> AccidentReportResponse:
    company = get_company_by_user_id(db, user.id)
    q = active_only(
        db.query(AccidentReport)
        .options(
            joinedload(AccidentReport.site),
            joinedload(AccidentReport.guard),
            joinedload(AccidentReport.created_by),
            joinedload(AccidentReport.reviewed_by),
            joinedload(AccidentReport.attachments),
        )
        .filter(AccidentReport.id == report_id, AccidentReport.company_id == company.id),
        AccidentReport,
    )
    row = _scope(db, user, q).first()
    if not row:
        raise HTTPException(status_code=404, detail="Accident report not found")
    return _out(row)


def _row_for_write(
    db: Session, user: User, company_id: int, report_id: int, *, writing: bool = True
) -> AccidentReport:
    q = db.query(AccidentReport).filter(
        AccidentReport.id == report_id, AccidentReport.company_id == company_id
    )
    row = _scope(db, user, q, writing=writing).first()
    if not row:
        raise HTTPException(status_code=404, detail="Accident report not found")
    return row


def update_report(
    db: Session, user: User, report_id: int, data: AccidentReportUpdate
) -> AccidentReportResponse:
    company = get_company_by_user_id(db, user.id)
    row = _row_for_write(db, user, company.id, report_id)
    payload = data.model_dump(exclude_unset=True)
    submit = bool(payload.pop("submit", None))
    # Stage two (Checked By + reviewer signature) is only ever written by review_report.
    payload.pop("checked_by", None)
    payload.pop("reviewer_signature_data", None)
    if "signature_data" in payload:
        payload["signature_data"] = normalize_signature_data(payload.get("signature_data"))
    prev_status = _status_of(row)
    staff = is_staff_portal_user(user)

    new_status = prev_status
    if "status" in payload:
        wanted = (payload["status"] or "").strip().lower().replace(" ", "_")
        if wanted not in STATUSES:
            raise HTTPException(status_code=422, detail=f"status must be one of {', '.join(STATUSES)}")
        payload["status"] = wanted
        # A staff member may submit their own draft (status "reported"); every other
        # status is management's.
        if is_client_portal_user(user) or (
            staff and not (prev_status == "open" and wanted == "reported")
        ):
            raise HTTPException(status_code=403, detail="Insufficient permissions to change status")
        new_status = wanted
        if wanted == "reviewed" and prev_status != "reviewed":
            if not ((row.checked_by or "").strip() and (row.reviewer_signature_data or "").strip()):
                raise HTTPException(
                    status_code=422,
                    detail="Use the review step: Checked By and the reviewer's signature are required.",
                )
    content_edit = touches_content(payload)
    if (content_edit or submit) and prev_status in FINAL_STATUSES:
        raise HTTPException(status_code=409, detail=MSG_REPORT_LOCKED)
    submitting = prev_status == "open" and (submit or new_status == "reported")
    if submitting:
        new_status = "reported"
    if submitting or (content_edit and prev_status != "open"):
        # A submission, or an edit to one already submitted, must leave a complete
        # stage-one report: fields absent from the PATCH keep their stored value. A draft
        # (open) can be saved incomplete.
        def _merged(key: str):
            return payload[key] if key in payload else getattr(row, key, None)

        assert_staff_submission_complete(
            site_id=_merged("site_id"),
            action_taken=_merged("action_taken"),
            signature_data=_merged("signature_data"),
            emergency_services=[
                (bool(_merged("police_informed")), _merged("police_time_informed")),
                (bool(_merged("fire_informed")), _merged("fire_time_informed")),
                (bool(_merged("ambulance_informed")), _merged("ambulance_time_informed")),
            ],
        )
    payload.pop("status", None)
    if "site_id" in payload:
        site = _resolve_site(db, user, company.id, payload["site_id"])
        row.client_id = site.client_id if site else None
    if payload.get("guard_id") is not None:
        owned = (
            db.query(Guard.id)
            .filter(Guard.id == payload["guard_id"], Guard.company_id == company.id)
            .first()
        )
        if not owned:
            raise HTTPException(status_code=404, detail="Employee not found")

    for time_key, flag_key in (
        ("police_time_informed", "police_informed"),
        ("fire_time_informed", "fire_informed"),
        ("ambulance_time_informed", "ambulance_informed"),
    ):
        if time_key in payload and isinstance(payload[time_key], str):
            payload[time_key] = payload[time_key].strip() or None
        flag = payload[flag_key] if flag_key in payload else getattr(row, flag_key, False)
        if not flag:
            payload[time_key] = None

    for key, value in payload.items():
        setattr(row, key, value.strip() if isinstance(value, str) else value)
    if new_status != prev_status:
        row.status = new_status
        if submitting:
            row.submitted_at = _now()
        elif new_status == "open":
            # Sent back for amendment: the report must be signed off afresh.
            row.submitted_at = None
            row.reviewed_at = None
            row.reviewed_by_user_id = None
            row.checked_by = None
            row.reviewer_signature_data = None
        elif new_status == "reviewed" and row.reviewed_at is None:
            row.reviewed_at = _now()
            row.reviewed_by_user_id = user.id
        audit_service.log_action(
            db,
            company_id=company.id,
            user_id=user.id,
            action="status_change",
            entity_type="accident_report",
            entity_id=row.id,
            meta={"from": prev_status, "to": new_status, "reference": row.reference},
        )
    db.commit()
    return get_report(db, user, report_id)


def review_report(
    db: Session, user: User, report_id: int, data: ReportReviewRequest
) -> AccidentReportResponse:
    """Stage two: record Checked By and the reviewer's signature on a submitted report.

    Only those fields (and the review audit trail) are written — the staff member's
    content and signature are left exactly as submitted. A report is reviewed once; a
    repeat attempt is refused rather than overwriting the first reviewer, and afterwards
    the content is locked.
    """
    if is_client_portal_user(user):
        raise HTTPException(status_code=403, detail="Insufficient permissions to review reports")
    company = get_company_by_user_id(db, user.id)
    # Staff accounts can open a report submitted for the manager (that is how the manager
    # reviews it); anything they could not see is a 404, and tenants never mix.
    row = _row_for_write(db, user, company.id, report_id, writing=False)
    status = _status_of(row)
    if status == "reviewed" or (status == "closed" and row.reviewed_at is not None):
        raise HTTPException(status_code=409, detail=MSG_ALREADY_REVIEWED)
    if status not in PENDING_STATUSES:
        raise HTTPException(status_code=409, detail=MSG_NOT_SUBMITTED)
    signature = normalize_signature_data(data.reviewer_signature_data)
    checked_by = (data.checked_by or "").strip()
    assert_report_reviewable(checked_by=checked_by, reviewer_signature_data=signature)
    row.checked_by = checked_by
    row.reviewer_signature_data = signature
    row.reviewed_at = _now()
    row.reviewed_by_user_id = user.id
    row.status = "reviewed"
    audit_service.log_action(
        db,
        company_id=company.id,
        user_id=user.id,
        action="review",
        entity_type="accident_report",
        entity_id=row.id,
        meta={"from": status, "to": "reviewed", "reference": row.reference, "checked_by": checked_by},
    )
    db.commit()
    return get_report(db, user, report_id)


def delete_report(db: Session, user: User, report_id: int) -> None:
    company = get_company_by_user_id(db, user.id)
    row = _row_for_write(db, user, company.id, report_id)
    _bin_archive(row, user.id)
    db.commit()
