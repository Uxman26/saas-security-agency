from datetime import date
from typing import Any, Optional

from sqlalchemy import and_, func
from sqlalchemy.orm import Session, joinedload

from app.models import Invoice, InvoiceLine, Payment, Site, User, SmsLog, EmailLog
from app.services.company_service import get_company_by_user_id
from app.services.expense_service import _expense_totals, _invoice_vat_total
from app.services.invoice_payment_service import (
    batch_invoice_settlements,
    invoice_balance_due,
)
from app.services.invoice_billto import billing_party
from app.services.invoice_month import in_months, invoice_month
from app.services.invoice_ref import invoice_no
from app.services.rota_service import rota_summary
from app.services import reports_extended_service


def reports_hub(db: Session, user_id: int, start_date: date, end_date: date) -> dict[str, Any]:
    company = get_company_by_user_id(db, user_id)
    revenue_val = (
        db.query(func.coalesce(func.sum(Payment.amount), 0))
        .filter(
            Payment.company_id == company.id,
            Payment.deleted_at.is_(None),
            func.date(Payment.paid_at) >= start_date,
            func.date(Payment.paid_at) <= end_date,
        )
        .scalar()
    )
    revenue = round(float(revenue_val or 0), 2)
    open_invoices = (
        db.query(Invoice)
        .filter(
            Invoice.company_id == company.id,
            Invoice.status.notin_(("paid", "cancelled", "draft")),
        )
        .all()
    )
    settlements = batch_invoice_settlements(db, [inv.id for inv in open_invoices])
    outstanding = 0.0
    for inv in open_invoices:
        paid, credited = settlements.get(inv.id, (0.0, 0.0))
        outstanding += invoice_balance_due(db, inv, paid=paid, credited=credited)
    expense_totals = _expense_totals(db, company.id, start_date, end_date)
    invoice_vat = _invoice_vat_total(db, company.id, start_date, end_date)
    expense_vat = expense_totals["total_vat"]
    staff_hours = round(sum(r.total_hours for r in rota_summary(db, user_id, start_date, end_date)), 2)
    active_users = db.query(func.count(User.id)).filter(User.company_id == company.id, User.is_active == True).scalar()
    sms_count = db.query(func.count(SmsLog.id)).filter(SmsLog.company_id == company.id).scalar()
    email_count = db.query(func.count(EmailLog.id)).filter(EmailLog.company_id == company.id).scalar()
    return {
        "period_start": start_date,
        "period_end": end_date,
        "total_revenue": revenue,
        "outstanding_invoices": round(outstanding, 2),
        "total_expenses": expense_totals["total_inc_vat"],
        "expense_vat": expense_vat,
        "invoice_vat": invoice_vat,
        "net_vat": round(invoice_vat - expense_vat, 2),
        "active_users": int(active_users or 0),
        "staff_hours": staff_hours,
        "sms_usage": int(sms_count or 0),
        "email_usage": int(email_count or 0),
        "monthly_trends": reports_extended_service.monthly_trends(db, user_id),
        "subscription_trend": reports_extended_service.subscription_trend(db, user_id),
    }


# Not money anyone owes: a draft has not been issued and a cancelled invoice is void.
UNISSUED_STATUSES = ("draft", "cancelled")


def _invoice_sites(db: Session, invoices: list[Invoice]) -> tuple[dict[int, Site], dict[int, str]]:
    """The sites invoices were raised for, by site id, and each invoice's line sites."""
    ids = [inv.id for inv in invoices]
    if not ids:
        return {}, {}
    billed_ids = {inv.billed_site_id for inv in invoices if inv.billed_site_id}
    billed = {s.id: s for s in db.query(Site).filter(Site.id.in_(billed_ids))} if billed_ids else {}
    from_lines: dict[int, list[str]] = {}
    for iid, name in (
        db.query(InvoiceLine.invoice_id, Site.name)
        .join(Site, Site.id == InvoiceLine.site_id)
        .filter(InvoiceLine.invoice_id.in_(ids))
        .distinct()
        .order_by(Site.name)
    ):
        from_lines.setdefault(iid, []).append(name)
    return billed, {iid: ", ".join(names) for iid, names in from_lines.items()}


INVOICE_DATE_BASES = {
    "due": "Due date",
    "invoiced": "Invoice date",
    "service": "Service period end",
    "month": "Invoice month",
}


def financial_invoice_rows(
    db: Session, user_id: int, start_date: date, end_date: date, date_by: str = "service"
) -> list[dict]:
    """Invoices whose ``date_by`` date falls in the period. "due" matches the Invoices page.

    "month" is the month the work belongs to, and covers every month the period touches.
    """
    company = get_company_by_user_id(db, user_id)
    day = {
        "due": Invoice.due_date,
        "invoiced": func.coalesce(Invoice.invoice_date, func.date(Invoice.created_at)),
    }.get(date_by, Invoice.period_end)
    rows = (
        db.query(Invoice)
        .options(joinedload(Invoice.client), joinedload(Invoice.billed_contractor))
        .filter(
            Invoice.company_id == company.id,
            Invoice.deleted_at.is_(None),
            in_months(start_date, end_date) if date_by == "month" else and_(day >= start_date, day <= end_date),
        )
        .order_by(Invoice.id.desc())
        .all()
    )
    settlements = batch_invoice_settlements(db, [inv.id for inv in rows])
    billed_sites, line_sites = _invoice_sites(db, rows)
    out = []
    for inv in rows:
        paid, credited = settlements.get(inv.id, (0.0, 0.0))
        site = billed_sites.get(inv.billed_site_id)
        issued = (inv.status or "").strip().lower() not in UNISSUED_STATUSES
        out.append(
            {
                "invoice_id": inv.id,
                "invoice_number": invoice_no(inv),
                "client_id": inv.client_id,
                "billed_to": billing_party(inv.client, site, inv.billed_contractor)["name"],
                "site": site.name if site else line_sites.get(inv.id, ""),
                "invoice_month": invoice_month(inv).isoformat(),
                "sent_at": inv.sent_at.isoformat() if inv.sent_at else "",
                "invoice_date": inv.invoice_date.isoformat() if inv.invoice_date else "",
                "period_start": inv.period_start.isoformat() if inv.period_start else "",
                "period_end": inv.period_end.isoformat(),
                "currency": inv.currency or "GBP",
                "subtotal": round(float(inv.subtotal or 0), 2),
                "tax_amount": round(float(inv.tax_amount or 0), 2),
                "total": round(float(inv.total or 0), 2),
                "amount_paid": paid,
                "credit_applied": credited,
                "balance": invoice_balance_due(db, inv, paid=paid, credited=credited) if issued else 0.0,
                "issued": issued,
                "status": inv.status,
                "due_date": inv.due_date.isoformat() if inv.due_date else "",
            }
        )
    return out
