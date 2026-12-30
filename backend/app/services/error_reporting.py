"""Turn unexpected exceptions into a message a tenant can read, and a log row we can fix from.

Every unhandled error ends up here (see the exception handler in app.main). The user gets
plain English plus a reference number; the Super Admin → Errors panel gets the full
traceback, the tenant (company), the user and the request, grouped so one bug is one row.
"""
from __future__ import annotations

import logging
import traceback
import uuid
from typing import Optional, Tuple

from jose import JWTError, jwt
from sqlalchemy.exc import DBAPIError, IntegrityError, OperationalError

from app.config import settings

_log = logging.getLogger("controlops")

GENERIC_MESSAGE = (
    "Something went wrong on our side and this action couldn't be completed. "
    "The problem has been logged for our team. Please try again, and if it keeps "
    "happening contact support quoting the reference below."
)


def classify(exc: BaseException) -> Tuple[int, str, str, str]:
    """(status code, user message, error code, severity) for an unhandled exception."""
    orig = getattr(exc, "orig", None)
    pgcode = getattr(orig, "pgcode", None) or ""
    text = f"{type(orig).__name__ if orig else ''} {exc}"
    if isinstance(exc, IntegrityError):
        if pgcode == "23503" or "ForeignKeyViolation" in text or "FOREIGN KEY" in text:
            return (
                409,
                "This can't be completed because the record is still linked to other "
                "information (such as shifts, attendance, invoices or history). Nothing was changed.",
                "linked_records",
                "error",
            )
        if pgcode == "23505" or "UniqueViolation" in text or "UNIQUE constraint" in text:
            return 409, "A record with these details already exists. Nothing was changed.", "duplicate", "error"
        if pgcode == "23502" or "NotNullViolation" in text or "NOT NULL" in text:
            return (
                400,
                "Some required information is missing. Please fill in all required fields and try again.",
                "missing_field",
                "error",
            )
        return 409, "This change conflicts with existing data, so nothing was saved.", "conflict", "error"
    if isinstance(exc, OperationalError) or (isinstance(exc, DBAPIError) and exc.connection_invalidated):
        return (
            503,
            "We're having trouble reaching the database right now. Please try again in a moment.",
            "database_unavailable",
            "critical",
        )
    return 500, GENERIC_MESSAGE, "internal_error", "critical"


def identify(request) -> Tuple[Optional[int], Optional[int], Optional[str]]:
    """(user id, company id, email) of the caller, from the bearer token. Never raises."""
    try:
        auth = request.headers.get("authorization") or ""
        if not auth.lower().startswith("bearer "):
            return None, None, None
        payload = jwt.decode(auth.split(" ", 1)[1].strip(), settings.secret_key, algorithms=[settings.algorithm])
        uid = int(payload.get("sub"))
    except (JWTError, TypeError, ValueError):
        return None, None, None
    try:
        from app.database import SessionLocal
        from app.models import User

        db = SessionLocal()
        try:
            row = db.query(User.company_id, User.email).filter(User.id == uid).first()
        finally:
            db.close()
        return uid, (row[0] if row else None), (row[1] if row else None)
    except Exception:
        return uid, None, None


def report(
    request,
    exc: BaseException,
    *,
    severity: str,
    error_code: str,
    status_code: int,
) -> Optional[str]:
    """Write the error to the Super Admin error log. Returns the reference shown to the user."""
    ref = uuid.uuid4().hex[:8].upper()
    try:
        from app.database import SessionLocal
        from app.services.admin_platform_ext_service import record_error

        user_id, company_id, email = identify(request)
        path = request.url.path or ""
        db = SessionLocal()
        try:
            record_error(
                db,
                message=str(exc) or type(exc).__name__,
                source="api",
                module=path[:200],
                severity=severity,
                company_id=company_id,
                stack_trace="".join(traceback.format_exception(exc))[-8000:],
                path=path,
                method=request.method,
                request_id=ref,
                error_code=error_code,
                meta={
                    "last_reference": ref,
                    "last_user_id": user_id,
                    "last_user_email": email,
                    "last_company_id": company_id,
                    "query": str(request.url.query or "")[:500],
                    "status_code": status_code,
                    "exception": type(exc).__name__,
                },
            )
        finally:
            db.close()
    except Exception:
        _log.exception("Failed to persist error log")
    return ref
