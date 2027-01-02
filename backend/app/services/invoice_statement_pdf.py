from __future__ import annotations

import os
from datetime import date
from io import BytesIO
from typing import Any

from app.services.invoice_month import month_label
from app.services.invoice_pdf import DARK_HEX
from app.services.image_avif_service import AVIF_EXT
from app.storage_paths import resolve_storage_path

# ControlOps brand orange (matches frontend --primary), not invoice red.
STATEMENT_ACCENT_HEX = "#F45100"
STATEMENT_SOFT_HEX = "#FFF4ED"
MUTED_HEX = "#64748b"
TEXT_HEX = "#334155"
RULE_HEX = "#e2e8f0"
PANEL_GREY_HEX = "#f3f4f6"
RED_HEX = "#b91c1c"
RED_SOFT_HEX = "#fef0f0"
RED_RULE_HEX = "#f5c2c2"
GREEN_HEX = "#047857"
GREEN_SOFT_HEX = "#e7f6ee"
AMBER_HEX = "#b45309"
AMBER_SOFT_HEX = "#fef3c7"

FOOTER_SPACE = 26  # points kept above the powered-by banner for the statement footer


def _money(v: float) -> str:
    return f"£{float(v):,.2f}"


def _fmt_date(iso: str | None) -> str:
    """dd/mm/yyyy, the way dates are shown on the statement."""
    if not iso:
        return "-"
    try:
        y, m, d = iso[:10].split("-")
        return f"{int(d):02d}/{int(m):02d}/{y}"
    except (ValueError, IndexError):
        return iso


def _fmt_long(iso: str | None) -> str:
    """01 Dec 2026, for the statement period under the title."""
    if not iso:
        return "-"
    try:
        y, m, d = iso[:10].split("-")
        months = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
        return f"{int(d):02d} {months[int(m) - 1]} {y}"
    except (ValueError, IndexError):
        return iso


def _esc(v: Any) -> str:
    return str(v or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _address_html(addr: str | None) -> str:
    return "<br/>".join(_esc(x.strip()) for x in (addr or "").splitlines() if x.strip())


def _compact_address(addr: str | None) -> str:
    """First line, then the rest of the address run together on a second line."""
    parts = [x.strip() for x in (addr or "").splitlines() if x.strip()]
    if len(parts) <= 2:
        return "\n".join(parts)
    return parts[0] + "\n" + ", ".join(parts[1:])


def _join_words(items: list[str]) -> str:
    if len(items) <= 1:
        return "".join(items)
    return ", ".join(items[:-1]) + " and " + items[-1]


def _logo_flowable(company: dict[str, Any]):
    """Same logo retrieval path as invoice PDFs (uploaded company logo)."""
    from reportlab.lib.units import cm
    from reportlab.platypus import Image as RLImage
    from PIL import Image

    logo_path = company.get("logo_path")
    logo_resolved = resolve_storage_path(logo_path) if logo_path else None
    if not logo_resolved:
        return None
    try:
        ext = os.path.splitext(logo_resolved)[1].lower()
        if ext == AVIF_EXT:
            avif_buf = BytesIO()
            Image.open(logo_resolved).save(avif_buf, format="PNG")
            avif_buf.seek(0)
            return RLImage(avif_buf, width=2.2 * cm, height=2.0 * cm, kind="proportional")
        return RLImage(logo_resolved, width=2.2 * cm, height=2.0 * cm, kind="proportional")
    except Exception:
        return None


def _numbered_canvas(footer_left: str, footer_right: str):
    """A canvas that writes the statement footer, with "Page n of m", on every page."""
    from reportlab.lib import colors
    from reportlab.pdfgen.canvas import Canvas

    from app.services.pdf_branding import BANNER_HEIGHT

    class _Canvas(Canvas):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self._pages: list[dict] = []

        def showPage(self):
            self._pages.append(dict(self.__dict__))
            self._startPage()

        def save(self):
            total = len(self._pages)
            for state in self._pages:
                self.__dict__.update(state)
                self._footer(total)
                super().showPage()
            super().save()

        def _footer(self, total: int):
            w, _h = self._pagesize
            left, right = 1.5 * 28.3465, w - 1.5 * 28.3465
            y = 6 + BANNER_HEIGHT + 10
            self.saveState()
            self.setStrokeColor(colors.HexColor(RULE_HEX))
            self.setLineWidth(0.6)
            self.line(left, y + 12, right, y + 12)
            self.setFont("Helvetica", 7.5)
            self.setFillColor(colors.HexColor(MUTED_HEX))
            self.drawString(left, y, footer_left)
            self.drawRightString(right, y, f"{footer_right}   |   Page {self._pageNumber} of {total}")
            self.restoreState()

    return _Canvas


def render_statement_pdf(data: dict[str, Any]) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import cm
    from reportlab.platypus import KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    from app.services.pdf_branding import branded_bottom_margin, build_branded

    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        rightMargin=1.5 * cm,
        leftMargin=1.5 * cm,
        topMargin=1.0 * cm,
        bottomMargin=branded_bottom_margin(1.0 * cm) + FOOTER_SPACE,
    )
    width = A4[0] - 3.0 * cm
    accent = colors.HexColor(STATEMENT_ACCENT_HEX)
    navy = colors.HexColor(DARK_HEX)
    muted = colors.HexColor(MUTED_HEX)
    rule = colors.HexColor(RULE_HEX)
    red = colors.HexColor(RED_HEX)
    red_soft = colors.HexColor(RED_SOFT_HEX)

    def style(name: str, **kw) -> ParagraphStyle:
        if "parent" in kw:  # inherit everything not overridden
            return ParagraphStyle(name, **kw)
        base = {"fontName": "Helvetica", "fontSize": 8.5, "leading": 11.5, "textColor": colors.HexColor(TEXT_HEX)}
        base.update(kw)
        return ParagraphStyle(name, **base)

    title = style("Title", fontName="Helvetica-Bold", fontSize=21, leading=25, textColor=navy, alignment=2)
    period = style("Period", fontSize=9.5, leading=13, textColor=muted, alignment=2)
    period_sm = style("PeriodSm", fontSize=8.5, leading=12, textColor=muted, alignment=2)
    co_name = style("CoName", fontName="Helvetica-Bold", fontSize=11, leading=14, textColor=navy)
    co_addr = style("CoAddr", fontSize=8.5, leading=11.5, textColor=muted)
    label = style("Label", fontName="Helvetica-Bold", fontSize=8, leading=10, textColor=muted)
    party = style("Party", fontName="Helvetica-Bold", fontSize=12, leading=15, textColor=navy)
    party_sub = style("PartySub", fontName="Helvetica-Bold", fontSize=9.5, leading=12.5, textColor=navy)
    addr = style("Addr", fontSize=9, leading=12.5, textColor=muted)
    sum_l = style("SumL", fontSize=9, leading=12, textColor=muted)
    sum_r = style("SumR", fontSize=9, leading=12, textColor=navy, alignment=2)
    sum_rb = style("SumRB", fontName="Helvetica-Bold", fontSize=9, leading=12, textColor=navy, alignment=2)
    section = style("Section", fontName="Helvetica-Bold", fontSize=13, leading=16, textColor=navy)
    as_at = style("AsAt", fontSize=8, leading=16, textColor=muted, alignment=2)
    th = style("Th", fontName="Helvetica-Bold", fontSize=7.5, leading=9, textColor=colors.white)
    th_r = style("ThR", parent=th, alignment=2)
    td = style("Td", fontSize=7.5, leading=10, textColor=navy)
    td_b = style("TdB", parent=td, fontName="Helvetica-Bold")
    td_r = style("TdR", parent=td, alignment=2)
    td_rb = style("TdRB", parent=td_b, alignment=2)
    td_sub = style("TdSub", fontSize=6.8, leading=9, textColor=muted)
    td_muted = style("TdMuted", parent=td, textColor=muted)

    company = data.get("company") or {}
    client = data.get("client") or {}
    site = data.get("site")
    summary = data.get("summary") or {}
    date_from = data.get("date_from")
    date_to = data.get("date_to")
    as_of = data.get("as_of") or date_to
    statement_type = (data.get("statement_type") or "all").strip().lower()

    story: list = []
    accent_bar = Table([[""]], colWidths=[width], rowHeights=[5])
    accent_bar.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), accent)]))
    story.append(accent_bar)
    story.append(Spacer(1, 16))

    # Header: logo, company name and address | title, period and site.
    co_bits = [
        Paragraph(_esc((company.get("name") or "Company").upper()), co_name),
        Spacer(1, 3),
        Paragraph(_address_html(_compact_address(company.get("address"))) or "-", co_addr),
    ]
    logo = _logo_flowable(company)
    if logo is not None:
        left = Table([[logo, co_bits]], colWidths=[2.6 * cm, 7.4 * cm])
        left.setStyle(
            TableStyle(
                [
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("LEFTPADDING", (0, 0), (-1, -1), 0),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                    ("TOPPADDING", (0, 0), (-1, -1), 0),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
                ]
            )
        )
    else:
        left = co_bits
    right = [
        Paragraph("Statement of Account", title),
        Spacer(1, 2),
        Paragraph(f"{_fmt_long(date_from)} - {_fmt_long(date_to)}", period),
    ]
    if statement_type == "outstanding":
        right.append(Paragraph("Outstanding balances", period_sm))
    if site:
        right.append(Paragraph(f"Site: {_esc((site.get('name') or '').upper())}", period_sm))
    hdr = Table([[left, right]], colWidths=[10 * cm, width - 10 * cm])
    hdr.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 0),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 14),
                ("LINEBELOW", (0, 0), (-1, -1), 0.6, rule),
            ]
        )
    )
    story.append(hdr)
    story.append(Spacer(1, 14))

    # Bill to (and site address) | account summary.
    bill_to: list = [
        Paragraph("BILL TO", label),
        Spacer(1, 4),
        Paragraph(_esc((client.get("name") or "-").upper()), party),
        Spacer(1, 2),
    ]
    if client.get("address"):
        bill_to.append(Paragraph(_address_html(client.get("address")), addr))
    if client.get("contact_name"):
        bill_to.append(Paragraph(f"Attn: {_esc(client['contact_name'])}", addr))
    site_col: list = []
    if site:
        site_col = [
            Paragraph("SITE", label),
            Spacer(1, 4),
            Paragraph(_esc((site.get("name") or "-").upper()), party),
            Spacer(1, 2),
        ]
        if site.get("address"):
            site_col.append(Paragraph(_address_html(site.get("address")), addr))

    sum_rows = [
        [Paragraph("ACCOUNT SUMMARY (GBP)", label), ""],
        [Paragraph("Opening balance", sum_l), Paragraph(_money(summary.get("opening_balance") or 0), sum_r)],
        [Paragraph("Invoiced", sum_l), Paragraph(_money(summary.get("invoiced") or 0), sum_r)],
        [Paragraph("Payments received", sum_l), Paragraph(_money(summary.get("paid") or 0), sum_rb)],
        [Paragraph("Credit balance", sum_l), Paragraph(_money(summary.get("credit_balance") or 0), sum_r)],
        [Paragraph("Refunded", sum_l), Paragraph(_money(summary.get("refunded") or 0), sum_r)],
    ]
    t_sum = Table(sum_rows, colWidths=[4.6 * cm, 3.2 * cm])
    t_sum.setStyle(
        TableStyle(
            [
                ("SPAN", (0, 0), (-1, 0)),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 1.5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 1.5),
                ("BOTTOMPADDING", (0, 0), (-1, 0), 5),
            ]
        )
    )
    if site_col:
        party_w = (width - 7.8 * cm) / 2
        top = Table([[bill_to, site_col, t_sum]], colWidths=[party_w, party_w, 7.8 * cm])
    else:
        top = Table([[bill_to, t_sum]], colWidths=[width - 7.8 * cm, 7.8 * cm])
    top.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                ("RIGHTPADDING", (-1, 0), (-1, 0), 0),
            ]
        )
    )
    story.append(top)
    story.append(Spacer(1, 14))

    # Outstanding balance | total overdue cards.
    closing = float(summary.get("closing_balance") or 0)
    overdue_total = float(summary.get("overdue_total") or 0)
    overdue_count = int(summary.get("overdue_count") or 0)
    card_lbl = style("CardLbl", fontName="Helvetica-Bold", fontSize=9, leading=12, textColor=muted)
    card_amt = style("CardAmt", fontName="Helvetica-Bold", fontSize=22, leading=27, textColor=navy)
    card_sub = style("CardSub", fontSize=8, leading=11, textColor=muted)
    out_card = [
        Paragraph("Outstanding balance", card_lbl),
        Paragraph(_money(closing), card_amt),
        Paragraph(f"Closing balance on {_fmt_date(date_to)}", card_sub),
    ]
    if overdue_total > 0:
        tone, tone_soft, tone_rule = red, red_soft, colors.HexColor(RED_RULE_HEX)
        sub = f"{overdue_count} unpaid invoice{'s' if overdue_count != 1 else ''}"
    else:
        tone, tone_soft, tone_rule = (
            colors.HexColor(GREEN_HEX),
            colors.HexColor(GREEN_SOFT_HEX),
            colors.HexColor("#b7e4cc"),
        )
        sub = "Nothing overdue"
    od_card = [
        Paragraph("Total overdue", style("OdLbl", parent=card_lbl, textColor=tone)),
        Paragraph(_money(overdue_total), style("OdAmt", parent=card_amt, textColor=tone)),
        Paragraph(sub, style("OdSub", parent=card_sub, textColor=tone)),
    ]
    gap = 0.4 * cm
    card_w = (width - gap) / 2
    cards = Table([[out_card, "", od_card]], colWidths=[card_w, gap, card_w])
    cards.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("BACKGROUND", (0, 0), (0, 0), colors.HexColor(PANEL_GREY_HEX)),
                ("BOX", (0, 0), (0, 0), 0.6, colors.HexColor("#d9dde3")),
                ("BACKGROUND", (2, 0), (2, 0), tone_soft),
                ("BOX", (2, 0), (2, 0), 0.6, tone_rule),
                ("LEFTPADDING", (0, 0), (-1, -1), 12),
                ("RIGHTPADDING", (0, 0), (-1, -1), 12),
                ("TOPPADDING", (0, 0), (-1, -1), 9),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 10),
                ("LEFTPADDING", (1, 0), (1, 0), 0),
                ("RIGHTPADDING", (1, 0), (1, 0), 0),
                ("ROUNDEDCORNERS", [5, 5, 5, 5]),
            ]
        )
    )
    story.append(cards)
    story.append(Spacer(1, 16))

    heading = Table(
        [[Paragraph("Account activity", section), Paragraph(f"Payment status as at {_fmt_date(as_of)}", as_at)]],
        colWidths=[width / 2, width / 2],
    )
    heading.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "BOTTOM"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
            ]
        )
    )
    story.append(heading)

    # Activity table.
    def pill(text: str, fg: str, bg: str) -> Table:
        from reportlab.pdfbase.pdfmetrics import stringWidth

        p = Table(
            [[Paragraph(f"<b>{text}</b>", style(f"Pill{text}", fontSize=7, leading=9, textColor=colors.HexColor(fg)))]],
            colWidths=[stringWidth(text, "Helvetica-Bold", 7) + 12],
        )
        p.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor(bg)),
                    ("LEFTPADDING", (0, 0), (-1, -1), 5),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                    ("TOPPADDING", (0, 0), (-1, -1), 2),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
                    ("ROUNDEDCORNERS", [6, 6, 6, 6]),
                ]
            )
        )
        p.hAlign = "LEFT"
        return p

    def status_cell(ln: dict[str, Any]):
        s = ln.get("pay_status")
        if s == "paid":
            return pill("Paid", GREEN_HEX, GREEN_SOFT_HEX)
        if s == "credited":
            return pill("Credited", GREEN_HEX, GREEN_SOFT_HEX)
        if s == "part_paid":
            return [
                pill("Part paid", AMBER_HEX, AMBER_SOFT_HEX),
                Paragraph(f"{_money(ln.get('outstanding') or 0)} due", td_sub),
            ]
        if s == "due":
            return pill("Unpaid", AMBER_HEX, AMBER_SOFT_HEX)
        if s == "overdue":
            days = int(ln.get("overdue_days") or 0)
            return [
                Paragraph("<b>OVERDUE</b>", style("Od", fontSize=7.5, leading=10, textColor=red)),
                Paragraph(f"{days} day{'s' if days != 1 else ''}", style("OdD", fontSize=7.5, leading=10, textColor=red)),
            ]
        return Paragraph("-", td_muted)

    widths_cm = [2.05, 4.35, 2.1, 2.2, 2.3, 2.45]
    col_w = [w * cm for w in widths_cm] + [width - sum(widths_cm) * cm]
    rows: list = [
        [
            Paragraph("Date", th),
            Paragraph("Item / service period", th),
            Paragraph("Due date", th),
            Paragraph("Payment<br/>made date", th),
            Paragraph("Status", th),
            Paragraph("Amount", th_r),
            Paragraph("Balance", th_r),
        ]
    ]
    cmds: list = [
        ("BACKGROUND", (0, 0), (-1, 0), accent),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 7),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("LEFTPADDING", (0, 0), (0, -1), 7),
        ("RIGHTPADDING", (-1, 0), (-1, -1), 7),
        ("LINEBELOW", (0, 1), (-1, -1), 0.5, rule),
    ]
    green = colors.HexColor(GREEN_HEX)
    lines = data.get("lines") or []
    for i, ln in enumerate(lines, start=1):
        kind = ln.get("kind")
        overdue = ln.get("pay_status") == "overdue" and kind == "invoice"
        bold = kind in ("opening", "closing")
        amt = float(ln.get("amount") or 0)

        if kind == "invoice":
            item_style = style(f"It{i}", parent=td_b, textColor=red) if overdue else td_b
            item = [Paragraph(_esc(ln.get("item")), item_style)]
            if ln.get("billing_month"):
                item.append(Paragraph(f"For {month_label(date.fromisoformat(ln['billing_month']))}", td_sub))
            if ln.get("period_start") and ln.get("period_end"):
                item.append(
                    Paragraph(f"{_fmt_date(ln['period_start'])} - {_fmt_date(ln['period_end'])}", td_sub)
                )
        else:
            item = Paragraph(_esc(ln.get("item")), td_b if bold else td)

        if kind == "invoice" and ln.get("due_date"):
            due = Paragraph(
                f"<b>{_fmt_date(ln['due_date'])}</b>" if overdue else _fmt_date(ln["due_date"]),
                style(f"Due{i}", parent=td, textColor=red) if overdue else td_muted,
            )
        else:
            due = Paragraph("-", td_muted)

        if ln.get("paid_date") and kind != "closing":
            paid_on = Paragraph(f"<b>{_fmt_date(ln['paid_date'])}</b>", style(f"Pd{i}", parent=td, textColor=green))
        else:
            paid_on = Paragraph("-", td_muted)

        if kind in ("payment", "credit"):
            amt_p = Paragraph(f"({_money(abs(amt))})", style(f"Am{i}", parent=td_r, textColor=green))
        elif overdue:
            amt_p = Paragraph(_money(amt), style(f"Am{i}", parent=td_rb, textColor=red))
        else:
            amt_p = Paragraph(_money(amt), td_rb if kind in ("invoice", "opening", "closing") else td_r)

        rows.append(
            [
                Paragraph(_fmt_date(ln.get("date")), td_b if bold else td),
                item,
                due,
                paid_on,
                status_cell(ln) if kind != "closing" else "",
                amt_p,
                Paragraph(_money(float(ln.get("balance") or 0)), td_rb if bold else td_r),
            ]
        )
        if kind == "opening":
            cmds.append(("BACKGROUND", (0, i), (-1, i), colors.HexColor(PANEL_GREY_HEX)))
        elif kind == "closing":
            cmds.append(("BACKGROUND", (0, i), (-1, i), colors.HexColor(STATEMENT_SOFT_HEX)))
            cmds.append(("LINEABOVE", (0, i), (-1, i), 1, accent))
        elif overdue:
            cmds.append(("BACKGROUND", (0, i), (-1, i), red_soft))
            cmds.append(("LINEBEFORE", (0, i), (0, i), 3, red))

    t = Table(rows, colWidths=col_w, repeatRows=1)
    t.setStyle(TableStyle(cmds))
    story.append(t)
    story.append(Spacer(1, 16))

    # Outstanding invoices callout.
    unpaid = summary.get("unpaid_invoices") or []
    if unpaid:
        nums = [str(u.get("number")) for u in unpaid]
        verb = "remains" if len(nums) == 1 else "remain"
        call = Table(
            [
                [
                    [
                        Paragraph("<b>Outstanding invoices</b>", style("CoT", fontSize=9.5, leading=13, textColor=red)),
                        Spacer(1, 2),
                        Paragraph(
                            f"{_esc(_join_words(nums))} {verb} unpaid on the statement date.",
                            style("CoB", fontSize=8.5, leading=11.5, textColor=red),
                        ),
                    ],
                    Paragraph(
                        f"<b>{_money(summary.get('unpaid_total') or 0)}</b>",
                        style("CoA", fontSize=17, leading=21, textColor=red, alignment=2),
                    ),
                ]
            ],
            colWidths=[width - 5 * cm, 5 * cm],
        )
        call.setStyle(
            TableStyle(
                [
                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                    ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#fff6f4")),
                    ("BOX", (0, 0), (-1, -1), 0.8, colors.HexColor(RED_RULE_HEX)),
                    ("LEFTPADDING", (0, 0), (-1, -1), 12),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 12),
                    ("TOPPADDING", (0, 0), (-1, -1), 9),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 10),
                    ("ROUNDEDCORNERS", [5, 5, 5, 5]),
                ]
            )
        )
        story.append(KeepTogether([call]))

    canvasmaker = _numbered_canvas(
        company.get("name") or "",
        f"Statement date: {_fmt_date(date_to)}",
    )
    build_branded(doc, story, powered_by=True, canvasmaker=canvasmaker)
    return buf.getvalue()
