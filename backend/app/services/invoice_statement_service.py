from __future__ import annotations

import re
from datetime import date, datetime
from typing import Any, Optional

from fastapi import HTTPException
from sqlalchemy.orm import Session, joinedload

from app.models import Client, Invoice, Site
from app.services.company_service import get_company_by_user_id
from app.services.credit_note_service import ACTIVE_STATUSES
from app.services.invoice_ref import invoice_filename, invoice_label, invoice_no
from app.services.invoice_billto import _main_address_of, billing_party, saved_cc


def _as_date(v) -> Optional[date]:
    if v is None:
        return None
    if isinstance(v, datetime):
        return v.date()
    if isinstance(v, date):
        return v
    try:
        return date.fromisoformat(str(v)[:10])
    except ValueError:
        return None


def _invoice_date(inv: Invoice) -> date:
    return _as_date(inv.invoice_date) or _as_date(inv.created_at) or inv.period_start


def _invoice_matches_site(inv: Invoice, site_id: Optional[int]) -> bool:
    if not site_id:
        return True
    # Billed to the contractor, so it is not on the site's own account.
    if inv.billed_contractor_id:
        return False
    return any(line.site_id == site_id for line in (inv.lines or []))


def _invoice_amount_for_site(inv: Invoice, site_id: Optional[int]) -> float:
    total = float(inv.total or 0)
    if not site_id:
        return total
    lines = inv.lines or []
    site_lines = [ln for ln in lines if ln.site_id == site_id]
    if not site_lines:
        return 0.0
    inv_sub = round(float(inv.subtotal or 0), 2)
    site_sub = round(sum(float(ln.amount or 0) for ln in site_lines), 2)
    if inv_sub <= 0:
        return total
    return round(total * (site_sub / inv_sub), 2)


def _share_for_site(inv: Invoice, amount: float, site_id: Optional[int]) -> float:
    if not site_id:
        return float(amount or 0)
    inv_amt = float(inv.total or 0)
    site_amt = _invoice_amount_for_site(inv, site_id)
    if inv_amt <= 0:
        return 0.0
    return round(float(amount or 0) * (site_amt / inv_amt), 2)


def build_statement(
    db: Session,
    user_id: int,
    *,
    client_id: Optional[int],
    site_id: Optional[int],
    date_from: date,
    date_to: date,
    statement_type: str = "all",
) -> dict[str, Any]:
    if date_from > date_to:
        raise HTTPException(status_code=400, detail="From date cannot be after To date")
    if not client_id and not site_id:
        raise HTTPException(status_code=400, detail="Select a client or a site")
    kind = (statement_type or "all").strip().lower()
    if kind not in ("all", "outstanding"):
        raise HTTPException(status_code=400, detail="Type must be All or Outstanding")
    company = get_company_by_user_id(db, user_id)
    from app.models import User
    from app.services.portal_access import assert_site_visible, is_client_portal_user, is_portal_role

    user = db.query(User).filter(User.id == user_id).first()
    # Same fail-closed scoping as invoice list/get: a portal login only sees its own
    # client's statements, and staff portal has no billing documents.
    if user and is_portal_role(user):
        if not is_client_portal_user(user) or not user.client_id:
            raise HTTPException(status_code=404, detail="Client not found")
        if client_id is not None and int(client_id) != int(user.client_id):
            raise HTTPException(status_code=404, detail="Client not found")
        client_id = user.client_id
        if site_id is not None:
            assert_site_visible(db, user, site_id)

    site = None
    if site_id:
        site = db.query(Site).filter(Site.id == site_id, Site.company_id == company.id).first()
        if not site:
            raise HTTPException(status_code=404, detail="Site not found")
        if not client_id and site.client_id:
            client_id = site.client_id
    client = None
    if client_id:
        client = db.query(Client).filter(Client.id == client_id, Client.company_id == company.id).first()
        if not client:
            raise HTTPException(status_code=404, detail="Client not found")
        if site and site.client_id and site.client_id != client_id:
            raise HTTPException(status_code=400, detail="Site does not belong to the selected client")

    q = (
        db.query(Invoice)
        .options(
            joinedload(Invoice.lines),
            joinedload(Invoice.payments),
            joinedload(Invoice.credit_notes),
            joinedload(Invoice.client),
        )
        .filter(Invoice.company_id == company.id, Invoice.status != "cancelled")
    )
    if client_id:
        q = q.filter(Invoice.client_id == client_id)
    invoices = [inv for inv in q.all() if _invoice_matches_site(inv, site_id)]

    if kind == "outstanding":
        return _build_outstanding(
            company=company,
            client=client,
            site=site,
            invoices=invoices,
            site_id=site_id,
            date_from=date_from,
            date_to=date_to,
        )

    opening = 0.0
    invoiced = 0.0
    paid = 0.0
    credited = 0.0
    activities: list[dict[str, Any]] = []
    pre_period: list[Invoice] = []

    for inv in invoices:
        if (inv.status or "").strip().lower() == "draft":
            continue
        inv_date = _invoice_date(inv)
        amt = _invoice_amount_for_site(inv, site_id)
        if amt <= 0 and site_id:
            continue

        site_paid_before = 0.0
        site_credit_before = 0.0

        for p in inv.payments or []:
            if getattr(p, "deleted_at", None):
                continue
            p_date = _as_date(p.paid_at) or _as_date(p.created_at)
            p_amt = _share_for_site(inv, float(p.amount or 0), site_id)
            if not p_date or p_amt == 0:
                continue
            if p_date < date_from:
                site_paid_before += p_amt
            elif date_from <= p_date <= date_to:
                paid += p_amt
                activities.append(
                    {
                        "date": p_date.isoformat(),
                        "kind": "payment",
                        "item": f"Payment for {invoice_no(inv)}",
                        "invoice_id": inv.id,
                        "amount": -round(p_amt, 2),
                        "method": p.method,
                    }
                )

        for cn in inv.credit_notes or []:
            if getattr(cn, "deleted_at", None):
                continue
            if cn.status not in ACTIVE_STATUSES:
                continue
            if site_id and cn.site_id and cn.site_id != site_id:
                continue
            c_date = _as_date(cn.credit_date) or _as_date(cn.created_at)
            if cn.site_id:
                c_amt = float(cn.total or 0)
            else:
                c_amt = _share_for_site(inv, float(cn.total or 0), site_id)
            if not c_date or c_amt == 0:
                continue
            if c_date < date_from:
                site_credit_before += c_amt
            elif date_from <= c_date <= date_to:
                credited += c_amt
                activities.append(
                    {
                        "date": c_date.isoformat(),
                        "kind": "credit",
                        "item": f"Credit note {cn.number} for {invoice_label(inv)}",
                        "invoice_id": inv.id,
                        "amount": -round(c_amt, 2),
                        "method": cn.reason,
                    }
                )

        if inv_date < date_from:
            opening += amt - site_paid_before - site_credit_before
            pre_period.append(inv)
        elif date_from <= inv_date <= date_to:
            invoiced += amt
            due = inv.due_date.isoformat() if inv.due_date else None
            activities.append(
                {
                    "date": inv_date.isoformat(),
                    "kind": "invoice",
                    "item": invoice_label(inv),
                    "invoice_id": inv.id,
                    "due_date": due,
                    "period_start": inv.period_start.isoformat() if inv.period_start else None,
                    "period_end": inv.period_end.isoformat() if inv.period_end else None,
                    "billing_month": inv.billing_month.isoformat() if inv.billing_month else None,
                    "amount": round(amt, 2),
                    "status": inv.status,
                }
            )

    opening = round(opening, 2)
    invoiced = round(invoiced, 2)
    paid = round(paid, 2)
    credited = round(credited, 2)
    closing = round(opening + invoiced - paid - credited, 2)

    kind_order = {"payment": 0, "credit": 1, "invoice": 2}
    activities.sort(key=lambda a: (a["date"], kind_order.get(a["kind"], 9), a.get("invoice_id") or 0))

    balance = opening
    lines: list[dict[str, Any]] = [
        {
            "date": date_from.isoformat(),
            "kind": "opening",
            "item": "Opening balance",
            "amount": opening,
            "balance": opening,
        }
    ]
    for act in activities:
        balance = round(balance + float(act["amount"]), 2)
        lines.append({**act, "balance": balance})
    _annotate_status(lines, invoices, site_id, date_to, pre_period, opening)
    lines.append(
        {
            "date": date_to.isoformat(),
            "kind": "closing",
            "item": "Closing balance",
            "amount": closing,
            "balance": closing,
        }
    )

    return _statement_payload(
        company=company,
        client=client,
        site=site,
        date_from=date_from,
        date_to=date_to,
        opening=opening,
        invoiced=invoiced,
        credited=credited,
        paid=paid,
        closing=closing,
        lines=lines,
        statement_type="all",
        invoices=invoices,
        site_id=site_id,
    )


def _invoice_outstanding_as_of(inv: Invoice, site_id: Optional[int], as_of: date) -> float:
    amt = _invoice_amount_for_site(inv, site_id)
    if amt <= 0:
        return 0.0
    paid = 0.0
    credited = 0.0
    for p in inv.payments or []:
        if getattr(p, "deleted_at", None):
            continue
        p_date = _as_date(p.paid_at) or _as_date(p.created_at)
        if not p_date or p_date > as_of:
            continue
        paid += _share_for_site(inv, float(p.amount or 0), site_id)
    for cn in inv.credit_notes or []:
        if getattr(cn, "deleted_at", None):
            continue
        if cn.status not in ACTIVE_STATUSES:
            continue
        if site_id and cn.site_id and cn.site_id != site_id:
            continue
        c_date = _as_date(cn.credit_date) or _as_date(cn.created_at)
        if not c_date or c_date > as_of:
            continue
        if cn.site_id:
            credited += float(cn.total or 0)
        else:
            credited += _share_for_site(inv, float(cn.total or 0), site_id)
    return round(max(0.0, amt - paid - credited), 2)


def _settlement(inv: Invoice, site_id: Optional[int], as_of: date) -> tuple[float, Optional[date]]:
    """What is still owed on an invoice at ``as_of``, and the date of the last payment
    or credit note on it up to then (the day it was paid off, once it is)."""
    last: Optional[date] = None
    for p in inv.payments or []:
        if getattr(p, "deleted_at", None):
            continue
        p_date = _as_date(p.paid_at) or _as_date(p.created_at)
        if p_date and p_date <= as_of and float(p.amount or 0) and (last is None or p_date > last):
            last = p_date
    for cn in inv.credit_notes or []:
        if getattr(cn, "deleted_at", None) or cn.status not in ACTIVE_STATUSES:
            continue
        if site_id and cn.site_id and cn.site_id != site_id:
            continue
        c_date = _as_date(cn.credit_date) or _as_date(cn.created_at)
        if c_date and c_date <= as_of and float(cn.total or 0) and (last is None or c_date > last):
            last = c_date
    return _invoice_outstanding_as_of(inv, site_id, as_of), last


def _pay_status(amount: float, outstanding: float, due: Optional[date], as_of: date) -> tuple[str, int]:
    """(status, days overdue): paid, part_paid, overdue or due, as at ``as_of``."""
    if amount <= 0 or outstanding <= 0:
        return "paid", 0
    if due and due < as_of:
        return "overdue", (as_of - due).days
    return ("part_paid" if outstanding < amount else "due"), 0


def _annotate_status(lines, invoices, site_id, as_of: date, pre_period, opening: float) -> None:
    """Add payment status, payment-made date and days overdue to statement lines."""
    by_id = {inv.id: inv for inv in invoices}
    for ln in lines:
        kind = ln.get("kind")
        if kind in ("payment", "credit"):
            ln["pay_status"] = "paid" if kind == "payment" else "credited"
            ln["paid_date"] = ln["date"]
        elif kind == "invoice":
            inv = by_id.get(ln.get("invoice_id"))
            if inv is None:
                continue
            amount = _invoice_amount_for_site(inv, site_id)
            outstanding, last = _settlement(inv, site_id, as_of)
            status, days = _pay_status(amount, outstanding, _as_date(ln.get("due_date")), as_of)
            ln["pay_status"] = status
            ln["overdue_days"] = days
            ln["outstanding"] = outstanding
            ln["paid_date"] = last.isoformat() if last and status != "due" else None
        elif kind == "opening" and opening > 0:
            outstanding = 0.0
            last: Optional[date] = None
            overdue_days = 0
            for inv in pre_period:
                o, d = _settlement(inv, site_id, as_of)
                outstanding += o
                if d and (last is None or d > last):
                    last = d
                due = _as_date(inv.due_date)
                if o > 0 and due and due < as_of:
                    overdue_days = max(overdue_days, (as_of - due).days)
            outstanding = round(outstanding, 2)
            if outstanding <= 0:
                ln["pay_status"] = "paid"
            elif overdue_days:
                ln["pay_status"] = "overdue"
                ln["overdue_days"] = overdue_days
            else:
                ln["pay_status"] = "part_paid" if outstanding < opening else "due"
            ln["outstanding"] = outstanding
            ln["paid_date"] = last.isoformat() if last and ln["pay_status"] != "due" else None


def _overdue_summary(invoices, site_id, as_of: date) -> dict[str, Any]:
    """Overdue and unpaid invoices at ``as_of``, whether issued before or during the period."""
    overdue_total = 0.0
    overdue_count = 0
    unpaid: list[dict[str, Any]] = []
    for inv in invoices or ():
        if (inv.status or "").strip().lower() == "draft" or _invoice_date(inv) > as_of:
            continue
        outstanding = _invoice_outstanding_as_of(inv, site_id, as_of)
        if outstanding <= 0:
            continue
        due = _as_date(inv.due_date)
        is_overdue = bool(due and due < as_of)
        if is_overdue:
            overdue_total += outstanding
            overdue_count += 1
        unpaid.append(
            {
                "invoice_id": inv.id,
                "number": invoice_no(inv),
                "outstanding": outstanding,
                "overdue": is_overdue,
                "_sort": (_invoice_date(inv), inv.id),
            }
        )
    unpaid.sort(key=lambda u: u.pop("_sort"))
    return {
        "overdue_total": round(overdue_total, 2),
        "overdue_count": overdue_count,
        "unpaid_total": round(sum(u["outstanding"] for u in unpaid), 2),
        "unpaid_invoices": unpaid,
    }


def _build_outstanding(*, company, client, site, invoices, site_id, date_from, date_to) -> dict[str, Any]:
    rows = []
    for inv in invoices:
        if inv.status == "draft":
            continue
        inv_date = _invoice_date(inv)
        if inv_date > date_to:
            continue
        if inv_date < date_from:
            # Pre-period invoices still outstanding as of date_to are included
            pass
        bal = _invoice_outstanding_as_of(inv, site_id, date_to)
        if bal <= 0:
            continue
        if inv_date < date_from:
            # only show if still outstanding; treat as opening-period debt
            item_date = date_from
        else:
            item_date = inv_date
        due = inv.due_date.isoformat() if inv.due_date else None
        rows.append(
            {
                "date": item_date.isoformat(),
                "kind": "invoice",
                "item": f"{invoice_label(inv)} (outstanding)",
                "invoice_id": inv.id,
                "due_date": due,
                "period_start": inv.period_start.isoformat() if inv.period_start else None,
                "period_end": inv.period_end.isoformat() if inv.period_end else None,
                "billing_month": inv.billing_month.isoformat() if inv.billing_month else None,
                "amount": bal,
                "status": inv.status,
                "balance": 0.0,
            }
        )
    rows.sort(key=lambda a: (a["date"], a.get("invoice_id") or 0))
    total = round(sum(float(r["amount"]) for r in rows), 2)
    balance = 0.0
    lines: list[dict[str, Any]] = [
        {
            "date": date_from.isoformat(),
            "kind": "opening",
            "item": "Opening balance",
            "amount": 0.0,
            "balance": 0.0,
        }
    ]
    for r in rows:
        balance = round(balance + float(r["amount"]), 2)
        lines.append({**r, "balance": balance})
    _annotate_status(lines, invoices, site_id, date_to, [], 0.0)
    lines.append(
        {
            "date": date_to.isoformat(),
            "kind": "closing",
            "item": "Total outstanding",
            "amount": total,
            "balance": total,
        }
    )
    return _statement_payload(
        company=company,
        client=client,
        site=site,
        date_from=date_from,
        date_to=date_to,
        opening=0.0,
        invoiced=total,
        credited=0.0,
        paid=0.0,
        closing=total,
        lines=lines,
        statement_type="outstanding",
        invoices=invoices,
        site_id=site_id,
    )


def statement_filename(client, site, date_from: date, date_to: date, statement_type: str = "all") -> str:
    """"Statement-SPARK-BY-HILTON-LONDON-01-Dec-2026-to-28-Dec-2026.pdf", named after the site or client."""
    party = site or client
    who = re.sub(r"[^A-Za-z0-9]+", "-", (getattr(party, "name", None) or ""))[:80].strip("-")
    prefix = "Outstanding-Statement" if statement_type == "outstanding" else "Statement"
    parts = [prefix, who, date_from.strftime("%d-%b-%Y"), "to", date_to.strftime("%d-%b-%Y")]
    return "-".join(p for p in parts if p) + ".pdf"


def _statement_payload(
    *,
    company,
    client,
    site,
    date_from,
    date_to,
    opening,
    invoiced,
    credited,
    paid,
    closing,
    lines,
    statement_type,
    invoices=(),
    site_id=None,
) -> dict[str, Any]:
    from app.services.company_profile_service import company_logo_url
    from app.services.invoice_pdf import company_full_address

    return {
        "company": {
            "id": company.id,
            "name": company.name,
            "email": company.email,
            "phone": company.phone,
            # Already one part per line (first line ... country).
            "address": company_full_address(company) or None,
            "town_city": None,
            "postcode": None,
            "logo_url": company_logo_url(company),
            "logo_path": getattr(company, "logo_path", None),
        },
        # Statements go to the registered company and billing address, like invoices.
        "client": {
            "id": client.id if client else None,
            "name": billing_party(client, site)["name"] if (client or site) else "—",
            "contact_name": client.contact_person if client else None,
            # billing_party already folds town, county and postcode into the address,
            # one per line.
            "address": billing_party(client, site)["address"] or None,
            "town_city": None,
            "postcode": None,
            # Where the Send dialog addresses it, like an invoice: the client, else the site.
            "email": (client.email if client else None) or (site.contact_email if site else None) or None,
            "default_cc": saved_cc(client, site),
        },
        "site": (
            {"id": site.id, "name": site.name, "address": _main_address_of(site) or None}
            if site
            else None
        ),
        "date_from": date_from.isoformat(),
        "date_to": date_to.isoformat(),
        "currency": "GBP",
        "statement_type": statement_type,
        "filename": statement_filename(client, site, date_from, date_to, statement_type),
        "summary": {
            "opening_balance": opening,
            "invoiced": invoiced,
            "credit_balance": credited,
            "paid": paid,
            "refunded": 0.0,
            "closing_balance": closing,
            "total_outstanding": closing,
            **_overdue_summary(invoices, site_id, date_to),
        },
        "as_of": date_to.isoformat(),
        "lines": lines,
    }
