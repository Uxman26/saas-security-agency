"""Timezone resolution: always the user's own zone, never an implicit region.

Order under test: device header -> account zone -> company (or its admin's) zone -> UTC.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.middleware.timezone_context import TimezoneMiddleware
from app.models import AppNotification, Base, Company, Guard, Site, User
from app.services import shift_clock, timezone_service
from app.services.clock_event_notify_service import notify_oversight_clock_event


# --------------------------------------------------------------------------- validation
@pytest.mark.parametrize("name", ["Europe/London", "America/New_York", "Asia/Karachi", "UTC", "Australia/Lord_Howe"])
def test_real_iana_names_are_accepted(name):
    assert timezone_service.valid_zone_name(name) == name


@pytest.mark.parametrize("bad", [None, "", "  ", "GMT+1:00 bogus", "Not/AZone", "../etc/passwd", "/etc/localtime", "x" * 80])
def test_invalid_names_are_rejected(bad):
    assert timezone_service.valid_zone_name(bad) is None


# --------------------------------------------------------------------------- resolution
def test_no_information_falls_back_to_utc_never_london():
    zone = timezone_service.zone_for_company(None)
    assert zone.key == "UTC"
    assert timezone_service.fallback_zone().key == "UTC"
    assert shift_clock.local_now().utcoffset() == timedelta(0)


def test_company_zone_is_used_when_there_is_no_request():
    company = SimpleNamespace(timezone="Asia/Tokyo", admin=None)
    assert timezone_service.zone_for_company(company).key == "Asia/Tokyo"


def test_company_falls_back_to_its_admins_account_zone():
    company = SimpleNamespace(timezone=None, admin=SimpleNamespace(timezone="America/Chicago"))
    assert timezone_service.zone_for_company(company).key == "America/Chicago"


def test_device_header_beats_account_and_company_during_a_request():
    holder, token = timezone_service.begin_request("Pacific/Auckland")
    try:
        timezone_service.note_account_timezone("Europe/Paris")
        company = SimpleNamespace(timezone="Asia/Tokyo", admin=None)
        assert timezone_service.zone_for_company(company).key == "Pacific/Auckland"
    finally:
        timezone_service.end_request(token)


def test_account_zone_is_used_when_the_device_sends_no_header():
    _, token = timezone_service.begin_request(None)
    try:
        timezone_service.note_account_timezone("Europe/Paris")
        assert timezone_service.zone_for_company(SimpleNamespace(timezone="Asia/Tokyo", admin=None)).key == "Europe/Paris"
    finally:
        timezone_service.end_request(token)


def test_invalid_header_is_ignored_not_trusted():
    _, token = timezone_service.begin_request("Mars/Olympus_Mons")
    try:
        assert timezone_service.request_zone_name() is None
        assert timezone_service.zone_for_company(None).key == "UTC"
    finally:
        timezone_service.end_request(token)


def test_request_zone_does_not_leak_after_the_request():
    _, token = timezone_service.begin_request("Asia/Tokyo")
    timezone_service.end_request(token)
    assert timezone_service.request_zone_name() is None


def test_recipient_zone_ignores_the_requesters_zone():
    """A notification for someone else must use *their* zone, not whoever triggered it."""
    _, token = timezone_service.begin_request("Asia/Tokyo")
    try:
        user = SimpleNamespace(timezone="America/Denver")
        assert timezone_service.zone_for_user(user).key == "America/Denver"
        no_zone_user = SimpleNamespace(timezone=None)
        company = SimpleNamespace(timezone="Europe/Madrid", admin=None)
        assert timezone_service.zone_for_user(no_zone_user, company).key == "Europe/Madrid"
    finally:
        timezone_service.end_request(token)


def test_today_follows_the_zone_not_the_server():
    """23:30 UTC is already tomorrow in Auckland and still today in Honolulu."""
    fixed = datetime(2026, 12, 14, 23, 30, tzinfo=timezone.utc)

    class _FrozenDT(datetime):
        @classmethod
        def now(cls, tz=None):
            return fixed.astimezone(tz) if tz else fixed

    with patch.object(timezone_service, "datetime", _FrozenDT):
        for name, expected in (("Pacific/Auckland", date(2026, 12, 15)), ("Pacific/Honolulu", date(2026, 12, 14))):
            _, token = timezone_service.begin_request(name)
            try:
                assert timezone_service.today_in_zone() == expected
            finally:
                timezone_service.end_request(token)


def test_shift_has_started_uses_the_clock_it_is_given_in_that_zone():
    day = date(2026, 12, 14)
    # 09:00 shift. 08:30 in Tokyo has not started; 09:30 in Tokyo has — whatever London says.
    tokyo = ZoneInfo("Asia/Tokyo")
    assert shift_clock.shift_has_started(day, "09:00", datetime(2026, 12, 14, 8, 30, tzinfo=tokyo)) is False
    assert shift_clock.shift_has_started(day, "09:00", datetime(2026, 12, 14, 9, 30, tzinfo=tokyo)) is True


# --------------------------------------------------------------------------- middleware
def _app():
    app = FastAPI()
    app.add_middleware(TimezoneMiddleware)

    @app.get("/zone")
    def zone():
        return {"zone": timezone_service.request_zone_name(), "resolved": timezone_service.zone_for_company(None).key}

    return TestClient(app)


def test_middleware_binds_valid_header_per_request():
    client = _app()
    assert client.get("/zone", headers={"X-Timezone": "Asia/Karachi"}).json() == {
        "zone": "Asia/Karachi",
        "resolved": "Asia/Karachi",
    }
    # next request without a header must not inherit the previous one
    assert client.get("/zone").json() == {"zone": None, "resolved": "UTC"}


def test_middleware_ignores_garbage_header():
    assert _app().get("/zone", headers={"X-Timezone": "definitely not a zone"}).json() == {
        "zone": None,
        "resolved": "UTC",
    }


# --------------------------------------------------------------------------- persistence
@pytest.fixture()
def db():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)()
    yield session
    session.close()


def _company_with_admin(db):
    admin = User(email="a@example.com", full_name="Admin", password_hash="x", role="admin", is_active=True)
    db.add(admin)
    db.flush()
    company = Company(name="Acme", admin_id=admin.id, account_status="active")
    db.add(company)
    db.flush()
    admin.company_id = company.id
    db.commit()
    return admin, company


def test_new_columns_exist_and_start_empty(db):
    admin, company = _company_with_admin(db)
    assert admin.timezone is None and company.timezone is None  # no silent default region


def test_admin_device_seeds_company_default_once(db):
    admin, company = _company_with_admin(db)
    assert timezone_service.remember_user_timezone(db, admin, "America/Toronto") == "America/Toronto"
    db.refresh(company)
    assert admin.timezone == "America/Toronto"
    assert company.timezone == "America/Toronto"
    # A later admin trip never rewrites the company default, only their own account.
    timezone_service.remember_user_timezone(db, admin, "Asia/Dubai")
    db.refresh(company)
    assert admin.timezone == "Asia/Dubai"
    assert company.timezone == "America/Toronto"


def test_staff_device_never_sets_the_company_default(db):
    admin, company = _company_with_admin(db)
    staff = User(email="s@example.com", full_name="Staff", password_hash="x", role="staff", company_id=company.id, is_active=True)
    db.add(staff)
    db.commit()
    timezone_service.remember_user_timezone(db, staff, "Asia/Karachi")
    db.refresh(company)
    assert staff.timezone == "Asia/Karachi"
    assert company.timezone is None


def test_invalid_zone_is_not_stored(db):
    admin, _ = _company_with_admin(db)
    assert timezone_service.remember_user_timezone(db, admin, "Nowhere/Land") is None
    assert admin.timezone is None


def test_patch_endpoint_rejects_unknown_zone_and_returns_the_saved_one(db):
    from fastapi import HTTPException

    from app.routers import auth as auth_router
    from app.schemas import TimezoneUpdate

    admin, _ = _company_with_admin(db)
    with pytest.raises(HTTPException) as exc:
        auth_router.patch_my_timezone(TimezoneUpdate(timezone="Bogus/Zone"), db=db, current_user=admin)
    assert exc.value.status_code == 422
    out = auth_router.patch_my_timezone(TimezoneUpdate(timezone="Europe/Berlin"), db=db, current_user=admin)
    assert out.timezone == "Europe/Berlin"
    assert out.company_timezone == "Europe/Berlin"


# --------------------------------------------------------------------------- notifications
def test_clock_event_time_is_shown_in_each_recipients_own_zone(db):
    admin, company = _company_with_admin(db)
    ny = User(email="ny@example.com", full_name="NY", password_hash="x", role="controller", company_id=company.id, is_active=True, timezone="America/New_York")
    pk = User(email="pk@example.com", full_name="PK", password_hash="x", role="controller", company_id=company.id, is_active=True, timezone="Asia/Karachi")
    db.add_all([ny, pk])
    db.commit()
    guard = Guard(company_id=company.id, full_name="Alex Smith", email="alex@example.com")
    site = Site(company_id=company.id, name="Gate A")
    db.add_all([guard, site])
    db.commit()
    assignment = SimpleNamespace(
        id=42, guard_id=guard.id, site_id=site.id, date=date(2026, 12, 14),
        shift_start="09:00", shift_end="17:00", guard=guard, site=site,
    )
    event = datetime(2026, 12, 14, 14, 0, tzinfo=timezone.utc)  # 09:00 NY, 19:00 Karachi
    with patch("app.services.clock_event_notify_service._oversight_user_ids", return_value=[ny.id, pk.id]), \
         patch("app.services.fcm_push_service.notify_after_app_notification"):
        sent = notify_oversight_clock_event(db, company=company, assignment=assignment, book_off=False, event_at_utc=event)
    assert sent == 2
    bodies = {n.user_id: n.body for n in db.query(AppNotification).all()}
    assert "at 09:00" in bodies[ny.id]
    assert "at 19:00" in bodies[pk.id]
    assert "America/New_York" not in bodies[ny.id]
    assert "Asia/Karachi" not in bodies[pk.id]
    assert "London" not in bodies[ny.id] + bodies[pk.id]
