"""Geocoding: place names for report PDFs, and address search for the site map.

Nominatim (same provider as the mobile app), plus postcodes.io for UK postcodes.
"""

from __future__ import annotations

import json
import logging
import re
import threading
import time
from typing import Optional
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

logger = logging.getLogger(__name__)

_CACHE: dict[str, tuple[float, str]] = {}
_CACHE_TTL_S = 300.0
_CACHE_MAX = 64
_TIMEOUT_S = 3.0
_USER_AGENT = "ControlOps/1.0 (report PDF location)"


def _cache_key(lat: float, lng: float) -> str:
    # About 1 m, so a nearby street is not reused for a different recorded fix.
    return f"{lat:.5f},{lng:.5f}"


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
            "zoom": "18",
            "addressdetails": "1",
        }
    )
    url = f"https://nominatim.openstreetmap.org/reverse?{qs}"
    try:
        req = Request(url, headers={"User-Agent": _USER_AGENT})
        with urlopen(req, timeout=_TIMEOUT_S) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
        name = _friendly_place_name(data) if isinstance(data, dict) else ""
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


_UK_POSTCODE_RE = re.compile(r"^[A-Z]{1,2}[0-9][A-Z0-9]?\s*[0-9][A-Z]{2}$", re.IGNORECASE)
_SEARCH_CACHE: dict[str, tuple[float, list[dict]]] = {}
_SEARCH_TTL_S = 3600.0
_SEARCH_TIMEOUT_S = 6.0
# Nominatim's usage policy allows one request a second.
_NOMINATIM_GAP_S = 1.0
_nominatim_lock = threading.Lock()
_nominatim_last = 0.0


def _get_json(url: str):
    req = Request(url, headers={"User-Agent": "ControlOps/1.0 (site address search)"})
    with urlopen(req, timeout=_SEARCH_TIMEOUT_S) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace"))


def _search_postcode(postcode: str) -> list[dict]:
    try:
        data = _get_json(f"https://api.postcodes.io/postcodes/{quote(postcode)}")
    except HTTPError as e:
        if e.code == 404:
            return []
        raise
    row = data.get("result") or {}
    if row.get("latitude") is None or row.get("longitude") is None:
        return []
    area = ", ".join(p for p in (row.get("admin_ward"), row.get("admin_district")) if p)
    label = f"{row.get('postcode') or postcode}" + (f" ({area})" if area else "")
    return [{"label": label, "latitude": float(row["latitude"]), "longitude": float(row["longitude"])}]


def _search_nominatim(query: str) -> list[dict]:
    global _nominatim_last
    qs = urlencode({"q": query, "format": "jsonv2", "limit": "5"})
    with _nominatim_lock:
        wait = _nominatim_last + _NOMINATIM_GAP_S - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        _nominatim_last = time.monotonic()
    data = _get_json(f"https://nominatim.openstreetmap.org/search?{qs}")
    return [
        {"label": str(r.get("display_name") or query)[:300], "latitude": float(r["lat"]), "longitude": float(r["lon"])}
        for r in (data if isinstance(data, list) else [])
        if r.get("lat") and r.get("lon")
    ]


def search_address(query: str) -> Optional[list[dict]]:
    """Up to five matches for an address or postcode; None when the lookup itself failed."""
    query = " ".join((query or "").split())
    if not query:
        return []
    key = query.lower()
    now = time.monotonic()
    hit = _SEARCH_CACHE.get(key)
    if hit and now - hit[0] <= _SEARCH_TTL_S:
        return hit[1]
    try:
        results = _search_postcode(query) if _UK_POSTCODE_RE.match(query) else []
        if not results:
            results = _search_nominatim(query)
    except (OSError, ValueError, KeyError, AttributeError) as e:
        logger.warning("address search failed: %s", type(e).__name__)
        return None
    _SEARCH_CACHE[key] = (now, results)
    if len(_SEARCH_CACHE) > 256:
        _SEARCH_CACHE.pop(min(_SEARCH_CACHE.items(), key=lambda kv: kv[1][0])[0], None)
    return results


def _friendly_place_name(data: dict) -> str:
    """Street address from a Nominatim payload, falling back to the full display name."""
    address = data.get("address") if isinstance(data.get("address"), dict) else {}
    parts: list[str] = []

    def add(value) -> None:
        text = str(value or "").strip()
        if not text:
            return
        if any(part.lower() == text.lower() for part in parts):
            return
        parts.append(text)

    add(data.get("name"))
    add(address.get("amenity") or address.get("shop") or address.get("building"))
    house = str(address.get("house_number") or "").strip()
    road = str(address.get("road") or address.get("pedestrian") or "").strip()
    if house and road:
        add(f"{house} {road}")
    else:
        add(road)
    add(address.get("suburb") or address.get("neighbourhood") or address.get("city_district"))
    add(address.get("city") or address.get("town") or address.get("village") or address.get("municipality"))
    add(address.get("postcode"))
    if parts:
        return ", ".join(parts)
    return str(data.get("display_name") or "").strip()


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
