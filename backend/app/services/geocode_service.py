"""Reverse geocoding for report PDFs (Nominatim — same provider as the mobile app)."""

from __future__ import annotations

import logging
import time
from typing import Optional
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

logger = logging.getLogger(__name__)

_CACHE: dict[str, tuple[float, str]] = {}
_CACHE_TTL_S = 300.0
_CACHE_MAX = 64
_TIMEOUT_S = 3.0
_USER_AGENT = "ControlOps/1.0 (report PDF location)"


def _cache_key(lat: float, lng: float) -> str:
    # ~11 m grid — matches the mobile clock-in cache.
    return f"{lat:.4f},{lng:.4f}"


def reverse_geocode(lat: Optional[float], lng: Optional[float]) -> Optional[str]:
    """Return a clipped display name for coordinates, or None on failure."""
    if lat is None or lng is None:
        return None
    try:
        lat_f = float(lat)
        lng_f = float(lng)
    except (TypeError, ValueError):
        return None
    if not (-90.0 <= lat_f <= 90.0 and -180.0 <= lng_f <= 180.0):
        return None

    key = _cache_key(lat_f, lng_f)
    now = time.monotonic()
    hit = _CACHE.get(key)
    if hit and now - hit[0] <= _CACHE_TTL_S:
        return hit[1]

    qs = urlencode(
        {
            "lat": f"{lat_f:.6f}",
            "lon": f"{lng_f:.6f}",
            "format": "jsonv2",
            "zoom": "16",
            "addressdetails": "0",
        }
    )
    url = f"https://nominatim.openstreetmap.org/reverse?{qs}"
    try:
        req = Request(url, headers={"User-Agent": _USER_AGENT})
        with urlopen(req, timeout=_TIMEOUT_S) as resp:
            import json

            data = json.loads(resp.read().decode("utf-8", errors="replace"))
        name = (data.get("display_name") or "").strip() if isinstance(data, dict) else ""
        if not name:
            return hit[1] if hit else None
        clipped = name[:180]
        _CACHE[key] = (now, clipped)
        if len(_CACHE) > _CACHE_MAX:
            oldest = min(_CACHE.items(), key=lambda kv: kv[1][0])
            _CACHE.pop(oldest[0], None)
        return clipped
    except (URLError, TimeoutError, OSError, ValueError) as e:
        logger.debug("reverse_geocode failed: %s", e)
        return hit[1] if hit else None


def format_gps_location(
    lat: Optional[float],
    lng: Optional[float],
    *,
    site_address: str = "",
    fallback_label: str = "",
) -> str:
    """Human-readable location for PDFs; coordinates kept as last-resort fallback."""
    place = reverse_geocode(lat, lng)
    if place:
        return place
    site = (site_address or "").strip()
    if site:
        return site
    label = (fallback_label or "").strip()
    if label:
        return label
    if lat is not None and lng is not None:
        try:
            return f"{float(lat):.5f}, {float(lng):.5f}"
        except (TypeError, ValueError):
            pass
    return "—"


def site_address_line(site) -> str:
    """One-line site address from a Site model (or None)."""
    if site is None:
        return ""
    parts = [
        (getattr(site, "address", None) or "").strip(),
        (getattr(site, "address_line_2", None) or "").strip(),
        (getattr(site, "town_city", None) or "").strip(),
        (getattr(site, "county", None) or "").strip(),
        (getattr(site, "postcode", None) or "").strip(),
        (getattr(site, "country", None) or "").strip(),
    ]
    return ", ".join(p for p in parts if p)
