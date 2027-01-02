from calendar import monthrange
from datetime import date
from typing import Any

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.services.timezone_service import today_in_zone as _today_in_zone
from app.models import (
    Invoice,
    LoginLog,
    Payment,
    SubscriptionInvoice,
)
from app.services.company_service import get_company_by_user_id
from app.services.expense_service import _expense_totals
from app.services.invoice_month import in_months
from app.services.rota_service import rota_summary
from app.services import subscription_invoice_service as sub_inv


def _month_start(d: date) -> date:
    return date(d.year, d.month, 1)


def _month_end(d: date) -> date:
    return date(d.year, d.month, monthrange(d.year, d.month)[1])


def _month_label(d: date) -> str:
    return d.strftime("%b %Y")


def monthly_trends(db: Session, user_id: int, months: int = 6) -> list[dict[str, Any]]:
    company = get_company_by_user_id(db, user_id)
    today = _today_in_zone()
    out = []
    for i in range(months - 1, -1, -1):
        m = today.month - i
        y = today.year
        while m <= 0:
            m += 12
            y -= 1
        start = date(y, m, 1)
        end = _month_end(start)
        # Money counts in the month the invoice is for, not the month it was paid.
        rev = (
            db.query(func.coalesce(func.sum(Payment.amount), 0))
            .join(Invoice, Invoice.id == Payment.invoice_id)
            .filter(
                Payment.company_id == company.id,
                Payment.deleted_at.is_(None),
                Invoice.deleted_at.is_(None),
                Invoice.status.notin_(("draft", "cancelled")),
                in_months(start, end),
            )
            .scalar()
        )
        exp = _expense_totals(db, company.id, start, end)["total_inc_vat"]
        hours = round(sum(r.total_hours for r in rota_summary(db, user_id, start, end)), 2)
        out.append({"label": _month_label(start), "revenue": round(float(rev or 0), 2), "expenses": exp, "staff_hours": hours})
    return out


def subscription_trend(db: Session, user_id: int, months: int = 6) -> list[dict[str, Any]]:
    company = get_company_by_user_id(db, user_id)
    today = _today_in_zone()
    out = []
    for i in range(months - 1, -1, -1):
        m = today.month - i
        y = today.year
        while m <= 0:
            m += 12
            y -= 1
        start = date(y, m, 1)
        end = _month_end(start)
        amt = (
            db.query(func.coalesce(func.sum(SubscriptionInvoice.total_amount), 0))
            .filter(
                SubscriptionInvoice.company_id == company.id,
                func.date(SubscriptionInvoice.created_at) >= start,
                func.date(SubscriptionInvoice.created_at) <= end,
            )
            .scalar()
        )
        cnt = (
            db.query(func.count(SubscriptionInvoice.id))
            .filter(
                SubscriptionInvoice.company_id == company.id,
                func.date(SubscriptionInvoice.created_at) >= start,
                func.date(SubscriptionInvoice.created_at) <= end,
            )
            .scalar()
        )
        out.append({"label": _month_label(start), "amount": round(float(amt or 0), 2), "invoices": int(cnt or 0)})
    return out


def subscription_summary(db: Session, user_id: int) -> dict[str, Any]:
    company = get_company_by_user_id(db, user_id)
    invoices = sub_inv.list_invoices(db, company.id)
    active = company.subscription_status in ("active", "paid", "trial")
    end = company.subscription_end
    days_left = None
    expiring = False
    if end:
        if hasattr(end, "date"):
            end_d = end.date()
        else:
            end_d = end
        days_left = (end_d - _today_in_zone()).days
        expiring = 0 <= days_left <= 30
    paid_total = sum(float(i.get("amount_paid") or 0) for i in invoices)
    outstanding = sum(
        max(0, float(i.get("total_amount") or 0) - float(i.get("amount_paid") or 0))
        for i in invoices
        if i.get("status") not in ("paid", "cancelled")
    )
    return {
        "subscription_tier": company.subscription_tier,
        "subscription_status": company.subscription_status,
        "billing_cycle": company.billing_cycle or "monthly",
        "subscription_end": end.isoformat() if end else None,
        "days_until_expiry": days_left,
        "is_active": active,
        "is_expiring": expiring,
        "invoice_count": len(invoices),
        "total_billed": round(sum(float(i.get("total_amount") or 0) for i in invoices), 2),
        "total_paid": round(paid_total, 2),
        "outstanding": round(outstanding, 2),
    }


def subscription_invoice_rows(db: Session, user_id: int, start_date: date, end_date: date) -> list[dict]:
    company = get_company_by_user_id(db, user_id)
    rows = sub_inv.list_invoices(db, company.id)
    out = []
    for r in rows:
        created = r.get("created_at")
        if created:
            cd = created.date() if hasattr(created, "date") else date.fromisoformat(str(created)[:10])
            if cd < start_date or cd > end_date:
                continue
        out.append(
            {
                "invoice_number": r.get("invoice_number"),
                "tier": r.get("subscription_tier"),
                "billing_cycle": r.get("billing_cycle"),
                "total": r.get("total_amount"),
                "amount_paid": r.get("amount_paid"),
                "status": r.get("status"),
                "due_date": str(r.get("due_date") or ""),
                "created_at": str(created)[:10] if created else "",
            }
        )
    return out


def login_report_rows(db: Session, user_id: int, start_date: date, end_date: date) -> list[dict]:
    company = get_company_by_user_id(db, user_id)
    rows = (
        db.query(LoginLog)
        .filter(
            LoginLog.company_id == company.id,
            func.date(LoginLog.login_at) >= start_date,
            func.date(LoginLog.login_at) <= end_date,
        )
        .order_by(LoginLog.id.desc())
        .limit(500)
        .all()
    )
    return [
        {
            "email": r.email or "",
            "full_name": r.full_name or "",
            "status": r.status,
            "ip_address": r.ip_address or "",
            "login_at": r.login_at.isoformat() if r.login_at else "",
        }
        for r in rows
    ]
