"""Draw a ``ReportDoc`` as CSV, Excel or PDF."""
from __future__ import annotations

import io
from datetime import datetime
from typing import Any
from xml.sax.saxutils import escape

from app.services.export_service import to_csv
from app.services.report_document_service import (
    Col,
    ReportDoc,
    Section,
    local_datetime,
    parse_date,
    status_label,
)

NUMERIC = ("money", "hours", "int")
SYMBOLS = {"GBP": "£", "EUR": "€", "USD": "$"}
ACCENT = "F45100"
INK = "0F172A"
MUTED = "64748B"
RULE = "E2E8F0"
SOFT = "F8FAFC"
TOTAL = "FFF4ED"
# A single cell has to fit on one PDF page.
PDF_CELL_CHARS = 700


def render(doc: ReportDoc, fmt: str) -> bytes:
    return {"csv": _csv, "xlsx": _xlsx, "pdf": _pdf}[fmt](doc)


def _currency(code: Any) -> str:
    code = str(code or "GBP").upper()
    return SYMBOLS.get(code, f"{code} ")


def display(value: Any, kind: str, zone, currency: Any = None) -> str:
    """A value the way people read it: 01/12/2026, £1,234.50, 8.5, On time."""
    if value is None or value == "":
        return ""
    if kind.startswith("money"):
        amount = float(value)
        code = kind.partition(":")[2] or currency
        return f"{'-' if amount < 0 else ''}{_currency(code)}{abs(amount):,.2f}"
    if kind == "hours":
        return f"{float(value):,.2f}"
    if kind == "int":
        return f"{int(float(value)):,}"
    if kind == "date":
        d = parse_date(value)
        return d.strftime("%d/%m/%Y") if d else str(value)
    if kind == "month":
        d = parse_date(value)
        return d.strftime("%B %Y") if d else str(value)
    if kind == "datetime":
        dt = local_datetime(value, zone)
        return dt.strftime("%d/%m/%Y %H:%M") if dt else str(value)
    if kind == "status":
        return status_label(value)
    return str(value)


def _period(doc: ReportDoc) -> str:
    return f"{doc.start.strftime('%d/%m/%Y')} to {doc.end.strftime('%d/%m/%Y')}"


def _generated(doc: ReportDoc) -> str:
    return datetime.now(doc.zone).strftime("%d/%m/%Y %H:%M")


def _facts(doc: ReportDoc) -> list[tuple[str, str]]:
    """What the report covers and who ran it, as shown under its title."""
    facts = [("Reporting period", _period(doc)), *doc.filters, ("Generated", _generated(doc))]
    return facts + ([("Prepared by", doc.prepared_by)] if doc.prepared_by else [])


def _csv(doc: ReportDoc) -> bytes:
    """The detail rows only, one header line, so the file opens straight into other tools."""
    sec = doc.csv_section or doc.sections[-1]

    def cell(row: dict, c: Col) -> str:
        value = row.get(c.key)
        if c.kind in NUMERIC:
            return "" if value is None else str(value)
        text = display(value, c.kind, doc.zone)
        # Typed-in text must not run as a formula when the file is opened in Excel.
        return f"'{text}" if text[:1] in ("=", "@") else text

    rows = [{c.key: cell(r, c) for c in sec.columns} for r in sec.rows]
    return to_csv(rows, [(c.key, c.label) for c in sec.columns])


def _xlsx(doc: ReportDoc) -> bytes:
    from openpyxl import Workbook
    from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter

    head_font, head_fill = Font(bold=True, color="FFFFFF"), PatternFill("solid", fgColor=ACCENT)
    total_font, total_fill = Font(bold=True, color=INK), PatternFill("solid", fgColor=TOTAL)
    line = Border(bottom=Side(style="thin", color=RULE))

    def put(ws, r: int, c: int, value: Any, kind: str, currency: Any = None):
        cell = ws.cell(row=r, column=c)
        if value is None or value == "":
            return cell
        base = kind.partition(":")[0]
        if base in NUMERIC and not isinstance(value, str):
            cell.value = value
            code = kind.partition(":")[2] or currency
            cell.number_format = {
                "money": f'"{_currency(code)}"#,##0.00',
                "hours": "#,##0.00",
                "int": "#,##0",
            }[base]
        elif kind == "date" and parse_date(value):
            cell.value, cell.number_format = parse_date(value), "DD/MM/YYYY"
        elif kind == "month" and parse_date(value):
            cell.value, cell.number_format = parse_date(value), "MMMM YYYY"
        elif kind == "datetime" and local_datetime(value, doc.zone):
            cell.value, cell.number_format = local_datetime(value, doc.zone), "DD/MM/YYYY HH:MM"
        else:
            cell.value = ILLEGAL_CHARACTERS_RE.sub("", display(value, kind, doc.zone))
            cell.data_type = "s"  # never a formula, whatever somebody typed
        return cell

    def table(ws, top: int, sec: Section) -> int:
        """Write a section at row ``top``; returns the row after it."""
        for i, c in enumerate(sec.columns, 1):
            cell = ws.cell(row=top, column=i, value=c.label)
            cell.font, cell.fill = head_font, head_fill
            cell.alignment = Alignment(
                horizontal="right" if c.kind in NUMERIC else "left", vertical="center", wrap_text=True
            )
        r = top + 1
        for row in sec.rows:
            for i, c in enumerate(sec.columns, 1):
                cell = put(ws, r, i, row.get(c.key), c.kind, row.get("currency"))
                cell.border = line
                cell.alignment = Alignment(vertical="top", wrap_text=c.kind == "text")
            r += 1
        if not sec.rows:
            ws.cell(row=r, column=1, value="No records for this period.").font = Font(italic=True, color=MUTED)
            return r + 1
        if sec.totals:
            for i, c in enumerate(sec.columns, 1):
                value = sec.totals.get(c.key)
                cell = put(ws, r, i, value, "text" if isinstance(value, str) else c.kind, sec.totals.get("currency"))
                cell.font, cell.fill = total_font, total_fill
            r += 1
        return r

    def fit(ws, sec: Section) -> None:
        for i, c in enumerate(sec.columns, 1):
            longest = max([len(c.label)] + [len(display(row.get(c.key), c.kind, doc.zone)) for row in sec.rows[:500]])
            ws.column_dimensions[get_column_letter(i)].width = max(min(longest + 3, 48), 12)

    def page(ws) -> None:
        ws.sheet_view.showGridLines = False
        ws.page_setup.orientation = "landscape"
        ws.page_setup.paperSize = ws.PAPERSIZE_A4
        ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = 1, 0
        ws.sheet_properties.pageSetUpPr.fitToPage = True
        ws.print_options.horizontalCentered = True
        # "&" starts a code in Excel's header and footer text, so a real one is doubled.
        ws.oddFooter.left.text = f"{doc.company} - {doc.title} report".replace("&", "&&")
        ws.oddFooter.right.text = "Page &P of &N"

    wb = Workbook()
    ws = wb.active
    ws.title = "Summary"
    ws["A1"].font = Font(bold=True, size=13, color=INK)
    put(ws, 1, 1, doc.company, "text")
    r = 2
    for text in doc.contact:
        put(ws, r, 1, text, "text").font = Font(size=9, color=MUTED)
        r += 1
    r += 1
    ws.cell(row=r, column=1, value=f"{doc.title} report").font = Font(bold=True, size=18, color=ACCENT)
    ws.row_dimensions[r].height = 26
    for c in range(1, 7):
        ws.cell(row=r, column=c).border = Border(bottom=Side(style="medium", color=ACCENT))
    r += 1
    for label, value in _facts(doc):
        ws.cell(row=r, column=1, value=label).font = Font(color=MUTED)
        put(ws, r, 2, value, "text").font = Font(bold=True, color=INK)
        r += 1
    r += 1
    for label, value, kind in doc.summary:
        ws.cell(row=r, column=1, value=label).font = Font(color=MUTED)
        cell = put(ws, r, 2, value, kind)
        cell.font, cell.alignment = Font(bold=True, color=INK), Alignment(horizontal="left")
        r += 1
    for note in doc.notes:
        ws.cell(row=r + 1, column=1, value=note).font = Font(italic=True, color=MUTED)
        r += 1
    for letter, width in (("A", 26), ("B", 30)):
        ws.column_dimensions[letter].width = width
    page(ws)

    # A sheet for each table, so its columns fit it and it can be filtered on its own.
    for sec in doc.sections:
        ws = wb.create_sheet(sec.title[:31])
        table(ws, 1, sec)
        fit(ws, sec)
        ws.freeze_panes = "A2"
        ws.print_title_rows = "1:1"
        if sec.rows:
            ws.auto_filter.ref = f"A1:{get_column_letter(len(sec.columns))}{len(sec.rows) + 1}"
        page(ws)

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _pdf(doc: ReportDoc) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import cm
    from reportlab.platypus import CondPageBreak, LongTable, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    from app.services.invoice_pdf import _numbered_canvas_class
    from app.services.pdf_branding import branded_bottom_margin, build_branded, company_logo_flowable

    def hex_(value: str):
        return colors.HexColor(f"#{value}")

    def style(name: str, size: float, color: str = INK, bold: bool = False, right: bool = False) -> ParagraphStyle:
        return ParagraphStyle(
            name,
            fontName="Helvetica-Bold" if bold else "Helvetica",
            fontSize=size,
            leading=size * 1.3,
            textColor=hex_(color),
            alignment=2 if right else 0,
            splitLongWords=1,
        )

    title, sub, heading = style("T", 20, bold=True), style("S", 9, MUTED), style("H", 12, bold=True)
    stat_label, stat_value = style("SL", 7.5, MUTED), style("SV", 13, bold=True)
    th, th_r = style("TH", 7.5, "FFFFFF", True), style("THR", 7.5, "FFFFFF", True, True)
    td, td_r = style("TD", 7.5), style("TDR", 7.5, right=True)
    tb, tb_r = style("TB", 7.5, bold=True), style("TBR", 7.5, bold=True, right=True)
    red = style("TR", 7.5, "B91C1C", True)

    def para(text: str, st: ParagraphStyle) -> Paragraph:
        if len(text) > PDF_CELL_CHARS:
            text = text[: PDF_CELL_CHARS - 1].rstrip() + "…"
        return Paragraph(escape(text).replace("\n", "<br/>"), st)

    buf = io.BytesIO()
    margin = 1.3 * cm
    pdf = SimpleDocTemplate(
        buf,
        pagesize=landscape(A4),
        leftMargin=margin,
        rightMargin=margin,
        topMargin=1.7 * cm,  # room for the running header on page 2 onwards
        bottomMargin=branded_bottom_margin(0.9 * cm),
        title=f"{doc.title} report",
        author=doc.company,
    )
    width = pdf.width - 12  # the frame keeps 6pt of padding on each side
    flat = [("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0)]

    logo = company_logo_flowable(doc.issuer, 5.2 * cm, 1.9 * cm) if doc.issuer is not None else None
    if logo is not None:
        logo.hAlign = "LEFT"
    details = [para(doc.company, style("CN", 12, bold=True, right=logo is not None))]
    details += [para(x, style("CD", 8, MUTED, right=logo is not None)) for x in doc.contact]
    letterhead = Table([[logo, details]] if logo is not None else [[details]],
                       colWidths=[width * 0.35, width * 0.65] if logo is not None else [width])
    letterhead.setStyle(
        TableStyle(
            [
                *flat,
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 9),
                ("LINEBELOW", (0, 0), (-1, -1), 1.6, hex_(ACCENT)),
            ]
        )
    )
    story: list = [letterhead, Spacer(1, 12), para(f"{doc.title} report", title), Spacer(1, 8)]

    facts = _facts(doc)
    per_row = 4
    for i in range(0, len(facts), per_row):
        chunk = facts[i : i + per_row] + [("", "")] * (per_row - len(facts[i : i + per_row]))
        grid = Table(
            [[[para(k, stat_label), para(v, style("FV", 9, bold=True))] if k else "" for k, v in chunk]],
            colWidths=[width / per_row] * per_row,
        )
        grid.setStyle(TableStyle([*flat, ("VALIGN", (0, 0), (-1, -1), "TOP"), ("RIGHTPADDING", (0, 0), (-1, -1), 8)]))
        story.append(grid)
    story.append(Spacer(1, 8))
    # Up to seven figures sit on one line; more are split over two.
    per_line = len(doc.summary) if len(doc.summary) <= 7 else (len(doc.summary) + 1) // 2
    for i in range(0, len(doc.summary), per_line or 1):
        line = doc.summary[i : i + per_line] + [("", None, "text")] * (per_line - len(doc.summary[i : i + per_line]))
        cards = Table(
            [
                [para(label, stat_label) for label, _, _ in line],
                [para(display(v, kind, doc.zone), stat_value) for _, v, kind in line],
            ],
            colWidths=[width / per_line] * per_line,
        )
        cards.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, -1), hex_(SOFT)),
                    ("BOX", (0, 0), (-1, -1), 0.6, hex_(RULE)),
                    ("LINEAFTER", (0, 0), (-2, -1), 0.6, hex_(RULE)),
                    ("LEFTPADDING", (0, 0), (-1, -1), 9),
                    ("TOPPADDING", (0, 0), (-1, 0), 7),
                    ("BOTTOMPADDING", (0, 0), (-1, 0), 1),
                    ("TOPPADDING", (0, 1), (-1, 1), 0),
                    ("BOTTOMPADDING", (0, 1), (-1, 1), 8),
                ]
            )
        )
        story += [cards, Spacer(1, 8)]
    story += [para(note, sub) for note in doc.notes]

    for sec in doc.sections:
        # A column with no width is extra detail kept for the CSV and Excel files.
        cols = [c for c in sec.columns if c.width]
        share = width / sum(c.width for c in cols)
        # A heading stays with the top of its table rather than ending a page alone.
        story += [CondPageBreak(3 * cm), Spacer(1, 8), para(sec.title, heading), Spacer(1, 5)]
        if not sec.rows:
            story.append(para("No records for this period.", sub))
            continue
        data = [[para(c.label, th_r if c.kind in NUMERIC else th) for c in cols]]
        for row in sec.rows:
            late = str(row.get("status") or "").lower() in ("overdue", "absent", "no_show")
            data.append(
                [
                    para(
                        display(row.get(c.key), c.kind, doc.zone, row.get("currency")) or "-",
                        (red if late and c.kind == "status" else td_r if c.kind in NUMERIC else td),
                    )
                    for c in cols
                ]
            )
        cmds = [
            ("BACKGROUND", (0, 0), (-1, 0), hex_(ACCENT)),
            ("VALIGN", (0, 0), (-1, 0), "MIDDLE"),
            ("VALIGN", (0, 1), (-1, -1), "TOP"),
            ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, hex_(SOFT)]),
            ("LINEBELOW", (0, 1), (-1, -1), 0.4, hex_(RULE)),
            ("LEFTPADDING", (0, 0), (-1, -1), 5),
            ("RIGHTPADDING", (0, 0), (-1, -1), 5),
            ("TOPPADDING", (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ]
        if sec.totals:
            data.append(
                [
                    para(
                        display(v, "text" if isinstance(v, str) else c.kind, doc.zone, sec.totals.get("currency")),
                        tb_r if c.kind in NUMERIC else tb,
                    )
                    for c in cols
                    for v in [sec.totals.get(c.key)]
                ]
            )
            cmds += [
                ("BACKGROUND", (0, -1), (-1, -1), hex_(TOTAL)),
                ("LINEABOVE", (0, -1), (-1, -1), 1, hex_(ACCENT)),
            ]
        table = LongTable(data, colWidths=[c.width * share for c in cols], repeatRows=1)
        table.setStyle(TableStyle(cmds))
        story.append(table)

    header = f"{doc.title} report  |  {_period(doc)}"

    def later_page(canvas, d) -> None:
        w, h = d.pagesize
        canvas.saveState()
        canvas.setFillColor(hex_(MUTED))
        canvas.setFont("Helvetica", 8)
        canvas.drawRightString(w - margin - 6, h - 1.1 * cm, header)
        canvas.setFillColor(hex_(INK))
        canvas.setFont("Helvetica-Bold", 8)
        canvas.drawString(margin + 6, h - 1.1 * cm, doc.company)
        canvas.setStrokeColor(hex_(ACCENT))
        canvas.setLineWidth(0.8)
        canvas.line(margin + 6, h - 1.3 * cm, w - margin - 6, h - 1.3 * cm)
        canvas.restoreState()

    numbered = _numbered_canvas_class()
    numbered.footer_ref = f"{doc.title} report"
    build_branded(
        pdf,
        story,
        onFirstPage=lambda canvas, d: None,
        onLaterPages=later_page,
        powered_by=True,
        canvasmaker=numbered,
    )
    return buf.getvalue()
