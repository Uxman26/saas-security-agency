from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import Response
import json
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.rbac import require_module
from app.schemas import PlannerExportRequest, RotaPlanCopy, RotaPlanCreate, RotaPlanDetail, RotaPlanListItem, RotaPlanPublishResult, RotaPlanUpdate
from pydantic import BaseModel, Field

from app.services import rota_ai_batch, rota_export, rota_plan_service

router = APIRouter(prefix="/rotas", tags=["rotas"])


@router.post("/export")
def export_planner_rota(
    body: PlannerExportRequest,
    current_user: User = Depends(require_module("rota", "export")),
):
    fmt = (body.format or "pdf").lower()
    if fmt != "pdf":
        raise HTTPException(status_code=400, detail="Only pdf format is supported")
    try:
        data = json.loads(body.planner_data)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=400, detail="Invalid planner data") from exc
    if not isinstance(data, dict):
        raise HTTPException(status_code=400, detail="Invalid planner data")
    pdf = rota_export.export_planner_rota_pdf(data)
    safe = str(data.get("rotaName") or "rota").strip().replace(" ", "_")
    safe = "".join(c for c in safe if c.isalnum() or c in "._-")[:40] or "rota"
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{safe}.pdf"'},
    )


@router.get("", response_model=list[RotaPlanListItem])
def list_rotas(
    client_id: Optional[int] = None,
    site_id: Optional[int] = None,
    contractor_id: Optional[str] = None,
    sub_contractor_id: Optional[str] = None,
    guard_id: Optional[int] = None,
    job_title: Optional[str] = None,
    compact: bool = False,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("rota", "view")),
):
    """Rotas, optionally only those holding shifts that match the filters.

    Picking a client keeps every rota touching any of that client's sites.
    """
    return rota_plan_service.list_rota_plans(
        db,
        current_user.id,
        client_id=client_id,
        site_id=site_id,
        contractor_id=contractor_id,
        sub_contractor_id=sub_contractor_id,
        guard_id=guard_id,
        job_title=job_title,
        compact=compact,
    )


@router.post("", response_model=RotaPlanDetail, status_code=status.HTTP_201_CREATED)
def create_rota(
    body: RotaPlanCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("rota", "create")),
):
    return rota_plan_service.create_rota_plan(db, current_user.id, body)


@router.post("/{plan_id}/copy", response_model=RotaPlanDetail, status_code=status.HTTP_201_CREATED)
def copy_rota(
    plan_id: int,
    body: RotaPlanCopy,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("rota", "copy_plan")),
):
    return rota_plan_service.copy_rota_plan(db, current_user.id, plan_id, body)


@router.get("/{plan_id}", response_model=RotaPlanDetail)
def get_rota(
    plan_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("rota", "view")),
):
    return rota_plan_service.get_rota_plan(db, current_user.id, plan_id)


@router.patch("/{plan_id}", response_model=RotaPlanDetail)
def update_rota(
    plan_id: int,
    body: RotaPlanUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("rota", "edit")),
):
    return rota_plan_service.update_rota_plan(db, current_user.id, plan_id, body)


@router.delete("/{plan_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_rota(
    plan_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("rota", "delete")),
):
    rota_plan_service.delete_rota_plan(db, current_user.id, plan_id)


@router.post("/{plan_id}/publish", response_model=RotaPlanPublishResult)
def publish_rota(
    plan_id: int,
    guard_id: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("rota", "publish")),
):
    return rota_plan_service.publish_rota_plan(db, current_user.id, plan_id, guard_id)


@router.post("/{plan_id}/unpublish", response_model=RotaPlanPublishResult)
def unpublish_rota(
    plan_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("rota", "unpublish")),
):
    return rota_plan_service.unpublish_rota_plan(db, current_user.id, plan_id)


@router.post("/{plan_id}/unpublish/{guard_id}", response_model=RotaPlanPublishResult)
def unpublish_rota_guard(
    plan_id: int,
    guard_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("rota", "unpublish_guard")),
):
    return rota_plan_service.unpublish_rota_plan_guard(db, current_user.id, plan_id, guard_id)


class RotaAiParseRequest(BaseModel):
    message: str = Field(min_length=1, max_length=20000)


@router.post("/{plan_id}/ai-parse")
def ai_parse_rota_request(
    plan_id: int,
    body: RotaAiParseRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("rota", "edit")),
):
    """AI Rota: read a typed or pasted request into proposed shifts for this rota.

    Saves nothing. The rota page shows the rows for review and adds the chosen ones as
    draft shifts, which reach Assignments only when the rota is published.
    """
    from app.services.rota_plan_service import _block_portal_roles

    _block_portal_roles(db, current_user.id)
    return rota_ai_batch.parse_for_rota(db, current_user.id, plan_id, body.message)
