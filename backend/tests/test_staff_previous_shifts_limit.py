"""Staff may only see shifts from the previous two months; other roles keep full history."""

from __future__ import annotations

from datetime import date, datetime, timedelta

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.models import Assignment, Base, Company, Guard, Site, User
from app.services import portal_service, rota_service
from app.services.portal_access import staff_history_floor, subtract_months


@pytest.mark.parametrize(
    "today,expected",
    [
        (date(2026, 12, 14), date(2026, 10, 14)),
        (date(2026, 12, 31), date(2026, 10, 31)),
        (date(2027, 4, 30), date(2027, 2, 28)),  # clamps to the end of a shorter month
        (date(2028, 4, 30), date(2028, 2, 29)),  # leap year
        (date(2027, 1, 15), date(2026, 11, 15)),  # crosses the year boundary
        (date(2027, 2, 1), date(2026, 12, 1)),
    ],
)
def test_two_calendar_months_back(today, expected):
    assert subtract_months(today, 2) == expected


@pytest.fixture()
def world():
    engine = create_engine(
        "sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(engine)
    db = sessionmaker(bind=engine)()
    admin = User(email="admin@x.test", full_name="Ada Admin", password_hash="x", role="admin", is_active=True)
    db.add(admin)
    db.flush()
    company = Company(name="Acme", admin_id=admin.id, account_status="active")
    db.add(company)
    db.flush()
    admin.company_id = company.id
    guard = Guard(company_id=company.id, full_name="Sam Staff", email="sam@x.test")
    other = Guard(company_id=company.id, full_name="Olly Other", email="olly@x.test")
    site = Site(company_id=company.id, name="Gate A")
    db.add_all([guard, other, site])
    db.flush()
    staff = User(
        email="sam@x.test", full_name="Sam Staff", password_hash="x", role="staff",
        company_id=company.id, guard_id=guard.id, is_active=True,
    )
    controller = User(
        email="ctl@x.test", full_name="Cleo", password_hash="x", role="controller",
        company_id=company.id, is_active=True,
    )
    db.add_all([staff, controller])
    db.flush()

    floor = staff_history_floor(db, staff)
    today = floor + timedelta(days=0)  # placeholder to keep names obvious below
    days = {
        "far_past": floor - timedelta(days=40),
        "just_before_floor": floor - timedelta(days=1),
        "on_floor": floor,
        "recent": floor + timedelta(days=30),
        "future": datetime.now().date() + timedelta(days=5),
    }
    for label, d in days.items():
        db.add(Assignment(guard_id=guard.id, site_id=site.id, date=d, shift_start="09:00", shift_end="17:00"))
    # Someone else's old shift must never leak in either way.
    db.add(Assignment(guard_id=other.id, site_id=site.id, date=days["recent"], shift_start="09:00", shift_end="17:00"))
    db.commit()
    yield {"db": db, "staff": staff, "admin": admin, "controller": controller, "days": days, "floor": floor}
    db.close()


def _dates(rows) -> set[date]:
    return {r.date for r in rows}


def test_staff_never_sees_shifts_older_than_the_floor_even_when_asking_for_them(world):
    db, staff, days = world["db"], world["staff"], world["days"]
    rows = rota_service.list_rota_details(
        db, staff.id, start_date=date(2000, 1, 1), end_date=date(2100, 1, 1)
    )
    seen = _dates(rows)
    assert days["far_past"] not in seen
    assert days["just_before_floor"] not in seen
    # The boundary day itself is included, and so are recent and upcoming shifts.
    assert {days["on_floor"], days["recent"], days["future"]} <= seen


def test_staff_with_no_date_window_is_still_limited(world):
    db, staff, days = world["db"], world["staff"], world["days"]
    seen = _dates(rota_service.list_rota_details(db, staff.id))
    assert days["far_past"] not in seen and days["just_before_floor"] not in seen


def test_staff_sees_only_their_own_shifts(world):
    db, staff = world["db"], world["staff"]
    rows = rota_service.list_rota_details(db, staff.id, start_date=date(2000, 1, 1), end_date=date(2100, 1, 1))
    assert {r.guard_name for r in rows} <= {"Sam Staff"}


def test_admin_and_controller_keep_full_history(world):
    db, days = world["db"], world["days"]
    for user in (world["admin"], world["controller"]):
        seen = _dates(
            rota_service.list_rota_details(db, user.id, start_date=date(2000, 1, 1), end_date=date(2100, 1, 1))
        )
        assert {days["far_past"], days["just_before_floor"], days["on_floor"]} <= seen
        assert staff_history_floor(db, user) is None


def test_portal_previous_endpoint_applies_the_same_limit(world):
    db, staff, days = world["db"], world["staff"], world["days"]
    rows = portal_service.list_portal_rota(db, staff, "previous", start_date=date(2000, 1, 1))
    seen = _dates(rows)
    assert days["far_past"] not in seen and days["just_before_floor"] not in seen
    # "previous" ends yesterday, so upcoming shifts are not part of it.
    assert days["future"] not in seen


def test_records_are_preserved_not_deleted(world):
    db, days = world["db"], world["days"]
    stored = {a.date for a in db.query(Assignment).all()}
    assert days["far_past"] in stored and days["just_before_floor"] in stored
