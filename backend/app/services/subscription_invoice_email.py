"""Branded HTML emails for a ControlOps subscription invoice, sent to the company admin.

The same card the tenants' own clients get for an invoice (see invoice_email): logo,
amount, due date and invoice number at the top, the message from the Super Admin
notification template in the middle, then the plan line, totals and a link to Billing.
The invoice PDF goes as an attachment and the logo travels inside the email (cid:).
"""
from __future__ import annotations

from datetime import date, datetime
from html import escape
from io import BytesIO
from typing import Optional

from sqlalchemy.orm import Session

from app.config import settings
from app.models import Company, NotificationTemplate, SubscriptionInvoice, User

LOGO_CID = "controlops-logo"
BRAND = "#F45100"
INK = "#0F172A"
MUTED = "#64748B"
LINE = "#E2E8F0"
PANEL = "#F8FAFC"
DANGER = "#DC2626"

# Used when the Super Admin template is missing or switched off.
_FALLBACK_MESSAGE = {
    "invoice": "Hi {{full_name}},\n\nYour ControlOps subscription invoice {{invoice_number}} for {{company_name}} is ready. "
    "Please arrange payment by the due date to keep your subscription active.",
    "overdue": "Hi {{full_name}},\n\nInvoice {{invoice_number}} for {{company_name}} is overdue. Amount due: {{amount}}.\n\n"
    "Please pay it from Billing to keep full access to ControlOps.",
}
# The notification template each kind reads its message (and subject) from.
_TEMPLATE_KEY = {"invoice": "subscription_billing", "overdue": "billing_overdue"}


def _money(v) -> str:
    return f"£{float(v or 0):,.2f}"


def _long_date(d) -> str:
    if not d:
        return ""
    if isinstance(d, datetime):
        d = d.date()
    return f"{d.day} {d.strftime('%b %Y')}"


def _plan_label(inv: SubscriptionInvoice) -> str:
    tier = (inv.subscription_tier or "subscription").replace("_", " ").title()
    return f"{tier} plan — {(inv.billing_cycle or 'monthly')} billing"


def invoice_pdf_filename(inv: SubscriptionInvoice) -> str:
    safe = "".join(c for c in (inv.invoice_number or f"invoice-{inv.id}") if c.isalnum() or c in "-_")
    return f"{safe or 'invoice'}.pdf"


def logo_png() -> Optional[bytes]:
    """The ControlOps icon as a small PNG for the email header, or None if it is missing."""
    from app.services.pdf_branding import controlops_icon_path

    path = controlops_icon_path()
    if not path:
        return None
    try:
        from PIL import Image

        img = Image.open(path)
        img.thumbnail((96, 96))
        out = BytesIO()
        img.save(out, format="PNG")
        return out.getvalue()
    except Exception:
        return None


def _row(label: str, value: str, *, bold: bool = False, color: str = INK, top: bool = False) -> str:
    weight = "700" if bold else "400"
    border = f"border-top:1px solid {LINE};" if top else ""
    return (
        f'<tr><td style="padding:8px 0;{border}font-size:14px;color:{INK if bold else MUTED};font-weight:{weight}">{label}</td>'
        f'<td align="right" style="padding:8px 0;{border}font-size:14px;color:{color};font-weight:{weight};white-space:nowrap">{value}</td></tr>'
    )


def _template(db: Session, kind: str) -> Optional[NotificationTemplate]:
    row = db.query(NotificationTemplate).filter(NotificationTemplate.key == _TEMPLATE_KEY[kind]).first()
    if row is not None and row.is_active is False:
        return None
    return row


def render(
    db: Session,
    inv: SubscriptionInvoice,
    company: Company,
    admin: Optional[User],
    *,
    kind: str,
    logo_src: Optional[str] = None,
    today: Optional[date] = None,
) -> dict:
    """Subject, html and the message text (for the notification log). kind: "invoice" or "overdue"."""
    from app.services.admin_billing_notify_service import render_template

    overdue = kind == "overdue"
    total = round(float(inv.total_amount or 0), 2)
    paid = round(float(inv.amount_paid or 0), 2)
    due_amount = round(max(0.0, total - paid), 2)
    amount_text = _money(due_amount if overdue else total)
    variables = {
        "full_name": (admin.full_name if admin else None) or (admin.email if admin else None) or company.name or "there",
        "company_name": company.name or "",
        "invoice_number": inv.invoice_number or "",
        "amount": amount_text,
        "due_date": _long_date(inv.due_date),
        "tier": (inv.subscription_tier or "").replace("_", " ").title(),
        "message": "Your ControlOps subscription invoice is ready.",
    }

    tmpl = _template(db, kind)
    # subscription_billing is a general template; its body only suits this email when it
    # carries the message slot, so fall back to the invoice wording otherwise.
    body_src = tmpl.body if tmpl and (overdue or "{{message}}" in (tmpl.body or "")) else None
    message_text = render_template(body_src or _FALLBACK_MESSAGE[kind], variables).strip()
    if overdue:
        subject = render_template(tmpl.subject if tmpl and tmpl.subject else "Invoice overdue — {{invoice_number}}", variables)
    else:
        subject = f"Subscription Invoice {inv.invoice_number}"
    message_html = escape(message_text).replace("\r\n", "\n").replace("\n", "<br>")

    logo_html = (
        f'<img src="{escape(logo_src)}" alt="ControlOps" width="48" height="48" '
        f'style="display:block;margin:0 auto 10px;width:48px;height:48px;border:0" />'
        if logo_src
        else ""
    )
    badge = ""
    if overdue:
        days = max(0, ((today or date.today()) - inv.due_date).days) if inv.due_date else 0
        badge_text = f"OVERDUE · {days} DAY{'S' if days != 1 else ''}" if days else "OVERDUE"
        badge = (
            f'<div style="margin:0 0 14px"><span style="display:inline-block;padding:5px 12px;border:2px solid {DANGER};'
            f'border-radius:4px;color:{DANGER};font-size:12px;font-weight:800;letter-spacing:1.5px">{badge_text}</span></div>'
        )
    amount_label = "Amount overdue" if overdue else "Amount due"
    due_line = f"Due {escape(_long_date(inv.due_date))}" if inv.due_date else ""
    period = ""
    if inv.period_start or inv.period_end:
        period = f"{_long_date(inv.period_start)} – {_long_date(inv.period_end)}"

    lines = _row(escape(_plan_label(inv)) + (f'<br><span style="font-size:12px">{escape(period)}</span>' if period else ""),
                 _money(inv.amount_ex_vat))
    totals = _row("Subtotal (ex VAT)", _money(inv.amount_ex_vat), top=True)
    if float(inv.vat_amount or 0):
        totals += _row("VAT (20%)", _money(inv.vat_amount))
    totals += _row("Total", _money(total), bold=True)
    if paid > 0:
        totals += _row("Paid", f"−{_money(paid)}")
    totals += _row("Amount due (GBP)", _money(due_amount), bold=True, color=DANGER if overdue else INK, top=True)

    billing_url = f"{(settings.frontend_url or '').rstrip('/')}/settings/billing"
    pay_button = ""
    if due_amount > 0:
        pay_button = (
            f'<tr><td align="center" style="padding:0 32px 24px">'
            f'<a href="{escape(billing_url)}" style="display:inline-block;padding:12px 26px;background:{BRAND};color:#FFFFFF;'
            f'font-size:14px;font-weight:700;text-decoration:none;border-radius:6px">Pay in Billing</a></td></tr>'
        )
    company_name = escape(company.name or "")

    html = f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{escape(subject)}</title></head>
<body style="margin:0;padding:0;background:#F1F5F9;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:{INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F1F5F9"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#FFFFFF;border:1px solid {LINE};border-radius:10px;overflow:hidden">
<tr><td style="height:5px;background:{BRAND};font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td align="center" style="padding:28px 32px 22px;border-bottom:1px solid {LINE}">
  {logo_html}
  <div style="font-size:16px;font-weight:700;color:{INK};margin-bottom:16px">ControlOps</div>
  {badge}
  <div style="font-size:12px;font-weight:600;letter-spacing:1px;color:{MUTED};text-transform:uppercase">{amount_label}</div>
  <div style="font-size:34px;font-weight:800;color:{INK};margin:4px 0 6px">{escape(amount_text)} <span style="font-size:15px;font-weight:600;color:{MUTED}">GBP</span></div>
  <div style="font-size:15px;font-weight:700;color:{DANGER if overdue else INK}">{due_line}</div>
  <div style="font-size:13px;color:{MUTED};margin-top:4px">{escape(inv.invoice_number or '')} · {company_name}</div>
</td></tr>
<tr><td style="padding:24px 32px 8px;font-size:15px;line-height:1.6;color:{INK}">{message_html}</td></tr>
<tr><td style="padding:8px 32px 20px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
    <tr><td style="padding:8px 0;border-bottom:2px solid {INK};font-size:12px;font-weight:700;letter-spacing:1px;color:{INK}">DESCRIPTION</td>
        <td align="right" style="padding:8px 0;border-bottom:2px solid {INK};font-size:12px;font-weight:700;letter-spacing:1px;color:{INK}">AMOUNT</td></tr>
    {lines}
    {totals}
  </table>
</td></tr>
{pay_button}
<tr><td align="center" style="padding:0 32px 26px;font-size:13px;color:{MUTED}">Attached: <strong style="color:{INK}">{escape(invoice_pdf_filename(inv))}</strong></td></tr>
<tr><td align="center" style="padding:18px 32px;background:{PANEL};border-top:1px solid {LINE};font-size:12px;line-height:1.6;color:{MUTED}">
  <strong style="color:{INK}">Control Operations</strong><br>Command with Clarity · controlops.co.uk
</td></tr>
</table>
</td></tr></table>
</body></html>"""
    return {"subject": subject, "html": html, "message": message_text}


def build(db: Session, inv: SubscriptionInvoice, *, kind: str) -> dict:
    """The email ready to send: subject, html, message, inline logo and the invoice PDF."""
    from app.services.subscription_invoice_service import render_subscription_invoice_pdf

    company = inv.company or db.query(Company).filter(Company.id == inv.company_id).first()
    admin = db.query(User).filter(User.id == company.admin_id).first() if company else None
    logo = logo_png()
    out = render(db, inv, company, admin, kind=kind, logo_src=f"cid:{LOGO_CID}" if logo else None)
    out["inline_images"] = [(LOGO_CID, logo)] if logo else []
    out["attachments"] = [(invoice_pdf_filename(inv), render_subscription_invoice_pdf(inv, company))]
    return out
