"""Site pins, the door QR code, company clock-in rules and the who's-in board.

Hermetic: an in-memory SQLite schema, Firebase stubbed. Never touches the live database.
"""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import Assignment, Attendance, Company, Guard, Site, User
from app.schemas import AttendanceUpdate, BookingOnOff, SiteCreate, SiteLocationUpdate, SiteResponse
from app.services import attendance_service, clock_location_service as svc
from app.services import fcm_push_service, geocode_service, site_service

LAT, LNG = 51.6060, -0.2900
INSIDE = dict(latitude=LAT + 0.0003, longitude=LNG, accuracy_m=10)  # about 33 m
OUTSIDE = dict(latitude=LAT + 0.01, longitude=LNG, accuracy_m=10)  # about 1.1 km
NOW = datetime(2026, 12, 14, 14, 0)


def _company(db, name, admin_email):
    admin = User(email=admin_email, full_name="Admin", password_hash="x", role="admin", is_active=True)
    db.add(admin)
    db.flush()
    co = Company(name=name, admin_id=admin.id, account_status="active", subscription_status="active", timezone="UTC")
    db.add(co)
    db.flush()
    admin.company_id = co.id
    return co, admin


@pytest.fixture()
def w():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    db = sessionmaker(bind=engine, autoflush=False)()
    company, admin = _company(db, "T Co", "admin@t.co")
    other, other_admin = _company(db, "Other", "admin@o.co")
    site = Site(company_id=company.id, name="Hive", latitude=LAT, longitude=LNG, geofence_radius_m=113, site_type=1)
    site2 = Site(company_id=company.id, name="Second", latitude=LAT, longitude=LNG, site_type=1)
    unpinned = Site(company_id=company.id, name="No pin", site_type=1)
    guard = Guard(company_id=company.id, full_name="Sam Guard", email="sam@t.co")
    db.add_all([site, site2, unpinned, guard])
    db.flush()
    staff = User(email="sam@t.co", full_name="Sam Guard", password_hash="x", role="staff",
                 is_active=True, company_id=company.id, guard_id=guard.id)
    db.add(staff)
    db.commit()
    with patch.object(fcm_push_service, "_ensure_app", return_value=None), patch.object(
        attendance_service, "_naive_company_now", return_value=NOW
    ):
        yield SimpleNamespace(db=db, company=company, admin=admin, other_admin=other_admin, site=site,
                              site2=site2, unpinned=unpinned, guard=guard, staff=staff)
    db.close()
    engine.dispose()


def _shift(w, site=None, clocked_in=False, start="14:00", end="22:00", day=NOW.date()):
    a = Assignment(guard_id=w.guard.id, site_id=(site or w.site).id, date=day, shift_start=start, shift_end=end)
    w.db.add(a)
    w.db.flush()
    if clocked_in:
        w.db.add(Attendance(assignment_id=a.id, guard_id=w.guard.id, status="on_time",
                            booked_at=datetime(2026, 12, 14, 14, 0, tzinfo=timezone.utc)))
    w.db.commit()
    return a


def _book(w, a, *, off=False, user=None, **kw):
    data = BookingOnOff(assignment_id=a.id, book_off=off, note="reason", **kw)
    return attendance_service.book_on_off(w.db, data, (user or w.staff).id)


def _code(exc):
    return exc.value.detail["code"]


@pytest.mark.parametrize("mode,off,blocked", [
    ("onsite", False, True), ("onsite", True, True),
    ("flexible_clock_out", False, True), ("flexible_clock_out", True, False),
    ("flexible", False, False), ("flexible", True, False),
])
@pytest.mark.parametrize("fix,code", [
    ({}, "gps_required"),
    (OUTSIDE, "outside_geofence"),
    (dict(INSIDE, accuracy_m=200), "gps_inaccurate"),
])
def test_not_proven_on_site(w, mode, off, blocked, fix, code):
    w.company.geofence_mode = mode
    a = _shift(w, clocked_in=off)
    if blocked:
        with pytest.raises(HTTPException) as e:
            _book(w, a, off=off, **fix)
        assert _code(e) == code
    else:
        att = _book(w, a, off=off, **fix)
        assert (att.clock_out_method if off else att.clock_in_method) == "unverified"


@pytest.mark.parametrize("mode", ["onsite", "flexible_clock_out", "flexible"])
@pytest.mark.parametrize("off", [False, True])
def test_inside_is_gps_with_distance(w, mode, off):
    w.company.geofence_mode = mode
    att = _book(w, _shift(w, clocked_in=off), off=off, **INSIDE)
    method, dist = (
        (att.clock_out_method, att.clock_out_distance_m) if off else (att.clock_in_method, att.clock_in_distance_m)
    )
    assert method == "gps"
    assert 25 < dist < 40


@pytest.mark.parametrize("off", [False, True])
@pytest.mark.parametrize("fix", [{}, OUTSIDE, dict(INSIDE, accuracy_m=500)])
def test_valid_qr_replaces_gps(w, off, fix):
    a = _shift(w, clocked_in=off)
    url = svc.qr_url(svc.site_with_qr(w.db, w.admin, w.site.id))
    att = _book(w, a, off=off, site_qr_token=url, **fix)
    assert (att.clock_out_method if off else att.clock_in_method) == "qr"


def test_wrong_site_replaced_and_garbage_qr_refused(w):
    a = _shift(w)
    other = svc.site_with_qr(w.db, w.admin, w.site2.id).clock_qr_token
    old = svc.site_with_qr(w.db, w.admin, w.site.id).clock_qr_token
    svc.rotate_qr(w.db, w.admin, w.site.id)
    for token in (other, old, "nonsense", "é"):
        with pytest.raises(HTTPException) as e:
            # Even with a good GPS fix: a wrong code is reported, not ignored.
            _book(w, a, site_qr_token=token, **INSIDE)
        assert _code(e) == "wrong_site_qr"
    assert _book(w, a, site_qr_token=w.site.clock_qr_token).clock_in_method == "qr"


def test_qr_does_not_skip_the_other_rules(w):
    token = svc.site_with_qr(w.db, w.admin, w.site.id).clock_qr_token
    with pytest.raises(HTTPException) as e:
        _book(w, _shift(w, start="18:00"), site_qr_token=token)
    assert _code(e) == "too_early"
    late = _shift(w, start="12:00")
    with pytest.raises(HTTPException) as e:
        attendance_service.book_on_off(w.db, BookingOnOff(assignment_id=late.id, site_qr_token=token), w.staff.id)
    assert _code(e) == "reason_required"


def test_unpinned_site_and_office_unchanged(w):
    att = _book(w, _shift(w, site=w.unpinned))
    assert att.clock_in_method == "unverified"
    att = _book(w, _shift(w), user=w.admin)
    assert att.clock_in_method == "office"


def test_unknown_mode_is_strict(w):
    w.company.geofence_mode = "typo"
    with pytest.raises(HTTPException):
        _book(w, _shift(w))


def test_office_time_edit_drops_the_gps_label(w):
    att = _book(w, _shift(w), **INSIDE)
    same = attendance_service.update_attendance(
        w.db, att.id, AttendanceUpdate(booked_at=att.booked_at, note="x"), w.admin.id)
    assert same.clock_in_method == "gps"
    moved = attendance_service.update_attendance(
        w.db, att.id, AttendanceUpdate(booked_at=att.booked_at - timedelta(hours=1)), w.admin.id)
    assert (moved.clock_in_method, moved.clock_in_distance_m) == ("office", None)


def test_other_company_cannot_touch_the_site(w):
    body = SiteLocationUpdate(latitude=1, longitude=1)
    token = svc.site_with_qr(w.db, w.admin, w.site.id).clock_qr_token
    for call in (
        lambda: svc.update_location(w.db, w.other_admin, w.site.id, body),
        lambda: svc.site_with_qr(w.db, w.other_admin, w.site.id),
        lambda: svc.rotate_qr(w.db, w.other_admin, w.site.id),
        lambda: svc.qr_shifts(w.db, w.other_admin, token),
    ):
        with pytest.raises(HTTPException) as e:
            call()
        assert e.value.status_code == 404
    assert svc.whos_in(w.db, w.other_admin).rows == []


def test_token_is_never_in_a_site_payload(w):
    site = svc.site_with_qr(w.db, w.admin, w.site.id)
    assert site.clock_qr_token not in SiteResponse.model_validate(site).model_dump_json()


def test_site_edit_without_a_pin_keeps_it_and_null_clears_it(w):
    # The contractor check is not what is under test here.
    with patch.object(site_service.contractor_scope, "apply_site_contractors", return_value=(None, None)):
        site_service.update_site(w.db, w.site.id, SiteCreate(name="Hive", site_type=1), w.admin.id)
        assert (w.site.latitude, w.site.geofence_radius_m) == (LAT, 113)
        site_service.update_site(
            w.db, w.site.id, SiteCreate(name="Hive", site_type=1, latitude=None, longitude=None), w.admin.id)
        assert w.site.latitude is None


def test_location_update_validates(w):
    for bad in (dict(latitude=1, longitude=None), dict(latitude=95, longitude=0),
                dict(latitude=1, longitude=1, geofence_radius_m=5)):
        with pytest.raises(ValidationError):
            SiteLocationUpdate(**bad)
    site = svc.update_location(w.db, w.admin, w.unpinned.id, SiteLocationUpdate(latitude=51.5, longitude=-0.1, geofence_radius_m=113))
    assert (site.latitude, site.geofence_radius_m) == (51.5, 113)


def test_qr_page_lists_only_own_shifts_there(w):
    mine = _shift(w)
    _shift(w, site=w.site2)
    token = svc.site_with_qr(w.db, w.admin, w.site.id).clock_qr_token
    out = svc.qr_shifts(w.db, w.staff, token)
    assert out.site_name == "Hive"
    assert [s.assignment_id for s in out.shifts] == [mine.id]
    assert svc.qr_shifts(w.db, w.admin, token).shifts == []


def test_whos_in_states(w):
    day = NOW.date()
    yday = day - timedelta(days=1)
    inn = _shift(w, clocked_in=True)
    due = _shift(w, start="13:00")
    later = _shift(w, start="20:00")
    overnight = _shift(w, start="20:00", end="15:00", day=yday)
    _shift(w, start="08:00", end="16:00", day=yday)  # finished, never clocked in
    _shift(w, start="08:00", day=day + timedelta(days=1))  # tomorrow
    off = _shift(w, start="06:00", end="13:30", clocked_in=True)
    w.db.query(Attendance).filter_by(assignment_id=off.id).one().booked_off_at = datetime(2026, 12, 14, 13, 30)
    cancelled = _shift(w, clocked_in=True, start="09:00")
    w.db.query(Attendance).filter_by(assignment_id=cancelled.id).one().status = "cancelled"
    w.db.commit()
    rows = {r.assignment_id: (r.state, r.overdue) for r in svc.whos_in(w.db, w.admin).rows}
    assert rows == {
        inn.id: ("clocked_in", False), due.id: ("not_in", True), later.id: ("upcoming", False),
        overnight.id: ("not_in", True), off.id: ("clocked_out", False),
    }


def test_qr_files_render(w):
    site = svc.site_with_qr(w.db, w.admin, w.site.id)
    assert svc.site_with_qr(w.db, w.admin, w.site.id).clock_qr_token == site.clock_qr_token
    assert svc.qr_png(site)[:4] == b"\x89PNG"
    assert svc.qr_pdf(site)[:4] == b"%PDF"


def test_address_search_postcode_then_fallback():
    geocode_service._SEARCH_CACHE.clear()
    pc = {"result": {"postcode": "HA8 6AG", "latitude": 51.6, "longitude": -0.29, "admin_district": "Harrow"}}
    with patch.object(geocode_service, "_get_json", return_value=pc) as get:
        out = geocode_service.search_address(" ha8  6ag ")
        geocode_service.search_address("HA8 6AG")
    assert out == [{"label": "HA8 6AG (Harrow)", "latitude": 51.6, "longitude": -0.29}]
    assert get.call_count == 1
    with patch.object(geocode_service, "_get_json", side_effect=OSError):
        assert geocode_service.search_address("Camrose Avenue") is None


def test_migration_adds_columns_and_can_run_twice():
    import app.database as database
    import migrate_db

    engine = create_engine("sqlite://", poolclass=StaticPool)
    with engine.begin() as c:
        for t in ("companies", "sites", "attendance"):
            c.exec_driver_sql(f"CREATE TABLE {t} (id INTEGER PRIMARY KEY)")
        c.exec_driver_sql("INSERT INTO companies (id) VALUES (1)")
    with patch.object(database, "engine", engine):
        migrate_db._ensure_clock_location_columns()
        migrate_db._ensure_clock_location_columns()
    with engine.connect() as c:
        assert c.exec_driver_sql("SELECT geofence_mode FROM companies").scalar() == "onsite"
        c.exec_driver_sql("SELECT clock_qr_token FROM sites")
        c.exec_driver_sql("SELECT clock_in_method, clock_out_method, clock_in_distance_m, clock_out_distance_m FROM attendance")
