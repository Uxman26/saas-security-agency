"""What each report contains: its headline figures, tables and columns.

One description per report, drawn as CSV, Excel or PDF by ``report_export_service``, so
the three downloads always hold the same rows and totals.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from typing import Any, Optional

from sqlalchemy.orm import Session

from app.models import Client, Guard, Site
from app.services import (
    reports_extended_service,
    reports_hub_service,
    shift_adjustment_service,
    shift_audit_service,
    staff_report_service,
)
from app.services.company_service import get_company_by_user_id

HISTORY_LIMIT = 5000
LOG_LIMIT = 500


@dataclass(frozen=True)
class Col:
    key: str
    label: str
    # text, date, datetime, money, hours, int or status
    kind: str = "text"
    # Share of a PDF row's width.
    width: float = 1.0


@dataclass
class Section:
    title: str
    columns: list[Col]
    rows: list[dict[str, Any]]
    # Values for the totals row, by column key.
    totals: Optional[dict[str, Any]] = None


@dataclass
class ReportDoc:
    title: str
    company: str
    start: date
    end: date
    zone: Any
    # The last section holds the full detail; it is the one a CSV file contains.
    sections: list[Section]
    filters: list[tuple[str, str]] = field(default_factory=list)
    summary: list[tuple[str, Any, str]] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    # The letterhead: the company record (for its logo), its contact lines, and who ran it.
    issuer: Any = None
    contact: list[str] = field(default_factory=list)
    prepared_by: str = ""


def company_contact(company) -> list[str]:
    """Address, contact and registration lines for the letterhead; blank details are left out."""
    from app.services.invoice_pdf import company_full_address

    def filled(*parts: tuple[str, Any]) -> str:
        return "  |  ".join(f"{label}{str(v).strip()}" for label, v in parts if str(v or "").strip())

    lines = [
        ", ".join(x.strip(" ,") for x in company_full_address(company).splitlines() if x.strip(" ,")),
        filled(("", company.phone), ("", company.email), ("", company.website)),
        filled(("Company no. ", company.registration_number), ("VAT no. ", company.vat_number)),
    ]
    return [x for x in lines if x]


STATUS_LABELS = {
    "on_time": "On time",
    "late": "Late",
    "absent": "Absent",
    "no_show": "No show",
    "cancelled": "Cancelled",
    "cancelled_paid": "Cancelled (paid)",
    "last_min_cover": "Last-minute booking",
    "early_leave": "Finished early",
    "early_finish": "Finished early",
    "booked_off": "Clocked out",
    "completed": "Clocked out",
}


def status_label(value: Any) -> str:
    raw = str(value or "").strip()
    return STATUS_LABELS.get(raw.lower()) or raw.replace("_", " ").capitalize()


def _sum(rows: list[dict], key: str) -> float:
    return round(sum(float(r.get(key) or 0) for r in rows), 2)


def _distinct(rows: list[dict], key: str) -> int:
    return len({r.get(key) for r in rows if r.get(key)})


def _hours_summary(data: dict) -> list[tuple[str, Any, str]]:
    return [
        ("Hours worked", data["total_actual_hours"], "hours"),
        ("Scheduled hours", data["total_scheduled_hours"], "hours"),
        ("Shifts", data["total_shifts"], "int"),
        ("Staff", data["total_staff"], "int"),
        ("Sites", data["total_sites"], "int"),
    ]


def _site_section(data: dict, *, changes: bool = False) -> Section:
    cols = [
        Col("site", "Site", width=2.4),
        Col("client", "Client", width=2),
        Col("shifts", "Shifts", "int"),
        Col("staff_count", "Staff", "int"),
        Col("scheduled_hours", "Scheduled hours", "hours", 1.2),
        Col("actual_hours", "Hours worked", "hours", 1.2),
    ]
    totals = {
        "site": "Total",
        "shifts": data["total_shifts"],
        "staff_count": data["total_staff"],
        "scheduled_hours": data["total_scheduled_hours"],
        "actual_hours": data["total_actual_hours"],
    }
    if changes:
        cols.append(Col("changes", "Changes logged", "int", 1.2))
        totals["changes"] = sum(r["changes"] for r in data["by_site"])
    return Section("Hours by site", cols, data["by_site"], totals)


ADJUSTMENT_REPORTS = {
    # type: (title, rows function, minutes column, its label, the time columns)
    "shift-overtime": (
        "Overtime",
        "overtime_report_rows",
        "extra_minutes",
        "Extra mins",
        [Col("shift_start", "Start"), Col("scheduled_end", "Scheduled end"), Col("new_end", "New end")],
        Col("reason", "Reason", width=2.4),
    ),
    "shift-early-finish": (
        "Finished early",
        "early_finish_report_rows",
        "early_minutes",
        "Early mins",
        [Col("shift_start", "Start"), Col("scheduled_end", "Scheduled end"), Col("actual_end", "Actual end")],
        Col("reason", "Reason", width=2.4),
    ),
    "shift-lateness": (
        "Lateness",
        "lateness_report_rows",
        "late_minutes",
        "Late mins",
        [Col("scheduled_start", "Scheduled start"), Col("actual_start", "Actual start")],
        Col("note", "Note", width=2.4),
    ),
}


def build(
    db: Session,
    user_id: int,
    report_type: str,
    start: date,
    end: date,
    *,
    guard_id: Optional[int] = None,
    site_id: Optional[int] = None,
    client_id: Optional[int] = None,
    group_by: str = "guard",
    action: Optional[str] = None,
    date_by: str = "service",
) -> Optional[ReportDoc]:
    """The finished report, or None when ``report_type`` is not a known report."""
    from app.services.rota_service import _company_zone

    company = get_company_by_user_id(db, user_id)
    summary: list[tuple[str, Any, str]] = []
    notes: list[str] = []
    filters: list[tuple[str, str]] = []

    def named(label: str, model, row_id: Optional[int], attr: str = "name") -> None:
        if row_id:
            row = db.query(model).filter(model.id == row_id, model.company_id == company.id).first()
            filters.append((label, getattr(row, attr) if row else "Not found"))

    if report_type in ("attendance", "shift-hours", "shift-history", *ADJUSTMENT_REPORTS):
        named("Staff", Guard, guard_id, "full_name")
    if report_type in ("shift-hours", "shift-history"):
        named("Client", Client, client_id)
        named("Site", Site, site_id)

    if report_type == "attendance":
        title = "Attendance"
        rows = staff_report_service.attendance_report_rows(db, user_id, start, end, guard_id)
        counts = {s: sum(1 for r in rows if r["status"] == s) for s in ("late", "absent", "no_show")}
        summary = [
            ("Shifts", len(rows), "int"),
            ("Scheduled hours", _sum(rows, "hours"), "hours"),
            ("Hours worked", _sum(rows, "actual_hours"), "hours"),
            ("Late", counts["late"], "int"),
            ("Absent / no show", counts["absent"] + counts["no_show"], "int"),
        ]
        sections = [
            Section(
                "Shifts",
                [
                    Col("date", "Date", "date", 1.1),
                    Col("guard", "Employee", width=2),
                    Col("site", "Site", width=2),
                    Col("shift_start", "Start", width=0.7),
                    Col("shift_end", "End", width=0.7),
                    Col("hours", "Scheduled hours", "hours"),
                    Col("actual_hours", "Hours worked", "hours"),
                    Col("outcome", "Status", "status", 1.3),
                    Col("late_minutes", "Late mins", "int", 0.8),
                ],
                rows,
                {"date": "Total", "hours": _sum(rows, "hours"), "actual_hours": _sum(rows, "actual_hours")},
            )
        ]
    elif report_type == "shift-hours":
        title = "Shift hours"
        data = staff_report_service.shift_hours_report(
            db, user_id, start, end, guard_id=guard_id, site_id=site_id, client_id=client_id
        )
        summary = _hours_summary(data)
        sections = [
            _site_section(data),
            Section(
                "Shift detail",
                [
                    Col("date", "Date", "date", 1.1),
                    Col("guard", "Employee", width=2),
                    Col("client", "Client", width=1.6),
                    Col("site", "Site", width=2),
                    Col("shift_start", "Start", width=0.7),
                    Col("shift_end", "End", width=0.7),
                    Col("break_minutes", "Break mins", "int", 0.8),
                    Col("hours", "Scheduled hours", "hours"),
                    Col("actual_hours", "Hours worked", "hours"),
                    Col("outcome", "Status", "status", 1.3),
                ],
                data["shifts"],
                {
                    "date": "Total",
                    "hours": data["total_scheduled_hours"],
                    "actual_hours": data["total_actual_hours"],
                },
            ),
        ]
    elif report_type == "shift-history":
        title = "Shift history"
        if action:
            filters.append(("Action", shift_audit_service.action_label(action)))
        rows = shift_audit_service.shift_history_rows(
            db, user_id, start, end, limit=HISTORY_LIMIT,
            guard_id=guard_id, site_id=site_id, client_id=client_id, action=action,
        )
        data = shift_audit_service.shift_history_summary(
            db, user_id, start, end, guard_id=guard_id, site_id=site_id, client_id=client_id, action=action
        )
        sections = []
        summary = [("Changes logged", data["total_changes"], "int")]
        if client_id:
            summary += _hours_summary(data)
            sections.append(_site_section(data, changes=True))
            notes.append(
                "Hours are for shifts dated in this period, as the rota stands now. "
                "Changes are counted by the day they were made."
            )
        if data["total_changes"] > len(rows):
            notes.append(f"Showing the latest {len(rows)} of {data['total_changes']} changes. Pick a shorter period to see the rest.")
        sections.append(
            Section(
                "Changes",
                [
                    Col("created_at", "Changed at", "datetime", 1.2),
                    Col("action_label", "Action", width=1.4),
                    Col("site", "Site", width=1.4),
                    Col("guard", "Staff", width=1.4),
                    Col("shift_date", "Shift date", "date", 1.1),
                    Col("previous_values", "Before", width=2.2),
                    Col("new_values", "After", width=2.2),
                    Col("user", "Changed by", width=1.3),
                    Col("user_email", "User email", width=0),
                    Col("user_role", "User role", width=0),
                    Col("rota_name", "Rota", width=0),
                    Col("shift_ref", "Shift ref", width=0),
                    Col("source", "Source", width=0),
                ],
                rows,
            )
        )
    elif report_type in ADJUSTMENT_REPORTS:
        title, fn, mins, mins_label, times, reason = ADJUSTMENT_REPORTS[report_type]
        rows = getattr(shift_adjustment_service, fn)(db, user_id, start, end, guard_id)
        total = int(_sum(rows, mins))
        summary = [
            ("Entries", len(rows), "int"),
            ("Staff", _distinct(rows, "guard"), "int"),
            (f"Total {mins_label.lower()}", total, "int"),
            ("Total hours", round(total / 60, 2), "hours"),
        ]
        sections = [
            Section(
                title,
                [
                    Col("date", "Date", "date", 1.1),
                    Col("guard", "Employee", width=1.8),
                    Col("site", "Site", width=1.8),
                    *times,
                    Col(mins, mins_label, "int"),
                    reason,
                    Col("recorded_by", "Recorded by", width=1.5),
                    Col("recorded_at", "Recorded at", "datetime", 1.3),
                ],
                rows,
                {"date": "Total", mins: total},
            )
        ]
    elif report_type in ("staff-monthly", "contract-overtime"):
        overtime = report_type == "contract-overtime"
        group_by = "guard" if overtime else group_by
        title = "Contract overtime" if overtime else "Monthly summary"
        data = staff_report_service.staff_monthly_report(db, user_id, start, end, group_by)
        if group_by == "guard":
            rows = data["by_employee"]
            if overtime:
                rows = [r for r in rows if float(r.get("overtime_hours") or 0) > 0]
            summary = [
                ("Employees", len(rows), "int"),
                ("Total hours", _sum(rows, "total_hours"), "hours"),
                ("Overtime hours", _sum(rows, "overtime_hours"), "hours"),
                ("Late arrivals", int(_sum(rows, "late_arrivals")), "int"),
            ]
            cols = [
                Col("guard_name", "Employee", width=2.5),
                Col("committed_hours", "Contracted hours", "hours"),
                Col("total_hours", "Scheduled hours", "hours"),
                Col("overtime_hours", "Overtime hours", "hours"),
                Col("late_arrivals", "Late arrivals", "int"),
            ]
            totals = {"guard_name": "Total"} | {
                k: _sum(rows, k) for k in ("committed_hours", "total_hours", "overtime_hours", "late_arrivals")
            }
        else:
            rows = data["grouped_summary"]
            label = {"site": "Site", "client": "Client", "site_client": "Client and site"}[group_by]
            filters.append(("Grouped by", label))
            shifts = int(_sum(rows, "total_shifts"))
            summary = [
                ({"site": "Sites", "client": "Clients"}.get(group_by, "Groups"), len(rows), "int"),
                ("Shifts", shifts, "int"),
                ("Total hours", _sum(rows, "total_hours"), "hours"),
            ]
            cols = [
                Col("key", label, width=3),
                Col("total_shifts", "Shifts", "int"),
                Col("guard_count", "Staff", "int"),
                Col("total_hours", "Scheduled hours", "hours"),
            ]
            totals = {"key": "Total", "total_shifts": shifts, "total_hours": _sum(rows, "total_hours")}
        sections = [Section(title, cols, rows, totals)]
    elif report_type == "invoices":
        title = "Invoice"
        rows = reports_hub_service.financial_invoice_rows(db, user_id, start, end, date_by)
        basis = reports_hub_service.INVOICE_DATE_BASES[date_by]
        filters.append(("Invoices by", basis))
        issued = [r for r in rows if r["issued"]]
        money = ("subtotal", "tax_amount", "total", "amount_paid", "credit_applied", "balance")
        # One currency only: adding pounds to euros would print a figure that means nothing.
        currencies = {r["currency"] for r in rows}
        same_currency = len(currencies) <= 1
        summary = [("Invoices", len(rows), "int")]
        if same_currency:
            unit = f"money:{next(iter(currencies), 'GBP')}"
            summary += [
                ("Invoiced", _sum(issued, "total"), unit),
                ("Paid", _sum(issued, "amount_paid"), unit),
                ("Outstanding", _sum(issued, "balance"), unit),
            ]
        else:
            notes.append("These invoices use more than one currency, so no combined total is shown.")
        if len(issued) < len(rows):
            notes.append("Totals leave out draft and cancelled invoices.")
        notes.append(f"Invoices are included when their {basis.lower()} falls in this period.")
        sections = [
            Section(
                "Invoices",
                [
                    Col("invoice_number", "Invoice no.", width=1.3),
                    Col("billed_to", "Billed to", width=1.8),
                    Col("site", "Site", width=1.8),
                    Col("invoice_date", "Invoice date", "date", 1.2),
                    Col("period_start", "Period from", "date", 1.2),
                    Col("period_end", "Period to", "date", 1.2),
                    Col("due_date", "Due date", "date", 1.2),
                    Col("subtotal", "Net", "money", 1.2),
                    Col("tax_amount", "VAT", "money", 1.1),
                    Col("total", "Total", "money", 1.2),
                    Col("amount_paid", "Paid", "money", 1.2),
                    Col("credit_applied", "Credited", "money", 1.1),
                    Col("balance", "Balance", "money", 1.2),
                    Col("status", "Status", "status", 1.1),
                ],
                rows,
                (
                    {"invoice_number": "Total", "currency": next(iter(currencies), "GBP")}
                    | {k: _sum(issued, k) for k in money}
                )
                if same_currency
                else None,
            )
        ]
    elif report_type == "subscription":
        title = "Subscription billing"
        rows = reports_extended_service.subscription_invoice_rows(db, user_id, start, end)
        summary = [
            ("Invoices", len(rows), "int"),
            ("Billed", _sum(rows, "total"), "money"),
            ("Paid", _sum(rows, "amount_paid"), "money"),
        ]
        sections = [
            Section(
                "Subscription invoices",
                [
                    Col("invoice_number", "Invoice no.", width=1.6),
                    Col("created_at", "Date", "date"),
                    Col("tier", "Plan", "status"),
                    Col("total", "Total", "money"),
                    Col("amount_paid", "Paid", "money"),
                    Col("due_date", "Due date", "date"),
                    Col("status", "Status", "status"),
                ],
                rows,
                {"invoice_number": "Total", "total": _sum(rows, "total"), "amount_paid": _sum(rows, "amount_paid")},
            )
        ]
    elif report_type == "login-logs":
        title = "Login activity"
        rows = reports_extended_service.login_report_rows(db, user_id, start, end)
        ok = sum(1 for r in rows if r["status"] == "success")
        summary = [("Attempts", len(rows), "int"), ("Successful", ok, "int"), ("Unsuccessful", len(rows) - ok, "int")]
        sections = [
            Section(
                "Logins",
                [
                    Col("login_at", "Login at", "datetime", 1.2),
                    Col("full_name", "Name", width=1.6),
                    Col("email", "Email", width=2.2),
                    Col("status", "Status", "status"),
                    Col("ip_address", "IP address", width=1.4),
                ],
                rows,
            )
        ]
    elif report_type == "sms":
        from app.services import sms_service

        title = "SMS logs"
        rows = [
            {"recipient": m.recipient, "status": m.status, "sent_at": m.sent_at.isoformat() if m.sent_at else "", "body": m.body or ""}
            for m in sms_service.list_sms_logs(db, user_id, LOG_LIMIT, start_date=start, end_date=end)
        ]
        summary = [("Messages", len(rows), "int")]
        sections = [
            Section(
                "Messages",
                [
                    Col("sent_at", "Sent", "datetime", 1.1),
                    Col("recipient", "Recipient", width=1.2),
                    Col("status", "Status", "status"),
                    Col("body", "Message", width=4),
                ],
                rows,
            )
        ]
    else:
        return None

    if report_type in ("login-logs", "sms") and len(rows) >= LOG_LIMIT:
        notes.append(f"Showing the latest {LOG_LIMIT} entries. Pick a shorter period to see earlier ones.")
    return ReportDoc(
        title=title,
        company=company.name or "",
        start=start,
        end=end,
        zone=_company_zone(company),
        sections=sections,
        filters=filters,
        summary=summary,
        notes=notes,
        issuer=company,
        contact=company_contact(company),
    )


def parse_date(value: Any) -> Optional[date]:
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def local_datetime(value: Any, zone) -> Optional[datetime]:
    """A stored UTC timestamp as naive local time in the company's timezone."""
    try:
        dt = datetime.fromisoformat(str(value))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(zone).replace(tzinfo=None)
