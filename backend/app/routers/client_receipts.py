"""Receipts: one list of every receipt the company has issued to its customers.

Two kinds sit side by side. Invoice receipts are drawn from the payments recorded on
invoices and are not stored. Custom receipts are typed in by hand, for money taken
without an invoice in the app, the way a custom invoice is raised without a rota.
"""
from __future__ import annotations

import json
from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import Client, CustomReceipt, User
from app.rbac import require_internal_module
from app.schemas import SendPaymentDocumentRequest
from app.services import payment_documents as pd
from app.services.company_service import get_company_by_user_id
from app.services.invoice_currency import INVOICE_CURRENCIES

router = APIRouter(prefix="/client-receipts", tags=["receipts"])


class ReceiptItem(BaseModel):
    description: str = Field(min_length=1, max_length=500)
    amount: float = Field(ge=0, le=10_000_000)


class CustomReceiptIn(BaseModel):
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
    notes: Optional[str] = Field(default=None, max_length=2000)


_ADDRESS_FIELDS = ("address", "address_line_2", "town_city", "county", "postcode", "country")


def _out(r: CustomReceipt) -> dict:
    return {
        "id": r.id,
        "reference": pd.custom_receipt_label(r),
        "receipt_number": r.receipt_number,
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
        "notes": r.notes,
        "sent_at": r.sent_at.isoformat() if r.sent_at else None,
        "created_at": r.created_at.isoformat() if r.created_at else None,
    }


def _apply(db: Session, company_id: int, r: CustomReceipt, body: CustomReceiptIn) -> None:
    code = (body.currency or "GBP").upper()
    if code not in INVOICE_CURRENCIES:
        raise HTTPException(400, "Choose a supported currency")
    if body.client_id is not None:
        ok = db.query(Client.id).filter(Client.id == body.client_id, Client.company_id == company_id).first()
        if not ok:
            raise HTTPException(400, "Client not found")
    r.client_id = body.client_id
    r.customer_name = body.customer_name.strip()
    r.customer_email = (body.customer_email or "").strip() or None
    for k in _ADDRESS_FIELDS:
        setattr(r, k, (getattr(body, k) or "").strip() or None)
    r.paid_on = body.paid_on
    r.payment_method = (body.payment_method or "").strip() or None
    r.currency = code
    r.items_json = json.dumps([{"description": i.description.strip(), "amount": round(i.amount, 2)} for i in body.items])
    r.tax_rate = round(body.tax_rate or 0, 2)
    r.notes = (body.notes or "").strip() or None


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


@router.post("/custom", status_code=201)
def create_custom_receipt(
    body: CustomReceiptIn, db: Session = Depends(get_db), user: User = Depends(require_internal_module("receipts", "create"))
):
    company = get_company_by_user_id(db, user.id)
    last = db.query(func.max(CustomReceipt.receipt_number)).filter(CustomReceipt.company_id == company.id).scalar()
    r = CustomReceipt(company_id=company.id, receipt_number=int(last or 0) + 1, created_by_user_id=user.id)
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
