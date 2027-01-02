"""The month an invoice's work belongs to, kept apart from when it was raised or paid.

Work done in November is often invoiced in December and paid in January. The month is
chosen on the invoice (``Invoice.billing_month``, stored as the 1st); invoices where nobody
chose one belong to the month their service period ends in.
"""
from __future__ import annotations

from calendar import monthrange
from datetime import date
from typing import Any, Iterator, Optional

from fastapi import HTTPException
from sqlalchemy import and_, or_

from app.models import Invoice


def month_start(d: date) -> date:
    return d.replace(day=1)


def month_end(d: date) -> date:
    return d.replace(day=monthrange(d.year, d.month)[1])


def add_months(d: date, n: int) -> date:
    """The 1st of the month ``n`` months from ``d``'s."""
    i = d.year * 12 + d.month - 1 + n
    return date(i // 12, i % 12 + 1, 1)


def months_between(start: date, end: date) -> Iterator[date]:
    m = month_start(start)
    while m <= end:
        yield m
        m = add_months(m, 1)


def month_label(d: Optional[date]) -> str:
    return d.strftime("%B %Y") if d else ""


def parse_month(value: Any) -> Any:
    """"2026-11" or any date in the month, as the 1st. Other values are left for pydantic to refuse."""
    if isinstance(value, str):
        value = value.strip()
        if not value:
            return None
        try:
            value = date.fromisoformat(f"{value}-01" if len(value) == 7 else value[:10])
        except ValueError:
            return value
    return month_start(value) if isinstance(value, date) else value


def month_param(value: Optional[str]) -> Optional[date]:
    """A month in a query string; 422 when it is not one."""
    month = parse_month(value)
    if month is not None and not isinstance(month, date):
        raise HTTPException(status_code=422, detail="Month must look like 2026-11")
    return month


def invoice_month(inv: Invoice) -> Optional[date]:
    chosen = getattr(inv, "billing_month", None) or inv.period_end or inv.period_start
    return month_start(chosen) if chosen else None


def in_months(start: date, end: date):
    """SQL condition: the invoice belongs to a month from ``start``'s to ``end``'s."""
    first, last = month_start(start), month_end(end)
    return or_(
        and_(Invoice.billing_month.isnot(None), Invoice.billing_month >= first, Invoice.billing_month <= last),
        and_(Invoice.billing_month.is_(None), Invoice.period_end >= first, Invoice.period_end <= last),
    )


def shifted_month(inv: Invoice, old_end: Optional[date], new_end: Optional[date]) -> Optional[date]:
    """A chosen month after the service period moves, the same number of months from it.

    Re-generating a November invoice for December makes it a December invoice, while one
    set to the month before its period stays one month before.
    """
    if not inv.billing_month or not old_end or not new_end:
        return inv.billing_month
    moved = (new_end.year - old_end.year) * 12 + new_end.month - old_end.month
    return add_months(inv.billing_month, moved)
