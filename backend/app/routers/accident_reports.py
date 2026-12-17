from datetime import date
from typing import List, Optional
import os
import uuid

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile, status
from fastapi.responses import Response
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import AccidentReport, Company, User
from app.rbac import require_module
from app.schemas import (
    AccidentReportCreate,
    AccidentReportResponse,
    AccidentReportUpdate,
    ReportReviewRequest,
)
from app.services import accident_pdf, accident_service
from app.services.company_service import get_company_by_user_id
from app.services.image_avif_service import is_image_filename, save_upload_as_avif
from app.storage_paths import ACCIDENT_PHOTOS_DIR, ensure_upload_dirs

router = APIRouter(prefix="/accident-reports", tags=["accident-reports"])


@router.get("", response_model=List[AccidentReportResponse])
def list_reports(
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    site_id: Optional[int] = None,
    status_filter: Optional[str] = Query(default=None, alias="status"),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("accident_reports", "view")),
):
    return accident_service.list_reports(
        db, current_user, start_date, end_date, site_id=site_id, status=status_filter
    )


@router.get("/blank.pdf")
def blank_form(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("accident_reports", "blank_form")),
):
    """A printable empty X-FORM-077, for sites working off paper.

    Declared above /{report_id} so the dynamic route does not swallow it.
    """
    company = get_company_by_user_id(db, current_user.id)
    pdf = accident_pdf.render_accident_pdf(None, company, blank=True)
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="accident-report-log-blank.pdf"'},
    )


@router.post("", response_model=AccidentReportResponse, status_code=status.HTTP_201_CREATED)
def create_report(
    body: AccidentReportCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("accident_reports", "create")),
):
    return accident_service.create_report(db, current_user, body)


@router.post("/with-images", response_model=AccidentReportResponse, status_code=status.HTTP_201_CREATED)
async def create_report_with_images(
    report_date: date = Form(...),
    supervisor_name: str = Form(...),
    site_id: Optional[int] = Form(None),
    guard_id: Optional[int] = Form(None),
    sia_number: Optional[str] = Form(None),
    accident_type: Optional[str] = Form(None),
    accident_time: Optional[str] = Form(None),
    accident_location: Optional[str] = Form(None),
    latitude: Optional[float] = Form(None),
    longitude: Optional[float] = Form(None),
    accuracy: Optional[float] = Form(None),
    persons_involved: Optional[str] = Form(None),
    police_informed: bool = Form(False),
    police_time_informed: Optional[str] = Form(None),
    police_time_attended: Optional[str] = Form(None),
    police_time_left: Optional[str] = Form(None),
    fire_informed: bool = Form(False),
    fire_time_informed: Optional[str] = Form(None),
    fire_time_attended: Optional[str] = Form(None),
    fire_time_left: Optional[str] = Form(None),
    ambulance_informed: bool = Form(False),
    ambulance_time_informed: Optional[str] = Form(None),
    ambulance_time_attended: Optional[str] = Form(None),
    ambulance_time_left: Optional[str] = Form(None),
    comments: Optional[str] = Form(None),
    action_taken: Optional[str] = Form(None),
    signature_data: Optional[str] = Form(None),
    submit: bool = Form(False),
    images: List[UploadFile] = File(default=[]),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("accident_reports", "create")),
):
    """Create an accident report with photo attachments (same pattern as incidents)."""
    attachments: list[tuple[str, Optional[str]]] = []
    ensure_upload_dirs()
    for img in images or []:
        if not img.filename or not is_image_filename(img.filename):
            continue
        base = os.path.join(ACCIDENT_PHOTOS_DIR, f"{uuid.uuid4().hex}")
        dest, mime = save_upload_as_avif(img.file, base)
        attachments.append((dest, mime))
    body = AccidentReportCreate(
        report_date=report_date,
        supervisor_name=supervisor_name,
        site_id=site_id,
        guard_id=guard_id,
        sia_number=sia_number,
        accident_type=accident_type,
        accident_time=accident_time,
        accident_location=accident_location,
        latitude=latitude,
        longitude=longitude,
        accuracy=accuracy,
        persons_involved=persons_involved,
        police_informed=police_informed,
        police_time_informed=police_time_informed,
        police_time_attended=police_time_attended,
        police_time_left=police_time_left,
        fire_informed=fire_informed,
        fire_time_informed=fire_time_informed,
        fire_time_attended=fire_time_attended,
        fire_time_left=fire_time_left,
        ambulance_informed=ambulance_informed,
        ambulance_time_informed=ambulance_time_informed,
        ambulance_time_attended=ambulance_time_attended,
        ambulance_time_left=ambulance_time_left,
        comments=comments,
        action_taken=action_taken,
        signature_data=signature_data,
        submit=submit,
    )
    return accident_service.create_report(db, current_user, body, attachment_paths=attachments)


@router.get("/{report_id}", response_model=AccidentReportResponse)
def get_report(
    report_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("accident_reports", "view")),
):
    return accident_service.get_report(db, current_user, report_id)


@router.get("/{report_id}/attachments/{attachment_id}/file")
def download_attachment(
    report_id: int,
    attachment_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("accident_reports", "view")),
):
    from app.services.image_avif_service import image_file_response

    path, _mime = accident_service.attachment_file(db, current_user, report_id, attachment_id)
    return image_file_response(path)


@router.get("/{report_id}/pdf")
def report_pdf(
    report_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("accident_reports", "view")),
):
    # "View report" on mobile renders this PDF, so anyone who may open the record may open
    # its PDF — it contains nothing the record itself does not. Routed through the
    # service so the same scope check guards the PDF as the record.
    out = accident_service.get_report(db, current_user, report_id)
    company = db.query(Company).filter(Company.id == out.company_id).first()
    from sqlalchemy.orm import joinedload

    row = (
        db.query(AccidentReport)
        .options(
            joinedload(AccidentReport.site),
            joinedload(AccidentReport.attachments),
            joinedload(AccidentReport.guard),
            joinedload(AccidentReport.created_by),
        )
        .filter(AccidentReport.id == report_id)
        .first()
    )
    pdf = accident_pdf.render_accident_pdf(row, company, site_name=out.site_name or "")
    name = (out.reference or f"accident-{report_id}").lower()
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{name}.pdf"'},
    )


@router.post("/{report_id}/review", response_model=AccidentReportResponse)
def review_report(
    report_id: int,
    body: ReportReviewRequest,
    db: Session = Depends(get_db),
    # No separate manager role: the manager reviews through a Staff account, so this
    # needs the same module access as editing (the guard also admits Admin/Controller).
    # Tenant scope and the report's own state are enforced in the service.
    current_user: User = Depends(require_module("accident_reports", "edit")),
):
    """Stage two of the workflow: Checked By plus the manager's signature."""
    return accident_service.review_report(db, current_user, report_id, body)


@router.patch("/{report_id}", response_model=AccidentReportResponse)
def update_report(
    report_id: int,
    body: AccidentReportUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("accident_reports", "edit")),
):
    return accident_service.update_report(db, current_user, report_id, body)


@router.delete("/{report_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_report(
    report_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("accident_reports", "delete")),
):
    accident_service.delete_report(db, current_user, report_id)
    return None
