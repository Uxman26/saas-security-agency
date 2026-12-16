from datetime import date, timedelta
from typing import List, Optional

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
    UsageSummaryResponse,
)
from app.services import (
    dashboard_insights_service,
    report_service,
    staff_report_service,
    reports_hub_service,
    export_service,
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


@router.get("/staff/shift-hours")
def staff_shift_hours(
    start_date: date,
    end_date: date,
    guard_id: Optional[int] = None,
    site_id: Optional[int] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("reports", "staff_reports")),
):
    return staff_report_service.shift_hours_report(
        db, current_user.id, start_date, end_date, guard_id=guard_id, site_id=site_id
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
        rota_plan_id=rota_plan_id,
        action=action,
        actor_user_id=user_id,
        source=source,
        limit=limit,
    )


@router.get("/shift-history/actions")
def shift_history_actions(
    current_user: User = Depends(require_internal_module("reports", "shift_history_reports")),
):
    """The action codes the history can contain, with their display labels."""
    return [{"value": k, "label": v} for k, v in shift_audit_service.ACTION_LABELS.items()]


@router.get("/financial/invoices")
def financial_invoices(start_date: date, end_date: date, db: Session = Depends(get_db), current_user: User = Depends(require_internal_module("reports", "financial_reports"))):
    return reports_hub_service.financial_invoice_rows(db, current_user.id, start_date, end_date)


@router.get("/subscription/summary", response_model=SubscriptionReportSummary)
def subscription_summary(db: Session = Depends(get_db), current_user: User = Depends(require_internal_module("reports", "subscription_reports"))):
    return SubscriptionReportSummary(**reports_extended_service.subscription_summary(db, current_user.id))


@router.get("/subscription/invoices")
def subscription_invoices(start_date: date, end_date: date, db: Session = Depends(get_db), current_user: User = Depends(require_internal_module("reports", "subscription_reports"))):
    return reports_extended_service.subscription_invoice_rows(db, current_user.id, start_date, end_date)


@router.get("/usage/logins")
def usage_logins(start_date: date, end_date: date, db: Session = Depends(get_db), current_user: User = Depends(require_internal_module("reports", "usage_reports"))):
    return reports_extended_service.login_report_rows(db, current_user.id, start_date, end_date)


@router.get("/usage/summary", response_model=UsageSummaryResponse)
def usage_summary(start_date: date, end_date: date, db: Session = Depends(get_db), current_user: User = Depends(require_internal_module("reports", "usage_reports"))):
    return UsageSummaryResponse(**reports_extended_service.usage_summary(db, current_user.id, start_date, end_date))


def _export_response(data: bytes, fmt: str, filename: str):
    media = {"csv": "text/csv", "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "pdf": "application/pdf"}
    return Response(data, media_type=media.get(fmt, "application/octet-stream"), headers={"Content-Disposition": f'attachment; filename="{filename}"'})


@router.get("/export/{report_type}")
def export_report(
    report_type: str,
    start_date: date,
    end_date: date,
    format: str = "csv",
    guard_id: Optional[int] = None,
    site_id: Optional[int] = None,
    group_by: str = "guard",
    action: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_internal_module("reports", "export")),
):
    fmt = format.lower()
    if fmt not in ("csv", "xlsx", "pdf"):
        raise HTTPException(status_code=400, detail="Invalid format")
    type_perm = {
        "attendance": "reports.attendance_reports",
        "shift-hours": "reports.staff_reports",
        "staff-monthly": "reports.staff_reports",
        "shift-overtime": "reports.view",
        "shift-early-finish": "reports.view",
        "shift-lateness": "reports.view",
        "shift-history": "reports.shift_history_reports",
        "invoices": "reports.financial_reports",
        "subscription": "reports.subscription_reports",
        "login-logs": "reports.usage_reports",
        "sms": "reports.usage_reports",
    }.get(report_type)
    if type_perm and not user_has_permission_db(db, current_user, type_perm):
        raise HTTPException(status_code=403, detail="Insufficient permissions")
    title = f"{report_type} report"
    columns: list[tuple[str, str]] = []
    rows: list[dict] = []
    if report_type == "attendance":
        rows = staff_report_service.attendance_report_rows(db, current_user.id, start_date, end_date, guard_id)
        columns = [("guard", "Guard"), ("site", "Site"), ("date", "Date"), ("shift", "Shift"), ("hours", "Scheduled hours"), ("actual_hours", "Actual hours"), ("status", "Status"), ("late_minutes", "Late mins")]
    elif report_type == "invoices":
        rows = reports_hub_service.financial_invoice_rows(db, current_user.id, start_date, end_date)
        columns = [("invoice_id", "Invoice"), ("period_end", "Period end"), ("total", "Total"), ("amount_paid", "Paid"), ("balance", "Balance"), ("status", "Status"), ("due_date", "Due")]
    elif report_type == "staff-monthly":
        if group_by not in ("guard", "site", "client", "site_client"):
            group_by = "guard"
        data = staff_report_service.staff_monthly_report(db, current_user.id, start_date, end_date, group_by)
        if group_by == "guard":
            rows = data["by_employee"]
            columns = [("guard_name", "Employee"), ("total_hours", "Hours"), ("late_arrivals", "Late"), ("overtime_hours", "Overtime"), ("committed_hours", "Committed")]
        else:
            rows = data["grouped_summary"]
            columns = [("key", "Group"), ("total_shifts", "Shifts"), ("total_hours", "Hours"), ("guard_count", "Staff")]
        title = "Monthly staff summary"
    elif report_type == "shift-hours":
        data = staff_report_service.shift_hours_report(
            db, current_user.id, start_date, end_date, guard_id=guard_id, site_id=site_id
        )
        # Per-shift detail so exported hours match each shift (not a padded staff list of zeros)
        rows = data["shifts"]
        columns = [
            ("guard", "Employee"),
            ("site", "Site"),
            ("date", "Date"),
            ("shift_start", "Start"),
            ("shift_end", "End"),
            ("break_minutes", "Break mins"),
            ("hours", "Hours"),
            ("status", "Status"),
        ]
        title = "Shift hours detail"
    elif report_type == "shift-overtime":
        rows = shift_adjustment_service.overtime_report_rows(db, current_user.id, start_date, end_date, guard_id)
        columns = [
            ("date", "Date"),
            ("guard", "Employee"),
            ("site", "Site"),
            ("shift_start", "Start"),
            ("scheduled_end", "Scheduled end"),
            ("new_end", "New end"),
            ("extra_minutes", "Extra mins"),
            ("reason", "Reason"),
            ("recorded_by", "Recorded by"),
            ("recorded_at", "Recorded at"),
        ]
        title = "Overtime report"
    elif report_type == "shift-early-finish":
        rows = shift_adjustment_service.early_finish_report_rows(db, current_user.id, start_date, end_date, guard_id)
        columns = [
            ("date", "Date"),
            ("guard", "Employee"),
            ("site", "Site"),
            ("shift_start", "Start"),
            ("scheduled_end", "Scheduled end"),
            ("actual_end", "Actual end"),
            ("early_minutes", "Early mins"),
            ("reason", "Reason"),
            ("recorded_by", "Recorded by"),
            ("recorded_at", "Recorded at"),
        ]
        title = "Finished early report"
    elif report_type == "shift-lateness":
        rows = shift_adjustment_service.lateness_report_rows(db, current_user.id, start_date, end_date, guard_id)
        columns = [
            ("date", "Date"),
            ("guard", "Employee"),
            ("site", "Site"),
            ("scheduled_start", "Scheduled start"),
            ("actual_start", "Actual start"),
            ("late_minutes", "Late mins"),
            ("note", "Note"),
            ("recorded_by", "Recorded by"),
            ("recorded_at", "Recorded at"),
        ]
        title = "Lateness report"
    elif report_type == "shift-history":
        rows = shift_audit_service.shift_history_rows(
            db,
            current_user.id,
            start_date,
            end_date,
            guard_id=guard_id,
            site_id=site_id,
            action=action,
            limit=5000,
        )
        columns = [
            ("action_date", "Date"),
            ("action_time", "Time"),
            ("action_label", "Action"),
            ("shift_ref", "Shift ref"),
            ("rota_name", "Rota"),
            ("site", "Site"),
            ("guard", "Staff"),
            ("shift_date", "Shift date"),
            ("previous_values", "Previous values"),
            ("new_values", "New values"),
            ("user", "Changed by"),
            ("user_email", "User email"),
            ("user_role", "User role"),
            ("source", "Source"),
        ]
        title = "Shift history"
    elif report_type == "login-logs":
        rows = reports_extended_service.login_report_rows(db, current_user.id, start_date, end_date)
        columns = [("login_at", "Login at"), ("email", "Email"), ("full_name", "Name"), ("status", "Status"), ("ip_address", "IP")]
        title = "Login activity"
    elif report_type == "subscription":
        rows = reports_extended_service.subscription_invoice_rows(db, current_user.id, start_date, end_date)
        columns = [("invoice_number", "Invoice"), ("tier", "Plan"), ("total", "Total"), ("amount_paid", "Paid"), ("status", "Status"), ("due_date", "Due")]
        title = "Subscription invoices"
    elif report_type == "sms":
        from app.services import sms_service

        logs = sms_service.list_sms_logs(db, current_user.id, 500, start_date=start_date, end_date=end_date)
        rows = [
            {
                "recipient": l.recipient,
                "status": l.status,
                "sent_at": l.sent_at.isoformat() if l.sent_at else "",
                "body": (l.body or "")[:80],
            }
            for l in logs
        ]
        columns = [("sent_at", "Sent"), ("recipient", "Recipient"), ("status", "Status"), ("body", "Message")]
        title = "SMS logs"
    else:
        raise HTTPException(status_code=404, detail="Unknown report type")
    if fmt == "csv":
        body = export_service.to_csv(rows, columns)
    elif fmt == "xlsx":
        body = export_service.to_xlsx(rows, columns, report_type)
    else:
        body = export_service.to_pdf_table(title, rows, columns)
    return _export_response(body, fmt, f"{report_type}-{start_date}-{end_date}.{fmt}")
