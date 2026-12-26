"""Where staff clock in and out: site pins, the door QR code, the company rule, who's in."""

from __future__ import annotations

import io
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional
from urllib.parse import unquote

import qrcode
from fastapi import HTTPException
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import ImageReader, simpleSplit
from reportlab.pdfgen import canvas
from sqlalchemy.orm import Session, joinedload

from app.config import settings
from app.models import Assignment, Company, Guard, Site, User
from app.schemas import (
    ClockQrResponse,
    ClockQrShift,
    ClockRules,
    SiteLocationUpdate,
    WhosInResponse,
    WhosInRow,
)
from app.services import audit_service
from app.services.company_service import get_company_by_user_id

ONSITE = "onsite"
FLEXIBLE_CLOCK_OUT = "flexible_clock_out"
FLEXIBLE = "flexible"

# A shift from yesterday that nobody clocked out of stays on the board this long after its end.
_STILL_IN_WINDOW = timedelta(hours=12)
_NEXT_DAY_LEAD = timedelta(hours=1)


# --- Company rule -----------------------------------------------------------------------


def _mode(company: Company) -> str:
    mode = (getattr(company, "geofence_mode", None) or ONSITE).strip().lower()
    # An unknown value falls back to the strictest rule, not to letting everyone through.
    return mode if mode in (ONSITE, FLEXIBLE_CLOCK_OUT, FLEXIBLE) else ONSITE


def location_required(company: Company, *, book_off: bool) -> bool:
    """Whether staff must be at the site (GPS or QR) for this clock event."""
    mode = _mode(company)
    return mode == ONSITE or (mode == FLEXIBLE_CLOCK_OUT and not book_off)


def get_rules(db: Session, user: User) -> ClockRules:
    return ClockRules(geofence_mode=_mode(get_company_by_user_id(db, user.id)))


def set_rules(db: Session, user: User, body: ClockRules) -> ClockRules:
    company = get_company_by_user_id(db, user.id)
    before = _mode(company)
    company.geofence_mode = body.geofence_mode
    audit_service.log_action(
        db,
        company_id=company.id,
        user_id=user.id,
        action="update",
        entity_type="clock_rules",
        entity_id=company.id,
        meta={"from": before, "to": body.geofence_mode},
    )
    db.commit()
    return body


# --- Site pin and QR code ---------------------------------------------------------------


def _owned_site(db: Session, user: User, site_id: int) -> Site:
    company = get_company_by_user_id(db, user.id)
    site = (
        db.query(Site)
        .filter(Site.id == site_id, Site.company_id == company.id, Site.deleted_at.is_(None))
        .first()
    )
    if not site:
        raise HTTPException(status_code=404, detail="Site not found")
    return site


def _audit_site(db: Session, user: User, site: Site, action: str, meta: dict) -> None:
    audit_service.log_action(
        db,
        company_id=site.company_id,
        user_id=user.id,
        action=action,
        entity_type="site",
        entity_id=site.id,
        meta={"name": site.name, **meta},
    )


def update_location(db: Session, user: User, site_id: int, body: SiteLocationUpdate) -> Site:
    site = _owned_site(db, user, site_id)
    site.latitude = body.latitude
    site.longitude = body.longitude
    site.geofence_radius_m = body.geofence_radius_m
    _audit_site(db, user, site, "update_location", body.model_dump())
    db.commit()
    db.refresh(site)
    return site


def _new_token() -> str:
    return secrets.token_urlsafe(24)


def site_with_qr(db: Session, user: User, site_id: int) -> Site:
    """The site, given a QR code first if it has none yet."""
    site = _owned_site(db, user, site_id)
    if not site.clock_qr_token:
        # Conditional, so two people opening the code at once end up with the same one.
        db.query(Site).filter(Site.id == site.id, Site.clock_qr_token.is_(None)).update(
            {Site.clock_qr_token: _new_token()}, synchronize_session=False
        )
        db.commit()
        db.refresh(site)
    return site


def rotate_qr(db: Session, user: User, site_id: int) -> None:
    site = _owned_site(db, user, site_id)
    site.clock_qr_token = _new_token()
    _audit_site(db, user, site, "rotate_clock_qr", {})
    db.commit()


def qr_url(site: Site) -> str:
    return f"{settings.frontend_url.rstrip('/')}/clock/{site.clock_qr_token}"


def qr_png(site: Site) -> bytes:
    buf = io.BytesIO()
    qrcode.make(qr_url(site)).save(buf, format="PNG")
    return buf.getvalue()


def qr_pdf(site: Site) -> bytes:
    """An A4 poster to put up by the door."""
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    w, h = A4
    y = h - 110
    c.setFont("Helvetica-Bold", 28)
    for line in simpleSplit(site.name or "", "Helvetica-Bold", 28, w - 100)[:3]:
        c.drawCentredString(w / 2, y, line)
        y -= 34
    c.setFont("Helvetica", 16)
    c.drawCentredString(w / 2, y - 6, "Scan to clock in or out")
    size = 340
    c.drawImage(ImageReader(io.BytesIO(qr_png(site))), (w - size) / 2, y - 40 - size, width=size, height=size)
    c.setFont("Helvetica", 12)
    c.drawCentredString(w / 2, y - 70 - size, "Point your phone camera at the code, then sign in to ControlOps.")
    c.showPage()
    c.save()
    return buf.getvalue()


def normalize_site_qr(raw: Optional[str]) -> str:
    """Accept the bare token or the printed link ending in /clock/{token}."""
    s = (raw or "").strip()
    idx = s.lower().rfind("/clock/")
    if idx >= 0:
        s = s[idx + len("/clock/"):].split("?", 1)[0].split("#", 1)[0].strip("/")
    return unquote(s).strip()


def check_site_qr(site: Optional[Site], raw: Optional[str]) -> bool:
    """True for this site's current code, False when none was sent; anything else is refused."""
    token = normalize_site_qr(raw)
    if not token:
        return False
    current = getattr(site, "clock_qr_token", None) or ""
    if not current or not secrets.compare_digest(token.encode(), current.encode()):
        raise HTTPException(
            status_code=400,
            detail={
                "code": "wrong_site_qr",
                "message": "This QR code is not valid for your shift's site. It may have been replaced.",
            },
        )
    return True


# --- Shifts on the board ----------------------------------------------------------------


def _current_shifts(db: Session, user: User, company: Company, site_id: Optional[int]):
    """Live shifts dated today, plus yesterday's still running or open and any about to start.

    Yields (assignment, attendance, start, end, now) in the company's wall-clock time.
    """
    from app.services.attendance_service import (
        _assignment_shift_end_dt,
        _assignment_shift_start_dt,
        _naive_company_now,
    )
    from app.services.missed_attendance_service import _assignment_is_live, _attendance_for
    from app.services.portal_access import filter_assignments_for_user, is_portal_role

    now = _naive_company_now(company)
    today = now.date()
    q = (
        db.query(Assignment)
        .options(
            joinedload(Assignment.site),
            joinedload(Assignment.guard),
            joinedload(Assignment.attendances),
            joinedload(Assignment.rota_plan),
        )
        .join(Guard, Assignment.guard_id == Guard.id)
        .join(Site, Assignment.site_id == Site.id)
        .filter(
            Guard.company_id == company.id,
            Assignment.date.in_([today - timedelta(days=1), today, today + timedelta(days=1)]),
        )
    )
    if is_portal_role(user):
        q = filter_assignments_for_user(db, user, q)
    if site_id:
        q = q.filter(Assignment.site_id == site_id)
    for a in q.order_by(Assignment.date, Assignment.shift_start, Assignment.id).all():
        if not _assignment_is_live(a):
            continue
        att = _attendance_for(a)
        start, end = _assignment_shift_start_dt(a), _assignment_shift_end_dt(a)
        # A shift just after midnight opens for clock-in this evening.
        if a.date > today and (start is None or start - now > _NEXT_DAY_LEAD):
            continue
        if a.date < today:
            still_open = bool(att and att.booked_at and not att.booked_off_at)
            until = (end or start or now) + (_STILL_IN_WINDOW if still_open else timedelta(0))
            if until <= now:
                continue
        yield a, att, start, end, now


def qr_shifts(db: Session, user: User, raw_token: str) -> ClockQrResponse:
    from app.services.portal_access import get_linked_guard, is_client_portal_user

    company = get_company_by_user_id(db, user.id)
    token = normalize_site_qr(raw_token)
    site = (
        db.query(Site)
        .filter(Site.company_id == company.id, Site.clock_qr_token == token, Site.deleted_at.is_(None))
        .first()
        if token
        else None
    )
    if not site or is_client_portal_user(user):
        raise HTTPException(status_code=404, detail="This QR code is not valid. It may have been replaced.")
    guard = get_linked_guard(db, user)
    shifts = [
        ClockQrShift(
            assignment_id=a.id,
            date=a.date,
            shift_start=a.shift_start,
            shift_end=a.shift_end,
            booked_at=att.booked_at if att else None,
            booked_off_at=att.booked_off_at if att else None,
        )
        for a, att, _start, _end, _now in (_current_shifts(db, user, company, site.id) if guard else ())
        if a.guard_id == guard.id and not _is_off(att)
    ]
    return ClockQrResponse(site_id=site.id, site_name=site.name, shifts=shifts)


def _is_off(att) -> bool:
    """Marked as not working this shift, so neither in nor expected."""
    from app.services.missed_attendance_service import _has_confirmed_absence, _is_cancelled

    return _is_cancelled(att) or bool(_has_confirmed_absence(att))


def whos_in(db: Session, user: User, site_id: Optional[int] = None) -> WhosInResponse:
    from app.services.attendance_service import effective_shift_end_dt

    company = get_company_by_user_id(db, user.id)
    rows: list[WhosInRow] = []
    for a, att, start, end, now in _current_shifts(db, user, company, site_id):
        if _is_off(att):
            continue
        if att and att.booked_off_at:
            state, overdue = "clocked_out", False
        elif att and att.booked_at:
            state, overdue = "clocked_in", bool(end and now > end and now > effective_shift_end_dt(db, a))
        elif start and now < start:
            state, overdue = "upcoming", False
        else:
            state, overdue = "not_in", bool(start and now > start)
        rows.append(
            WhosInRow(
                assignment_id=a.id,
                guard_id=a.guard_id,
                guard_name=a.guard.full_name if a.guard else "",
                site_id=a.site_id,
                site_name=a.site.name if a.site else "",
                date=a.date,
                shift_start=a.shift_start,
                shift_end=a.shift_end,
                state=state,
                overdue=overdue,
                booked_at=att.booked_at if att else None,
                booked_off_at=att.booked_off_at if att else None,
                clock_in_method=att.clock_in_method if att else None,
                clock_out_method=att.clock_out_method if att else None,
                clock_in_distance_m=att.clock_in_distance_m if att else None,
                clock_out_distance_m=att.clock_out_distance_m if att else None,
            )
        )
    return WhosInResponse(as_of=datetime.now(timezone.utc), rows=rows)
