"""Accident Report Log as a branded ControlOps PDF (portrait A4).

``blank=True`` draws the same layout with empty fields so printed sheets stay in sync
with the digital report.
"""

from __future__ import annotations

from typing import Optional

from app.models import AccidentReport, Company
from app.services.geocode_service import format_gps_location, reverse_geocode, site_address_line
from app.services.ops_report_layout import BrandedReport


def _looks_like_coords(text: str) -> bool:
    """True when a free-text location is actually a lat,lng pair."""
    parts = [p.strip() for p in (text or "").replace(";", ",").split(",") if p.strip()]
    if len(parts) != 2:
        return False
    try:
        lat, lng = float(parts[0]), float(parts[1])
    except ValueError:
        return False
    return -90.0 <= lat <= 90.0 and -180.0 <= lng <= 180.0


def _parse_coords(text: str) -> tuple[Optional[float], Optional[float]]:
    parts = [p.strip() for p in (text or "").replace(";", ",").split(",") if p.strip()]
    try:
        return float(parts[0]), float(parts[1])
    except (ValueError, IndexError):
        return None, None


def _accident_location_label(report: Optional[AccidentReport], site_name: str, blank: bool) -> str:
    if blank or report is None:
        return ""
    free = (getattr(report, "accident_location", None) or "").strip()
    site = getattr(report, "site", None)
    addr = site_address_line(site)
    # Prefer stored GPS on the report when present.
    lat = getattr(report, "latitude", None)
    lng = getattr(report, "longitude", None)
    if lat is not None and lng is not None:
        return format_gps_location(lat, lng, site_address=addr or free, fallback_label=free or site_name)
    if free and _looks_like_coords(free):
        clat, clng = _parse_coords(free)
        return format_gps_location(clat, clng, site_address=addr, fallback_label=free)
    if free:
        return free
    if addr:
        return addr
    if site is not None:
        place = reverse_geocode(getattr(site, "latitude", None), getattr(site, "longitude", None))
        if place:
            return place
    return site_name or "—"


def _yesno(value: Optional[bool], blank: bool) -> str:
    if blank:
        return ""
    return "Yes" if value else "No"


def _status_label(status: Optional[str]) -> str:
    key = (status or "open").strip().lower()
    return {
        "open": "Draft",
        "reported": "Pending (Awaiting)",
        "under_review": "Pending (Awaiting)",
        "submitted": "Pending (Awaiting)",
        "reviewed": "Reviewed",
        "closed": "Closed",
    }.get(key, key.replace("_", " ").title())


def _fmt_date(value) -> str:
    if not value:
        return ""
    try:
        if hasattr(value, "strftime"):
            return value.strftime("%d %b %Y")
        s = str(value)
        if len(s) >= 10 and s[4] == "-" and s[7] == "-":
            y, m, d = s[:10].split("-")
            months = (
                "Jan", "Feb", "Mar", "Apr", "May", "Jun",
                "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
            )
            return f"{int(d)} {months[int(m) - 1]} {y}"
        return s
    except Exception:
        return str(value)


def _svc_line(report: Optional[AccidentReport], blank: bool, label: str, flag: str, informed: str,
              attended: str, left: str) -> str:
    if blank or report is None:
        return f"{label}: yes/no · informed — · attended — · left —"
    on = bool(getattr(report, flag, False))
    if not on:
        return f"{label}: No"
    parts = ["Yes"]
    for cap, attr in (("informed", informed), ("attended", attended), ("left", left)):
        v = (getattr(report, attr, None) or "").strip()
        if v:
            parts.append(f"{cap} {v}")
    return f"{label}: " + " · ".join(parts)


def render_accident_pdf(
    report: Optional[AccidentReport],
    company: Optional[Company] = None,
    *,
    blank: bool = False,
    site_name: str = "",
) -> bytes:
    ref = ""
    if not blank and report is not None and report.reference:
        ref = report.reference
    elif report is not None:
        ref = f"ACC-{report.id}"
    else:
        ref = "ACC-BLANK"

    produced = ""
    if report is not None and getattr(report, "created_by", None):
        produced = report.created_by.full_name or ""

    doc = BrandedReport(
        title="Accident Report",
        report_no=ref,
        tagline="RIDDOR-style record of an injury, near miss or accident at work.",
        company=company,
        produced_by=produced,
    )

    def val(attr: str) -> str:
        if blank or report is None:
            return ""
        v = getattr(report, attr, None)
        if v is None:
            return ""
        return str(v)

    report_date = _fmt_date(getattr(report, "report_date", None) if report else None) if not blank else ""
    status = _status_label(getattr(report, "status", None) if report else None) if not blank else ""

    free_location = val("accident_location")
    location = _accident_location_label(report, site_name, blank)
    # GPS cell: place name from coordinates (report or site), never blank when coords exist.
    gps_label = "—"
    if not blank and report is not None:
        site = getattr(report, "site", None)
        lat = getattr(report, "latitude", None)
        lng = getattr(report, "longitude", None)
        if lat is None or lng is None:
            lat = getattr(site, "latitude", None) if site else None
            lng = getattr(site, "longitude", None) if site else None
        if lat is not None and lng is not None:
            gps_label = format_gps_location(
                lat,
                lng,
                site_address=site_address_line(site),
                fallback_label=free_location or site_name,
            )
        elif location and location != "—":
            gps_label = location
    photos = "—"
    if not blank and report is not None:
        photos = str(len(getattr(report, "attachments", None) or []))

    doc.meta_grid(
        [
            ("Date", report_date or "—"),
            ("Site", site_name or "—"),
            ("Status", status or "—"),
            ("Supervisor", val("supervisor_name") or "—"),
            ("SIA No", val("sia_number") or "—"),
            ("Accident Time", val("accident_time") or "—"),
            ("Type of Accident", val("accident_type") or "—"),
            ("Accident Location", free_location or location or "—"),
            ("Guard / Staff", (getattr(report, "guard", None) and getattr(report.guard, "full_name", None)) or "—"),
            ("GPS Location", gps_label),
            ("Photos Attached", photos),
        ]
    )

    doc.section(
        "Persons involved",
        val("persons_involved")
        or (
            "Names, tel no, description of all persons involved including the person that "
            "informed you (race/build/age/clothing, injuries sustained and first aid given)"
            if blank
            else ""
        ),
    )

    emergency = "\n".join(
        [
            _svc_line(
                report, blank, "Police", "police_informed",
                "police_time_informed", "police_time_attended", "police_time_left",
            ),
            _svc_line(
                report, blank, "Fire Service", "fire_informed",
                "fire_time_informed", "fire_time_attended", "fire_time_left",
            ),
            _svc_line(
                report, blank, "Ambulance", "ambulance_informed",
                "ambulance_time_informed", "ambulance_time_attended", "ambulance_time_left",
            ),
        ]
    )
    doc.section("Emergency services", emergency)
    doc.section("Details of Accident", val("comments"))
    doc.section("Action taken", val("action_taken"))

    doc.signatures(
        checked_by="" if blank else val("checked_by"),
        reviewer_signature=None if blank else val("reviewer_signature_data") or None,
        staff_signature=None if blank else val("signature_data") or None,
    )
    return doc.finish()
