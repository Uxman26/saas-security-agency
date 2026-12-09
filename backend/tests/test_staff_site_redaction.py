"""Staff site payloads must not expose contacts, rates, or contractor fields."""

from datetime import datetime, timezone
from types import SimpleNamespace

from app.schemas import SiteResponse
from app.services.portal_access import redact_sites_for_portal


def _site(**kwargs):
    base = dict(
        id=9,
        company_id=1,
        created_at=datetime(2026, 12, 6, tzinfo=timezone.utc),
        name="Montcalm Hotel",
        address="2 Wallenberg Place",
        postcode="W1H 7TN",
        site_type=1,
        contact_person="Front Desk",
        contact_email="desk@example.com",
        contact_phone="+441111",
        staff_hourly_rate=12.5,
        default_hourly_rate=18.0,
        main_contractor_id=3,
        assignment_instructions="Check radios",
        instructions_acknowledged=False,
        latitude=51.5,
        longitude=-0.15,
        geofence_radius_m=150,
    )
    base.update(kwargs)
    return SiteResponse.model_validate(base)


def test_staff_redaction_keeps_location_and_instructions_only():
    staff = SimpleNamespace(role="staff", role_row=SimpleNamespace(slug="staff"))
    out = redact_sites_for_portal(staff, [_site()])
    assert len(out) == 1
    row = out[0]
    assert row.name == "Montcalm Hotel"
    assert row.address == "2 Wallenberg Place"
    assert row.postcode == "W1H 7TN"
    assert row.assignment_instructions == "Check radios"
    assert row.latitude == 51.5
    assert row.contact_person is None
    assert row.contact_email is None
    assert row.contact_phone is None
    assert row.staff_hourly_rate is None
    assert row.default_hourly_rate is None
    assert row.main_contractor_id is None


def test_admin_not_redacted():
    admin = SimpleNamespace(role="admin", role_row=SimpleNamespace(slug="admin"))
    out = redact_sites_for_portal(admin, [_site()])
    assert out[0].contact_person == "Front Desk"
    assert out[0].staff_hourly_rate == 12.5


def test_staff_ack_payload_also_redacts_sensitive_fields():
    """Portal acknowledge must not return a fuller SiteResponse than list sites."""
    staff = SimpleNamespace(role="staff", role_row=SimpleNamespace(slug="staff"))
    # Simulate attach_instruction_ack stamping acknowledged=True on a full site.
    stamped = _site(instructions_acknowledged=True, staff_hourly_rate=14.0)
    out = redact_sites_for_portal(staff, [stamped])[0]
    assert out.instructions_acknowledged is True
    assert out.staff_hourly_rate is None
    assert out.contact_email is None
    assert out.default_hourly_rate is None
