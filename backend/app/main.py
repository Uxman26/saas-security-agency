import os
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.routers import auth, guards, sites, assignments, clients, sub_contractors, main_contractors, email, rota_plans, staff_requests, bulk_io, upcoming_bookings, overtime_requests
from app.routers import teams, absence, recycle_bin, document_centre, client_receipts, holidays
from app.routers import subscriptions, documents, rates, allowances, attendance, payroll, invoices, payments, credit_notes, reports, admin, admin_ext, admin_complete, admin_trials, admin_refunds, admin_server_monitor, roles, users, special_days, contractors, receipts, company, expenses, sms, leads, marketing, stripe_billing, billing, portal, patrol, incidents, accident_reports, occurrence_sheets, tasks, lone_worker, modules, job_titles, live_support, assistant, search, finance_ext, feedback, client_errors
from app.middleware.api_usage import ApiUsageMiddleware
from app.middleware.client_source import ClientSourceMiddleware
from app.middleware.timezone_context import TimezoneMiddleware
from app.database import engine, Base
from app.config import settings
from app.openapi import configure_openapi

# Soft delete is enforced centrally rather than query by query: once this is installed a
# deleted row is invisible to every ORM read that has not explicitly asked for it.
from app.services.recycle_bin import install_filter as _install_soft_delete_filter

_install_soft_delete_filter()


def _ensure_db():
    import logging

    log = logging.getLogger("controlops.db")
    try:
        if settings.database_url.startswith("sqlite"):
            path = settings.database_url.replace("sqlite:///", "").split("?")[0]
            if path and not os.path.isabs(path):
                path = os.path.abspath(path)
            if path:
                parent = os.path.dirname(path)
                if parent:
                    os.makedirs(parent, exist_ok=True)
        Base.metadata.create_all(bind=engine)
        from migrate_db import run as run_migrate

        run_migrate()
    except Exception:
        # Do not prevent the API process from binding — otherwise nginx returns
        # 502 and login only shows "Request failed".
        log.exception("database init/migrate failed; API will still start")


if os.getenv("CONTROL_OPS_SKIP_DB_INIT") != "1":
    _ensure_db()

app = FastAPI(
    title="ControlOps API",
    version="1.0.0",
    description=(
        "API for ControlOps web and mobile clients. In Swagger, select **Authorize** "
        "and enter the user's email in the Username field plus their password. "
        "Other clients sign in with `POST /auth/login` and send the returned Bearer JWT."
    ),
    docs_url="/swagger/",
    redoc_url=None,
    openapi_url="/swagger/openapi.json",
    swagger_ui_parameters={
        "docExpansion": "none",
        "defaultModelsExpandDepth": -1,
        "displayRequestDuration": True,
        "filter": True,
        "persistAuthorization": True,
    },
    servers=[
        {"url": "/api", "description": "Production same-origin API proxy"},
        {"url": "http://localhost:8000", "description": "Local development"},
    ],
)
configure_openapi(app)
app.add_middleware(ApiUsageMiddleware)
# Added last so it wraps the others and is the outermost layer: the shift history needs
# to know whether a change came from the web or the mobile app before any handler runs.
app.add_middleware(ClientSourceMiddleware)
app.add_middleware(TimezoneMiddleware)

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse as StarletteJSONResponse


_MAINTENANCE_TTL_S = 5.0
_maintenance_cache = {"at": 0.0, "cfg": {"enabled": False}}


class MaintenanceModeMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        path = request.url.path or ""
        if (
            path.startswith("/auth/")
            or path in ("/", "/health", "/swagger/", "/swagger/openapi.json")
            or path.startswith("/admin/maintenance")
            or path.startswith("/admin/")
        ):
            return await call_next(request)
        try:
            import time
            now = time.monotonic()
            cfg = _maintenance_cache["cfg"]
            if now - float(_maintenance_cache["at"] or 0) >= _MAINTENANCE_TTL_S:
                from app.database import SessionLocal
                from app.services.admin_platform_ext_service import get_config
                db = SessionLocal()
                try:
                    cfg = get_config(db, "maintenance_mode", {"enabled": False}) or {"enabled": False}
                finally:
                    db.close()
                _maintenance_cache["at"] = now
                _maintenance_cache["cfg"] = cfg
            if cfg and cfg.get("enabled"):
                return StarletteJSONResponse(
                    status_code=503,
                    content={"detail": cfg.get("message") or "Platform is under maintenance"},
                )
        except Exception:
            pass
        return await call_next(request)


app.add_middleware(MaintenanceModeMiddleware)

origins = [o.strip() for o in settings.cors_origins.split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.get("/health")
def health():
    return {"ok": True, "service": "controlops-api"}


app.include_router(auth.router)
app.include_router(guards.router)
app.include_router(job_titles.router)
app.include_router(teams.router)
app.include_router(absence.router)
app.include_router(holidays.router)
app.include_router(sites.router)
app.include_router(bulk_io.router)
app.include_router(assignments.router)
app.include_router(upcoming_bookings.router)
app.include_router(overtime_requests.router)
app.include_router(rota_plans.router)
app.include_router(staff_requests.router)
app.include_router(clients.router)
app.include_router(sub_contractors.router)
app.include_router(main_contractors.router)
app.include_router(email.router)
app.include_router(subscriptions.router)
app.include_router(documents.router)
app.include_router(documents.legacy_router)
app.include_router(document_centre.router)
app.include_router(rates.router)
app.include_router(allowances.router)
app.include_router(special_days.router)
app.include_router(attendance.router)
app.include_router(payroll.router)
app.include_router(invoices.router)
app.include_router(payments.router)
app.include_router(credit_notes.router)
app.include_router(reports.router)
app.include_router(admin.router)
app.include_router(admin_ext.router)
app.include_router(admin_complete.router)
app.include_router(admin_trials.router)
app.include_router(admin_trials.tenant_router)
app.include_router(admin_refunds.router)
app.include_router(admin_server_monitor.router)
app.include_router(receipts.router)
app.include_router(roles.router)
app.include_router(modules.router)
app.include_router(users.router)
app.include_router(contractors.router)
app.include_router(company.router)
app.include_router(expenses.router)
app.include_router(sms.router)
app.include_router(leads.router)
app.include_router(marketing.router)
app.include_router(stripe_billing.router)
app.include_router(billing.router)
app.include_router(portal.router)
app.include_router(patrol.router)
app.include_router(incidents.router)
app.include_router(accident_reports.router)
app.include_router(occurrence_sheets.router)
app.include_router(tasks.router)
app.include_router(lone_worker.router)
app.include_router(live_support.router)
app.include_router(live_support.admin_router)
app.include_router(feedback.router)
app.include_router(feedback.admin_router)
app.include_router(client_errors.router)
app.include_router(assistant.router)
app.include_router(search.router)
app.include_router(finance_ext.router)
app.include_router(client_receipts.router)
app.include_router(recycle_bin.router)

# The uploads directory is deliberately NOT mounted as static files. It holds guard
# documents, incident photos and patrol scans, so serving it publicly would let anyone
# holding a URL read another tenant's files with no login and no permission check.
# Every upload is reachable only through an authenticated, tenant-scoped route:
#   guard documents   -> GET /documents/{doc_id}/file
#   incident photos   -> GET /incidents/{incident_id}/attachments/{attachment_id}/file
#   patrol scans      -> GET /patrol/logs/{log_id}/photo
#   company logo      -> GET /auth/company-logo
#   guard photo       -> GET /guards/{guard_id}/photo
_uploads = os.path.join(os.path.dirname(os.path.dirname(__file__)), "uploads")
os.makedirs(_uploads, exist_ok=True)

from fastapi import Request
from fastapi.responses import JSONResponse
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
import traceback
import logging

_log = logging.getLogger("controlops")


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    if isinstance(exc, (StarletteHTTPException, RequestValidationError)):
        if isinstance(exc, StarletteHTTPException):
            return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})
        return JSONResponse(status_code=422, content={"detail": exc.errors()})
    _log.exception("Unhandled error on %s %s", request.method, request.url.path)
    from app.services import error_reporting

    status_code, message, error_code, severity = error_reporting.classify(exc)
    from starlette.concurrency import run_in_threadpool

    ref = await run_in_threadpool(
        error_reporting.report,
        request,
        exc,
        severity=severity,
        error_code=error_code,
        status_code=status_code,
    )
    return JSONResponse(
        status_code=status_code,
        content={
            "detail": f"{message} (Reference: {ref})" if ref else message,
            "code": error_code,
            "reference": ref,
        },
    )


@app.get("/")
def root():
    return {"message": "ControlOps API"}
