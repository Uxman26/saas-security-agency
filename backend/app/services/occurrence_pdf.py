"""Daily Occurrences Report as a PDF.

Landscape A4, laid out to the approved ControlOps reference: title block with the
company on the right, a grey information band (site, reference, shift date, security
officer, shift / status), ``01 / OCCURRENCES & PATROLS`` table, and
``02 / REPORT AUTHORISATION`` with a Security Officer box and a Manager Review & Approval
box. The officer's and the reviewer's drawn signatures are placed on their signature
lines, with the date each one signed.

Everything is positioned from the top of the page (``t`` values are points down from the
top edge) and converted once, which keeps the layout arithmetic readable.
"""

from __future__ import annotations

from datetime import timezone
from io import BytesIO
from typing import Optional

from reportlab.lib.pagesizes import A4, landscape
from reportlab.pdfgen import canvas as pdfcanvas

from app.models import Company, OccurrenceSheet
from app.services.ops_report_layout import company_logo_reader, draw_controlops_footer
from app.services.report_pdf_common import draw_signature, wrap_text

PAGE = landscape(A4)
W, H = PAGE
M = 30.0  # left / right margin
INNER = W - 2 * M

ACCENT = (0.957, 0.318, 0.0)  # #F45100 — ControlOps orange
NAVY = (0.059, 0.090, 0.165)  # #0F172A
PANEL = (0.945, 0.961, 0.976)  # #F1F5F9
STRIPE = (0.973, 0.980, 0.988)  # #F8FAFC
MUTED = (0.39, 0.45, 0.55)
HAIR = (0.86, 0.89, 0.93)

# Table columns, in points.
COL_NO = 40.0
COL_START = 50.0
COL_FINISH = 50.0
COL_ACTIONS = 150.0
COL_OCC = INNER - COL_NO - COL_START - COL_FINISH - COL_ACTIONS

HEADER_BOTTOM = 66.0  # orange rule under the title block
BAND_TOP, BAND_H = 76.0, 46.0
SECTION_T = 140.0
TABLE_TOP = 150.0
TABLE_HEAD_H = 21.0
ROW_MIN_H = 19.0
LINE_H = 9.0
OCC_SIZE = 7.6
ACTION_SIZE = 7.6
INFORMED_SIZE = 6.4
FOOTER_RULE_T = H - 56.0  # hairline above the ControlOps brand footer bar
CONTENT_BOTTOM = FOOTER_RULE_T - 8.0
AUTH_H = 108.0  # "02 / REPORT AUTHORISATION" heading + the two boxes
BLANK_ROWS = 14

_STATUS_LABELS = {
    "open": "Open",
    "reported": "Reported",
    "reviewed": "Reviewed",
    "closed": "Closed",
    "submitted": "Reported",
}
_COMPANY_SUFFIXES = {"group", "limited", "ltd", "plc", "llp", "llc", "inc"}


def _status_label(value: Optional[str]) -> str:
    key = (value or "open").strip().lower()
    return _STATUS_LABELS.get(key, key.replace("_", " ").title())


def _y(t: float) -> float:
    """Top-down offset to a reportlab y coordinate."""
    return H - t


def _rgb(c: pdfcanvas.Canvas, fill=None, stroke=None) -> None:
    if fill is not None:
        c.setFillColorRGB(*fill)
    if stroke is not None:
        c.setStrokeColorRGB(*stroke)


def _split_company(name: str) -> tuple[str, str]:
    """"X Facilities Group Limited" -> ("X FACILITIES", "GROUP LIMITED")."""
    words = (name or "").split()
    cut = len(words)
    while cut > 1 and words[cut - 1].lower().strip(".,") in _COMPANY_SUFFIXES:
        cut -= 1
    return " ".join(words[:cut]).upper(), " ".join(words[cut:]).upper()


def _zone_date(value) -> str:
    """A stored instant as a date in the requesting user's timezone, e.g. ``14 Dec 2026``."""
    if not value:
        return ""
    try:
        from app.services import timezone_service

        if getattr(value, "tzinfo", None) is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone_service.zone_for_company(None)).strftime("%d %b %Y")
    except Exception:
        return str(value)[:10]


def _zone_datetime(value) -> str:
    """A stored instant as date and time in the requesting user's timezone, ``14 Dec 2026 16:05``."""
    if not value:
        return ""
    try:
        from app.services import timezone_service

        if getattr(value, "tzinfo", None) is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone_service.zone_for_company(None)).strftime("%d %b %Y %H:%M")
    except Exception:
        return str(value)[:16]


def _minutes(value: Optional[str]) -> Optional[int]:
    try:
        h, m = (value or "").strip().split(":")[:2]
        return int(h) * 60 + int(m)
    except (ValueError, TypeError):
        return None


def _shift_label(shift_start: Optional[str], shift_end: Optional[str] = None) -> str:
    """"NIGHT SHIFT" etc. A shift that runs past midnight is a night shift."""
    start = _minutes(shift_start)
    if start is None:
        return ""
    end = _minutes(shift_end)
    if end is not None and end < start:
        return "NIGHT SHIFT"
    from app.services.rota_service import infer_shift_type_from_start

    return f"{infer_shift_type_from_start(shift_start).upper()} SHIFT"


def _informed_text(entry) -> str:
    parts = []
    for who in ("manager", "company", "client"):
        if getattr(entry, f"informed_{who}", False):
            at = (getattr(entry, f"informed_{who}_time", None) or "").strip()
            parts.append(f"{who.title()} {at}".strip())
    return ("Informed: " + " · ".join(parts)) if parts else ""


class _Row:
    """A table row measured before drawing, so pagination knows its height."""

    def __init__(self, c, entry, number: int):
        self.entry = entry
        self.number = number
        self.occ_lines = (
            wrap_text(c, (getattr(entry, "occurrence", "") or "").strip(), COL_OCC - 14, "Helvetica", OCC_SIZE)
            if entry is not None
            else []
        )
        action = (getattr(entry, "action_taken", "") or "").strip() if entry is not None else ""
        self.recorded = bool(action)
        self.action_lines = wrap_text(c, action or "Not recorded", COL_ACTIONS - 12, "Helvetica", ACTION_SIZE)
        informed = _informed_text(entry) if entry is not None else ""
        self.informed_lines = (
            wrap_text(c, informed, COL_ACTIONS - 12, "Helvetica", INFORMED_SIZE) if informed else []
        )
        self.flagged = bool(informed)
        text_h = max(
            len(self.occ_lines) * LINE_H,
            len(self.action_lines) * LINE_H + len(self.informed_lines) * (LINE_H - 1),
        )
        self.height = max(ROW_MIN_H, text_h + 9)


def _draw_page_header(
    c, *, sheet, company, blank: bool, site_name: str, officer: str, first_row: int, last_row: int, total: int,
    show_table: bool,
) -> float:
    """Title block, information band and section heading. Returns the table top (t)."""
    # Orange brand strip across the top edge.
    _rgb(c, fill=ACCENT)
    c.rect(0, H - 4, W, 4, fill=1, stroke=0)

    # Tenant logo (left) — falls back to the company name when no logo is uploaded.
    logo = company_logo_reader(company)
    title_x = M
    if logo is not None:
        try:
            c.drawImage(
                logo,
                M,
                _y(58),
                width=52,
                height=36,
                preserveAspectRatio=True,
                mask="auto",
                anchor="sw",
            )
            title_x = M + 62
        except Exception:
            logo = None

    # Title block.
    _rgb(c, fill=NAVY)
    c.setFont("Helvetica-Bold", 20 if logo is not None else 23)
    c.drawString(title_x, _y(40), "DAILY OCCURRENCE REPORT")
    sub = "SECURITY OPERATIONS"
    shift = "" if blank or sheet is None else _shift_label(sheet.shift_start, sheet.shift_end)
    if shift:
        sub += f" / {shift}"
    _rgb(c, fill=MUTED)
    c.setFont("Helvetica", 7.3)
    c.drawString(title_x, _y(55), sub)

    name = (company.name or "").strip() if company else ""
    if name:
        main, tail = _split_company(name)
        _rgb(c, fill=NAVY)
        c.setFont("Helvetica-Bold", 15)
        c.drawRightString(W - M, _y(37), main[:34])
        if tail:
            _rgb(c, fill=ACCENT)
            c.setFont("Helvetica-Bold", 8.3)
            c.drawRightString(W - M, _y(49), tail)
    if company:
        from app.services.invoice_pdf import company_full_address

        addr = ", ".join(p.strip() for p in company_full_address(company).splitlines() if p.strip())
        if addr:
            _rgb(c, fill=MUTED)
            c.setFont("Helvetica", 6.2)
            c.drawRightString(W - M, _y(60), addr[:120])
    _rgb(c, stroke=ACCENT)
    c.setLineWidth(0.9)
    c.line(M, _y(HEADER_BOTTOM + 1), W - M, _y(HEADER_BOTTOM + 1))

    # Information band.
    status = "" if blank or sheet is None else _status_label(sheet.status)
    shift_span = ""
    if not blank and sheet is not None and sheet.shift_start and sheet.shift_end:
        shift_span = f"{sheet.shift_start}–{sheet.shift_end}"
    shift_status = " · ".join(p for p in (shift_span, status) if p)
    cells = (
        ("SITE", site_name or "", 0.333),
        ("REPORT REFERENCE", (sheet.reference or "") if sheet and not blank else "", 0.156),
        (
            "SHIFT DATE",
            sheet.sheet_date.strftime("%d %b %Y · %a") if sheet and not blank else "",
            0.160,
        ),
        ("SECURITY OFFICER", officer, 0.148),
        ("SHIFT / STATUS", shift_status, 0.203),
    )
    _rgb(c, fill=PANEL)
    c.rect(M, _y(BAND_TOP + BAND_H), INNER, BAND_H, fill=1, stroke=0)
    x = M
    for i, (label, value, frac) in enumerate(cells):
        w = INNER * frac
        if i:
            _rgb(c, stroke=(1, 1, 1))
            c.setLineWidth(1.2)
            c.line(x, _y(BAND_TOP + 6), x, _y(BAND_TOP + BAND_H - 6))
        _rgb(c, fill=MUTED)
        c.setFont("Helvetica", 5.9)
        c.drawString(x + 10, _y(BAND_TOP + 14), label)
        _rgb(c, fill=NAVY)
        c.setFont("Helvetica-Bold", 9.2)
        shown = value or ("" if blank else "—")
        max_chars = max(8, int((w - 16) / 4.9))
        c.drawString(x + 10, _y(BAND_TOP + 31), shown[:max_chars])
        x += w

    if not show_table:
        return SECTION_T
    # Section heading.
    _rgb(c, fill=NAVY)
    c.setFont("Helvetica-Bold", 9)
    c.drawString(M, _y(SECTION_T + 3), "01 / OCCURRENCES & PATROLS")
    if total and not blank:
        _rgb(c, fill=MUTED)
        c.setFont("Helvetica", 7.3)
        c.drawRightString(W - M, _y(SECTION_T + 3), f"Entries {first_row:02d}–{last_row:02d} of {total:02d}")
    return TABLE_TOP


def _draw_table_head(c, top: float) -> float:
    _rgb(c, fill=NAVY)
    c.rect(M, _y(top + TABLE_HEAD_H), INNER, TABLE_HEAD_H, fill=1, stroke=0)
    _rgb(c, fill=(1, 1, 1))
    c.setFont("Helvetica-Bold", 6.6)
    base = _y(top + TABLE_HEAD_H / 2 + 2.3)
    c.drawCentredString(M + COL_NO / 2, base, "NO.")
    c.drawCentredString(M + COL_NO + COL_START / 2, base, "START")
    c.drawCentredString(M + COL_NO + COL_START + COL_FINISH / 2, base, "FINISH")
    c.drawString(M + COL_NO + COL_START + COL_FINISH + 10, base, "OCCURRENCES & PATROLS")
    c.drawString(W - M - COL_ACTIONS + 6, base, "ACTIONS TAKEN")
    return top + TABLE_HEAD_H


def _draw_row(c, top: float, row: _Row, stripe: bool) -> float:
    h = row.height
    if stripe:
        _rgb(c, fill=STRIPE)
        c.rect(M, _y(top + h), INNER, h, fill=1, stroke=0)
    _rgb(c, stroke=HAIR)
    c.setLineWidth(0.5)
    c.line(M, _y(top + h), W - M, _y(top + h))
    e = row.entry
    if e is None:
        return top + h
    if row.flagged:
        # A party was told: mark the row so a reader's eye lands on it.
        _rgb(c, fill=ACCENT)
        c.rect(M + COL_NO + COL_START + COL_FINISH - 2, _y(top + h), 2, h, fill=1, stroke=0)
    first = _y(top + 12.5)
    _rgb(c, fill=MUTED)
    c.setFont("Helvetica-Bold", 7.6)
    c.drawCentredString(M + COL_NO / 2, first, str(row.number))
    _rgb(c, fill=NAVY)
    c.setFont("Helvetica", 7.8)
    c.drawCentredString(M + COL_NO + COL_START / 2, first, (e.start_time or "").strip())
    c.drawCentredString(M + COL_NO + COL_START + COL_FINISH / 2, first, (e.finish_time or "").strip())
    c.setFont("Helvetica", OCC_SIZE)
    ox = M + COL_NO + COL_START + COL_FINISH + 10
    for i, line in enumerate(row.occ_lines):
        c.drawString(ox, first - i * LINE_H, line)
    ax = W - M - COL_ACTIONS + 6
    _rgb(c, fill=NAVY if row.recorded else MUTED)
    c.setFont("Helvetica" if row.recorded else "Helvetica-Oblique", ACTION_SIZE)
    for i, line in enumerate(row.action_lines):
        c.drawString(ax, first - i * LINE_H, line)
    if row.informed_lines:
        _rgb(c, fill=ACCENT)
        c.setFont("Helvetica-Bold", INFORMED_SIZE)
        base = first - len(row.action_lines) * LINE_H - 0.5
        for i, line in enumerate(row.informed_lines):
            c.drawString(ax, base - i * (LINE_H - 1), line)
    return top + h


def _draw_authorisation(c, top: float, sheet, blank: bool, officer: str) -> None:
    _rgb(c, fill=NAVY)
    c.setFont("Helvetica-Bold", 9)
    c.drawString(M, _y(top + 8), "02 / REPORT AUTHORISATION")
    box_top = top + 16
    box_h = AUTH_H - 20
    gap = 13.0
    box_w = (INNER - gap) / 2
    filled = sheet is not None and not blank

    officer_name = ""
    if filled:
        officer_name = (
            (sheet.signature_name or "").strip()
            or officer
            or (sheet.created_by.full_name if getattr(sheet, "created_by", None) else "")
        )
    boxes = (
        (
            "SECURITY OFFICER",
            ("Printed name", "Signature"),
            officer_name,
            sheet.signature_data if filled else None,
            _zone_datetime(getattr(sheet, "submitted_at", None)) if filled else "",
        ),
        (
            "MANAGER REVIEW & APPROVAL",
            ("Checked by", "Manager signature"),
            ((sheet.checked_by or "").strip() if filled else ""),
            sheet.reviewer_signature_data if filled else None,
            _zone_datetime(getattr(sheet, "reviewed_at", None)) if filled else "",
        ),
    )
    for i, (title, (name_label, sig_label), name, sig, date_text) in enumerate(boxes):
        x = M + i * (box_w + gap)
        _rgb(c, fill=(1, 1, 1), stroke=HAIR)
        c.setLineWidth(0.6)
        c.rect(x, _y(box_top + box_h), box_w, box_h, fill=1, stroke=1)
        _rgb(c, fill=PANEL)
        c.rect(x, _y(box_top + 15), box_w, 15, fill=1, stroke=0)
        _rgb(c, fill=NAVY)
        c.setFont("Helvetica-Bold", 6.6)
        c.drawString(x + 10, _y(box_top + 10), title)

        line_x0 = x + 112
        line_x1 = x + box_w - 12
        # Printed / manager name.
        name_t = box_top + 33
        _rgb(c, fill=MUTED)
        c.setFont("Helvetica", 7.2)
        c.drawString(x + 12, _y(name_t), name_label)
        _rgb(c, stroke=(0.55, 0.6, 0.67))
        c.setLineWidth(0.5)
        c.line(line_x0, _y(name_t + 3), line_x1, _y(name_t + 3))
        if name:
            _rgb(c, fill=NAVY)
            c.setFont("Helvetica-Bold", 9)
            c.drawString(line_x0 + 2, _y(name_t) + 1, name[:46])
        # Signature: the drawn image sits on the line.
        sig_t = box_top + 66
        _rgb(c, fill=MUTED)
        c.setFont("Helvetica", 7.2)
        c.drawString(x + 12, _y(sig_t), sig_label)
        _rgb(c, stroke=(0.55, 0.6, 0.67))
        c.line(line_x0, _y(sig_t + 3), line_x1, _y(sig_t + 3))
        if sig:
            if not draw_signature(c, sig, line_x0 + 2, _y(sig_t + 2), line_x1 - line_x0 - 4, 30):
                _rgb(c, fill=MUTED)
                c.setFont("Helvetica-Oblique", 7)
                c.drawString(line_x0 + 2, _y(sig_t) + 1, "Signature could not be displayed")
        # Date.
        date_t = box_top + 83
        _rgb(c, fill=MUTED)
        c.setFont("Helvetica", 7.2)
        c.drawRightString(line_x1 - 126, _y(date_t), "Date & time:")
        _rgb(c, stroke=(0.55, 0.6, 0.67))
        c.line(line_x1 - 118, _y(date_t + 3), line_x1, _y(date_t + 3))
        if date_text:
            _rgb(c, fill=NAVY)
            c.setFont("Helvetica-Bold", 8)
            c.drawString(line_x1 - 116, _y(date_t) + 1, date_text)


def _draw_footer(c, *, sheet, blank: bool, page_no: int, page_count: int) -> None:
    # Leave a thin info line above the ControlOps brand bar.
    _rgb(c, stroke=HAIR)
    c.setLineWidth(0.5)
    c.line(M, _y(FOOTER_RULE_T), W - M, _y(FOOTER_RULE_T))
    base = _y(FOOTER_RULE_T + 11)
    c.setFont("Helvetica", 6.2)
    _rgb(c, fill=MUTED)
    if blank or sheet is None:
        c.drawString(M, base, "Blank form")
    else:
        who = (sheet.created_by.full_name if getattr(sheet, "created_by", None) else "") or ""
        if who:
            c.drawString(M, base, f"Produced by: {who}"[:80])
    _rgb(c, fill=NAVY)
    c.setFont("Helvetica-Bold", 6.4)
    c.drawRightString(W - M, base, f"Confidential • Page {page_no} of {page_count}")
    draw_controlops_footer(c, PAGE)


def render_occurrence_pdf(
    sheet: Optional[OccurrenceSheet],
    company: Optional[Company] = None,
    *,
    blank: bool = False,
    site_name: str = "",
) -> bytes:
    buf = BytesIO()
    c = pdfcanvas.Canvas(buf, pagesize=PAGE)
    title_ref = sheet.reference if sheet and not blank else "Blank"
    c.setTitle(f"Daily Occurrences Report — {title_ref}")
    c.setAuthor((company.name if company else "ControlOps") or "ControlOps")

    entries = [] if blank or sheet is None else list(sheet.entries or [])
    if blank:
        entries = [None] * BLANK_ROWS  # type: ignore[list-item]
    rows = [_Row(c, e, i + 1) for i, e in enumerate(entries)]
    officer = ""
    if sheet is not None and not blank:
        officer = (sheet.officer_names or "").strip() or (
            sheet.guard.full_name if getattr(sheet, "guard", None) else ""
        ) or (sheet.created_by.full_name if getattr(sheet, "created_by", None) else "")

    # Pass one: decide which rows land on which page, and whether the authorisation fits
    # on the last one or needs a page of its own.
    pages: list[dict] = []
    cur: list[_Row] = []
    top = TABLE_TOP + TABLE_HEAD_H
    for row in rows:
        if cur and top + row.height > CONTENT_BOTTOM:
            pages.append({"rows": cur, "auth": False})
            cur, top = [], TABLE_TOP + TABLE_HEAD_H
        cur.append(row)
        top += row.height
    if top + 14 + AUTH_H > CONTENT_BOTTOM and cur:
        pages.append({"rows": cur, "auth": False})
        pages.append({"rows": [], "auth": True})
    else:
        pages.append({"rows": cur, "auth": True})
    page_count = len(pages)

    total = len(rows)
    shown = 0
    for page_no, page in enumerate(pages, start=1):
        prows = page["rows"]
        first, last = shown + 1, shown + len(prows)
        show_table = bool(prows) or total == 0
        t = _draw_page_header(
            c, sheet=sheet, company=company, blank=blank, site_name=site_name, officer=officer,
            first_row=first, last_row=last, total=total, show_table=show_table,
        )
        if show_table:
            t = _draw_table_head(c, t)
            for i, row in enumerate(prows):
                t = _draw_row(c, t, row, stripe=(shown + i) % 2 == 1)
        shown += len(prows)
        if page["auth"]:
            _draw_authorisation(c, (t + 14) if show_table else SECTION_T, sheet, blank, officer)
        _draw_footer(c, sheet=sheet, blank=blank, page_no=page_no, page_count=page_count)
        c.showPage()

    c.save()
    return buf.getvalue()
