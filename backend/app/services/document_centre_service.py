"""Document Centre ("Documents & Forms").

One store for the four document types — Readable, Fillable, Read & Sign, Fillable & Sign —
filed under one of four categories (site, employee, client, company). The same rows are
shown in the Centre itself and inside the Company page, each site, each client and each
staff profile, so a document is uploaded once and appears wherever it belongs.

Lifecycle of a document:   draft → published → archived
Lifecycle of a submission: viewed → draft → (acknowledged | completed | signed | submitted)
                           submitted → approved | returned;  returned → submitted again
An approved submission, or a completed one that needs no approval, is locked.
"""

from __future__ import annotations

import base64
import json
import os
import secrets
from datetime import date, datetime, timedelta, timezone
from io import BytesIO
from typing import Any, Iterable, List, Optional

from fastapi import HTTPException, UploadFile
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.services.timezone_service import today_in_zone as _today_in_zone
from app.models import (
    Assignment,
    CentreDocument,
    CentreDocumentAssignment,
    CentreDocumentSubmission,
    CentreDocumentVersion,
    Client,
    Company,
    Guard,
    Site,
    User,
)
from app.services.audit_service import log_action
from app.services.company_service import get_company_by_user_id
from app.services.guard_document_service import (
    PREVIEWABLE_MIMES,
    _as_stored_file,
    _read_files,
    mime_for_filename,
)
from app.services.signature_service import normalize_signature_data
from app.storage_paths import DOCUMENTS_DIR, ensure_upload_dirs, resolve_storage_path

DOC_TYPES = ("readable", "fillable", "read_sign", "fill_sign")
CATEGORIES = ("site", "employee", "client", "company")
FIELD_TYPES = ("text", "textarea", "number", "date", "time", "select", "radio", "checkbox", "checkboxes", "file", "heading")
TARGET_KINDS = ("all", "role", "site", "guard")

# A submission in one of these states is finished; no further edits by the signer.
DONE_STATES = frozenset({"acknowledged", "completed", "signed", "approved"})
# Days either side of today that count as "works at this site" for site assignments.
SITE_WINDOW_DAYS = 60

TYPE_LABELS = {
    "readable": "Readable",
    "fillable": "Fillable Form",
    "read_sign": "Read & Sign",
    "fill_sign": "Fillable & Sign",
}
CATEGORY_LABELS = {"site": "Sites", "employee": "Employees", "client": "Clients", "company": "Company"}


# --------------------------------------------------------------------------- helpers


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _company(db: Session, user: User) -> Company:
    return get_company_by_user_id(db, user.id)


def _get_doc(db: Session, company_id: int, doc_id: int) -> CentreDocument:
    doc = (
        db.query(CentreDocument)
        .filter(
            CentreDocument.id == doc_id,
            CentreDocument.company_id == company_id,
            CentreDocument.deleted_at.is_(None),
        )
        .first()
    )
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    return doc


def _loads(raw: Optional[str], default):
    if not raw:
        return default
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return default


def _bool(v: Any) -> bool:
    if isinstance(v, bool):
        return v
    return str(v).strip().lower() in {"1", "true", "yes", "on"}


def _parse_date(v: Any) -> Optional[date]:
    if v in (None, ""):
        return None
    if isinstance(v, date):
        return v
    try:
        return date.fromisoformat(str(v)[:10])
    except ValueError:
        raise HTTPException(status_code=422, detail=f"Invalid date: {v}")


def _has_file(doc: CentreDocument) -> bool:
    return bool(doc.file_path)


def _has_form(doc: CentreDocument) -> bool:
    return doc.doc_type in ("fillable", "fill_sign")


def _needs_signature(doc: CentreDocument) -> bool:
    return doc.doc_type in ("read_sign", "fill_sign") or bool(doc.requires_signature)


def _audit(db: Session, user: User, company_id: int, action: str, entity_id: int, meta: Optional[dict] = None) -> None:
    log_action(
        db,
        company_id=company_id,
        user_id=user.id,
        action=action,
        entity_type="centre_document",
        entity_id=entity_id,
        meta=meta,
    )


def _store_file(company_id: int, upload: UploadFile) -> tuple[str, str, str, int]:
    items = _read_files([upload])
    name, raw = items[0]
    stored_name, stored_raw = _as_stored_file(name, raw)
    ensure_upload_dirs()
    ext = os.path.splitext(stored_name)[1].lower()
    dest = os.path.join(DOCUMENTS_DIR, f"centre_{company_id}_{secrets.token_hex(8)}{ext}")
    with open(dest, "wb") as out:
        out.write(stored_raw)
    return dest, stored_name, mime_for_filename(stored_name), len(stored_raw)


# --------------------------------------------------------------------------- form schema


def _clean_schema(raw: Any) -> list[dict]:
    """Validate the form builder's field list; returns a normalised copy."""
    if raw in (None, ""):
        return []
    fields = json.loads(raw) if isinstance(raw, str) else raw
    if not isinstance(fields, list):
        raise HTTPException(status_code=422, detail="form_schema must be a list of fields")
    out: list[dict] = []
    seen: set[str] = set()
    for i, f in enumerate(fields):
        if not isinstance(f, dict):
            raise HTTPException(status_code=422, detail="Invalid form field")
        label = str(f.get("label") or "").strip()
        ftype = str(f.get("type") or "text").strip()
        if ftype not in FIELD_TYPES:
            raise HTTPException(status_code=422, detail=f"Unknown field type: {ftype}")
        if not label:
            raise HTTPException(status_code=422, detail=f"Field {i + 1} needs a label")
        key = str(f.get("key") or "").strip() or f"field_{i + 1}"
        if key in seen:
            key = f"{key}_{i + 1}"
        seen.add(key)
        options = [str(o).strip() for o in (f.get("options") or []) if str(o).strip()]
        if ftype in ("select", "radio", "checkboxes") and not options:
            raise HTTPException(status_code=422, detail=f'"{label}" needs at least one option')
        show_if = f.get("show_if") or None
        if show_if and (not isinstance(show_if, dict) or not show_if.get("key")):
            show_if = None
        out.append(
            {
                "key": key,
                "label": label,
                "type": ftype,
                "required": bool(f.get("required")) and ftype != "heading",
                "options": options,
                "help": str(f.get("help") or "").strip() or None,
                "step": str(f.get("step") or "").strip() or None,
                "show_if": {"key": str(show_if["key"]), "equals": show_if.get("equals")} if show_if else None,
            }
        )
    return out


def _field_visible(field: dict, answers: dict) -> bool:
    cond = field.get("show_if")
    if not cond:
        return True
    val = answers.get(cond["key"])
    want = cond.get("equals")
    if isinstance(val, list):
        return want in val
    if isinstance(val, bool):
        return val == _bool(want)
    return str(val or "") == str(want or "")


def _validate_answers(schema: list[dict], answers: dict, uploaded_keys: set[str]) -> None:
    missing = []
    for f in schema:
        if not f.get("required") or not _field_visible(f, answers):
            continue
        if f["type"] == "file":
            if f["key"] not in uploaded_keys and not answers.get(f["key"]):
                missing.append(f["label"])
            continue
        v = answers.get(f["key"])
        if v is None or v == "" or v == [] or (f["type"] == "checkbox" and not v):
            missing.append(f["label"])
    if missing:
        raise HTTPException(status_code=422, detail="Please complete: " + ", ".join(missing))


# --------------------------------------------------------------------------- audience


def _guard_site_ids(db: Session, guard_id: int) -> set[int]:
    today = _today_in_zone()
    rows = (
        db.query(Assignment.site_id)
        .filter(
            Assignment.guard_id == guard_id,
            Assignment.date >= today - timedelta(days=SITE_WINDOW_DAYS),
            Assignment.date <= today + timedelta(days=SITE_WINDOW_DAYS),
        )
        .distinct()
        .all()
    )
    return {r[0] for r in rows}


def _user_matches(db: Session, doc: CentreDocument, user: User, site_cache: dict) -> bool:
    if doc.guard_id and user.guard_id == doc.guard_id:
        return True
    for a in doc.assignments:
        if a.target_kind == "all":
            # "All staff" means people with an employee record; internal admins can still
            # open the document from the Centre, but are not chased for it.
            if user.guard_id:
                return True
        elif a.target_kind == "role" and a.target_id and user.role_id == a.target_id:
            return True
        elif a.target_kind == "guard" and a.target_id and user.guard_id == a.target_id:
            return True
        elif a.target_kind == "site" and a.target_id and user.guard_id:
            if user.guard_id not in site_cache:
                site_cache[user.guard_id] = _guard_site_ids(db, user.guard_id)
            if a.target_id in site_cache[user.guard_id]:
                return True
    return False


def audience(db: Session, doc: CentreDocument) -> list[User]:
    """Every active login in the company this document is aimed at."""
    users = (
        db.query(User)
        .filter(User.company_id == doc.company_id, User.is_active.is_(True))
        .order_by(User.full_name)
        .all()
    )
    cache: dict = {}
    return [u for u in users if _user_matches(db, doc, u, cache)]


def is_assigned(db: Session, doc: CentreDocument, user: User) -> bool:
    return _user_matches(db, doc, user, {})


# --------------------------------------------------------------------------- serialise


def _entity_name(doc: CentreDocument) -> Optional[str]:
    if doc.category == "site" and doc.site:
        return doc.site.name
    if doc.category == "client" and doc.client:
        return doc.client.name
    if doc.category == "employee" and doc.guard:
        return doc.guard.full_name
    return None


def _assignment_label(db: Session, doc: CentreDocument) -> str:
    if not doc.assignments:
        if doc.guard_id and doc.guard:
            return doc.guard.full_name
        return "Not assigned"
    parts = []
    for a in doc.assignments:
        if a.target_kind == "all":
            parts.append("All employees")
        elif a.target_kind == "role":
            from app.models import Role

            r = db.query(Role).filter(Role.id == a.target_id).first()
            parts.append(f"Role: {r.name}" if r else "Role")
        elif a.target_kind == "site":
            s = db.query(Site).filter(Site.id == a.target_id).first()
            parts.append(f"Site: {s.name}" if s else "Site")
        elif a.target_kind == "guard":
            g = db.query(Guard).filter(Guard.id == a.target_id).first()
            parts.append(g.full_name if g else "Employee")
    if len(parts) > 2:
        return f"{parts[0]}, {parts[1]} +{len(parts) - 2}"
    return ", ".join(parts)


def serialize(db: Session, doc: CentreDocument, *, with_stats: bool = True, user: Optional[User] = None) -> dict:
    out = {
        "id": doc.id,
        "doc_type": doc.doc_type,
        "doc_type_label": TYPE_LABELS.get(doc.doc_type, doc.doc_type),
        "category": doc.category,
        "category_label": CATEGORY_LABELS.get(doc.category, doc.category),
        "site_id": doc.site_id,
        "client_id": doc.client_id,
        "guard_id": doc.guard_id,
        "entity_name": _entity_name(doc),
        "title": doc.title,
        "description": doc.description,
        "version": doc.version,
        "status": doc.status,
        "file_name": doc.file_name,
        "mime_type": doc.mime_type,
        "file_size": doc.file_size,
        "has_file": _has_file(doc),
        "previewable": bool(doc.mime_type and doc.mime_type in PREVIEWABLE_MIMES),
        "form_schema": _loads(doc.form_schema, []),
        "declaration_text": doc.declaration_text,
        "requires_signature": _needs_signature(doc),
        "requires_countersign": bool(doc.requires_countersign),
        "requires_approval": bool(doc.requires_approval),
        "allow_download": bool(doc.allow_download),
        "mandatory": bool(doc.mandatory),
        "notify_users": bool(doc.notify_users),
        "reminders_enabled": bool(doc.reminders_enabled),
        "effective_date": doc.effective_date,
        "due_date": doc.due_date,
        "expiry_date": doc.expiry_date,
        "created_by": doc.created_by.full_name if doc.created_by else None,
        "published_at": doc.published_at,
        "created_at": doc.created_at,
        "updated_at": doc.updated_at,
        "assignments": [
            {"target_kind": a.target_kind, "target_id": a.target_id, "due_date": a.due_date} for a in doc.assignments
        ],
        "assigned_label": _assignment_label(db, doc),
    }
    if with_stats:
        subs = doc.submissions
        out["stats"] = {
            "audience": len(audience(db, doc)) if doc.status == "published" else 0,
            "viewed": sum(1 for s in subs if s.viewed_at),
            "completed": sum(1 for s in subs if s.status in DONE_STATES),
            "awaiting_approval": sum(1 for s in subs if s.status == "submitted"),
            "returned": sum(1 for s in subs if s.status == "returned"),
        }
    if user is not None:
        mine = next((s for s in doc.submissions if s.user_id == user.id), None)
        out["my_status"] = mine.status if mine else None
        out["my_submission_id"] = mine.id if mine else None
    return out


def serialize_submission(db: Session, sub: CentreDocumentSubmission, *, full: bool = True) -> dict:
    doc = sub.document
    out = {
        "id": sub.id,
        "document_id": sub.document_id,
        "document_title": doc.title if doc else None,
        "doc_type": doc.doc_type if doc else None,
        "category": doc.category if doc else None,
        "user_id": sub.user_id,
        "user_name": sub.user.full_name if sub.user else None,
        "user_email": sub.user.email if sub.user else None,
        "guard_id": sub.guard_id,
        "status": sub.status,
        "document_version": sub.document_version,
        "viewed_at": sub.viewed_at,
        "declaration_accepted": bool(sub.declaration_accepted),
        "signature_name": sub.signature_name,
        "signed_at": sub.signed_at,
        "submitted_at": sub.submitted_at,
        "countersign_name": sub.countersign_name,
        "countersigned_at": sub.countersigned_at,
        "countersigned_by": sub.countersigned_by.full_name if sub.countersigned_by else None,
        "reviewed_by": sub.reviewed_by.full_name if sub.reviewed_by else None,
        "reviewed_at": sub.reviewed_at,
        "review_note": sub.review_note,
        "locked": _locked(sub),
        "updated_at": sub.updated_at,
    }
    if full:
        out["answers"] = _loads(sub.answers, {})
        out["attachments"] = [
            {"index": i, "name": a.get("name"), "field": a.get("field"), "size": a.get("size")}
            for i, a in enumerate(_loads(sub.attachments, []))
        ]
        out["signature_data"] = sub.signature_data
        out["countersign_data"] = sub.countersign_data
    return out


def _locked(sub: CentreDocumentSubmission) -> bool:
    if sub.status == "approved":
        return True
    if sub.status in DONE_STATES and not (sub.document and sub.document.requires_approval):
        return True
    return sub.status == "submitted"


# --------------------------------------------------------------------------- admin: documents


def list_documents(
    db: Session,
    user: User,
    *,
    doc_type: Optional[str] = None,
    category: Optional[str] = None,
    site_id: Optional[int] = None,
    client_id: Optional[int] = None,
    guard_id: Optional[int] = None,
    status: Optional[str] = None,
    q: Optional[str] = None,
    limit: int = 500,
) -> list[dict]:
    company = _company(db, user)
    query = db.query(CentreDocument).filter(
        CentreDocument.company_id == company.id, CentreDocument.deleted_at.is_(None)
    )
    if doc_type:
        query = query.filter(CentreDocument.doc_type.in_(doc_type.split(",")))
    if category:
        query = query.filter(CentreDocument.category == category)
    if site_id:
        query = query.filter(CentreDocument.site_id == site_id)
    if client_id:
        query = query.filter(CentreDocument.client_id == client_id)
    if guard_id:
        query = query.filter(CentreDocument.guard_id == guard_id)
    if status:
        query = query.filter(CentreDocument.status.in_(status.split(",")))
    else:
        query = query.filter(CentreDocument.status != "archived")
    if q:
        like = f"%{q.strip()}%"
        query = query.filter(or_(CentreDocument.title.ilike(like), CentreDocument.description.ilike(like)))
    docs = query.order_by(CentreDocument.updated_at.desc()).limit(limit).all()
    return [serialize(db, d, user=user) for d in docs]


def _check_entity(db: Session, company_id: int, category: str, site_id, client_id, guard_id) -> tuple:
    if category not in CATEGORIES:
        raise HTTPException(status_code=422, detail="Invalid category")
    site_id = int(site_id) if site_id not in (None, "", 0, "0") else None
    client_id = int(client_id) if client_id not in (None, "", 0, "0") else None
    guard_id = int(guard_id) if guard_id not in (None, "", 0, "0") else None
    if category == "site":
        if not site_id or not db.query(Site).filter(Site.id == site_id, Site.company_id == company_id).first():
            raise HTTPException(status_code=422, detail="Choose the site this document belongs to")
        return site_id, None, None
    if category == "client":
        if not client_id or not db.query(Client).filter(Client.id == client_id, Client.company_id == company_id).first():
            raise HTTPException(status_code=422, detail="Choose the client this document belongs to")
        return None, client_id, None
    if category == "employee":
        # Optional: an employee-category document can be for all staff (e.g. a handbook).
        if guard_id and not db.query(Guard).filter(Guard.id == guard_id, Guard.company_id == company_id).first():
            raise HTTPException(status_code=422, detail="Employee not found")
        return None, None, guard_id
    return None, None, None


_BOOL_FIELDS = (
    "requires_signature",
    "requires_countersign",
    "requires_approval",
    "allow_download",
    "mandatory",
    "notify_users",
    "reminders_enabled",
)
_DATE_FIELDS = ("effective_date", "due_date", "expiry_date")


def _apply_meta(db: Session, doc: CentreDocument, data: dict, company_id: int) -> None:
    if "title" in data:
        title = str(data["title"] or "").strip()
        if not title:
            raise HTTPException(status_code=422, detail="Document name is required")
        doc.title = title
    if "description" in data:
        doc.description = (str(data["description"] or "").strip()) or None
    if "doc_type" in data:
        if data["doc_type"] not in DOC_TYPES:
            raise HTTPException(status_code=422, detail="Invalid document type")
        doc.doc_type = data["doc_type"]
    if any(k in data for k in ("category", "site_id", "client_id", "guard_id")):
        cat = data.get("category", doc.category)
        doc.site_id, doc.client_id, doc.guard_id = _check_entity(
            db,
            company_id,
            cat,
            data.get("site_id", doc.site_id),
            data.get("client_id", doc.client_id),
            data.get("guard_id", doc.guard_id),
        )
        doc.category = cat
    if "form_schema" in data:
        doc.form_schema = json.dumps(_clean_schema(data["form_schema"]))
    if "declaration_text" in data:
        doc.declaration_text = (str(data["declaration_text"] or "").strip()) or None
    for f in _BOOL_FIELDS:
        if f in data and data[f] is not None:
            setattr(doc, f, _bool(data[f]))
    for f in _DATE_FIELDS:
        if f in data:
            setattr(doc, f, _parse_date(data[f]))


def _check_ready(doc: CentreDocument) -> None:
    """What a document must have before it can be published."""
    if doc.doc_type in ("readable", "read_sign") and not _has_file(doc):
        raise HTTPException(status_code=422, detail="Upload the document before publishing")
    if _has_form(doc) and not _loads(doc.form_schema, []):
        raise HTTPException(status_code=422, detail="Add at least one field to the form before publishing")


def _default_declaration(doc: CentreDocument) -> None:
    if doc.declaration_text or doc.doc_type not in ("read_sign", "fill_sign"):
        return
    doc.declaration_text = (
        "I confirm that I have read and understood this document."
        if doc.doc_type == "read_sign"
        else "I confirm that the information provided is accurate and complete."
    )


def create_document(
    db: Session, user: User, data: dict, upload: Optional[UploadFile], assignments: Optional[list] = None
) -> dict:
    company = _company(db, user)
    for req in ("title", "doc_type", "category"):
        if not data.get(req):
            raise HTTPException(status_code=422, detail=f"{req.replace('_', ' ').capitalize()} is required")
    doc = CentreDocument(company_id=company.id, created_by_user_id=user.id, status="draft", version=1)
    _apply_meta(db, doc, data, company.id)
    _default_declaration(doc)
    if upload is not None and upload.filename:
        doc.file_path, doc.file_name, doc.mime_type, doc.file_size = _store_file(company.id, upload)
    db.add(doc)
    db.flush()
    if assignments is not None:
        _set_assignments(db, doc, company.id, assignments)
    publish = _bool(data.get("publish", False))
    if publish:
        _check_ready(doc)
        doc.status = "published"
        doc.published_at = _now()
    _audit(db, user, company.id, "document.create", doc.id, {"title": doc.title, "type": doc.doc_type})
    if publish:
        _audit(db, user, company.id, "document.publish", doc.id, {"version": doc.version})
    db.commit()
    db.refresh(doc)
    if publish and doc.notify_users:
        _notify(db, doc)
    return serialize(db, doc, user=user)


def _snapshot(db: Session, doc: CentreDocument, user: User, note: Optional[str]) -> None:
    db.add(
        CentreDocumentVersion(
            document_id=doc.id,
            version=doc.version,
            title=doc.title,
            file_path=doc.file_path,
            file_name=doc.file_name,
            mime_type=doc.mime_type,
            form_schema=doc.form_schema,
            declaration_text=doc.declaration_text,
            note=note,
            created_by_user_id=user.id,
        )
    )


def update_document(
    db: Session,
    user: User,
    doc_id: int,
    data: dict,
    upload: Optional[UploadFile] = None,
    assignments: Optional[list] = None,
) -> dict:
    """Edit a document. Changing the content of a published one starts a new version."""
    company = _company(db, user)
    doc = _get_doc(db, company.id, doc_id)
    content_change = (upload is not None and upload.filename) or (
        "form_schema" in data and json.dumps(_clean_schema(data["form_schema"])) != (doc.form_schema or "[]")
    ) or ("declaration_text" in data and (data["declaration_text"] or None) != doc.declaration_text)
    if doc.status == "published" and content_change:
        _snapshot(db, doc, user, data.get("version_note"))
        doc.version = (doc.version or 1) + 1
    _apply_meta(db, doc, data, company.id)
    _default_declaration(doc)
    if upload is not None and upload.filename:
        doc.file_path, doc.file_name, doc.mime_type, doc.file_size = _store_file(company.id, upload)
    if assignments is not None:
        _set_assignments(db, doc, company.id, assignments)
    _audit(db, user, company.id, "document.update", doc.id, {"version": doc.version})
    db.commit()
    db.refresh(doc)
    return serialize(db, doc, user=user)


def set_status(db: Session, user: User, doc_id: int, status: str) -> dict:
    company = _company(db, user)
    doc = _get_doc(db, company.id, doc_id)
    allowed = {
        "draft": {"published"},
        "published": {"archived", "draft"},
        "archived": {"published", "draft"},
    }
    if status not in allowed.get(doc.status, set()):
        raise HTTPException(status_code=409, detail=f"Cannot move a {doc.status} document to {status}")
    if status == "published":
        _check_ready(doc)
        doc.published_at = _now()
    doc.status = status
    _audit(db, user, company.id, f"document.{status}", doc.id, {"version": doc.version})
    db.commit()
    db.refresh(doc)
    if status == "published" and doc.notify_users:
        _notify(db, doc)
    return serialize(db, doc, user=user)


def delete_document(db: Session, user: User, doc_id: int) -> None:
    company = _company(db, user)
    doc = _get_doc(db, company.id, doc_id)
    doc.deleted_at = _now()
    _audit(db, user, company.id, "document.delete", doc.id, {"title": doc.title})
    db.commit()


def duplicate_document(db: Session, user: User, doc_id: int) -> dict:
    company = _company(db, user)
    src = _get_doc(db, company.id, doc_id)
    copy = CentreDocument(
        company_id=company.id,
        created_by_user_id=user.id,
        status="draft",
        version=1,
        title=f"{src.title} (copy)",
    )
    for col in (
        "doc_type", "category", "site_id", "client_id", "guard_id", "description", "file_path", "file_name",
        "mime_type", "file_size", "form_schema", "declaration_text", *_BOOL_FIELDS, *_DATE_FIELDS,
    ):
        setattr(copy, col, getattr(src, col))
    db.add(copy)
    db.flush()
    for a in src.assignments:
        db.add(CentreDocumentAssignment(document_id=copy.id, target_kind=a.target_kind, target_id=a.target_id, due_date=a.due_date))
    _audit(db, user, company.id, "document.duplicate", copy.id, {"from": src.id})
    db.commit()
    db.refresh(copy)
    return serialize(db, copy, user=user)


def get_document(db: Session, user: User, doc_id: int) -> dict:
    company = _company(db, user)
    doc = _get_doc(db, company.id, doc_id)
    out = serialize(db, doc, user=user)
    out["versions"] = [
        {
            "version": v.version,
            "file_name": v.file_name,
            "note": v.note,
            "created_at": v.created_at,
        }
        for v in doc.versions
    ]
    return out


def _set_assignments(db: Session, doc: CentreDocument, company_id: int, rows: list) -> None:
    clean = []
    for r in rows or []:
        kind = str((r or {}).get("target_kind") or "").strip()
        if kind not in TARGET_KINDS:
            raise HTTPException(status_code=422, detail="Invalid assignment")
        tid = r.get("target_id")
        tid = int(tid) if tid not in (None, "") else None
        if kind != "all" and not tid:
            raise HTTPException(status_code=422, detail="Assignment needs a target")
        if kind == "site" and not db.query(Site).filter(Site.id == tid, Site.company_id == company_id).first():
            raise HTTPException(status_code=422, detail="Site not found")
        if kind == "guard" and not db.query(Guard).filter(Guard.id == tid, Guard.company_id == company_id).first():
            raise HTTPException(status_code=422, detail="Employee not found")
        clean.append((kind, tid, _parse_date(r.get("due_date"))))
    for a in list(doc.assignments):
        db.delete(a)
    db.flush()
    seen = set()
    for kind, tid, due in clean:
        if (kind, tid) in seen:
            continue
        seen.add((kind, tid))
        db.add(CentreDocumentAssignment(document_id=doc.id, target_kind=kind, target_id=tid, due_date=due))
    db.flush()
    db.refresh(doc)


def set_assignments(db: Session, user: User, doc_id: int, rows: list) -> dict:
    company = _company(db, user)
    doc = _get_doc(db, company.id, doc_id)
    _set_assignments(db, doc, company.id, rows)
    _audit(db, user, company.id, "document.assign", doc.id, {"count": len(rows or [])})
    db.commit()
    db.refresh(doc)
    return serialize(db, doc, user=user)


def _notify(db: Session, doc: CentreDocument) -> None:
    """In-app notification (bell / mobile feed) to everyone the document is aimed at."""
    from app.models import AppNotification

    verb = {
        "readable": "to read",
        "fillable": "to complete",
        "read_sign": "to read and sign",
        "fill_sign": "to complete and sign",
    }.get(doc.doc_type, "to review")
    try:
        for u in audience(db, doc):
            db.add(
                AppNotification(
                    company_id=doc.company_id,
                    user_id=u.id,
                    kind="document",
                    title="New document assigned",
                    body=f"{doc.title} — {verb}" + (f" by {doc.due_date:%d %b %Y}" if doc.due_date else ""),
                    entity_type="centre_document",
                    entity_id=doc.id,
                )
            )
        db.commit()
    except Exception:
        db.rollback()


def file_for_document(db: Session, user: User, doc_id: int, *, download: bool, admin: bool) -> tuple[str, str, str]:
    company = _company(db, user)
    doc = _get_doc(db, company.id, doc_id)
    if not admin:
        if doc.status != "published" or not is_assigned(db, doc, user):
            raise HTTPException(status_code=404, detail="Document not found")
        if download and not doc.allow_download:
            raise HTTPException(status_code=403, detail="Download is not allowed for this document")
    path = resolve_storage_path(doc.file_path)
    if not path or not os.path.exists(path):
        raise HTTPException(status_code=404, detail="File not found")
    return path, doc.mime_type or mime_for_filename(doc.file_name), doc.file_name or os.path.basename(path)


# --------------------------------------------------------------------------- stats


def stats(db: Session, user: User) -> dict:
    company = _company(db, user)
    base = db.query(CentreDocument).filter(
        CentreDocument.company_id == company.id, CentreDocument.deleted_at.is_(None)
    )
    docs = base.filter(CentreDocument.status != "archived").all()
    today = _today_in_zone()
    soon = today + timedelta(days=30)
    by_type = {t: {"total": 0, "published": 0, "drafts": 0} for t in DOC_TYPES}
    pending_signatures = 0
    overdue = 0
    for d in docs:
        bt = by_type.setdefault(d.doc_type, {"total": 0, "published": 0, "drafts": 0})
        bt["total"] += 1
        if d.status == "published":
            bt["published"] += 1
        else:
            bt["drafts"] += 1
        if d.status == "published" and _needs_signature(d):
            aud = audience(db, d)
            done = {s.user_id for s in d.submissions if s.status in DONE_STATES or s.status == "submitted"}
            outstanding = sum(1 for u in aud if u.id not in done)
            pending_signatures += outstanding
            if d.due_date and d.due_date < today:
                overdue += outstanding
    subs = (
        db.query(CentreDocumentSubmission)
        .filter(CentreDocumentSubmission.company_id == company.id)
        .all()
    )
    signed_today = sum(1 for s in subs if s.signed_at and s.signed_at.date() == today)
    submissions_today = sum(1 for s in subs if s.submitted_at and s.submitted_at.date() == today)
    from app.models import GuardDocument

    staff_files = (
        db.query(GuardDocument)
        .join(Guard)
        .filter(Guard.company_id == company.id, GuardDocument.deleted_at.is_(None))
        .count()
    )
    return {
        "total": len(docs),
        "published": sum(1 for d in docs if d.status == "published"),
        "drafts": sum(1 for d in docs if d.status == "draft"),
        "expiring_soon": sum(1 for d in docs if d.expiry_date and today <= d.expiry_date <= soon),
        "expired": sum(1 for d in docs if d.expiry_date and d.expiry_date < today),
        "pending_signatures": pending_signatures,
        "overdue_signatures": overdue,
        "pending_approvals": sum(1 for s in subs if s.status == "submitted"),
        "signed_today": signed_today,
        "submissions_today": submissions_today,
        "completed_total": sum(1 for s in subs if s.status in DONE_STATES),
        "staff_files": staff_files,
        "by_type": by_type,
    }


# --------------------------------------------------------------------------- signer side


def my_documents(db: Session, user: User, doc_type: Optional[str] = None) -> list[dict]:
    """Published documents aimed at the caller, newest first, with their own progress."""
    company = _company(db, user)
    q = db.query(CentreDocument).filter(
        CentreDocument.company_id == company.id,
        CentreDocument.deleted_at.is_(None),
        CentreDocument.status == "published",
    )
    if doc_type:
        q = q.filter(CentreDocument.doc_type.in_(doc_type.split(",")))
    cache: dict = {}
    out = []
    for d in q.order_by(CentreDocument.published_at.desc()).all():
        if _user_matches(db, d, user, cache):
            out.append(serialize(db, d, with_stats=False, user=user))
    return out


def _signer_doc(db: Session, user: User, doc_id: int) -> CentreDocument:
    company = _company(db, user)
    doc = _get_doc(db, company.id, doc_id)
    if doc.status != "published":
        raise HTTPException(status_code=409, detail="This document is not published")
    if not is_assigned(db, doc, user):
        raise HTTPException(status_code=403, detail="This document is not assigned to you")
    return doc


def _get_or_create_sub(db: Session, doc: CentreDocument, user: User) -> CentreDocumentSubmission:
    sub = (
        db.query(CentreDocumentSubmission)
        .filter(CentreDocumentSubmission.document_id == doc.id, CentreDocumentSubmission.user_id == user.id)
        .first()
    )
    if not sub:
        sub = CentreDocumentSubmission(
            document_id=doc.id,
            company_id=doc.company_id,
            user_id=user.id,
            guard_id=user.guard_id,
            status="viewed",
            document_version=doc.version,
        )
        db.add(sub)
        db.flush()
    return sub


def my_submission(db: Session, user: User, doc_id: int) -> dict:
    doc = _signer_doc(db, user, doc_id)
    sub = (
        db.query(CentreDocumentSubmission)
        .filter(CentreDocumentSubmission.document_id == doc.id, CentreDocumentSubmission.user_id == user.id)
        .first()
    )
    return {
        "document": serialize(db, doc, with_stats=False, user=user),
        "submission": serialize_submission(db, sub) if sub else None,
    }


def record_view(db: Session, user: User, doc_id: int) -> dict:
    doc = _signer_doc(db, user, doc_id)
    sub = _get_or_create_sub(db, doc, user)
    if not sub.viewed_at:
        sub.viewed_at = _now()
        _audit(db, user, doc.company_id, "document.view", doc.id, {"version": doc.version})
    db.commit()
    db.refresh(sub)
    return serialize_submission(db, sub)


def _assert_editable(sub: CentreDocumentSubmission) -> None:
    if _locked(sub):
        raise HTTPException(status_code=409, detail="This record is locked and can no longer be changed")


def _store_attachments(db: Session, doc: CentreDocument, sub: CentreDocumentSubmission, files: list) -> set[str]:
    """Save evidence uploads. Form name ``file__<fieldkey>`` ties a file to a field."""
    existing = _loads(sub.attachments, [])
    keys: set[str] = {a.get("field") for a in existing if a.get("field")}
    for item in files or []:
        upload, field = item
        if not upload or not upload.filename:
            continue
        path, name, mime, size = _store_file(doc.company_id, upload)
        if field:
            existing = [a for a in existing if a.get("field") != field]
            keys.add(field)
        existing.append({"name": name, "path": path, "mime": mime, "size": size, "field": field})
    sub.attachments = json.dumps(existing)
    return keys


def save_draft(db: Session, user: User, doc_id: int, answers: dict, files: list) -> dict:
    doc = _signer_doc(db, user, doc_id)
    if not _has_form(doc):
        raise HTTPException(status_code=409, detail="Only forms can be saved as a draft")
    sub = _get_or_create_sub(db, doc, user)
    _assert_editable(sub)
    sub.answers = json.dumps(answers or {})
    _store_attachments(db, doc, sub, files)
    if sub.status in ("viewed", "draft"):
        sub.status = "draft"
    sub.document_version = doc.version
    if not sub.viewed_at:
        sub.viewed_at = _now()
    _audit(db, user, doc.company_id, "document.draft", doc.id)
    db.commit()
    db.refresh(sub)
    return serialize_submission(db, sub)


def submit(
    db: Session,
    user: User,
    doc_id: int,
    *,
    answers: Optional[dict],
    files: list,
    declaration_accepted: bool,
    signature_name: Optional[str],
    signature_data: Optional[str],
    ip: Optional[str],
    user_agent: Optional[str],
) -> dict:
    """Acknowledge, sign, or submit — whatever this document type asks for."""
    doc = _signer_doc(db, user, doc_id)
    sub = _get_or_create_sub(db, doc, user)
    _assert_editable(sub)

    if _has_form(doc):
        answers = answers or {}
        sub.answers = json.dumps(answers)
        uploaded = _store_attachments(db, doc, sub, files)
        _validate_answers(_loads(doc.form_schema, []), answers, uploaded)

    if _needs_signature(doc):
        if doc.declaration_text and not declaration_accepted:
            raise HTTPException(status_code=422, detail="Please tick the declaration before signing")
        name = (signature_name or "").strip()
        if not name:
            raise HTTPException(status_code=422, detail="Type your full name to sign")
        data = normalize_signature_data(signature_data)
        if not data:
            raise HTTPException(status_code=422, detail="Please draw your signature")
        sub.signature_name = name
        sub.signature_data = data
        sub.signed_at = _now()
        sub.signer_ip = (ip or "")[:64] or None
        sub.user_agent = (user_agent or "")[:300] or None
    sub.declaration_accepted = bool(declaration_accepted)

    now = _now()
    sub.submitted_at = now
    if not sub.viewed_at:
        sub.viewed_at = now
    sub.document_version = doc.version
    sub.review_note = None if sub.status == "returned" else sub.review_note
    if doc.requires_approval or doc.requires_countersign:
        sub.status = "submitted"
    elif doc.doc_type == "readable":
        sub.status = "acknowledged"
    elif doc.doc_type == "fillable":
        sub.status = "completed"
    else:
        sub.status = "signed"
    sub.signed_pdf_path = None  # regenerated on next download
    _audit(
        db,
        user,
        doc.company_id,
        "document.sign" if _needs_signature(doc) else "document.submit",
        doc.id,
        {"submission_id": sub.id, "status": sub.status, "version": doc.version, "ip": sub.signer_ip},
    )
    db.commit()
    db.refresh(sub)
    return serialize_submission(db, sub)


def my_submissions(db: Session, user: User) -> list[dict]:
    rows = (
        db.query(CentreDocumentSubmission)
        .filter(CentreDocumentSubmission.user_id == user.id)
        .order_by(CentreDocumentSubmission.updated_at.desc())
        .all()
    )
    return [serialize_submission(db, s, full=False) for s in rows if s.document and not s.document.deleted_at]


# --------------------------------------------------------------------------- reviewer side


def _get_sub(db: Session, company_id: int, sub_id: int) -> CentreDocumentSubmission:
    sub = (
        db.query(CentreDocumentSubmission)
        .filter(CentreDocumentSubmission.id == sub_id, CentreDocumentSubmission.company_id == company_id)
        .first()
    )
    if not sub:
        raise HTTPException(status_code=404, detail="Submission not found")
    return sub


def list_submissions(
    db: Session,
    user: User,
    *,
    document_id: Optional[int] = None,
    status: Optional[str] = None,
    guard_id: Optional[int] = None,
) -> list[dict]:
    company = _company(db, user)
    q = db.query(CentreDocumentSubmission).filter(CentreDocumentSubmission.company_id == company.id)
    if document_id:
        q = q.filter(CentreDocumentSubmission.document_id == document_id)
    if status:
        q = q.filter(CentreDocumentSubmission.status.in_(status.split(",")))
    else:
        q = q.filter(CentreDocumentSubmission.status != "viewed")
    if guard_id:
        q = q.filter(CentreDocumentSubmission.guard_id == guard_id)
    rows = q.order_by(CentreDocumentSubmission.updated_at.desc()).limit(1000).all()
    return [serialize_submission(db, s, full=False) for s in rows if s.document and not s.document.deleted_at]


def document_progress(db: Session, user: User, doc_id: int) -> list[dict]:
    """Everyone the document is aimed at, with how far each has got — the chase list."""
    company = _company(db, user)
    doc = _get_doc(db, company.id, doc_id)
    subs = {s.user_id: s for s in doc.submissions}
    out = []
    for u in audience(db, doc):
        s = subs.pop(u.id, None)
        out.append(
            {
                "user_id": u.id,
                "user_name": u.full_name,
                "user_email": u.email,
                "submission_id": s.id if s else None,
                "status": s.status if s else "not_started",
                "viewed_at": s.viewed_at if s else None,
                "signed_at": s.signed_at if s else None,
                "submitted_at": s.submitted_at if s else None,
            }
        )
    # People who acted before being unassigned are still part of the record.
    for s in subs.values():
        out.append(
            {
                "user_id": s.user_id,
                "user_name": s.user.full_name if s.user else None,
                "user_email": s.user.email if s.user else None,
                "submission_id": s.id,
                "status": s.status,
                "viewed_at": s.viewed_at,
                "signed_at": s.signed_at,
                "submitted_at": s.submitted_at,
            }
        )
    return out


def get_submission(db: Session, user: User, sub_id: int, *, admin: bool) -> dict:
    company = _company(db, user)
    sub = _get_sub(db, company.id, sub_id)
    if not admin and sub.user_id != user.id:
        raise HTTPException(status_code=404, detail="Submission not found")
    out = serialize_submission(db, sub)
    out["document"] = serialize(db, sub.document, with_stats=False)
    return out


def review(
    db: Session,
    user: User,
    sub_id: int,
    *,
    action: str,
    note: Optional[str] = None,
    signature_name: Optional[str] = None,
    signature_data: Optional[str] = None,
) -> dict:
    company = _company(db, user)
    sub = _get_sub(db, company.id, sub_id)
    doc = sub.document
    if sub.status != "submitted":
        raise HTTPException(status_code=409, detail="Only submitted records can be reviewed")
    now = _now()
    if action == "return":
        if not (note or "").strip():
            raise HTTPException(status_code=422, detail="Add a note saying what needs correcting")
        sub.status = "returned"
        sub.review_note = note.strip()
    elif action == "approve":
        if doc.requires_countersign:
            name = (signature_name or "").strip()
            data = normalize_signature_data(signature_data)
            if not name or not data:
                raise HTTPException(status_code=422, detail="This document needs a manager countersignature")
            sub.countersign_name = name
            sub.countersign_data = data
            sub.countersigned_at = now
            sub.countersigned_by_user_id = user.id
        sub.status = "approved"
        sub.review_note = (note or "").strip() or None
    else:
        raise HTTPException(status_code=422, detail="Unknown review action")
    sub.reviewed_by_user_id = user.id
    sub.reviewed_at = now
    sub.signed_pdf_path = None
    _audit(db, user, company.id, f"document.{action}", doc.id, {"submission_id": sub.id})
    db.commit()
    db.refresh(sub)
    return serialize_submission(db, sub)


def attachment_file(db: Session, user: User, sub_id: int, index: int, *, admin: bool) -> tuple[str, str, str]:
    company = _company(db, user)
    sub = _get_sub(db, company.id, sub_id)
    if not admin and sub.user_id != user.id:
        raise HTTPException(status_code=404, detail="Submission not found")
    items = _loads(sub.attachments, [])
    if index < 0 or index >= len(items):
        raise HTTPException(status_code=404, detail="Attachment not found")
    a = items[index]
    path = resolve_storage_path(a.get("path"))
    if not path:
        raise HTTPException(status_code=404, detail="File not found")
    return path, a.get("mime") or mime_for_filename(a.get("name")), a.get("name") or "attachment"


# --------------------------------------------------------------------------- signed PDF


def _fmt_dt(v: Optional[datetime]) -> str:
    if not v:
        return "—"
    return v.astimezone(timezone.utc).strftime("%d %b %Y %H:%M UTC")


def _answer_text(field: dict, value: Any) -> str:
    if value is None or value == "":
        return "—"
    if isinstance(value, list):
        return ", ".join(str(v) for v in value) or "—"
    if isinstance(value, bool):
        return "Yes" if value else "No"
    return str(value)


def submission_pdf(db: Session, user: User, sub_id: int, *, admin: bool) -> tuple[bytes, str]:
    """A self-contained record: the answers, declaration, signatures and audit details."""
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.lib.utils import ImageReader
    from reportlab.platypus import Image, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
    from xml.sax.saxutils import escape

    company = _company(db, user)
    sub = _get_sub(db, company.id, sub_id)
    if not admin and sub.user_id != user.id:
        raise HTTPException(status_code=404, detail="Submission not found")
    doc = sub.document

    buf = BytesIO()
    pdf = SimpleDocTemplate(buf, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=16 * mm, bottomMargin=16 * mm)
    ss = getSampleStyleSheet()
    orange = colors.HexColor("#E85D04")
    h_brand = ParagraphStyle("brand", parent=ss["Title"], textColor=orange, fontSize=16, spaceAfter=2)
    h1 = ParagraphStyle("h1", parent=ss["Heading1"], fontSize=15, spaceAfter=4)
    h2 = ParagraphStyle("h2", parent=ss["Heading2"], fontSize=11.5, textColor=colors.HexColor("#333333"), spaceBefore=8)
    body = ParagraphStyle("b", parent=ss["BodyText"], fontSize=9.5, leading=13)
    small = ParagraphStyle("s", parent=body, fontSize=8, textColor=colors.HexColor("#666666"))

    def P(text, style=body):
        return Paragraph(escape(str(text)).replace("\n", "<br/>"), style)

    def sig_image(data_url: Optional[str]):
        if not data_url or "," not in data_url:
            return P("—")
        try:
            raw = base64.b64decode(data_url.split(",", 1)[1])
            reader = ImageReader(BytesIO(raw))
            w, h = reader.getSize()
            width = 60 * mm
            return Image(BytesIO(raw), width=width, height=width * h / max(w, 1))
        except Exception:
            return P("(signature image unavailable)")

    grid = TableStyle(
        [
            ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#DDDDDD")),
            ("BACKGROUND", (0, 0), (0, -1), colors.HexColor("#FFF4EC")),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("FONTSIZE", (0, 0), (-1, -1), 9),
        ]
    )

    story: list = [
        P(company.name or "ControlOps", h_brand),
        P(doc.title, h1),
        P(f"{TYPE_LABELS.get(doc.doc_type)} · {CATEGORY_LABELS.get(doc.category)}"
          f"{' · ' + _entity_name(doc) if _entity_name(doc) else ''} · Version {sub.document_version}", small),
        Spacer(1, 6),
    ]
    meta_rows = [
        [P("Completed by"), P(f"{sub.user.full_name if sub.user else '—'} ({sub.user.email if sub.user else ''})")],
        [P("Status"), P(sub.status.capitalize())],
        [P("First viewed"), P(_fmt_dt(sub.viewed_at))],
        [P("Submitted"), P(_fmt_dt(sub.submitted_at))],
    ]
    story.append(Table(meta_rows, colWidths=[40 * mm, None], style=grid))

    if doc.description:
        story += [P("Description", h2), P(doc.description)]

    schema = _loads(doc.form_schema, [])
    answers = _loads(sub.answers, {})
    if schema:
        story.append(P("Form responses", h2))
        rows = []
        attachments = _loads(sub.attachments, [])
        for f in schema:
            if f["type"] == "heading":
                rows.append([P(f["label"], ParagraphStyle("hh", parent=body, fontName="Helvetica-Bold")), P("")])
                continue
            if not _field_visible(f, answers):
                continue
            if f["type"] == "file":
                names = [a.get("name") for a in attachments if a.get("field") == f["key"]]
                rows.append([P(f["label"]), P(", ".join(names) or "—")])
            else:
                rows.append([P(f["label"]), P(_answer_text(f, answers.get(f["key"])))])
        if rows:
            story.append(Table(rows, colWidths=[60 * mm, None], style=grid))
    elif doc.file_name:
        story += [P("Document", h2), P(f"{doc.file_name} (version {sub.document_version})")]

    if _needs_signature(doc) or sub.signature_name:
        story.append(P("Declaration & electronic signature", h2))
        if doc.declaration_text:
            mark = "[X]" if sub.declaration_accepted else "[ ]"
            story.append(P(f"{mark} {doc.declaration_text}"))
            story.append(Spacer(1, 4))
        sig_rows = [
            [P("Signature"), sig_image(sub.signature_data)],
            [P("Signed by"), P(sub.signature_name or "—")],
            [P("Signed at"), P(_fmt_dt(sub.signed_at))],
            [P("IP address"), P(sub.signer_ip or "—")],
        ]
        story.append(Table(sig_rows, colWidths=[40 * mm, None], style=grid))

    if sub.reviewed_at or sub.countersigned_at:
        story.append(P("Review", h2))
        rv = [
            [P("Outcome"), P(sub.status.capitalize())],
            [P("Reviewed by"), P(sub.reviewed_by.full_name if sub.reviewed_by else "—")],
            [P("Reviewed at"), P(_fmt_dt(sub.reviewed_at))],
        ]
        if sub.review_note:
            rv.append([P("Note"), P(sub.review_note)])
        if sub.countersigned_at:
            rv += [
                [P("Countersignature"), sig_image(sub.countersign_data)],
                [P("Countersigned by"), P(sub.countersign_name or "—")],
                [P("Countersigned at"), P(_fmt_dt(sub.countersigned_at))],
            ]
        story.append(Table(rv, colWidths=[40 * mm, None], style=grid))

    story += [
        Spacer(1, 10),
        P(
            f"Record #{sub.id} generated {_fmt_dt(_now())}. Electronic signatures were captured in "
            f"ControlOps by the authenticated user named above.",
            small,
        ),
    ]
    pdf.build(story)
    safe = "".join(c if c.isalnum() or c in " -_" else "_" for c in doc.title).strip() or "document"
    return buf.getvalue(), f"{safe} - {sub.user.full_name if sub.user else sub.user_id}.pdf"
