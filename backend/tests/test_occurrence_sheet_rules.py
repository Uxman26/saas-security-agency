"""Daily Occurrences Sheet: two-stage workflow, "informed at" times, signatures and PDF.

Real in-memory SQLite built from the ORM metadata, so service code, column mappings and
response models run end to end. Only FCM delivery and the permission lookup are patched.

Workflow under test:
  1. the officer completes the sheet, signs and submits it  (open -> reported)
  2. a reviewer opens it, enters Checked By and signs        (reported -> reviewed)
"""

from __future__ import annotations

import json
from datetime import date
from unittest.mock import patch

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.models import AppNotification, OccurrenceEntry, OccurrenceSheet, OccurrenceSheetRevision
from app.schemas import (
    OccurrenceEntryIn,
    OccurrenceReviewRequest,
    OccurrenceSheetCreate,
    OccurrenceSheetUpdate,
)
from app.services import occurrence_pdf, occurrence_service
from app.services.report_validation import (
    MSG_CHECKED_BY,
    MSG_OCC_ALREADY_REVIEWED,
    MSG_OCC_CHANGED_SINCE_OPENED,
    MSG_OCC_ENTRY_ACTION,
    MSG_OCC_ENTRY_OCCURRENCE,
    MSG_OCC_INFORMED_TIME,
    MSG_OCC_NO_ENTRIES,
    MSG_OCC_NOT_SUBMITTED,
    MSG_REVIEWER_SIG,
    MSG_STAFF_SIG,
)

# Fixtures and helpers shared with the Incident/Accident submission tests.
from test_report_submission_rules import REVIEWER_SIG, STAFF_SIG, _allow_all_except, world  # noqa: F401


def _line(**over) -> OccurrenceEntryIn:
    base = dict(
        start_time="09:00",
        finish_time="09:20",
        occurrence="Fire door found propped open.",
        action_taken="Door closed and tenant reminded.",
    )
    base.update(over)
    return OccurrenceEntryIn(**base)


def _sheet(world, **over) -> OccurrenceSheetCreate:
    base = dict(
        sheet_date=date(2026, 12, 14),
        site_id=world["site"].id,
        officer_names="Sam Staff",
        shift_start="08:00",
        shift_end="20:00",
        signature_data=STAFF_SIG,
        entries=[_line(), _line(start_time="11:00", occurrence="Alarm test", action_taken="Logged")],
        submit=True,
    )
    base.update(over)
    return OccurrenceSheetCreate(**base)


@pytest.fixture(autouse=True)
def _no_push():
    with patch("app.services.fcm_push_service.notify_after_app_notification"), patch(
        "app.rbac.user_has_permission_db", _allow_all_except(set())
    ):
        yield


def _create(world, **over):
    return occurrence_service.create_sheet(world["db"], world["staff"], _sheet(world, **over))


def _review(world, sheet_id, user=None, **over):
    body = dict(checked_by="Rita Reviewer", reviewer_signature_data=REVIEWER_SIG)
    body.update(over)
    return occurrence_service.review_sheet(
        world["db"], user or world["controller"], sheet_id, OccurrenceReviewRequest(**body)
    )


def _detail(exc: pytest.ExceptionInfo) -> str:
    return exc.value.detail


def _notifications(world, sheet_id) -> int:
    return world["db"].query(AppNotification).filter(AppNotification.entity_id == sheet_id).count()


# --- stage one: the officer submits ------------------------------------------------------


def test_a_draft_saves_without_the_submission_rules_and_alerts_nobody(world):
    out = _create(world, submit=False, entries=[_line(action_taken=None)], signature_data=None)
    assert out.status == "open" and out.submitted_at is None
    assert _notifications(world, out.id) == 0


def test_submit_reports_every_missing_item_at_once(world):
    with pytest.raises(HTTPException) as exc:
        _create(world, entries=[], signature_data=None)
    assert exc.value.status_code == 422
    assert MSG_OCC_NO_ENTRIES in _detail(exc) and MSG_STAFF_SIG in _detail(exc)
    assert world["db"].query(OccurrenceSheet).count() == 0  # nothing half-saved


def test_occurrence_text_is_mandatory_on_every_line(world):
    with pytest.raises(HTTPException) as exc:
        _create(world, entries=[_line(), _line(occurrence="   ")])
    assert _detail(exc) == MSG_OCC_ENTRY_OCCURRENCE


def test_action_is_mandatory_on_every_line(world):
    with pytest.raises(HTTPException) as exc:
        _create(world, entries=[_line(), _line(action_taken="")])
    assert _detail(exc) == MSG_OCC_ENTRY_ACTION


def test_the_officers_signature_is_required_to_submit(world):
    with pytest.raises(HTTPException) as exc:
        _create(world, signature_data=None)
    assert _detail(exc) == MSG_STAFF_SIG


def test_untouched_spare_rows_are_ignored_not_rejected(world):
    blank = OccurrenceEntryIn()
    out = _create(world, entries=[_line(), blank, blank])
    assert out.entry_count == 1


def test_a_garbage_signature_is_rejected(world):
    with pytest.raises(HTTPException) as exc:
        _create(world, signature_data="data:image/png;base64,bm90LWFuLWltYWdl")
    assert exc.value.status_code == 422


def test_submitted_sheet_stores_the_officers_signature_against_the_sheet_and_user(world):
    out = _create(world)
    row = world["db"].query(OccurrenceSheet).filter(OccurrenceSheet.id == out.id).one()
    assert out.status == "reported" and row.submitted_at is not None
    assert row.created_by_user_id == world["staff"].id and row.company_id == world["company"].id
    assert row.signature_data.startswith("data:image/png;base64,")
    assert row.reviewer_signature_data is None and row.checked_by is None  # not reviewed yet


# --- informed-at times -------------------------------------------------------------------


def test_ticked_parties_need_a_time_and_unticked_ones_do_not(world):
    with pytest.raises(HTTPException) as exc:
        _create(world, entries=[_line(informed_manager=True, informed_client=True, informed_client_time="10:15")])
    assert _detail(exc) == MSG_OCC_INFORMED_TIME  # manager ticked, no time

    out = _create(
        world,
        entries=[_line(informed_manager=True, informed_manager_time="9:05", informed_client=True, informed_client_time="10:15")],
    )
    e = out.entries[0]
    assert (e.informed_manager, e.informed_manager_time) == (True, "09:05")  # normalised HH:MM
    assert (e.informed_company, e.informed_company_time) == (False, None)  # never ticked
    assert (e.informed_client, e.informed_client_time) == (True, "10:15")


def test_unticking_a_party_drops_its_time(world):
    out = _create(world, submit=False, entries=[_line(informed_company=True, informed_company_time="10:00")])
    assert out.entries[0].informed_company_time == "10:00"
    again = occurrence_service.update_sheet(
        world["db"], world["staff"], out.id,
        OccurrenceSheetUpdate(entries=[_line(informed_company=False, informed_company_time="10:00")]),
    )
    assert again.entries[0].informed_company is False
    assert again.entries[0].informed_company_time is None  # not stored, not required, not shown


@pytest.mark.parametrize("bad", ["25:00", "9", "noon", "10:75"])
def test_an_invalid_time_is_rejected(world, bad):
    with pytest.raises(HTTPException) as exc:
        _create(world, submit=False, entries=[_line(informed_manager=True, informed_manager_time=bad)])
    assert exc.value.status_code == 422


def test_an_update_that_omits_informed_times_keeps_the_ones_already_saved(world):
    """Editing other fields must never wipe Manager/Company/Client times already on the sheet."""
    db, staff = world["db"], world["staff"]
    out = _create(
        world,
        submit=False,
        entries=[_line(
            informed_manager=True, informed_manager_time="09:10",
            informed_company=True, informed_company_time="09:15",
            informed_client=True, informed_client_time="09:20",
        )],
    )
    updated = occurrence_service.update_sheet(
        db, staff, out.id,
        OccurrenceSheetUpdate(entries=[OccurrenceEntryIn(
            occurrence="Fire door found propped open.",
            action_taken="Door closed and tenant reminded.",
            start_time="09:00", finish_time="09:20",
            informed_manager=True, informed_company=True, informed_client=True,
        )], officer_names="Sam Staff"),
    )
    e = updated.entries[0]
    assert (e.informed_manager, e.informed_manager_time) == (True, "09:10")
    assert (e.informed_company, e.informed_company_time) == (True, "09:15")
    assert (e.informed_client, e.informed_client_time) == (True, "09:20")
    assert updated.officer_names == "Sam Staff"


def test_a_new_ticked_party_without_a_time_is_refused_even_on_a_draft(world):
    with pytest.raises(HTTPException) as exc:
        _create(world, submit=False, entries=[_line(informed_manager=True)])
    assert exc.value.status_code == 422 and MSG_OCC_INFORMED_TIME in _detail(exc)



# --- draft -> submit ---------------------------------------------------------------------


def test_submitting_a_draft_validates_signs_and_alerts_reviewers_once(world):
    db, staff = world["db"], world["staff"]
    draft = _create(world, submit=False, signature_data=None)
    with pytest.raises(HTTPException) as exc:
        occurrence_service.update_sheet(db, staff, draft.id, OccurrenceSheetUpdate(status="reported"))
    assert _detail(exc) == MSG_STAFF_SIG
    assert _notifications(world, draft.id) == 0

    out = occurrence_service.update_sheet(
        db, staff, draft.id, OccurrenceSheetUpdate(status="reported", signature_data=STAFF_SIG)
    )
    assert out.status == "reported" and out.submitted_at is not None
    first = _notifications(world, draft.id)
    recipients = {r.user_id for r in db.query(AppNotification).filter(AppNotification.entity_id == draft.id)}
    assert first >= 2 and world["staff"].id not in recipients and world["other_staff"].id not in recipients

    # A repeated submit (double tap / retry) neither duplicates the sheet, re-alerts, nor
    # changes the original submission time.
    again = occurrence_service.update_sheet(db, staff, draft.id, OccurrenceSheetUpdate(status="reported"))
    assert again.submitted_at == out.submitted_at
    assert _notifications(world, draft.id) == first
    assert db.query(OccurrenceSheet).count() == 1


def test_resubmitting_the_same_lines_never_duplicates_them(world):
    db, staff = world["db"], world["staff"]
    out = _create(world, submit=False)
    same = [_line(), _line(start_time="11:00", occurrence="Alarm test", action_taken="Logged")]
    for _ in range(3):
        occurrence_service.update_sheet(db, staff, out.id, OccurrenceSheetUpdate(entries=same))
    assert db.query(OccurrenceEntry).filter(OccurrenceEntry.sheet_id == out.id).count() == 2


def test_adding_a_line_keeps_existing_lines_exactly_once_and_in_order(world):
    db, staff = world["db"], world["staff"]
    out = _create(world, submit=False)
    existing = [OccurrenceEntryIn(**e.model_dump(exclude={"id"})) for e in out.entries]
    occurrence_service.update_sheet(
        db, staff, out.id,
        OccurrenceSheetUpdate(entries=existing + [_line(start_time="14:00", occurrence="Visitor", action_taken="Signed in")]),
    )
    rows = db.query(OccurrenceEntry).filter(OccurrenceEntry.sheet_id == out.id).order_by(OccurrenceEntry.serial_no).all()
    assert [r.occurrence for r in rows] == ["Fire door found propped open.", "Alarm test", "Visitor"]
    assert [r.serial_no for r in rows] == [1, 2, 3]


def test_a_header_only_edit_leaves_the_lines_untouched(world):
    out = _create(world, submit=False)
    before = sorted(e.id for e in out.entries)
    updated = occurrence_service.update_sheet(
        world["db"], world["staff"], out.id, OccurrenceSheetUpdate(officer_names="Sam Staff, Pat Guard")
    )
    assert updated.officer_names == "Sam Staff, Pat Guard"
    assert sorted(e.id for e in updated.entries) == before  # same rows, not re-created


# --- locking & RBAC ----------------------------------------------------------------------


def test_submitting_for_the_manager_does_not_lock_the_report(world):
    """Staff keep adding and correcting after "Submit for Manager", until the manager signs."""
    db, staff = world["db"], world["staff"]
    out = _create(world)
    assert out.status == "reported" and out.revision == 1
    edited = occurrence_service.update_sheet(
        db, staff, out.id,
        OccurrenceSheetUpdate(officer_names="Sam Staff & Pat", entries=[_line(), _line(occurrence="Second look at door 3", action_taken="Locked")]),
    )
    assert edited.status == "reported"  # still awaiting the manager, not sent back to draft
    assert edited.officer_names == "Sam Staff & Pat" and len(edited.entries) == 2
    assert edited.revision == 2
    assert edited.submitted_at == out.submitted_at  # the original submission time is kept
    # Only one sheet, and the lines are not duplicated by editing.
    assert db.query(OccurrenceSheet).count() == 1
    assert db.query(OccurrenceEntry).filter(OccurrenceEntry.sheet_id == out.id).count() == 2


def test_an_edit_after_submitting_must_still_leave_a_complete_report(world):
    out = _create(world)
    with pytest.raises(HTTPException) as exc:
        occurrence_service.update_sheet(
            world["db"], world["staff"], out.id, OccurrenceSheetUpdate(entries=[_line(action_taken="")])
        )
    assert exc.value.status_code == 422 and MSG_OCC_ENTRY_ACTION in _detail(exc)
    assert occurrence_service.get_sheet(world["db"], world["staff"], out.id).entries[0].action_taken


def test_staff_still_cannot_move_a_report_to_any_other_status(world):
    db, staff = world["db"], world["staff"]
    out = _create(world)
    for target in ("reviewed", "closed", "open"):
        with pytest.raises(HTTPException) as exc:
            occurrence_service.update_sheet(db, staff, out.id, OccurrenceSheetUpdate(status=target))
        assert exc.value.status_code == 403
    # Re-sending the current status is a harmless no-op, not a duplicate submission.
    again = occurrence_service.update_sheet(db, staff, out.id, OccurrenceSheetUpdate(status="reported"))
    assert again.status == "reported" and again.revision == 1


def test_staff_can_re_sign_before_the_manager_signs_and_the_old_signature_is_kept(world):
    db, staff = world["db"], world["staff"]
    out = _create(world)
    new_sig = REVIEWER_SIG  # any other valid image
    updated = occurrence_service.update_sheet(db, staff, out.id, OccurrenceSheetUpdate(signature_data=new_sig))
    assert updated.signature_data == new_sig
    kept = (
        db.query(OccurrenceSheetRevision)
        .filter(OccurrenceSheetRevision.sheet_id == out.id, OccurrenceSheetRevision.action == "edited")
        .one()
    )
    assert json.loads(kept.snapshot_json)["signature_data"] == STAFF_SIG  # the replaced image


def test_every_edit_keeps_the_state_it_replaced_and_history_has_no_images(world):
    db, staff = world["db"], world["staff"]
    out = _create(world, entries=[_line(occurrence="First wording")])
    occurrence_service.update_sheet(db, staff, out.id, OccurrenceSheetUpdate(entries=[_line(occurrence="Second wording")]))
    occurrence_service.update_sheet(db, staff, out.id, OccurrenceSheetUpdate(entries=[_line(occurrence="Third wording")]))
    history = occurrence_service.list_history(db, staff, out.id)
    assert [h["revision"] for h in history] == [2, 1]  # newest first; each is the state replaced
    assert history[1]["snapshot"]["entries"][0]["occurrence"] == "First wording"
    assert history[0]["snapshot"]["entries"][0]["occurrence"] == "Second wording"
    assert all("signature_data" not in h["snapshot"] for h in history)
    assert history[0]["user_name"] == staff.full_name
    assert occurrence_service.get_sheet(db, staff, out.id).entries[0].occurrence == "Third wording"


def test_history_is_only_visible_to_those_who_can_see_the_sheet(world):
    out = _create(world, submit=False)
    with pytest.raises(HTTPException) as exc:
        occurrence_service.list_history(world["db"], world["other_staff"], out.id)
    assert exc.value.status_code == 404


def test_a_reviewed_report_is_locked_against_staff_edits(world):
    db, staff = world["db"], world["staff"]
    out = _create(world)
    _review(world, out.id, user=world["other_staff"])
    with pytest.raises(HTTPException) as exc:
        occurrence_service.update_sheet(db, staff, out.id, OccurrenceSheetUpdate(officer_names="Late edit"))
    assert exc.value.status_code == 409
    with pytest.raises(HTTPException) as exc:
        occurrence_service.update_sheet(db, staff, out.id, OccurrenceSheetUpdate(signature_data=REVIEWER_SIG))
    assert exc.value.status_code == 409
    assert occurrence_service.get_sheet(db, staff, out.id).signature_data == STAFF_SIG


def test_the_manager_reviews_through_a_staff_account(world):
    """No separate manager role: another Staff account opens the submitted report and signs."""
    db = world["db"]
    out = _create(world)
    # The manager's staff login can see (but is not the author of) the submitted report...
    assert occurrence_service.get_sheet(db, world["other_staff"], out.id).status == "reported"
    assert [s.id for s in occurrence_service.list_sheets(db, world["other_staff"])] == [out.id]
    done = _review(world, out.id, user=world["other_staff"], checked_by="Pat Manager")
    assert done.status == "reviewed" and done.checked_by == "Pat Manager"
    assert done.reviewed_by_name == "Other Staff"
    assert done.signature_data == STAFF_SIG  # the author's signature is untouched
    assert done.reviewer_signature_data != done.signature_data


def test_the_author_may_also_complete_the_manager_stage_on_their_own_account(world):
    out = _create(world)
    assert _review(world, out.id, user=world["staff"]).status == "reviewed"


def test_a_manager_staff_account_cannot_edit_or_see_drafts_of_others(world):
    db = world["db"]
    draft = _create(world, submit=False)
    with pytest.raises(HTTPException) as exc:
        occurrence_service.get_sheet(db, world["other_staff"], draft.id)
    assert exc.value.status_code == 404
    assert occurrence_service.list_sheets(db, world["other_staff"]) == []
    submitted = _create(world)
    with pytest.raises(HTTPException) as exc:  # visible for review, but not editable
        occurrence_service.update_sheet(db, world["other_staff"], submitted.id, OccurrenceSheetUpdate(officer_names="X"))
    assert exc.value.status_code == 404
    with pytest.raises(HTTPException) as exc:
        occurrence_service.delete_sheet(db, world["other_staff"], submitted.id)
    assert exc.value.status_code == 404


def test_the_review_signs_a_specific_revision(world):
    db, staff = world["db"], world["staff"]
    out = _create(world)
    occurrence_service.update_sheet(db, staff, out.id, OccurrenceSheetUpdate(officer_names="Edited after the manager opened it"))
    with pytest.raises(HTTPException) as exc:  # the manager opened revision 1
        _review(world, out.id, user=world["other_staff"], revision=out.revision)
    assert exc.value.status_code == 409 and _detail(exc) == MSG_OCC_CHANGED_SINCE_OPENED
    row = _row(world, out.id)
    assert row.status == "reported" and row.checked_by is None
    ok = _review(world, out.id, user=world["other_staff"], revision=2)
    assert ok.status == "reviewed"


def test_a_tenant_cannot_review_another_tenants_report(world):
    from app.models import Company, User

    db = world["db"]
    out = _create(world)
    admin2 = User(email="a2@x.test", full_name="Other Admin", password_hash="x", role="admin", is_active=True)
    db.add(admin2)
    db.flush()
    co2 = Company(name="Rival Ltd", admin_id=admin2.id, account_status="active")
    db.add(co2)
    db.flush()
    admin2.company_id = co2.id
    stranger = User(email="s2@x.test", full_name="Stranger", password_hash="x", role="staff", company_id=co2.id, is_active=True)
    db.add(stranger)
    db.commit()
    with pytest.raises(HTTPException) as exc:
        _review(world, out.id, user=stranger)
    assert exc.value.status_code == 404
    assert occurrence_service.list_sheets(db, stranger) == []


def test_staff_cannot_read_or_edit_another_staff_members_sheet(world):
    db = world["db"]
    out = _create(world, submit=False)
    with pytest.raises(HTTPException) as exc:
        occurrence_service.get_sheet(db, world["other_staff"], out.id)
    assert exc.value.status_code == 404
    with pytest.raises(HTTPException) as exc:
        occurrence_service.update_sheet(db, world["other_staff"], out.id, OccurrenceSheetUpdate(officer_names="X"))
    assert exc.value.status_code == 404


# --- stage two: the reviewer ---------------------------------------------------------------


def test_review_adds_checked_by_and_signature_without_touching_the_submission(world):
    db = world["db"]
    out = _create(world, entries=[_line(informed_manager=True, informed_manager_time="09:10")])
    before_lines = sorted(e.id for e in out.entries)
    before_sig = out.signature_data
    before_submitted = out.submitted_at

    done = _review(world, out.id)
    assert done.status == "reviewed" and done.checked_by == "Rita Reviewer"
    assert done.reviewed_by_name == world["controller"].full_name and done.reviewed_at is not None
    assert done.reviewer_signature_data.startswith("data:image/png;base64,")
    # The original submission is preserved exactly.
    assert sorted(e.id for e in done.entries) == before_lines
    assert done.signature_data == before_sig and done.submitted_at == before_submitted
    assert done.signature_data != done.reviewer_signature_data
    assert done.entries[0].informed_manager_time == "09:10"
    assert db.query(OccurrenceSheet).count() == 1


def test_review_requires_name_and_signature(world):
    out = _create(world)
    with pytest.raises(HTTPException) as exc:
        _review(world, out.id, checked_by="   ")
    assert _detail(exc) == MSG_CHECKED_BY
    with pytest.raises(HTTPException) as exc:
        occurrence_service.review_sheet(
            world["db"], world["controller"], out.id,
            OccurrenceReviewRequest(checked_by="Rita", reviewer_signature_data="data:image/png;base64,bm90LWFuLWltYWdl"),
        )
    assert exc.value.status_code == 422
    row = world["db"].query(OccurrenceSheet).filter(OccurrenceSheet.id == out.id).one()
    assert row.status == "reported" and row.checked_by is None


def test_a_draft_cannot_be_reviewed(world):
    out = _create(world, submit=False)
    with pytest.raises(HTTPException) as exc:
        _review(world, out.id)
    assert exc.value.status_code == 409 and _detail(exc) == MSG_OCC_NOT_SUBMITTED


def test_a_second_review_is_refused_and_does_not_overwrite_the_first(world):
    out = _create(world)
    _review(world, out.id)
    with pytest.raises(HTTPException) as exc:
        _review(world, out.id, user=world["admin"], checked_by="Someone Else")
    assert exc.value.status_code == 409 and _detail(exc) == MSG_OCC_ALREADY_REVIEWED
    row = world["db"].query(OccurrenceSheet).filter(OccurrenceSheet.id == out.id).one()
    assert row.checked_by == "Rita Reviewer"


def test_a_reviewed_report_is_final(world):
    db = world["db"]
    out = _create(world)
    _review(world, out.id)
    with pytest.raises(HTTPException) as exc:
        occurrence_service.update_sheet(db, world["admin"], out.id, OccurrenceSheetUpdate(officer_names="Late edit"))
    assert exc.value.status_code == 409
    # It can still be closed.
    assert occurrence_service.update_sheet(db, world["admin"], out.id, OccurrenceSheetUpdate(status="closed")).status == "closed"


def test_status_cannot_be_set_to_reviewed_without_the_review_step(world):
    out = _create(world)
    with pytest.raises(HTTPException) as exc:
        occurrence_service.update_sheet(world["db"], world["admin"], out.id, OccurrenceSheetUpdate(status="reviewed"))
    assert exc.value.status_code == 422


def test_sending_a_report_back_to_open_clears_the_review_so_it_is_signed_off_afresh(world):
    db = world["db"]
    out = _create(world)
    _review(world, out.id)
    back = occurrence_service.update_sheet(db, world["admin"], out.id, OccurrenceSheetUpdate(status="open"))
    assert back.status == "open" and back.checked_by is None and back.reviewer_signature_data is None
    assert back.reviewed_at is None and back.submitted_at is None


def test_the_list_omits_signature_images_but_the_detail_has_both(world):
    out = _create(world)
    _review(world, out.id)
    listed = occurrence_service.list_sheets(world["db"], world["admin"])
    assert listed[0].signature_data is None and listed[0].reviewer_signature_data is None
    full = occurrence_service.get_sheet(world["db"], world["admin"], out.id)
    assert full.signature_data and full.reviewer_signature_data


# --- legacy sheets -------------------------------------------------------------------------


def test_a_sheet_filed_before_the_workflow_can_still_be_closed(world):
    db, controller = world["db"], world["controller"]
    legacy = OccurrenceSheet(
        company_id=world["company"].id, site_id=world["site"].id, created_by_user_id=world["staff"].id,
        sheet_date=date(2026, 1, 5), status="reported", reference="DOS-2026-0099",
    )
    db.add(legacy)
    db.commit()
    assert occurrence_service.update_sheet(db, controller, legacy.id, OccurrenceSheetUpdate(status="closed")).status == "closed"


# --- PDF -------------------------------------------------------------------------------------


def _row(world, out_id):
    world["db"].expire_all()
    return world["db"].query(OccurrenceSheet).filter(OccurrenceSheet.id == out_id).one()


def test_pdf_shows_both_signatures_checked_by_and_the_dates(world):
    out = _create(world)
    _review(world, out.id)
    row = _row(world, out.id)
    signed = occurrence_pdf.render_occurrence_pdf(row, world["company"], site_name="Gate A")
    assert signed.startswith(b"%PDF")

    row.signature_data = None
    row.reviewer_signature_data = None
    unsigned = occurrence_pdf.render_occurrence_pdf(row, world["company"], site_name="Gate A")
    assert signed.count(b"/Subtype /Image") - unsigned.count(b"/Subtype /Image") == 2
    world["db"].rollback()


def test_pdf_before_review_has_only_the_officers_signature(world):
    out = _create(world)
    row = _row(world, out.id)
    pdf = occurrence_pdf.render_occurrence_pdf(row, world["company"], site_name="Gate A")
    row.signature_data = None
    bare = occurrence_pdf.render_occurrence_pdf(row, world["company"], site_name="Gate A")
    assert pdf.count(b"/Subtype /Image") - bare.count(b"/Subtype /Image") == 1
    world["db"].rollback()


def test_informed_times_are_part_of_the_pdf_actions_cell(world):
    out = _create(
        world,
        entries=[_line(informed_manager=True, informed_manager_time="09:10", informed_client=True, informed_client_time="09:40")],
    )
    entry = _row(world, out.id).entries[0]
    assert occurrence_pdf._informed_text(entry) == "Informed: Manager 09:10 · Client 09:40"
    assert occurrence_pdf._informed_text(OccurrenceEntryIn()) == ""  # nothing ticked, nothing shown


def test_pdf_with_many_lines_paginates_and_ends_with_the_authorisation(world):
    many = [_line(start_time=f"{h:02d}:00", occurrence=f"Patrol {h}", action_taken="All clear") for h in range(0, 24)] * 2
    out = _create(world, entries=many)
    _review(world, out.id)
    pdf = occurrence_pdf.render_occurrence_pdf(_row(world, out.id), world["company"], site_name="Gate A")
    pages = pdf.count(b"/Type /Page\n") + pdf.count(b"/Type /Page ") + pdf.count(b"/Type /Page/")
    assert pdf.startswith(b"%PDF") and pages >= 2
    assert pdf.count(b"/Subtype /Image") >= 2
    world["db"].rollback()


def test_blank_form_still_renders(world):
    assert occurrence_pdf.render_occurrence_pdf(None, world["company"], blank=True).startswith(b"%PDF")


def test_shift_label_treats_an_overnight_shift_as_night():
    assert occurrence_pdf._shift_label("19:00", "07:00") == "NIGHT SHIFT"
    assert occurrence_pdf._shift_label("08:00", "20:00") == "MORNING SHIFT"
    assert occurrence_pdf._shift_label("", "") == ""


# --- notifications ---------------------------------------------------------------------------


def test_review_and_edits_do_not_alert_a_second_time(world):
    out = _create(world)
    first = _notifications(world, out.id)
    assert first >= 2
    _review(world, out.id)
    occurrence_service.update_sheet(world["db"], world["admin"], out.id, OccurrenceSheetUpdate(status="closed"))
    assert _notifications(world, out.id) == first


# --- HTTP: the real routes, with the real permission dependency ---------------------------------


def _client(world, user):
    # Override the dependency objects the router and RBAC actually hold. Other test modules
    # reload app modules, so importing them afresh here can yield different function objects.
    from app import rbac
    from app.routers import occurrence_sheets

    app = FastAPI()
    app.include_router(occurrence_sheets.router)
    app.dependency_overrides[occurrence_sheets.get_db] = lambda: world["db"]
    app.dependency_overrides[rbac.get_current_user] = lambda: user
    return TestClient(app)


def _body(**over):
    body = {
        "sheet_date": "2026-12-14",
        "signature_data": STAFF_SIG,
        "submit": True,
        "entries": [
            {
                "start_time": "09:00", "finish_time": "09:30", "occurrence": "Noise complaint",
                "action_taken": "Spoke to guest", "informed_manager": True, "informed_manager_time": "09:10",
            }
        ],
    }
    body.update(over)
    return body


def test_http_full_workflow_staff_submit_then_reviewer_signs_then_both_see_the_pdf(world):
    with patch("app.services.plan_enforcement.enforce_module_entitlement"):
        staff = _client(world, world["staff"])
        reviewer = _client(world, world["controller"])

        made = staff.post("/occurrence-sheets", json=_body())
        assert made.status_code == 201, made.text
        sheet = made.json()
        assert sheet["status"] == "reported" and sheet["entries"][0]["informed_manager_time"] == "09:10"

        # Still editable after Submit for Manager (over HTTP, same status, revision bumped).
        edited = staff.patch(f"/occurrence-sheets/{sheet['id']}", json={"officer_names": "Sam Staff and Pat"})
        assert edited.status_code == 200, edited.text
        assert edited.json()["status"] == "reported" and edited.json()["revision"] == 2
        history = staff.get(f"/occurrence-sheets/{sheet['id']}/history")
        assert history.status_code == 200 and history.json()[0]["revision"] == 1
        assert "signature_data" not in history.json()[0]["snapshot"]

        # A stale review (manager opened revision 1) is refused with 409.
        stale = reviewer.post(f"/occurrence-sheets/{sheet['id']}/review",
                              json={"checked_by": "Rita", "reviewer_signature_data": REVIEWER_SIG, "revision": 1})
        assert stale.status_code == 409

        # Missing pieces are rejected with clear messages.
        bad = reviewer.post(f"/occurrence-sheets/{sheet['id']}/review", json={"checked_by": "Rita"})
        assert bad.status_code == 422

        ok = reviewer.post(f"/occurrence-sheets/{sheet['id']}/review",
                           json={"checked_by": "Rita Reviewer", "reviewer_signature_data": REVIEWER_SIG})
        assert ok.status_code == 200, ok.text
        final = ok.json()
        assert final["status"] == "reviewed" and final["checked_by"] == "Rita Reviewer"
        assert final["signature_data"] == sheet["signature_data"]  # officer's signature preserved

        # Once signed off, the author is locked out over HTTP too.
        locked = staff.patch(f"/occurrence-sheets/{sheet['id']}", json={"officer_names": "Too late"})
        assert locked.status_code == 409

        for client in (staff, reviewer):  # the officer and the reviewer both get the final PDF
            pdf = client.get(f"/occurrence-sheets/{sheet['id']}/pdf")
            assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")
            assert pdf.content.count(b"/Subtype /Image") >= 2


def test_pdf_signature_boxes_carry_date_and_time_in_the_users_timezone():
    from datetime import datetime, timezone

    from app.services import occurrence_pdf, timezone_service

    instant = datetime(2026, 12, 14, 16, 5, tzinfo=timezone.utc)
    _, token = timezone_service.begin_request("Asia/Karachi")
    try:
        assert occurrence_pdf._zone_datetime(instant) == "14 Dec 2026 21:05"
    finally:
        timezone_service.end_request(token)
    assert occurrence_pdf._zone_datetime(None) == ""
