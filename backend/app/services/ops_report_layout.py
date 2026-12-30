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
        """Light panel of label/value cells (row-major). Row height grows with wrapped values."""
        if not cells:
            return
        c = self.c
        cell_w = (RIGHT - M) / columns
        value_w = cell_w - 14 * mm
        # Pre-wrap so each row can grow for long GPS / emergency-services text.
        wrapped: list[tuple[str, list[str]]] = []
        for label, value in cells:
            text = (value or "—").strip() or "—"
            lines = wrap_text(c, text, value_w, "Helvetica-Bold", 9)[:5]
            wrapped.append(((label or "").upper(), lines or ["—"]))
        rows = (len(wrapped) + columns - 1) // columns
        row_heights: list[float] = []
        for r in range(rows):
            max_lines = 1
            for col in range(columns):
                i = r * columns + col
                if i < len(wrapped):
                    max_lines = max(max_lines, len(wrapped[i][1]))
            row_heights.append(8 * mm + max_lines * 10)
        panel_h = sum(row_heights) + 4 * mm
        self.ensure(panel_h + 4 * mm)
        c.setFillColorRGB(*PANEL)
        c.roundRect(M, self.y - panel_h, RIGHT - M, panel_h, 3, fill=1, stroke=0)
        y_cursor = self.y - 5 * mm
        for r in range(rows):
            for col in range(columns):
                i = r * columns + col
                if i >= len(wrapped):
                    break
                label, lines = wrapped[i]
                x = M + col * cell_w + 3 * mm
                c.setFillColorRGB(*ORANGE)
                c.circle(x + 2.5, y_cursor + 2.2, 2.0, fill=1, stroke=0)
                c.setFillColorRGB(*MUTED)
                c.setFont("Helvetica", 7)
                c.drawString(x + 8, y_cursor, label)
                c.setFillColorRGB(0.08, 0.1, 0.14)
                c.setFont("Helvetica-Bold", 9)
                for j, line in enumerate(lines):
                    c.drawString(x + 8, y_cursor - 12 - j * 10, line)
            y_cursor -= row_heights[r]
        self.y -= panel_h + 7 * mm

    def status_badge(self, label: str) -> str:
        """Return a display status; drawing happens inside meta_grid value text."""
        return (label or "—").replace("_", " ").title()

    def _draw_section_bar(self, title: str) -> float:
        """Draw the navy section bar; returns bar height. Caller must ensure space first."""
        c = self.c
        bar_h = 7.5 * mm
        c.setFillColorRGB(*NAVY)
        c.rect(M, self.y - bar_h, RIGHT - M, bar_h, fill=1, stroke=0)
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
        return bar_h

    def section(self, title: str, body: str) -> None:
        """Section bar + wrapped body, paginated so text stays inside its box.

        Text is laid out with real font ascent/descent so glyph tops never cross the
        hairline border (the previous pad_top=4 / baseline-2 pairing drew the first
        line ~4pt above the box). The border is drawn first at a precomputed height,
        then the lines are painted inside it.
        """
        from reportlab.pdfbase.pdfmetrics import getAscent, getDescent

        c = self.c
        font, size = "Helvetica", 9.5
        text_w = RIGHT - M - 6 * mm
        lines = wrap_text(c, (body or "").strip() or "—", text_w, font, size)
        if not lines:
            lines = ["—"]

        ascent = getAscent(font) * size / 1000.0
        descent = abs(getDescent(font) * size / 1000.0)
        # Leading clears the previous line's descent before the next ascent starts.
        leading = max(size * 1.4, ascent + descent + 3.0)
        # Extra points beyond ascent so glyph tops never kiss the hairline border
        # (pymupdf measures ~ascent above the baseline; 4pt was still visually tight).
        pad_top = ascent + 8.0
        pad_bottom = descent + 8.0
        bar_h = 7.5 * mm
        gap_after_bar = 3 * mm
        min_box = pad_top + leading + pad_bottom
        min_chunk = bar_h + gap_after_bar + min_box + 4

        idx = 0
        first = True
        while idx < len(lines):
            heading = title if first else f"{title} (cont.)"
            self.ensure(min_chunk)
            self._draw_section_bar(heading)

            # How many lines fit under the bar without crossing the footer.
            usable = self.y - BOTTOM - pad_top - pad_bottom - 4
            fit = max(1, int(usable // leading))
            chunk = lines[idx : idx + fit]
            box_h = pad_top + len(chunk) * leading + pad_bottom
            # If the precomputed box would still clip the footer, drop lines.
            while len(chunk) > 1 and self.y - box_h < BOTTOM:
                chunk = chunk[:-1]
                box_h = pad_top + len(chunk) * leading + pad_bottom

            box_top = self.y
            box_bottom = box_top - box_h
            c.setStrokeColorRGB(*HAIR)
            c.setLineWidth(0.6)
            c.rect(M, box_bottom, RIGHT - M, box_h, fill=0, stroke=1)

            # First baseline = box_top - pad_top. pad_top includes ascent, so glyph tops
            # sit just under the top border; pad_bottom covers the last line's descent.
            c.setFont(font, size)
            c.setFillColorRGB(0.1, 0.12, 0.16)
            y_base = box_top - pad_top
            for line in chunk:
                c.drawString(M + 2.5 * mm, y_base, line)
                y_base -= leading

            self.y = box_bottom - 7 * mm
            idx += len(chunk)
            first = False
            if idx < len(lines):
                self.new_page()

    def signatures(
        self,
        *,
        checked_by: str = "",
        reviewer_signature: Optional[str] = None,
        staff_signature: Optional[str] = None,
        reviewed_note: str = "",
    ) -> None:
        c = self.c
        gap = 8 * mm
        half = (RIGHT - M - gap) / 2
        name_w = half - 8 * mm
        name_lines = wrap_text(c, (checked_by or "—").strip() or "—", name_w, "Helvetica-Bold", 10)[:3]
        note_lines = (
            wrap_text(c, (reviewed_note or "").strip(), name_w, "Helvetica", 7)[:2]
            if (reviewed_note or "").strip()
            else []
        )
        # Header + wrapped name/note + signature pad + caption inside the box.
        header_h = 6 * mm + len(name_lines) * 11 + len(note_lines) * 9
        sig_h = 20 * mm
        caption_h = 10
        block_h = header_h + sig_h + caption_h + 6 * mm
        self.ensure(block_h + 6 * mm)

        def _box(x0: float, *, title: str, name_lines_draw: list[str], note: list[str], sig: Optional[str], caption: str) -> None:
            c.setStrokeColorRGB(*HAIR)
            c.setLineWidth(0.7)
            c.roundRect(x0, self.y - block_h, half, block_h, 2, fill=0, stroke=1)
            c.setFillColorRGB(*MUTED)
            c.setFont("Helvetica", 7.5)
            c.drawString(x0 + 3 * mm, self.y - 5 * mm, title)
            y_text = self.y - 10 * mm
            c.setFillColorRGB(*NAVY)
            c.setFont("Helvetica-Bold", 10)
            for line in name_lines_draw:
                c.drawString(x0 + 3 * mm, y_text, line)
                y_text -= 11
            c.setFont("Helvetica", 7)
            c.setFillColorRGB(*MUTED)
            for line in note:
                c.drawString(x0 + 3 * mm, y_text, line)
                y_text -= 9
            box_y = self.y - block_h + caption_h + 3
            c.setStrokeColorRGB(0.7, 0.74, 0.78)
            c.rect(x0 + 3 * mm, box_y, half - 6 * mm, sig_h, fill=0, stroke=1)
            draw_signature(c, sig, x0 + 4 * mm, box_y + 1, half - 8 * mm, sig_h - 2)
            c.setFont("Helvetica", 7)
            c.setFillColorRGB(*MUTED)
            c.drawCentredString(x0 + half / 2, self.y - block_h + 3, caption)

        _box(
            M,
            title="CHECKED BY",
            name_lines_draw=name_lines,
            note=note_lines,
            sig=reviewer_signature,
            caption="Reviewer's Digital Signature",
        )
        _box(
            M + half + gap,
            title="STAFF SIGNATURE",
            name_lines_draw=[],
            note=[],
            sig=staff_signature,
            caption="Staff Digital Signature",
        )
        self.y -= block_h + 6 * mm

    def finish(self) -> bytes:
        self._footer()
        self.c.showPage()
        self.c.save()
        return self.buf.getvalue()
