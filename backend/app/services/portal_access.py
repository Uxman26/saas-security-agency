from __future__ import annotations

import calendar
from datetime import date, datetime
from typing import Optional

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models import Assignment, Guard, Site, User, UserSite


def role_slug(user: User) -> str:
    if user.role_row and user.role_row.slug:
        return user.role_row.slug.lower().strip()
    return (user.role or "").lower().strip()


def is_portal_role(user: User) -> bool:
    return role_slug(user) in {"client", "staff", "guard"}


def is_client_portal_user(user: User) -> bool:
    return role_slug(user) == "client"


def is_staff_portal_user(user: User) -> bool:
    return role_slug(user) in {"staff", "guard"}


def get_linked_guard(db: Session, user: User) -> Optional[Guard]:
    if not user.company_id:
        return None
    if user.guard_id:
        g = (
            db.query(Guard)
            .filter(Guard.id == user.guard_id, Guard.company_id == user.company_id)
            .first()
        )
        if g:
            return g
    email = (user.email or "").lower().strip()
    if not email:
        return None
    return (
        db.query(Guard)
        .filter(Guard.company_id == user.company_id, func.lower(Guard.email) == email)
        .first()
    )


def pinned_site_ids(db: Session, user: User) -> Optional[set[int]]:
    """Sites this login was explicitly restricted to, or None when it has no pins.

    None and the empty set mean different things and must not be collapsed: None is
    "never pinned", which keeps the pre-existing client-wide scope, while a pin row set
    that resolves to nothing would mean "pinned to no sites". Rows are only ever written
    for sites belonging to the user's own client, so pins narrow and never widen.
    """
    rows = (
        db.query(UserSite.site_id)
        .filter(UserSite.user_id == user.id, UserSite.company_id == user.company_id)
        .all()
    )
    if not rows:
        return None
    return {r[0] for r in rows}


def client_site_ids(db: Session, user: User) -> Optional[set[int]]:
    if not user.client_id:
        return set()
    rows = (
        db.query(Site.id)
        .filter(Site.company_id == user.company_id, Site.client_id == user.client_id)
        .all()
    )
    ids = {r[0] for r in rows}
    pinned = pinned_site_ids(db, user)
    if pinned is not None:
        return ids & pinned
    return ids


def staff_site_ids(db: Session, user: User) -> set[int]:
    guard = get_linked_guard(db, user)
    if not guard:
        return set()
    rows = (
        db.query(Assignment.site_id)
        .filter(Assignment.guard_id == guard.id)
        .distinct()
        .all()
    )
    ids = {r[0] for r in rows}
    pinned = pinned_site_ids(db, user)
    if pinned is not None:
        return ids & pinned
    return ids


def filter_sites_for_user(db: Session, user: User, q):
    slug = role_slug(user)
    if slug == "client":
        pinned = pinned_site_ids(db, user)
        if pinned is not None:
            if user.client_id:
                # Keep the client predicate too: a pin that outlived a site being
                # reassigned to another client must not keep granting access to it.
                return q.filter(Site.client_id == user.client_id, Site.id.in_(pinned))
            # Site-only login, deliberately not attached to any client.
            return q.filter(Site.id.in_(pinned))
        if user.client_id:
            return q.filter(Site.client_id == user.client_id)
        # No client and no pins: this login has been granted nothing, so it sees
        # nothing. Falling through to an unfiltered query here would show it every
        # site in the company.
        return q.filter(Site.id < 0)
    if is_staff_portal_user(user):
        ids = staff_site_ids(db, user)
        if not ids:
            return q.filter(Site.id < 0)
        return q.filter(Site.id.in_(ids))
    return q


STAFF_HISTORY_MONTHS = 2


def subtract_months(d: date, months: int) -> date:
    """Calendar-month subtraction, clamping the day (31 Dec minus 2 months → 31 Oct,
    30 Apr minus 2 months → 28/29 Feb)."""
    idx = d.year * 12 + (d.month - 1) - months
    year, month0 = divmod(idx, 12)
    month = month0 + 1
    last = calendar.monthrange(year, month)[1]
    return date(year, month, min(d.day, last))


def staff_history_floor(db: Session, user: User, today: Optional[date] = None) -> Optional[date]:
    """Earliest shift date a Staff login may see (two calendar months back).

    Only Staff are limited. Admin, Controller, Client and every other role return None
    and keep full history, and the shift rows themselves are never deleted — this only
    narrows what a staff login can read. "Today" is the tenant's own date so the cut-off
    does not move by a day for a company on another timezone.
    """
    if not is_staff_portal_user(user):
        return None
    if today is None:
        from app.models import Company
        from app.services.attendance_service import _company_zone

        company = db.query(Company).filter(Company.id == user.company_id).first() if user.company_id else None
        today = datetime.now(_company_zone(company)).date()
    return subtract_months(today, STAFF_HISTORY_MONTHS)


def filter_assignments_for_user(db: Session, user: User, q):
    slug = role_slug(user)
    if slug == "client":
        pinned = pinned_site_ids(db, user)
        if pinned is not None:
            if user.client_id:
                return q.filter(Site.client_id == user.client_id, Site.id.in_(pinned))
            return q.filter(Site.id.in_(pinned))
        if user.client_id:
            return q.filter(Site.client_id == user.client_id)
        # Fail closed, exactly as filter_sites_for_user does.
        return q.filter(Site.id < 0)
    if is_staff_portal_user(user):
        guard = get_linked_guard(db, user)
        if not guard:
            return q.filter(Assignment.guard_id < 0)
        # Previous shifts: staff see the last two months only (no upper bound — current
        # and upcoming shifts are unaffected).
        floor = staff_history_floor(db, user)
        if floor is not None:
            q = q.filter(Assignment.date >= floor)
        pinned = pinned_site_ids(db, user)
        if pinned is not None:
            return q.filter(Assignment.guard_id == guard.id, Assignment.site_id.in_(pinned))
        return q.filter(Assignment.guard_id == guard.id)
    return q


def _staff_visible_site(row):
    """Staff may only see identity + location (+ geofence / assignment briefing for duty)."""
    return row.model_copy(
        update={
            # Keep: name, address, postcode, lat/lng/geofence, assignment_instructions.
            "contact_person": None,
            "contact_email": None,
            "contact_phone": None,
            "staff_hourly_rate": None,
            "default_hourly_rate": None,
            "main_contractor_id": None,
            "sub_contractor_id": None,
            "contractor_id": None,
            "client_id": None,
            "invoice_cc_emails": None,
            "invoice_address": None,
            "billing_name": None,
            "billing_town_city": None,
            "billing_county": None,
            "billing_postcode": None,
            "billing_address_line_2": None,
            "billing_country": None,
            "address_line_2": None,
            "town_city": None,
            "county": None,
            "country": None,
            "reference": None,
            "contract_start_date": None,
            "contract_end_date": None,
        }
    )


def redact_sites_for_portal(user: User, sites):
    """Redact site payloads for portal logins.

    - Client portal: hide staff pay rate only.
    - Staff / guard: only name, address, postcode (plus geofence + assignment
      instructions needed for clock-in and site briefings). Contacts, rates,
      contractors and billing fields are stripped server-side.
    Returns SiteResponse copies so ORM rows are never mutated.
    """
    from app.schemas import SiteResponse

    rows = [SiteResponse.model_validate(s) for s in sites]
    if not is_portal_role(user):
        return rows
    if is_client_portal_user(user):
        return [r.model_copy(update={"staff_hourly_rate": None}) for r in rows]
    return [_staff_visible_site(r) for r in rows]


def assert_site_visible(db: Session, user: User, site_id: int) -> int:
    """Validate a caller-supplied site_id against what this login may actually see.

    404 rather than 403 so a probe cannot distinguish "exists but not yours" from
    "does not exist", matching authz.owned_or_404.
    """
    from fastapi import HTTPException

    allowed = filter_sites_for_user(
        db, user, db.query(Site.id).filter(Site.company_id == user.company_id, Site.id == site_id)
    ).first()
    if not allowed:
        raise HTTPException(status_code=404, detail="Site not found")
    return site_id


def assert_not_client_portal(user: User) -> None:
    """Clients are read-only on rota, shifts and attendance."""
    from fastapi import HTTPException

    if is_client_portal_user(user):
        raise HTTPException(status_code=403, detail="Insufficient permissions")


def assert_not_portal_role(user: User) -> None:
    """Refuse any portal login — used on admin write paths that must stay internal."""
    from fastapi import HTTPException

    if is_portal_role(user):
        raise HTTPException(status_code=403, detail="Insufficient permissions")


def visible_assignment_or_404(db: Session, user: User, assignment_id: int, company_id: int):
    """Assignment if this login may see it; 404 otherwise."""
    from fastapi import HTTPException

    q = (
        db.query(Assignment)
        .join(Guard)
        .outerjoin(Site)
        .filter(Assignment.id == assignment_id, Guard.company_id == company_id)
    )
    if is_portal_role(user):
        q = filter_assignments_for_user(db, user, q)
    a = q.first()
    if not a:
        raise HTTPException(status_code=404, detail="Assignment not found")
    return a
