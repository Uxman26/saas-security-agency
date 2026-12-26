"""Client payment receipts and vendor remittance advices.

Both are the same one-page document: the company's logo and details, who the payment was
for, the amount and method, a stamp, and the "Powered by ControlOps" footer.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
from io import BytesIO
from typing import Optional
from xml.sax.saxutils import escape

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.html_safe import esc_map
from app.models import AuditLog, Company, Expense, Invoice, Payment, User
from app.services.invoice_currency import INVOICE_CURRENCIES
from app.services.invoice_pdf import _company_contact, _long_date
from app.services.invoice_payment_service import invoice_balance_due
from app.services.invoice_ref import invoice_filename, invoice_label, invoice_no

GREEN = "#15803D"
AMBER = "#B45309"
RED = "#B91C1C"


@dataclass
class _Document:
    company: Company
    admin: Optional[User]
    title: str
    reference: str
    party_line: str
    party_detail: str
    paid_on: object
    amount_text: str
    method_label: str
    stamp: str
    stamp_color: str
    closing_note: str
    balance_text: Optional[str] = None
    table: list[list[str]] = field(default_factory=list)
    # "Bank name: …" style lines, shown under the payment method.
    bank_lines: list[str] = field(default_factory=list)
    amount_label: str = "Payment Amount"
    date_label: str = "paid on"
    due_text: Optional[str] = None



def _vendor_address(vendor) -> str:
    """A vendor's address on one line: first line, second line, town, county, postcode, country."""
    if vendor is None:
        return ""
    from app.services.invoice_billto import address_block

    return ", ".join(
        address_block(
            vendor.address,
            getattr(vendor, "town_city", None),
            getattr(vendor, "county", None),
            getattr(vendor, "postcode", None),
            getattr(vendor, "address_line_2", None),
            getattr(vendor, "country", None),
        ).splitlines()
    )

def _money(amount: float, currency: Optional[str]) -> str:
    code = (currency or "GBP").upper()
    return f"{INVOICE_CURRENCIES.get(code, code + ' ')}{float(amount):,.2f}"


def _method_label(method: Optional[str]) -> str:
    """The payment method, or "" when none was recorded (the line is then left off)."""
    return (method or "").replace("_", " ").strip().upper()


def _render(d: _Document) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_CENTER
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import cm
    from reportlab.platypus import Flowable, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    from app.services.pdf_branding import branded_bottom_margin, build_branded, company_logo_flowable

    class Stamp(Flowable):
        def __init__(self, text: str, color: str):
            super().__init__()
            self.text, self.color = text, colors.HexColor(color)
            self.w = 34 + 14 * len(text)
            self.h = 42
            self.hAlign = "CENTER"

        def wrap(self, *_):
            return self.w, self.h

        def draw(self):
            c = self.canv
            c.setStrokeColor(self.color)
            c.setFillColor(self.color)
            c.setLineWidth(2.5)
            c.roundRect(1, 1, self.w - 2, self.h - 2, 5)
            c.setFont("Helvetica-Bold", 22)
            c.drawCentredString(self.w / 2, 13, self.text)

    def style(name: str, size: float, leading: float, color: str = "#52525B", bold: bool = False):
        return ParagraphStyle(
            name,
            fontName="Helvetica-Bold" if bold else "Helvetica",
            fontSize=size,
            leading=leading,
            alignment=TA_CENTER,
            textColor=colors.HexColor(color),
        )

    dark = "#1F1F1F"
    title = style("Title", 22, 27, dark, True)
    strong = style("Strong", 12, 16, dark, True)
    body = style("Body", 10, 14)
    small = style("Small", 9, 12.5)
    amount = style("Amount", 15, 20, dark, True)

    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=3 * cm,
        rightMargin=3 * cm,
        topMargin=1.6 * cm,
        bottomMargin=branded_bottom_margin(1.2 * cm),
    )
    width = A4[0] - 6 * cm
    rule = Table([[""]], colWidths=[width], rowHeights=[1])
    rule.setStyle(TableStyle([("LINEABOVE", (0, 0), (-1, 0), 0.6, colors.HexColor("#E4E4E7"))]))

    story: list = []
    logo = company_logo_flowable(d.company, 4.2 * cm, 3.2 * cm)
    if logo is not None:
        logo.hAlign = "CENTER"
        story += [logo, Spacer(1, 12)]
    story.append(Paragraph(escape(d.title), title))
    story.append(Paragraph(escape(d.reference), strong))
    story.append(Spacer(1, 4))
    # Fields that were never filled in are left out along with their labels.
    if d.party_line.strip():
        story.append(Paragraph(escape(d.party_line), body))
    if d.party_detail.strip():
        story.append(Paragraph(escape(d.party_detail).replace("\n", "<br/>"), small))
    if d.paid_on:
        story.append(Paragraph(f"{escape(d.date_label)} {escape(_long_date(d.paid_on))}", body))
    if d.due_text:
        story.append(Paragraph(escape(d.due_text), body))
    story.append(Spacer(1, 14))

    email, phone, address = _company_contact(d.company, d.admin)
    story.append(Paragraph(escape((d.company.name or "Company").upper()), strong))
    for bit in (address, phone, email, (getattr(d.company, "website", None) or "").strip()):
        if bit and bit != "—":
            story.append(Paragraph(escape(bit).replace("\n", "<br/>"), small))

    story += [Spacer(1, 16), rule, Spacer(1, 14)]
    story.append(Paragraph(f"{escape(d.amount_label)}: {escape(d.amount_text)}", amount))
    if d.balance_text:
        story.append(Paragraph(f"Balance remaining: {escape(d.balance_text)}", body))
    story += [Spacer(1, 6), rule, Spacer(1, 10)]
    if d.method_label:
        story.append(Paragraph(f"<b>PAYMENT METHOD:</b> {escape(d.method_label)}", small))
    if d.bank_lines:
        story.append(Spacer(1, 4))
        story.append(Paragraph("<b>BANK DETAILS</b>", small))
        for line in d.bank_lines:
            story.append(Paragraph(escape(line), small))

    if d.table:
        rows = [
            [Paragraph(escape(cell), style(f"Cell{i}{j}", 9, 12, dark, i == 0)) for j, cell in enumerate(row)]
            for i, row in enumerate(d.table)
        ]
        ncols = len(d.table[0])
        spans = []
        if ncols > 3:
            # Subtotal / VAT / Total rows: the label spans the empty columns, right-aligned.
            label_style = style("TotalLabel", 9, 12, dark)
            label_style.alignment = 2
            for i, row in enumerate(d.table[1:], 1):
                if all(c == "" for c in row[:-2]) and row[-2]:
                    rows[i][0] = Paragraph(escape(row[-2]), label_style)
                    rows[i][-2] = ""
                    spans.append(("SPAN", (0, i), (-2, i)))
        grid = Table(rows, colWidths=_col_widths(d.table[0], width), repeatRows=1)
        grid.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#F4F4F5")),
            ("LINEBELOW", (0, 0), (-1, -1), 0.4, colors.HexColor("#E4E4E7")),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            *spans,
        ]))
        story += [Spacer(1, 12), grid]

    story += [Spacer(1, 20), Stamp(d.stamp, d.stamp_color), Spacer(1, 20)]
    story.append(Paragraph(escape(d.closing_note), small))

    build_branded(doc, story, powered_by=True)
    return buf.getvalue()


def _col_widths(head: list[str], width: float) -> list[float]:
    """Three columns keep the classic 30/42/28 split; wider tables give Description the slack."""
    if len(head) == 3:
        return [width * 0.3, width * 0.42, width * 0.28]
    weights = {"No.": 0.8, "Date": 1.6, "Description": 2.7, "Time": 1.9, "Qty": 0.8, "Hours": 1.15, "Rate": 1.1, "Amount": 1.3}
    w = [weights.get(h, 1.2) for h in head]
    total = sum(w)
    return [width * x / total for x in w]


def _admin(db: Session, company: Company) -> Optional[User]:
    return db.query(User).filter(User.id == company.admin_id).first()


def _billed_party(inv: Invoice) -> tuple[str, str]:
    """Name and email the invoice is addressed to; a client-less invoice bills its site."""
    if inv.client:
        return inv.client.name or "—", (inv.client.email or "").strip()
    if inv.billed_contractor:
        return inv.billed_contractor.name or "—", (inv.billed_contractor.contact_email or "").strip()
    site = None
    if getattr(inv, "billed_site_id", None):
        from sqlalchemy.orm import object_session
        from app.models import Site

        sess = object_session(inv)
        site = sess.query(Site).filter(Site.id == inv.billed_site_id).first() if sess else None
    site = site or next((ln.site for ln in inv.lines if getattr(ln, "site", None)), None)
    if site:
        return site.name or "—", (site.contact_email or "").strip()
    return "—", ""


def receipt_filename(inv: Invoice) -> str:
    return invoice_filename(inv, "Receipt")


def remittance_filename(exp: Expense) -> str:
    return f"remittance-{exp.id}.pdf"


def _invoice_payments(db: Session, inv: Invoice) -> list[Payment]:
    payments = (
        db.query(Payment)
        .filter(Payment.invoice_id == inv.id, Payment.deleted_at.is_(None))
        .order_by(Payment.paid_at.asc(), Payment.id.asc())
        .all()
    )
    if not payments:
        raise HTTPException(
            status_code=400,
            detail="No payment has been recorded on this invoice. Record the payment first.",
        )
    return payments


def render_invoice_receipt(db: Session, inv: Invoice) -> bytes:
    return _render(_invoice_receipt_document(db, inv))


def _invoice_receipt_document(db: Session, inv: Invoice) -> _Document:
    """The receipt's content, shared by the PDF and the HTML email."""
    payments = _invoice_payments(db, inv)
    received = round(sum(float(p.amount or 0) for p in payments), 2)
    balance = invoice_balance_due(db, inv)
    code = (inv.currency or "GBP").upper()
    methods = {_method_label(p.method) for p in payments}
    company = inv.company
    admin = _admin(db, company)
    email, _phone, _address = _company_contact(company, admin)
    table: list[list[str]] = []
    if len(payments) > 1:
        table = [["Date", "Method", "Amount"]] + [
            [
                p.paid_at.strftime("%d/%m/%Y") if p.paid_at else "",
                _method_label(p.method).title(),
                _money(p.amount or 0, code),
            ]
            for p in payments
        ]
    fully_paid = balance <= 0
    return (
        _Document(
            company=company,
            admin=admin,
            title="Payment Receipt",
            reference=invoice_label(inv),
            party_line=f"for {_billed_party(inv)[0]}" if _billed_party(inv)[0] != "—" else "",
            party_detail="",
            paid_on=payments[-1].paid_at,
            amount_text=f"{_money(received, code)} {code}",
            balance_text=None if fully_paid else f"{_money(balance, code)} {code}",
            method_label=(methods.pop() if len(methods) == 1 else ("MULTIPLE" if methods - {""} else "")),
            stamp="PAID" if fully_paid else "PART PAID",
            stamp_color=GREEN if fully_paid else AMBER,
            closing_note=(
                f"Thanks for your business. If you have any questions about this receipt, please contact {email}."
                if email and email != "—"
                else "Thanks for your business."
            ),
            table=table,
        )
    )


def _assert_remittable(exp: Expense) -> None:
    if exp.payment_status != "paid":
        raise HTTPException(status_code=400, detail="A remittance can only be issued for a paid expense")
    if not (exp.vendor_name or "").strip():
        raise HTTPException(status_code=400, detail="Add a vendor to this expense first")


def _remittance_reference(exp: Expense) -> str:
    return (exp.reference_number or "").strip() or f"EXP-{exp.id}"


def render_remittance(db: Session, exp: Expense) -> bytes:
    _assert_remittable(exp)
    company = db.query(Company).filter(Company.id == exp.company_id).first()
    admin = _admin(db, company)
    email, _phone, _address = _company_contact(company, admin)
    total = _money(exp.total_amount or 0, "GBP")
    reference = _remittance_reference(exp)
    return _render(
        _Document(
            company=company,
            admin=admin,
            title="Remittance Advice",
            reference=f"Reference {reference}",
            party_line=f"to {exp.vendor_name.strip()}",
            party_detail=_vendor_address(exp.vendor),
            paid_on=exp.paid_on or exp.expense_date,
            amount_text=f"{total} GBP",
            method_label=_method_label(exp.payment_method),
            stamp="PAID",
            stamp_color=GREEN,
            closing_note=f"This advice confirms the payment above. If you have any questions, please contact {email}.",
            table=[
                ["Reference", "Description", "Amount"],
                [reference, (exp.description or exp.category or "—").strip(), total],
                ["", "Total inc VAT", total],
            ],
        )
    )


def _email_body(company: Company, template_key: str, context: dict) -> str:
    from app.services import email_config_service

    template = email_config_service.parse_templates(company.email_templates_json)[template_key]
    try:
        return template.format(**esc_map(context))
    except (KeyError, IndexError, ValueError):
        raise HTTPException(status_code=400, detail="This email template is invalid. Check it in Email settings.")


def render_receipt_email_html(
    d: _Document, subject: str, message: str, attachment_name: str, logo_src: Optional[str]
) -> str:
    """The receipt laid out as an email, matching the PDF: logo, title, amount, stamp, company.

    Tables and inline styles only, as in invoice_email. message is the tenant's own
    (already escaped) Email settings text and goes under the amount.
    """
    from html import escape as h

    from app.services.invoice_email import INK, LINE, MUTED, PANEL

    company_name = h((d.company.name or "").strip())
    logo_html = (
        f'<img src="{h(logo_src)}" alt="{company_name}" style="display:block;margin:0 auto 14px;max-width:200px;max-height:90px;border:0" />'
        if logo_src
        else ""
    )
    party = "".join(
        f'<div style="font-size:14px;color:{MUTED};margin-top:2px">{h(t)}</div>'
        for t in (
            d.party_line.strip(),
            f"{d.date_label} {_long_date(d.paid_on)}" if d.paid_on else "",
            d.due_text or "",
        )
        if t
    )
    email, phone, address = _company_contact(d.company, d.admin)
    contact = "".join(
        f'<div style="font-size:13px;color:{MUTED};line-height:1.5">{h(bit).replace(chr(10), "<br>")}</div>'
        for bit in (address, phone, email, (getattr(d.company, "website", None) or "").strip())
        if bit and bit != "—"
    )
    balance = (
        f'<div style="font-size:14px;color:{MUTED};margin-top:4px">Balance remaining: {h(d.balance_text)}</div>'
        if d.balance_text
        else ""
    )
    method = (
        f'<div style="font-size:12px;color:{MUTED};letter-spacing:.5px"><strong style="color:{INK}">PAYMENT METHOD:</strong> {h(d.method_label)}</div>'
        if d.method_label
        else ""
    )
    bank = ""
    if d.bank_lines:
        bank = (
            f'<div style="font-size:12px;color:{MUTED};margin-top:8px;line-height:1.6"><strong style="color:{INK}">BANK DETAILS</strong><br>'
            + "<br>".join(h(x) for x in d.bank_lines)
            + "</div>"
        )
    table = ""
    if d.table:
        head, *rows = d.table
        cell = "padding:8px 10px;font-size:13px;border-bottom:1px solid " + LINE
        table = (
            f'<tr><td style="padding:4px 32px 8px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid {LINE};border-radius:6px">'
            + "<tr>" + "".join(f'<td style="{cell};background:{PANEL};font-weight:700;color:{INK}">{h(c)}</td>' for c in head) + "</tr>"
            + "".join("<tr>" + "".join(f'<td style="{cell};color:{INK}">{h(c)}</td>' for c in r) + "</tr>" for r in rows)
            + "</table></td></tr>"
        )
    return f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{h(subject)}</title></head>
<body style="margin:0;padding:0;background:#F1F5F9;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:{INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F1F5F9"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#FFFFFF;border:1px solid {LINE};border-radius:10px;overflow:hidden">
<tr><td style="height:5px;background:{d.stamp_color};font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td align="center" style="padding:30px 32px 20px">
  {logo_html}
  <div style="font-size:26px;font-weight:800;color:{INK}">{h(d.title)}</div>
  <div style="font-size:15px;font-weight:700;color:{INK};margin-top:4px">{h(d.reference)}</div>
  {party}
</td></tr>
<tr><td align="center" style="padding:0 32px 22px">
  <div style="font-size:15px;font-weight:700;color:{INK};text-transform:uppercase">{company_name}</div>
  {contact}
</td></tr>
<tr><td style="padding:0 32px"><div style="border-top:1px solid {LINE};font-size:0;line-height:0">&nbsp;</div></td></tr>
<tr><td align="center" style="padding:18px 32px">
  <div style="font-size:22px;font-weight:800;color:{INK}">{h(d.amount_label)}: {h(d.amount_text)}</div>
  {balance}
</td></tr>
<tr><td style="padding:0 32px"><div style="border-top:1px solid {LINE};font-size:0;line-height:0">&nbsp;</div></td></tr>
<tr><td align="center" style="padding:14px 32px 8px">{method}{bank}</td></tr>
{table}
<tr><td align="center" style="padding:18px 32px 8px">
  <span style="display:inline-block;padding:8px 26px;border:3px solid {d.stamp_color};border-radius:8px;color:{d.stamp_color};font-size:26px;font-weight:800;letter-spacing:1px">{h(d.stamp)}</span>
</td></tr>
<tr><td style="padding:18px 32px 6px;font-size:15px;line-height:1.6;color:{INK}">{message}</td></tr>
<tr><td align="center" style="padding:8px 32px 22px;font-size:13px;color:{MUTED}">{h(d.closing_note)}</td></tr>
<tr><td align="center" style="padding:0 32px 24px;font-size:13px;color:{MUTED}">Attached: <strong style="color:{INK}">{h(attachment_name)}</strong></td></tr>
<tr><td align="center" style="padding:16px 32px;background:{PANEL};border-top:1px solid {LINE};font-size:12px;color:{MUTED}">Powered by ControlOps</td></tr>
</table>
</td></tr></table>
</body></html>"""


def send_invoice_receipt(
    db: Session, invoice_id: int, user_id: int, to: Optional[str], cc: Optional[list[str]] = None
) -> str:
    from app.services import email_config_service, invoice_service

    inv = invoice_service.get_invoice(db, invoice_id, user_id)
    pdf = render_invoice_receipt(db, inv)
    recipient = (to or _billed_party(inv)[1] or "").strip()
    if not recipient:
        raise HTTPException(status_code=400, detail="There is no email address on record. Enter one to send the receipt.")
    code = (inv.currency or "GBP").upper()
    received = round(sum(float(p.amount or 0) for p in _invoice_payments(db, inv)), 2)
    message = _email_body(inv.company, "payment_receipt", {"invoice_id": invoice_no(inv), "invoice_number": invoice_no(inv), "amount": _money(received, code)})
    from app.services.invoice_email import LOGO_CID, logo_png

    logo = logo_png(inv.company)
    from app.services.invoice_ref import invoice_hash_label

    company_name = ((inv.company.name if inv.company else "") or "").strip()
    subject = f"Payment Receipt {invoice_hash_label(inv)}" + (f" from {company_name}" if company_name else "")
    body = render_receipt_email_html(
        _invoice_receipt_document(db, inv), subject, message, receipt_filename(inv),
        f"cid:{LOGO_CID}" if logo else None,
    )
    email_config_service.send_tenant_email(
        db, user_id, recipient, subject, body, "payment_receipt",
        [(receipt_filename(inv), pdf)], [(LOGO_CID, logo)] if logo else None, cc,
        trigger="payment_receipt",
    )
    invoice_service.log_invoice_audit(
        db, inv.company_id, user_id, inv.id, "receipt_sent", {"recipient": recipient, "cc": cc or []}
    )
    db.commit()
    return recipient


# Most mail providers refuse a message over 25 MB, and encoding adds about a third, so
# this is the most that still arrives alongside the invoice PDF. The Send dialog shows
# the same limits (send-document-dialog.tsx).
MAX_EXTRA_FILES = 10
MAX_EXTRA_BYTES = 17 * 1024 * 1024
# Types Gmail and Outlook reject outright, which would lose the whole invoice email.
BLOCKED_EXTENSIONS = frozenset(
    "ade adp apk appx bat cab chm cmd com cpl dll dmg exe hta ins iso isp jar js jse lib lnk "
    "mde msc msi msp mst nsh pif ps1 scr sct shb sys vb vbe vbs vxd wsc wsf wsh".split()
)


def clean_attachment_name(name: Optional[str]) -> str:
    base = (name or "").replace("\\", "/").rsplit("/", 1)[-1]
    base = "".join(ch for ch in base if ch.isprintable()).strip()
    if len(base) > 150:
        stem, dot, ext = base.rpartition(".")
        base = f"{stem[:130]}.{ext[:15]}" if dot else base[:150]
    return base or "attachment"


def read_extra_attachments(uploads: list) -> list[tuple[str, bytes]]:
    """The files added in the Send dialog, checked and ready to attach."""
    if len(uploads) > MAX_EXTRA_FILES:
        raise HTTPException(status_code=400, detail=f"Attach up to {MAX_EXTRA_FILES} files.")
    out: list[tuple[str, bytes]] = []
    total = 0
    for up in uploads:
        name = clean_attachment_name(up.filename)
        if "." in name and name.rsplit(".", 1)[-1].lower() in BLOCKED_EXTENSIONS:
            raise HTTPException(status_code=400, detail=f"{name} cannot be emailed: mail providers block this file type.")
        content = up.file.read(MAX_EXTRA_BYTES - total + 1)
        total += len(content)
        if total > MAX_EXTRA_BYTES:
            raise HTTPException(
                status_code=413, detail=f"Attachments can be up to {MAX_EXTRA_BYTES // 1048576} MB in total."
            )
        if not content:
            raise HTTPException(status_code=400, detail=f"{name} is empty.")
        out.append((name, content))
    return out


def preview_invoice_email(
    db: Session, invoice_id: int, user_id: int, message: Optional[str], attachment_names: list[str]
) -> dict:
    """The invoice email exactly as it would go out, built but not sent."""
    from app.services import invoice_email, invoice_service

    inv = invoice_service.get_invoice(db, invoice_id, user_id)
    names = [clean_attachment_name(n) for n in attachment_names]
    msg = invoice_email.build(db, inv, kind="invoice", preview=True, custom_message=message, extra_names=names)
    return {"subject": msg["subject"], "body": msg["html"]}


def send_invoice_email(
    db: Session,
    invoice_id: int,
    user_id: int,
    to: Optional[str],
    cc: Optional[list[str]] = None,
    message: Optional[str] = None,
    extra_attachments: Optional[list[tuple[str, bytes]]] = None,
    subject: Optional[str] = None,
) -> str:
    """Email the invoice as a PDF to the address the user confirmed, then mark it sent.

    The automatic "invoice sent" email is not also sent: this one replaces it.
    """
    from app.services import email_config_service, invoice_service

    inv = invoice_service.get_invoice(db, invoice_id, user_id)
    if inv.status == "cancelled":
        raise HTTPException(status_code=400, detail="A cancelled invoice cannot be sent.")
    recipient = (to or _billed_party(inv)[1] or "").strip()
    if not recipient:
        raise HTTPException(status_code=400, detail="There is no email address on record. Enter one to send the invoice.")
    from app.services import invoice_email

    custom_message = (message or "").strip() or None
    extras = extra_attachments or []
    extra_names = [name for name, _ in extras]
    msg = invoice_email.build(db, inv, kind="invoice", custom_message=custom_message, extra_names=extra_names)
    email_config_service.send_tenant_email(
        db, user_id, recipient, subject or msg["subject"], msg["html"], "invoice_sent",
        msg["attachments"] + extras, msg["inline_images"], cc,
        trigger="invoice_manual",
    )
    audit = {"recipient": recipient, "cc": cc or []}
    if subject:
        audit["subject"] = subject
    if custom_message:
        audit["message"] = custom_message
    if extra_names:
        audit["attachments"] = extra_names
    invoice_service.log_invoice_audit(db, inv.company_id, user_id, inv.id, "invoice_emailed", audit)
    db.commit()
    if inv.status == "draft":
        invoice_service.update_invoice_status(db, inv.id, "sent", user_id, notify=False)
    return recipient


def send_remittance(db: Session, expense_id: int, user_id: int, to: Optional[str]) -> str:
    from app.services import email_config_service, expense_service

    exp = expense_service._get_expense(db, expense_id, user_id)
    pdf = render_remittance(db, exp)
    on_record = (exp.vendor.email or "").strip() if exp.vendor else ""
    recipient = (to or on_record).strip()
    if not recipient:
        raise HTTPException(status_code=400, detail="There is no email address on record. Enter one to send the remittance.")
    company = db.query(Company).filter(Company.id == exp.company_id).first()
    reference = _remittance_reference(exp)
    body = _email_body(
        company, "remittance_advice", {"amount": _money(exp.total_amount or 0, "GBP"), "reference": reference}
    )
    email_config_service.send_tenant_email(
        db, user_id, recipient, f"Remittance advice — {reference}", body, "remittance_advice",
        [(remittance_filename(exp), pdf)],
        trigger="remittance_advice",
    )
    return recipient


# ── Custom receipts: typed in by hand, for money taken without an invoice ──────────


def auto_receipt_label(n: int) -> str:
    return f"RCPT-{int(n):04d}"


def custom_receipt_label(r) -> str:
    return (getattr(r, "custom_number", None) or "").strip() or auto_receipt_label(r.receipt_number)


def custom_receipt_filename(r) -> str:
    return f"Receipt-{custom_receipt_label(r)}.pdf"


_ITEM_EXTRA_KEYS = ("service_detail", "date", "start", "end", "break_minutes", "quantity", "hours", "rate")


def custom_receipt_items(r) -> list[dict]:
    """Stored lines: description and amount always; date, times, hours and rate when given."""
    import json

    try:
        items = json.loads(r.items_json or "[]")
    except ValueError:
        items = []
    out = []
    for i in items:
        if not isinstance(i, dict):
            continue
        row = {"description": str(i.get("description") or "").strip(), "amount": round(float(i.get("amount") or 0), 2)}
        row.update({k: i[k] for k in _ITEM_EXTRA_KEYS if i.get(k) not in (None, "")})
        out.append(row)
    return out


def _qty_text(n) -> str:
    return f"{float(n):g}"


def _custom_receipt_table(items: list[dict], code: str) -> list[list[str]]:
    """The lines as a table, with only the columns some line fills in (as on invoices)."""
    has = lambda k: any(i.get(k) for i in items)  # noqa: E731
    cols: list[tuple[str, object]] = [("No.", None)]
    if has("date"):
        cols.append(("Date", lambda i: date.fromisoformat(i["date"]).strftime("%d/%m/%Y") if i.get("date") else ""))
    cols.append(
        (
            "Description",
            lambda i: " — ".join(x for x in (i["description"], str(i.get("service_detail") or "").strip()) if x) or "—",
        )
    )
    if has("start") or has("end"):
        cols.append(
            (
                "Time",
                lambda i: (
                    f"{i.get('start') or '?'}–{i.get('end') or '?'}"
                    + (f" ({int(i['break_minutes'])}m break)" if i.get("break_minutes") else "")
                )
                if i.get("start") or i.get("end")
                else "",
            )
        )
    if has("quantity"):
        cols.append(("Qty", lambda i: _qty_text(i["quantity"]) if i.get("quantity") else ""))
    if has("hours"):
        cols.append(("Hours", lambda i: _qty_text(i["hours"]) if i.get("hours") else ""))
    if has("rate"):
        cols.append(("Rate", lambda i: _money(i["rate"], code) if i.get("rate") else ""))
    cols.append(("Amount", lambda i: _money(i["amount"], code)))
    table = [[c[0] for c in cols]]
    for n, i in enumerate(items, 1):
        table.append([str(n)] + [fn(i) for _, fn in cols[1:]])
    return table


def custom_receipt_subtotal(r) -> float:
    return round(sum(i["amount"] for i in custom_receipt_items(r)), 2)


def custom_receipt_tax(r) -> float:
    """VAT on the lines, rounded to the penny the way invoices round it."""
    return round(custom_receipt_subtotal(r) * float(getattr(r, "tax_rate", 0) or 0) / 100, 2)


def custom_receipt_total(r) -> float:
    return round(custom_receipt_subtotal(r) + custom_receipt_tax(r), 2)


def custom_receipt_bank(r) -> Optional[dict]:
    """The bank account snapshot saved on the receipt, if any."""
    import json

    try:
        data = json.loads(getattr(r, "bank_json", None) or "null")
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


_BANK_LINE_LABELS = (
    ("account_name", "Account name"),
    ("bank_name", "Bank"),
    ("sort_code", "Sort code"),
    ("account_number", "Account number"),
    ("iban", "IBAN"),
    ("swift_code", "SWIFT/BIC"),
)


def _bank_lines(bank: Optional[dict]) -> list[str]:
    if not bank:
        return []
    return [f"{label}: {str(bank.get(k)).strip()}" for k, label in _BANK_LINE_LABELS if str(bank.get(k) or "").strip()]


CUSTOM_RECEIPT_STATUSES = ("paid", "part_paid", "pending")


def custom_receipt_status(r, today: Optional[date] = None) -> str:
    """paid, part_paid, pending, or overdue (unpaid with its due date passed)."""
    saved = (getattr(r, "status", None) or "paid").lower()
    if saved not in CUSTOM_RECEIPT_STATUSES:
        saved = "paid"
    if saved == "paid":
        return "paid"
    due = getattr(r, "due_date", None)
    if due and due < (today or date.today()):
        return "overdue"
    return saved


def custom_receipt_paid(r) -> float:
    """What has been received so far."""
    saved = (getattr(r, "status", None) or "paid").lower()
    total = custom_receipt_total(r)
    if saved == "pending":
        return 0.0
    if saved == "part_paid":
        return round(min(max(float(getattr(r, "amount_paid", 0) or 0), 0.0), total), 2)
    return total


def custom_receipt_balance(r) -> float:
    return round(custom_receipt_total(r) - custom_receipt_paid(r), 2)


_STATUS_STAMP = {
    "paid": ("PAID", GREEN),
    "part_paid": ("PART PAID", AMBER),
    "pending": ("PAYMENT PENDING", AMBER),
    "overdue": ("OVERDUE", RED),
}


def _rate_text(rate: float) -> str:
    return f"{rate:g}%"


def _custom_receipt_document(db: Session, r) -> _Document:
    company = r.company or db.query(Company).filter(Company.id == r.company_id).first()
    admin = _admin(db, company)
    email, _phone, _address = _company_contact(company, admin)
    code = (r.currency or "GBP").upper()
    total = custom_receipt_total(r)
    items = custom_receipt_items(r)
    table = _custom_receipt_table(items, code)
    pad = [""] * (len(table[0]) - 2)
    rate = float(getattr(r, "tax_rate", 0) or 0)
    if rate:
        table.append(pad + ["Subtotal", _money(custom_receipt_subtotal(r), code)])
        table.append(pad + [f"VAT ({_rate_text(rate)})", _money(custom_receipt_tax(r), code)])
        table.append(pad + ["Total inc VAT", _money(total, code)])
    else:
        table.append(pad + ["Total", _money(total, code)])
    closing = (
        f"Thanks for your business. If you have any questions about this receipt, please contact {email}."
        if email and email != "—"
        else "Thanks for your business."
    )
    if (r.notes or "").strip():
        closing = f"{r.notes.strip()} {closing}"
    status = custom_receipt_status(r)
    stamp, stamp_color = _STATUS_STAMP[status]
    paid = custom_receipt_paid(r)
    balance = custom_receipt_balance(r)
    unpaid = status in ("pending", "overdue") and paid <= 0
    due = getattr(r, "due_date", None)
    return _Document(
        company=company,
        admin=admin,
        title="Payment Receipt",
        reference=f"Receipt {custom_receipt_label(r)}",
        party_line=f"for {r.customer_name.strip()}" if (r.customer_name or "").strip() else "",
        party_detail=_vendor_address(r),
        paid_on=r.paid_on,
        date_label="dated" if status != "paid" else "paid on",
        due_text=f"payment due by {_long_date(due)}" if due and status != "paid" else None,
        amount_label="Amount Due" if unpaid else "Payment Amount",
        amount_text=f"{_money(total if unpaid else paid, code)} {code}",
        balance_text=f"{_money(balance, code)} {code}" if balance > 0 and not unpaid else None,
        method_label=_method_label(r.payment_method) if not unpaid else "",
        bank_lines=_bank_lines(custom_receipt_bank(r)),
        stamp=stamp,
        stamp_color=stamp_color,
        closing_note=closing,
        table=table,
    )


def render_custom_receipt(db: Session, r) -> bytes:
    return _render(_custom_receipt_document(db, r))


def send_custom_receipt(db: Session, r, user_id: int, to: Optional[str], cc: Optional[list[str]] = None) -> str:
    from datetime import datetime, timezone

    from app.services import email_config_service
    from app.services.invoice_email import LOGO_CID, logo_png

    recipient = (to or r.customer_email or "").strip()
    if not recipient:
        raise HTTPException(status_code=400, detail="There is no email address on record. Enter one to send the receipt.")
    code = (r.currency or "GBP").upper()
    label = custom_receipt_label(r)
    company = r.company or db.query(Company).filter(Company.id == r.company_id).first()
    message = _email_body(company, "custom_receipt", {"receipt_number": label, "amount": _money(custom_receipt_total(r), code)})
    logo = logo_png(company)
    subject = f"Payment Receipt {label}" + (f" from {company.name.strip()}" if (company.name or "").strip() else "")
    doc = _custom_receipt_document(db, r)
    body = render_receipt_email_html(doc, subject, message, custom_receipt_filename(r), f"cid:{LOGO_CID}" if logo else None)
    email_config_service.send_tenant_email(
        db, user_id, recipient, subject, body, "custom_receipt",
        [(custom_receipt_filename(r), _render(doc))], [(LOGO_CID, logo)] if logo else None, cc,
        trigger="custom_receipt",
    )
    r.sent_at = datetime.now(timezone.utc)
    db.commit()
    return recipient


def send_custom_receipt_reminder(db: Session, r, user_id: int, to: Optional[str], cc: Optional[list[str]] = None) -> str:
    """Chase the outstanding balance on a pending, part-paid or overdue custom receipt."""
    from datetime import datetime, timezone

    from app.services import email_config_service
    from app.services.invoice_email import LOGO_CID, logo_png

    if custom_receipt_status(r) == "paid" or custom_receipt_balance(r) <= 0:
        raise HTTPException(status_code=400, detail="This receipt is fully paid, so there is nothing to chase.")
    recipient = (to or r.customer_email or "").strip()
    if not recipient:
        raise HTTPException(status_code=400, detail="There is no email address on record. Enter one to send the reminder.")
    code = (r.currency or "GBP").upper()
    label = custom_receipt_label(r)
    company = r.company or db.query(Company).filter(Company.id == r.company_id).first()
    due = getattr(r, "due_date", None)
    message = _email_body(
        company,
        "custom_receipt_reminder",
        {
            "receipt_number": label,
            "amount": _money(custom_receipt_balance(r), code),
            "client_name": (r.customer_name or "").strip() or "there",
            "company_name": company.name or "",
            "due_date": _long_date(due) if due else "",
            "due_text": f", due on {_long_date(due)}" if due else "",
        },
    )
    logo = logo_png(company)
    from app.services.timezone_service import today_in_zone

    customer = (r.customer_name or "").strip()
    who = f"{customer}'s Receipt {label}" if customer else f"Receipt {label}"
    tail = "is now overdue" if due and due < today_in_zone(company) else "Due Gentle Reminder"
    subject = f"{who} for {_money(custom_receipt_balance(r), code)} {tail}"
    doc = _custom_receipt_document(db, r)
    body = render_receipt_email_html(doc, subject, message, custom_receipt_filename(r), f"cid:{LOGO_CID}" if logo else None)
    email_config_service.send_tenant_email(
        db, user_id, recipient, subject, body, "custom_receipt_reminder",
        [(custom_receipt_filename(r), _render(doc))], [(LOGO_CID, logo)] if logo else None, cc,
        trigger="custom_receipt_reminder",
    )
    r.reminder_sent_at = datetime.now(timezone.utc)
    db.commit()
    return recipient


def receipts_sent_at(db: Session, invoice_ids: list[int]) -> dict[int, datetime]:
    """When each invoice's receipt was last emailed, for those the customer already has.

    A payment recorded after the email is not on the receipt the customer has, so that
    invoice is left out until its receipt is sent again.
    """
    from sqlalchemy import func

    if not invoice_ids:
        return {}
    # Every receipt email is logged (send_invoice_receipt), so the log says when it last went.
    sent = dict(
        db.query(AuditLog.entity_id, func.max(AuditLog.created_at))
        .filter(
            AuditLog.entity_type == "invoice",
            AuditLog.entity_id.in_(invoice_ids),
            AuditLog.action == "receipt_sent",
        )
        .group_by(AuditLog.entity_id)
        .all()
    )
    if not sent:
        return {}
    recorded = dict(
        db.query(Payment.invoice_id, func.max(Payment.created_at))
        .filter(Payment.invoice_id.in_(list(sent)), Payment.deleted_at.is_(None))
        .group_by(Payment.invoice_id)
        .all()
    )
    # No payment left (it was reverted): the receipt that went out no longer stands.
    return {i: at for i, at in sent.items() if recorded.get(i) and recorded[i] <= at}


def invoice_receipt_rows(db: Session, company_id: int) -> list[dict]:
    """One row per invoice that has money recorded against it: what its receipt shows."""
    from sqlalchemy import func

    sums = (
        db.query(
            Payment.invoice_id,
            func.sum(Payment.amount).label("received"),
            func.max(Payment.paid_at).label("last_paid"),
            func.count(Payment.id).label("n"),
        )
        .filter(Payment.company_id == company_id, Payment.deleted_at.is_(None))
        .group_by(Payment.invoice_id)
        .subquery()
    )
    rows = (
        db.query(Invoice, sums.c.received, sums.c.last_paid, sums.c.n)
        .join(sums, sums.c.invoice_id == Invoice.id)
        .filter(Invoice.company_id == company_id, Invoice.deleted_at.is_(None), Invoice.status != "cancelled")
        .all()
    )
    sent = receipts_sent_at(db, [r[0].id for r in rows])
    out = []
    for inv, received, last_paid, n in rows:
        sent_at = sent.get(inv.id)
        received = round(float(received or 0), 2)
        if received <= 0:
            continue
        name, email = _billed_party(inv)
        balance = round(max(0.0, invoice_balance_due(db, inv)), 2)
        out.append({
            "invoice_id": inv.id,
            "reference": invoice_label(inv),
            "customer_name": None if name == "—" else name,
            "customer_email": email or None,
            "paid_on": last_paid.date().isoformat() if last_paid else None,
            "amount": received,
            "currency": (inv.currency or "GBP").upper(),
            "balance": balance,
            "payments": int(n or 0),
            "status": "paid" if balance <= 0 else "part_paid",
            "sent_at": sent_at.isoformat() if sent_at else None,
        })
    out.sort(key=lambda x: x["paid_on"] or "", reverse=True)
    return out
