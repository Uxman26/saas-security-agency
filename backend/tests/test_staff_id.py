"""Staff ID: company initials + 6 digits, unique everywhere, fixed for life."""

import re
import uuid

import pytest

from app.database import SessionLocal
from app.main import app  # noqa: F401  creates the schema
from app.models import Company, Guard, User
from app.schemas import GuardCreate
from app.services import guard_service, staff_id_service
from app.services.employee_hub_service import list_employee_hub


@pytest.mark.parametrize(
    "name,expected",
    [
        ("X Facilities Group", "XFG"),
        ("X Facilities Group Limited", "XFG"),
        ("BrotherzGroup", "BG"),
        ("Brotherzgroup Limited", "BG"),
        ("Brotherz Group Ltd.", "BG"),
        ("BROTHERZ GROUP", "BG"),
        ("XFG", "XFG"),
        ("Usman", "U"),
        ("One Two Three Four Five", "OTTF"),
        ("Émile's Guards", "EG"),
        ("Limited", "L"),
        ("Group", "G"),
        ("123", "ST"),
        ("", "ST"),
        (None, "ST"),
    ],
)
def test_initials(name, expected):
    assert staff_id_service.company_initials(name) == expected


@pytest.fixture
def db():
    s = SessionLocal()
    yield s
    s.rollback()
    s.close()


def _company(db, name):
    user = User(
        email=f"{uuid.uuid4().hex}@example.com", full_name="Admin", password_hash="x", role="admin", is_active=True
    )
    db.add(user)
    db.flush()
    company = Company(name=name, admin_id=user.id, subscription_status="active")
    db.add(company)
    db.flush()
    user.company_id = company.id
    db.commit()
    return company, user


def _add(db, user, **extra):
    return guard_service.create_guard(db, GuardCreate(first_name="Sam", last_name="Jones", **extra), user.id)


def test_created_ignored_from_client_and_kept_on_edit(db):
    company, user = _company(db, "X Facilities Group")
    guard = _add(db, user, staff_id="XFG000000")
    code = guard.staff_id
    assert re.fullmatch(r"XFG[1-9]\d{5}", code)
    company.name = "Renamed Ltd"
    db.commit()
    guard = guard_service.update_guard(
        db, guard.id, GuardCreate(first_name="Sam", last_name="Smith", staff_id="HACK"), user.id
    )
    assert guard.staff_id == code


def test_same_initials_never_collide_or_reuse(db, monkeypatch):
    _, u1 = _company(db, "Brotherz Group")
    _, u2 = _company(db, "Bright Guarding")
    rolls = iter([823456, 823456, 823457, 823456, 823458])
    monkeypatch.setattr(staff_id_service.secrets, "randbelow", lambda _n: next(rolls) - 100000)
    first = _add(db, u1)
    assert first.staff_id == "BG823456"
    assert _add(db, u2).staff_id == "BG823457"
    guard_service.delete_guard(db, first.id, u1.id)
    assert _add(db, u2).staff_id == "BG823458"


def test_backfill_and_search(db):
    company, user = _company(db, "Brotherzgroup Limited")
    kept = _add(db, user)
    kept_code = kept.staff_id
    old = Guard(company_id=company.id, full_name="Old Record")
    db.add(old)
    db.commit()
    assert staff_id_service.backfill_staff_ids(db) >= 1
    db.expire_all()
    assert re.fullmatch(r"BG\d{6}", old.staff_id)
    assert kept.staff_id == kept_code
    assert staff_id_service.backfill_staff_ids(db) == 0
    hub = list_employee_hub(db, user.id, search=old.staff_id.lower())
    assert [e["staff_id"] for e in hub["employees"]] == [old.staff_id]
