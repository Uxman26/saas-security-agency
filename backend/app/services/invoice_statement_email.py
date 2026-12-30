"""Emailing a statement of account: the PDF attached to a short branded summary.

Built the same way as invoice_email: tables and inline styles only, with the logo
travelling inside the email.
"""
from __future__ import annotations

import base64
from datetime import date
from html import escape
from typing import Any, Optional

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models import Company
from app.services.invoice_email import (
    BRAND,
    DANGER,
    INK,
    LINE,
    LOGO_CID,
    MUTED,
    PANEL,
    _insert_note,
    _long_date,
    _render_message,
    _row,
    logo_png,
)


def _money(v: float) -> str:
    return f"{'-' if v < 0 else ''}£{abs(float(v)):,.2f}"


def render(
    data: dict[str, Any], company: Company, *, logo_src: Optional[str] = None, custom_message: Optional[str] = None
) -> dict[str, str]:
    """Subject and HTML for a statement built by invoice_statement_service.build_statement."""
    from app.services.invoice_pdf import company_full_address

    summary = data["summary"]
    period = f"{_long_date(date.fromisoformat(data['date_from']))} to {_long_date(date.fromisoformat(data['date_to']))}"
    client_name = data["client"]["name"]
    client_name = "" if client_name == "—" else client_name
    balance = _money(summary["closing_balance"])
    company_name = (company.name or "").strip()
    message = _render_message(
        company,
        "statement",
        {
            "client_name": client_name or "there",
            "period": period,
            "amount": balance,
            "company_name": company_name,
        },
    )
    if (custom_message or "").strip():
        message = _insert_note(message, custom_message, period)

    site_name = (data.get("site") or {}).get("name") or ""
    subject = "Statement of Account" + (f" for {site_name}" if site_name else "") + f", {period}"
    if company_name:
        subject += f", from {company_name}"
    subject = " ".join(subject.split())

    rows = ""
    if data["statement_type"] != "outstanding":
        rows += _row("Opening balance", _money(summary["opening_balance"]))
        rows += _row("Invoiced", _money(summary["invoiced"]))
        rows += _row("Payments received", _money(summary["paid"]))
        if summary["credit_balance"]:
            rows += _row("Credit notes", _money(summary["credit_balance"]))
    rows += _row("Outstanding balance", balance, bold=True, top=bool(rows))
    if summary.get("overdue_total"):
        rows += _row("Of which overdue", _money(summary["overdue_total"]), bold=True, color=DANGER)

    h_company = escape(company_name)
    logo_html = (
        f'<img src="{escape(logo_src)}" alt="{h_company}" style="display:block;margin:0 auto 12px;max-width:200px;max-height:80px;border:0" />'
        if logo_src
        else ""
    )
    site_html = f'<div style="font-size:13px;color:{MUTED};margin-top:4px">Site: {escape(site_name)}</div>' if site_name else ""
    address = escape(company_full_address(company)).replace("\n", "<br>")
    contact = " · ".join(escape(x) for x in [(company.email or "").strip(), (company.phone or "").strip()] if x)
    html = f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{escape(subject)}</title></head>
<body style="margin:0;padding:0;background:#F1F5F9;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:{INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F1F5F9"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#FFFFFF;border:1px solid {LINE};border-radius:10px;overflow:hidden">
<tr><td style="height:5px;background:{BRAND};font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td align="center" style="padding:28px 32px 22px;border-bottom:1px solid {LINE}">
  {logo_html}
  <div style="font-size:16px;font-weight:700;color:{INK};margin-bottom:12px">{h_company}</div>
  <div style="font-size:26px;font-weight:800;color:{INK}">Statement of Account</div>
  <div style="font-size:14px;color:{MUTED};margin-top:4px">{period}</div>
  {site_html}
</td></tr>
<tr><td style="padding:24px 32px 8px;font-size:15px;line-height:1.6;color:{INK}">{message}</td></tr>
<tr><td style="padding:8px 32px 20px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">{rows}</table></td></tr>
<tr><td align="center" style="padding:0 32px 26px;font-size:13px;color:{MUTED}">Attached: <strong style="color:{INK}">{escape(data['filename'])}</strong></td></tr>
<tr><td align="center" style="padding:18px 32px;background:{PANEL};border-top:1px solid {LINE};font-size:12px;line-height:1.6;color:{MUTED}">
  <strong style="color:{INK}">{h_company}</strong><br>{address}{'<br>' + contact if contact else ''}
</td></tr>
</table>
</td></tr></table>
</body></html>"""
    return {"subject": subject, "html": html}


def preview_statement_email(db: Session, user_id: int, data: dict[str, Any], message: Optional[str]) -> dict[str, str]:
    """The email as it would go out, built but not sent."""
    from app.services.company_service import get_company_by_user_id

    company = get_company_by_user_id(db, user_id)
    logo = logo_png(company)
    src = f"data:image/png;base64,{base64.b64encode(logo).decode()}" if logo else None
    out = render(data, company, logo_src=src, custom_message=message)
    return {"subject": out["subject"], "body": out["html"]}


def send_statement_email(
    db: Session,
    user_id: int,
    data: dict[str, Any],
    to: Optional[str],
    cc: Optional[list[str]] = None,
    message: Optional[str] = None,
    subject: Optional[str] = None,
) -> str:
    """Email the statement PDF to the address the user confirmed."""
    from app.services import email_config_service
    from app.services.company_service import get_company_by_user_id
    from app.services.invoice_statement_pdf import render_statement_pdf

    recipient = (to or data["client"].get("email") or "").strip()
    if not recipient:
        raise HTTPException(status_code=400, detail="There is no email address on record. Enter one to send the statement.")
    company = get_company_by_user_id(db, user_id)
    logo = logo_png(company)
    msg = render(data, company, logo_src=f"cid:{LOGO_CID}" if logo else None, custom_message=message)
    email_config_service.send_tenant_email(
        db, user_id, recipient, subject or msg["subject"], msg["html"], "statement",
        [(data["filename"], render_statement_pdf(data))], [(LOGO_CID, logo)] if logo else None, cc,
        trigger="statement",
    )
    return recipient
