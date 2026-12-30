"""Overtime requests: staff ask for extra worked time to be paid; managers decide.

Staff (portal logins) see and cancel their own requests only. Deciding needs rota edit,
and portal roles are refused in the service even when they hold it.
"""

from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.rbac import require_module, require_overtime_request_access
from app.schemas import (
    OvertimeRequestApprove,
    OvertimeRequestCounts,
    OvertimeRequestCreate,
    OvertimeRequestReject,
    OvertimeRequestResponse,
)
from app.services import overtime_request_service as service
from app.services.company_service import get_company_by_user_id

router = APIRouter(prefix="/overtime-requests", tags=["overtime-requests"])


def _one(db: Session, user: User, r) -> OvertimeRequestResponse:
    return service.to_response(db, get_company_by_user_id(db, user.id), r)


@router.get("", response_model=list[OvertimeRequestResponse])
def list_requests(
    status_filter: Optional[str] = Query(None, alias="status"),
    payroll_review: Optional[bool] = None,
    guard_id: Optional[int] = None,
    rota_plan_id: Optional[int] = None,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    db: Session = Depends(get_db),
    user: User = Depends(require_overtime_request_access()),
):
    rows = service.list_requests(
        db,
        user.id,
        status=status_filter,
        payroll_review=payroll_review,
        guard_id=guard_id,
        rota_plan_id=rota_plan_id,
        start_date=start_date,
        end_date=end_date,
    )
    company = get_company_by_user_id(db, user.id)
    users: dict = {}
    return [service.to_response(db, company, r, users) for r in rows]


@router.get("/counts", response_model=OvertimeRequestCounts)
def request_counts(
    db: Session = Depends(get_db),
    user: User = Depends(require_module("rota", "edit")),
):
    return service.counts(db, user.id)


@router.post("", response_model=OvertimeRequestResponse, status_code=status.HTTP_201_CREATED)
def create_request(
    body: OvertimeRequestCreate,
    db: Session = Depends(get_db),
    user: User = Depends(require_overtime_request_access()),
):
    r = service.create_request(db, user.id, body.assignment_id, body.actual_end, body.reason)
    return _one(db, user, r)


@router.post("/{request_id}/cancel", response_model=OvertimeRequestResponse)
def cancel_request(
    request_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(require_overtime_request_access()),
):
    return _one(db, user, service.cancel_request(db, user.id, request_id))


@router.post("/{request_id}/approve", response_model=OvertimeRequestResponse)
def approve_request(
    request_id: int,
    body: OvertimeRequestApprove,
    db: Session = Depends(get_db),
    user: User = Depends(require_module("rota", "edit")),
):
    r = service.approve_request(
        db, user.id, request_id, approved_end=body.approved_end, bill_client=body.bill_client, note=body.note
    )
    return _one(db, user, r)


@router.post("/{request_id}/reject", response_model=OvertimeRequestResponse)
def reject_request(
    request_id: int,
    body: OvertimeRequestReject,
    db: Session = Depends(get_db),
    user: User = Depends(require_module("rota", "edit")),
):
    return _one(db, user, service.reject_request(db, user.id, request_id, body.reason))


@router.post("/{request_id}/payroll-reviewed", response_model=OvertimeRequestResponse)
def payroll_reviewed(
    request_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(require_module("rota", "edit")),
):
    return _one(db, user, service.mark_payroll_reviewed(db, user.id, request_id))
