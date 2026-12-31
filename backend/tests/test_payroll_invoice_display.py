"""Unpaid invoice filter, and Payroll's employee order and date layout."""

import uuid
from datetime import date
from types import SimpleNamespace

import pytest

from app.database import SessionLocal
from app.main import app  # noqa: F401  creates the schema
from app.models import Client, Company, Guard, Invoice, User
from app.services import invoice_service, payroll_pdf, payroll_service, rota_service

DAY = date(2026, 12, 26)


@pytest.fixture
def ctx():
    db = SessionLocal()
    user = User(
        email=f"{uuid.uuid4().hex}@example.com", full_name="Admin", password_hash="x", role="admin", is_active=True
    )
    db.add(user)
    db.flush()
    company = Company(name="Test Co", admin_id=user.id, subscription_status="active")
    db.add(company)
    db.flush()
    user.company_id = company.id
    db.commit()
    yield db, company, user
    db.rollback()
    db.close()


def test_unpaid_is_everything_without_a_payment(ctx):
    db, company, user = ctx
    client = Client(company_id=company.id, name="Client")
    db.add(client)
    db.flush()
    for status in ("draft", "sent", "unpaid", "overdue", "partial", "paid"):
        db.add(Invoice(company_id=company.id, client_id=client.id, status=status, period_start=DAY, period_end=DAY))
    db.commit()

    def found(**kw):
        return sorted(i.status for i in invoice_service.get_invoices(db, user.id, **kw))

    assert found(status="unpaid", status_group="all") == ["draft", "overdue", "sent", "unpaid"]
    assert found(status="unpaid", status_group="unpaid") == ["overdue", "sent", "unpaid"]
    assert found(status="paid", status_group="all") == ["paid"]
    assert found(status_group="unpaid") == ["overdue", "partial", "sent", "unpaid"]


def test_employees_alphabetical_and_pdf_dates(ctx, monkeypatch):
    db, company, user = ctx
    rows = []
    for n, (name, hours) in enumerate([("Umar", 12), ("abdul", 2), ("Hina", 7)], 1):
        guard = Guard(company_id=company.id, full_name=name)
        db.add(guard)
        db.flush()
        rows.append(
            SimpleNamespace(
                id=n, guard_id=guard.id, guard_name=name, date=DAY, site_id=None, site_name="Site",
                shift_start="09:00", shift_end="17:00", break_minutes=0, hours=hours, paid_hours=None,
                attendance_status="on_time", attendance_marked=True, late_minutes=None, shift_rate=10,
                pay_type="per_hour", rota_plan_id=None,
            )
        )
    db.commit()
    monkeypatch.setattr(rota_service, "list_rota_details", lambda *a, **k: rows)
    preview = payroll_service.preview_pay(db, user.id, None, DAY, DAY)
    assert [e.guard_name for e in preview.by_employee] == ["abdul", "Hina", "Umar"]

    tables = []
    real = payroll_pdf._table
    monkeypatch.setattr(payroll_pdf, "_table", lambda data, *a, **k: (tables.append(data), real(data, *a, **k))[1])
    pdf = payroll_pdf.render_payroll_preview_pdf(db, user.id, company, period_start=DAY, period_end=DAY)
    assert pdf.startswith(b"%PDF")
    assert tables[-1][1][0] == "26-12-2026"
