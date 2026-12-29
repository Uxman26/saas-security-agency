from datetime import datetime
from html import escape
from io import BytesIO
from typing import Any, List

from app.schemas import RotaDetailResponse, RotaSummaryRow
from app.services.cancel_reasons import cancelled_label

_STATUS_LABELS = {
    "on_time": "On time",
    "late": "Late",
    "absent": "Absent",
    "no_show": "No show",
    "last_min_cover": "Last-minute booking",
}


def _fmt_day(dk: str) -> str:
    try:
        return datetime.strptime(dk, "%Y-%m-%d").strftime("%d/%m/%Y")
    except ValueError:
        return dk


def _time_mins(t: str) -> int:
    parts = (t or "0:0").split(":")
    h = int(parts[0]) if parts and parts[0].isdigit() else 0
    m = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
    return h * 60 + m


def _calc_hours(shift: dict[str, Any], incl_breaks: bool) -> float:
    sm = _time_mins(str(shift.get("start") or "0:00"))
    em = _time_mins(str(shift.get("end") or "0:00"))
    mins = em - sm
    if mins < 0:
        mins += 24 * 60
    if not incl_breaks:
        mins -= int(shift.get("breakH") or 0) * 60 + int(shift.get("breakM") or 0)
    return max(0.0, mins / 60.0)


# Shift-type colours, matching the --shift-* tokens the rota screen uses.
_SHIFT_TYPE_COLORS = {
    "morning": "#38BDF8",
    "afternoon": "#CA8A04",
    "evening": "#C084FC",
    "night": "#0B0F14",
}
_STATUS_COLORS = {
    "on_time": "#15803d",
    "late": "#c2410c",
    "absent": "#b91c1c",
    "no_show": "#b91c1c",
    "cancelled": "#6b7280",
    "cancelled_paid": "#6b7280",
    "last_min_cover": "#1d4ed8",
}
_FALLBACK_BAR = "#64748b"


def _parse_hex(value: Any) -> tuple[float, float, float] | None:
    s = str(value or "").strip().lstrip("#")
    if len(s) == 3:
        s = "".join(ch * 2 for ch in s)
    if len(s) != 6:
        return None
    try:
        return tuple(int(s[i : i + 2], 16) / 255.0 for i in (0, 2, 4))  # type: ignore[return-value]
    except ValueError:
        return None


def _shift_bar_hex(shift: dict[str, Any], site_colors: dict[str, str]) -> str:
    """Same order as the rota screen: the site's colour, the shift's own, then its type."""
    site = str(shift.get("site") or "").strip().lower()
    for candidate in (
        site_colors.get(site) if site else None,
        shift.get("color"),
        _SHIFT_TYPE_COLORS.get(str(shift.get("shiftType") or "").lower()),
    ):
        if _parse_hex(candidate):
            return "#" + str(candidate).strip().lstrip("#")
    return _FALLBACK_BAR


def _shift_cell_html(shift: dict[str, Any], att: dict[str, Any] | None) -> str:
    site = (shift.get("site") or shift.get("notes") or "One-off").strip()
    lines = [f"<b>{escape(str(shift.get('start', '')))}–{escape(str(shift.get('end', '')))}</b>", escape(site)]
    label = str(shift.get("label") or "").strip()
    if label:
        lines.append(f"<i>{escape(label)}</i>")
    status = (att or {}).get("status")
    if status:
        text = escape(
            cancelled_label(status, (att or {}).get("cancelReason"))
            or _STATUS_LABELS.get(str(status), str(status).replace("_", " ").title())
        )
        color = _STATUS_COLORS.get(str(status))
        lines.append(f'<font color="{color}"><b>{text}</b></font>' if color else text)
    note = ((att or {}).get("note") or "").strip()
    if note:
        lines.append(f'<font color="#475569">{escape(note[:160])}</font>')
    return "<br/>".join(lines)


def _day_header(dk: str) -> str:
    try:
        d = datetime.strptime(dk, "%Y-%m-%d")
    except ValueError:
        return escape(dk)
    return f"{d.strftime('%a')}<br/>{d.strftime('%d %b')}"


def _is_weekend(dk: str) -> bool:
    try:
        return datetime.strptime(dk, "%Y-%m-%d").weekday() >= 5
    except ValueError:
        return False


def export_planner_rota_pdf(data: dict[str, Any]) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import cm
    from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    name = escape(str(data.get("rotaName") or "Rota"))
    days = list(data.get("days") or [])
    employees = list(data.get("employees") or [])
    shifts = data.get("shifts") or {}
    attendance = data.get("attendance") or {}
    incl_breaks = bool(data.get("inclBreaks", False))
    site_colors = {
        str(k).strip().lower(): str(v)
        for k, v in (data.get("siteColors") or {}).items()
        if k and v
    }

    from app.services.pdf_branding import branded_bottom_margin, build_branded

    def tint(hex_color: str, amount: float) -> Any:
        """Mix a colour with white: amount 0 = white, 1 = the colour itself."""
        rgb = _parse_hex(hex_color) or _parse_hex(_FALLBACK_BAR)
        r, g, b = (1 - amount + amount * c for c in rgb)  # type: ignore[union-attr]
        return colors.Color(r, g, b)

    page = landscape(A4)
    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=page,
        leftMargin=0.5 * cm,
        rightMargin=0.5 * cm,
        topMargin=0.7 * cm,
        bottomMargin=branded_bottom_margin(0.7 * cm),
        title=str(data.get("rotaName") or "Rota"),
    )
    styles = getSampleStyleSheet()
    cell_style = ParagraphStyle("cell", parent=styles["Normal"], fontSize=6.5, leading=8, wordWrap="CJK")
    empty_style = ParagraphStyle("empty", parent=cell_style, textColor=colors.HexColor("#cbd5e1"), alignment=1)
    name_style = ParagraphStyle(
        "empName", parent=styles["Normal"], fontSize=7.5, leading=9, fontName="Helvetica-Bold", wordWrap="CJK"
    )
    role_style = ParagraphStyle("empRole", parent=cell_style, textColor=colors.HexColor("#64748b"))
    header_style = ParagraphStyle(
        "hdr", parent=styles["Normal"], fontSize=7.5, leading=9, fontName="Helvetica-Bold",
        textColor=colors.white, alignment=1,
    )
    header_left = ParagraphStyle("hdrL", parent=header_style, alignment=0)
    total_style = ParagraphStyle("tot", parent=cell_style, fontName="Helvetica-Bold", alignment=1)
    total_left = ParagraphStyle("totL", parent=total_style, alignment=0)

    def emp_hours(emp_id: str, day_keys: list[str]) -> float:
        return sum(
            _calc_hours(sh, incl_breaks)
            for dk in day_keys
            for sh in list((shifts.get(emp_id) or {}).get(dk) or [])
        )

    def day_hours(dk: str) -> float:
        return sum(
            _calc_hours(sh, incl_breaks)
            for emp in employees
            for sh in list((shifts.get(str(emp.get("id") or "")) or {}).get(dk) or [])
        )

    emp_hours_total = sum(emp_hours(str(e.get("id") or ""), days) for e in employees)
    shift_total = sum(
        len(list((shifts.get(str(e.get("id") or "")) or {}).get(dk) or [])) for e in employees for dk in days
    )

    story: list[Any] = [Paragraph(name, styles["Title"])]
    if days:
        story.append(
            Paragraph(
                f"{_fmt_day(days[0])} – {_fmt_day(days[-1])} · {len(days)} days · "
                f"{len(employees)} employees · {shift_total} shifts · {emp_hours_total:.1f} hours",
                styles["Normal"],
            )
        )
    story.append(Spacer(1, 8))

    usable = page[0] - 1.0 * cm
    emp_col = 4.0 * cm
    total_col = 1.3 * cm
    min_day = 2.3 * cm
    max_days_per_page = max(1, int((usable - emp_col - total_col) // min_day))
    pad = 3
    bar_w = 3

    def shift_block(sh: dict[str, Any], att: dict[str, Any] | None, width: float) -> Table:
        bar = _shift_bar_hex(sh, site_colors)
        block = Table(
            [["", Paragraph(_shift_cell_html(sh, att), cell_style)]],
            colWidths=[bar_w, max(width - bar_w, 10)],
        )
        block.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (0, 0), colors.HexColor(bar)),
                    ("BACKGROUND", (1, 0), (1, 0), tint(bar, 0.18)),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("LEFTPADDING", (0, 0), (-1, -1), 0),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                    ("TOPPADDING", (0, 0), (-1, -1), 0),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
                    ("LEFTPADDING", (1, 0), (1, 0), 3),
                    ("RIGHTPADDING", (1, 0), (1, 0), 2),
                    ("TOPPADDING", (1, 0), (1, 0), 2),
                    ("BOTTOMPADDING", (1, 0), (1, 0), 2),
                ]
            )
        )
        return block

    def build_chunk(day_chunk: list[str]) -> Table:
        day_w = (usable - emp_col - total_col) / max(len(day_chunk), 1)
        inner_w = day_w - 2 * pad

        hdr: list[Any] = [Paragraph("Employee", header_left)]
        hdr += [Paragraph(_day_header(dk), header_style) for dk in day_chunk]
        hdr.append(Paragraph("Hours", header_style))
        table_data: list[list[Any]] = [hdr]

        for emp in employees:
            emp_id = str(emp.get("id") or "")
            emp_name = escape(str(emp.get("name") or "").strip() or "—")
            role = str(emp.get("role") or "").strip()
            name_cell: list[Any] = [Paragraph(emp_name, name_style)]
            if role:
                name_cell.append(Paragraph(escape(role), role_style))
            row: list[Any] = [name_cell]
            for dk in day_chunk:
                day_shifts = list((shifts.get(emp_id) or {}).get(dk) or [])
                if not day_shifts:
                    row.append(Paragraph("—", empty_style))
                    continue
                blocks: list[Any] = []
                for idx, sh in enumerate(day_shifts):
                    if idx:
                        blocks.append(Spacer(1, 2))
                    blocks.append(shift_block(sh, attendance.get(f"{emp_id}:{dk}:{idx}"), inner_w))
                row.append(blocks)
            row.append(Paragraph(f"{emp_hours(emp_id, day_chunk):.1f}", total_style))
            table_data.append(row)

        totals = [Paragraph("Day total", total_left)]
        totals += [Paragraph(f"{day_hours(dk):.1f}", total_style) for dk in day_chunk]
        totals.append(Paragraph(f"{sum(day_hours(dk) for dk in day_chunk):.1f}", total_style))
        table_data.append(totals)

        grid = Table(
            table_data,
            colWidths=[emp_col] + [day_w] * len(day_chunk) + [total_col],
            repeatRows=1,
        )
        style = [
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1e293b")),
            ("BACKGROUND", (0, 1), (0, -2), colors.HexColor("#f8fafc")),
            ("BACKGROUND", (-1, 1), (-1, -2), colors.HexColor("#f1f5f9")),
            ("BACKGROUND", (0, -1), (-1, -1), colors.HexColor("#e2e8f0")),
            ("LINEABOVE", (0, -1), (-1, -1), 0.8, colors.HexColor("#64748b")),
            ("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#cbd5e1")),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("VALIGN", (0, 0), (-1, 0), "MIDDLE"),
            ("LEFTPADDING", (0, 0), (-1, -1), pad),
            ("RIGHTPADDING", (0, 0), (-1, -1), pad),
            ("TOPPADDING", (0, 0), (-1, -1), pad),
            ("BOTTOMPADDING", (0, 0), (-1, -1), pad),
        ]
        for ci, dk in enumerate(day_chunk, start=1):
            if _is_weekend(dk):
                style.append(("BACKGROUND", (ci, 0), (ci, 0), colors.HexColor("#334155")))
                style.append(("BACKGROUND", (ci, 1), (ci, -2), colors.HexColor("#f8fafc")))
        grid.setStyle(TableStyle(style))
        return grid

    if not days:
        story.append(Paragraph("No days in this rota.", styles["Normal"]))
    else:
        chunks = [days[i : i + max_days_per_page] for i in range(0, len(days), max_days_per_page)]
        for i, chunk in enumerate(chunks):
            if i > 0:
                story.append(PageBreak())
                story.append(
                    Paragraph(f"{name} — {_fmt_day(chunk[0])} to {_fmt_day(chunk[-1])}", styles["Heading2"])
                )
                story.append(Spacer(1, 6))
            story.append(build_chunk(chunk))

    build_branded(doc, story)
    return buf.getvalue()


def export_rota_xlsx(details: List[RotaDetailResponse], summary: List[RotaSummaryRow]) -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Font

    wb = Workbook()
    ws = wb.active
    ws.title = "Shifts"
    hdr = [
        "ID",
        "Date",
        "Guard",
        "Site",
        "Client",
        "Start",
        "End",
        "Break (min)",
        "Type",
        "Hours",
        "Status",
        "Late (min)",
    ]
    ws.append(hdr)
    for c in ws[1]:
        c.font = Font(bold=True)
    for d in details:
        ws.append(
            [
                d.id,
                str(d.date),
                d.guard_name,
                d.site_name,
                d.client_name or "",
                d.shift_start or "",
                d.shift_end or "",
                d.break_minutes,
                d.shift_type,
                d.hours,
                cancelled_label(d.attendance_status, d.cancel_reason) or d.attendance_status,
                d.late_minutes or "",
            ]
        )
    ws2 = wb.create_sheet("Summary")
    ws2.append(["Guard", "Total hours", "Late arrivals", "Committed (period)", "Overtime"])
    for c in ws2[1]:
        c.font = Font(bold=True)
    for s in summary:
        ws2.append([s.guard_name, s.total_hours, s.late_arrivals, s.committed_hours, s.overtime_hours])
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def export_rota_pdf(details: List[RotaDetailResponse], summary: List[RotaSummaryRow]) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.lib.units import cm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    from app.services.pdf_branding import branded_bottom_margin, build_branded

    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=landscape(A4),
        rightMargin=1 * cm,
        leftMargin=1 * cm,
        topMargin=1 * cm,
        bottomMargin=branded_bottom_margin(1 * cm),
    )
    styles = getSampleStyleSheet()
    story = []
    story.append(Paragraph("Rota — shifts", styles["Title"]))
    story.append(Spacer(1, 12))
    if details:
        data = [["Date", "Guard", "Site", "Client", "Shift", "Type", "Hrs", "Status"]]
        for d in details:
            sh = f"{d.shift_start or '-'}–{d.shift_end or '-'}"
            data.append(
                [
                    str(d.date),
                    d.guard_name,
                    d.site_name[:24],
                    (d.client_name or "")[:20],
                    sh,
                    d.shift_type,
                    f"{d.hours:.1f}",
                    cancelled_label(d.attendance_status, d.cancel_reason) or d.attendance_status,
                ]
            )
        t = Table(data, repeatRows=1)
        t.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e5e7eb")),
                    ("GRID", (0, 0), (-1, -1), 0.25, colors.grey),
                    ("FONTSIZE", (0, 0), (-1, -1), 8),
                ]
            )
        )
        story.append(t)
    story.append(Spacer(1, 24))
    story.append(Paragraph("Summary by guard", styles["Title"]))
    story.append(Spacer(1, 12))
    if summary:
        sdata = [["Guard", "Total hrs", "Late", "Committed", "Overtime"]]
        for s in summary:
            sdata.append(
                [
                    s.guard_name[:30],
                    f"{s.total_hours:.1f}",
                    str(s.late_arrivals),
                    f"{s.committed_hours:.1f}",
                    f"{s.overtime_hours:.1f}",
                ]
            )
        t2 = Table(sdata, repeatRows=1)
        t2.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e5e7eb")),
                    ("GRID", (0, 0), (-1, -1), 0.25, colors.grey),
                    ("FONTSIZE", (0, 0), (-1, -1), 9),
                ]
            )
        )
        story.append(t2)
    build_branded(doc, story)
    return buf.getvalue()
