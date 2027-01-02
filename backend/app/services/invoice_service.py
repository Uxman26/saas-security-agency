import json
from datetime import date, datetime, timedelta, timezone
from sqlalchemy import func
from sqlalchemy.orm import Session, joinedload, noload
from fastapi import HTTPException
from typing import List, Optional, Any, Dict
from app.services.timezone_service import today_in_zone as _today_in_zone
from app.authz import assert_owned_by_company
from app.models import Allowance, AuditLog, Client, ClientBankAccount, CompanyBankAccount, Contractor, CreditNote, Guard, Invoice, InvoiceLine, Payment, RotaPlan, Site, User
from app.services.invoice_currency import normalize_invoice_currency
from app.services.invoice_month import in_months, shifted_month
from app.services.invoice_payment_service import invoice_amount_paid
from app.schemas import InvoiceCreate, InvoiceLineBase, InvoiceUpdate, InvoiceLineUpdate
from app.services.company_service import get_company_by_user_id
from app.services.early_finish_hours import agreed_early_finish_hours, agreed_hours_apply
from app.services.rate_service import resolve_billing_rate
from app.services.special_day_service import special_date_set
from app.services.rota_service import calc_shift_hours, normalize_shift_type
from app.services.attendance_service import CANCELLED_PAID, CANCELLED_UNPAID, LAST_MIN_COVER, _company_zone
from app.services.work_filters import _as_uuid, contractor_site_ids, resolve_work_scope
from app.services.recycle_bin import archive as _bin_archive
from app.services.invoice_ref import invoice_filename, invoice_label, invoice_no


DEFAULT_INVOICE_VAT_RATE = 20.0


def _increment_number(num: str) -> Optional[str]:
    """XAEL007 -> XAEL008, X-SAE-L-001 -> X-SAE-L-002, INV-9 -> INV-10: the last run of
    digits goes up by one and keeps its zero padding. None when there are no digits."""
    import re

    m = re.search(r"(\d+)(\D*)$", num)
    if not m:
        return None
    digits = m.group(1)
    bumped = str(int(digits) + 1).zfill(len(digits))
    return num[: m.start(1)] + bumped + m.group(2)


def next_invoice_number(
    db: Session, company_id: int, client_id: Optional[int] = None, site_id: Optional[int] = None,
    contractor_id: Any = None,
) -> tuple[Optional[str], Optional[str]]:
    """(next, last) for a client's sequence, or a site's when billing a site.

    Each client and each separately billed site has its own sequence, continued from the
    most recent numbered invoice raised for it. The next number skips any already taken.
    """
    from sqlalchemy import func as _f

    q = db.query(Invoice.invoice_number).filter(
        Invoice.company_id == company_id,
        Invoice.deleted_at.is_(None),
        Invoice.invoice_number.isnot(None),
        Invoice.invoice_number != "",
    )
    if contractor_id:
        q = q.filter(Invoice.billed_contractor_id == contractor_id)
    elif site_id:
        q = q.filter(Invoice.billed_site_id == site_id)
    elif client_id:
        q = q.filter(Invoice.client_id == client_id, Invoice.billed_site_id.is_(None))
    else:
        return None, None
    row = q.order_by(Invoice.created_at.desc(), Invoice.id.desc()).first()
    if not row:
        return None, None
    last = row[0]
    taken = {
        (n or "").lower()
        for (n,) in db.query(Invoice.invoice_number).filter(
            Invoice.company_id == company_id, Invoice.deleted_at.is_(None), Invoice.invoice_number.isnot(None)
        )
    }
    nxt = _increment_number(last)
    guard = 0
    while nxt and nxt.lower() in taken and guard < 1000:
        nxt = _increment_number(nxt)
        guard += 1
    return nxt, last


def last_bank_choice(
    db: Session, company_id: int, client_id: Optional[int] = None, site_id: Optional[int] = None,
    contractor_id: Any = None,
) -> Optional[str]:
    """The bank account on this client's (or billed site's) most recent invoice, in the
    form the invoice form's picker uses: "cl:<id>" for a client account, "co:<id>" for a
    company account. None when there is no earlier invoice, or its account no longer
    exists, so the form falls back to the default account.

    Invoices store a copy of the company account's details rather than its id, so the
    company account is found again by its account number and sort code.
    """
    from app.models import CompanyBankAccount

    q = db.query(Invoice).filter(Invoice.company_id == company_id, Invoice.deleted_at.is_(None))
    if contractor_id:
        q = q.filter(Invoice.billed_contractor_id == contractor_id)
    elif site_id:
        q = q.filter(Invoice.billed_site_id == site_id)
    elif client_id:
        q = q.filter(Invoice.client_id == client_id, Invoice.billed_site_id.is_(None))
    else:
        return None
    inv = q.order_by(Invoice.created_at.desc(), Invoice.id.desc()).first()
    if inv is None:
        return None
    if inv.client_bank_account_id:
        return f"cl:{inv.client_bank_account_id}"

    def _norm(v: Optional[str]) -> str:
        return "".join(ch for ch in (v or "") if ch.isalnum()).lower()

    number, sort = _norm(inv.payee_account_number), _norm(inv.payee_sort_code)
    iban = _norm(inv.payee_iban)
    if not number and not iban:
        return None
    for acc in db.query(CompanyBankAccount).filter(CompanyBankAccount.company_id == company_id).all():
        if number and _norm(acc.account_number) == number and (not sort or _norm(acc.sort_code) == sort):
            return f"co:{acc.id}"
        if iban and _norm(acc.iban) == iban:
            return f"co:{acc.id}"
    return None


def clean_invoice_number(
    db: Session, company_id: int, raw: Optional[str], exclude_id: Optional[int] = None
) -> Optional[str]:
    """A manually entered invoice number: trimmed, blank means none (shown as #id).
    It must not repeat another live invoice of the same company."""
    num = (raw or "").strip()
    if not num:
        return None
    if len(num) > 50:
        raise HTTPException(status_code=400, detail="Invoice number must be 50 characters or fewer")
    q = db.query(Invoice.id).filter(
        Invoice.company_id == company_id,
        Invoice.deleted_at.is_(None),
        Invoice.invoice_number.isnot(None),
    )
    if exclude_id is not None:
        q = q.filter(Invoice.id != exclude_id)
    from sqlalchemy import func as _f

    if q.filter(_f.lower(Invoice.invoice_number) == num.lower()).first():
        raise HTTPException(status_code=400, detail=f"Invoice number {num} is already used by another invoice")
    return num


def default_invoice_notes(invoice_date, due) -> str:
    """Standard payment terms printed in an invoice's Notes."""
    lines = []
    if due and invoice_date:
        term_days = (due - invoice_date).days
        lines.append(
            f"Payment is due within {term_days} day{'' if term_days == 1 else 's'} of the invoice date."
            if term_days > 0
            else "Payment is due on receipt."
            if term_days == 0
            else f"Payment is due by {due:%d/%m/%Y}."
        )
    elif due:
        lines.append(f"Payment is due by {due:%d/%m/%Y}.")
    lines.append("Please quote the invoice number as your payment reference.")
    lines.append("Thank you for your business.")
    return "\n".join(lines)


def _assert_site_matches_client(site: Site, client_id: Optional[int]) -> None:
    if client_id is None or site.client_id is None:
        return
    if int(site.client_id) != int(client_id):
        raise HTTPException(status_code=400, detail="Site does not belong to this client")


def _parse_att_hours(raw) -> Optional[float]:
    if raw is None or (isinstance(raw, str) and not str(raw).strip()):
        return None
    try:
        return round(float(raw), 2)
    except (TypeError, ValueError):
        return None


def unbilled_overtime_minutes(sh: dict) -> int:
    """Minutes of approved overtime on a rota shift that the client is not billed for.

    An approved overtime request leaves ``billEnd`` on its adjustment: the approved end
    when the client pays for the overtime, the end before it when they do not.
    """
    from app.services.shift_adjustment_service import _elapsed_mins

    start = sh.get("start")
    total = 0
    for adj in sh.get("adjustments") or []:
        if not isinstance(adj, dict) or adj.get("type") != "overtime" or not adj.get("billEnd"):
            continue
        gap = _elapsed_mins(start, adj.get("actualEnd")) - _elapsed_mins(start, adj.get("billEnd"))
        if gap > 0:
            total += gap
    return total


def _billable_hours_for_shift(
    scheduled_hours: float, att: Optional[dict], agreed_early: Optional[float] = None
) -> Optional[float]:
    """Hours to bill for one planner shift, or None when the shift must not be invoiced.

    Unpaid cancellations, no shows and absences are never billed: nobody worked the
    shift, so the client is not charged (payroll does not pay them either). Paid
    cancellations bill the agreed client hours (which may differ from staff paid hours).
    An early finish bills the Chargeable Hours entered for it. Everything else keeps the
    scheduled span.
    """
    if not isinstance(att, dict):
        return scheduled_hours if agreed_early is None else agreed_early
    status = str(att.get("status") or "").strip().lower().replace(" ", "_").replace("-", "_")
    if status == "cancelled_unpaid":
        status = CANCELLED_UNPAID
    if status in (CANCELLED_UNPAID, "no_show", "noshow", "absent"):
        return None
    if status == LAST_MIN_COVER:
        # The client pays the full shift whatever time the cover arrived; client_hours
        # holds that figure, and the scheduled span stands in if it was left blank.
        client = _parse_att_hours(att.get("clientHours") if "clientHours" in att else att.get("client_hours"))
        return scheduled_hours if client is None else max(0.0, client)
    if status == CANCELLED_PAID:
        client = _parse_att_hours(att.get("clientHours") if "clientHours" in att else att.get("client_hours"))
        if client is None:
            # Legacy paid cancellations only stored staff hours — use those rather than
            # dropping the line or silently billing the full rota span.
            client = _parse_att_hours(att.get("paidHours") if "paidHours" in att else att.get("paid_hours"))
        if client is None:
            return scheduled_hours
        return max(0.0, client)
    if agreed_early is not None and agreed_hours_apply(status):
        return agreed_early
    return scheduled_hours

# How breaks are treated on a rota invoice. Staff payroll always deducts the unpaid
# break; what the client is charged is decided separately.
#   "shift"         - each shift's own "Invoice without break" setting (the default)
#   "without_break" - every shift billed for its full span
#   "deduct"        - every shift billed net of the staff break
INVOICE_BREAK_MODES = ("shift", "without_break", "deduct")


def _client_break_minutes(sh: dict, break_mode: str) -> int:
    """Break minutes to take off the client's chargeable hours for one planner shift."""
    staff_break = int(sh.get("breakM") or 0) + int(sh.get("breakH") or 0) * 60
    if break_mode == "without_break":
        return 0
    if break_mode == "deduct":
        return staff_break
    raw = sh.get("invoiceWithoutBreak")
    # Unset means without break: the client pays for the post being covered.
    without = True if raw is None or raw == "" else (
        str(raw).strip().lower() not in ("0", "false", "no", "off") if isinstance(raw, str) else bool(raw)
    )
    return 0 if without else staff_break


# How a shift line describes itself on the bill.
SHIFT_TYPE_LABELS = {
    "morning": "Morning shift",
    "afternoon": "Afternoon shift",
    "evening": "Evening shift",
    "night": "Night shift",
    "weekend": "Weekend shift",
}


def recalc_invoice_totals(db: Session, inv: Invoice) -> None:
    # The session runs with autoflush=False, so lines added/removed earlier in this
    # transaction are invisible to a plain query. Without this flush, generating an
    # invoice totalled 0.00 even though its lines were correct.
    db.flush()
    lines = db.query(InvoiceLine).filter(InvoiceLine.invoice_id == inv.id).all()
    subtotal = 0.0
    for l in lines:
        try:
            subtotal += float(l.amount or 0)
        except (TypeError, ValueError):
            continue
    if not lines and not getattr(inv, "_had_lines", False):
        # Manual invoice (never had lines): keep the hand-entered subtotal/total.
        # If lines existed and were all removed, fall through so the total drops to 0
        # instead of stranding the previous amount.
        try:
            subtotal = float(inv.subtotal or inv.total or 0)
        except (TypeError, ValueError):
            subtotal = 0.0
    try:
        rate = float(inv.tax_rate or 0)
    except (TypeError, ValueError):
        rate = 0.0
    # VAT rate is a percentage (e.g. 20); reject corrupt values
    if rate < 0 or rate > 100:
        rate = DEFAULT_INVOICE_VAT_RATE
        inv.tax_rate = rate
    tax = round(subtotal * rate / 100.0, 2)
    inv.subtotal = round(subtotal, 2)
    inv.tax_amount = tax
    inv.total = round(subtotal + tax, 2)


def maybe_mark_overdue(db: Session, inv: Invoice) -> bool:
    from app.services.invoice_payment_service import is_overdue_since_sent, sync_invoice_payment_status
    if inv.status in ("paid", "partial", "cancelled", "draft"):
        sync_invoice_payment_status(db, inv)
        return False
    if inv.status in ("sent", "unpaid") and is_overdue_since_sent(inv):
        inv.status = "overdue"
        return True
    sync_invoice_payment_status(db, inv)
    return False


# Automatic reminders only go out for invoices that fell due recently, so turning the
# sweep on (or a long outage) never mails clients about invoices months old.
AUTO_REMINDER_WINDOW_DAYS = 30


def sweep_overdue_invoices(db: Session, today: Optional[date] = None) -> dict:
    """Daily: turn sent, unpaid invoices past their due date Overdue, and email the
    client one payment reminder for each overdue invoice that has not had one since
    it fell due. Safe to run again: a reminder already logged is not repeated."""
    from app.models import AuditLog, Company
    from app.services import email_trigger_service, sms_trigger_service
    from app.services.invoice_payment_service import (
        _today as _zone_today,
        invoice_balance_due,
        is_overdue_since_sent,
        sync_invoice_payment_status,
    )

    today = today or _zone_today()
    marked = reminded = 0
    skipped: list[str] = []
    open_rows = (
        db.query(Invoice)
        .filter(
            Invoice.deleted_at.is_(None),
            Invoice.sent_at.isnot(None),
            Invoice.status.in_(("sent", "unpaid", "partial", "overdue")),
        )
        .all()
    )
    for inv in open_rows:
        if inv.status in ("sent", "unpaid") and is_overdue_since_sent(inv, today):
            # Recheck payments first: a fully paid invoice must not turn Overdue.
            sync_invoice_payment_status(db, inv)
            if inv.status == "overdue":
                marked += 1
                log_invoice_audit(db, inv.company_id, None, inv.id, "status_changed", {"from": "sent", "to": "overdue", "auto": True})
                # Text once, on the day it turns overdue (an SMS is not logged, so it
                # must not ride on the email retry below).
                company = db.query(Company).filter(Company.id == inv.company_id).first()
                if company and company.admin_id:
                    try:
                        sms_trigger_service.notify_payment_reminder(db, company.admin_id, inv, invoice_balance_due(db, inv))
                    except Exception:
                        pass
    db.commit()

    for inv in open_rows:
        past_due = inv.due_date is not None and inv.due_date < today
        if not (inv.status == "overdue" or (inv.status == "partial" and past_due)):
            continue
        if inv.due_date is not None and (today - inv.due_date).days > AUTO_REMINDER_WINDOW_DAYS:
            continue
        since = datetime.combine(inv.due_date or today, datetime.min.time())
        already = (
            db.query(AuditLog.id)
            .filter(
                AuditLog.entity_type == "invoice",
                AuditLog.entity_id == inv.id,
                AuditLog.action == "reminder_sent",
                AuditLog.created_at >= since,
            )
            .first()
        )
        if already:
            continue
        company = db.query(Company).filter(Company.id == inv.company_id).first()
        if not company or not company.admin_id:
            continue
        balance = invoice_balance_due(db, inv)
        if balance <= 0:
            continue
        recipient = email_trigger_service.notify_payment_reminder(db, company.admin_id, inv, balance)
        if recipient:
            log_invoice_audit(db, inv.company_id, None, inv.id, "reminder_sent", {"recipient": recipient, "balance": balance, "auto": True})
            db.commit()
            reminded += 1
        else:
            skipped.append(invoice_no(inv))
    return {"marked_overdue": marked, "reminders_sent": reminded, "reminders_not_sent": skipped}


def log_invoice_audit(
    db: Session,
    company_id: int,
    user_id: int,
    invoice_id: int,
    action: str,
    meta: Optional[Dict[str, Any]] = None,
) -> None:
    db.add(
        AuditLog(
            company_id=company_id,
            user_id=user_id,
            action=action,
            entity_type="invoice",
            entity_id=invoice_id,
            meta=json.dumps(meta) if meta else None,
        )
    )


def _company_bank_account(db: Session, company_id: int, account_id: int) -> CompanyBankAccount:
    row = (
        db.query(CompanyBankAccount)
        .filter(CompanyBankAccount.id == account_id, CompanyBankAccount.company_id == company_id)
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Bank account not found")
    return row


def _billed_contractor(db: Session, company_id: int, contractor_id: Any) -> Contractor:
    from uuid import UUID

    try:
        cid = contractor_id if isinstance(contractor_id, UUID) else UUID(str(contractor_id))
    except ValueError:
        raise HTTPException(status_code=404, detail="Contractor not found")
    row = db.query(Contractor).filter(Contractor.id == cid, Contractor.company_id == company_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="Contractor not found")
    return row


def _contractor_sites(db: Session, company_id: int, contractor: Contractor) -> list:
    """The contractor's own sites: the work it is billed for. Its staff working on other
    sites are left out, as that work belongs to whoever those sites are billed to."""
    ids = contractor_site_ids(db, company_id, contractor)
    return db.query(Site).filter(Site.company_id == company_id, Site.id.in_(ids)).order_by(Site.id).all() if ids else []


def create_invoice(db: Session, data: InvoiceCreate, user_id: int, fill_blanks: bool = True) -> Invoice:
    """Create an invoice.

    ``fill_blanks=False`` is the custom-invoice form: what the user left empty stays empty
    on the client-facing invoice (no default date, no standard terms, no made-up period).
    Other callers (recurring, leads) keep the defaults.
    """
    from datetime import date as date_cls
    from app.services import client_bank_service

    company = get_company_by_user_id(db, user_id)
    payload = data.model_dump() if hasattr(data, "model_dump") else data.dict()
    lines_data = payload.pop("lines", None) or []
    invoice_site_id = payload.pop("site_id", None)
    bill_contractor_id = payload.pop("contractor_id", None)
    # Billing a site: the invoice belongs to that site's client when it has one, and
    # otherwise carries no client (the site name stands in, as for rota invoices).
    invoice_site = None
    contractor = None
    if bill_contractor_id:
        contractor = _billed_contractor(db, company.id, bill_contractor_id)
        payload["client_id"] = None
    elif invoice_site_id:
        invoice_site = db.query(Site).filter(Site.id == invoice_site_id, Site.company_id == company.id).first()
        if not invoice_site:
            raise HTTPException(status_code=404, detail="Site not found")
        payload["client_id"] = invoice_site.client_id
    elif not payload.get("client_id"):
        raise HTTPException(status_code=400, detail="Choose a client, site or contractor to invoice")
    client = None
    if payload.get("client_id"):
        client = db.query(Client).filter(Client.id == payload["client_id"], Client.company_id == company.id).first()
        if not client:
            raise HTTPException(status_code=404, detail="Client not found")
    bank_account_id = payload.pop("client_bank_account_id", None)
    company_account_id = payload.pop("company_bank_account_id", None)
    payload["currency"] = normalize_invoice_currency(payload.get("currency"))
    payload["invoice_number"] = clean_invoice_number(db, company.id, payload.get("invoice_number"))
    payload["billed_site_id"] = invoice_site.id if invoice_site is not None else None
    payload["billed_contractor_id"] = contractor.id if contractor is not None else None
    if not payload["invoice_number"]:
        # Left blank: carry on this client's / site's sequence when it has one.
        payload["invoice_number"], _ = next_invoice_number(
            db, company.id, client_id=payload.get("client_id"), site_id=payload["billed_site_id"],
            contractor_id=payload["billed_contractor_id"],
        )
    # A custom invoice need not name a period: it then spans its lines' dates, or
    # failing those the invoice date, and either end can be given on its own.
    period_typed = bool(payload.get("period_start") or payload.get("period_end"))
    if not payload.get("period_start") or not payload.get("period_end"):
        line_dates = []
        for ld in lines_data:
            d = ld.get("shift_date") if isinstance(ld, dict) else getattr(ld, "shift_date", None)
            if isinstance(d, str):
                try:
                    d = date_cls.fromisoformat(d[:10])
                except ValueError:
                    d = None
            if d:
                line_dates.append(d)
        fallback = payload.get("invoice_date") or date_cls.today()
        start = payload.get("period_start") or (min(line_dates) if line_dates else None)
        end = payload.get("period_end") or (max(line_dates) if line_dates else None)
        payload["period_start"] = start or end or fallback
        payload["period_end"] = end or payload["period_start"]
        # Only one end was typed and the line dates fall outside it: widen to fit.
        if payload["period_start"] > payload["period_end"]:
            if start and not end:
                payload["period_end"] = payload["period_start"]
            elif end and not start:
                payload["period_start"] = payload["period_end"]
    if payload["period_start"] > payload["period_end"]:
        raise HTTPException(status_code=400, detail="Period start cannot be after period end")
    inv = Invoice(company_id=company.id, **payload)
    inv.period_auto = not period_typed
    if not inv.invoice_date and fill_blanks:
        inv.invoice_date = date_cls.today()
    if not (inv.notes or "").strip() and fill_blanks:
        # Same standard terms a generated invoice carries, so both look alike.
        inv.notes = default_invoice_notes(inv.invoice_date, inv.due_date)
    if not inv.subtotal and inv.total:
        inv.subtotal = inv.total
    account = None
    if company_account_id:
        client_bank_service.apply_company_account_to_invoice(
            inv, _company_bank_account(db, company.id, company_account_id)
        )
    elif bank_account_id and client:
        account = (
            db.query(ClientBankAccount)
            .filter(
                ClientBankAccount.id == bank_account_id,
                ClientBankAccount.client_id == client.id,
                ClientBankAccount.company_id == company.id,
            )
            .first()
        )
        if not account:
            raise HTTPException(status_code=404, detail="Bank account not found")
    elif client:
        account = client_bank_service.get_default_account(db, client.id, company.id)
    if not company_account_id:
        client_bank_service.apply_account_to_invoice(db, inv, account=account, company=company if not account else None)
    db.add(inv)
    db.flush()
    for position, ld in enumerate(lines_data):
        site_id = ld.get("site_id") if isinstance(ld, dict) else ld.site_id
        if invoice_site is not None:
            site_id = invoice_site.id
        elif site_id:
            site = db.query(Site).filter(Site.id == site_id, Site.company_id == company.id).first()
            if not site:
                raise HTTPException(status_code=404, detail=f"Site not found: {site_id}")
            _assert_site_matches_client(site, client.id if client else None)
        else:
            site_id = None
        hours = float(ld.get("hours") if isinstance(ld, dict) else ld.hours or 0)
        rate = float(ld.get("rate") if isinstance(ld, dict) else ld.rate or 0)
        allowance = float(ld.get("allowance_amount") if isinstance(ld, dict) else getattr(ld, "allowance_amount", 0) or 0)
        amount_override = ld.get("amount") if isinstance(ld, dict) else getattr(ld, "amount", None)
        # With a rate the line is hours x rate; without one the typed amount is the
        # line total (most manual lines are a flat sum with no hourly rate).
        if rate:
            amount = round(hours * rate + allowance, 2)
        elif amount_override:
            amount = round(float(amount_override), 2)
        else:
            amount = round(allowance, 2)
        if isinstance(ld, dict):
            guard_id = ld.get("guard_id")
            shift_date = ld.get("shift_date")
            shift_start = ld.get("shift_start")
            shift_end = ld.get("shift_end")
            description = ld.get("description")
            service_detail = ld.get("service_detail")
            # Left empty: operatives not given (the invoice then has no Operatives column).
            quantity = ld.get("quantity") or None
            break_minutes = ld.get("break_minutes")
        else:
            guard_id = ld.guard_id
            shift_date = ld.shift_date
            shift_start = ld.shift_start
            shift_end = ld.shift_end
            description = ld.description
            service_detail = ld.service_detail
            quantity = ld.quantity or None
            break_minutes = getattr(ld, "break_minutes", None)
        assert_owned_by_company(db, Guard, guard_id, company.id, field_name="guard_id")
        db.add(
            InvoiceLine(
                invoice_id=inv.id,
                site_id=site_id,
                guard_id=guard_id,
                shift_date=shift_date,
                shift_start=shift_start,
                shift_end=shift_end,
                description=description,
                service_detail=service_detail,
                quantity=quantity,
                hours=hours,
                rate=rate,
                amount=amount,
                allowance_amount=allowance,
                # Staff picked by hand on a custom line: print their name.
                show_staff=True if guard_id else None,
                break_minutes=break_minutes or None,
                position=position,
            )
        )
    recalc_invoice_totals(db, inv)
    db.commit()
    db.refresh(inv)
    log_invoice_audit(db, company.id, user_id, inv.id, "invoice_created", {"client_id": inv.client_id, "custom": bool(lines_data)})
    db.commit()
    return inv


def _scope_for_portal_user(db: Session, user_id: int, q):
    """Limit invoices to the caller's own client.

    The client portal links straight to /invoices, so this is a read a client is meant
    to have — but client_id on the endpoint is a caller-supplied filter, not a scope.
    Without this a client with invoices.view reads every invoice in the tenant.
    """
    from app.services.portal_access import is_portal_role, role_slug

    user = db.query(User).filter(User.id == user_id).first()
    if not user or not is_portal_role(user):
        return q
    if role_slug(user) == "client" and user.client_id:
        return q.filter(Invoice.client_id == user.client_id)
    # Staff, or a site-only client login with no client record: invoices are billing
    # documents for a client, so there is nothing here for them. Fail closed.
    return q.filter(Invoice.id < 0)


def get_invoices(
    db: Session,
    user_id: int,
    client_id: Optional[int] = None,
    status: Optional[str] = None,
    status_group: Optional[str] = None,
    due_from: Optional[date] = None,
    due_to: Optional[date] = None,
    search: Optional[str] = None,
    *,
    site_id: Optional[int] = None,
    contractor_id: Optional[str] = None,
    sub_contractor_id: Optional[str] = None,
    guard_id: Optional[int] = None,
    job_title: Optional[str] = None,
    billing_month: Optional[date] = None,
) -> List[Invoice]:
    """Invoices matching any combination of the screen's filters.

    An invoice belongs to a client outright, so the client filter is answered on the
    invoice itself. The rest — site, contractor, sub-contractor, staff, job title —
    describe the *work* that was billed, so they are answered against the invoice's
    lines: an invoice is kept when at least one of its lines matches.
    """
    from sqlalchemy import or_, cast, String

    company = get_company_by_user_id(db, user_id)
    q = (
        db.query(Invoice)
        .options(
            noload(Invoice.lines),
            joinedload(Invoice.client),
            joinedload(Invoice.billed_contractor),
            joinedload(Invoice.company),
        )
        .filter(Invoice.company_id == company.id, Invoice.deleted_at.is_(None))
    )
    q = _scope_for_portal_user(db, user_id, q)
    if client_id:
        q = q.filter(Invoice.client_id == client_id)
    line_scope = resolve_work_scope(
        db,
        company.id,
        site_id=site_id,
        contractor_id=contractor_id,
        sub_contractor_id=sub_contractor_id,
        guard_id=guard_id,
        job_title=job_title,
    )
    if line_scope.active:
        line_q = db.query(InvoiceLine.id).filter(InvoiceLine.invoice_id == Invoice.id)
        line_q = line_scope.apply(line_q, InvoiceLine.site_id, InvoiceLine.guard_id)
        matched = line_q.exists()
        billed_to = _as_uuid(contractor_id or sub_contractor_id)
        if billed_to and not (site_id or guard_id or job_title or (contractor_id and sub_contractor_id)):
            # An invoice raised to that contractor counts even when its lines name no site.
            matched = or_(matched, Invoice.billed_contractor_id == billed_to)
        q = q.filter(matched)
    if status_group == "unpaid":
        q = q.filter(Invoice.status.in_(("sent", "unpaid", "overdue", "partial")))
    elif status_group == "draft":
        q = q.filter(Invoice.status == "draft")
    elif status and status != "unpaid":
        q = q.filter(Invoice.status == status)
    if status == "unpaid":
        # Few invoices are ever stored as "unpaid" (they are sent, overdue, ...), so the
        # filter means every invoice with no payment on it, whichever tab is open.
        q = q.filter(Invoice.status.notin_(("paid", "partial")))
    if billing_month:
        q = q.filter(in_months(billing_month, billing_month))
    if due_from:
        q = q.filter(Invoice.due_date >= due_from)
    if due_to:
        q = q.filter(Invoice.due_date <= due_to)
    if search:
        term = search.strip()
        if term:
            like = f"%{term}%"
            q = q.join(Client).filter(
                or_(
                    cast(Invoice.id, String).ilike(like),
                    Client.name.ilike(like),
                    Invoice.status.ilike(like),
                )
            )
    rows = q.order_by(Invoice.due_date.desc().nullslast(), Invoice.period_end.desc()).all()
    changed = False
    for inv in rows:
        if maybe_mark_overdue(db, inv):
            changed = True
    if changed:
        db.commit()
        for inv in rows:
            db.refresh(inv)
    return rows


def get_invoice(db: Session, invoice_id: int, user_id: int) -> Invoice:
    company = get_company_by_user_id(db, user_id)
    q = (
        db.query(Invoice)
        .options(
            joinedload(Invoice.lines).joinedload(InvoiceLine.site),
            joinedload(Invoice.lines).joinedload(InvoiceLine.guard),
            joinedload(Invoice.client),
            joinedload(Invoice.company),
        )
        .filter(Invoice.id == invoice_id, Invoice.company_id == company.id, Invoice.deleted_at.is_(None))
    )
    # 404 rather than 403 so another client's invoice ids cannot be probed.
    inv = _scope_for_portal_user(db, user_id, q).first()
    if not inv:
        raise HTTPException(status_code=404, detail="Invoice not found")
    if maybe_mark_overdue(db, inv):
        db.commit()
        db.refresh(inv)
    return inv


def update_invoice(db: Session, invoice_id: int, data: InvoiceUpdate, user_id: int) -> Invoice:
    from app.services import client_bank_service

    inv = get_invoice(db, invoice_id, user_id)
    company = get_company_by_user_id(db, user_id)
    payload = data.model_dump(exclude_unset=True) if hasattr(data, "model_dump") else {k: v for k, v in data.dict().items() if v is not None}
    def _snap(v: Any) -> Any:
        if v is None:
            return None
        if hasattr(v, "isoformat"):
            return v.isoformat()
        return v

    before = {k: _snap(getattr(inv, k)) for k in payload.keys() if hasattr(inv, k)}
    before["billed_site_id"] = getattr(inv, "billed_site_id", None)
    before["billed_contractor_id"] = str(inv.billed_contractor_id) if inv.billed_contractor_id else None
    before.pop("contractor_id", None)
    new_contractor_id = payload.pop("contractor_id", None)
    new_client_id = payload.pop("client_id", None)
    new_site_id = payload.pop("site_id", None)
    if "currency" in payload:
        cur = payload.pop("currency")
        if cur:
            inv.currency = normalize_invoice_currency(cur)
    old_client_id = inv.client_id
    if new_contractor_id:
        inv.billed_contractor_id = _billed_contractor(db, company.id, new_contractor_id).id
        inv.client_id = None
        inv.billed_site_id = None
    elif new_site_id:
        site = db.query(Site).filter(Site.id == new_site_id, Site.company_id == company.id).first()
        if not site:
            raise HTTPException(status_code=404, detail="Site not found")
        # Billed to a site: the invoice follows that site's client (or has none) and
        # every line goes on the site, as when it is created that way.
        inv.client_id = site.client_id
        inv.billed_site_id = site.id
        inv.billed_contractor_id = None
        for ln in inv.lines:
            ln.site_id = site.id
    elif new_client_id:
        client = db.query(Client).filter(Client.id == new_client_id, Client.company_id == company.id).first()
        if not client:
            raise HTTPException(status_code=404, detail="Client not found")
        inv.client_id = client.id
        inv.billed_site_id = None
        inv.billed_contractor_id = None
        # Lines on another client's site cannot stay on this client's bill.
        for ln in inv.lines:
            s = getattr(ln, "site", None)
            if s is not None and s.client_id is not None and int(s.client_id) != int(client.id):
                ln.site_id = None
    customer_changed = inv.client_id != old_client_id
    bank_account_id = payload.pop("client_bank_account_id", None) if "client_bank_account_id" in payload else ...
    company_account_id = payload.pop("company_bank_account_id", None)
    headers = payload.pop("column_headers", None) if "column_headers" in payload else ...
    if "invoice_number" in payload:
        payload["invoice_number"] = clean_invoice_number(db, company.id, payload["invoice_number"], exclude_id=inv.id)
    if payload.get("period_end") and "billing_month" not in payload:
        inv.billing_month = shifted_month(inv, inv.period_end, payload["period_end"])
    for k, v in payload.items():
        if hasattr(inv, k):
            setattr(inv, k, v)
    if payload.get("period_start") or payload.get("period_end"):
        inv.period_auto = False
    if headers is not ...:
        import json
        inv.column_headers_json = json.dumps(headers) if headers is not None else None
    if company_account_id:
        client_bank_service.apply_company_account_to_invoice(
            inv, _company_bank_account(db, company.id, company_account_id)
        )
    elif customer_changed and (bank_account_id is ... or bank_account_id is None) and inv.client_bank_account_id:
        # The old client's account does not belong on the new customer's invoice.
        client_bank_service.apply_account_to_invoice(db, inv, account=None, company=company)
    elif bank_account_id is not ...:
        if bank_account_id is None:
            client_bank_service.apply_account_to_invoice(db, inv, account=None, company=company)
        else:
            account = (
                db.query(ClientBankAccount)
                .filter(
                    ClientBankAccount.id == bank_account_id,
                    ClientBankAccount.company_id == company.id,
                    ClientBankAccount.client_id == inv.client_id,
                )
                .first()
            )
            if not account:
                raise HTTPException(status_code=404, detail="Bank account not found")
            client_bank_service.apply_account_to_invoice(db, inv, account=account)
    recalc_invoice_totals(db, inv)
    db.commit()
    db.refresh(inv)
    log_invoice_audit(
        db,
        company.id,
        user_id,
        inv.id,
        "invoice_updated",
        {
            "before": before,
            "fields": list(payload.keys())
            + (["client_bank_account_id"] if bank_account_id is not ... else [])
            + (["company_bank_account_id"] if company_account_id else [])
            + (["client_id"] if new_client_id else [])
            + (["site_id"] if new_site_id else [])
            + (["contractor_id"] if new_contractor_id else []),
        },
    )
    db.commit()
    return inv


def ordered_lines(lines) -> list:
    """Lines in the order they were arranged, else by date with undated ones last."""
    lines = list(lines)
    if any(ln.position is not None for ln in lines):
        return sorted(lines, key=lambda x: (x.position is None, x.position or 0, x.id))
    return sorted(lines, key=lambda x: (x.shift_date is None, x.shift_date or date.min, x.id))


def reorder_invoice_lines(db: Session, invoice_id: int, line_ids: List[int], user_id: int) -> Invoice:
    """Store the order the lines were arranged in. Lines not named go after the named ones."""
    inv = get_invoice(db, invoice_id, user_id)
    by_id = {ln.id: ln for ln in inv.lines}
    if len(set(line_ids)) != len(line_ids) or any(i not in by_id for i in line_ids):
        raise HTTPException(status_code=400, detail="The invoice's lines have changed. Reload it and try again.")
    named = set(line_ids)
    rest = [ln.id for ln in ordered_lines(inv.lines) if ln.id not in named]
    for position, line_id in enumerate([*line_ids, *rest]):
        by_id[line_id].position = position
    log_invoice_audit(db, inv.company_id, user_id, inv.id, "lines_reordered", {"line_ids": [*line_ids, *rest]})
    db.commit()
    db.refresh(inv)
    return inv


def add_invoice_line(db: Session, invoice_id: int, data: InvoiceLineBase, user_id: int) -> InvoiceLine:
    company = get_company_by_user_id(db, user_id)
    inv = db.query(Invoice).filter(Invoice.id == invoice_id, Invoice.company_id == company.id).first()
    if not inv:
        raise HTTPException(status_code=404, detail="Invoice not found")
    if data.site_id:
        site = db.query(Site).filter(Site.id == data.site_id, Site.company_id == company.id).first()
        if not site:
            raise HTTPException(status_code=404, detail="Site not found")
        _assert_site_matches_client(site, inv.client_id)
    assert_owned_by_company(db, Guard, data.guard_id, company.id, field_name="guard_id")
    hours = float(data.hours or 0)
    rate = float(data.rate or 0)
    allowance = float(data.allowance_amount or 0)
    # No rate: the typed amount is the line total (hours may still be given for info).
    amount = round(hours * rate + allowance, 2)
    if data.amount and rate == 0:
        amount = round(float(data.amount), 2)
    # On an invoice arranged by hand a new line goes last; otherwise it has no fixed place.
    last_position = db.query(func.max(InvoiceLine.position)).filter(InvoiceLine.invoice_id == invoice_id).scalar()
    line = InvoiceLine(
        invoice_id=invoice_id,
        position=None if last_position is None else last_position + 1,
        site_id=data.site_id,
        guard_id=data.guard_id,
        shift_date=data.shift_date,
        shift_start=data.shift_start,
        shift_end=data.shift_end,
        description=data.description,
        service_detail=data.service_detail,
        quantity=data.quantity or None,
        hours=hours,
        rate=rate,
        amount=amount,
        allowance_amount=allowance,
        # Manual line with staff picked by hand: print their name.
        show_staff=True if data.guard_id else None,
        break_minutes=getattr(data, "break_minutes", None) or None,
    )
    db.add(line)
    recalc_invoice_totals(db, inv)
    db.commit()
    db.refresh(line)
    log_invoice_audit(db, company.id, user_id, invoice_id, "line_added", {"line_id": line.id, "site_id": data.site_id})
    db.commit()
    return line


def update_invoice_line(db: Session, invoice_id: int, line_id: int, data: InvoiceLineUpdate, user_id: int) -> InvoiceLine:
    company = get_company_by_user_id(db, user_id)
    inv = db.query(Invoice).filter(Invoice.id == invoice_id, Invoice.company_id == company.id).first()
    if not inv:
        raise HTTPException(status_code=404, detail="Invoice not found")
    line = db.query(InvoiceLine).filter(InvoiceLine.id == line_id, InvoiceLine.invoice_id == invoice_id).first()
    if not line:
        raise HTTPException(status_code=404, detail="Line not found")
    payload = data.model_dump(exclude_unset=True) if hasattr(data, "model_dump") else data.dict(exclude_unset=True)
    if payload.get("site_id") is not None:
        site = db.query(Site).filter(Site.id == payload["site_id"], Site.company_id == company.id).first()
        if not site:
            raise HTTPException(status_code=404, detail="Site not found")
        _assert_site_matches_client(site, inv.client_id)
    assert_owned_by_company(db, Guard, payload.get("guard_id"), company.id, field_name="guard_id")
    amount_override = payload.pop("amount", None) if "amount" in payload else None
    # Picking (or changing) the staff member by hand makes the name print; clearing hides it.
    # Resending the same guard (e.g. editing a rota line) leaves show_staff as it was.
    if "guard_id" in payload and payload["guard_id"] != line.guard_id:
        line.show_staff = True if payload["guard_id"] else None
    for k, v in payload.items():
        setattr(line, k, v)
    if amount_override is not None and float(line.rate or 0) == 0:
        line.amount = round(float(amount_override), 2)
    elif float(line.rate or 0) == 0 and not ({"rate", "hours", "allowance_amount"} & payload.keys()):
        pass  # flat-amount line, amount not resent: keep it
    else:
        line.amount = round((line.hours or 0) * (line.rate or 0) + (line.allowance_amount or 0), 2)
    recalc_invoice_totals(db, inv)
    db.commit()
    db.refresh(line)
    log_invoice_audit(db, company.id, user_id, invoice_id, "line_updated", {"line_id": line_id, "fields": list(payload.keys())})
    db.commit()
    return line


def delete_invoice_line(db: Session, invoice_id: int, line_id: int, user_id: int) -> None:
    company = get_company_by_user_id(db, user_id)
    inv = db.query(Invoice).filter(Invoice.id == invoice_id, Invoice.company_id == company.id).first()
    if not inv:
        raise HTTPException(status_code=404, detail="Invoice not found")
    line = db.query(InvoiceLine).filter(InvoiceLine.id == line_id, InvoiceLine.invoice_id == invoice_id).first()
    if not line:
        raise HTTPException(status_code=404, detail="Line not found")
    db.delete(line)
    # Tell recalc this invoice was line-based, so removing the last line zeroes the
    # total rather than falling back to the stale stored value.
    inv._had_lines = True
    recalc_invoice_totals(db, inv)
    db.commit()
    log_invoice_audit(db, company.id, user_id, invoice_id, "line_deleted", {"line_id": line_id})
    db.commit()


def _parse_planner_json(raw: Any) -> dict:
    if not raw:
        return {}
    if isinstance(raw, dict):
        return raw
    try:
        data = json.loads(raw)
        return data if isinstance(data, dict) else {}
    except (TypeError, ValueError, json.JSONDecodeError):
        return {}


def _rota_invoice_shift_lines(
    db: Session,
    company_id: int,
    period_start: date,
    period_end: date,
    client_id: Optional[int],
    site_id: Optional[int] = None,
    scope=None,
    break_mode: str = "shift",
    site_ids: Optional[list[int]] = None,
) -> list[dict]:
    """Billable shift rows from published rota planner data (not Assignment rows).

    Hours are the client's chargeable hours, worked out independently of what the staff
    member is paid: see ``break_mode``.

    Every site the client owns is in play unless ``site_id`` narrows it to one, so
    invoicing a client bills all of its sites in a single document. ``scope`` carries
    any further contractor / staff / job-title narrowing.

    ``client_id`` may be None when billing a single site that belongs to no client; the
    site alone is then in play, so ``site_id`` is required in that case. Billing a
    contractor passes its sites as ``site_ids`` instead of either.
    """
    sites_q = db.query(Site).filter(Site.company_id == company_id)
    if site_ids is not None:
        sites_q = sites_q.filter(Site.id.in_(site_ids))
    elif client_id:
        sites_q = sites_q.filter(Site.client_id == client_id)
    elif not site_id:
        return []
    if site_id:
        sites_q = sites_q.filter(Site.id == site_id)
    sites = sites_q.all()
    if not sites:
        return []
    allowed_ids = {s.id for s in sites}
    site_by_name = {(s.name or "").strip().lower(): s for s in sites if s.name}

    plans = (
        db.query(RotaPlan)
        .filter(
            RotaPlan.company_id == company_id,
            RotaPlan.status == "published",
            RotaPlan.end_date >= period_start,
            RotaPlan.start_date <= period_end,
        )
        .all()
    )

    lines: list[dict] = []
    seen: set[tuple] = set()
    for plan in plans:
        data = _parse_planner_json(plan.planner_data)
        shifts = data.get("shifts") or {}
        attendance = data.get("attendance") or {}
        for emp_id, by_day in shifts.items():
            try:
                guard_id = int(emp_id)
            except (TypeError, ValueError):
                continue
            for day_key, day_shifts in (by_day or {}).items():
                try:
                    shift_date = date.fromisoformat(str(day_key)[:10])
                except ValueError:
                    continue
                if shift_date < period_start or shift_date > period_end:
                    continue
                for idx, sh in enumerate(day_shifts or []):
                    if not isinstance(sh, dict):
                        continue
                    site_name = str(sh.get("site") or "").strip()
                    site = site_by_name.get(site_name.lower()) if site_name else None
                    if not site or site.id not in allowed_ids:
                        continue
                    if scope is not None and scope.active and not scope.matches(site.id, guard_id):
                        continue
                    break_m = _client_break_minutes(sh, break_mode)
                    scheduled = calc_shift_hours(sh.get("start"), sh.get("end"), break_m)
                    # Approved overtime the client is not paying for stays off the invoice.
                    scheduled = max(0.0, round(scheduled - unbilled_overtime_minutes(sh) / 60.0, 2))
                    att_key = f"{emp_id}:{day_key}:{idx}"
                    att = attendance.get(att_key) if isinstance(attendance, dict) else None
                    hours = _billable_hours_for_shift(
                        scheduled,
                        att if isinstance(att, dict) else None,
                        agreed_early_finish_hours(sh)[1],
                    )
                    if hours is None or hours <= 0:
                        continue
                    start = str(sh.get("start") or "").strip() or None
                    end = str(sh.get("end") or "").strip() or None
                    fingerprint = (guard_id, site.id, shift_date, start or "", end or "")
                    if fingerprint in seen:
                        continue
                    seen.add(fingerprint)
                    lines.append(
                        {
                            "guard_id": guard_id,
                            "site_id": site.id,
                            "date": shift_date,
                            "hours": hours,
                            "shift_start": start,
                            "shift_end": end,
                            "shift_type": normalize_shift_type(
                                sh.get("shiftType") or sh.get("shift_type"),
                                sh.get("start") or sh.get("shift_start") or sh.get("shiftStart"),
                            ),
                        }
                    )
    return lines


def _add_rota_lines(db: Session, company_id: int, inv: Invoice, details: list, sites: list, client, allowance_inv: list) -> None:
    """Add the billed shifts (and standing invoice allowances) to an invoice, one line per
    shift. Shared by generating an invoice and re-generating one for a new period."""
    anchor_site_id = sites[0].id
    special_dates = special_date_set(db, company_id)
    double_client = bool(getattr(client, "double_rate_special_days", False))
    for d in details:
        r = float(
            resolve_billing_rate(
                db, company_id, d["guard_id"], d["site_id"], d["shift_type"], d["date"]
            )
            or 0
        )
        if r < 0 or r > 10_000:
            r = 0.0
        if double_client and d["date"] in special_dates:
            r = r * 2.0
        hours = float(d["hours"] or 0)
        if hours < 0 or hours > 24 * 14:
            continue
        amt = round(hours * r, 2)
        shift_label = SHIFT_TYPE_LABELS.get(d["shift_type"], "Shift")
        if double_client and d["date"] in special_dates:
            shift_label = f"{shift_label} (special day, double rate)"
        site_row = next((s for s in sites if s.id == d["site_id"]), None)
        db.add(
            InvoiceLine(
                invoice_id=inv.id,
                site_id=d["site_id"],
                guard_id=d["guard_id"],
                shift_date=d["date"],
                shift_start=d.get("shift_start"),
                shift_end=d.get("shift_end"),
                description=shift_label,
                service_detail=site_row.name if site_row else None,
                quantity=1,
                hours=hours,
                rate=r,
                amount=amt,
                allowance_amount=0,
            )
        )
    for al in allowance_inv:
        db.add(
            InvoiceLine(
                invoice_id=inv.id,
                site_id=anchor_site_id,
                guard_id=None,
                shift_date=None,
                # Named, so a nil-hours nil-rate line on the bill explains itself instead
                # of reading as a broken shift.
                description=f"Allowance: {al.name}",
                hours=0,
                rate=0,
                amount=al.amount,
                allowance_amount=al.amount,
            )
        )


def generate_from_rota(
    db: Session,
    period_start: date,
    period_end: date,
    user_id: int,
    client_id: Optional[int] = None,
    site_id: Optional[int] = None,
    *,
    contractor_id: Optional[str] = None,
    sub_contractor_id: Optional[str] = None,
    guard_id: Optional[int] = None,
    job_title: Optional[str] = None,
    force: bool = False,
    break_mode: str = "shift",
    currency: str = "GBP",
    due_date: Optional[date] = None,
    invoice_number: Optional[str] = None,
    bill_contractor_id: Any = None,
    billing_month: Optional[date] = None,
) -> Invoice:
    """Create a draft invoice from published rota planner shifts for a client/site period.

    Generating by client covers every site assigned to that client, and by contractor
    (``bill_contractor_id``) every site of that contractor. The optional
    contractor, sub-contractor, staff and job-title filters narrow which of those shifts
    are billed, in any combination.
    """
    if period_start > period_end:
        raise HTTPException(status_code=400, detail="Period start cannot be after period end")
    break_mode = (break_mode or "shift").strip().lower()
    if break_mode not in INVOICE_BREAK_MODES:
        raise HTTPException(status_code=400, detail="break_mode must be shift, without_break or deduct")
    company = get_company_by_user_id(db, user_id)
    invoice_number = clean_invoice_number(db, company.id, invoice_number)
    billed = _billed_contractor(db, company.id, bill_contractor_id) if bill_contractor_id else None
    if billed is not None:
        client_id = site_id = None
    if not invoice_number:
        invoice_number, _ = next_invoice_number(
            db, company.id, client_id=client_id, site_id=site_id, contractor_id=billed.id if billed else None
        )
    # A site with no client is billable on its own: the invoice simply carries no
    # customer record, and the site name stands in for one wherever it is displayed.
    site = None
    if site_id:
        site = db.query(Site).filter(Site.id == site_id, Site.company_id == company.id).first()
        if not site:
            raise HTTPException(status_code=404, detail="Site not found")
        client_id = site.client_id
    if not client_id and not site_id and billed is None:
        raise HTTPException(status_code=400, detail="Choose a client, site or contractor to invoice")
    client = None
    if client_id:
        client = db.query(Client).filter(Client.id == client_id, Client.company_id == company.id).first()
        if not client:
            raise HTTPException(status_code=404, detail="Client not found")
        sites = db.query(Site).filter(Site.company_id == company.id, Site.client_id == client_id).all()
        if not sites:
            # Worded like the no-shifts case so the form offers to raise the invoice from
            # manual lines (or a custom invoice) instead of demanding a site.
            raise HTTPException(
                status_code=400,
                detail="No published rota shifts found for this client: it has no sites on the rota.",
            )
    elif billed is not None:
        sites = _contractor_sites(db, company.id, billed)
        if not sites:
            raise HTTPException(
                status_code=400,
                detail="No published rota shifts found for this contractor: no sites are assigned to it.",
            )
    else:
        sites = [site]

    scope = resolve_work_scope(
        db,
        company.id,
        contractor_id=contractor_id,
        sub_contractor_id=sub_contractor_id,
        guard_id=guard_id,
        job_title=job_title,
    )
    details = _rota_invoice_shift_lines(
        db,
        company.id,
        period_start,
        period_end,
        client_id=client_id,
        site_id=site_id,
        scope=scope,
        break_mode=break_mode,
        site_ids=[s.id for s in sites] if billed is not None else None,
    )
    allowance_inv = db.query(Allowance).filter(Allowance.company_id == company.id, Allowance.in_invoice == True).all()
    # Allowances ride along with billed work; they are never a reason to raise an invoice
    # on their own. This used to read "not details AND not allowance_inv", so a company
    # with any standing invoice allowance got a real invoice for a period with no shifts
    # at all — one line, no guard, 0.00 hours, £0.00 rate, and the allowance as the whole
    # amount. Those bills looked legitimate and were impossible to explain.
    if not details:
        raise HTTPException(
            status_code=400,
            detail=(
                f"No published rota shifts found for {'this contractor' if billed is not None else 'this site' if client is None else 'this client'} in the selected period"
                + (" with the filters applied." if scope.active else ". Publish the rota first.")
            ),
        )

    # Generating the same period twice is nearly always a double-click or a forgotten
    # earlier run, and a duplicate draft is indistinguishable from the real one. Refuse
    # by default and name the existing invoice; the caller re-sends with force=True when
    # a second invoice really is wanted (a narrower set of filters, say).
    if not force:
        dup_q = db.query(Invoice).filter(
            Invoice.company_id == company.id,
            Invoice.period_start == period_start,
            Invoice.period_end == period_end,
            Invoice.deleted_at.is_(None),
        )
        if client_id:
            dup_q = dup_q.filter(Invoice.client_id == client_id)
        elif billed is None:
            dup_q = dup_q.filter(Invoice.client_id.is_(None))
        existing = None
        billed_sites = {d["site_id"] for d in details}
        for cand in dup_q.order_by(Invoice.id.desc()).all():
            # Billing one site does not duplicate an invoice for a different site of the
            # same client, or for a different client-less site. Matching on client and
            # period alone would block the second site every time, so when a single site
            # is being billed the candidate has to actually carry that site.
            if billed is not None:
                # The same contractor, or an invoice already raised for one of these sites.
                if cand.billed_contractor_id != billed.id and not (
                    db.query(InvoiceLine.id)
                    .filter(InvoiceLine.invoice_id == cand.id, InvoiceLine.site_id.in_(billed_sites))
                    .first()
                ):
                    continue
            elif site_id:
                hit = (
                    db.query(InvoiceLine.id)
                    .filter(InvoiceLine.invoice_id == cand.id, InvoiceLine.site_id == site_id)
                    .first()
                )
                if not hit:
                    continue
            existing = cand
            break
        if existing:
            raise HTTPException(
                status_code=409,
                detail=(
                    f"{invoice_label(existing)} already covers this period "
                    f"({period_start} to {period_end}). Generate another only if you meant to."
                ),
            )
    # Counted from today when billing a past period; counting from the period end made
    # any invoice raised more than 30 days after it overdue the moment it was created.
    today = datetime.now(_company_zone(company)).date()
    due = due_date or max(period_end, today) + timedelta(days=30)
    inv = Invoice(
        company_id=company.id,
        client_id=client_id,
        period_start=period_start,
        period_end=period_end,
        billing_month=billing_month,
        invoice_date=today,
        invoice_number=invoice_number,
        billed_site_id=site_id or None,
        billed_contractor_id=billed.id if billed is not None else None,
        due_date=due,
        total=0,
        subtotal=0,
        tax_rate=DEFAULT_INVOICE_VAT_RATE,
        tax_amount=0,
        status="draft",
        currency=normalize_invoice_currency(currency),
        notes=default_invoice_notes(today, due),
    )
    from app.services import client_bank_service

    if client:
        account = client_bank_service.get_default_account(db, client.id, company.id)
        client_bank_service.apply_account_to_invoice(db, inv, account=account, company=company if not account else None)
    else:
        client_bank_service.apply_account_to_invoice(db, inv, account=None, company=company)
    db.add(inv)
    db.flush()
    _add_rota_lines(db, company.id, inv, details, sites, client, allowance_inv)
    recalc_invoice_totals(db, inv)
    db.commit()
    db.refresh(inv)
    log_invoice_audit(
        db,
        company.id,
        user_id,
        inv.id,
        "invoice_generated",
        {
            "client_id": client_id,
            "site_id": site_id,
            "bill_contractor_id": str(billed.id) if billed is not None else None,
            "period_start": str(period_start),
            "period_end": str(period_end),
            "billing_month": str(billing_month) if billing_month else None,
            "source": "rota",
            "break_mode": break_mode,
            "filters": {
                k: str(v)
                for k, v in (
                    ("contractor_id", contractor_id),
                    ("sub_contractor_id", sub_contractor_id),
                    ("guard_id", guard_id),
                    ("job_title", job_title),
                )
                if v
            }
            or None,
        },
    )
    db.commit()
    return inv


# Backward-compatible alias — generation no longer reads Assignment rows.
generate_from_assignments = generate_from_rota


def _is_rota_line(ln: InvoiceLine) -> bool:
    """A line generation wrote: a rota shift (staff and date, not picked by hand) or a
    standing invoice allowance. Lines typed in by hand are anything else."""
    if ln.guard_id and ln.shift_date and not ln.show_staff:
        return True
    return (
        not ln.guard_id
        and not ln.shift_date
        and float(ln.allowance_amount or 0) > 0
        and (ln.description or "").startswith("Allowance: ")
    )


def rota_generation_meta(db: Session, company_id: int, invoice_id: int) -> Optional[Dict[str, Any]]:
    """How an invoice was generated from the rota (client/site, filters, break mode), or
    None for an invoice that was not generated."""
    row = (
        db.query(AuditLog)
        .filter(
            AuditLog.company_id == company_id,
            AuditLog.entity_type == "invoice",
            AuditLog.entity_id == invoice_id,
            AuditLog.action == "invoice_generated",
        )
        .order_by(AuditLog.id.desc())
        .first()
    )
    if not row:
        return None
    try:
        meta = json.loads(row.meta) if isinstance(row.meta, str) else (row.meta or {})
    except (TypeError, ValueError):
        meta = {}
    return meta if isinstance(meta, dict) else {}


def regenerate_from_rota(db: Session, invoice_id: int, user_id: int, period_start: date, period_end: date) -> Invoice:
    """Rebuild a generated invoice's rota lines for a new period.

    Uses the same client or site, filters and break setting it was first generated with.
    Only the lines generation wrote (rota shifts and standing allowances) are replaced;
    lines typed in by hand stay, as do the number, customer, notes, PO, bank and VAT.
    """
    inv = get_invoice(db, invoice_id, user_id)
    company = get_company_by_user_id(db, user_id)
    meta = rota_generation_meta(db, company.id, inv.id)
    if meta is None:
        raise HTTPException(status_code=400, detail="This invoice was not generated from the rota, so it cannot be re-generated.")
    if period_start > period_end:
        raise HTTPException(status_code=400, detail="Period start cannot be after period end")
    if inv.status == "cancelled":
        raise HTTPException(status_code=400, detail="A cancelled invoice cannot be re-generated.")
    # Money already taken against the old figures would no longer match the bill.
    if db.query(Payment.id).filter(Payment.invoice_id == inv.id, Payment.deleted_at.is_(None)).first():
        raise HTTPException(status_code=400, detail="This invoice has payments recorded. Revert the payments before re-generating it.")
    if db.query(CreditNote.id).filter(CreditNote.invoice_id == inv.id, CreditNote.deleted_at.is_(None)).first():
        raise HTTPException(status_code=400, detail="This invoice has a credit note. Remove the credit note before re-generating it.")

    site_id = meta.get("site_id") or None
    client_id = meta.get("client_id") or inv.client_id
    site = None
    billed = None
    if meta.get("bill_contractor_id"):
        billed = _billed_contractor(db, company.id, meta["bill_contractor_id"])
        site_id = client_id = None
        sites = _contractor_sites(db, company.id, billed)
        if not sites:
            raise HTTPException(status_code=400, detail="No published rota shifts found for this contractor: no sites are assigned to it.")
    elif site_id:
        site = db.query(Site).filter(Site.id == site_id, Site.company_id == company.id).first()
        if not site:
            raise HTTPException(status_code=404, detail="The site this invoice was generated for no longer exists.")
        sites = [site]
        client_id = site.client_id
    else:
        sites = db.query(Site).filter(Site.company_id == company.id, Site.client_id == client_id).all() if client_id else []
        if not sites:
            raise HTTPException(status_code=400, detail="No published rota shifts found for this client: it has no sites on the rota.")
    client = db.query(Client).filter(Client.id == client_id, Client.company_id == company.id).first() if client_id else None

    filters = meta.get("filters") or {}
    scope = resolve_work_scope(
        db,
        company.id,
        contractor_id=filters.get("contractor_id"),
        sub_contractor_id=filters.get("sub_contractor_id"),
        guard_id=int(filters["guard_id"]) if filters.get("guard_id") else None,
        job_title=filters.get("job_title"),
    )
    break_mode = (meta.get("break_mode") or "shift").strip().lower()
    if break_mode not in INVOICE_BREAK_MODES:
        break_mode = "shift"
    details = _rota_invoice_shift_lines(
        db,
        company.id,
        period_start,
        period_end,
        client_id=client_id,
        site_id=site_id,
        scope=scope,
        break_mode=break_mode,
        site_ids=[s.id for s in sites] if billed is not None else None,
    )
    if not details:
        raise HTTPException(
            status_code=400,
            detail=(
                f"No published rota shifts found for {'this contractor' if billed is not None else 'this site' if client is None else 'this client'} "
                f"from {period_start:%d/%m/%Y} to {period_end:%d/%m/%Y}. Nothing was changed."
            ),
        )

    old_period = (inv.period_start, inv.period_end)
    removed = 0
    for ln in list(inv.lines):
        if _is_rota_line(ln):
            db.delete(ln)
            removed += 1
        else:
            # Back to the grouped-by-day layout: the old arrangement was of the old shifts.
            ln.position = None
    db.flush()
    allowance_inv = db.query(Allowance).filter(Allowance.company_id == company.id, Allowance.in_invoice == True).all()
    _add_rota_lines(db, company.id, inv, details, sites, client, allowance_inv)
    inv.billing_month = shifted_month(inv, inv.period_end, period_end)
    inv.period_start = period_start
    inv.period_end = period_end
    inv.period_auto = False
    db.flush()
    db.expire(inv, ["lines"])
    recalc_invoice_totals(db, inv)
    # An issued invoice's ledger entry carries its old total: post it again.
    if inv.status != "draft":
        from app.services import accounting_service

        if accounting_service.unpost(db, company.id, "invoice", inv.id):
            accounting_service.post_invoice_issued(db, company.id, inv)
    db.commit()
    db.refresh(inv)
    log_invoice_audit(
        db,
        company.id,
        user_id,
        inv.id,
        "invoice_regenerated",
        {
            "from_period": [str(old_period[0]) if old_period[0] else None, str(old_period[1]) if old_period[1] else None],
            "period_start": str(period_start),
            "period_end": str(period_end),
            "lines_replaced": removed,
            "lines_added": len(details),
        },
    )
    db.commit()
    return inv


def update_invoice_status(db: Session, invoice_id: int, status: str, user_id: int, notify: bool = True) -> Invoice:
    inv = get_invoice(db, invoice_id, user_id)
    company = get_company_by_user_id(db, user_id)
    prev = inv.status
    if status == "draft" and prev != "draft":
        # Unsending: refuse while money or credit is recorded against it, else the
        # ledger and the invoice would disagree. Revert payments first.
        from app.models import CreditNote, Payment as _Payment

        has_pay = db.query(_Payment.id).filter(
            _Payment.invoice_id == inv.id, _Payment.deleted_at.is_(None)
        ).first()
        if has_pay:
            raise HTTPException(
                status_code=400,
                detail="This invoice has payments recorded. Revert the payments before marking it as draft.",
            )
        has_cn = db.query(CreditNote.id).filter(
            CreditNote.invoice_id == inv.id, CreditNote.deleted_at.is_(None)
        ).first()
        if has_cn:
            raise HTTPException(
                status_code=400,
                detail="This invoice has a credit note. Remove the credit note before marking it as draft.",
            )
        from app.services import accounting_service

        # Back out the "invoice issued" entry; marking it sent again re-posts it.
        accounting_service.unpost(db, company.id, "invoice", inv.id)
    inv.status = status
    if status == "draft":
        inv.sent_at = None
    elif status != "cancelled" and inv.sent_at is None:
        inv.sent_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(inv)
    log_invoice_audit(db, company.id, user_id, inv.id, "status_changed", {"from": prev, "to": status})
    db.commit()
    if status in ("issued", "sent") and prev not in ("issued", "sent"):
        try:
            from app.services import accounting_service
            accounting_service.post_invoice_issued(db, company.id, inv)
        except Exception:
            pass
    if notify and status == "sent" and prev != "sent":
        from app.services import sms_trigger_service, email_trigger_service
        sms_trigger_service.notify_invoice_sent(db, user_id, inv)
        email_trigger_service.notify_invoice_sent(db, user_id, inv)
    return inv


def _reminder_invoice(db: Session, invoice_id: int, user_id: int):
    """The invoice and its outstanding balance, if a reminder may be sent for it."""
    from app.services.invoice_payment_service import invoice_balance_due

    inv = get_invoice(db, invoice_id, user_id)
    company = get_company_by_user_id(db, user_id)
    today = datetime.now(_company_zone(company)).date()
    past_due = (
        inv.status in ("sent", "unpaid", "partial") and inv.due_date is not None and inv.due_date < today
    )
    if inv.status != "overdue" and not past_due:
        raise HTTPException(status_code=400, detail="Reminders can only be sent for overdue invoices")
    balance = invoice_balance_due(db, inv)
    if balance <= 0:
        raise HTTPException(status_code=400, detail="This invoice has no balance outstanding")
    return inv, balance


def preview_overdue_reminder(db: Session, invoice_id: int, user_id: int) -> dict:
    """The reminder email for an overdue invoice, built but not sent."""
    from app.services import email_trigger_service

    inv, balance = _reminder_invoice(db, invoice_id, user_id)
    msg = email_trigger_service.build_payment_reminder(db, user_id, inv, balance, preview=True)
    return {
        "recipient": msg["recipient"],
        "subject": msg["subject"],
        "body": msg["body"],
        "balance": balance,
        "currency": (inv.currency or "GBP").upper(),
    }


def send_overdue_reminder(db: Session, invoice_id: int, user_id: int, to_email: Optional[str] = None) -> str:
    """Email the client a reminder for an overdue invoice and return the recipient."""
    from app.services import email_trigger_service

    inv, balance = _reminder_invoice(db, invoice_id, user_id)
    company = get_company_by_user_id(db, user_id)
    recipient = email_trigger_service.send_payment_reminder(db, user_id, inv, balance, to_email)
    log_invoice_audit(db, company.id, user_id, inv.id, "reminder_sent", {"recipient": recipient, "balance": balance})
    db.commit()
    return recipient


def duplicate_invoice(db: Session, invoice_id: int, user_id: int) -> Invoice:
    """Copy an invoice as a new draft dated today.

    The copy takes the next number in the source's own sequence (its client's, or its
    billed site's) and keeps the billed site, so the sequence carries on rather than the
    copy appearing unnumbered and outside it.
    """
    src = get_invoice(db, invoice_id, user_id)
    company = get_company_by_user_id(db, user_id)
    billed_site_id = getattr(src, "billed_site_id", None)
    # The copy is for the next period of the same length (a weekly invoice becomes next
    # week's), and dated lines move with it, so it is not a second bill for the same work.
    shift = timedelta(0)
    if src.period_start and src.period_end and src.period_end >= src.period_start:
        shift = timedelta(days=(src.period_end - src.period_start).days + 1)
    number, _ = next_invoice_number(db, company.id, client_id=src.client_id, site_id=billed_site_id, contractor_id=src.billed_contractor_id)
    today = _today_in_zone()
    due = src.due_date
    if src.due_date and src.invoice_date:
        # Keep the source's payment terms rather than a due date that may already be past.
        due = today + (src.due_date - src.invoice_date)
    inv = Invoice(
        company_id=company.id,
        client_id=src.client_id,
        billed_site_id=billed_site_id,
        billed_contractor_id=src.billed_contractor_id,
        client_bank_account_id=src.client_bank_account_id,
        invoice_number=number,
        period_start=src.period_start + shift if src.period_start else None,
        period_end=src.period_end + shift if src.period_end else None,
        billing_month=shifted_month(src, src.period_end, src.period_end + shift if src.period_end else None),
        invoice_date=today,
        due_date=due,
        po_number=src.po_number,
        notes=src.notes,
        rota_review=src.rota_review,
        payee_account_name=src.payee_account_name,
        payee_bank_name=src.payee_bank_name,
        payee_sort_code=src.payee_sort_code,
        payee_account_number=src.payee_account_number,
        payee_iban=src.payee_iban,
        payee_swift_code=src.payee_swift_code,
        column_headers_json=src.column_headers_json,
        subtotal=src.subtotal,
        tax_rate=src.tax_rate,
        tax_amount=src.tax_amount,
        total=src.total,
        status="draft",
        currency=normalize_invoice_currency(getattr(src, "currency", None)),
    )
    db.add(inv)
    db.flush()
    for ln in sorted(src.lines, key=lambda x: x.id):
        db.add(
            InvoiceLine(
                invoice_id=inv.id,
                site_id=ln.site_id,
                guard_id=ln.guard_id,
                shift_date=ln.shift_date + shift if ln.shift_date else None,
                shift_start=ln.shift_start,
                shift_end=ln.shift_end,
                description=ln.description,
                service_detail=ln.service_detail,
                quantity=ln.quantity,
                hours=ln.hours,
                rate=ln.rate,
                amount=ln.amount,
                allowance_amount=ln.allowance_amount or 0,
                show_staff=getattr(ln, "show_staff", None),
                break_minutes=getattr(ln, "break_minutes", None),
                position=ln.position,
            )
        )
    db.flush()
    recalc_invoice_totals(db, inv)
    db.commit()
    db.refresh(inv)
    log_invoice_audit(
        db, company.id, user_id, inv.id, "invoice_duplicated",
        {"source_id": invoice_id, "invoice_number": number},
    )
    db.commit()
    return inv


def delete_invoice(db: Session, invoice_id: int, user_id: int) -> None:
    company = get_company_by_user_id(db, user_id)
    inv = db.query(Invoice).filter(Invoice.id == invoice_id, Invoice.company_id == company.id).first()
    if not inv:
        raise HTTPException(status_code=404, detail="Invoice not found")
    log_invoice_audit(db, company.id, user_id, invoice_id, "invoice_deleted", {})
    related_payments = (
        db.query(Payment).filter(Payment.invoice_id == invoice_id, Payment.company_id == company.id).all()
    )
    related_credits = (
        db.query(CreditNote)
        .filter(CreditNote.invoice_id == invoice_id, CreditNote.company_id == company.id)
        .all()
    )
    for row in related_payments:
        _bin_archive(row, user_id)
    for row in related_credits:
        _bin_archive(row, user_id)
    _bin_archive(inv, user_id)
    db.commit()


def get_invoice_audit_logs(db: Session, invoice_id: int, user_id: int) -> List[Dict[str, Any]]:
    company = get_company_by_user_id(db, user_id)
    inv = db.query(Invoice).filter(Invoice.id == invoice_id, Invoice.company_id == company.id).first()
    if not inv:
        raise HTTPException(status_code=404, detail="Invoice not found")
    rows = (
        db.query(AuditLog, User)
        .outerjoin(User, AuditLog.user_id == User.id)
        .filter(AuditLog.entity_type == "invoice", AuditLog.entity_id == invoice_id, AuditLog.company_id == company.id)
        .order_by(AuditLog.created_at.desc())
        .all()
    )
    out = []
    for al, u in rows:
        meta = None
        if al.meta:
            try:
                meta = json.loads(al.meta)
            except json.JSONDecodeError:
                meta = None
        out.append(
            {
                "id": al.id,
                "created_at": al.created_at,
                "user_id": al.user_id,
                "user_name": u.full_name if u else None,
                "action": al.action,
                "meta": meta,
            }
        )
    return out
