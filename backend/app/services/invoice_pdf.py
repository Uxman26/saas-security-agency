from datetime import date
from io import BytesIO
from typing import List, Optional

from sqlalchemy.orm import Session

from app.models import Company, Invoice, InvoiceLine, Client, Site, Guard, User, Payment
from app.services.invoice_payment_service import invoice_amount_paid
from app.services.invoice_month import month_label
from app.services.invoice_ref import invoice_filename, invoice_label, invoice_no


def _money(v: float, currency: Optional[str] = None) -> str:
    from app.services.invoice_currency import INVOICE_CURRENCIES

    code = (currency or "GBP").upper()
    symbol = INVOICE_CURRENCIES.get(code, f"{code} ")
    digits = 0 if code == "JPY" else 2
    return f"{symbol}{float(v):,.{digits}f}"


def company_full_address(company: Optional[Company]) -> str:
    """The company address, one part per line: first line, second line, town/city,
    county, postcode, country. A postcode already typed into the street is not repeated."""
    if company is None:
        return ""
    from app.services.invoice_billto import address_block

    street = (company.address or "").strip()
    postcode = (getattr(company, "postcode", None) or "").strip()
    if postcode and postcode.replace(" ", "").upper() in street.replace(" ", "").upper():
        postcode = ""
    return address_block(
        street,
        getattr(company, "town_city", None),
        getattr(company, "county", None),
        postcode,
        getattr(company, "address_line_2", None),
        getattr(company, "country", None),
    )


def _company_contact(company: Company, admin: Optional[User]) -> tuple[str, str, str]:
    email = (company.email or "").strip() or (admin.email if admin else "") or "—"
    phone = (company.phone or "").strip() or "—"
    address = company_full_address(company) or "—"
    return email, phone, address


ACCENT_HEX = "#D7141A"
# Brand orange for the bar under INVOICE, the line-table header and the payment-details bar.
BRAND_HEX = "#F45100"
DARK_HEX = "#1F1F1F"
NAVY_HEX = DARK_HEX  # statement PDF still imports the old name
SOFT_HEX = "#FDECEC"
PANEL_HEX = "#F4F4F5"
DEFAULT_DESCRIPTION = "security services"
EDGE_BAND = 11  # spacing kept where the top and bottom page strips used to be


def _long_date(d) -> str:
    return d.strftime("%d %B %Y") if d else "—"


def _hours(v: float) -> str:
    return f"{round(float(v), 2):g}"


def _numbered_canvas_class():
    """Canvas that knows the page count, so each page can say "Page X of Y"."""
    from reportlab.pdfgen import canvas as rl_canvas

    class NumberedCanvas(rl_canvas.Canvas):
        footer_ref = ""

        def __init__(self, *a, **kw):
            super().__init__(*a, **kw)
            self._saved = []

        def showPage(self):
            self._saved.append(dict(self.__dict__))
            self._startPage()

        def save(self):
            total = len(self._saved)
            for state in self._saved:
                self.__dict__.update(state)
                w, _h = self._pagesize
                self.saveState()
                self.setFont("Helvetica", 7.5)
                self.setFillColorRGB(0x71 / 255, 0x71 / 255, 0x7A / 255)
                self.drawRightString(w - 1.5 * 28.3465, 44 + 3.2, f"{self.footer_ref}  |  Page {self._pageNumber} of {total}")
                self.restoreState()
                super().showPage()
            super().save()

    return NumberedCanvas


def _line_timing(ln):
    start = (ln.shift_start or "").strip()
    end = (ln.shift_end or "").strip()
    if start and end:
        return f"{start} - {end}"
    return start or end or None


# Staff are named on a row when there are only a few of them; a busy day shows the count.
MAX_STAFF_NAMES = 3


def _staff_names(group) -> list:
    # Only lines where the staff member was picked by hand (rota lines keep names off).
    names = sorted(
        {
            (ln.guard.full_name or "").strip()
            for ln in group
            if getattr(ln, "show_staff", None) and getattr(ln, "guard", None) and ln.guard.full_name
        }
    )
    return names if 0 < len(names) <= MAX_STAFF_NAMES else []


def _day_row(group, site_map) -> dict:
    first = group[0]
    day = first.shift_date
    # Operatives is the Qty typed in: left blank (or 0), none are shown, even with staff
    # picked. Mirrors groupInvoiceLines() in lib/invoice-lines.ts.
    qty = sum(float(l.quantity) for l in group if l.quantity)
    return {
        "shift_date": day,
        "label": day.strftime("%d/%m/%Y"),
        "site_names": sorted({site_map[l.site_id].name for l in group if l.site_id in site_map}),
        "operatives": int(qty),
        "hours": round(sum(float(l.hours or 0) for l in group), 2),
        "rate": float(first.rate or 0),
        "rate_is_blended": False,
        "amount": round(sum(float(l.amount or 0) for l in group), 2),
        "timing": _line_timing(first) or "—",
        "description": (first.description or "").strip() or "Security services",
        "service_detail": (getattr(first, "service_detail", None) or "").strip(),
        "staff_names": _staff_names(group),
    }


def _undated_row(ln, site_map) -> dict:
    # No description typed: leave the Date cell blank rather than inventing a word.
    label = ln.description or ("Allowance" if float(ln.allowance_amount or 0) > 0 else "")
    return {
        "shift_date": None,
        "label": label,
        "site_names": [site_map[ln.site_id].name] if ln.site_id in site_map else [],
        # A hand-entered line's Qty is the number of staff; a bare allowance has none.
        "operatives": int(float(ln.quantity or 0)) if (ln.hours or ln.rate) else 0,
        "hours": round(float(ln.hours or 0), 2),
        "rate": float(ln.rate) if ln.rate else None,
        "rate_is_blended": False,
        "amount": round(float(ln.amount or 0), 2),
        "timing": _line_timing(ln) or "—",
        "description": label,
        "service_detail": (getattr(ln, "service_detail", None) or "").strip(),
        "staff_names": _staff_names([ln]),
    }


def _group_lines_by_day(lines, site_map) -> list:
    """The rows an invoice prints. Mirrors groupInvoiceLines() in lib/invoice-lines.ts.

    Lines arranged by hand (any has a position) print one row each, in that order.
    Otherwise (rota invoices) there is one row per kind of shift on a day (date,
    description, timing, rate, site), and undated lines keep a row each after the work.
    """
    if any(getattr(ln, "position", None) is not None for ln in lines):
        from app.services.invoice_service import ordered_lines

        return [_day_row([ln], site_map) if ln.shift_date else _undated_row(ln, site_map) for ln in ordered_lines(lines)]

    groups: dict = {}
    undated: list = []
    for ln in lines:
        if ln.shift_date:
            key = (
                ln.shift_date,
                (ln.description or "").strip().lower(),
                _line_timing(ln) or "",
                round(float(ln.rate or 0), 4),
                ln.site_id or 0,
                (getattr(ln, "service_detail", None) or "").strip().lower(),
            )
            groups.setdefault(key, []).append(ln)
        else:
            undated.append(ln)

    ordered = sorted(groups.values(), key=lambda g: (g[0].shift_date, (g[0].shift_start or "")))
    return [_day_row(g, site_map) for g in ordered] + [_undated_row(ln, site_map) for ln in undated]


def render_invoice_pdf(
    db: Session,
    inv: Invoice,
    company: Company,
    client: Optional[Client],
    lines: List[InvoiceLine],
    admin: Optional[User] = None,
) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import cm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    from app.services.pdf_branding import branded_bottom_margin, build_branded, company_logo_flowable

    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        rightMargin=1.5 * cm,
        leftMargin=1.5 * cm,
        topMargin=1.2 * cm + EDGE_BAND,
        bottomMargin=branded_bottom_margin(1.2 * cm) + EDGE_BAND,
    )
    styles = getSampleStyleSheet()
    ACCENT = colors.HexColor(ACCENT_HEX)
    BRAND = colors.HexColor(BRAND_HEX)
    DARK = colors.HexColor(DARK_HEX)
    PANEL = colors.HexColor(PANEL_HEX)
    SOFT = colors.HexColor(SOFT_HEX)
    LINE = colors.HexColor("#e4e4e7")
    story = []

    logo_flowable = company_logo_flowable(company, 3.0 * cm, 2.6 * cm)

    # ── Header: logo | company details | divider | INVOICE ───────────────────────
    name_style = ParagraphStyle("CoName", parent=styles["Normal"], fontSize=13, leading=16, fontName="Helvetica-Bold", textColor=DARK)
    small = ParagraphStyle("Small", parent=styles["Normal"], fontSize=8, leading=11, textColor=colors.HexColor("#52525b"))
    word_style = ParagraphStyle("InvWord", parent=styles["Normal"], fontSize=28, leading=30, fontName="Helvetica-Bold", textColor=DARK)

    email, phone, address = _company_contact(company, admin)
    details = [Paragraph((company.name or "Company").upper(), name_style), Spacer(1, 3)]
    for bit in (address, phone, email, (getattr(company, "website", None) or "").strip()):
        if bit and bit != "—":
            details.append(Paragraph(bit.replace("\n", "<br/>"), small))

    underline = Table([[""]], colWidths=[4.2 * cm], rowHeights=[4])
    underline.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), BRAND), ("LEFTPADDING", (0, 0), (-1, -1), 0)]))
    word_cell = [Paragraph("INVOICE", word_style), Spacer(1, 4), underline]

    if logo_flowable is not None:
        head_row = [logo_flowable, details, word_cell]
        head_w = [3.4 * cm, 8.4 * cm, 6.2 * cm]
    else:
        head_row = [details, word_cell]
        head_w = [11.8 * cm, 6.2 * cm]
    t_head = Table([head_row], colWidths=head_w)
    t_head.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (0, 0), 0),
        ("LEFTPADDING", (-1, 0), (-1, 0), 18),
        ("LINEBEFORE", (-1, 0), (-1, 0), 0.6, LINE),
    ]))
    story.append(t_head)
    story.append(Spacer(1, 16))

    # An invoice raised against a site that belongs to no client has no customer record.
    # The site's own name and contact details are what the bill is addressed to instead.
    bill_site = None
    if getattr(inv, "billed_site_id", None):
        bill_site = db.query(Site).filter(Site.id == inv.billed_site_id).first()
    if client is None and bill_site is None:
        for ln in lines:
            if getattr(ln, "site", None):
                bill_site = ln.site
                break
    # Registered company name and billing address (see invoice_billto.billing_party).
    from app.services.invoice_billto import billing_party

    _party = billing_party(client, bill_site, getattr(inv, "billed_contractor", None))
    bill_to = _party["name"]
    bill_contact = _party["contact"]
    bill_address = _party["address"]
    bill_email = _party["email"]
    bill_phone = _party["phone"]

    label_style = ParagraphStyle("Lbl", parent=styles["Normal"], fontSize=8, fontName="Helvetica-Bold", textColor=ACCENT)
    billee_style = ParagraphStyle("Billee", parent=styles["Normal"], fontSize=11, leading=14, fontName="Helvetica-Bold", textColor=DARK)

    bill_cell = [Paragraph("BILL TO", label_style), Spacer(1, 4), Paragraph(bill_to.upper(), billee_style)]
    # Name, then the address, then who it is for: the order a letter is addressed in.
    for bit in (bill_address, bill_contact):
        if bit:
            bill_cell.append(Paragraph(str(bit).replace("\n", "<br/>"), small))
    if bill_phone or bill_email:
        bill_cell.append(Spacer(1, 8))
        for bit in (bill_phone, bill_email):
            if bit:
                bill_cell.append(Paragraph(str(bit), small))

    paid = invoice_amount_paid(db, inv.id)
    from app.services.invoice_payment_service import invoice_credit_applied, invoice_balance_due

    credited = invoice_credit_applied(db, inv.id)
    balance = invoice_balance_due(db, inv)
    amount_due = balance if (paid > 0 or credited > 0) else float(inv.total or 0)
    cur = (getattr(inv, "currency", None) or "GBP").upper()

    def money(v) -> str:
        return _money(v, cur)

    site_ids = list({ln.site_id for ln in lines if ln.site_id})
    site_map = {s.id: s for s in db.query(Site).filter(Site.id.in_(site_ids)).all()} if site_ids else {}
    rows = _group_lines_by_day(lines, site_map)
    all_sites = {n for r in rows for n in r["site_names"]}
    multi_site = len(all_sites) > 1

    # Only the fields that were filled in: a blank field leaves out its label too.
    inv_date = inv.invoice_date
    meta_rows = [["Invoice Number:", invoice_no(inv)]]
    if inv_date:
        meta_rows.append(["Invoice Date:", _long_date(inv_date)])
    # The month the work is for, when one was chosen on the invoice.
    if inv.billing_month:
        meta_rows.append(["Invoice Month:", month_label(inv.billing_month)])
    # The billing period, after the invoice date; short dates so it fits the box. A period
    # the server filled in (none was typed) stays off the client's copy.
    ps, pe = inv.period_start or inv.period_end, inv.period_end or inv.period_start
    if ps and not getattr(inv, "period_auto", False):
        period = ps.strftime("%d/%m/%Y") if ps == pe else f"{ps:%d/%m/%Y} – {pe:%d/%m/%Y}"
        meta_rows.append(["Period:", period])
    if inv.due_date:
        # Due the day it is dated: "On Receipt" rather than repeating the date.
        meta_rows.append(["Payment Due:", "On Receipt" if inv.due_date == inv_date else _long_date(inv.due_date)])
    po_number = (getattr(inv, "po_number", None) or "").strip()
    if po_number:
        meta_rows.append(["Purchase Order:", po_number])
    # Every line on one site: name it once here (several sites are named per line below),
    # unless the bill is already addressed to that site.
    if len(all_sites) == 1:
        only_site = next(iter(all_sites))
        if only_site.strip().lower() != (bill_to or "").strip().lower():
            meta_rows.append(["Site:", only_site])
    # Long values (a site name, a PO) wrap inside the box instead of running past it.
    from xml.sax.saxutils import escape as _esc

    meta_val = ParagraphStyle("MetaVal", parent=styles["Normal"], fontSize=8.5, leading=10.5, textColor=DARK, alignment=2)
    meta_rows = [[k, Paragraph(_esc(str(v)), meta_val) if len(str(v)) > 24 else v] for k, v in meta_rows]
    t_meta_inner = Table(meta_rows, colWidths=[3.4 * cm, 4.6 * cm])
    t_meta_inner.setStyle(TableStyle([
        ("FONTNAME", (0, 0), (0, -1), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 8.5),
        ("TEXTCOLOR", (0, 0), (-1, -1), DARK),
        ("ALIGN", (1, 0), (1, -1), "RIGHT"),
        ("LINEBELOW", (0, 0), (-1, -1), 0.4, LINE),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
    ]))
    due_label = f"Balance Due ({cur}):" if (paid > 0 or credited > 0) else f"Amount Due ({cur}):"
    t_due = Table([[due_label, money(amount_due)]], colWidths=[4.0 * cm, 4.0 * cm])
    t_due.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), SOFT),
        ("TEXTCOLOR", (0, 0), (0, 0), ACCENT),
        ("TEXTCOLOR", (1, 0), (1, 0), DARK),
        ("FONTNAME", (0, 0), (-1, -1), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (0, 0), 9),
        ("FONTSIZE", (1, 0), (1, 0), 14),
        ("ALIGN", (1, 0), (1, 0), "RIGHT"),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 8),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
    ]))
    meta_box = Table([[[t_meta_inner, Spacer(1, 8), t_due]]], colWidths=[8.6 * cm])
    meta_box.setStyle(TableStyle([
        ("BOX", (0, 0), (-1, -1), 0.6, LINE),
        ("LEFTPADDING", (0, 0), (-1, -1), 10),
        ("RIGHTPADDING", (0, 0), (-1, -1), 10),
        ("TOPPADDING", (0, 0), (-1, -1), 8),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 10),
    ]))
    t_top = Table([[bill_cell, "", meta_box]], colWidths=[9.0 * cm, 0.4 * cm, 8.6 * cm])
    t_top.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("BACKGROUND", (0, 0), (0, 0), PANEL),
        ("LEFTPADDING", (0, 0), (0, 0), 12),
        ("RIGHTPADDING", (0, 0), (0, 0), 12),
        ("TOPPADDING", (0, 0), (0, 0), 12),
        ("BOTTOMPADDING", (0, 0), (0, 0), 12),
        ("LEFTPADDING", (1, 0), (-1, 0), 0),
        ("RIGHTPADDING", (1, 0), (-1, 0), 0),
        ("TOPPADDING", (1, 0), (-1, 0), 0),
        ("BOTTOMPADDING", (1, 0), (-1, 0), 0),
    ]))
    story.append(t_top)
    story.append(Spacer(1, 18))

    # ── Lines: Date | Operatives | Hours | Timings | Rate | Amount ───────────────
    cell = ParagraphStyle("Cell", parent=styles["Normal"], fontSize=8.5, leading=10.5, textColor=DARK)
    cell_bold = ParagraphStyle("CellB", parent=cell, fontName="Helvetica-Bold")
    cell_muted = ParagraphStyle("CellMuted", parent=styles["Normal"], fontSize=7, leading=9, textColor=colors.HexColor("#71717a"))
    hdr = {
        "date": "DATE",
        "description": "DESCRIPTION",
        "operatives": "OPERATIVES",
        "hours": "HOURS",
        "shift_timing": "TIMINGS",
        "rate": "RATE",
        "amount": "AMOUNT",
    }
    headers_json = getattr(inv, "column_headers_json", None)
    if headers_json:
        try:
            import json as _json
            custom = _json.loads(headers_json) if isinstance(headers_json, str) else headers_json
            if isinstance(custom, dict):
                hdr = {k: str(custom.get(k) or v).upper() for k, v in hdr.items()}
        except Exception:
            pass

    # Columns: Date | Operatives | Timings | Hours | Rate | Amount. A line's description is
    # not a column: it sits on a compact line under that line's figures, across the full width.
    data = [[hdr["date"], hdr["operatives"], hdr["shift_timing"], hdr["hours"], hdr["rate"], hdr["amount"]]]
    desc_line = ParagraphStyle("DescLine", parent=cell, fontSize=8, leading=10, textColor=colors.HexColor("#3f3f46"))
    desc_lbl = ParagraphStyle("DescLbl", parent=desc_line, fontName="Helvetica-Bold", textColor=BRAND)
    # "Description" as it is titled on this invoice (a custom title keeps its own case).
    _custom_desc = None
    try:
        _cj = getattr(inv, "column_headers_json", None)
        import json as _json_desc

        _cd = (_json_desc.loads(_cj) if isinstance(_cj, str) else _cj) if _cj else None
        _custom_desc = str(_cd.get("description") or "").strip() if isinstance(_cd, dict) else None
    except Exception:
        _custom_desc = None
    desc_title = _custom_desc or "Description"
    panels = {}  # data row index -> the description panel's content
    for row in rows:
        dated = row.get("shift_date") is not None
        desc = (row.get("description") or "").strip()
        if desc.lower() == DEFAULT_DESCRIPTION:
            desc = ""
        detail = []
        if row.get("service_detail") and row["service_detail"].lower() not in {desc.lower(), *(n.lower() for n in row["site_names"])}:
            detail.append(row["service_detail"])
        if row.get("staff_names"):
            detail.append(", ".join(row["staff_names"]))
        if multi_site and row["site_names"]:
            detail.append(", ".join(row["site_names"]))
        hours = float(row["hours"] or 0)
        rate = row["rate"]
        ops = int(row["operatives"] or 0)
        timing = row.get("timing") or "—"
        data.append([
            Paragraph(_esc(_long_date(row["shift_date"])), cell) if dated else "",
            str(ops) if ops else "",
            "" if timing == "—" else timing,
            _hours(hours) if hours else "",
            money(float(rate)) if rate else "",
            money(row["amount"] or 0),
        ])
        if desc or detail:
            # One compact line under the figures: the description, then its details in grey.
            text = _esc(desc).replace("\n", "<br/>") if desc else ""
            if detail:
                text += ('<font color="#71717a" size="7.5">%s%s</font>' % (" · " if desc else "", _esc(" · ".join(detail))))
            panels[len(data) - 1] = text
    no_lines = len(data) == 1
    if no_lines:
        data.append([Paragraph("No line items", cell_muted), "", "", "", "", ""])
    # A column no line fills in (no date, no times...) is left out entirely.
    widths = [3.6, 2.6, 3.2, 2.2, 2.6, 3.8]
    drop = set()
    if no_lines or not any(r.get("shift_date") is not None for r in rows):
        drop.add(0)
    if not any(int(r["operatives"] or 0) for r in rows):
        drop.add(1)
    if not any((r.get("timing") or "—") != "—" for r in rows):
        drop.add(2)
    # Hours and Rate too: a bill of fixed charges has neither.
    if not any(float(r["hours"] or 0) for r in rows):
        drop.add(3)
    if not any(r["rate"] for r in rows):
        drop.add(4)
    if no_lines:
        drop.discard(0)
    keep = [i for i in range(6) if i not in drop]
    kept = [widths[i] for i in keep]
    # Spread the full table width over the columns kept.
    total_w = sum(widths)
    scale = total_w / sum(kept)
    col_widths = [w * scale * cm for w in kept]
    ncols = len(keep)
    # Each description panel becomes a row of its own under its line, spanning every column.
    out = [[r[i] for i in keep] for r in data[:1]]
    style_cmds = []
    line_end_rows = []
    for idx in range(1, len(data)):
        out.append([data[idx][i] for i in keep])
        if idx in panels:
            # A slim grey bar: "Description" in bold, a divider, then the text in normal weight.
            label = Paragraph(_esc(desc_title), desc_lbl)
            from reportlab.pdfbase.pdfmetrics import stringWidth

            # The title's own width plus the cell padding, so it never wraps.
            label_w = stringWidth(desc_title, "Helvetica-Bold", 8) + 16 + 2
            bar_w = sum(col_widths) - 0.3 * cm
            bar = Table([[label, Paragraph(panels[idx], desc_line)]], colWidths=[label_w, bar_w - label_w])
            bar_style = [
                ("BACKGROUND", (0, 0), (-1, -1), PANEL),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LINEBEFORE", (1, 0), (1, 0), 0.6, colors.HexColor("#d4d4d8")),
                ("LEFTPADDING", (0, 0), (-1, -1), 8),
                ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]
            try:
                bar.setStyle(TableStyle(bar_style + [("ROUNDEDCORNERS", [4, 4, 4, 4])]))
            except Exception:
                bar.setStyle(TableStyle(bar_style))
            out.append([bar] + [""] * (ncols - 1))
            r = len(out) - 1
            style_cmds += [
                ("SPAN", (0, r), (-1, r)),
                ("TOPPADDING", (0, r), (-1, r), 0),
                ("BOTTOMPADDING", (0, r), (-1, r), 8),
                ("LEFTPADDING", (0, r), (-1, r), 0.15 * cm),
                ("RIGHTPADDING", (0, r), (-1, r), 0.15 * cm),
                ("ALIGN", (0, r), (-1, r), "LEFT"),
            ]
            # The figures and their panel read as one item: no rule between them.
            style_cmds.append(("BOTTOMPADDING", (0, r - 1), (-1, r - 1), 3))
        line_end_rows.append(len(out) - 1)
    data = out
    first_is_date = 0 in keep
    t_lines = Table(data, colWidths=col_widths, repeatRows=1)
    style_cmds = [
        ("BACKGROUND", (0, 0), (-1, 0), BRAND),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 8.5),
        ("TEXTCOLOR", (1, 1), (-1, -1), DARK),
        # Date reads left; the figures are centred and Amount sits right.
        ("ALIGN", (1 if first_is_date else 0, 0), (-1, -1), "CENTER"),
        ("ALIGN", (-1, 0), (-1, -1), "RIGHT"),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 8),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
        ("LEFTPADDING", (0, 0), (-1, -1), 10),
        ("RIGHTPADDING", (0, 0), (-1, -1), 10),
    ] + style_cmds + [("LINEBELOW", (0, r), (-1, r), 0.4, LINE) for r in line_end_rows]
    t_lines.setStyle(TableStyle(style_cmds))
    story.append(t_lines)
    story.append(Spacer(1, 14))

    # ── Notes (only when set) and totals panel ──────────────────────────────────
    notes_cell = []
    if (inv.notes or "").strip():
        notes_cell += [Paragraph("NOTES", label_style), Spacer(1, 4), Paragraph(inv.notes.strip().replace("\n", "<br/>"), small)]
    from app.services.invoice_billto import client_visible_rota_review

    _rota_review = client_visible_rota_review(getattr(inv, "rota_review", None))
    if _rota_review:
        if notes_cell:
            notes_cell.append(Spacer(1, 8))
        notes_cell += [
            Paragraph("ROTA REVIEW", ParagraphStyle("Rr", parent=label_style, textColor=colors.HexColor("#71717a"))),
            Spacer(1, 2),
            Paragraph(_rota_review.replace("\n", "<br/>"), small),
        ]
    if notes_cell:
        notes_box = Table([[notes_cell]], colWidths=[9 * cm])
        notes_box.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), PANEL),
            ("LEFTPADDING", (0, 0), (-1, -1), 10),
            ("RIGHTPADDING", (0, 0), (-1, -1), 10),
            ("TOPPADDING", (0, 0), (-1, -1), 10),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 10),
        ]))
    else:
        notes_box = ""

    sums = [["Subtotal:", money(inv.subtotal or 0)]]
    # No VAT charged: leave the VAT line off rather than print "VAT 0%: £0.00".
    if float(inv.tax_amount or 0) or float(inv.tax_rate or 0):
        sums.append([f"VAT {inv.tax_rate or 0:g}%:", money(inv.tax_amount or 0)])
    t_sums = Table(sums, colWidths=[4.0 * cm, 3.6 * cm])
    t_sums.setStyle(TableStyle([
        ("ALIGN", (1, 0), (1, -1), "RIGHT"),
        ("FONTSIZE", (0, 0), (-1, -1), 9),
        ("FONTNAME", (1, 0), (1, -1), "Helvetica-Bold"),
        ("TEXTCOLOR", (0, 0), (-1, -1), DARK),
        ("LINEBELOW", (0, -1), (-1, -1), 0.4, LINE),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
    ]))
    t_total = Table([[f"TOTAL DUE ({cur}):", money(inv.total or 0)]], colWidths=[3.8 * cm, 3.8 * cm])
    t_total.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), SOFT),
        ("TEXTCOLOR", (0, 0), (0, 0), ACCENT),
        ("TEXTCOLOR", (1, 0), (1, 0), DARK),
        ("FONTNAME", (0, 0), (-1, -1), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (0, 0), 9),
        ("FONTSIZE", (1, 0), (1, 0), 14),
        ("ALIGN", (1, 0), (1, 0), "RIGHT"),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 8),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
    ]))
    totals_bits = [t_sums, Spacer(1, 8), t_total]
    if paid > 0 or credited > 0:
        extra = []
        if paid > 0:
            extra.append(["Amount paid:", money(paid)])
        if credited > 0:
            extra.append(["Credits applied:", money(credited)])
        extra.append(["Balance due:", money(balance)])
        t_extra = Table(extra, colWidths=[4.0 * cm, 3.6 * cm])
        t_extra.setStyle(TableStyle([
            ("ALIGN", (1, 0), (1, -1), "RIGHT"),
            ("FONTSIZE", (0, 0), (-1, -1), 8.5),
            ("FONTNAME", (0, -1), (-1, -1), "Helvetica-Bold"),
            ("TEXTCOLOR", (0, -1), (-1, -1), ACCENT),
            ("LEFTPADDING", (0, 0), (-1, -1), 0),
            ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ]))
        totals_bits += [Spacer(1, 6), t_extra]
    totals_box = Table([[totals_bits]], colWidths=[8.4 * cm])
    totals_box.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), PANEL),
        ("LEFTPADDING", (0, 0), (-1, -1), 10),
        ("RIGHTPADDING", (0, 0), (-1, -1), 10),
        ("TOPPADDING", (0, 0), (-1, -1), 10),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 10),
    ]))
    st = Table([[notes_box, totals_box]], colWidths=[9.6 * cm, 8.4 * cm])
    st.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
    ]))
    story.append(st)

    from app.models import CreditNote

    credits = (
        db.query(CreditNote)
        .filter(CreditNote.invoice_id == inv.id, CreditNote.status == "issued")
        .order_by(CreditNote.credit_date.desc())
        .all()
    )
    if credits:
        story.append(Spacer(1, 14))
        story.append(Paragraph("<b>Credit notes</b>", styles["Heading3"]))
        cn_data = [["Date", "Number", "Reason", "Amount"]]
        for cn in credits:
            cn_data.append(
                [
                    cn.credit_date.strftime("%d/%m/%Y") if cn.credit_date else "",
                    cn.number or f"CN-{cn.id}",
                    (cn.reason or "")[:40],
                    money(cn.total or 0),
                ]
            )
        t_cn = Table(cn_data, colWidths=[3 * cm, 3 * cm, 6 * cm, 3 * cm])
        t_cn.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), PANEL),
            ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
            ("FONTSIZE", (0, 0), (-1, -1), 8),
            ("GRID", (0, 0), (-1, -1), 0.25, LINE),
            ("ALIGN", (3, 1), (3, -1), "RIGHT"),
        ]))
        story.append(t_cn)

    # ── Payment details card ────────────────────────────────────────────────────
    payee_account_name = getattr(inv, "payee_account_name", None) or company.account_name
    payee_bank_name = getattr(inv, "payee_bank_name", None) or company.bank_name
    payee_sort = getattr(inv, "payee_sort_code", None) or company.sort_code
    payee_number = getattr(inv, "payee_account_number", None) or company.account_number
    payee_iban = getattr(inv, "payee_iban", None) or company.iban
    payee_swift = getattr(inv, "payee_swift_code", None) or company.swift_code
    has_payee = any([(payee_account_name or "").strip(), (payee_bank_name or "").strip(), (payee_sort or "").strip(), (payee_number or "").strip(), (payee_iban or "").strip()])
    if has_payee:
        story.append(Spacer(1, 18))
        pay_title = ParagraphStyle("PayT", parent=styles["Normal"], fontSize=10, leading=13, fontName="Helvetica-Bold", textColor=colors.white)
        pay_label = ParagraphStyle("PayLbl", parent=styles["Normal"], fontSize=9, leading=12, fontName="Helvetica-Bold", textColor=colors.white)
        pay_value = ParagraphStyle("PayVal", parent=styles["Normal"], fontSize=12, leading=15, fontName="Helvetica-Bold", textColor=colors.white)
        pay_sub = ParagraphStyle("PaySub", parent=styles["Normal"], fontSize=7.5, leading=10, textColor=colors.HexColor("#d4d4d8"))
        left_bits = [Paragraph("PAYMENT DETAILS", pay_title), Spacer(1, 3)]
        if (payee_bank_name or "").strip():
            left_bits.append(Paragraph(payee_bank_name.strip(), pay_label))
        if (payee_account_name or "").strip():
            left_bits.append(Paragraph(f"Account Name: {payee_account_name.strip()}", pay_sub))
        bar = Table([[left_bits]], colWidths=[8.2 * cm])
        bar.setStyle(TableStyle([
            ("LINEBEFORE", (0, 0), (0, -1), 3, BRAND),
            ("LEFTPADDING", (0, 0), (-1, -1), 10),
        ]))
        boxes = []
        for label, value in (("Account No.", (payee_number or "").strip()), ("Sort Code", (payee_sort or "").strip())):
            if not value:
                continue
            box = Table([[Paragraph(label, pay_sub)], [Paragraph(value, pay_value)]], colWidths=[3.8 * cm])
            box.setStyle(TableStyle([
                ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#333333")),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ("LEFTPADDING", (0, 0), (-1, -1), 9),
            ]))
            boxes.append(box)
        right_cell = Table([boxes], colWidths=[4.0 * cm] * len(boxes)) if boxes else ""
        band = Table([[bar, right_cell]], colWidths=[9.6 * cm, 8.4 * cm])
        band.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), DARK),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("ALIGN", (1, 0), (1, 0), "RIGHT"),
            ("LEFTPADDING", (0, 0), (0, 0), 14),
            ("TOPPADDING", (0, 0), (-1, -1), 14),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 14),
            ("RIGHTPADDING", (0, 0), (-1, -1), 10),
        ]))
        story.append(band)
        for label, value in (("IBAN", (payee_iban or "").strip()), ("SWIFT / BIC", (payee_swift or "").strip())):
            if not value:
                continue
            story.append(Paragraph(f"<font size=7 color='#71717a'>{label}: {value}</font>", styles["Normal"]))

    # ── Footer: registration numbers left, invoice reference right ──────────────
    story.append(Spacer(1, 16))
    foot_left = []
    if (company.vat_number or "").strip():
        foot_left.append(f"VAT Registration Number: {company.vat_number.strip()}")
    if (company.registration_number or "").strip():
        foot_left.append(f"Company Registration Number: {company.registration_number.strip()}")
    foot_style = ParagraphStyle("Foot", parent=styles["Normal"], fontSize=7.5, leading=10, textColor=colors.HexColor("#52525b"))
    foot_right = ParagraphStyle("FootR", parent=foot_style, alignment=2)
    t_foot = Table(
        [[Paragraph("<br/>".join(foot_left) or " ", foot_style), Paragraph(f"Invoice {getattr(inv, 'invoice_number', None) or f'#{inv.id}'}", foot_right)]],
        colWidths=[12 * cm, 6 * cm],
    )
    t_foot.setStyle(TableStyle([
        ("LINEABOVE", (0, 0), (-1, 0), 0.5, LINE),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 8),
        ("LEFTPADDING", (0, 0), (0, 0), 0),
        ("RIGHTPADDING", (-1, 0), (-1, 0), 0),
    ]))
    story.append(t_foot)

    canvas_cls = _numbered_canvas_class()
    canvas_cls.footer_ref = f"Invoice {getattr(inv, 'invoice_number', None) or f'#{inv.id}'}"
    build_branded(doc, story, canvasmaker=canvas_cls, powered_by=True)
    return buf.getvalue()
