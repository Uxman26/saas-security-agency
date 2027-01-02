from __future__ import annotations

from app.services.invoice_pdf import company_full_address
from typing import List, Optional
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from fastapi import status as http_status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import Response
from pydantic import BaseModel, ValidationError
from sqlalchemy.orm import Session
from uuid import UUID
from datetime import date
from app.database import get_db
from app.models import AuditLog, User, Invoice, InvoiceLine, Payment, CreditNote
from app.schemas import (
    InvoiceCreate,
    InvoiceResponse,
    InvoiceLineBase,
    InvoiceLineResponse,
    InvoiceUpdate,
    InvoiceLineOrder,
    InvoiceLineUpdate,
    InvoiceAuditEntry,
    InvoiceStatementResponse,
    PaymentResponse,
    CreditNoteResponse,
    SendPaymentDocumentRequest,
    InvoiceEmailPreviewRequest,
)
from app.rbac import require_module, require_internal_module, user_has_permission_db
from app.services import invoice_service, payment_documents
from app.services.invoice_pdf import render_invoice_pdf
from app.services.invoice_billto import saved_cc
from app.services.invoice_month import invoice_month, month_param
from app.services.invoice_statement_email import preview_statement_email, send_statement_email
from app.services.invoice_statement_service import build_statement
from app.services.invoice_statement_pdf import render_statement_pdf
from app.services.invoice_payment_service import (
    batch_invoice_settlements,
    invoice_amount_paid,
    invoice_credit_applied,
    invoice_balance_due,
)
from app.services.company_profile_service import company_logo_url
from app.services.invoice_ref import invoice_filename, invoice_label, invoice_no
from app.services.invoice_billto import billing_party, client_visible_rota_review

router = APIRouter(prefix="/invoices", tags=["invoices"])


def _site_stand_in_name(inv: Invoice, db: Session | None = None) -> Optional[str]:
    """The site an invoice with no client is billed against, by name.

    List responses load with noload(Invoice.lines), so fall back to a direct lookup —
    otherwise the Customer column would be blank for every client-less invoice.
    """
    for ln in sorted(inv.lines, key=lambda x: x.id):
        site = getattr(ln, "site", None)
        if site and site.name:
            return site.name
    if db is not None:
        from app.models import Site

        row = (
            db.query(Site.name)
            .join(InvoiceLine, InvoiceLine.site_id == Site.id)
            .filter(InvoiceLine.invoice_id == inv.id)
            .order_by(InvoiceLine.id)
            .first()
        )
        if row:
            return row[0]
    return None


def _bill_site(inv: Invoice, db: Session | None = None):
    """The site a client-less invoice is addressed to: its billed site, else its first line's."""
    from app.models import Site

    site_id = getattr(inv, "billed_site_id", None)
    if site_id and db is not None:
        row = db.query(Site).filter(Site.id == site_id).first()
        if row:
            return row
    for ln in sorted(inv.lines, key=lambda x: x.id):
        site = getattr(ln, "site", None)
        if site:
            return site
    return None


def _shift_timing(ln: InvoiceLine) -> Optional[str]:
    start = (ln.shift_start or "").strip()
    end = (ln.shift_end or "").strip()
    if start and end:
        return f"{start} - {end}"
    if start or end:
        return start or end
    return None


def _default_cc(inv: Invoice, cl, bs, db: Session | None) -> list[str]:
    """CC addresses saved on the client and the billed site, de-duplicated (max 10)."""
    site = bs
    if inv.billed_contractor is not None:
        return []
    if site is None and db is not None:
        from app.models import Site

        site_id = getattr(inv, "billed_site_id", None)
        if site_id:
            site = db.query(Site).filter(Site.id == site_id).first()
        elif cl is None:
            site = _bill_site(inv, db)
    return saved_cc(cl, site)


def _last_recipients(db: Session, ids: list[int]) -> dict[int, tuple[str, list[str]]]:
    """Per invoice, the To and CC of the latest email of the invoice itself (from the audit log)."""
    if not ids:
        return {}
    import json

    rows = (
        db.query(AuditLog.entity_id, AuditLog.meta)
        .filter(
            AuditLog.entity_type == "invoice",
            AuditLog.entity_id.in_(ids),
            AuditLog.action == "invoice_emailed",
        )
        .order_by(AuditLog.created_at.asc(), AuditLog.id.asc())
        .all()
    )
    out: dict[int, tuple[str, list[str]]] = {}
    for entity_id, meta in rows:
        try:
            data = json.loads(meta) if meta else {}
        except Exception:
            continue
        to = (data.get("recipient") or "").strip() if isinstance(data, dict) else ""
        if to:
            cc = [str(a).strip() for a in (data.get("cc") or []) if str(a).strip()]
            out[entity_id] = (to, cc[:10])  # later rows overwrite: the newest wins
    return out


def _serialize_invoice(
    inv: Invoice,
    include_lines: bool,
    db: Session | None = None,
    settlements: tuple[float, float] | None = None,
    recipients: tuple[str, list[str]] | None = None,
) -> InvoiceResponse:
    # The list passes these in (one batched query); a single invoice looks them up here.
    if recipients is None and db is not None and include_lines:
        recipients = _last_recipients(db, [inv.id]).get(inv.id)
    last_to, last_cc = recipients if recipients else (None, [])
    rota_generated = False
    if db is not None and include_lines:
        rota_generated = invoice_service.rota_generation_meta(db, inv.company_id, inv.id) is not None
    lines_out: list[InvoiceLineResponse] = []
    if include_lines:
        for ln in invoice_service.ordered_lines(inv.lines):
            site = getattr(ln, "site", None)
            g = getattr(ln, "guard", None)
            lines_out.append(
                InvoiceLineResponse(
                    id=ln.id,
                    invoice_id=ln.invoice_id,
                    site_id=ln.site_id,
                    shift_date=ln.shift_date,
                    shift_start=ln.shift_start,
                    shift_end=ln.shift_end,
                    description=ln.description,
                    service_detail=ln.service_detail,
                    quantity=ln.quantity,
                    guard_id=ln.guard_id,
                    hours=ln.hours,
                    rate=ln.rate,
                    amount=ln.amount,
                    allowance_amount=ln.allowance_amount,
                    created_at=ln.created_at,
                    site_name=site.name if site else None,
                    guard_name=g.full_name if g else None,
                    show_staff=bool(getattr(ln, "show_staff", None)),
                    break_minutes=getattr(ln, "break_minutes", None),
                    shift_timing=_shift_timing(ln),
                    position=ln.position,
                )
            )
    co = inv.company
    cl = inv.client
    # The site an invoice is billed to (or, with no client, the site standing in for one).
    ct = inv.billed_contractor if cl is None else None
    bs = _bill_site(inv, db) if include_lines and ct is None and (cl is None or getattr(inv, "billed_site_id", None)) else None
    if cl is not None and bs is not None and bs.id != getattr(inv, "billed_site_id", None):
        bs = None
    party = billing_party(cl, bs, ct) if include_lines else None
    admin = None
    if db and co:
        admin = db.query(User).filter(User.id == co.admin_id).first()
    company_email = None
    company_phone = None
    company_address = None
    company_website = None
    company_registration_number = None
    company_vat_number = None
    company_logo_url_val = None
    account_name = None
    bank_name = None
    sort_code = None
    account_number = None
    iban = None
    swift_code = None
    if co:
        company_email = (co.email or "").strip() or (admin.email if admin else None)
        company_phone = co.phone
        company_address = company_full_address(co) or None
        company_website = co.website
        company_registration_number = co.registration_number
        company_vat_number = co.vat_number
        company_logo_url_val = company_logo_url(co)
        account_name = inv.payee_account_name or co.account_name
        bank_name = inv.payee_bank_name or co.bank_name
        sort_code = inv.payee_sort_code or co.sort_code
        account_number = inv.payee_account_number or co.account_number
        iban = inv.payee_iban or co.iban
        swift_code = inv.payee_swift_code or co.swift_code
    if settlements is not None:
        paid, credited = settlements
    elif db:
        paid = invoice_amount_paid(db, inv.id)
        credited = invoice_credit_applied(db, inv.id)
    else:
        paid, credited = 0.0, 0.0
    payments_out = []
    credit_notes_out = []
    if db and include_lines:
        for p in (
            db.query(Payment)
            .filter(Payment.invoice_id == inv.id, Payment.deleted_at.is_(None))
            .order_by(Payment.paid_at.desc())
            .all()
        ):
            payments_out.append(
                PaymentResponse(
                    id=p.id,
                    company_id=p.company_id,
                    invoice_id=p.invoice_id,
                    amount=p.amount,
                    method=p.method,
                    account_id=p.account_id,
                    memo=p.memo,
                    paid_at=p.paid_at,
                    created_at=p.created_at,
                )
            )
        for cn in (
            db.query(CreditNote)
            .filter(CreditNote.invoice_id == inv.id, CreditNote.deleted_at.is_(None))
            .order_by(CreditNote.credit_date.desc(), CreditNote.id.desc())
            .all()
        ):
            credit_notes_out.append(
                CreditNoteResponse(
                    id=cn.id,
                    company_id=cn.company_id,
                    invoice_id=cn.invoice_id,
                    client_id=cn.client_id,
                    site_id=cn.site_id,
                    number=cn.number,
                    credit_date=cn.credit_date,
                    reason=cn.reason,
                    description=cn.description,
                    subtotal=cn.subtotal or 0,
                    tax_rate=cn.tax_rate or 0,
                    tax_amount=cn.tax_amount or 0,
                    total=cn.total or 0,
                    status=cn.status,
                    created_at=cn.created_at,
                    updated_at=cn.updated_at,
                    invoice_number=invoice_no(inv),
                    client_name=cl.name if cl else None,
                    site_name=cn.site.name if getattr(cn, "site", None) else None,
                )
            )
    total = float(inv.total or 0)
    balance = (
        invoice_balance_due(db, inv, paid=paid, credited=credited)
        if db
        else round(max(0, total - paid - credited), 2)
    )
    return InvoiceResponse(
        id=inv.id,
        company_id=inv.company_id,
        client_id=inv.client_id,
        billed_site_id=getattr(inv, "billed_site_id", None),
        billed_contractor_id=inv.billed_contractor_id,
        period_start=inv.period_start,
        period_end=inv.period_end,
        invoice_date=inv.invoice_date or (inv.created_at.date() if inv.created_at else None),
        invoice_number=getattr(inv, "invoice_number", None),
        invoice_date_blank=inv.invoice_date is None,
        period_auto=bool(getattr(inv, "period_auto", False)),
        billing_month=invoice_month(inv),
        billing_month_set=inv.billing_month is not None,
        total=inv.total,
        status=inv.status,
        due_date=inv.due_date,
        po_number=inv.po_number,
        notes=inv.notes,
        rota_review=client_visible_rota_review(inv.rota_review) or None,
        client_bank_account_id=inv.client_bank_account_id,
        tax_rate=inv.tax_rate or 0,
        subtotal=inv.subtotal or 0,
        tax_amount=inv.tax_amount or 0,
        currency=(getattr(inv, "currency", None) or "GBP").upper(),
        pdf_path=inv.pdf_path,
        created_at=inv.created_at,
        updated_at=inv.updated_at,
        client_name=inv.customer_name or _site_stand_in_name(inv, db),
        company_name=co.name if co else None,
        company_email=company_email,
        company_phone=company_phone,
        company_address=company_address,
        company_website=company_website,
        company_registration_number=company_registration_number,
        company_vat_number=company_vat_number,
        company_logo_url=company_logo_url_val,
        account_name=account_name,
        bank_name=bank_name,
        sort_code=sort_code,
        account_number=account_number,
        iban=iban,
        swift_code=swift_code,
        client_email=cl.email if cl else ct.contact_email if ct else (bs.contact_email if bs else None),
        default_cc=_default_cc(inv, cl, bs, db),
        last_sent_to=last_to,
        last_sent_cc=last_cc,
        rota_generated=rota_generated,
        client_phone=cl.phone if cl else (ct.contact_phone or ct.mobile) if ct else (bs.contact_phone if bs else None),
        client_address=cl.address if cl else (bs.address if bs else None),
        client_town=getattr(cl, "town_city", None) if cl else ct.town_city if ct else (bs.town_city if bs else None),
        client_postcode=cl.postcode if cl else ct.postcode if ct else (bs.postcode if bs else None),
        client_contact_person=cl.contact_person if cl else ct.contact_person if ct else (bs.contact_person if bs else None),
        bill_to_name=party["name"] if party else None,
        bill_to_address=party["address"] if party else None,
        lines=lines_out,
        amount_paid=paid,
        credit_applied=credited,
        balance_due=balance,
        payments=payments_out,
        credit_notes=credit_notes_out,
        column_headers=_column_headers(inv),
    )


def _column_headers(inv: Invoice) -> dict | None:
    raw = getattr(inv, "column_headers_json", None)
    if not raw:
        return None
    try:
        import json
        data = json.loads(raw) if isinstance(raw, str) else raw
        return data if isinstance(data, dict) else None
    except Exception:
        return None


@router.post("", response_model=InvoiceResponse, status_code=status.HTTP_201_CREATED)
def create_invoice(
    data: InvoiceCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "create")),
):
    inv = invoice_service.create_invoice(db, data, current_user.id, fill_blanks=False)
    inv = invoice_service.get_invoice(db, inv.id, current_user.id)
    return _serialize_invoice(inv, True, db)


@router.post("/generate", response_model=InvoiceResponse)
def generate_invoice(
    period_start: date,
    period_end: date,
    client_id: Optional[int] = None,
    site_id: Optional[int] = None,
    contractor_id: Optional[str] = None,
    sub_contractor_id: Optional[str] = None,
    guard_id: Optional[int] = None,
    job_title: Optional[str] = None,
    force: bool = False,
    break_mode: str = "shift",
    currency: str = "GBP",
    due_date: Optional[date] = None,
    invoice_number: Optional[str] = None,
    bill_contractor_id: Optional[UUID] = None,
    billing_month: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "generate")),
):
    """Generate from published rota shifts. By client this covers all of the client's
    sites, and by contractor (``bill_contractor_id``) all of the contractor's; the contractor, sub-contractor, staff and job title filters narrow it.

    ``break_mode`` sets the client's chargeable hours apart from staff pay: ``shift``
    follows each shift's "Invoice without break" setting, ``without_break`` bills every
    shift's full span, ``deduct`` takes the staff break off every shift.

    ``billing_month`` ("2026-11") is the month the work belongs to; left out, the month
    the period ends in."""
    inv = invoice_service.generate_from_rota(
        db,
        period_start,
        period_end,
        current_user.id,
        client_id=client_id,
        site_id=site_id,
        contractor_id=contractor_id,
        sub_contractor_id=sub_contractor_id,
        guard_id=guard_id,
        job_title=job_title,
        force=force,
        break_mode=break_mode,
        currency=currency,
        due_date=due_date,
        invoice_number=invoice_number,
        bill_contractor_id=bill_contractor_id,
        billing_month=month_param(billing_month),
    )
    inv = invoice_service.get_invoice(db, inv.id, current_user.id)
    return _serialize_invoice(inv, True, db)


class RegenerateRequest(BaseModel):
    period_start: date
    period_end: date


@router.post("/{invoice_id}/regenerate", response_model=InvoiceResponse)
def regenerate_invoice(
    invoice_id: int,
    body: RegenerateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "generate")),
):
    """Rebuild a rota-generated invoice's rota lines for a new period (hand-added lines stay)."""
    inv = invoice_service.regenerate_from_rota(db, invoice_id, current_user.id, body.period_start, body.period_end)
    inv = invoice_service.get_invoice(db, inv.id, current_user.id)
    return _serialize_invoice(inv, True, db)


@router.get("/next-number")
def next_invoice_number(
    client_id: Optional[int] = None,
    site_id: Optional[int] = None,
    contractor_id: Optional[UUID] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "view")),
):
    """The next number in this client's (or billed site's) sequence, and the last one used.
    Both are null until the first invoice for it is given a number by hand."""
    from app.services.company_service import get_company_by_user_id

    company = get_company_by_user_id(db, current_user.id)
    nxt, last = invoice_service.next_invoice_number(db, company.id, client_id=client_id, site_id=site_id, contractor_id=contractor_id)
    # The account this customer was last invoiced into: the form starts there, and on
    # the company's default account when the customer has no earlier invoice.
    last_bank = invoice_service.last_bank_choice(db, company.id, client_id=client_id, site_id=site_id, contractor_id=contractor_id)
    return {"next_number": nxt, "last_number": last, "last_bank": last_bank}


@router.get("/statement", response_model=InvoiceStatementResponse)
def get_statement(
    date_from: date,
    date_to: date,
    client_id: Optional[int] = None,
    site_id: Optional[int] = None,
    statement_type: str = "all",
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("invoices", "view")),
):
    return build_statement(
        db,
        current_user.id,
        client_id=client_id,
        site_id=site_id,
        date_from=date_from,
        date_to=date_to,
        statement_type=statement_type,
    )


@router.get("/statement/pdf")
def statement_pdf(
    date_from: date,
    date_to: date,
    client_id: Optional[int] = None,
    site_id: Optional[int] = None,
    statement_type: str = "all",
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("invoices", "pdf_download")),
):
    data = build_statement(
        db,
        current_user.id,
        client_id=client_id,
        site_id=site_id,
        date_from=date_from,
        date_to=date_to,
        statement_type=statement_type,
    )
    body = render_statement_pdf(data)
    return Response(
        content=body,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{data["filename"]}"'},
    )


@router.post("/statement/email-preview")
def preview_statement(
    data: InvoiceEmailPreviewRequest,
    date_from: date,
    date_to: date,
    client_id: Optional[int] = None,
    site_id: Optional[int] = None,
    statement_type: str = "all",
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "send")),
):
    """The statement email as it would be sent, for the Send dialog. Sends nothing."""
    statement = build_statement(
        db,
        current_user.id,
        client_id=client_id,
        site_id=site_id,
        date_from=date_from,
        date_to=date_to,
        statement_type=statement_type,
    )
    return preview_statement_email(db, current_user.id, statement, data.message)


@router.post("/statement/send")
def send_statement(
    data: SendPaymentDocumentRequest,
    date_from: date,
    date_to: date,
    client_id: Optional[int] = None,
    site_id: Optional[int] = None,
    statement_type: str = "all",
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "send")),
):
    """Email the statement PDF to the address the user confirmed."""
    statement = build_statement(
        db,
        current_user.id,
        client_id=client_id,
        site_id=site_id,
        date_from=date_from,
        date_to=date_to,
        statement_type=statement_type,
    )
    cc = [str(a) for a in data.cc]
    recipient = send_statement_email(
        db, current_user.id, statement, data.to, cc, message=data.message, subject=data.subject
    )
    cc_note = f" (cc {len(cc)})" if cc else ""
    return {"message": f"Statement sent to {recipient}{cc_note}", "recipient": recipient}


@router.get("", response_model=List[InvoiceResponse])
def list_invoices(
    client_id: Optional[int] = None,
    status: Optional[str] = None,
    status_group: Optional[str] = None,
    due_from: Optional[date] = None,
    due_to: Optional[date] = None,
    search: Optional[str] = None,
    site_id: Optional[int] = None,
    contractor_id: Optional[str] = None,
    sub_contractor_id: Optional[str] = None,
    guard_id: Optional[int] = None,
    job_title: Optional[str] = None,
    billing_month: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("invoices", "view")),
):
    """Invoices matching any combination of the screen's filters. Picking a client
    already covers every site assigned to it."""
    rows = invoice_service.get_invoices(
        db,
        current_user.id,
        client_id=client_id,
        status=status,
        status_group=status_group,
        due_from=due_from,
        due_to=due_to,
        search=search,
        site_id=site_id,
        contractor_id=contractor_id,
        sub_contractor_id=sub_contractor_id,
        guard_id=guard_id,
        job_title=job_title,
        billing_month=month_param(billing_month),
    )
    ids = [inv.id for inv in rows]
    settlements = batch_invoice_settlements(db, ids)
    last_sent, last_paid = _last_activity(db, ids)
    receipts_sent = payment_documents.receipts_sent_at(db, ids)
    recipients = _last_recipients(db, ids)
    unpaid_pos = _unpaid_positions(db, rows[0].company_id) if rows else {}
    # The list skips the billed-site lookup; load those sites in one go so a site-billed
    # invoice still carries the site's email (send / receipt dialogs prefill from it).
    from app.models import Site

    site_ids = {i.billed_site_id for i in rows if getattr(i, "billed_site_id", None)}
    sites = {s.id: s for s in db.query(Site).filter(Site.id.in_(site_ids)).all()} if site_ids else {}
    out = []
    for inv in rows:
        item = _serialize_invoice(inv, False, db, settlements=settlements.get(inv.id), recipients=recipients.get(inv.id))
        site = sites.get(getattr(inv, "billed_site_id", None))
        if site is not None and not item.client_email:
            item.client_email = site.contact_email
        item.last_sent_at = last_sent.get(inv.id) or inv.sent_at
        item.last_paid_at = last_paid.get(inv.id)
        item.receipt_sent_at = receipts_sent.get(inv.id)
        pos = unpaid_pos.get(inv.id)
        if pos:
            item.unpaid_rank, item.unpaid_count = pos
        out.append(item)
    return out


UNPAID_STATUSES = ("sent", "unpaid", "overdue", "partial")


def _unpaid_positions(db: Session, company_id: int) -> dict[int, tuple[int, int]]:
    """invoice id -> (n, m): this is the customer's n-th of m unpaid invoices, oldest first.

    The customer is the client, or the billed site for an invoice with no client. Worked
    out over all the company's invoices, so it holds however the list is filtered.
    """
    rows = (
        db.query(Invoice.id, Invoice.client_id, Invoice.billed_site_id, Invoice.billed_contractor_id, Invoice.invoice_date)
        .filter(
            Invoice.company_id == company_id,
            Invoice.deleted_at.is_(None),
            Invoice.status.in_(UNPAID_STATUSES),
        )
        .all()
    )
    groups: dict = {}
    for r in rows:
        if r.client_id:
            key = ("c", r.client_id)
        elif r.billed_contractor_id:
            key = ("k", r.billed_contractor_id)
        else:
            key = ("s", r.billed_site_id) if r.billed_site_id else None
        if key is None:
            continue
        groups.setdefault(key, []).append(r)
    out: dict[int, tuple[int, int]] = {}
    for items in groups.values():
        items.sort(key=lambda r: (r.invoice_date is None, r.invoice_date or date.min, r.id))
        for n, r in enumerate(items, start=1):
            out[r.id] = (n, len(items))
    return out


def _last_activity(db: Session, ids: list[int]) -> tuple[dict, dict]:
    """Latest email (invoice or reminder) and latest payment per invoice, in two queries."""
    if not ids:
        return {}, {}
    from sqlalchemy import func

    sent = dict(
        db.query(AuditLog.entity_id, func.max(AuditLog.created_at))
        .filter(
            AuditLog.entity_type == "invoice",
            AuditLog.entity_id.in_(ids),
            AuditLog.action.in_(("invoice_emailed", "reminder_sent")),
        )
        .group_by(AuditLog.entity_id)
        .all()
    )
    paid = dict(
        db.query(Payment.invoice_id, func.max(Payment.paid_at))
        .filter(Payment.invoice_id.in_(ids), Payment.deleted_at.is_(None))
        .group_by(Payment.invoice_id)
        .all()
    )
    return sent, paid


@router.get("/{invoice_id}/audit", response_model=List[InvoiceAuditEntry])
def invoice_audit(
    invoice_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "audit_view")),
):
    raw = invoice_service.get_invoice_audit_logs(db, invoice_id, current_user.id)
    return [InvoiceAuditEntry(**r) for r in raw]


@router.get("/{invoice_id}/pdf")
def invoice_pdf(
    invoice_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("invoices", "pdf_download")),
):
    inv = invoice_service.get_invoice(db, invoice_id, current_user.id)
    lines = sorted(inv.lines, key=lambda x: x.id)
    admin = db.query(User).filter(User.id == inv.company.admin_id).first() if inv.company else None
    body = render_invoice_pdf(db, inv, inv.company, inv.client, list(lines), admin)
    return Response(
        content=body,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{invoice_filename(inv)}"'},
    )


@router.patch("/{invoice_id}", response_model=InvoiceResponse)
def patch_invoice(
    invoice_id: int,
    data: InvoiceUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "edit")),
):
    inv = invoice_service.update_invoice(db, invoice_id, data, current_user.id)
    inv = invoice_service.get_invoice(db, inv.id, current_user.id)
    return _serialize_invoice(inv, True, db)


@router.put("/{invoice_id}/lines/{line_id}", response_model=InvoiceLineResponse)
def update_line(
    invoice_id: int,
    line_id: int,
    data: InvoiceLineUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "line_edit")),
):
    line = invoice_service.update_invoice_line(db, invoice_id, line_id, data, current_user.id)
    db.refresh(line)
    site = line.site
    g = line.guard
    return InvoiceLineResponse(
        id=line.id,
        invoice_id=line.invoice_id,
        site_id=line.site_id,
        guard_id=line.guard_id,
        hours=line.hours,
        rate=line.rate,
        amount=line.amount,
        allowance_amount=line.allowance_amount,
        created_at=line.created_at,
        site_name=site.name if site else None,
        guard_name=g.full_name if g else None,
        show_staff=bool(getattr(line, "show_staff", None)),
        break_minutes=getattr(line, "break_minutes", None),
    )


@router.put("/{invoice_id}/line-order", response_model=InvoiceResponse)
def reorder_lines(
    invoice_id: int,
    data: InvoiceLineOrder,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "line_edit")),
):
    inv = invoice_service.reorder_invoice_lines(db, invoice_id, data.line_ids, current_user.id)
    return _serialize_invoice(inv, True, db)


@router.delete("/{invoice_id}/lines/{line_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_line(
    invoice_id: int,
    line_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "line_delete")),
):
    invoice_service.delete_invoice_line(db, invoice_id, line_id, current_user.id)


@router.post("/{invoice_id}/duplicate", response_model=InvoiceResponse, status_code=status.HTTP_201_CREATED)
def duplicate_invoice(
    invoice_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "duplicate")),
):
    inv = invoice_service.duplicate_invoice(db, invoice_id, current_user.id)
    return _serialize_invoice(inv, True, db)


@router.get("/{invoice_id}", response_model=InvoiceResponse)
def get_invoice(
    invoice_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("invoices", "view")),
):
    inv = invoice_service.get_invoice(db, invoice_id, current_user.id)
    item = _serialize_invoice(inv, True, db)
    item.receipt_sent_at = payment_documents.receipts_sent_at(db, [inv.id]).get(inv.id)
    return item


@router.post("/{invoice_id}/revert-payments", response_model=InvoiceResponse)
def revert_payments(
    invoice_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("payments", "delete")),
):
    from app.services import payment_service

    payment_service.revert_invoice_payments(db, invoice_id, current_user.id)
    return _serialize_invoice(invoice_service.get_invoice(db, invoice_id, current_user.id), True, db)


@router.patch("/{invoice_id}/status", response_model=InvoiceResponse)
def update_status(
    invoice_id: int,
    status: str,
    notify: bool = True,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "status_change")),
):
    # Moving an invoice to "sent" emails the client, so it needs the send permission on
    # top of the general status change.
    if (status or "").strip().lower() == "sent" and not user_has_permission_db(
        db, current_user, "invoices.send"
    ):
        raise HTTPException(
            status_code=http_status.HTTP_403_FORBIDDEN, detail="Insufficient permissions"
        )
    inv = invoice_service.update_invoice_status(db, invoice_id, status, current_user.id, notify=notify)
    inv = invoice_service.get_invoice(db, inv.id, current_user.id)
    return _serialize_invoice(inv, True, db)


class ReminderSendBody(BaseModel):
    to: Optional[str] = None


@router.get("/{invoice_id}/reminder-preview")
def preview_invoice_reminder(
    invoice_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "send")),
):
    """The reminder email (recipient, subject, HTML body) as it would go out, unsent."""
    return invoice_service.preview_overdue_reminder(db, invoice_id, current_user.id)


@router.post("/{invoice_id}/send-reminder")
def send_invoice_reminder(
    invoice_id: int,
    body: Optional[ReminderSendBody] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "send")),
):
    recipient = invoice_service.send_overdue_reminder(
        db, invoice_id, current_user.id, to_email=body.to if body else None
    )
    return {"message": f"Reminder sent to {recipient}", "recipient": recipient}


@router.get("/{invoice_id}/receipt/pdf")
def invoice_receipt_pdf(
    invoice_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("invoices", "pdf_download")),
):
    inv = invoice_service.get_invoice(db, invoice_id, current_user.id)
    body = payment_documents.render_invoice_receipt(db, inv)
    return Response(
        content=body,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{payment_documents.receipt_filename(inv)}"'},
    )


@router.post("/{invoice_id}/send")
def send_invoice(
    invoice_id: int,
    data: SendPaymentDocumentRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "send")),
):
    """Email the invoice PDF to the address the user confirmed, and mark it sent."""
    cc = [str(a) for a in data.cc]
    recipient = payment_documents.send_invoice_email(
        db, invoice_id, current_user.id, data.to, cc, message=data.message, subject=data.subject
    )
    cc_note = f" (cc {len(cc)})" if cc else ""
    return {"message": f"Invoice sent to {recipient}{cc_note}", "recipient": recipient}


@router.post("/{invoice_id}/send-with-files")
def send_invoice_with_files(
    invoice_id: int,
    data: str = Form(...),
    files: List[UploadFile] = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "send")),
):
    """As /send, with extra files attached. data is the /send body as a JSON string."""
    try:
        body = SendPaymentDocumentRequest.model_validate_json(data)
    except ValidationError as e:
        raise RequestValidationError(e.errors(include_context=False))
    extras = payment_documents.read_extra_attachments(files)
    cc = [str(a) for a in body.cc]
    recipient = payment_documents.send_invoice_email(
        db, invoice_id, current_user.id, body.to, cc, message=body.message, extra_attachments=extras,
        subject=body.subject,
    )
    cc_note = f" (cc {len(cc)})" if cc else ""
    files_note = f" with {len(extras)} extra file{'s' if len(extras) != 1 else ''}"
    return {"message": f"Invoice sent to {recipient}{cc_note}{files_note}", "recipient": recipient}


@router.post("/{invoice_id}/email-preview")
def preview_invoice_email(
    invoice_id: int,
    data: InvoiceEmailPreviewRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "send")),
):
    """The invoice email as it would be sent, for the Send dialog. Sends nothing."""
    return payment_documents.preview_invoice_email(
        db, invoice_id, current_user.id, data.message, data.attachment_names
    )


@router.post("/{invoice_id}/send-receipt")
def send_invoice_receipt(
    invoice_id: int,
    data: SendPaymentDocumentRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "send")),
):
    cc = [str(a) for a in data.cc]
    recipient = payment_documents.send_invoice_receipt(db, invoice_id, current_user.id, data.to, cc)
    cc_note = f" (cc {len(cc)})" if cc else ""
    return {"message": f"Receipt sent to {recipient}{cc_note}", "recipient": recipient}


@router.post("/{invoice_id}/lines", response_model=InvoiceLineResponse, status_code=status.HTTP_201_CREATED)
def add_line(
    invoice_id: int,
    data: InvoiceLineBase,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "line_create")),
):
    line = invoice_service.add_invoice_line(db, invoice_id, data, current_user.id)
    db.refresh(line)
    site = line.site
    g = line.guard
    return InvoiceLineResponse(
        id=line.id,
        invoice_id=line.invoice_id,
        site_id=line.site_id,
        guard_id=line.guard_id,
        hours=line.hours,
        rate=line.rate,
        amount=line.amount,
        allowance_amount=line.allowance_amount,
        created_at=line.created_at,
        site_name=site.name if site else None,
        guard_name=g.full_name if g else None,
        show_staff=bool(getattr(line, "show_staff", None)),
        break_minutes=getattr(line, "break_minutes", None),
    )


@router.delete("/{invoice_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_invoice(
    invoice_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("invoices", "delete")),
):
    invoice_service.delete_invoice(db, invoice_id, current_user.id)
    return None
