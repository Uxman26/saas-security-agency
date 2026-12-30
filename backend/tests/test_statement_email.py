"""Emailing a statement of account, and what its PDF is called.

Builds its own data and only runs on a throwaway SQLite database; nothing is really sent.
"""

from datetime import date
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.config import settings

pytestmark = pytest.mark.skipif(not settings.database_url.startswith("sqlite"), reason="writes data: SQLite only")

PERIOD = {"date_from": date(2026, 12, 1), "date_to": date(2026, 12, 28)}
FILENAME = "Statement-SPARK-BY-HILTON-LONDON-01-Dec-2026-to-28-Dec-2026.pdf"


@pytest.fixture
def world():
    from app.auth import get_password_hash
    from app.database import SessionLocal
    from app.models import Client, Company, Site, User

    db = SessionLocal()
    tag = uuid4().hex[:8]
    user = User(email=f"s{tag}@example.com", password_hash=get_password_hash("AdminTest1!"), full_name="S", role="admin", is_active=True)
    db.add(user)
    db.flush()
    company = Company(name=f"Co <{tag}>", admin_id=user.id, account_status="active", subscription_status="active", subscription_tier="enterprise")
    db.add(company)
    db.flush()
    user.company_id = company.id
    client = Client(company_id=company.id, name="Hotels Ltd", email="accounts@example.com", invoice_cc_emails="a@example.com; b@example.com")
    db.add(client)
    db.flush()
    site = Site(company_id=company.id, client_id=client.id, name="SPARK BY HILTON / LONDON", site_type=1, invoice_cc_emails="A@example.com")
    db.add(site)
    db.commit()
    yield db, user, client, site
    db.close()


def _build(db, user, **kw):
    from app.services.invoice_statement_service import build_statement

    return build_statement(db, user.id, **{"client_id": None, "site_id": None, **PERIOD, **kw})


def test_filename_and_recipients(world):
    db, user, client, site = world
    st = _build(db, user, site_id=site.id)
    assert st["filename"] == FILENAME
    assert st["client"]["email"] == "accounts@example.com"
    assert st["client"]["default_cc"] == ["a@example.com", "b@example.com"]
    st = _build(db, user, client_id=client.id, statement_type="outstanding")
    assert st["filename"] == "Outstanding-Statement-Hotels-Ltd-01-Dec-2026-to-28-Dec-2026.pdf"


def test_send_route_attaches_pdf(world, monkeypatch):
    from app.routers.invoices import preview_statement, send_statement
    from app.schemas import InvoiceEmailPreviewRequest, SendPaymentDocumentRequest
    from app.services import email_config_service

    db, user, _, site = world
    calls = []
    monkeypatch.setattr(email_config_service, "send_tenant_email", lambda *a, **k: calls.append((a, k)))
    args = {**PERIOD, "client_id": None, "site_id": site.id, "statement_type": "all", "db": db, "current_user": user}

    shown = preview_statement(InvoiceEmailPreviewRequest(message="See <b>note</b>"), **args)
    assert not calls
    assert "See &lt;b&gt;note&lt;/b&gt;" in shown["body"] and FILENAME in shown["body"]

    out = send_statement(SendPaymentDocumentRequest(cc=["c@example.com"]), **args)
    assert out["recipient"] == "accounts@example.com"
    a, k = calls[0]
    assert a[2] == "accounts@example.com" and a[3] == shown["subject"] and a[8] == ["c@example.com"]
    name, pdf = a[6][0]
    assert name == FILENAME and pdf.startswith(b"%PDF")
    assert k["trigger"] == "statement"


def test_no_address_is_refused(world):
    from app.services.invoice_statement_email import send_statement_email

    db, user, client, site = world
    client.email = None
    db.commit()
    with pytest.raises(HTTPException) as e:
        send_statement_email(db, user.id, _build(db, user, site_id=site.id), None)
    assert e.value.status_code == 400
