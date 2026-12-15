"""Daily Occurrences Sheet — the shift log a guard fills in through the day.

A sheet is edited as one document: the header plus its numbered lines are saved
together, and a write that includes ``entries`` replaces the whole line set. That
matches how the paper sheet works and avoids per-row endpoints for something that is
only ever read and written as a page.

Two-stage workflow
------------------
1. The staff member completes the sheet, signs, and submits it for the manager
   (``open`` -> ``reported``). Submission enforces the content rules and alerts once.
   Submitting does NOT lock the report: the staff member who filed it can keep adding,
   correcting and re-signing until the manager has signed it off.
2. The manager (there is no separate manager role: this happens through a Staff account)
   opens the submitted report, enters Checked By and signs (``reported`` -> ``reviewed``)
   through :func:`review_sheet`. That stage only adds the reviewer's fields. From then on
   the report is final and locked.

Every change keeps the state it replaces in ``occurrence_sheet_revisions``, and the
manager signs a specific ``revision`` so a late edit can never slip under a signature.
"""

from __future__ import annotations

import json
import re
from datetime import date, datetime, timezone
from typing import Optional

from fastapi import HTTPException
from sqlalchemy import func, or_
from sqlalchemy.orm import Session, joinedload

from app.models import Guard, OccurrenceEntry, OccurrenceSheet, OccurrenceSheetRevision, Site, User
from app.schemas import (
    OccurrenceEntryIn,
    OccurrenceReviewRequest,
    OccurrenceSheetCreate,
    OccurrenceSheetResponse,
    OccurrenceSheetUpdate,
)
from app.services import audit_service
from app.services.company_service import get_company_by_user_id
from app.services.signature_service import normalize_signature_data
from app.services.report_validation import (
    MSG_OCC_ALREADY_REVIEWED,
    MSG_OCC_CHANGED_SINCE_OPENED,
    MSG_OCC_INFORMED_TIME,
    MSG_OCC_NOT_SUBMITTED,
    assert_occurrence_reviewable,
    assert_occurrence_submittable,
)
from app.services.portal_access import (
    filter_sites_for_user,
    is_client_portal_user,
    is_staff_portal_user,
    pinned_site_ids,
)
from app.services.recycle_bin import archive as _bin_archive

STATUSES = ("open", "reported", "reviewed", "closed")
LEGACY_STATUS_MAP = {"submitted": "reported"}
MAX_ENTRIES = 60

# Statuses at which the officer's submission is on record.
SUBMITTED_STATUSES = ("reported", "reviewed", "closed")
# Once reviewed the report is final: its content can no longer be rewritten. Until then
# (draft or submitted-for-manager) the staff member who filed it can keep editing.
FINAL_STATUSES = ("reviewed", "closed")
_TIME_RE = re.compile(r"^([01]?\d|2[0-3]):[0-5]\d$")
_PARTIES = ("manager", "company", "client")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _is_blank_line(item) -> bool:
    """An untouched row on screen: nothing typed and nothing ticked."""
    informed_any = bool(
        getattr(item, "informed_manager", False)
        or getattr(item, "informed_company", False)
        or getattr(item, "informed_client", False)
    )
    return not informed_any and not any(
        (getattr(item, f) or "").strip()
        for f in ("start_time", "finish_time", "occurrence", "action_taken")
    )


def _clean_time(value: Optional[str], label: str) -> Optional[str]:
    t = (value or "").strip()
    if not t:
        return None
    if not _TIME_RE.match(t):
        raise HTTPException(status_code=422, detail=f"{label} must be a time as HH:MM")
    h, m = t.split(":")
    return f"{int(h):02d}:{m}"


def _clean_lines(entries, *, previous: Optional[list] = None) -> list[OccurrenceEntryIn]:
    """The lines worth keeping, normalised.

    Blank rows are dropped. Each "informed" time is validated as HH:MM, and a time whose
    box is unticked is discarded: an unticked party is neither required nor stored.

    A ticked party must carry a time. On update, if the client re-sends a ticked party
    without a time (a buggy or partial payload), the time already stored on that line is
    kept so previously entered notification details are never wiped by an unrelated edit.
    """
    prev_times: dict[tuple[int, str], Optional[str]] = {}
    for idx, row in enumerate(previous or []):
        serial = getattr(row, "serial_no", None) or (idx + 1)
        for who in _PARTIES:
            if getattr(row, f"informed_{who}", False):
                prev_times[(int(serial), who)] = getattr(row, f"informed_{who}_time", None)

    out: list[OccurrenceEntryIn] = []
    for idx, item in enumerate(entries or []):
        if _is_blank_line(item):
            continue
        if hasattr(item, "model_dump"):
            data = item.model_dump()
        else:  # a stored OccurrenceEntry row
            data = {f: getattr(item, f, None) for f in OccurrenceEntryIn.model_fields if f != "serial_no"}
        serial = data.get("serial_no") or (idx + 1)
        for who in _PARTIES:
            ticked = bool(data.get(f"informed_{who}"))
            data[f"informed_{who}"] = ticked
            if not ticked:
                data[f"informed_{who}_time"] = None
                continue
            raw = data.get(f"informed_{who}_time")
            if not (raw or "").strip():
                raw = prev_times.get((int(serial), who))
            cleaned = _clean_time(raw, f"Informed to {who.title()} time")
            if not cleaned:
                raise HTTPException(status_code=422, detail=MSG_OCC_INFORMED_TIME)
            data[f"informed_{who}_time"] = cleaned
        out.append(OccurrenceEntryIn(**data))
    return out


def _normalize_status(value: Optional[str]) -> str:
    raw = (value or "open").strip().lower()
    return LEGACY_STATUS_MAP.get(raw, raw)


def _reference(db: Session, company_id: int, when: date) -> str:
    prefix = f"DOS-{when.year}-"
    count = (
        db.query(func.count(OccurrenceSheet.id))
        .filter(OccurrenceSheet.company_id == company_id, OccurrenceSheet.reference.like(f"{prefix}%"))
        .scalar()
        or 0
    )
    seq = count + 1
    ref = f"{prefix}{seq:04d}"
    while (
        db.query(OccurrenceSheet.id)
        .filter(OccurrenceSheet.company_id == company_id, OccurrenceSheet.reference == ref)
        .first()
    ):
        seq += 1
        ref = f"{prefix}{seq:04d}"
    return ref


def _out(row: OccurrenceSheet) -> OccurrenceSheetResponse:
    data = OccurrenceSheetResponse.model_validate(row)
    return data.model_copy(
        update={
            "status": _normalize_status(row.status),
            "site_name": row.site.name if row.site else None,
            "guard_name": row.guard.full_name if row.guard else None,
            "created_by_name": row.created_by.full_name if row.created_by else None,
            "reviewed_by_name": row.reviewed_by.full_name if row.reviewed_by else None,
            "entry_count": len(row.entries or []),
        }
    )


def _scope(db: Session, user: User, q, *, writing: bool = False):
    if is_staff_portal_user(user):
        # A guard sees the sheets they filed, not the site's whole history. The one
        # exception: a report submitted for the manager is visible company-wide to Staff
        # accounts, because the manager reviews it through their own Staff login. Seeing it
        # never lets them edit it; only the staff member who filed it can.
        if writing:
            return q.filter(OccurrenceSheet.created_by_user_id == user.id)
        return q.filter(
            or_(
                OccurrenceSheet.created_by_user_id == user.id,
                OccurrenceSheet.status.in_(("reported", "submitted")),
                # ...and the one they signed off stays readable (view and PDF) afterwards.
                OccurrenceSheet.reviewed_by_user_id == user.id,
            )
        )
    if is_client_portal_user(user):
        allowed = {
            r[0]
            for r in filter_sites_for_user(
                db, user, db.query(Site.id).filter(Site.company_id == user.company_id)
            ).all()
        }
        return q.filter(OccurrenceSheet.site_id.in_(allowed or {0}))
    return q


def _resolve_site(db: Session, user: User, company_id: int, site_id: Optional[int]):
    if site_id is None:
        return None
    site = db.query(Site).filter(Site.id == site_id, Site.company_id == company_id).first()
    if not site:
        raise HTTPException(status_code=404, detail="Site not found")
    if is_client_portal_user(user):
        if user.client_id and site.client_id != user.client_id:
            raise HTTPException(status_code=403, detail="Site not assigned to your client")
        pinned = pinned_site_ids(db, user)
        if pinned is not None and site.id not in pinned:
            raise HTTPException(status_code=403, detail="Site not assigned to your login")
    return site


def _replace_entries(db: Session, sheet: OccurrenceSheet, entries: list[OccurrenceEntryIn]) -> None:
    lines = _clean_lines(entries, previous=list(sheet.entries or []))
    if len(lines) > MAX_ENTRIES:
        raise HTTPException(status_code=422, detail=f"A sheet holds at most {MAX_ENTRIES} lines")
    for old in list(sheet.entries or []):
        db.delete(old)
    sheet.entries = []
    db.flush()
    for serial, item in enumerate(lines, start=1):
        db.add(
            OccurrenceEntry(
                sheet_id=sheet.id,
                serial_no=serial,
                start_time=item.start_time,
                finish_time=item.finish_time,
                occurrence=item.occurrence,
                action_taken=item.action_taken,
                informed_manager=item.informed_manager,
                informed_company=item.informed_company,
                informed_client=item.informed_client,
                informed_manager_time=item.informed_manager_time,
                informed_company_time=item.informed_company_time,
                informed_client_time=item.informed_client_time,
            )
        )


def _base(db: Session, company_id: int):
    return (
        db.query(OccurrenceSheet)
        .options(
            joinedload(OccurrenceSheet.site),
            joinedload(OccurrenceSheet.guard),
            joinedload(OccurrenceSheet.created_by),
            joinedload(OccurrenceSheet.reviewed_by),
            joinedload(OccurrenceSheet.entries),
        )
        .filter(OccurrenceSheet.company_id == company_id)
    )


def create_sheet(db: Session, user: User, data: OccurrenceSheetCreate) -> OccurrenceSheetResponse:
    company = get_company_by_user_id(db, user.id)
    site = _resolve_site(db, user, company.id, data.site_id)
    guard_id = data.guard_id
    if is_staff_portal_user(user) and user.guard_id:
        guard_id = user.guard_id
    if guard_id is not None:
        if not db.query(Guard.id).filter(Guard.id == guard_id, Guard.company_id == company.id).first():
            raise HTTPException(status_code=404, detail="Employee not found")

    payload = data.model_dump(exclude={"entries", "site_id", "guard_id", "submit"})
    payload["signature_data"] = normalize_signature_data(payload.get("signature_data"))
    lines = _clean_lines(data.entries)
    if data.submit:
        assert_occurrence_submittable(entries=lines, signature_data=payload["signature_data"])
    sheet = OccurrenceSheet(
        company_id=company.id,
        site_id=site.id if site else None,
        client_id=site.client_id if site else None,
        guard_id=guard_id,
        created_by_user_id=user.id,
        reference=_reference(db, company.id, data.sheet_date),
        status="reported" if data.submit else "open",
        submitted_at=_now() if data.submit else None,
        **payload,
    )
    db.add(sheet)
    db.flush()
    _replace_entries(db, sheet, lines)
    db.commit()
    db.refresh(sheet)
    if data.submit:
        _announce_submission(db, company, sheet, user)
    return get_sheet(db, user, sheet.id)


def _announce_submission(db: Session, company, sheet: OccurrenceSheet, user: User) -> None:
    """Tell the reviewers a sheet is ready. After the commit, so a notification problem
    can never undo or fail the sheet; report_notify_service dedupes per sheet."""
    from app.services import report_notify_service

    report_notify_service.notify_occurrence_submitted(db, company=company, sheet=sheet, submitter=user)


def list_sheets(
    db: Session,
    user: User,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    site_id: Optional[int] = None,
    status: Optional[str] = None,
) -> list[OccurrenceSheetResponse]:
    company = get_company_by_user_id(db, user.id)
    q = _scope(db, user, _base(db, company.id))
    if site_id:
        q = q.filter(OccurrenceSheet.site_id == site_id)
    if status:
        wanted = _normalize_status(status)
        if wanted == "reported":
            q = q.filter(OccurrenceSheet.status.in_(("reported", "submitted")))
        else:
            q = q.filter(OccurrenceSheet.status == wanted)
    if start_date:
        q = q.filter(OccurrenceSheet.sheet_date >= start_date)
    if end_date:
        q = q.filter(OccurrenceSheet.sheet_date <= end_date)
    rows = q.order_by(OccurrenceSheet.sheet_date.desc(), OccurrenceSheet.id.desc()).limit(500).all()
    # Signature images are large and the list never shows them; the detail call returns them.
    return [
        _out(r).model_copy(update={"signature_data": None, "reviewer_signature_data": None})
        for r in rows
    ]


def get_sheet(db: Session, user: User, sheet_id: int) -> OccurrenceSheetResponse:
    company = get_company_by_user_id(db, user.id)
    row = _scope(db, user, _base(db, company.id).filter(OccurrenceSheet.id == sheet_id)).first()
    if not row:
        raise HTTPException(status_code=404, detail="Occurrence sheet not found")
    return _out(row)


_SNAPSHOT_HEADER = (
    "reference", "sheet_date", "site_id", "guard_id", "officer_names", "shift_start", "shift_end",
    "signature_name", "status", "checked_by", "revision",
)


def _snapshot(row: OccurrenceSheet, *, with_signature: bool) -> dict:
    """The sheet as it stands, for the history. Signature images are kept only when the
    change is about to replace one, so history stays small but nothing is ever lost."""
    snap: dict = {}
    for key in _SNAPSHOT_HEADER:
        value = getattr(row, key, None)
        snap[key] = value.isoformat() if hasattr(value, "isoformat") else value
    snap["entries"] = [
        {
            f: getattr(e, f, None)
            for f in OccurrenceEntryIn.model_fields
        }
        for e in (row.entries or [])
    ]
    snap["has_staff_signature"] = bool((row.signature_data or "").strip())
    snap["has_reviewer_signature"] = bool((row.reviewer_signature_data or "").strip())
    if with_signature:
        snap["signature_data"] = row.signature_data
    return snap


def _record(db: Session, row: OccurrenceSheet, action: str, user: User, *, with_signature: bool = False) -> None:
    db.add(
        OccurrenceSheetRevision(
            sheet_id=row.id,
            company_id=row.company_id,
            revision=row.revision or 1,
            action=action,
            user_id=user.id,
            snapshot_json=json.dumps(_snapshot(row, with_signature=with_signature), default=str),
        )
    )


def list_history(db: Session, user: User, sheet_id: int) -> list[dict]:
    """The earlier states of a sheet, newest first. Same visibility as the sheet itself."""
    company = get_company_by_user_id(db, user.id)
    if not _scope(db, user, _base(db, company.id).filter(OccurrenceSheet.id == sheet_id)).first():
        raise HTTPException(status_code=404, detail="Occurrence sheet not found")
    rows = (
        db.query(OccurrenceSheetRevision)
        .options(joinedload(OccurrenceSheetRevision.user))
        .filter(OccurrenceSheetRevision.sheet_id == sheet_id, OccurrenceSheetRevision.company_id == company.id)
        .order_by(OccurrenceSheetRevision.id.desc())
        .all()
    )
    out = []
    for r in rows:
        snap = json.loads(r.snapshot_json or "{}")
        snap.pop("signature_data", None)  # images stay in the database, not the API
        out.append(
            {
                "id": r.id,
                "revision": r.revision,
                "action": r.action,
                "user_id": r.user_id,
                "user_name": r.user.full_name if r.user else None,
                "created_at": r.created_at,
                "snapshot": snap,
            }
        )
    return out


def _row_for_write(db: Session, user: User, company_id: int, sheet_id: int, *, writing: bool = True) -> OccurrenceSheet:
    q = (
        db.query(OccurrenceSheet)
        .options(joinedload(OccurrenceSheet.entries), joinedload(OccurrenceSheet.reviewed_by))
        .filter(OccurrenceSheet.id == sheet_id, OccurrenceSheet.company_id == company_id)
    )
    row = _scope(db, user, q, writing=writing).first()
    if not row:
        raise HTTPException(status_code=404, detail="Occurrence sheet not found")
    return row


def update_sheet(
    db: Session, user: User, sheet_id: int, data: OccurrenceSheetUpdate
) -> OccurrenceSheetResponse:
    company = get_company_by_user_id(db, user.id)
    row = _row_for_write(db, user, company.id, sheet_id)
    payload = data.model_dump(exclude_unset=True)
    if "signature_data" in payload:
        payload["signature_data"] = normalize_signature_data(payload.get("signature_data"))
    entries = payload.pop("entries", None)
    if entries is not None:
        entries = [OccurrenceEntryIn(**e) for e in entries]
    prev_status = _normalize_status(row.status)
    staff = is_staff_portal_user(user)

    content_keys = set(payload) - {"status"}
    if entries is not None:
        content_keys.add("entries")

    if content_keys:
        if prev_status in FINAL_STATUSES:
            raise HTTPException(
                status_code=409, detail="This report has been reviewed and can no longer be edited."
            )
        # Submitting for the manager does not lock the report: the staff member keeps
        # editing (and may re-sign) right up until the manager has signed it off.

    new_status = prev_status
    if "status" in payload:
        new_status = _normalize_status(payload["status"])
        if new_status not in STATUSES:
            raise HTTPException(status_code=422, detail=f"status must be one of {', '.join(STATUSES)}")
        if is_client_portal_user(user):
            raise HTTPException(status_code=403, detail="Insufficient permissions to change status")
        if staff and new_status != prev_status and not (prev_status == "open" and new_status == "reported"):
            # A guard may only submit their own sheet; every other status is management's.
            raise HTTPException(status_code=403, detail="Insufficient permissions to change status")
        if new_status == "reviewed" and prev_status != "reviewed":
            if not ((row.checked_by or "").strip() and (row.reviewer_signature_data or "").strip()):
                raise HTTPException(
                    status_code=422,
                    detail="Use the review step: Checked By and the reviewer's signature are required.",
                )

    if "site_id" in payload:
        site = _resolve_site(db, user, company.id, payload["site_id"])
        row.client_id = site.client_id if site else None

    submitting = new_status == "reported" and prev_status == "open"
    if submitting or (content_keys and prev_status != "open"):
        # A submission, or an edit to one already submitted, must leave a complete report:
        # fields absent from the PATCH keep their stored value.
        merged_lines = _clean_lines(entries, previous=list(row.entries or [])) if entries is not None else _clean_lines(row.entries)
        merged_sig = payload["signature_data"] if "signature_data" in payload else row.signature_data
        assert_occurrence_submittable(entries=merged_lines, signature_data=merged_sig)
    elif entries is not None:
        _clean_lines(entries, previous=list(row.entries or []))  # validates HH:MM; keeps prior informed times if omitted

    if content_keys:
        # Keep what this edit is about to replace, so nothing entered earlier can be lost
        # (the stored signature image too, when it is the thing being replaced).
        replacing_signature = "signature_data" in payload and payload["signature_data"] != row.signature_data
        _record(db, row, "edited", user, with_signature=replacing_signature)
        row.revision = (row.revision or 1) + 1
    for key, value in payload.items():
        if key == "status":
            continue
        setattr(row, key, value.strip() if isinstance(value, str) else value)
    if entries is not None:
        _replace_entries(db, row, entries)

    if new_status != prev_status:
        row.status = new_status
        if submitting:
            row.submitted_at = _now()
        elif new_status == "open":
            # Sent back for amendment: the report must be signed off afresh.
            row.submitted_at = None
            row.reviewed_at = None
            row.reviewed_by_user_id = None
            row.checked_by = None
            row.reviewer_signature_data = None
        elif new_status == "reviewed" and row.reviewed_at is None:
            row.reviewed_at = _now()
            row.reviewed_by_user_id = user.id
        audit_service.log_action(
            db,
            company_id=company.id,
            user_id=user.id,
            action="status_change",
            entity_type="occurrence_sheet",
            entity_id=row.id,
            meta={"from": prev_status, "to": new_status, "reference": row.reference},
        )
    elif row.status != new_status:
        row.status = new_status
    db.commit()
    if submitting:
        _announce_submission(db, company, row, user)
    return get_sheet(db, user, sheet_id)


def review_sheet(
    db: Session, user: User, sheet_id: int, data: OccurrenceReviewRequest
) -> OccurrenceSheetResponse:
    """Stage two: record Checked By and the reviewer's signature on a submitted sheet.

    Only those fields (and the review audit trail) are written — the officer's lines and
    signature are left exactly as submitted. A sheet is reviewed once; a repeat attempt is
    refused rather than overwriting the first reviewer.
    """
    company = get_company_by_user_id(db, user.id)
    # Staff accounts can open a report submitted for the manager (that is how the manager
    # reviews it); anything they could not see is a 404, and tenants never mix.
    row = _row_for_write(db, user, company.id, sheet_id, writing=False)
    status = _normalize_status(row.status)
    if status in ("reviewed", "closed") and row.reviewed_at is not None:
        raise HTTPException(status_code=409, detail=MSG_OCC_ALREADY_REVIEWED)
    if status != "reported":
        raise HTTPException(status_code=409, detail=MSG_OCC_NOT_SUBMITTED)
    if data.revision is not None and data.revision != (row.revision or 1):
        raise HTTPException(status_code=409, detail=MSG_OCC_CHANGED_SINCE_OPENED)
    signature = normalize_signature_data(data.reviewer_signature_data)
    checked_by = (data.checked_by or "").strip()
    assert_occurrence_reviewable(checked_by=checked_by, reviewer_signature_data=signature)
    # Keep the exact state that was signed off.
    _record(db, row, "reviewed", user)

    row.checked_by = checked_by
    row.reviewer_signature_data = signature
    row.reviewed_at = _now()
    row.reviewed_by_user_id = user.id
    row.status = "reviewed"
    audit_service.log_action(
        db,
        company_id=company.id,
        user_id=user.id,
        action="review",
        entity_type="occurrence_sheet",
        entity_id=row.id,
        meta={"from": status, "to": "reviewed", "reference": row.reference, "checked_by": checked_by},
    )
    db.commit()
    return get_sheet(db, user, sheet_id)


def delete_sheet(db: Session, user: User, sheet_id: int) -> None:
    company = get_company_by_user_id(db, user.id)
    row = _row_for_write(db, user, company.id, sheet_id)
    _bin_archive(row, user.id)
    db.commit()
