from datetime import date
from typing import List, Optional
import os
import uuid

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from sqlalchemy.orm import Session

from app.auth import get_current_user
from app.database import get_db
from app.models import User
from app.rbac import require_module, user_has_permission_db
from app.schemas import (
    IncidentCreate,
    IncidentMatrixReport,
    IncidentResponse,
    IncidentSummaryRow,
    IncidentUpdate,
    ReportReviewRequest,
)
from app.services import incident_service
from app.services.image_avif_service import is_image_filename, save_upload_as_avif
from app.storage_paths import INCIDENT_PHOTOS_DIR, ensure_upload_dirs

router = APIRouter(prefix="/incidents", tags=["incidents"])


@router.get("", response_model=list[IncidentResponse])
def list_incidents(
    status: Optional[str] = None,
    site_id: Optional[int] = None,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("incidents", "view")),
):
    return incident_service.list_incidents(
        db, current_user, status=status, site_id=site_id, start_date=start_date, end_date=end_date
    )


@router.post("", response_model=IncidentResponse, status_code=status.HTTP_201_CREATED)
def create_incident(
    body: IncidentCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("incidents", "create")),
):
    return incident_service.create_incident(db, current_user, body)


@router.post("/with-images", response_model=IncidentResponse, status_code=status.HTTP_201_CREATED)
async def create_incident_with_images(
    notes: str = Form(...),
    latitude: Optional[float] = Form(None),
    longitude: Optional[float] = Form(None),
    accuracy: Optional[float] = Form(None),
    occurred_at: Optional[str] = Form(None),
    site_id: Optional[int] = Form(None),
    client_id: Optional[int] = Form(None),
    assignment_id: Optional[int] = Form(None),
    guard_id: Optional[int] = Form(None),
    category: Optional[str] = Form(None),
    police_called: bool = Form(False),
    ambulance_called: bool = Form(False),
    fire_brigade_called: bool = Form(False),
    police_time_informed: Optional[str] = Form(None),
    ambulance_time_informed: Optional[str] = Form(None),
    fire_brigade_time_informed: Optional[str] = Form(None),
    action_taken: Optional[str] = Form(None),
    checked_by: Optional[str] = Form(None),
    signature_name: Optional[str] = Form(None),
    signature_data: Optional[str] = Form(None),
    reviewer_signature_data: Optional[str] = Form(None),
    # False saves a draft; True submits for the manager (stage one rules apply).
    submit: bool = Form(False),
    images: List[UploadFile] = File(default=[]),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("incidents", "create_with_images")),
):
    from datetime import datetime

    occurred = None
    if occurred_at:
        try:
            occurred = datetime.fromisoformat(occurred_at.replace("Z", "+00:00"))
        except ValueError:
            occurred = None
    attachments: list[tuple[str, Optional[str]]] = []
    ensure_upload_dirs()
    for img in images or []:
        if not img.filename or not is_image_filename(img.filename):
            continue
        base = os.path.join(INCIDENT_PHOTOS_DIR, f"{uuid.uuid4().hex}")
        dest, mime = save_upload_as_avif(img.file, base)
        attachments.append((dest, mime))
    body = IncidentCreate(
        notes=notes,
        latitude=latitude,
        longitude=longitude,
        accuracy=accuracy,
        occurred_at=occurred,
        site_id=site_id,
        client_id=client_id,
        assignment_id=assignment_id,
        guard_id=guard_id,
        category=category,
        police_called=police_called,
        ambulance_called=ambulance_called,
        fire_brigade_called=fire_brigade_called,
        police_time_informed=police_time_informed,
        ambulance_time_informed=ambulance_time_informed,
        fire_brigade_time_informed=fire_brigade_time_informed,
        action_taken=action_taken,
        checked_by=checked_by,
        signature_name=signature_name,
        signature_data=signature_data,
        reviewer_signature_data=reviewer_signature_data,
        submit=submit,
    )
    return incident_service.create_incident(db, current_user, body, attachment_paths=attachments)


@router.get("/reports/summary", response_model=list[IncidentSummaryRow])
def summary(
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("incidents", "reports")),
):
    return incident_service.summary_report(db, current_user, start_date, end_date)


@router.get("/location")
def incident_location(
    lat: float,
    lng: float,
    current_user: User = Depends(get_current_user),
):
    """Readable place name for a recorded incident fix. Does not change stored coordinates."""
    from app.services.geocode_service import reverse_geocode

    if not (-90.0 <= lat <= 90.0 and -180.0 <= lng <= 180.0):
        raise HTTPException(status_code=400, detail="Coordinates are out of range")
    return {"location_name": reverse_geocode(lat, lng)}


@router.get("/catalogue")
def incident_catalogue(
    current_user: User = Depends(require_module("incidents", "view")),
):
    """Category and services-called options for the incident form and report header."""
    from app.incident_catalog import catalogue

    return catalogue()


@router.get("/reports/matrix", response_model=IncidentMatrixReport)
def incident_matrix(
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    site_id: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("incidents", "summary_report")),
):
    """Incident Reports Summary — sites down, categories across."""
    return incident_service.matrix_report(db, current_user, start_date, end_date, site_id)


@router.get("/{incident_id}/attachments/{attachment_id}/file")
def download_attachment(
    incident_id: int,
    attachment_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Serve an incident photo to anyone who may open the parent incident.

    Staff/client portal logins often hold ``my_portal.incidents_view`` without the
    management ``incidents.attachments_view`` tick — gating on the latter alone made
    every mobile thumbnail 403. Scope is still enforced inside ``attachment_file``.
    AVIF uploads are converted to JPEG so web and Flutter clients can decode them.
    """
    from app.services.image_avif_service import image_file_response

    allowed = (
        user_has_permission_db(db, current_user, "incidents.attachments_view")
        or user_has_permission_db(db, current_user, "incidents.view")
        or user_has_permission_db(db, current_user, "my_portal.incidents_view")
        or user_has_permission_db(db, current_user, "client_portal.view")
    )
    if not allowed:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Insufficient permissions")

    path, _mime = incident_service.attachment_file(db, current_user, incident_id, attachment_id)
    return image_file_response(path)


@router.get("/{incident_id}/pdf")
def incident_pdf_download(
    incident_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("incidents", "view")),
):
    """The complete report as a PDF, ending with Checked By and both signatures."""
    from fastapi.responses import Response

    from app.models import Company, Incident
    from app.services import incident_pdf

    # Same scope check as the record itself (tenant, client pin, staff ownership).
    out = incident_service.get_incident(db, current_user, incident_id)
    company = db.query(Company).filter(Company.id == out.company_id).first()
    from sqlalchemy.orm import joinedload

    row = (
        db.query(Incident)
        .options(joinedload(Incident.site), joinedload(Incident.attachments), joinedload(Incident.reviewed_by))
        .filter(Incident.id == incident_id)
        .first()
    )
    pdf = incident_pdf.render_incident_pdf(
        row, company, site_name=out.site_name or "", reported_by_name=out.reported_by_name or ""
    )
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="incident-{incident_id}.pdf"'},
    )


@router.get("/{incident_id}", response_model=IncidentResponse)
def get_incident(
    incident_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("incidents", "view")),
):
    return incident_service.get_incident(db, current_user, incident_id)


@router.post("/{incident_id}/review", response_model=IncidentResponse)
def review_incident(
    incident_id: int,
    body: ReportReviewRequest,
    db: Session = Depends(get_db),
    # There is no separate manager role: the manager reviews through a Staff account, so
    # this needs the same module access as editing a report (the guard also admits
    # Admin/Controller). Tenant scope and the report's own state are enforced in the service.
    current_user: User = Depends(require_module("incidents", "edit")),
):
    """Stage two of the workflow: Checked By plus the manager's signature."""
    return incident_service.review_incident(db, current_user, incident_id, body)


@router.patch("/{incident_id}", response_model=IncidentResponse)
def patch_incident(
    incident_id: int,
    body: IncidentUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("incidents", "edit")),
):
    # Editing notes or the site is plain edit; moving the incident through its
    # workflow needs the separate status permission.
    if body.status is not None and not user_has_permission_db(
        db, current_user, "incidents.status_change"
    ):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Insufficient permissions")
    return incident_service.update_incident(db, current_user, incident_id, body)


@router.delete("/{incident_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_incident(
    incident_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("incidents", "delete")),
):
    """Soft-delete into the recycle bin — same behaviour as Daily Occurrence / Accident."""
    incident_service.delete_incident(db, current_user, incident_id)
