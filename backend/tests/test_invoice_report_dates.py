"""The invoice report can pick invoices by due, invoice or service date, and skips deleted ones."""
import uuid
from datetime import date, datetime, timezone

from app.database import SessionLocal
from app.main import app  # noqa: F401  creates the schema
from app.models import Client, Company, Invoice, User
from app.services import invoice_service, report_document_service, report_export_service
from app.services.reports_hub_service import financial_invoice_rows

NOV, DEC, JAN = date(2026, 11, 30), date(2026, 12, 15), date(2027, 1, 9)
START, END = date(2026, 12, 1), date(2026, 12, 31)


def test_date_basis_and_deleted():
    db = SessionLocal()
    user = User(email=f"{uuid.uuid4().hex}@example.com", full_name="A", password_hash="x", role="admin", is_active=True)
    db.add(user)
    db.flush()
    company = Company(name="Test & Co", admin_id=user.id, subscription_status="active", registration_number="123")
    db.add(company)
    db.flush()
    user.company_id = company.id
    client = Client(company_id=company.id, name="Client")
    db.add(client)
    db.flush()
    for total, service, issued, due, gone in [
        (1, NOV, NOV, DEC, False), (2, DEC, DEC, JAN, False), (4, DEC, DEC, DEC, False), (8, DEC, DEC, DEC, True),
    ]:
        db.add(Invoice(company_id=company.id, client_id=client.id, status="sent", total=total, period_start=service,
                       period_end=service, invoice_date=issued, due_date=due,
                       deleted_at=datetime.now(timezone.utc) if gone else None))
    db.commit()

    def total(by):
        return sum(r["total"] for r in financial_invoice_rows(db, user.id, START, END, by))

    assert (total("due"), total("service"), total("invoiced")) == (5, 6, 6)
    page = invoice_service.get_invoices(db, user.id, due_from=START, due_to=END)
    assert sum(i.total for i in page) == total("due")

    doc = report_document_service.build(db, user.id, "invoices", START, END, date_by="due")
    assert ("Invoices by", "Due date") in doc.filters
    assert "Company no. 123" in doc.contact
    assert report_export_service.render(doc, "pdf").startswith(b"%PDF")
    db.close()
