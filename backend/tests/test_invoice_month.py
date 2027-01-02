"""Invoice month: work done in November counts as November, whenever it is invoiced or paid."""
import json
import uuid
from datetime import date, datetime, timezone

import pytest

from app.database import SessionLocal
from app.main import app  # noqa: F401  creates the schema
from app.models import (
    Assignment, Attendance, Client, Company, Contractor, ContractorKind, Expense, Guard, Invoice, Payment,
    RecurringInvoice, Site, User,
)
from app.schemas import InvoiceCreate, InvoiceLineBase, InvoiceUpdate
from app.services import accounting_service, invoice_service, report_document_service, report_export_service
from app.services.invoice_month import invoice_month, month_param
from app.services.reports_extended_service import monthly_trends

NOV, DEC, JAN = date(2026, 11, 1), date(2026, 12, 1), date(2027, 1, 1)


@pytest.fixture()
def env():
    db = SessionLocal()
    user = User(email=f"{uuid.uuid4().hex}@example.com", full_name="A", password_hash="x", role="admin", is_active=True)
    db.add(user)
    db.flush()
    company = Company(name="Test & Co", admin_id=user.id, subscription_status="active")
    db.add(company)
    db.flush()
    user.company_id = company.id
    main = Contractor(company_id=company.id, name="Main Ltd", type=ContractorKind.main)
    other = Contractor(company_id=company.id, name="Other Main", type=ContractorKind.main)
    sub = Contractor(company_id=company.id, name="Sub Ltd", type=ContractorKind.sub)
    client = Client(company_id=company.id, name="Client")
    db.add_all([main, other, sub, client])
    db.flush()
    site = Site(company_id=company.id, name="Depot", client_id=client.id, contractor_id=main.id)
    bare = Site(company_id=company.id, name="Yard", client_id=client.id)
    subbie = Guard(company_id=company.id, full_name="Sam Sub", contractor_id=sub.id, weekly_contracted_hours=0)
    other_guard = Guard(company_id=company.id, full_name="Olu Other", contractor_id=other.id, weekly_contracted_hours=0)
    db.add_all([site, bare, subbie, other_guard])
    db.commit()
    yield db, user, company, client, site, bare, subbie, other_guard
    db.close()


def _create(db, user, client, **kw):
    line = InvoiceLineBase(description="Work", hours=1, rate=100)
    return invoice_service.create_invoice(db, InvoiceCreate(client_id=client.id, lines=[line], tax_rate=0, **kw), user.id)


def _shift(db, guard, site, day, start="08:00", end="16:00", brk=30, worked=True):
    a = Assignment(guard_id=guard.id, site_id=site.id, date=day, shift_start=start, shift_end=end, break_minutes=brk, shift_rate=10)
    db.add(a)
    db.flush()
    if worked:
        db.add(Attendance(assignment_id=a.id, guard_id=guard.id, status="on_time",
                          booked_at=datetime.combine(day, datetime.strptime(start, "%H:%M").time()),
                          booked_off_at=datetime.combine(day, datetime.strptime(end, "%H:%M").time())))
    db.commit()


def test_month_is_chosen_or_follows_the_period(env):
    db, user, _, client, *_ = env
    chosen = _create(db, user, client, invoice_date=date(2026, 12, 5), billing_month="2026-11")
    assert chosen.billing_month == NOV and invoice_month(chosen) == NOV
    # Chosen on any day of the month, it is kept as the 1st.
    assert InvoiceUpdate(billing_month="2026-11-23").billing_month == NOV
    dated = _create(db, user, client, period_start=date(2026, 11, 30), period_end=date(2026, 12, 6))
    assert dated.billing_month is None and invoice_month(dated) == DEC

    found = invoice_service.get_invoices(db, user.id, billing_month=NOV)
    assert [i.id for i in found] == [chosen.id]
    with pytest.raises(Exception):
        month_param("November")


def test_chosen_month_moves_with_the_period(env):
    db, user, _, client, *_ = env
    inv = _create(db, user, client, period_start=NOV, period_end=date(2026, 11, 30), billing_month="2026-11")
    assert invoice_service.duplicate_invoice(db, inv.id, user.id).billing_month == DEC
    invoice_service.update_invoice(db, inv.id, InvoiceUpdate(period_end=date(2026, 12, 31)), user.id)
    assert inv.billing_month == DEC
    invoice_service.update_invoice(db, inv.id, InvoiceUpdate(billing_month="2026-10", period_end=date(2027, 1, 31)), user.id)
    assert inv.billing_month == date(2026, 10, 1)
    invoice_service.update_invoice(db, inv.id, InvoiceUpdate(billing_month=None), user.id)
    assert inv.billing_month is None and invoice_month(inv) == JAN


def test_recurring_invoice_can_be_for_the_month_before(env):
    db, user, company, client, *_ = env
    for offset in (0, -1):
        ri = RecurringInvoice(company_id=company.id, client_id=client.id, start_date=JAN, next_run=date(2026, 1, 1),
                              billing_month_offset=offset, status="active", tax_rate=0,
                              template_json=json.dumps([{"description": "S", "amount": 5}]))
        db.add(ri)
        db.commit()
        accounting_service.run_recurring_invoices(db)
        db.refresh(ri)
        raised = db.get(Invoice, ri.last_invoice_id)
        assert raised.billing_month == (date(2026, 1, 1) if offset == 0 else date(2025, 12, 1))
        ri.status = "cancelled"
        db.commit()


def test_november_overview_counts_work_invoiced_in_december_and_paid_in_january(env):
    db, user, company, client, site, _, subbie, _ = env
    _shift(db, subbie, site, date(2026, 11, 10))
    _shift(db, subbie, site, date(2026, 12, 10))
    nov = _create(db, user, client, invoice_date=date(2026, 12, 5), billing_month="2026-11")
    dec = _create(db, user, client, invoice_date=date(2026, 12, 31), billing_month="2026-12")
    _create(db, user, client, billing_month="2026-11")  # a draft: listed, never totalled
    for inv in (nov, dec):
        inv.status, inv.sent_at = "sent", datetime(2026, 12, 31, tzinfo=timezone.utc)
    db.add(Payment(company_id=company.id, invoice_id=nov.id, amount=60, method="bank", paid_at=datetime(2027, 1, 9)))
    db.add(Payment(company_id=company.id, invoice_id=nov.id, amount=7, method="bank", paid_at=datetime(2027, 1, 9),
                   deleted_at=datetime(2027, 1, 10)))
    db.add(Expense(company_id=company.id, expense_date=date(2026, 11, 3), category="fuel", amount_ex_vat=10, vat_amount=2, total_amount=12))
    db.commit()

    doc = report_document_service.build(db, user.id, "month-overview", date(2026, 11, 15), date(2026, 11, 20))
    assert (doc.start, doc.end) == (NOV, date(2026, 11, 30))
    got = {label: value for label, value, _ in doc.summary}
    assert got["Shifts"] == 1 and got["Worked incl. breaks"] == 8 and got["Worked excl. breaks"] == 7.5
    assert (got["Invoices"], got["Invoices sent"]) == (1, 1)
    assert (got["Invoiced"], got["Payments received"], got["Outstanding"]) == (100, 60, 40)
    assert got["Staff pay"] == 75 and got["Expenses incl. VAT"] == 12
    assert len(doc.sections[-1].rows) == 2 and any("1 draft" in n for n in doc.notes)

    both = report_document_service.build(db, user.id, "month-overview", NOV, date(2027, 1, 31))
    assert [r["amount_paid"] for r in both.sections[1].rows] == [60, 0, 0]
    for fmt in ("csv", "xlsx", "pdf"):
        assert report_export_service.render(both, fmt)
    csv = report_export_service.render(both, "csv").decode("utf-8-sig").splitlines()
    assert len(csv) == 4 and csv[1].startswith("November 2026")

    inv_report = report_document_service.build(db, user.id, "invoices", NOV, date(2026, 11, 30), date_by="month")
    assert {r["invoice_id"] for r in inv_report.sections[0].rows} >= {nov.id} and dec.id not in {r["invoice_id"] for r in inv_report.sections[0].rows}


def test_trend_revenue_is_in_the_invoice_month(env, monkeypatch):
    from app.services import reports_extended_service

    db, user, company, client, *_ = env
    monkeypatch.setattr(reports_extended_service, "_today_in_zone", lambda: date(2027, 1, 2))
    inv = _create(db, user, client, billing_month="2026-11")
    inv.status = "paid"
    db.add(Payment(company_id=company.id, invoice_id=inv.id, amount=100, method="bank", paid_at=datetime(2027, 1, 1)))
    db.commit()
    assert {r["label"]: r["revenue"] for r in monthly_trends(db, user.id, 3)} == {"Nov 2026": 100, "Dec 2026": 0, "Jan 2027": 0}


def test_contractor_hours_count_each_shift_once(env):
    db, user, _, _, site, bare, subbie, other = env
    _shift(db, subbie, site, date(2026, 11, 2))  # Main Ltd's site, Sub Ltd's employee
    _shift(db, other, site, date(2026, 11, 3))  # Main Ltd's site wins over the employee's contractor
    _shift(db, other, bare, date(2026, 12, 3))  # the site has none: the employee's
    _shift(db, subbie, bare, date(2026, 12, 4), worked=False)

    def table(title, **kw):
        doc = report_document_service.build(db, user.id, "staff-monthly", NOV, date(2026, 12, 31), **kw)
        return doc, next(s for s in doc.sections if s.title == title)

    _, mains = table("Hours by main contractor", group_by="main_contractor")
    assert {r["main_contractor"]: r["scheduled_gross"] for r in mains.rows} == {"Main Ltd": 16, "Other Main": 8, "No main contractor": 8}
    assert mains.totals["scheduled_gross"] == 32 and mains.totals["scheduled_hours"] == 30
    assert mains.totals["worked_gross"] == 24 and mains.totals["actual_hours"] == 22.5
    _, subs = table("Hours by subcontractor", group_by="sub_contractor")
    assert {r["sub_contractor"]: r["shifts"] for r in subs.rows} == {"Sub Ltd": 2, "No subcontractor": 2}
    _, months = table("Hours by month", group_by="main_contractor")
    assert [(r["month"], r["shifts"]) for r in months.rows] == [("2026-11-01", 2), ("2026-12-01", 2)]
    doc, each = table("Each month by main contractor", group_by="main_contractor", main_contractor="main ltd")
    assert [(r["month"], r["main_contractor"], r["shifts"]) for r in each.rows] == [("2026-11-01", "Main Ltd", 2)]
    assert ("Main contractor", "main ltd") in doc.filters

    people = report_document_service.build(db, user.id, "shift-hours", NOV, date(2026, 12, 31))
    assert all(s.totals["shifts"] == 4 for s in people.sections)
    for fmt in ("csv", "xlsx", "pdf"):
        assert report_export_service.render(people, fmt)
    assert report_document_service.as_json(people)["sections"][0]["rows"][0]["month"] == "2026-11-01"
