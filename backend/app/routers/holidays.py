from datetime import date, datetime
from typing import List, Optional

from fastapi import APIRouter, Depends, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.rbac import require_internal_module
from app.services import absence_service, holiday_service

router = APIRouter(prefix="/holidays", tags=["holidays"])


class HolidaySettings(BaseModel):
    accrual_enabled: Optional[bool] = None


class EmbargoIn(BaseModel):
    name: str
    start_date: date
    end_date: Optional[date] = None
    #: None means no leave at all during the embargo.
    max_off: Optional[int] = None
    notes: Optional[str] = None


class EmbargoOut(BaseModel):
    id: int
    name: str
    start_date: date
    end_date: date
    max_off: Optional[int] = None
    notes: Optional[str] = None


class Conflict(BaseModel):
    embargo_id: int
    name: str
    start_date: date
    end_date: date
    message: str


class BookIn(BaseModel):
    guard_id: int
    kind: str = "annual_leave"
    start_date: date
    end_date: Optional[date] = None
    #: Omit to charge the employee's average working day for each day.
    hours: Optional[float] = None
    status: Optional[str] = "approved"
    notes: Optional[str] = None
    #: Book even though it breaks an embargo.
    override: bool = False


class BookOut(BaseModel):
    id: int
    warnings: List[Conflict] = []


class DecisionIn(BaseModel):
    status: str
    override: bool = False


class ToilIn(BaseModel):
    guard_id: int
    hours: float
    earned_on: Optional[date] = None
    reason: Optional[str] = None


class ToilOut(BaseModel):
    id: int
    guard_id: int
    guard_name: Optional[str] = None
    earned_on: date
    hours: float
    reason: Optional[str] = None
    created_at: Optional[datetime] = None


@router.get("/overview")
def holiday_overview(
    on: Optional[date] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("holidays", "view")),
):
    """Every employee's allowance for the leave year containing ``on``, plus pending requests."""
    return holiday_service.overview(db, current_user.id, on)


@router.get("/calendar")
def holiday_calendar(
    start_date: date,
    end_date: date,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("holidays", "view")),
):
    """Leave, TOIL and sickness overlapping the window, plus embargoes, for the team calendar."""
    return holiday_service.calendar(db, current_user.id, start_date, end_date)


@router.get("/settings", response_model=HolidaySettings)
def get_settings(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("holidays", "view")),
):
    return holiday_service.get_settings(db, current_user.id)


@router.put("/settings", response_model=HolidaySettings)
def put_settings(
    body: HolidaySettings,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("holidays", "edit")),
):
    return holiday_service.update_settings(db, current_user.id, body.model_dump())


@router.get("/check", response_model=List[Conflict])
def check_booking(
    guard_id: int,
    start_date: date,
    end_date: Optional[date] = None,
    exclude_id: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("holidays", "view")),
):
    return holiday_service.check(db, current_user.id, guard_id, start_date, end_date or start_date, exclude_id)


@router.post("/book", response_model=BookOut, status_code=status.HTTP_201_CREATED)
def book_leave(
    body: BookIn,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("holidays", "create")),
):
    """409 with ``detail.conflicts`` when an embargo is broken and ``override`` is false."""
    row, conflicts = holiday_service.book(db, current_user.id, body.model_dump())
    return {"id": row.id, "warnings": conflicts}


@router.post("/requests/{absence_id}/decision")
def decide_request(
    absence_id: int,
    body: DecisionIn,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("holidays", "edit")),
):
    """Approve or decline a pending request. Approving into an embargo needs ``override``."""
    from fastapi import HTTPException

    row = absence_service.get_absence(db, current_user.id, absence_id)
    next_status = absence_service.normalize_status(body.status)
    if next_status == "approved" and not body.override:
        conflicts = holiday_service.check_embargo(
            db, row.company_id, row.guard_id, row.start_date, row.end_date, exclude_id=row.id
        )
        if conflicts:
            raise HTTPException(
                status_code=409, detail={"message": conflicts[0]["message"], "conflicts": conflicts}
            )
    absence_service.update_absence(db, current_user.id, absence_id, {"status": next_status})
    return {"id": absence_id, "status": next_status}


@router.get("/embargoes", response_model=List[EmbargoOut])
def list_embargoes(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("holidays", "view")),
):
    return holiday_service.list_embargoes(db, current_user.id)


@router.post("/embargoes", response_model=EmbargoOut, status_code=status.HTTP_201_CREATED)
def create_embargo(
    body: EmbargoIn,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("holidays", "edit")),
):
    return holiday_service.create_embargo(db, current_user.id, body.model_dump())


@router.put("/embargoes/{embargo_id}", response_model=EmbargoOut)
def update_embargo(
    embargo_id: int,
    body: EmbargoIn,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("holidays", "edit")),
):
    return holiday_service.update_embargo(db, current_user.id, embargo_id, body.model_dump())


@router.delete("/embargoes/{embargo_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_embargo(
    embargo_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("holidays", "delete")),
):
    holiday_service.delete_embargo(db, current_user.id, embargo_id)
    return None


@router.get("/toil", response_model=List[ToilOut])
def list_toil(
    guard_id: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("holidays", "view")),
):
    return holiday_service.list_toil(db, current_user.id, guard_id)


@router.post("/toil", response_model=ToilOut, status_code=status.HTTP_201_CREATED)
def add_toil(
    body: ToilIn,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("holidays", "create")),
):
    return holiday_service.add_toil(db, current_user.id, body.model_dump())


@router.delete("/toil/{entry_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_toil(
    entry_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("holidays", "delete")),
):
    holiday_service.delete_toil(db, current_user.id, entry_id)
    return None
