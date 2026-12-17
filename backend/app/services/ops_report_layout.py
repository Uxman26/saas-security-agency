"""Shared branded layout for Incident, Accident and Daily Occurrence PDFs.

Matches the ControlOps report sample: tenant logo top-left, navy diagonal title
banner top-right, meta grid, navy section bars with an orange accent, signature
boxes, and a ControlOps-branded orange footer.
"""

from __future__ import annotations

from io import BytesIO
from pathlib import Path
from typing import Optional

from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas as pdfcanvas

from app.services.pdf_branding import controlops_icon_path
from app.services.report_pdf_common import draw_signature, wrap_text

# Brand colours (sample)
NAVY = (0.106, 0.165, 0.290)  # #1B2A4A
ORANGE = (0.953, 0.439, 0.129)  # #F37021
PANEL = (0.957, 0.965, 0.973)  # light grey meta band
MUTED = (0.42, 0.47, 0.55)
WHITE = (1, 1, 1)
HAIR = (0.82, 0.86, 0.91)

PAGE = A4
W, H = PAGE
M = 14 * mm
RIGHT = W - M
FOOTER_H = 18 * mm
BOTTOM = M + FOOTER_H + 4


def company_logo_reader(company) -> Optional[ImageReader]:
    """Tenant logo as an ImageReader, or None when missing / unreadable."""
    if company is None:
        return None
    try:
        from PIL import Image

        from app.services.image_avif_service import AVIF_EXT
        from app.storage_paths import resolve_storage_path

        resolved = resolve_storage_path(getattr(company, "logo_path", None))
        if not resolved:
            return None
        path = Path(resolved)
        if path.suffix.lower() == AVIF_EXT:
            png = BytesIO()
            Image.open(resolved).convert("RGBA").save(png, format="PNG")
            png.seek(0)
            return ImageReader(png)
        return ImageReader(str(path))
    except Exception:
        return None


def draw_controlops_footer(c: pdfcanvas.Canvas, pagesize=None) -> None:
    """Solid navy bar with ControlOps icon + orange accent strip."""
    w, _ = pagesize or PAGE
    c.saveState()
    y0 = 8
    c.setFillColorRGB(*NAVY)
    c.rect(0, 0, w, FOOTER_H, fill=1, stroke=0)
    # Orange brand strip along the top edge of the footer.
    c.setFillColorRGB(*ORANGE)
    c.rect(0, FOOTER_H - 2.2, w, 2.2, fill=1, stroke=0)

    icon = controlops_icon_path()
    x = 36
    if icon:
        try:
            c.drawImage(
                icon,
                x,
                y0 + 2,
                width=14,
                height=14,
                mask="auto",
                preserveAspectRatio=True,
            )
            x += 20
        except Exception:
            pass
    c.setFillColorRGB(*WHITE)
    c.setFont("Helvetica-Bold", 8.5)
    c.drawString(x, y0 + 7, "Powered by ControlOps")
    c.setFont("Helvetica", 7)
    c.setFillColorRGB(0.85, 0.88, 0.92)
    c.drawRightString(w - 36, y0 + 7, "controlops.co.uk")
    c.restoreState()


class BrandedReport:
    """Portrait A4 canvas helper with the shared header / sections / signatures."""

    def __init__(
        self,
        *,
        title: str,
        report_no: str,
        tagline: str,
        company=None,
        produced_by: str = "",
    ):
        self.buf = BytesIO()
        self.c = pdfcanvas.Canvas(self.buf, pagesize=PAGE)
        self.c.setTitle(title)
        self.title = title
        self.report_no = report_no
        self.tagline = tagline
        self.company = company
        self.produced_by = produced_by
        self.page_no = 1
        self.y = H - M
        self._draw_header()

    # -- furniture -----------------------------------------------------------------
    def _draw_header(self) -> None:
        c = self.c
        company_name = ((getattr(self.company, "name", None) or "").strip()) if self.company else ""

        # Diagonal navy title banner (right side) — drawn first so the logo sits clear of it.
        banner_h = 20 * mm
        banner_left = W * 0.42
        path = c.beginPath()
        path.moveTo(banner_left + 14 * mm, H)
        path.lineTo(W, H)
        path.lineTo(W, H - banner_h)
        path.lineTo(banner_left, H - banner_h)
        path.close()
        c.setFillColorRGB(*NAVY)
        c.drawPath(path, fill=1, stroke=0)
        # Orange accent cut on the left edge of the banner.
        accent = c.beginPath()
        accent.moveTo(banner_left, H - banner_h)
        accent.lineTo(banner_left + 14 * mm, H)
        accent.lineTo(banner_left + 18 * mm, H)
        accent.lineTo(banner_left + 4 * mm, H - banner_h)
        accent.close()
        c.setFillColorRGB(*ORANGE)
        c.drawPath(accent, fill=1, stroke=0)

        c.setFillColorRGB(*WHITE)
        c.setFont("Helvetica-Bold", 13)
        title_x = banner_left + 20 * mm
        c.drawString(title_x, H - 12 * mm, self.title.upper())

        # Tenant logo (or company name) — constrained to the left of the banner, below the top margin.
        logo = company_logo_reader(self.company)
        logo_h = 14 * mm
        logo_w = min(38 * mm, banner_left - M - 4 * mm)
        logo_bottom = H - M
        if logo is not None:
            try:
                logo_y = H - M - logo_h
                c.drawImage(
                    logo,
                    M,
                    logo_y,
                    width=logo_w,
                    height=logo_h,
                    preserveAspectRatio=True,
                    mask="auto",
                    anchor="sw",
                )
                logo_bottom = logo_y
            except Exception:
                logo = None
        if logo is None and company_name:
            c.setFillColorRGB(*NAVY)
            c.setFont("Helvetica-Bold", 10)
            name_lines = wrap_text(c, company_name, logo_w, "Helvetica-Bold", 10)[:2]
            for i, line in enumerate(name_lines):
                c.drawString(M, H - M - 2 - i * 11, line)
            logo_bottom = H - M - 2 - (len(name_lines) - 1) * 11 - 4

        # Sub-header sits below both the banner and the logo so nothing overlaps.
        banner_bottom = H - banner_h
        self.y = min(banner_bottom, logo_bottom) - 5 * mm
        c.setStrokeColorRGB(*HAIR)
        c.setLineWidth(0.8)
        c.line(M, self.y + 3, RIGHT, self.y + 3)
        c.setFillColorRGB(*NAVY)
        c.setFont("Helvetica-Bold", 9)
        c.drawString(M, self.y - 8, f"Report No. {self.report_no}")
        c.setFont("Helvetica-Oblique", 8)
        c.setFillColorRGB(*MUTED)
        tag_w = RIGHT - M - 55 * mm
        tag_lines = wrap_text(c, self.tagline, tag_w, "Helvetica-Oblique", 8)[:2]
        for i, line in enumerate(tag_lines):
            c.drawRightString(RIGHT, self.y - 8 - i * 10, line)
        self.y -= 12 * mm + (len(tag_lines) - 1) * 10

    def _footer(self) -> None:
        c = self.c
        c.setFont("Helvetica", 7)
        c.setFillColorRGB(*MUTED)
        who = (self.produced_by or "").strip()
        if who:
            c.drawString(M, BOTTOM - 2, f"Produced by: {who}")
        c.drawRightString(RIGHT, BOTTOM - 2, f"Page {self.page_no}")
        draw_controlops_footer(c, PAGE)

    def new_page(self) -> None:
        self._footer()
        self.c.showPage()
        self.page_no += 1
        self.y = H - M
        self._draw_header()

    def ensure(self, needed: float) -> None:
        if self.y - needed < BOTTOM:
            self.new_page()

    # -- content blocks ------------------------------------------------------------
    def meta_grid(self, cells: list[tuple[str, str]], columns: int = 3) -> None:
        """Light panel of label/value cells (row-major)."""
        if not cells:
            return
        c = self.c
        rows = (len(cells) + columns - 1) // columns
        row_h = 16 * mm
        panel_h = rows * row_h + 4 * mm
        self.ensure(panel_h + 4 * mm)
        c.setFillColorRGB(*PANEL)
        c.roundRect(M, self.y - panel_h, RIGHT - M, panel_h, 3, fill=1, stroke=0)
        cell_w = (RIGHT - M) / columns
        for i, (label, value) in enumerate(cells):
            col = i % columns
            row = i // columns
            x = M + col * cell_w + 3 * mm
            y = self.y - 5 * mm - row * row_h
            # Orange bullet aligned to the label baseline.
            c.setFillColorRGB(*ORANGE)
            c.circle(x + 2.5, y + 2.2, 2.0, fill=1, stroke=0)
            c.setFillColorRGB(*MUTED)
            c.setFont("Helvetica", 7)
            c.drawString(x + 8, y, (label or "").upper())
            c.setFillColorRGB(0.08, 0.1, 0.14)
            c.setFont("Helvetica-Bold", 9)
            text = (value or "—").strip() or "—"
            for j, line in enumerate(wrap_text(c, text, cell_w - 14 * mm, "Helvetica-Bold", 9)[:3]):
                c.drawString(x + 8, y - 12 - j * 10, line)
        self.y -= panel_h + 7 * mm

    def status_badge(self, label: str) -> str:
        """Return a display status; drawing happens inside meta_grid value text."""
        return (label or "—").replace("_", " ").title()

    def section(self, title: str, body: str) -> None:
        c = self.c
        self.ensure(22 * mm)
        bar_h = 7.5 * mm
        c.setFillColorRGB(*NAVY)
        c.rect(M, self.y - bar_h, RIGHT - M, bar_h, fill=1, stroke=0)
        # Orange diagonal tab on the left of the section bar.
        tab = c.beginPath()
        tab.moveTo(M, self.y - bar_h)
        tab.lineTo(M, self.y)
        tab.lineTo(M + 5 * mm, self.y)
        tab.lineTo(M + 2.5 * mm, self.y - bar_h)
        tab.close()
        c.setFillColorRGB(*ORANGE)
        c.drawPath(tab, fill=1, stroke=0)
        c.setFillColorRGB(*WHITE)
        c.setFont("Helvetica-Bold", 9.5)
        c.drawString(M + 8 * mm, self.y - 5.2 * mm, title)
        self.y -= bar_h + 3 * mm

        lines = wrap_text(c, (body or "").strip() or "—", RIGHT - M - 6 * mm, "Helvetica", 9.5)
        # Content box with consistent padding so multi-line bodies do not crowd the next section.
        pad_top = 4
        pad_bottom = 6
        line_h = 12
        needed = pad_top + max(1, len(lines)) * line_h + pad_bottom + 4
        self.ensure(needed)
        box_top = self.y
        self.y -= pad_top
        for line in lines:
            self.ensure(line_h + 2)
            c.setFont("Helvetica", 9.5)
            c.setFillColorRGB(0.1, 0.12, 0.16)
            c.drawString(M + 2.5 * mm, self.y - 2, line)
            self.y -= line_h
        self.y -= pad_bottom
        box_h = box_top - self.y
        c.setStrokeColorRGB(*HAIR)
        c.setLineWidth(0.6)
        c.rect(M, self.y, RIGHT - M, box_h, fill=0, stroke=1)
        self.y -= 7 * mm

    def signatures(
        self,
        *,
        checked_by: str = "",
        reviewer_signature: Optional[str] = None,
        staff_signature: Optional[str] = None,
        reviewed_note: str = "",
    ) -> None:
        c = self.c
        block_h = 38 * mm
        self.ensure(block_h + 8 * mm)
        gap = 8 * mm
        half = (RIGHT - M - gap) / 2
        sig_h = 22 * mm

        # Left: Checked By + reviewer signature
        x0 = M
        c.setStrokeColorRGB(*HAIR)
        c.setLineWidth(0.7)
        c.roundRect(x0, self.y - block_h, half, block_h, 2, fill=0, stroke=1)
        c.setFillColorRGB(*MUTED)
        c.setFont("Helvetica", 7.5)
        c.drawString(x0 + 3 * mm, self.y - 5 * mm, "CHECKED BY")
        c.setFillColorRGB(*NAVY)
        c.setFont("Helvetica-Bold", 10)
        c.drawString(x0 + 3 * mm, self.y - 10 * mm, (checked_by or "—")[:48])
        if reviewed_note:
            c.setFont("Helvetica", 7)
            c.setFillColorRGB(*MUTED)
            c.drawString(x0 + 3 * mm, self.y - 14 * mm, reviewed_note[:60])
        box_y = self.y - block_h + 3 * mm
        c.setStrokeColorRGB(0.7, 0.74, 0.78)
        c.rect(x0 + 3 * mm, box_y, half - 6 * mm, sig_h, fill=0, stroke=1)
        draw_signature(c, reviewer_signature, x0 + 4 * mm, box_y + 1, half - 8 * mm, sig_h - 2)
        c.setFont("Helvetica", 7)
        c.setFillColorRGB(*MUTED)
        c.drawCentredString(x0 + half / 2, box_y - 8, "Reviewer's Digital Signature")

        # Right: staff signature
        x1 = M + half + gap
        c.setStrokeColorRGB(*HAIR)
        c.roundRect(x1, self.y - block_h, half, block_h, 2, fill=0, stroke=1)
        c.setFillColorRGB(*MUTED)
        c.setFont("Helvetica", 7.5)
        c.drawString(x1 + 3 * mm, self.y - 5 * mm, "STAFF SIGNATURE")
        box_y = self.y - block_h + 3 * mm
        c.setStrokeColorRGB(0.7, 0.74, 0.78)
        c.rect(x1 + 3 * mm, box_y, half - 6 * mm, sig_h, fill=0, stroke=1)
        draw_signature(c, staff_signature, x1 + 4 * mm, box_y + 1, half - 8 * mm, sig_h - 2)
        c.setFont("Helvetica", 7)
        c.setFillColorRGB(*MUTED)
        c.drawCentredString(x1 + half / 2, box_y - 8, "Staff Digital Signature")

        self.y -= block_h + 6 * mm

    def finish(self) -> bytes:
        self._footer()
        self.c.showPage()
        self.c.save()
        return self.buf.getvalue()
