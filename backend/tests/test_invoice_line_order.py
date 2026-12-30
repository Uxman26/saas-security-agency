"""Invoice lines keep the order they were arranged in, one row each.

The database tests build their own data and only run on a throwaway SQLite database.
"""

from datetime import date
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.config import settings
from app.services.invoice_pdf import _group_lines_by_day

sqlite_only = pytest.mark.skipif(not settings.database_url.startswith("sqlite"), reason="writes data: SQLite only")


@pytest.fixture
def world():
    from app.auth import get_password_hash
    from app.database import SessionLocal
    from app.models import Company, Site, User

    db = SessionLocal()
    tag = uuid4().hex[:8]
    user = User(email=f"o{tag}@example.com", password_hash=get_password_hash("AdminTest1!"), full_name="O", role="admin", is_active=True)
    db.add(user)
    db.flush()
    company = Company(name=f"Co {tag}", admin_id=user.id, account_status="active", subscription_status="active", subscription_tier="enterprise")
    db.add(company)
    db.flush()
    user.company_id = company.id
    site = Site(company_id=company.id, name="Hotel", site_type=1)
    db.add(site)
    db.commit()
    yield db, user, site
    db.close()


def _create(db, user, site, lines):
    from app.schemas import InvoiceCreate
    from app.services import invoice_service

    return invoice_service.create_invoice(db, InvoiceCreate(site_id=site.id, lines=lines), user.id)


def _line(site, day, hours, what="Porter"):
    return {"site_id": site.id, "shift_date": day, "hours": hours, "rate": 10, "quantity": 1, "description": what}


def _hours(inv):
    return [r["hours"] for r in _group_lines_by_day(list(inv.lines), {})]


@sqlite_only
def test_custom_lines_keep_order_and_are_not_merged(world):
    db, user, site = world
    d1, d2 = date(2026, 12, 21), date(2026, 12, 22)
    inv = _create(db, user, site, [_line(site, d2, 1), _line(site, None, 2), _line(site, d1, 3), _line(site, d1, 4)])
    assert _hours(inv) == [1, 2, 3, 4]


@sqlite_only
def test_reorder_add_and_duplicate(world):
    from app.routers.invoices import _serialize_invoice
    from app.schemas import InvoiceLineBase
    from app.services import invoice_service

    db, user, site = world
    d = date(2026, 12, 21)
    inv = _create(db, user, site, [_line(site, d, 1), _line(site, d, 2)])
    invoice_service.add_invoice_line(db, inv.id, InvoiceLineBase(**_line(site, d, 3)), user.id)
    db.expire_all()
    inv = invoice_service.get_invoice(db, inv.id, user.id)
    assert _hours(inv) == [1, 2, 3]
    ids = {ln.hours: ln.id for ln in inv.lines}
    inv = invoice_service.reorder_invoice_lines(db, inv.id, [ids[3], ids[1], ids[2]], user.id)
    assert _hours(inv) == [3, 1, 2]
    assert [ln.hours for ln in _serialize_invoice(inv, True, db).lines] == [3, 1, 2]
    assert _hours(invoice_service.duplicate_invoice(db, inv.id, user.id)) == [3, 1, 2]
    with pytest.raises(HTTPException):
        invoice_service.reorder_invoice_lines(db, inv.id, [ids[1], 10**9], user.id)


@sqlite_only
def test_lines_without_positions_still_group_by_day(world):
    db, user, site = world
    d1, d2 = date(2026, 12, 21), date(2026, 12, 22)
    inv = _create(db, user, site, [_line(site, d2, 5), _line(site, d1, 1), _line(site, d1, 2)])
    for ln in inv.lines:
        ln.position = None
    db.commit()
    assert _hours(inv) == [3, 5]
