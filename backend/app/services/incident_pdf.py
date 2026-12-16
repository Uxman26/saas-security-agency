"""Incident report as a PDF.

One flowing A4 portrait layout: identity block, the narrative sections (details, action
taken), then the sign-off block — Checked By, reviewer signature and staff signature —
always at the end of the report, on the last page.
"""

from __future__ import annotations

from io import BytesIO
from typing import Optional

from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfgen import canvas as pdfcanvas

from app.incident_catalog import category_label
from app.models import Company, Incident
from app.services.pdf_branding import BANNER_HEIGHT, draw_marketing_banner
from app.services.report_pdf_common import draw_signature, wrap_text

PAGE = A4
W, H = PAGE
M = 16 * mm
RIGHT = W - M
BOTTOM = M + BANNER_HEIGHT + 14  # keep clear of the footer line and branding banner
NAVY = (0.09, 0.16, 0.29)
RULE = 0.6
SIG_BLOCK_H = 44 * mm


def _fmt_dt(value) -> str:
    """A stored instant, shown in the requesting user's timezone with the zone named."""
    if not value:
        return ""
    try:
        from datetime import timezone as _tz

        from app.services import timezone_service

        if getattr(value, "tzinfo", None) is None:
            value = value.replace(tzinfo=_tz.utc)
        zone = timezone_service.zone_for_company(None)
        return f"{value.astimezone(zone).strftime('%d %b %Y %H:%M')} ({getattr(zone, 'key', 'UTC')})"
    except Exception:
        return str(value)


class _Doc:
    def __init__(self, incident: Incident, company: Optional[Company], site_name: str, reporter: str):
        self.buf = BytesIO()
        self.c = pdfcanvas.Canvas(self.buf, pagesize=PAGE)
        self.c.setTitle(f"Incident Report INC-{incident.id}")
        self.incident = incident
        self.company = company
        self.site_name = site_name
        self.reporter = reporter
        self.page_no = 1
        self.y = H - M
        self._header()

    # -- page furniture ------------------------------------------------------------
    def _header(self) -> None:
        c = self.c
        c.setFillColorRGB(*NAVY)
        c.setFont("Helvetica-Bold", 16)
        c.drawString(M, self.y - 4, "INCIDENT REPORT")
        c.setFont("Helvetica", 8.5)
        c.setFillGray(0.35)
        c.drawRightString(RIGHT, self.y + 1, f"INC-{self.incident.id}")
        if self.company and (self.company.name or "").strip():
            c.drawRightString(RIGHT, self.y - 10, (self.company.name or "").strip()[:48])
        c.setStrokeColorRGB(*NAVY)
        c.setLineWidth(1.2)
        c.line(M, self.y - 16, RIGHT, self.y - 16)
        c.setFillGray(0)
        self.y -= 16 + 8 * mm

    def _new_page(self) -> None:
        self._footer()
        self.c.showPage()
        self.page_no += 1
        self.y = H - M
        self._header()

    def _footer(self) -> None:
        c = self.c
        c.setFont("Helvetica-Oblique", 7)
        c.setFillGray(0.4)
        foot_y = M + BANNER_HEIGHT + 2
        c.drawString(M, foot_y, f"Produced by: {self.reporter}".strip())
        c.drawRightString(RIGHT, foot_y, f"Page {self.page_no}")
        c.setFillGray(0)
        draw_marketing_banner(c, PAGE)

    def _ensure(self, needed: float) -> None:
        if self.y - needed < BOTTOM:
            self._new_page()

    # -- building blocks -----------------------------------------------------------
    def field_row(self, pairs: list[tuple[str, str]]) -> None:
        """A row of label/value cells sharing the width equally."""
        c = self.c
        self._ensure(12 * mm)
        cell_w = (RIGHT - M) / len(pairs)
        for i, (label, value) in enumerate(pairs):
            x = M + i * cell_w
            c.setFont("Helvetica", 7.5)
            c.setFillGray(0.4)
            c.drawString(x, self.y, label.upper())
            c.setFillGray(0)
            c.setFont("Helvetica-Bold", 10)
            text = value or "—"
            lines = wrap_text(c, text, cell_w - 4 * mm, "Helvetica-Bold", 10)[:2]
            for j, line in enumerate(lines):
                c.drawString(x, self.y - 12 - j * 12, line)
        self.y -= 12 * mm

    def section(self, title: str, body: str) -> None:
        c = self.c
        self._ensure(20 * mm)
        c.setFont("Helvetica-Bold", 10.5)
        c.setFillColorRGB(*NAVY)
        c.drawString(M, self.y, title)
        c.setFillGray(0)
        c.setStrokeGray(0.75)
        c.setLineWidth(RULE)
        c.line(M, self.y - 3, RIGHT, self.y - 3)
        self.y -= 6 * mm
        lines = wrap_text(c, body.strip() or "—", RIGHT - M - 2 * mm, "Helvetica", 10)
        c.setFont("Helvetica", 10)
        for line in lines:
            if self.y - 12 < BOTTOM:
                self._new_page()
                c.setFont("Helvetica", 10)
            c.drawString(M + 1 * mm, self.y, line)
            self.y -= 13
        self.y -= 5 * mm

    def sign_off(self) -> None:
        """Checked By + reviewer signature + staff signature, kept together on one page."""
        c = self.c
        inc = self.incident
        self._ensure(SIG_BLOCK_H)
        c.setFont("Helvetica-Bold", 10.5)
        c.setFillColorRGB(*NAVY)
        c.drawString(M, self.y, "Review and sign-off")
        c.setFillGray(0)
        c.setStrokeGray(0.75)
        c.setLineWidth(RULE)
        c.line(M, self.y - 3, RIGHT, self.y - 3)
        self.y -= 9 * mm

        c.setFont("Helvetica", 8.5)
        c.setFillGray(0.4)
        c.drawString(M, self.y, "CHECKED BY")
        c.setFillGray(0)
        c.setFont("Helvetica-Bold", 11)
        c.drawString(M + 26 * mm, self.y, (inc.checked_by or "—")[:70])
        self.y -= 8 * mm

        gap = 10 * mm
        block_w = (RIGHT - M - gap) / 2
        sig_h = 20 * mm
        for i, (label, data) in enumerate(
            (
                ("Reviewer's Digital Signature", inc.reviewer_signature_data),
                ("Staff Digital Signature", inc.signature_data),
            )
        ):
            x = M + i * (block_w + gap)
            c.setStrokeGray(0.45)
            c.setLineWidth(RULE)
            c.rect(x, self.y - sig_h, block_w, sig_h)
            draw_signature(c, data, x + 2, self.y - sig_h + 2, block_w - 4, sig_h - 4)
            c.setFont("Helvetica", 8)
            c.setFillGray(0.25)
            c.drawString(x, self.y - sig_h - 10, label)
            c.setFillGray(0)
        self.y -= sig_h + 16

    def finish(self) -> bytes:
        self._footer()
        self.c.showPage()
        self.c.save()
        return self.buf.getvalue()


def render_incident_pdf(
    incident: Incident,
    company: Optional[Company] = None,
    *,
    site_name: str = "",
    reported_by_name: str = "",
) -> bytes:
    doc = _Doc(incident, company, site_name, reported_by_name)
    doc.field_row(
        [
            ("Date / time of incident", _fmt_dt(incident.occurred_at)),
            ("Site", site_name),
            ("Status", (incident.status or "open").replace("_", " ").title()),
        ]
    )
    doc.field_row(
        [
            ("Category", category_label(incident.category)),
            ("Reported by", reported_by_name),
            ("Submitted", _fmt_dt(incident.created_at)),
        ]
    )
    def _svc(flag: bool, label: str, time_val: Optional[str]) -> Optional[str]:
        if not flag:
            return None
        t = (time_val or "").strip()
        return f"{label} ({t})" if t else label

    services = [
        part
        for part in (
            _svc(bool(incident.police_called), "Police", getattr(incident, "police_time_informed", None)),
            _svc(
                bool(incident.fire_brigade_called),
                "Fire Service",
                getattr(incident, "fire_brigade_time_informed", None),
            ),
            _svc(
                bool(incident.ambulance_called),
                "Ambulance",
                getattr(incident, "ambulance_time_informed", None),
            ),
        )
        if part
    ]
    location = ""
    if incident.latitude is not None and incident.longitude is not None:
        location = f"{incident.latitude:.5f}, {incident.longitude:.5f}"
    doc.field_row(
        [
            ("Emergency services informed", ", ".join(services) or "None"),
            ("GPS location", location),
            ("Photos attached", str(len(incident.attachments or []))),
        ]
    )
    doc.section("Details of Incident", incident.notes or "")
    doc.section("Action taken", incident.action_taken or "")
    doc.sign_off()
    return doc.finish()
