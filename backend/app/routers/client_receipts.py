"""Receipts: one list of every receipt the company has issued to its customers.

Two kinds sit side by side. Invoice receipts are drawn from the payments recorded on
invoices and are not stored. Custom receipts are typed in by hand, for money taken
without an invoice in the app, the way a custom invoice is raised without a rota.
"""
from __future__ import annotations

import json
import datetime as dt
from datetime import date
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import Client, ClientBankAccount, CompanyBankAccount, CustomReceipt, User
from app.rbac import require_internal_module
from app.schemas import SendPaymentDocumentRequest
from app.services import payment_documents as pd
from app.services.company_service import get_company_by_user_id
from app.services.invoice_currency import INVOICE_CURRENCIES

router = APIRouter(prefix="/client-receipts", tags=["receipts"])


class ReceiptItem(BaseModel):
    """One line, shaped like an invoice line: a date and times, hours at a rate, or a flat amount."""

    model_config = ConfigDict(populate_by_name=True)

    description: str = Field(default="", max_length=500)
    service_detail: Optional[str] = Field(default=None, max_length=500)
    # "date" in JSON; named line_date here so the field does not shadow the date type.
    line_date: Optional[dt.date] = Field(default=None, alias="date")
    start: Optional[str] = Field(default=None, max_length=5)
    end: Optional[str] = Field(default=None, max_length=5)
    break_minutes: Optional[int] = Field(default=None, ge=0, le=1440)
    quantity: Optional[float] = Field(default=None, ge=0, le=100_000)
    hours: Optional[float] = Field(default=None, ge=0, le=100_000)
    rate: Optional[float] = Field(default=None, ge=0, le=10_000_000)
    # The line total; worked out from hours x rate when both are given.
    amount: float = Field(default=0, ge=0, le=10_000_000)


class ReceiptStatusIn(BaseModel):
    status: Literal["paid", "part_paid", "pending"]
    amount_paid: Optional[float] = Field(default=None, ge=0, le=10_000_000)


class CustomReceiptIn(BaseModel):
    # Typed receipt number; blank = the next RCPT-0001 style number.
    receipt_number: Optional[str] = Field(default=None, max_length=50)
    client_id: Optional[int] = None
    customer_name: str = Field(min_length=1, max_length=255)
    customer_email: Optional[str] = Field(default=None, max_length=255)
    address: Optional[str] = Field(default=None, max_length=500)
    address_line_2: Optional[str] = Field(default=None, max_length=255)
    town_city: Optional[str] = Field(default=None, max_length=255)
    county: Optional[str] = Field(default=None, max_length=255)
    postcode: Optional[str] = Field(default=None, max_length=32)
    country: Optional[str] = Field(default=None, max_length=100)
    paid_on: date
    payment_method: Optional[str] = Field(default=None, max_length=50)
    currency: str = Field(default="GBP", max_length=3)
    items: list[ReceiptItem] = Field(min_length=1, max_length=100)
    tax_rate: float = Field(default=0, ge=0, le=100)
    status: Literal["paid", "part_paid", "pending"] = "paid"
    # Only for part_paid: the money received so far.
    amount_paid: Optional[float] = Field(default=None, ge=0, le=10_000_000)
    due_date: Optional[date] = None
    # "co:<id>", "cl:<id>" or empty for the company's default account, as on invoices.
    bank_account: Optional[str] = Field(default=None, max_length=32)
    notes: Optional[str] = Field(default=None, max_length=2000)


_ADDRESS_FIELDS = ("address", "address_line_2", "town_city", "county", "postcode", "country")


def _out(r: CustomReceipt) -> dict:
    return {
        "id": r.id,
        "reference": pd.custom_receipt_label(r),
        "receipt_number": r.receipt_number,
        "custom_number": r.custom_number or "",
        "client_id": r.client_id,
        "customer_name": r.customer_name,
        "customer_email": r.customer_email,
        **{k: getattr(r, k) for k in _ADDRESS_FIELDS},
        "paid_on": r.paid_on.isoformat() if r.paid_on else None,
        "payment_method": r.payment_method,
        "currency": r.currency,
        "items": pd.custom_receipt_items(r),
        "subtotal": pd.custom_receipt_subtotal(r),
        "tax_rate": float(r.tax_rate or 0),
        "tax_amount": pd.custom_receipt_tax(r),
        "amount": pd.custom_receipt_total(r),
        # status is what the list shows (overdue included); saved_status is what the form edits.
        "status": pd.custom_receipt_status(r),
        "saved_status": (r.status or "paid"),
        "amount_paid": pd.custom_receipt_paid(r),
        "balance": pd.custom_receipt_balance(r),
        "due_date": r.due_date.isoformat() if r.due_date else None,
        "reminder_sent_at": r.reminder_sent_at.isoformat() if r.reminder_sent_at else None,
        "bank_account": r.bank_choice or "",
        "bank": pd.custom_receipt_bank(r),
        "notes": r.notes,
        "sent_at": r.sent_at.isoformat() if r.sent_at else None,
        "created_at": r.created_at.isoformat() if r.created_at else None,
    }


def _clean_time(t: Optional[str]) -> Optional[str]:
    t = (t or "").strip()
    if not t:
        return None
    hh, _, mm = t.partition(":")
    if not (hh.isdigit() and mm.isdigit() and int(hh) < 24 and int(mm) < 60):
        raise HTTPException(400, f"{t} is not a time (use HH:MM)")
    return f"{int(hh):02d}:{int(mm):02d}"


def _item(i: ReceiptItem) -> dict:
    """A line as stored: hours x rate rounded to the penny, as invoice lines are."""
    description = i.description.strip()
    detail = (i.service_detail or "").strip()
    if not (description or detail or i.line_date):
        raise HTTPException(400, "Every line needs a description, a service detail or a date")
    hours = round(i.hours or 0, 2)
    rate = round(i.rate or 0, 2)
    amount = round(hours * rate, 2) if hours and rate else round(i.amount or 0, 2)
    out = {"description": description, "amount": amount}
    extra = {
        "service_detail": detail or None,
        "date": i.line_date.isoformat() if i.line_date else None,
        "start": _clean_time(i.start),
        "end": _clean_time(i.end),
        "break_minutes": i.break_minutes or None,
        "quantity": i.quantity or None,
        "hours": hours or None,
        "rate": rate or None,
    }
    out.update({k: v for k, v in extra.items() if v is not None})
    return out


def _taken_labels(db: Session, company_id: int, exclude_id: Optional[int] = None) -> set[str]:
    """Every receipt number in use by the company, lower-cased."""
    q = db.query(CustomReceipt.id, CustomReceipt.receipt_number, CustomReceipt.custom_number).filter(
        CustomReceipt.company_id == company_id
    )
    return {
        ((custom or "").strip() or pd.auto_receipt_label(num)).lower()
        for rid, num, custom in q.all()
        if rid != exclude_id
    }


def _clean_number(db: Session, company_id: int, raw: Optional[str], exclude_id: Optional[int]) -> Optional[str]:
    num = (raw or "").strip()
    if not num:
        return None
    if num.lower() in _taken_labels(db, company_id, exclude_id):
        raise HTTPException(400, f"Receipt number {num} is already used by another receipt")
    return num


def _next_auto_number(db: Session, company_id: int) -> int:
    """The next running number whose RCPT-0001 label no typed number has taken."""
    last = db.query(func.max(CustomReceipt.receipt_number)).filter(CustomReceipt.company_id == company_id).scalar()
    n = int(last or 0) + 1
    taken = _taken_labels(db, company_id)
    while pd.auto_receipt_label(n).lower() in taken:
        n += 1
    return n


def _apply(db: Session, company_id: int, r: CustomReceipt, body: CustomReceiptIn) -> None:
    code = (body.currency or "GBP").upper()
    if code not in INVOICE_CURRENCIES:
        raise HTTPException(400, "Choose a supported currency")
    if body.client_id is not None:
        ok = db.query(Client.id).filter(Client.id == body.client_id, Client.company_id == company_id).first()
        if not ok:
            raise HTTPException(400, "Client not found")
    r.custom_number = _clean_number(db, company_id, body.receipt_number, r.id)
    r.client_id = body.client_id
    r.customer_name = body.customer_name.strip()
    r.customer_email = (body.customer_email or "").strip() or None
    for k in _ADDRESS_FIELDS:
        setattr(r, k, (getattr(body, k) or "").strip() or None)
    r.paid_on = body.paid_on
    r.payment_method = (body.payment_method or "").strip() or None
    r.currency = code
    r.items_json = json.dumps([_item(i) for i in body.items])
    r.tax_rate = round(body.tax_rate or 0, 2)
    r.notes = (body.notes or "").strip() or None
    r.due_date = body.due_date
    _set_bank(db, company_id, r, (body.bank_account or "").strip())
    _set_status(r, body.status, body.amount_paid)


_BANK_FIELDS = ("label", "account_name", "bank_name", "sort_code", "account_number", "iban", "swift_code")


def _set_bank(db: Session, company_id: int, r: CustomReceipt, choice: str) -> None:
    """Snapshot the chosen account; nothing chosen means the company's default account."""
    acct = None
    kind, _, raw_id = choice.partition(":")
    if choice:
        if kind not in ("co", "cl") or not raw_id.isdigit():
            raise HTTPException(400, "Choose a bank account from the list")
        model = CompanyBankAccount if kind == "co" else ClientBankAccount
        acct = db.query(model).filter(model.id == int(raw_id), model.company_id == company_id).first()
        if acct is None:
            # Unchanged on an edit: keep the details the receipt was issued with.
            if choice == r.bank_choice and r.bank_json:
                return
            raise HTTPException(400, "That bank account no longer exists")
        if kind == "cl" and acct.client_id != r.client_id:
            raise HTTPException(400, "That bank account belongs to a different client")
    else:
        acct = (
            db.query(CompanyBankAccount)
            .filter(CompanyBankAccount.company_id == company_id)
            .order_by(CompanyBankAccount.is_default.desc(), CompanyBankAccount.id.asc())
            .first()
        )
    r.bank_choice = choice or None
    r.bank_json = json.dumps({k: (getattr(acct, k, None) or "") for k in _BANK_FIELDS}) if acct else None


def _set_status(r: CustomReceipt, status: str, amount_paid: Optional[float]) -> None:
    """Paid and pending need no amount; part paid needs one between nothing and the total."""
    if status == "part_paid":
        total = pd.custom_receipt_total(r)
        paid = round(amount_paid or 0, 2)
        if paid <= 0:
            raise HTTPException(400, "Enter how much has been paid so far")
        if paid >= total:
            raise HTTPException(400, "The amount paid covers the total: mark the receipt as paid instead")
        r.amount_paid = paid
    else:
        r.amount_paid = None
    r.status = status


def _get(db: Session, user: User, receipt_id: int) -> CustomReceipt:
    company = get_company_by_user_id(db, user.id)
    r = db.query(CustomReceipt).filter(CustomReceipt.id == receipt_id, CustomReceipt.company_id == company.id).first()
    if not r:
        raise HTTPException(404, "Receipt not found")
    return r


@router.get("")
def list_receipts(db: Session = Depends(get_db), user: User = Depends(require_internal_module("receipts", "view"))):
    company = get_company_by_user_id(db, user.id)
    custom = (
        db.query(CustomReceipt)
        .filter(CustomReceipt.company_id == company.id)
        .order_by(CustomReceipt.paid_on.desc(), CustomReceipt.id.desc())
        .all()
    )
    return {"invoice_receipts": pd.invoice_receipt_rows(db, company.id), "custom_receipts": [_out(r) for r in custom]}


@router.get("/next-number")
def next_receipt_number(
    client_id: Optional[int] = None,
    db: Session = Depends(get_db),
    user: User = Depends(require_internal_module("receipts", "view")),
):
    """Suggest the next number: the last one used (for this client, else the company's)
    with its last digits stepped up, as invoice numbers are; RCPT-0001 style otherwise."""
    from app.services.invoice_service import _increment_number

    company = get_company_by_user_id(db, user.id)
    q = db.query(CustomReceipt).filter(CustomReceipt.company_id == company.id)
    last = None
    if client_id:
        last = q.filter(CustomReceipt.client_id == client_id).order_by(CustomReceipt.id.desc()).first()
    last = last or q.order_by(CustomReceipt.id.desc()).first()
    taken = _taken_labels(db, company.id)
    last_label = pd.custom_receipt_label(last) if last else None
    nxt = None
    if last and (last.custom_number or "").strip():
        nxt = _increment_number(last_label)
        while nxt and nxt.lower() in taken:
            nxt = _increment_number(nxt)
    if not nxt:
        nxt = pd.auto_receipt_label(_next_auto_number(db, company.id))
    return {"next_number": nxt, "last_number": last_label}


@router.post("/custom", status_code=201)
def create_custom_receipt(
    body: CustomReceiptIn, db: Session = Depends(get_db), user: User = Depends(require_internal_module("receipts", "create"))
):
    company = get_company_by_user_id(db, user.id)
    r = CustomReceipt(company_id=company.id, receipt_number=_next_auto_number(db, company.id), created_by_user_id=user.id)
    _apply(db, company.id, r, body)
    db.add(r)
    db.commit()
    db.refresh(r)
    return _out(r)


@router.get("/custom/{receipt_id}")
def get_custom_receipt(receipt_id: int, db: Session = Depends(get_db), user: User = Depends(require_internal_module("receipts", "view"))):
    return _out(_get(db, user, receipt_id))


@router.put("/custom/{receipt_id}")
def update_custom_receipt(
    receipt_id: int,
    body: CustomReceiptIn,
    db: Session = Depends(get_db),
    user: User = Depends(require_internal_module("receipts", "edit")),
):
    r = _get(db, user, receipt_id)
    _apply(db, r.company_id, r, body)
    db.commit()
    db.refresh(r)
    return _out(r)


@router.delete("/custom/{receipt_id}", status_code=204)
def delete_custom_receipt(receipt_id: int, db: Session = Depends(get_db), user: User = Depends(require_internal_module("receipts", "delete"))):
    r = _get(db, user, receipt_id)
    db.delete(r)
    db.commit()
    return Response(status_code=204)


@router.get("/custom/{receipt_id}/pdf")
def custom_receipt_pdf(receipt_id: int, db: Session = Depends(get_db), user: User = Depends(require_internal_module("receipts", "pdf_download"))):
    r = _get(db, user, receipt_id)
    return Response(
        content=pd.render_custom_receipt(db, r),
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{pd.custom_receipt_filename(r)}"'},
    )


@router.post("/custom/{receipt_id}/status")
def set_custom_receipt_status(
    receipt_id: int,
    body: ReceiptStatusIn,
    db: Session = Depends(get_db),
    user: User = Depends(require_internal_module("receipts", "edit")),
):
    """Mark paid, part paid or pending without opening the whole form."""
    r = _get(db, user, receipt_id)
    _set_status(r, body.status, body.amount_paid)
    db.commit()
    db.refresh(r)
    return _out(r)


@router.post("/custom/{receipt_id}/remind")
def remind_custom_receipt(
    receipt_id: int,
    data: SendPaymentDocumentRequest,
    db: Session = Depends(get_db),
    user: User = Depends(require_internal_module("receipts", "send")),
):
    r = _get(db, user, receipt_id)
    cc = [str(a) for a in data.cc]
    recipient = pd.send_custom_receipt_reminder(db, r, user.id, data.to, cc)
    cc_note = f" (cc {len(cc)})" if cc else ""
    return {"message": f"Reminder sent to {recipient}{cc_note}", "recipient": recipient}


@router.post("/custom/{receipt_id}/send")
def send_custom_receipt(
    receipt_id: int,
    data: SendPaymentDocumentRequest,
    db: Session = Depends(get_db),
    user: User = Depends(require_internal_module("receipts", "send")),
):
    r = _get(db, user, receipt_id)
    cc = [str(a) for a in data.cc]
    recipient = pd.send_custom_receipt(db, r, user.id, data.to, cc)
    cc_note = f" (cc {len(cc)})" if cc else ""
    return {"message": f"Receipt sent to {recipient}{cc_note}", "recipient": recipient}
