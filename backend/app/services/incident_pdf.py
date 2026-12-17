"""Incident report as a branded ControlOps PDF (portrait A4)."""

from __future__ import annotations

from typing import Optional

from app.incident_catalog import category_label
from app.models import Company, Incident
from app.services.geocode_service import format_gps_location, site_address_line
from app.services.ops_report_layout import BrandedReport


def _fmt_dt(value) -> str:
    """A stored instant, shown in the company zone with the zone named."""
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


def _status_label(status: Optional[str]) -> str:
    key = (status or "open").strip().lower()
    return {
        "open": "Draft",
        "reported": "Pending (Awaiting)",
        "reviewing": "Pending (Awaiting)",
        "under_review": "Pending (Awaiting)",
        "submitted": "Pending (Awaiting)",
        "reviewed": "Reviewed",
        "closed": "Closed",
    }.get(key, key.replace("_", " ").title())


def render_incident_pdf(
    incident: Incident,
    company: Optional[Company] = None,
    *,
    site_name: str = "",
    reported_by_name: str = "",
) -> bytes:
    doc = BrandedReport(
        title="Incident Report",
        report_no=f"INC-{incident.id}",
        tagline="A record of an incident, concern or notable event.",
        company=company,
        produced_by=reported_by_name,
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

    site = getattr(incident, "site", None)
    location = format_gps_location(
        incident.latitude,
        incident.longitude,
        site_address=site_address_line(site),
        fallback_label=site_name or "",
    )

    submitted = _fmt_dt(getattr(incident, "submitted_at", None) or incident.created_at)
    doc.meta_grid(
        [
            ("Date / Time of Incident", _fmt_dt(incident.occurred_at)),
            ("Site", site_name or "—"),
            ("Status", _status_label(incident.status)),
            ("Category", category_label(incident.category)),
            ("Reported By", reported_by_name or "—"),
            ("Submitted", submitted or "—"),
            ("Emergency Services Informed", ", ".join(services) or "None"),
            ("GPS Location", location),
            ("Photos Attached", str(len(incident.attachments or []))),
        ]
    )

    doc.section("Details of Incident", incident.notes or "")
    doc.section("Action taken", incident.action_taken or "")

    reviewed_note = ""
    if getattr(incident, "reviewed_at", None):
        reviewed_note = f"Reviewed {_fmt_dt(incident.reviewed_at)}"
        who = getattr(incident, "reviewed_by", None)
        if who is not None and getattr(who, "full_name", None):
            reviewed_note += f" · {who.full_name}"

    doc.signatures(
        checked_by=incident.checked_by or "",
        reviewer_signature=getattr(incident, "reviewer_signature_data", None),
        staff_signature=getattr(incident, "signature_data", None),
        reviewed_note=reviewed_note,
    )
    return doc.finish()
