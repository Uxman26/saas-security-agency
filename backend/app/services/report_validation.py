"""Submission rules shared by Incident and Accident reports.

A report may only be submitted once it records the action taken, who checked it, and
both drawn signatures (the reporting staff member's and the reviewer's). The rule lives
here, once, so the mobile app, the web portal and any other API caller are held to the
same standard and receive the same messages.
"""

from __future__ import annotations

from typing import Optional

from fastapi import HTTPException

MSG_ACTION = "Action taken is required."
MSG_CHECKED_BY = "Checked By (reviewer name) is required."
MSG_REVIEWER_SIG = "Reviewer's digital signature is required."
MSG_STAFF_SIG = "Staff digital signature is required."
MSG_SITE = "Select a site to continue."
MSG_EMERGENCY_INFORMED_TIME = (
    "A time is required for every emergency service marked as informed."
)
MSG_NOT_SUBMITTED = "Only a submitted report can be reviewed."
MSG_ALREADY_REVIEWED = "This report has already been reviewed."
MSG_REPORT_LOCKED = "This report has been reviewed and can no longer be edited."


def missing_emergency_informed_times(
    *,
    services: list[tuple[bool, Optional[str]]],
) -> list[str]:
    """Same rule as Daily Occurrence informed parties: a tick needs a time."""
    if any(flag and not (time or "").strip() for flag, time in services):
        return [MSG_EMERGENCY_INFORMED_TIME]
    return []


def missing_report_staff_submission_fields(
    *,
    action_taken: Optional[str],
    signature_data: Optional[str],
    site_id: Optional[int] = None,
    require_site: bool = True,
    emergency_services: Optional[list[tuple[bool, Optional[str]]]] = None,
) -> list[str]:
    """Stage one — staff submit (mirrors Daily Occurrence officer submit)."""
    missing: list[str] = []
    if require_site and site_id is None:
        missing.append(MSG_SITE)
    if not (action_taken or "").strip():
        missing.append(MSG_ACTION)
    if emergency_services is not None:
        missing.extend(missing_emergency_informed_times(services=emergency_services))
    if not (signature_data or "").strip():
        missing.append(MSG_STAFF_SIG)
    return missing


def missing_report_review_fields(
    *,
    checked_by: Optional[str],
    reviewer_signature_data: Optional[str],
) -> list[str]:
    """Stage two — manager name & designation + signature."""
    missing: list[str] = []
    if not (checked_by or "").strip():
        missing.append(MSG_CHECKED_BY)
    if not (reviewer_signature_data or "").strip():
        missing.append(MSG_REVIEWER_SIG)
    return missing


def missing_submission_fields(
    *,
    action_taken: Optional[str],
    checked_by: Optional[str],
    signature_data: Optional[str],
    reviewer_signature_data: Optional[str],
    site_id: Optional[int] = None,
    require_site: bool = False,
    emergency_services: Optional[list[tuple[bool, Optional[str]]]] = None,
) -> list[str]:
    """Full single-shot validation (both stages). Prefer the stage helpers for new flows."""
    missing = missing_report_staff_submission_fields(
        action_taken=action_taken,
        signature_data=signature_data,
        site_id=site_id,
        require_site=require_site,
        emergency_services=emergency_services,
    )
    missing.extend(
        missing_report_review_fields(
            checked_by=checked_by,
            reviewer_signature_data=reviewer_signature_data,
        )
    )
    return missing


def assert_submission_complete(
    *,
    action_taken: Optional[str],
    checked_by: Optional[str],
    signature_data: Optional[str],
    reviewer_signature_data: Optional[str],
    site_id: Optional[int] = None,
    require_site: bool = True,
    emergency_services: Optional[list[tuple[bool, Optional[str]]]] = None,
) -> None:
    """Raise 422 listing everything still missing. Pass already-normalised signatures."""
    missing = missing_submission_fields(
        action_taken=action_taken,
        checked_by=checked_by,
        signature_data=signature_data,
        reviewer_signature_data=reviewer_signature_data,
        site_id=site_id,
        require_site=require_site,
        emergency_services=emergency_services,
    )
    if missing:
        raise HTTPException(status_code=422, detail=" ".join(missing))


def assert_staff_submission_complete(
    *,
    action_taken: Optional[str],
    signature_data: Optional[str],
    site_id: Optional[int] = None,
    emergency_services: Optional[list[tuple[bool, Optional[str]]]] = None,
) -> None:
    missing = missing_report_staff_submission_fields(
        action_taken=action_taken,
        signature_data=signature_data,
        site_id=site_id,
        require_site=True,
        emergency_services=emergency_services,
    )
    if missing:
        raise HTTPException(status_code=422, detail=" ".join(missing))


def assert_report_reviewable(
    *,
    checked_by: Optional[str],
    reviewer_signature_data: Optional[str],
) -> None:
    missing = missing_report_review_fields(
        checked_by=checked_by,
        reviewer_signature_data=reviewer_signature_data,
    )
    if missing:
        raise HTTPException(status_code=422, detail=" ".join(missing))


MSG_OCC_NO_ENTRIES = "Add at least one occurrence entry."
MSG_OCC_ENTRY_TIMES = "Start time and Finish time are required for every occurrence entry."
MSG_OCC_ENTRY_OCCURRENCE = "Occurrence is required for every occurrence entry."
MSG_OCC_ENTRY_ACTION = "Action taken is required for every occurrence entry."
MSG_OCC_INFORMED_TIME = "A time is required for every party marked as informed."
MSG_OCC_NOT_SUBMITTED = "Only a submitted sheet can be reviewed."
MSG_OCC_ALREADY_REVIEWED = "This sheet has already been reviewed."
MSG_OCC_CHANGED_SINCE_OPENED = (
    "This report was changed after you opened it. Open it again and review the latest version before signing."
)


def _get(item, key):
    return item.get(key) if isinstance(item, dict) else getattr(item, key, None)


def missing_occurrence_submission_fields(*, entries, signature_data: Optional[str]) -> list[str]:
    """Stage one — the reporting officer submits the Daily Occurrences Sheet.

    ``entries`` are the lines as they would be stored (objects or dicts). The sheet needs
    at least one line; every line needs Start/Finish times, Occurrence and Action taken,
    and a time for each party ticked as informed; and the officer must have signed.
    """
    lines = list(entries or [])
    missing: list[str] = []
    if not lines:
        missing.append(MSG_OCC_NO_ENTRIES)
    else:
        if any(
            not (_get(e, "start_time") or "").strip()
            or not (_get(e, "finish_time") or "").strip()
            for e in lines
        ):
            missing.append(MSG_OCC_ENTRY_TIMES)
        if any(not (_get(e, "occurrence") or "").strip() for e in lines):
            missing.append(MSG_OCC_ENTRY_OCCURRENCE)
        if any(not (_get(e, "action_taken") or "").strip() for e in lines):
            missing.append(MSG_OCC_ENTRY_ACTION)
        if any(
            _get(e, f"informed_{who}") and not (_get(e, f"informed_{who}_time") or "").strip()
            for e in lines
            for who in ("manager", "company", "client")
        ):
            missing.append(MSG_OCC_INFORMED_TIME)
    if not (signature_data or "").strip():
        missing.append(MSG_STAFF_SIG)
    return missing


def assert_occurrence_submittable(**kwargs) -> None:
    missing = missing_occurrence_submission_fields(**kwargs)
    if missing:
        raise HTTPException(status_code=422, detail=" ".join(missing))


def missing_occurrence_review_fields(
    *, checked_by: Optional[str], reviewer_signature_data: Optional[str]
) -> list[str]:
    """Stage two — the reviewer's name and drawn signature."""
    missing: list[str] = []
    if not (checked_by or "").strip():
        missing.append(MSG_CHECKED_BY)
    if not (reviewer_signature_data or "").strip():
        missing.append(MSG_REVIEWER_SIG)
    return missing


def assert_occurrence_reviewable(**kwargs) -> None:
    missing = missing_occurrence_review_fields(**kwargs)
    if missing:
        raise HTTPException(status_code=422, detail=" ".join(missing))


# Keys that change report content. A PATCH carrying only ``status`` (a controller moving
# the report through review) is not a re-submission and must not be blocked on records
# created before these fields existed.
CONTENT_KEYS = frozenset(
    {
        "notes",
        "category",
        "site_id",
        "police_called",
        "ambulance_called",
        "fire_brigade_called",
        "police_time_informed",
        "ambulance_time_informed",
        "fire_brigade_time_informed",
        "action_taken",
        "checked_by",
        "signature_name",
        "signature_data",
        "reviewer_signature_data",
        "report_date",
        "supervisor_name",
        "guard_id",
        "sia_number",
        "accident_type",
        "accident_time",
        "accident_location",
        "persons_involved",
        "police_informed",
        "police_time_informed",
        "police_time_attended",
        "police_time_left",
        "fire_informed",
        "fire_time_informed",
        "fire_time_attended",
        "fire_time_left",
        "ambulance_informed",
        "ambulance_time_informed",
        "ambulance_time_attended",
        "ambulance_time_left",
        "comments",
    }
)


def touches_content(payload: dict) -> bool:
    return any(k in CONTENT_KEYS for k in payload)
