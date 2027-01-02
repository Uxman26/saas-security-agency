"""Everything that belongs to a month, whenever it was invoiced, paid or processed.

November's figures are November's shifts, the invoices raised for November (even those
issued in December), every payment made against them (even in January), the pay earned on
November's shifts and the expenses dated in November.
"""
from __future__ import annotations

from datetime import date

from sqlalchemy.orm import Session

from app.models import Expense, Payment
from app.services import reports_hub_service
from app.services.company_service import get_company_by_user_id
from app.services.invoice_month import month_end, month_start, months_between
from app.services.payroll_service import preview_pay
from app.services.rota_service import list_rota_details
from app.services.shift_hours_breakdown import ContractorNames, grouped, shift_facts, totals

MONEY_KEYS = ("total", "amount_paid", "credit_applied", "balance")
COST_KEYS = ("staff_pay", "expenses_ex_vat", "expenses_vat", "expenses_total", "total_cost")


def _sum(rows: list[dict], key: str) -> float:
    return round(sum(float(r.get(key) or 0) for r in rows), 2)


def month_overview(db: Session, user_id: int, start: date, end: date) -> dict:
    """Figures for every whole month from ``start``'s to ``end``'s."""
    start, end = month_start(start), month_end(end)
    company = get_company_by_user_id(db, user_id)
    months = [m.isoformat() for m in months_between(start, end)]

    facts = shift_facts(list_rota_details(db, user_id, start, end), ContractorNames(db, company.id))
    worked = {r["month"]: r for r in grouped(facts, "month")}
    hours = [worked.get(m) or {"month": m, **totals([])} for m in months]

    invoices = reports_hub_service.financial_invoice_rows(db, user_id, start, end, "month")
    issued = {r["invoice_id"]: r for r in invoices if r["issued"]}
    payments = []
    for p in (
        db.query(Payment)
        .filter(Payment.company_id == company.id, Payment.deleted_at.is_(None), Payment.invoice_id.in_(issued))
        .order_by(Payment.paid_at, Payment.id)
        if issued
        else ()
    ):
        inv = issued[p.invoice_id]
        paid_on = p.paid_at.date().isoformat() if p.paid_at else ""
        inv["last_paid"] = paid_on
        payments.append(
            {
                "paid_on": paid_on,
                "invoice_id": p.invoice_id,
                "invoice_number": inv["invoice_number"],
                "billed_to": inv["billed_to"],
                "invoice_month": inv["invoice_month"],
                "method": p.method or "",
                "amount": round(float(p.amount or 0), 2),
                "currency": inv["currency"],
            }
        )
    invoices.sort(key=lambda r: (r["invoice_month"], r["invoice_date"], r["invoice_id"]))

    # A line per month and currency: pounds and euros never share a total.
    money = []
    for m in months:
        mine = [r for r in issued.values() if r["invoice_month"] == m]
        for currency in sorted({r["currency"] for r in mine}) or ["GBP"]:
            rows = [r for r in mine if r["currency"] == currency]
            money.append(
                {
                    "month": m,
                    "currency": currency,
                    "invoices": len(rows),
                    "invoices_sent": sum(1 for r in rows if r["sent_at"]),
                    **{k: _sum(rows, k) for k in MONEY_KEYS},
                }
            )

    pay: dict[str, float] = {}
    for s in preview_pay(db, user_id, None, start, end).shifts:
        key = month_start(s.date).isoformat()
        pay[key] = pay.get(key, 0.0) + float(s.amount or 0)
    categories: dict[tuple[str, str], dict] = {}
    for e in db.query(Expense).filter(
        Expense.company_id == company.id,
        Expense.deleted_at.is_(None),
        Expense.expense_date >= start,
        Expense.expense_date <= end,
        Expense.payment_status != "cancelled",
    ):
        key = (month_start(e.expense_date).isoformat(), e.category or "other")
        row = categories.setdefault(
            key,
            {"month": key[0], "category": key[1], "entries": 0, "expenses_ex_vat": 0.0, "expenses_vat": 0.0, "expenses_total": 0.0},
        )
        row["entries"] += 1
        row["expenses_ex_vat"] += float(e.amount_ex_vat or 0)
        row["expenses_vat"] += float(e.vat_amount or 0)
        row["expenses_total"] += float(e.total_amount or 0)
    expenses = [categories[k] for k in sorted(categories)]
    costs = []
    for m in months:
        mine = [r for r in expenses if r["month"] == m]
        row = {"month": m, "staff_pay": round(pay.get(m, 0.0), 2)}
        row |= {k: _sum(mine, k) for k in ("expenses_ex_vat", "expenses_vat", "expenses_total")}
        row["total_cost"] = round(row["staff_pay"] + row["expenses_total"], 2)
        costs.append(row)

    return {
        "start": start,
        "end": end,
        "facts": facts,
        "hours": hours,
        "money": money,
        "costs": costs,
        "expenses": expenses,
        "payments": payments,
        "invoices": invoices,
        "currencies": sorted({r["currency"] for r in issued.values()}) or ["GBP"],
    }
