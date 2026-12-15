"""Small drawing helpers shared by the Incident and Accident report PDFs."""

from __future__ import annotations

import base64
import re
from io import BytesIO
from typing import Optional

from reportlab.lib.utils import ImageReader

_DATA_URL_RE = re.compile(r"^data:image/[a-z+.-]+;base64,(.+)$", re.I | re.S)


def signature_reader(data_url: Optional[str]) -> Optional[ImageReader]:
    """Decode a stored signature data-URL into something reportlab can draw.

    Returns None for empty or undecodable input so a damaged signature degrades to a
    blank signature line instead of failing the whole PDF.
    """
    if not data_url:
        return None
    m = _DATA_URL_RE.match(data_url.strip())
    if not m:
        return None
    try:
        blob = base64.b64decode(m.group(1), validate=False)
        reader = ImageReader(BytesIO(blob))
        reader.getSize()  # forces a decode so a corrupt image fails here, not mid-page
        return reader
    except Exception:
        return None


def draw_signature(c, data_url: Optional[str], x: float, y: float, w: float, h: float) -> bool:
    """Draw a signature image fitted inside the (x, y, w, h) box. Returns True if drawn."""
    reader = signature_reader(data_url)
    if reader is None:
        return False
    try:
        c.drawImage(
            reader, x, y, width=w, height=h, preserveAspectRatio=True, anchor="sw", mask="auto"
        )
        return True
    except Exception:
        return False


def wrap_text(c, text: str, width: float, font: str = "Helvetica", size: float = 9) -> list[str]:
    """Greedy word wrap that also honours explicit newlines and splits over-long words."""
    lines: list[str] = []
    for para in (text or "").replace("\r", "").split("\n"):
        cur = ""
        for word in para.split():
            while c.stringWidth(word, font, size) > width and len(word) > 1:
                # Break an unbroken token (a long URL, say) rather than overflow the margin.
                cut = len(word)
                while cut > 1 and c.stringWidth(word[:cut], font, size) > width:
                    cut -= 1
                if cur:
                    lines.append(cur)
                    cur = ""
                lines.append(word[:cut])
                word = word[cut:]
            trial = f"{cur} {word}".strip()
            if c.stringWidth(trial, font, size) <= width:
                cur = trial
            else:
                if cur:
                    lines.append(cur)
                cur = word
        lines.append(cur)
    return lines
