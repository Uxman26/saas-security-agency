from __future__ import annotations

from datetime import date, timedelta
from typing import List, Optional

from fastapi import HTTPException
from sqlalchemy.orm import Session, joinedload

from app.services.timezone_service import today_in_zone as _today_in_zone
from app.models import Assignment, Client, Site, User
from app.schemas import ClientResponse, GuardResponse, PortalHoursResponse, RotaDetailResponse, SiteResponse
from app.services.company_service import get_company_by_user_id
from app.services.portal_access import (
    assert_site_visible,
    filter_sites_for_user,
    get_linked_guard,
    is_client_portal_user,
    is_staff_portal_user,
    pinned_site_ids,
    redact_sites_for_portal,
    role_slug,
)
from app.services.rate_service import (
    normalize_pay_type,
    profile_pay_type,
    resolve_assignment_pay_rate,
    shift_pay_amount,
)
from app.services.rota_service import list_rota_details


def portal_staff_profile(db: Session, user: User) -> GuardResponse:
    if not is_staff_portal_user(user):
        raise HTTPException(status_code=403, detail="Staff profile is only available to Staff logins")
    guard = get_linked_guard(db, user)
    if not guard:
        raise HTTPException(status_code=404, detail="Staff account is not linked to a staff profile")
    resp = GuardResponse.model_validate(guard)
    # /guards/{id}/photo is internal-only; mobile must fetch through the portal route.
    if guard.photo_path:
        return resp.model_copy(update={"photo_url": "/portal/me/photo"})
    return resp.model_copy(update={"photo_url": None})


def portal_staff_photo_path(db: Session, user: User) -> str:
    if not is_staff_portal_user(user):
        raise HTTPException(status_code=403, detail="Staff photo is only available to Staff logins")
    guard = get_linked_guard(db, user)
    if not guard or not guard.photo_path:
        raise HTTPException(status_code=404, detail="No photo")
    from app.storage_paths import resolve_storage_path
    import os

    path = resolve_storage_path(guard.photo_path)
    if not path or not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="No photo")
    return path


def portal_client_profile(db: Session, user: User) -> ClientResponse:
    if not is_client_portal_user(user):
        raise HTTPException(status_code=403, detail="Client profile is only available to Client logins")
    if not user.client_id:
        raise HTTPException(status_code=404, detail="Client account is not linked to a client record")
    company = get_company_by_user_id(db, user.id)
    row = (
        db.query(Client)
        .filter(Client.id == user.client_id, Client.company_id == company.id)
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Client not found")
    return ClientResponse.model_validate(row)


def _week_bounds(d: date) -> tuple[date, date]:
    start = d - timedelta(days=d.weekday())
    return start, start + timedelta(days=6)


def _month_bounds(d: date) -> tuple[date, date]:
    start = d.replace(day=1)
    if start.month == 12:
        next_month = start.replace(year=start.year + 1, month=1, day=1)
    else:
        next_month = start.replace(month=start.month + 1, day=1)
    return start, next_month - timedelta(days=1)


def _resolve_hours_range(period: str, start: Optional[date], end: Optional[date]) -> tuple[date, date, str]:
    today = _today_in_zone()
    p = (period or "week").lower().strip()
    if p == "month":
        s, e = _month_bounds(today)
        return s, e, "month"
    if p == "custom":
        if not start or not end:
            raise HTTPException(status_code=400, detail="start_date and end_date are required for custom period")
        if end < start:
            raise HTTPException(status_code=400, detail="end_date must be on or after start_date")
        return start, end, "custom"
    s, e = _week_bounds(today)
    return s, e, "week"


def _rota_scope_ids(user: User, db: Session) -> tuple[Optional[int], Optional[int]]:
    """The guard/client ids this login's rota is filtered by, or nothing to add.

    Returning ``(None, None)`` does not mean "unscoped". Every query these ids feed goes
    through rota_service._scope_for_portal_user first, which narrows a portal login to
    its client or its pins and fails closed when it has neither, and the callers apply
    the pin set again on the way out. These ids only select *within* that scope.
    """
    slug = role_slug(user)
    if slug == "client":
        if user.client_id:
            return None, user.client_id
        # A login created from Sites → "create a portal login" on a site with no client
        # is deliberately client-less: its entire scope is its site pins (see
        # site_service._create_site_login). Requiring a client here locked those logins
        # out of the portal altogether.
        if pinned_site_ids(db, user):
            return None, None
        # No client and no pins means nothing has been granted. Refuse rather than
        # return a pair that adds no filter of its own.
        raise HTTPException(
            status_code=403,
            detail="Client account is not linked to a client record or any site",
        )
    if slug == "staff":
        guard = get_linked_guard(db, user)
        if not guard:
            raise HTTPException(status_code=403, detail="Staff account is not linked to a staff profile")
        return guard.id, None
    raise HTTPException(status_code=403, detail="Portal access is only available to Client and Staff roles")


def _resolve_site_scope(db: Session, user: User, site_id: Optional[int]) -> tuple[Optional[int], Optional[set[int]]]:
    """Turn a caller-supplied site_id into a validated filter plus the pin fallback.

    list_rota_details filters on client_id, which is wider than a pinned login is allowed
    to see, so the pin set has to be applied here as well — otherwise a pinned user would
    read the whole client's rota through the portal.
    """
    if site_id is not None:
        # Never trust the query param: this 404s unless the login can already see it.
        return assert_site_visible(db, user, site_id), None
    return None, pinned_site_ids(db, user)


def _apply_pin_filter(rows: List[RotaDetailResponse], pinned: Optional[set[int]]) -> List[RotaDetailResponse]:
    if pinned is None:
        return rows
    return [r for r in rows if r.site_id in pinned]


def _total_pay(db: Session, company_id: int, rows: List[RotaDetailResponse]) -> float:
    """What the guard earned across these shifts.

    Goes through rate_service.resolve_assignment_pay_rate, the same resolver payroll
    uses, so the figure a guard sees in the portal cannot drift from the one that ends
    up on their payslip.
    """
    ids = [r.id for r in rows]
    if not ids:
        return 0.0
    assignments = {
        a.id: a
        for a in db.query(Assignment)
        .options(joinedload(Assignment.guard))
        .filter(Assignment.id.in_(ids))
        .all()
    }
    total = 0.0
    for r in rows:
        assignment = assignments.get(r.id)
        if not assignment:
            continue
        # A locked shift_rate skips the rate lookup tree; per-job shifts pay it once.
        rate = (
            float(assignment.shift_rate)
            if assignment.shift_rate is not None
            else resolve_assignment_pay_rate(db, assignment, company_id)
        )
        pay_type = normalize_pay_type(assignment.pay_type) or profile_pay_type(assignment.guard)
        total += shift_pay_amount(r.hours, rate, pay_type)
    return round(total, 2)


def list_portal_sites(db: Session, user: User) -> List[SiteResponse]:
    from app.services.site_service import attach_instruction_ack

    company = get_company_by_user_id(db, user.id)
    q = db.query(Site).filter(Site.company_id == company.id, Site.deleted_at.is_(None))
    q = filter_sites_for_user(db, user, q)
    rows = q.order_by(Site.name).all()
    attach_instruction_ack(db, user, rows)
    return redact_sites_for_portal(user, rows)


def list_portal_rota(
    db: Session,
    user: User,
    mode: str,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    site_id: Optional[int] = None,
) -> List[RotaDetailResponse]:
    guard_id, client_id = _rota_scope_ids(user, db)
    scoped_site_id, pinned = _resolve_site_scope(db, user, site_id)
    today = _today_in_zone()
    mode_l = (mode or "current").lower().strip()
    if mode_l == "current":
        start_date, end_date = _week_bounds(today)
    elif mode_l == "upcoming":
        start_date = today + timedelta(days=1)
        end_date = end_date or (today + timedelta(days=90))
    elif mode_l == "previous":
        end_date = today - timedelta(days=1)
        start_date = start_date or (today - timedelta(days=90))
    else:
        raise HTTPException(status_code=400, detail="Invalid rota mode")
    if end_date < start_date:
        return []
    rows = list_rota_details(
        db,
        user.id,
        start_date=start_date,
        end_date=end_date,
        guard_id=guard_id,
        site_id=scoped_site_id,
        client_id=client_id,
    )
    return _apply_pin_filter(rows, pinned)


def portal_hours(
    db: Session,
    user: User,
    period: str,
    start: Optional[date] = None,
    end: Optional[date] = None,
    site_id: Optional[int] = None,
) -> PortalHoursResponse:
    guard_id, client_id = _rota_scope_ids(user, db)
    scoped_site_id, pinned = _resolve_site_scope(db, user, site_id)
    start_date, end_date, label = _resolve_hours_range(period, start, end)
    rows = _apply_pin_filter(
        list_rota_details(
            db,
            user.id,
            start_date=start_date,
            end_date=end_date,
            guard_id=guard_id,
            site_id=scoped_site_id,
            client_id=client_id,
        ),
        pinned,
    )
    total = round(
        sum(
            float(r.actual_hours)
            if getattr(r, "actual_hours", None) is not None
            else float(r.hours or 0)
            for r in rows
        ),
        2,
    )
    # Only a staff login is looking at its own wages here; a client login sees the same
    # shifts but must not be told what the guards on them are paid.
    pay = _total_pay(db, get_company_by_user_id(db, user.id).id, rows) if guard_id else None
    early_exits = sum(
        1
        for r in rows
        if (r.attendance_status or "").strip().lower() in {"early_leave", "early_finish"}
    )
    return PortalHoursResponse(
        period=label,
        start_date=start_date,
        end_date=end_date,
        total_hours=total,
        shifts_count=len(rows),
        total_pay=pay,
        early_exits=early_exits,
    )
