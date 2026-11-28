"""Document Centre API ("Documents & Forms").

Two audiences:
* Managers (``require_internal_module("documents", ...)``) create, assign, publish and
  review documents.
* Anyone signed in — office staff and staff-portal logins alike — opens, fills and signs
  the documents assigned to them under ``/document-centre/my``. Those routes check the
  assignment in the service rather than the module permission, because a security officer
  has to be able to sign their contract without being given the back-office module.
"""

import json
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import FileResponse, Response
from sqlalchemy.orm import Session
from starlette.datastructures import UploadFile as StarletteUpload

from app.auth import get_current_user
from app.database import get_db
from app.models import User
from app.rbac import require_internal_module
from app.services import document_centre_service as svc

router = APIRouter(prefix="/document-centre", tags=["document-centre"])


def _ip(request: Request) -> Optional[str]:
    xff = request.headers.get("x-forwarded-for")
    if xff:
        return xff.split(",")[0].strip()
    return request.client.host if request.client else None


async def _read_form(request: Request) -> tuple[dict, Any, list, Optional[list]]:
    """Accept JSON or multipart. Multipart carries ``data`` (JSON), an optional ``file``,
    optional ``assignments`` (JSON) and evidence files named ``file__<fieldkey>``."""
    ctype = request.headers.get("content-type", "")
    if ctype.startswith("application/json"):
        body = await request.json()
        assignments = body.pop("assignments", None) if isinstance(body, dict) else None
        return body or {}, None, [], assignments
    form = await request.form()
    data: dict = {}
    raw = form.get("data")
    if raw:
        try:
            data = json.loads(raw)
        except ValueError:
            raise HTTPException(status_code=422, detail="Invalid data")
    upload = form.get("file")
    if not isinstance(upload, StarletteUpload):
        upload = None
    evidence = []
    for key, value in form.multi_items():
        if key.startswith("file__") and isinstance(value, StarletteUpload):
            evidence.append((value, key[len("file__"):] or None))
        elif key == "evidence" and isinstance(value, StarletteUpload):
            evidence.append((value, None))
    assignments = None
    if form.get("assignments"):
        try:
            assignments = json.loads(form.get("assignments"))
        except ValueError:
            raise HTTPException(status_code=422, detail="Invalid assignments")
    return data, upload, evidence, assignments


# ------------------------------------------------------------------ manager: overview


@router.get("/stats")
def centre_stats(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("documents", "view")),
):
    return svc.stats(db, current_user)


@router.get("")
def list_documents(
    doc_type: Optional[str] = None,
    category: Optional[str] = None,
    site_id: Optional[int] = None,
    client_id: Optional[int] = None,
    guard_id: Optional[int] = None,
    status: Optional[str] = None,
    q: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("documents", "view")),
):
    return svc.list_documents(
        db,
        current_user,
        doc_type=doc_type,
        category=category,
        site_id=site_id,
        client_id=client_id,
        guard_id=guard_id,
        status=status,
        q=q,
    )


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_document(
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("documents", "create")),
):
    data, upload, _evidence, assignments = await _read_form(request)
    return svc.create_document(db, current_user, data, upload, assignments)


# ------------------------------------------------------------------ signer: my documents


@router.get("/my")
def my_documents(
    doc_type: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return svc.my_documents(db, current_user, doc_type)


@router.get("/my/submissions")
def my_submissions(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return svc.my_submissions(db, current_user)


@router.get("/my/{doc_id}")
def my_document(
    doc_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return svc.my_submission(db, current_user, doc_id)


@router.get("/my/{doc_id}/preview")
def my_document_preview(
    doc_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    path, mime, _name = svc.file_for_document(db, current_user, doc_id, download=False, admin=False)
    return FileResponse(path, media_type=mime)


@router.get("/my/{doc_id}/file")
def my_document_file(
    doc_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    path, mime, name = svc.file_for_document(db, current_user, doc_id, download=True, admin=False)
    return FileResponse(path, media_type=mime, filename=name)


@router.post("/my/{doc_id}/view")
def my_document_view(
    doc_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return svc.record_view(db, current_user, doc_id)


@router.post("/my/{doc_id}/draft")
async def my_document_draft(
    doc_id: int,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    data, _upload, evidence, _a = await _read_form(request)
    return svc.save_draft(db, current_user, doc_id, data.get("answers") or {}, evidence)


@router.post("/my/{doc_id}/submit")
async def my_document_submit(
    doc_id: int,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    data, _upload, evidence, _a = await _read_form(request)
    return svc.submit(
        db,
        current_user,
        doc_id,
        answers=data.get("answers"),
        files=evidence,
        declaration_accepted=bool(data.get("declaration_accepted")),
        signature_name=data.get("signature_name"),
        signature_data=data.get("signature_data"),
        ip=_ip(request),
        user_agent=request.headers.get("user-agent"),
    )


@router.get("/my/submissions/{sub_id}/pdf")
def my_submission_pdf(
    sub_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    data, name = svc.submission_pdf(db, current_user, sub_id, admin=False)
    return Response(data, media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.get("/my/submissions/{sub_id}/attachments/{index}")
def my_submission_attachment(
    sub_id: int,
    index: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    path, mime, name = svc.attachment_file(db, current_user, sub_id, index, admin=False)
    return FileResponse(path, media_type=mime, filename=name)


# ------------------------------------------------------------------ manager: submissions


@router.get("/submissions")
def list_submissions(
    document_id: Optional[int] = None,
    status: Optional[str] = None,
    guard_id: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("documents", "view")),
):
    return svc.list_submissions(db, current_user, document_id=document_id, status=status, guard_id=guard_id)


@router.get("/submissions/{sub_id}")
def get_submission(
    sub_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("documents", "view")),
):
    return svc.get_submission(db, current_user, sub_id, admin=True)


@router.post("/submissions/{sub_id}/review")
async def review_submission(
    sub_id: int,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("documents", "approve")),
):
    body = await request.json()
    return svc.review(
        db,
        current_user,
        sub_id,
        action=str(body.get("action") or ""),
        note=body.get("note"),
        signature_name=body.get("signature_name"),
        signature_data=body.get("signature_data"),
    )


@router.get("/submissions/{sub_id}/pdf")
def submission_pdf(
    sub_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("documents", "download")),
):
    data, name = svc.submission_pdf(db, current_user, sub_id, admin=True)
    return Response(data, media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.get("/submissions/{sub_id}/attachments/{index}")
def submission_attachment(
    sub_id: int,
    index: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("documents", "download")),
):
    path, mime, name = svc.attachment_file(db, current_user, sub_id, index, admin=True)
    return FileResponse(path, media_type=mime, filename=name)


# ------------------------------------------------------------------ manager: one document


@router.get("/{doc_id}")
def get_document(
    doc_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("documents", "view")),
):
    return svc.get_document(db, current_user, doc_id)


@router.patch("/{doc_id}")
async def update_document(
    doc_id: int,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("documents", "create")),
):
    data, upload, _evidence, assignments = await _read_form(request)
    return svc.update_document(db, current_user, doc_id, data, upload, assignments)


@router.post("/{doc_id}/status")
async def set_document_status(
    doc_id: int,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("documents", "create")),
):
    body = await request.json()
    return svc.set_status(db, current_user, doc_id, str(body.get("status") or ""))


@router.post("/{doc_id}/duplicate", status_code=status.HTTP_201_CREATED)
def duplicate_document(
    doc_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("documents", "create")),
):
    return svc.duplicate_document(db, current_user, doc_id)


@router.put("/{doc_id}/assignments")
async def set_assignments(
    doc_id: int,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("documents", "create")),
):
    body = await request.json()
    rows = body.get("assignments") if isinstance(body, dict) else body
    return svc.set_assignments(db, current_user, doc_id, rows or [])


@router.get("/{doc_id}/progress")
def document_progress(
    doc_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("documents", "view")),
):
    return svc.document_progress(db, current_user, doc_id)


@router.get("/{doc_id}/preview")
def preview_document(
    doc_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("documents", "view")),
):
    path, mime, _name = svc.file_for_document(db, current_user, doc_id, download=False, admin=True)
    return FileResponse(path, media_type=mime)


@router.get("/{doc_id}/file")
def download_document(
    doc_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("documents", "download")),
):
    path, mime, name = svc.file_for_document(db, current_user, doc_id, download=True, admin=True)
    return FileResponse(path, media_type=mime, filename=name)


@router.delete("/{doc_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_document(
    doc_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("documents", "delete")),
):
    svc.delete_document(db, current_user, doc_id)
    return None
