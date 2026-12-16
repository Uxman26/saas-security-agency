from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.rbac import require_internal_module
from app.schemas import (
    UpcomingBookingCreate,
    UpcomingBookingImport,
    UpcomingBookingImportResult,
    UpcomingBookingResponse,
    UpcomingBookingUpdate,
)
from app.services import upcoming_booking_service as service

router = APIRouter(prefix="/upcoming-bookings", tags=["upcoming-bookings"])


@router.get("", response_model=list[UpcomingBookingResponse])
def list_bookings(
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    db: Session = Depends(get_db),
    user: User = Depends(require_internal_module("upcoming_bookings", "view")),
):
    return service.list_bookings(db, user.id, start_date, end_date)


@router.post("", response_model=list[UpcomingBookingResponse], status_code=status.HTTP_201_CREATED)
def create_bookings(
    body: UpcomingBookingCreate,
    db: Session = Depends(get_db),
    user: User = Depends(require_internal_module("upcoming_bookings", "create")),
):
    """One booking per date given."""
    return service.create_bookings(db, user.id, body)


@router.post("/add-to-rota", response_model=UpcomingBookingImportResult)
def add_to_rota(
    body: UpcomingBookingImport,
    db: Session = Depends(get_db),
    user: User = Depends(require_internal_module("upcoming_bookings", "view")),
    _rota: User = Depends(require_internal_module("rota", "edit")),
):
    return service.import_to_rota(db, user.id, body)


@router.put("/{booking_id}", response_model=UpcomingBookingResponse)
def update_booking(
    booking_id: int,
    body: UpcomingBookingUpdate,
    db: Session = Depends(get_db),
    user: User = Depends(require_internal_module("upcoming_bookings", "edit")),
):
    return service.update_booking(db, user.id, booking_id, body)


@router.post("/{booking_id}/cancel", response_model=UpcomingBookingResponse)
def cancel_booking(
    booking_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(require_internal_module("upcoming_bookings", "edit")),
):
    return service.cancel_booking(db, user.id, booking_id)


@router.post("/{booking_id}/reopen", response_model=UpcomingBookingResponse)
def reopen_booking(
    booking_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(require_internal_module("upcoming_bookings", "edit")),
):
    return service.reopen_booking(db, user.id, booking_id)


@router.delete("/{booking_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_booking(
    booking_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(require_internal_module("upcoming_bookings", "delete")),
):
    service.delete_booking(db, user.id, booking_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
