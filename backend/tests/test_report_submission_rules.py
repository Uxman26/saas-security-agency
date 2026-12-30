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

from app.models import Assignment, AppNotification, Base, Company, Guard, Site, User
from app.schemas import (
    AccidentReportCreate,
    AccidentReportUpdate,
    IncidentCreate,
    IncidentUpdate,
    ReportReviewRequest,
)
from app.services import accident_service, incident_service, report_notify_service
from app.services.report_validation import (
    MSG_ACTION,
    MSG_CHECKED_BY,
    MSG_EMERGENCY_INFORMED_TIME,
    MSG_REVIEWER_SIG,
    MSG_SITE,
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
    db.flush()
    # Staff can only file against a site they are rostered to.
    db.add(Assignment(guard_id=guard.id, site_id=site.id, date=date(2026, 12, 14)))
    db.commit()
    yield {
        "db": db, "company": company, "admin": admin, "staff": staff, "controller": controller,
        "blocked": blocked_controller, "other_staff": other_staff, "site": site,
    }
    db.close()


def _incident_body(**over) -> IncidentCreate:
    """A stage-one submission (the first Site created by the fixture has id 1)."""
    base = dict(
        notes="Guest found smoking in room 12.",
        category="smoking",
        site_id=1,
        action_taken="Guest warned and room ventilated.",
        signature_data=STAFF_SIG,
        submit=True,
    )
    base.update(over)
    return IncidentCreate(**base)


def _review_body(**over) -> ReportReviewRequest:
    base = dict(checked_by="Rita Reviewer, Duty Manager", reviewer_signature_data=REVIEWER_SIG)
    base.update(over)
    return ReportReviewRequest(**base)


def _reviewed_incident(world):
    """A staff-submitted incident that the (admin) manager has signed off."""
    db = world["db"]
    created = incident_service.create_incident(db, world["staff"], _incident_body())
    return incident_service.review_incident(db, world["admin"], created.id, _review_body())


# --- stage one: staff submission ---------------------------------------------------------


def test_incident_submit_rejects_every_missing_stage_one_field_but_not_reviewer_fields(world):
    db, staff = world["db"], world["staff"]
    with pytest.raises(HTTPException) as exc:
        incident_service.create_incident(
            db, staff, IncidentCreate(notes="Something happened", submit=True)
        )
    assert exc.value.status_code == 422
    detail = exc.value.detail
    assert MSG_SITE in detail
    assert MSG_ACTION in detail
    assert MSG_STAFF_SIG in detail
    # Checked By and the reviewer's signature belong to the manager's review stage.
    assert MSG_CHECKED_BY not in detail
    assert MSG_REVIEWER_SIG not in detail


def test_incident_draft_saves_incomplete_and_stays_open_without_notifying(world):
    db, staff = world["db"], world["staff"]
    with patch("app.services.report_notify_service.notify_incident_submitted") as notify:
        out = incident_service.create_incident(
            db, staff, IncidentCreate(notes="Half written", submit=False)
        )
    assert out.status == "open"
    assert out.submitted_at is None
    notify.assert_not_called()


@pytest.mark.parametrize(
    "field,value,message",
    [
        ("action_taken", "   ", MSG_ACTION),
        ("signature_data", "   ", MSG_STAFF_SIG),
        ("site_id", None, MSG_SITE),
    ],
)
def test_incident_submit_blocks_when_any_single_field_is_missing(world, field, value, message):
    db, staff = world["db"], world["staff"]
    body = _incident_body(**{field: value})
    with pytest.raises(HTTPException) as exc:
        incident_service.create_incident(db, staff, body)
    assert exc.value.status_code == 422
    assert exc.value.detail == message  # only the one thing that is missing is reported


def test_incident_submit_requires_a_time_for_each_informed_emergency_service(world):
    db, staff = world["db"], world["staff"]
    with pytest.raises(HTTPException) as exc:
        incident_service.create_incident(db, staff, _incident_body(police_called=True))
    assert exc.value.detail == MSG_EMERGENCY_INFORMED_TIME
    out = incident_service.create_incident(
        db, staff, _incident_body(police_called=True, police_time_informed="14:05")
    )
    assert out.police_time_informed == "14:05"


def test_staff_submission_is_pending_and_carries_only_the_staff_signature(world):
    db, staff = world["db"], world["staff"]
    out = incident_service.create_incident(db, staff, _incident_body())
    assert out.status == "reported"
    assert out.submitted_at is not None
    assert out.action_taken == "Guest warned and room ventilated."
    assert out.signature_data.startswith("data:image/png;base64,")
    assert out.checked_by is None
    assert out.reviewer_signature_data is None
    assert out.reviewed_at is None
    assert out.reported_by_user_id == staff.id


def test_reviewer_fields_sent_with_a_submission_are_ignored(world):
    db, staff = world["db"], world["staff"]
    out = incident_service.create_incident(
        db, staff, _incident_body(checked_by="Sneaky", reviewer_signature_data=REVIEWER_SIG)
    )
    assert out.status == "reported"
    assert out.checked_by is None and out.reviewer_signature_data is None


# --- stage two: manager review -------------------------------------------------------------


def test_review_adds_checked_by_and_reviewer_signature_and_locks_the_report(world):
    db, staff, admin = world["db"], world["staff"], world["admin"]
    created = incident_service.create_incident(db, staff, _incident_body())
    out = incident_service.review_incident(db, admin, created.id, _review_body())
    assert out.status == "reviewed"
    assert out.checked_by == "Rita Reviewer, Duty Manager"
    assert out.reviewer_signature_data.startswith("data:image/png;base64,")
    assert out.reviewed_at is not None and out.reviewed_by_user_id == admin.id
    assert out.reviewed_by_name == "Ada Admin"
    # The staff submission is untouched and the two signatures are not swapped.
    assert out.signature_data == created.signature_data
    assert out.signature_data != out.reviewer_signature_data
    assert out.action_taken == created.action_taken and out.notes == created.notes

    # Locked: nobody can rewrite the content any more, and it cannot be reviewed twice.
    with pytest.raises(HTTPException) as exc:
        incident_service.update_incident(db, admin, created.id, IncidentUpdate(notes="Rewritten"))
    assert exc.value.status_code == 409
    with pytest.raises(HTTPException) as exc:
        incident_service.update_incident(db, staff, created.id, IncidentUpdate(action_taken="Changed"))
    assert exc.value.status_code == 409
    with pytest.raises(HTTPException) as exc:
        incident_service.review_incident(db, admin, created.id, _review_body(checked_by="Someone else"))
    assert exc.value.status_code == 409
    assert incident_service.get_incident(db, admin, created.id).checked_by == "Rita Reviewer, Duty Manager"


def test_review_needs_checked_by_and_signature(world):
    db, staff, admin = world["db"], world["staff"], world["admin"]
    created = incident_service.create_incident(db, staff, _incident_body())
    with pytest.raises(HTTPException) as exc:
        incident_service.review_incident(db, admin, created.id, ReportReviewRequest())
    assert exc.value.status_code == 422
    assert MSG_CHECKED_BY in exc.value.detail and MSG_REVIEWER_SIG in exc.value.detail
    with pytest.raises(HTTPException) as exc:
        incident_service.review_incident(db, admin, created.id, _review_body(checked_by=" "))
    assert exc.value.detail == MSG_CHECKED_BY
    with pytest.raises(HTTPException) as exc:
        incident_service.review_incident(db, admin, created.id, _review_body(reviewer_signature_data=""))
    assert exc.value.detail == MSG_REVIEWER_SIG
    assert incident_service.get_incident(db, admin, created.id).status == "reported"


def test_a_draft_cannot_be_reviewed(world):
    db, staff, admin = world["db"], world["staff"], world["admin"]
    draft = incident_service.create_incident(db, staff, IncidentCreate(notes="Draft", submit=False))
    with pytest.raises(HTTPException) as exc:
        incident_service.review_incident(db, admin, draft.id, _review_body())
    assert exc.value.status_code == 409


def test_staff_can_edit_and_then_submit_their_own_draft(world):
    db, staff = world["db"], world["staff"]
    draft = incident_service.create_incident(
        db, staff, IncidentCreate(notes="Draft", site_id=1, submit=False)
    )
    # Submitting an incomplete draft is refused and leaves it a draft.
    with pytest.raises(HTTPException) as exc:
        incident_service.update_incident(db, staff, draft.id, IncidentUpdate(submit=True))
    assert MSG_ACTION in exc.value.detail and MSG_STAFF_SIG in exc.value.detail
    assert incident_service.get_incident(db, staff, draft.id).status == "open"

    out = incident_service.update_incident(
        db, staff, draft.id,
        IncidentUpdate(action_taken="Dealt with.", signature_data=STAFF_SIG, submit=True),
    )
    assert out.status == "reported" and out.submitted_at is not None

    # Still editable by the author while it awaits the manager.
    out = incident_service.update_incident(db, staff, draft.id, IncidentUpdate(action_taken="Dealt with, logged."))
    assert out.action_taken == "Dealt with, logged." and out.status == "reported"


def test_staff_cannot_set_their_own_status_beyond_submit(world):
    db, staff = world["db"], world["staff"]
    created = incident_service.create_incident(db, staff, _incident_body())
    with pytest.raises(HTTPException) as exc:
        incident_service.update_incident(db, staff, created.id, IncidentUpdate(status="closed"))
    assert exc.value.status_code == 403


def test_manager_staff_account_can_open_and_review_but_not_edit_a_pending_report(world):
    db = world["db"]
    created = incident_service.create_incident(db, world["staff"], _incident_body())
    manager = world["other_staff"]

    assert incident_service.get_incident(db, manager, created.id).status == "reported"
    assert created.id in {r.id for r in incident_service.list_incidents(db, manager, status="reported")}
    with pytest.raises(HTTPException) as exc:
        incident_service.update_incident(db, manager, created.id, IncidentUpdate(notes="Hijack"))
    assert exc.value.status_code == 404
    out = incident_service.review_incident(db, manager, created.id, _review_body())
    assert out.status == "reviewed" and out.reviewed_by_user_id == manager.id
    # Stays readable to the person who signed it off.
    assert incident_service.get_incident(db, manager, created.id).status == "reviewed"


def test_other_staff_cannot_see_someone_elses_draft(world):
    db = world["db"]
    draft = incident_service.create_incident(db, world["staff"], IncidentCreate(notes="Private draft"))
    with pytest.raises(HTTPException) as exc:
        incident_service.get_incident(db, world["other_staff"], draft.id)
    assert exc.value.status_code == 404


def test_non_image_signature_is_rejected(world):
    db, staff = world["db"], world["staff"]
    with pytest.raises(HTTPException) as exc:
        incident_service.create_incident(db, staff, _incident_body(signature_data="data:text/plain;base64,aGk="))
    assert exc.value.status_code == 422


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
            db, staff, _incident_body(signature_data=None),
            attachment_paths=[(str(photo), "image/avif")],
        )
    from app.models import Incident

    assert db.query(Incident).count() == 0
    assert not photo.exists()


def _accident_body(**over) -> AccidentReportCreate:
    base = dict(
        report_date=date(2026, 12, 14),
        supervisor_name="Sam Staff",
        site_id=1,
        comments="Slipped on wet floor.",
        action_taken="First aid given.",
        signature_data=STAFF_SIG,
        submit=True,
    )
    base.update(over)
    return AccidentReportCreate(**base)


def test_accident_submit_rejects_missing_stage_one_fields_and_saves_pending_report(world):
    db, staff = world["db"], world["staff"]
    with pytest.raises(HTTPException) as exc:
        accident_service.create_report(
            db, staff, AccidentReportCreate(report_date=date(2026, 12, 14), supervisor_name="Sam", submit=True)
        )
    for msg in (MSG_SITE, MSG_ACTION, MSG_STAFF_SIG):
        assert msg in exc.value.detail
    assert MSG_CHECKED_BY not in exc.value.detail and MSG_REVIEWER_SIG not in exc.value.detail

    with pytest.raises(HTTPException) as exc:
        accident_service.create_report(db, staff, _accident_body(police_informed=True))
    assert exc.value.detail == MSG_EMERGENCY_INFORMED_TIME

    out = accident_service.create_report(db, staff, _accident_body(checked_by="Sneaky"))
    assert out.status == "reported" and out.submitted_at is not None
    assert out.action_taken == "First aid given."
    assert out.signature_data.startswith("data:image/png")
    assert out.checked_by is None and out.reviewer_signature_data is None


def test_accident_draft_saves_incomplete_and_stays_open(world):
    db, staff = world["db"], world["staff"]
    out = accident_service.create_report(
        db, staff, AccidentReportCreate(report_date=date(2026, 12, 14), supervisor_name="Sam")
    )
    assert out.status == "open" and out.submitted_at is None


def test_accident_review_locks_the_report(world):
    db, staff, admin = world["db"], world["staff"], world["admin"]
    created = accident_service.create_report(db, staff, _accident_body())
    with pytest.raises(HTTPException) as exc:
        accident_service.review_report(db, admin, created.id, ReportReviewRequest())
    assert MSG_CHECKED_BY in exc.value.detail and MSG_REVIEWER_SIG in exc.value.detail

    out = accident_service.review_report(db, admin, created.id, _review_body())
    assert out.status == "reviewed"
    assert out.checked_by == "Rita Reviewer, Duty Manager"
    assert out.reviewer_signature_data.startswith("data:image/png")
    assert out.signature_data == created.signature_data  # staff signature untouched
    assert out.reviewed_by_name == "Ada Admin" and out.reviewed_at is not None

    with pytest.raises(HTTPException) as exc:
        accident_service.update_report(db, admin, created.id, AccidentReportUpdate(comments="Rewritten"))
    assert exc.value.status_code == 409
    with pytest.raises(HTTPException) as exc:
        accident_service.review_report(db, admin, created.id, _review_body())
    assert exc.value.status_code == 409


def test_accident_staff_submit_own_draft_and_manager_staff_can_review(world):
    db, staff, manager = world["db"], world["staff"], world["other_staff"]
    draft = accident_service.create_report(
        db, staff, AccidentReportCreate(report_date=date(2026, 12, 14), supervisor_name="Sam", site_id=1)
    )
    with pytest.raises(HTTPException):  # other staff cannot see a draft
        accident_service.get_report(db, manager, draft.id)
    with pytest.raises(HTTPException) as exc:
        accident_service.review_report(db, manager, draft.id, _review_body())
    assert exc.value.status_code == 404

    out = accident_service.update_report(
        db, staff, draft.id,
        AccidentReportUpdate(action_taken="First aid.", signature_data=STAFF_SIG, submit=True),
    )
    assert out.status == "reported"
    # Now visible to the manager's Staff login, who can review but not edit.
    assert accident_service.get_report(db, manager, draft.id).status == "reported"
    with pytest.raises(HTTPException) as exc:
        accident_service.update_report(db, manager, draft.id, AccidentReportUpdate(comments="Hijack"))
    assert exc.value.status_code == 404
    reviewed = accident_service.review_report(db, manager, draft.id, _review_body())
    assert reviewed.status == "reviewed" and reviewed.reviewed_by_user_id == manager.id


# --- edit: no duplication, no data loss, same validation --------------------------------


def test_incident_edit_changes_only_what_was_sent_and_never_duplicates(world):
    db, staff, admin = world["db"], world["staff"], world["admin"]
    created = incident_service.create_incident(db, staff, _incident_body())

    out = incident_service.update_incident(
        db, admin, created.id, IncidentUpdate(action_taken="Guest warned, room ventilated, manager told.")
    )
    assert out.action_taken == "Guest warned, room ventilated, manager told."
    # Everything not sent is preserved exactly.
    assert out.notes == created.notes
    assert out.signature_data == created.signature_data
    assert out.status == "reported"

    # Re-sending the same edit is idempotent: no row is added, text is not appended twice.
    again = incident_service.update_incident(
        db, admin, created.id, IncidentUpdate(action_taken="Guest warned, room ventilated, manager told.")
    )
    assert again.action_taken == out.action_taken
    from app.models import Incident

    assert db.query(Incident).count() == 1


def test_incident_edit_cannot_strip_a_mandatory_field_or_write_review_fields(world):
    db, staff, admin = world["db"], world["staff"], world["admin"]
    created = incident_service.create_incident(db, staff, _incident_body())
    with pytest.raises(HTTPException) as exc:
        incident_service.update_incident(db, admin, created.id, IncidentUpdate(action_taken=""))
    assert exc.value.detail == MSG_ACTION
    with pytest.raises(HTTPException) as exc:
        incident_service.update_incident(db, admin, created.id, IncidentUpdate(site_id=None))
    assert exc.value.detail == MSG_SITE
    # Checked By / the reviewer signature can only be written through the review step.
    out = incident_service.update_incident(
        db, admin, created.id,
        IncidentUpdate(notes="Edited", checked_by="Sneaky", reviewer_signature_data=REVIEWER_SIG),
    )
    assert out.checked_by is None and out.reviewer_signature_data is None
    # Nothing was changed by the rejected edits.
    assert incident_service.get_incident(db, admin, created.id).action_taken == created.action_taken


def test_status_only_change_is_not_blocked_on_legacy_reports(world):
    """Reports filed before these fields existed can still be moved through review."""
    db, admin, site = world["db"], world["admin"], world["site"]
    from app.models import Incident
    from datetime import datetime, timezone

    legacy = Incident(
        company_id=world["company"].id, site_id=site.id, reported_by_user_id=world["staff"].id,
        notes="Old incident", category="other", occurred_at=datetime.now(timezone.utc), status="reported",
    )
    db.add(legacy)
    db.commit()
    out = incident_service.update_incident(db, admin, legacy.id, IncidentUpdate(status="reviewing"))
    assert out.status == "reviewing"
    # …but editing the content of a submitted report must leave it complete.
    with pytest.raises(HTTPException):
        incident_service.update_incident(db, admin, legacy.id, IncidentUpdate(notes="Edited text"))
    # Moving it to reviewed needs the review step.
    with pytest.raises(HTTPException) as exc:
        incident_service.update_incident(db, admin, legacy.id, IncidentUpdate(status="reviewed"))
    assert exc.value.status_code == 422


def test_sending_a_submitted_report_back_to_draft_clears_the_review(world):
    db, admin = world["db"], world["admin"]
    reviewed = _reviewed_incident(world)
    back = incident_service.update_incident(db, admin, reviewed.id, IncidentUpdate(status="open"))
    assert back.status == "open"
    assert back.checked_by is None and back.reviewer_signature_data is None
    assert back.reviewed_at is None and back.submitted_at is None


def test_accident_edit_preserves_existing_and_validates_merged_record(world):
    db, staff, admin = world["db"], world["staff"], world["admin"]
    created = accident_service.create_report(db, staff, _accident_body())
    out = accident_service.update_report(
        db, admin, created.id, AccidentReportUpdate(comments="Slipped on wet floor. Sign placed.")
    )
    assert out.comments == "Slipped on wet floor. Sign placed."
    assert out.action_taken == "First aid given."
    assert out.signature_data == created.signature_data
    from app.models import AccidentReport

    assert db.query(AccidentReport).count() == 1

    with pytest.raises(HTTPException) as exc:
        accident_service.update_report(db, admin, created.id, AccidentReportUpdate(action_taken=" "))
    assert exc.value.detail == MSG_ACTION


# --- PDFs -------------------------------------------------------------------------------


def test_incident_pdf_contains_details_action_checked_by_and_both_signatures(world):
    db, site = world["db"], world["site"]
    created = _reviewed_incident(world)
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
    created = accident_service.create_report(db, staff, _accident_body())
    created = accident_service.review_report(db, world["admin"], created.id, _review_body())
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
