"""Incident / Accident submission rules, signatures, PDFs and submit notifications.

Runs against a real in-memory SQLite built from the ORM metadata, so the service code,
column mappings and response models are exercised end to end (no mocks of the code
under test). Only FCM delivery and the permission lookup are patched.
"""

from __future__ import annotations

import base64
import struct
import zlib
from datetime import date
from unittest.mock import patch

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.models import AppNotification, Base, Company, Guard, Site, User
from app.schemas import (
    AccidentReportCreate,
    AccidentReportUpdate,
    IncidentCreate,
    IncidentUpdate,
)
from app.services import accident_service, incident_service, report_notify_service
from app.services.report_validation import (
    MSG_ACTION,
    MSG_CHECKED_BY,
    MSG_REVIEWER_SIG,
    MSG_STAFF_SIG,
)


def _png(color: int = 0) -> str:
    """A real, decodable 2x2 PNG as a data URL (what the signature pad produces)."""

    def chunk(tag: bytes, data: bytes) -> bytes:
        body = tag + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    raw = b"".join(b"\x00" + bytes([color, color, color]) * 2 for _ in range(2))
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", 2, 2, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"IEND", b"")
    )
    return "data:image/png;base64," + base64.b64encode(png).decode()


STAFF_SIG = _png(10)
REVIEWER_SIG = _png(200)


@pytest.fixture()
def world():
    engine = create_engine(
        "sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(engine)
    db = sessionmaker(bind=engine)()

    admin = User(email="admin@x.test", full_name="Ada Admin", password_hash="x", role="admin", is_active=True)
    db.add(admin)
    db.flush()
    company = Company(name="Acme Security", admin_id=admin.id, account_status="active")
    db.add(company)
    db.flush()
    admin.company_id = company.id

    guard = Guard(company_id=company.id, full_name="Sam Staff", email="sam@x.test")
    db.add(guard)
    db.flush()
    staff = User(
        email="sam@x.test", full_name="Sam Staff", password_hash="x", role="staff",
        company_id=company.id, guard_id=guard.id, is_active=True,
    )
    controller = User(
        email="ctl@x.test", full_name="Cleo Controller", password_hash="x", role="controller",
        company_id=company.id, is_active=True,
    )
    blocked_controller = User(
        email="ctl2@x.test", full_name="Barred Controller", password_hash="x", role="controller",
        company_id=company.id, is_active=True,
    )
    other_staff = User(
        email="other@x.test", full_name="Other Staff", password_hash="x", role="staff",
        company_id=company.id, is_active=True,
    )
    site = Site(company_id=company.id, name="Gate A")
    db.add_all([staff, controller, blocked_controller, other_staff, site])
    db.commit()
    yield {
        "db": db, "company": company, "admin": admin, "staff": staff, "controller": controller,
        "blocked": blocked_controller, "other_staff": other_staff, "site": site,
    }
    db.close()


def _incident_body(**over) -> IncidentCreate:
    base = dict(
        notes="Guest found smoking in room 12.",
        category="smoking",
        action_taken="Guest warned and room ventilated.",
        checked_by="Rita Reviewer",
        signature_data=STAFF_SIG,
        reviewer_signature_data=REVIEWER_SIG,
    )
    base.update(over)
    return IncidentCreate(**base)


# --- mandatory fields ------------------------------------------------------------------


def test_incident_rejects_every_missing_mandatory_field_with_clear_messages(world):
    db, staff, site = world["db"], world["staff"], world["site"]
    with pytest.raises(HTTPException) as exc:
        incident_service.create_incident(
            db, staff, IncidentCreate(notes="Something happened", site_id=site.id)
        )
    assert exc.value.status_code == 422
    detail = exc.value.detail
    assert MSG_ACTION in detail
    assert MSG_CHECKED_BY in detail
    assert MSG_REVIEWER_SIG in detail
    assert MSG_STAFF_SIG in detail


@pytest.mark.parametrize(
    "field,message",
    [
        ("action_taken", MSG_ACTION),
        ("checked_by", MSG_CHECKED_BY),
        ("reviewer_signature_data", MSG_REVIEWER_SIG),
        ("signature_data", MSG_STAFF_SIG),
    ],
)
def test_incident_blocks_when_any_single_field_is_missing(world, field, message):
    db, staff = world["db"], world["staff"]
    body = _incident_body(**{field: "   "})
    with pytest.raises(HTTPException) as exc:
        incident_service.create_incident(db, staff, body)
    assert exc.value.status_code == 422
    assert exc.value.detail == message  # only the one thing that is missing is reported


def test_incident_with_everything_is_saved_and_returns_both_signatures(world):
    db, staff, site = world["db"], world["staff"], world["site"]
    out = incident_service.create_incident(db, staff, _incident_body())
    assert out.action_taken == "Guest warned and room ventilated."
    assert out.checked_by == "Rita Reviewer"
    assert out.signature_data.startswith("data:image/png;base64,")
    assert out.reviewer_signature_data.startswith("data:image/png;base64,")
    # The two signatures are stored separately and not swapped.
    assert out.signature_data != out.reviewer_signature_data
    assert out.reported_by_user_id == staff.id


def test_non_image_signature_is_rejected(world):
    db, staff = world["db"], world["staff"]
    with pytest.raises(HTTPException) as exc:
        incident_service.create_incident(db, staff, _incident_body(signature_data="data:text/plain;base64,aGk="))
    assert exc.value.status_code == 422


def test_rejected_incident_creates_no_row_and_removes_uploaded_photos(world, tmp_path):
    db, staff = world["db"], world["staff"]
    photo = tmp_path / "evidence.avif"
    photo.write_bytes(b"photo")
    with pytest.raises(HTTPException):
        incident_service.create_incident(
            db, staff, _incident_body(reviewer_signature_data=None),
            attachment_paths=[(str(photo), "image/avif")],
        )
    from app.models import Incident

    assert db.query(Incident).count() == 0
    assert not photo.exists()


def test_accident_rejects_missing_fields_and_saves_complete_report(world):
    db, staff = world["db"], world["staff"]
    base = dict(report_date=date(2026, 12, 14), supervisor_name="Sam Staff")
    with pytest.raises(HTTPException) as exc:
        accident_service.create_report(db, staff, AccidentReportCreate(**base))
    for msg in (MSG_ACTION, MSG_CHECKED_BY, MSG_REVIEWER_SIG, MSG_STAFF_SIG):
        assert msg in exc.value.detail

    out = accident_service.create_report(
        db,
        staff,
        AccidentReportCreate(
            **base,
            action_taken="First aid given; ambulance called.",
            checked_by="Rita Reviewer",
            signature_data=STAFF_SIG,
            reviewer_signature_data=REVIEWER_SIG,
        ),
    )
    assert out.action_taken == "First aid given; ambulance called."
    assert out.reviewer_signature_data.startswith("data:image/png")
    assert out.signature_data.startswith("data:image/png")


# --- edit: no duplication, no data loss, same validation --------------------------------


def test_incident_edit_changes_only_what_was_sent_and_never_duplicates(world):
    db, staff, admin, site = world["db"], world["staff"], world["admin"], world["site"]
    created = incident_service.create_incident(db, staff, _incident_body())

    out = incident_service.update_incident(
        db, admin, created.id, IncidentUpdate(action_taken="Guest warned, room ventilated, manager told.")
    )
    assert out.action_taken == "Guest warned, room ventilated, manager told."
    # Everything not sent is preserved exactly.
    assert out.notes == created.notes
    assert out.checked_by == created.checked_by
    assert out.signature_data == created.signature_data
    assert out.reviewer_signature_data == created.reviewer_signature_data

    # Re-sending the same edit is idempotent: no row is added, text is not appended twice.
    again = incident_service.update_incident(
        db, admin, created.id, IncidentUpdate(action_taken="Guest warned, room ventilated, manager told.")
    )
    assert again.action_taken == out.action_taken
    from app.models import Incident

    assert db.query(Incident).count() == 1


def test_incident_edit_cannot_strip_a_mandatory_field(world):
    db, staff, admin, site = world["db"], world["staff"], world["admin"], world["site"]
    created = incident_service.create_incident(db, staff, _incident_body())
    with pytest.raises(HTTPException) as exc:
        incident_service.update_incident(db, admin, created.id, IncidentUpdate(action_taken=""))
    assert exc.value.detail == MSG_ACTION
    with pytest.raises(HTTPException) as exc:
        incident_service.update_incident(db, admin, created.id, IncidentUpdate(reviewer_signature_data=""))
    assert exc.value.detail == MSG_REVIEWER_SIG
    # Nothing was changed by the rejected edits.
    assert incident_service.get_incident(db, admin, created.id).action_taken == created.action_taken


def test_status_only_change_is_not_blocked_on_legacy_reports(world):
    """Reports filed before these fields existed can still be moved through review."""
    db, admin, site = world["db"], world["admin"], world["site"]
    from app.models import Incident
    from datetime import datetime, timezone

    legacy = Incident(
        company_id=world["company"].id, site_id=site.id, reported_by_user_id=world["staff"].id,
        notes="Old incident", category="other", occurred_at=datetime.now(timezone.utc), status="open",
    )
    db.add(legacy)
    db.commit()
    out = incident_service.update_incident(db, admin, legacy.id, IncidentUpdate(status="reviewing"))
    assert out.status == "reviewing"
    # …but editing its content is a re-submission and must be complete.
    with pytest.raises(HTTPException):
        incident_service.update_incident(db, admin, legacy.id, IncidentUpdate(notes="Edited text"))


def test_accident_edit_preserves_existing_and_validates_merged_record(world):
    db, staff, admin = world["db"], world["staff"], world["admin"]
    created = accident_service.create_report(
        db,
        staff,
        AccidentReportCreate(
            report_date=date(2026, 12, 14),
            supervisor_name="Sam Staff",
            comments="Slipped on wet floor.",
            action_taken="First aid given.",
            checked_by="Rita Reviewer",
            signature_data=STAFF_SIG,
            reviewer_signature_data=REVIEWER_SIG,
        ),
    )
    out = accident_service.update_report(
        db, admin, created.id, AccidentReportUpdate(comments="Slipped on wet floor. Sign placed.")
    )
    assert out.comments == "Slipped on wet floor. Sign placed."
    assert out.action_taken == "First aid given."
    assert out.reviewer_signature_data == created.reviewer_signature_data
    from app.models import AccidentReport

    assert db.query(AccidentReport).count() == 1

    with pytest.raises(HTTPException) as exc:
        accident_service.update_report(db, admin, created.id, AccidentReportUpdate(checked_by=" "))
    assert exc.value.detail == MSG_CHECKED_BY


# --- PDFs -------------------------------------------------------------------------------


def test_incident_pdf_contains_details_action_checked_by_and_both_signatures(world):
    db, staff, site = world["db"], world["staff"], world["site"]
    created = incident_service.create_incident(db, staff, _incident_body())
    from app.models import Incident
    from app.services import incident_pdf

    row = db.query(Incident).filter(Incident.id == created.id).first()
    pdf = incident_pdf.render_incident_pdf(
        row, world["company"], site_name="Gate A", reported_by_name="Sam Staff"
    )
    assert pdf.startswith(b"%PDF")
    # The page banner already embeds its own images, so compare against the same report
    # with the signatures removed: each signature adds exactly one image.
    row.signature_data = None
    row.reviewer_signature_data = None
    unsigned = incident_pdf.render_incident_pdf(
        row, world["company"], site_name="Gate A", reported_by_name="Sam Staff"
    )
    assert pdf.count(b"/Subtype /Image") - unsigned.count(b"/Subtype /Image") == 2
    db.rollback()


def test_incident_pdf_without_signatures_still_renders(world):
    from datetime import datetime, timezone

    from app.models import Incident
    from app.services import incident_pdf

    legacy = Incident(
        id=7, company_id=world["company"].id, reported_by_user_id=1, notes="x" * 6000,
        occurred_at=datetime.now(timezone.utc), status="open",
    )
    legacy.attachments = []
    pdf = incident_pdf.render_incident_pdf(legacy, world["company"])
    assert pdf.startswith(b"%PDF")
    # A very long narrative flows onto more than one page.
    assert pdf.count(b"/Type /Page\n") >= 2


def test_accident_pdf_embeds_both_signatures(world):
    db, staff = world["db"], world["staff"]
    created = accident_service.create_report(
        db,
        staff,
        AccidentReportCreate(
            report_date=date(2026, 12, 14),
            supervisor_name="Sam Staff",
            action_taken="First aid given.",
            checked_by="Rita Reviewer",
            signature_data=STAFF_SIG,
            reviewer_signature_data=REVIEWER_SIG,
        ),
    )
    from app.models import AccidentReport
    from app.services import accident_pdf

    row = db.query(AccidentReport).filter(AccidentReport.id == created.id).first()
    pdf = accident_pdf.render_accident_pdf(row, world["company"], site_name="Gate A")
    assert pdf.startswith(b"%PDF")
    row.signature_data = None
    row.reviewer_signature_data = None
    unsigned = accident_pdf.render_accident_pdf(row, world["company"], site_name="Gate A")
    assert pdf.count(b"/Subtype /Image") - unsigned.count(b"/Subtype /Image") == 2
    db.rollback()


# --- notifications ---------------------------------------------------------------------


def _allow_all_except(blocked_ids):
    def fake(db, user, code):
        return user.id not in blocked_ids

    return fake


@patch("app.services.fcm_push_service.notify_after_app_notification")
def test_incident_submit_notifies_authorised_admin_and_controller_only(mock_fcm, world):
    db = world["db"]
    staff, site = world["staff"], world["site"]
    with patch("app.rbac.user_has_permission_db", _allow_all_except({world["blocked"].id})):
        out = incident_service.create_incident(db, staff, _incident_body())

    rows = db.query(AppNotification).filter(AppNotification.entity_id == out.id).all()
    recipients = {r.user_id for r in rows}
    # Admin (company owner) and the authorised controller — nobody else.
    assert recipients == {world["admin"].id, world["controller"].id}
    assert world["staff"].id not in recipients  # the submitter
    assert world["other_staff"].id not in recipients  # other staff never hear about it
    assert world["blocked"].id not in recipients  # controller without incidents.view
    assert all(r.kind == "incident_submitted" and r.entity_type == "incident" for r in rows)
    assert mock_fcm.call_count == 2
    sent = mock_fcm.call_args.kwargs
    assert sent["entity_type"] == "incident" and sent["entity_id"] == out.id


@patch("app.services.fcm_push_service.notify_after_app_notification")
def test_notification_is_not_duplicated_for_the_same_report(mock_fcm, world):
    db, staff, site = world["db"], world["staff"], world["site"]
    from app.models import Incident

    with patch("app.rbac.user_has_permission_db", _allow_all_except({world["blocked"].id})):
        out = incident_service.create_incident(db, staff, _incident_body())
        first = db.query(AppNotification).count()
        inc = db.query(Incident).filter(Incident.id == out.id).first()
        # Retried hook / repeated trigger for the same report.
        report_notify_service.notify_incident_submitted(
            db, company=world["company"], incident=inc, submitter=staff
        )
        # An edit never re-notifies either.
        incident_service.update_incident(
            db, world["admin"], out.id, IncidentUpdate(action_taken="Updated action.")
        )
    assert db.query(AppNotification).count() == first == 2
    assert mock_fcm.call_count == 2


@patch("app.services.fcm_push_service.notify_after_app_notification")
def test_occurrence_submit_notifies_with_occurrence_permission(mock_fcm, world):
    db, staff, site = world["db"], world["staff"], world["site"]
    from app.models import OccurrenceSheet

    sheet = OccurrenceSheet(
        company_id=world["company"].id, site_id=site.id, created_by_user_id=staff.id,
        sheet_date=date(2026, 12, 14), status="open",
    )
    db.add(sheet)
    db.commit()

    seen_codes: list[str] = []

    def fake(db_, user, code):
        seen_codes.append(code)
        return True

    with patch("app.rbac.user_has_permission_db", fake):
        n = report_notify_service.notify_occurrence_submitted(
            db, company=world["company"], sheet=sheet, submitter=staff
        )
    # fake() grants everyone, so all three Admin/Controller users are told (staff are not).
    assert n == 3
    assert set(seen_codes) == {"occurrence_sheets.view"}
    kinds = {r.kind for r in db.query(AppNotification).all()}
    assert kinds == {"occurrence_submitted"}


@patch("app.services.fcm_push_service.notify_after_app_notification", side_effect=RuntimeError("fcm down"))
def test_push_failure_never_fails_the_report(mock_fcm, world):
    db, staff, site = world["db"], world["staff"], world["site"]
    with patch("app.rbac.user_has_permission_db", _allow_all_except(set())):
        out = incident_service.create_incident(db, staff, _incident_body())
    assert out.id is not None  # the incident was saved despite FCM raising
