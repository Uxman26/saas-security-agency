from datetime import date, timedelta
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from sqlalchemy.orm import Session

from app.services.timezone_service import today_in_zone as _today_in_zone
from app.database import get_db
from app.models import User
from app.rbac import require_internal_module, require_module, user_has_permission_db
from app.schemas import (
    DashboardOverview,
    ComplianceAlert,
    ContractExpiryAlert,
    MissedAttendanceSummary,
    ReportsHubResponse,
    ShiftHistoryRow,
    StaffIndividualReportResponse,
    StaffMonthlyReportResponse,
    SubscriptionReportSummary,
)
from app.services.company_service import get_company_by_user_id
from app.services.shift_hours_breakdown import ContractorNames
from app.services import (
    dashboard_insights_service,
    report_service,
    staff_report_service,
    reports_hub_service,
    report_document_service,
    report_export_service,
    reports_extended_service,
    shift_adjustment_service,
    shift_audit_service,
    missed_attendance_service,
)

router = APIRouter(prefix="/reports", tags=["reports"])


@router.get("/dashboard", response_model=DashboardOverview)
def dashboard_stats(db: Session = Depends(get_db), current_user: User = Depends(require_internal_module("reports", "view"))):
    return report_service.get_dashboard_overview(db, current_user.id)


@router.get("/dashboard/insights")
def dashboard_insights(
    start: Optional[date] = None,
    end: Optional[date] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("reports", "view")),
):
    end = end or _today_in_zone()
    start = start or end - timedelta(days=29)
    if start > end:
        raise HTTPException(status_code=422, detail="start must be on or before end")
    if (end - start).days > 366:
        raise HTTPException(status_code=422, detail="Range cannot exceed one year")
    return dashboard_insights_service.get_dashboard_insights(db, current_user, start, end)
@router.get("/missed-attendance", response_model=MissedAttendanceSummary)
def missed_attendance_report(
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    limit: Optional[int] = 500,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_module("attendance", "view")),
):
    """Missed Clock-In / Clock-Out summary (active rotas). Safe path for mobile clients.

    Controllers/admins with attendance.view (or equivalent via role matrix) see company
    scope; staff portal users are hard-scoped to their linked guard inside the service.
    """
    return missed_attendance_service.list_missed_attendance(
        db,
        current_user.id,
        start_date=start_date,
        end_date=end_date,
        limit=max(1, min(int(limit or 500), 1000)),
    )


@router.get("/compliance", response_model=List[ComplianceAlert])
def compliance_alerts(days: int = 30, db: Session = Depends(get_db), current_user: User = Depends(require_internal_module("reports", "compliance_view"))):
    return report_service.get_compliance_alerts(db, current_user.id, days)


@router.get("/contracts-expiring", response_model=List[ContractExpiryAlert])
def contracts_expiring(days: int = 30, db: Session = Depends(get_db), current_user: User = Depends(require_internal_module("reports", "contracts_expiring_view"))):
    return report_service.get_contract_expiry_alerts(db, current_user.id, days)


@router.get("/hub", response_model=ReportsHubResponse)
def reports_hub(start_date: date, end_date: date, db: Session = Depends(get_db), current_user: User = Depends(require_internal_module("reports", "view"))):
    return ReportsHubResponse(**reports_hub_service.reports_hub(db, current_user.id, start_date, end_date))


@router.get("/clients")
def report_clients(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("reports", "view")),
):
    """Names for the Client filter, so a report user does not also need the Clients module."""
    return staff_report_service.report_clients(db, current_user.id)


@router.get("/staff/shift-hours")
def staff_shift_hours(
    start_date: date,
    end_date: date,
    guard_id: Optional[int] = None,
    site_id: Optional[int] = None,
    client_id: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("reports", "staff_reports")),
):
    return staff_report_service.shift_hours_report(
        db, current_user.id, start_date, end_date, guard_id=guard_id, site_id=site_id, client_id=client_id
    )


@router.get("/staff/monthly", response_model=StaffMonthlyReportResponse)
def staff_monthly(start_date: date, end_date: date, group_by: str = "guard", db: Session = Depends(get_db), current_user: User = Depends(require_internal_module("reports", "staff_reports"))):
    if group_by not in ("guard", "site", "client", "site_client"):
        group_by = "guard"
    return StaffMonthlyReportResponse(**staff_report_service.staff_monthly_report(db, current_user.id, start_date, end_date, group_by))


@router.get("/staff/{guard_id}", response_model=StaffIndividualReportResponse)
def staff_individual(guard_id: int, start_date: date, end_date: date, db: Session = Depends(get_db), current_user: User = Depends(require_internal_module("reports", "staff_reports"))):
    data = staff_report_service.staff_individual_report(db, current_user.id, guard_id, start_date, end_date)
    if not data:
        raise HTTPException(status_code=404, detail="Staff not found")
    return StaffIndividualReportResponse(**data)


@router.get("/attendance")
def attendance_report(start_date: date, end_date: date, guard_id: Optional[int] = None, db: Session = Depends(get_db), current_user: User = Depends(require_internal_module("reports", "attendance_reports"))):
    return staff_report_service.attendance_report_rows(db, current_user.id, start_date, end_date, guard_id)


@router.get("/shift-overtime")
def shift_overtime_report(
    start_date: date,
    end_date: date,
    guard_id: Optional[int] = None,
    db: Session = Depends(get_db),
    # Match the mobile menu gate (rep.read / reports.view). Controllers who can open
    # Shift adjustments must be able to load overtime; the finer shift_variance tick
    # alone was rejecting roles that only hold reports.view.
    current_user: User = Depends(require_internal_module("reports", "view")),
):
    return shift_adjustment_service.overtime_report_rows(db, current_user.id, start_date, end_date, guard_id)


@router.get("/shift-early-finish")
def shift_early_finish_report(
    start_date: date,
    end_date: date,
    guard_id: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("reports", "view")),
):
    return shift_adjustment_service.early_finish_report_rows(db, current_user.id, start_date, end_date, guard_id)


@router.get("/shift-lateness")
def shift_lateness_report(
    start_date: date,
    end_date: date,
    guard_id: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("reports", "view")),
):
    return shift_adjustment_service.lateness_report_rows(db, current_user.id, start_date, end_date, guard_id)


@router.get("/shift-history", response_model=List[ShiftHistoryRow])
def shift_history_report(
    start_date: date,
    end_date: date,
    guard_id: Optional[int] = None,
    site_id: Optional[int] = None,
    client_id: Optional[int] = None,
    rota_plan_id: Optional[int] = None,
    action: Optional[str] = None,
    user_id: Optional[int] = None,
    source: Optional[str] = None,
    limit: int = 1000,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("reports", "shift_history_reports")),
):
    """Audit trail of every shift change in the period, newest first.

    Read-only by design: there is no endpoint that edits or removes these rows, so a
    normal user cannot alter the history from either the web or the mobile app. Filter
    a single day by passing the same date as start_date and end_date.
    """
    return shift_audit_service.shift_history_rows(
        db,
        current_user.id,
        start_date,
        end_date,
        guard_id=guard_id,
        site_id=site_id,
        client_id=client_id,
        rota_plan_id=rota_plan_id,
        action=action,
        actor_user_id=user_id,
        source=source,
        limit=limit,
    )


@router.get("/shift-history/summary")
def shift_history_summary(
    start_date: date,
    end_date: date,
    guard_id: Optional[int] = None,
    site_id: Optional[int] = None,
    client_id: Optional[int] = None,
    action: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("reports", "shift_history_reports")),
):
    """Total rota hours, and hours and changes per site, for the same filters."""
    return shift_audit_service.shift_history_summary(
        db,
        current_user.id,
        start_date,
        end_date,
        guard_id=guard_id,
        site_id=site_id,
        client_id=client_id,
        action=action,
    )


@router.get("/shift-history/actions")
def shift_history_actions(
    current_user: User = Depends(require_internal_module("reports", "shift_history_reports")),
):
    """The action codes the history can contain, with their display labels."""
    return [{"value": k, "label": v} for k, v in shift_audit_service.ACTION_LABELS.items()]


@router.get("/financial/invoices")
def financial_invoices(start_date: date, end_date: date, date_by: Literal["due", "invoiced", "service", "month"] = "service", db: Session = Depends(get_db), current_user: User = Depends(require_internal_module("reports", "financial_reports"))):
    return reports_hub_service.financial_invoice_rows(db, current_user.id, start_date, end_date, date_by)


@router.get("/subscription/summary", response_model=SubscriptionReportSummary)
def subscription_summary(db: Session = Depends(get_db), current_user: User = Depends(require_internal_module("reports", "subscription_reports"))):
    return SubscriptionReportSummary(**reports_extended_service.subscription_summary(db, current_user.id))


@router.get("/subscription/invoices")
def subscription_invoices(start_date: date, end_date: date, db: Session = Depends(get_db), current_user: User = Depends(require_internal_module("reports", "subscription_reports"))):
    return reports_extended_service.subscription_invoice_rows(db, current_user.id, start_date, end_date)


@router.get("/usage/logins")
def usage_logins(start_date: date, end_date: date, db: Session = Depends(get_db), current_user: User = Depends(require_internal_module("reports", "usage_reports"))):
    return reports_extended_service.login_report_rows(db, current_user.id, start_date, end_date)


def _export_response(data: bytes, fmt: str, filename: str):
    media = {"csv": "text/csv", "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "pdf": "application/pdf"}
    return Response(data, media_type=media.get(fmt, "application/octet-stream"), headers={"Content-Disposition": f'attachment; filename="{filename}"'})


REPORT_PERMISSIONS = {
    "attendance": "reports.attendance_reports",
    "shift-hours": "reports.staff_reports",
    "staff-monthly": "reports.staff_reports",
    "contract-overtime": "reports.staff_reports",
    "shift-overtime": "reports.view",
    "shift-early-finish": "reports.view",
    "shift-lateness": "reports.view",
    "shift-history": "reports.shift_history_reports",
    "month-overview": "reports.financial_reports",
    "invoices": "reports.financial_reports",
    "subscription": "reports.subscription_reports",
    "login-logs": "reports.usage_reports",
    "sms": "reports.usage_reports",
}


def _report_doc(
    report_type: str,
    start_date: date,
    end_date: date,
    guard_id: Optional[int] = None,
    site_id: Optional[int] = None,
    client_id: Optional[int] = None,
    main_contractor: Optional[str] = None,
    sub_contractor: Optional[str] = None,
    group_by: str = "guard",
    action: Optional[str] = None,
    date_by: Literal["due", "invoiced", "service", "month"] = "service",
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("reports", "view")),
) -> report_document_service.ReportDoc:
    """The report both the screen and the downloads are drawn from."""
    if report_type not in REPORT_PERMISSIONS:
        raise HTTPException(status_code=404, detail="Unknown report type")
    if not user_has_permission_db(db, current_user, REPORT_PERMISSIONS[report_type]):
        raise HTTPException(status_code=403, detail="Insufficient permissions")
    if start_date > end_date:
        raise HTTPException(status_code=422, detail="start_date must be on or before end_date")
    doc = report_document_service.build(
        db,
        current_user.id,
        report_type,
        start_date,
        end_date,
        guard_id=guard_id,
        site_id=site_id,
        client_id=client_id,
        main_contractor=main_contractor,
        sub_contractor=sub_contractor,
        group_by=group_by if group_by in report_document_service.GROUPS else "guard",
        action=action,
        date_by=date_by,
    )
    if doc is None:
        raise HTTPException(status_code=404, detail="Unknown report type")
    doc.prepared_by = (current_user.full_name or "").strip()
    return doc


@router.get("/contractors")
def report_contractors(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("reports", "view")),
):
    """Contractor names for the report filters: ``main`` and ``sub``."""
    company = get_company_by_user_id(db, current_user.id)
    names = ContractorNames(db, company.id)
    return {kind: names.all(kind) for kind in ("main", "sub")}


@router.get("/view/{report_type}")
def view_report(doc: report_document_service.ReportDoc = Depends(_report_doc)):
    """A report as headline figures and tables, the same ones its downloads hold."""
    return report_document_service.as_json(doc)


@router.get("/export/{report_type}")
def export_report(
    report_type: str,
    format: str = "csv",
    doc: report_document_service.ReportDoc = Depends(_report_doc),
    _: User = Depends(require_internal_module("reports", "export")),
):
    fmt = format.lower()
    if fmt not in ("csv", "xlsx", "pdf"):
        raise HTTPException(status_code=400, detail="Invalid format")
    return _export_response(
        report_export_service.render(doc, fmt), fmt, f"{report_type}-{doc.start}-{doc.end}.{fmt}"
    )
