"""Browser-side crashes, reported automatically so they land in Super Admin → Errors.

Open to signed-in and signed-out pages alike (a crash can happen on the login screen),
so it is rate limited per IP and every field is capped.
"""
import time
from collections import defaultdict, deque
from typing import Optional

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from app.services import error_reporting

router = APIRouter(prefix="/client-errors", tags=["client-errors"])

_WINDOW_S = 60
_MAX_PER_WINDOW = 20
_hits: dict = defaultdict(deque)


class ClientErrorReport(BaseModel):
    message: str = Field(..., max_length=2000)
    stack: Optional[str] = Field(None, max_length=8000)
    page: Optional[str] = Field(None, max_length=500)
    digest: Optional[str] = Field(None, max_length=200)
    kind: Optional[str] = Field(None, max_length=50)  # render | unhandled | rejection
    user_agent: Optional[str] = Field(None, max_length=500)


def _allowed(ip: str) -> bool:
    now = time.monotonic()
    q = _hits[ip]
    while q and now - q[0] > _WINDOW_S:
        q.popleft()
    if len(q) >= _MAX_PER_WINDOW:
        return False
    q.append(now)
    if len(_hits) > 5000:
        _hits.clear()
    return True


def _store(request: Request, body: ClientErrorReport) -> None:
    from app.database import SessionLocal
    from app.services.admin_platform_ext_service import record_error

    user_id, company_id, email = error_reporting.identify(request)
    page = (body.page or "").split("?")[0][:300]
    db = SessionLocal()
    try:
        record_error(
            db,
            message=body.message,
            source="frontend",
            module=page,
            severity="error",
            company_id=company_id,
            stack_trace=body.stack,
            path=page,
            method=body.kind or "render",
            request_id=body.digest,
            error_code="client_crash",
            meta={
                "last_user_id": user_id,
                "last_user_email": email,
                "last_company_id": company_id,
                "user_agent": body.user_agent or request.headers.get("user-agent", "")[:500],
            },
        )
    finally:
        db.close()


@router.post("", status_code=202)
async def report_client_error(body: ClientErrorReport, request: Request):
    ip = request.headers.get("x-forwarded-for", "").split(",")[0].strip() or (
        request.client.host if request.client else "?"
    )
    if _allowed(ip):
        try:
            await run_in_threadpool(_store, request, body)
        except Exception:
            error_reporting._log.exception("Failed to store client error")
    return {"ok": True}
