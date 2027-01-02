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
    month_overview_service,
    reports_extended_service,
    reports_hub_service,
    shift_adjustment_service,
    shift_audit_service,
    staff_report_service,
)
from app.services import shift_hours_breakdown as breakdown
from app.services.company_service import get_company_by_user_id
from app.services.invoice_month import month_label

HISTORY_LIMIT = 5000
LOG_LIMIT = 500


@dataclass(frozen=True)
class Col:
    key: str
    label: str
    # text, date, month, datetime, money, hours, int or status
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
    # What a CSV file holds when that is not the last section.
    csv_section: Optional[Section] = None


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


# group_by value: its heading, and the shift facts it groups on.
GROUPS = {
    "guard": ("Employee", ("employee", "guard_id")),
    "site": ("Site", ("site", "client")),
    "client": ("Client", ("client",)),
    "site_client": ("Client and site", ("client", "site")),
    "main_contractor": ("Main contractor", ("main_contractor",)),
    "sub_contractor": ("Subcontractor", ("sub_contractor",)),
}
FACT_COLS = {
    "month": Col("month", "Month", "month", 1.3),
    "client": Col("client", "Client", width=2),
    "site": Col("site", "Site", width=2.2),
    "main_contractor": Col("main_contractor", "Main contractor", width=2.6),
    "sub_contractor": Col("sub_contractor", "Subcontractor", width=2.6),
    "employee": Col("employee", "Employee", width=2.4),
}


def _hour_cols(width: float = 1.2) -> list[Col]:
    return [
        Col("scheduled_gross", "Scheduled incl. breaks", "hours", width),
        Col("scheduled_hours", "Scheduled excl. breaks", "hours", width),
        Col("worked_gross", "Worked incl. breaks", "hours", width),
        Col("actual_hours", "Worked excl. breaks", "hours", width),
    ]


def _count_cols() -> list[Col]:
    return [Col("shifts", "Shifts", "int", 0.8), Col("staff_count", "Staff", "int", 0.8)]


def _hours_cards(total: dict) -> list[tuple[str, Any, str]]:
    return [
        ("Worked incl. breaks", total["worked_gross"], "hours"),
        ("Worked excl. breaks", total["actual_hours"], "hours"),
        ("Scheduled incl. breaks", total["scheduled_gross"], "hours"),
        ("Scheduled excl. breaks", total["scheduled_hours"], "hours"),
        ("Shifts", total["shifts"], "int"),
        ("Staff", total["staff_count"], "int"),
    ]


def _hours_notes(facts: list[dict], *, contractors: bool = True) -> list[str]:
    notes = [
        "Hours including breaks run from the start of a shift to its end. Hours excluding breaks take off "
        "the unpaid break. Hours worked come from attendance records."
    ]
    if contractors:
        notes.append(
            "Each shift counts once per contractor table: under its site's main contractor, or the employee's "
            "when the site has none, and under the employee's subcontractor, or the site's."
        )
    unmarked = [f for f in facts if f["unmarked"]]
    if unmarked:
        notes.append(
            f"{len(unmarked)} past shift{' has' if len(unmarked) == 1 else 's have'} no attendance recorded "
            f"({_sum(unmarked, 'scheduled_hours'):,.2f} scheduled hours excluding breaks), so hours worked leave "
            f"{'it' if len(unmarked) == 1 else 'them'} out."
        )
    unpublished = [f for f in facts if f["unpublished"]]
    if unpublished:
        notes.append(
            f"Includes {len(unpublished)} shift{'' if len(unpublished) == 1 else 's'} "
            f"({_sum(unpublished, 'scheduled_hours'):,.2f} scheduled hours excluding breaks) on rotas that are not published."
        )
    return notes


def _hours_section(title: str, facts: list[dict], *keys: str) -> Section:
    return Section(
        title,
        [*(FACT_COLS[k] for k in keys if k in FACT_COLS), *_count_cols(), *_hour_cols()],
        breakdown.grouped(facts, *keys),
        {keys[0]: "Total"} | breakdown.totals(facts),
    )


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
    main_contractor: Optional[str] = None,
    sub_contractor: Optional[str] = None,
) -> Optional[ReportDoc]:
    """The finished report, or None when ``report_type`` is not a known report."""
    from app.services.rota_service import _company_zone

    company = get_company_by_user_id(db, user_id)
    summary: list[tuple[str, Any, str]] = []
    notes: list[str] = []
    filters: list[tuple[str, str]] = []
    csv_section: Optional[Section] = None

    def shifts(**where) -> tuple[list, list[dict]]:
        """The period's shifts and their facts, narrowed to the contractors asked for."""
        from app.services.rota_service import list_rota_details

        details = list_rota_details(db, user_id, start, end, **where)
        facts = breakdown.shift_facts(details, breakdown.ContractorNames(db, company.id))
        for key, wanted in (("main_contractor", main_contractor), ("sub_contractor", sub_contractor)):
            if wanted:
                kept = [(d, f) for d, f in zip(details, facts) if f[key].lower() == wanted.strip().lower()]
                details, facts = [d for d, _ in kept], [f for _, f in kept]
        return details, facts

    def named(label: str, model, row_id: Optional[int], attr: str = "name") -> None:
        if row_id:
            row = db.query(model).filter(model.id == row_id, model.company_id == company.id).first()
            filters.append((label, getattr(row, attr) if row else "Not found"))

    if report_type in ("attendance", "shift-hours", "shift-history", *ADJUSTMENT_REPORTS):
        named("Staff", Guard, guard_id, "full_name")
    if report_type in ("shift-hours", "shift-history"):
        named("Client", Client, client_id)
        named("Site", Site, site_id)
    if report_type in ("shift-hours", "staff-monthly"):
        filters += [(k, v) for k, v in (("Main contractor", main_contractor), ("Subcontractor", sub_contractor)) if v]

    if report_type == "attendance":
        title = "Attendance"
        details, facts = shifts(guard_id=guard_id)
        rows = [
            staff_report_service.shift_row(d)
            | {"scheduled_gross": f["scheduled_gross"]}
            | {"worked_gross": f["worked_gross"] if staff_report_service.worked_hours(d) is not None else ""}
            for d, f in zip(details, facts)
        ]
        total = breakdown.totals(facts)
        counts = {s: sum(1 for r in rows if r["status"] == s) for s in ("late", "absent", "no_show")}
        summary = [
            *_hours_cards(total)[:5],
            ("Late", counts["late"], "int"),
            ("Absent / no show", counts["absent"] + counts["no_show"], "int"),
        ]
        notes += _hours_notes(facts, contractors=False)
        sections = [
            Section(
                "Shifts",
                [
                    Col("date", "Date", "date", 1.1),
                    Col("guard", "Employee", width=2),
                    Col("site", "Site", width=2),
                    Col("shift_start", "Start", width=0.7),
                    Col("shift_end", "End", width=0.7),
                    *_hour_cols(1),
                    Col("outcome", "Status", "status", 1.2),
                    Col("late_minutes", "Late mins", "int", 0.7),
                ],
                rows,
                {"date": "Total"} | total,
            )
        ]
    elif report_type == "shift-hours":
        title = "Shift hours"
        details, facts = shifts(guard_id=guard_id, site_id=site_id, client_id=client_id)
        rows = [
            staff_report_service.shift_row(d)
            | {k: f[k] for k in ("main_contractor", "sub_contractor", "scheduled_gross")}
            # Blank, not 0, when nobody has clocked in: the shift may still be to come.
            | {"worked_gross": f["worked_gross"] if staff_report_service.worked_hours(d) is not None else ""}
            for d, f in zip(details, facts)
        ]
        total = breakdown.totals(facts)
        summary = _hours_cards(total)
        notes += _hours_notes(facts)
        sections = [
            _hours_section("Hours by month", facts, "month"),
            _hours_section("Hours by client", facts, "client"),
            _hours_section("Hours by site", facts, "site", "client"),
            _hours_section("Hours by main contractor", facts, "main_contractor"),
            _hours_section("Hours by subcontractor", facts, "sub_contractor"),
            _hours_section("Hours by employee", facts, "employee", "guard_id"),
            Section(
                "Shift detail",
                [
                    Col("date", "Date", "date", 1.1),
                    Col("guard", "Employee", width=1.8),
                    Col("client", "Client", width=1.5),
                    Col("site", "Site", width=1.8),
                    Col("main_contractor", "Main contractor", width=0),
                    Col("sub_contractor", "Subcontractor", width=0),
                    Col("shift_start", "Start", width=0.7),
                    Col("shift_end", "End", width=0.7),
                    Col("break_minutes", "Break mins", "int", 0.7),
                    *_hour_cols(0.95),
                    Col("outcome", "Status", "status", 1.2),
                ],
                rows,
                {"date": "Total"} | total,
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
        _, facts = shifts()
        total = breakdown.totals(facts)
        label, keys = GROUPS[group_by]
        if not overtime:
            filters.append(("Grouped by", label))
        if group_by == "guard":
            rows = staff_report_service.employee_hours_rows(db, company.id, facts, start, end)
            if overtime:
                rows = [r for r in rows if r["overtime_hours"] > 0]
                total = {k: _sum(rows, k) for k in (*breakdown.HOUR_KEYS, "late_arrivals", "shifts")}
            extra = {k: _sum(rows, k) for k in ("committed_hours", "overtime_hours")}
            summary = (
                [("Employees", len(rows), "int"), ("Overtime hours", extra["overtime_hours"], "hours")]
                if overtime
                else [*_hours_cards(total), ("Overtime", extra["overtime_hours"], "hours")]
            )
            main = Section(
                title if overtime else "Hours by employee",
                [
                    Col("employee", "Employee", width=2.2),
                    Col("shifts", "Shifts", "int", 0.7),
                    Col("committed_hours", "Contracted hours", "hours"),
                    *_hour_cols(1.1),
                    Col("overtime_hours", "Overtime hours", "hours", 0.9),
                    Col("late_arrivals", "Late arrivals", "int", 0.8),
                ],
                rows,
                {"employee": "Total"} | total | extra,
            )
            notes.append(
                "Overtime is scheduled hours excluding breaks, less contracted hours for the period. "
                "Employees with no shifts in the period are not listed."
            )
        else:
            summary = _hours_cards(total)
            main = _hours_section(f"Hours by {label.lower()}", facts, *keys)
        notes += _hours_notes(facts, contractors=group_by.endswith("contractor") or bool(main_contractor or sub_contractor))
        sections = [main]
        if not overtime:
            sections.insert(0, _hours_section("Hours by month", facts, "month"))
            if (start.year, start.month) != (end.year, end.month):
                sections.append(_hours_section(f"Each month by {label.lower()}", facts, "month", *keys))
    elif report_type == "month-overview":
        title = "Month overview"
        data = month_overview_service.month_overview(db, user_id, start, end)
        start, end = data["start"], data["end"]
        first, last = month_label(start), month_label(end)
        filters.append(("Month", first if first == last else f"{first} to {last}"))
        total = breakdown.totals(data["facts"])
        money, costs, currencies = data["money"], data["costs"], data["currencies"]
        one_currency = len(currencies) == 1
        unit = f"money:{currencies[0]}"
        money_totals = {k: _sum(money, k) for k in ("invoices", "invoices_sent", *month_overview_service.MONEY_KEYS)}
        cost_totals = {k: _sum(costs, k) for k in month_overview_service.COST_KEYS}
        summary = [
            ("Shifts", total["shifts"], "int"),
            ("Worked incl. breaks", total["worked_gross"], "hours"),
            ("Worked excl. breaks", total["actual_hours"], "hours"),
            ("Invoices", money_totals["invoices"], "int"),
            ("Invoices sent", money_totals["invoices_sent"], "int"),
        ]
        if one_currency:
            summary += [
                ("Invoiced", money_totals["total"], unit),
                ("Payments received", money_totals["amount_paid"], unit),
                ("Outstanding", money_totals["balance"], unit),
            ]
        else:
            notes.append("These invoices use more than one currency, so they have no combined total.")
        summary += [
            ("Staff pay", cost_totals["staff_pay"], "money"),
            ("Expenses incl. VAT", cost_totals["expenses_total"], "money"),
        ]
        notes += [
            "Invoices and payments count in the month the work belongs to (the invoice month), "
            "even when they were issued or paid in a later month.",
            "Staff pay is for shifts worked in the month and marked as attended, whenever it is processed.",
        ]
        unissued = sum(1 for r in data["invoices"] if not r["issued"])
        if unissued:
            notes.append(f"Totals leave out {unissued} draft or cancelled invoice{'' if unissued == 1 else 's'}, listed below.")
        notes += _hours_notes(data["facts"], contractors=False)
        money_cols = [
            Col("invoices", "Invoices", "int", 0.8),
            Col("invoices_sent", "Invoices sent", "int", 0.8),
            Col("total", "Invoiced", "money"),
            Col("amount_paid", "Payments received", "money"),
            Col("credit_applied", "Credited", "money"),
            Col("balance", "Outstanding", "money"),
        ]
        cost_cols = [
            Col("staff_pay", "Staff pay", "money"),
            Col("expenses_ex_vat", "Expenses excl. VAT", "money"),
            Col("expenses_vat", "VAT on expenses", "money"),
            Col("expenses_total", "Expenses incl. VAT", "money"),
            Col("total_cost", "Total cost", "money"),
        ]
        by_month = {r["month"]: r | c for r, c in zip(data["hours"], costs)}
        seen_months: set[str] = set()
        month_rows = []
        for r in money:
            # A second currency adds a line with its invoices only, so hours are not repeated.
            month_rows.append(r if r["month"] in seen_months else by_month[r["month"]] | r)
            seen_months.add(r["month"])
        month_col = Col("month", "Month", "month", 1.2)
        csv_section = Section(
            "Months",
            [month_col, Col("currency", "Currency"), *_count_cols(), *_hour_cols(), *money_cols, *cost_cols],
            month_rows,
        )
        sections = [
            Section(
                "Shifts and hours",
                [month_col, *_count_cols(), *_hour_cols()],
                data["hours"],
                {"month": "Total"} | total,
            ),
            Section(
                "Invoices and payments",
                [month_col, *money_cols],
                money,
                {"month": "Total", "currency": currencies[0]} | money_totals if one_currency else None,
            ),
            Section("Costs", [month_col, *cost_cols], costs, {"month": "Total"} | cost_totals),
            Section(
                "Expenses by category",
                [
                    month_col,
                    Col("category", "Category", "status", 1.6),
                    Col("entries", "Entries", "int", 0.8),
                    *cost_cols[1:4],
                ],
                data["expenses"],
                {"month": "Total", "entries": int(_sum(data["expenses"], "entries"))} | cost_totals,
            ),
            Section(
                "Payments received",
                [
                    Col("paid_on", "Date paid", "date"),
                    Col("invoice_number", "Invoice no.", width=1.2),
                    Col("billed_to", "Billed to", width=2.2),
                    Col("invoice_month", "Invoice month", "month", 1.2),
                    Col("method", "Method", "status", 1.1),
                    Col("amount", "Amount", "money"),
                ],
                data["payments"],
                {"paid_on": "Total", "currency": currencies[0], "amount": _sum(data["payments"], "amount")}
                if one_currency
                else None,
            ),
            Section(
                "Invoices",
                [
                    Col("invoice_month", "Invoice month", "month", 1.3),
                    Col("invoice_number", "Invoice no.", width=1.3),
                    Col("billed_to", "Billed to", width=1.9),
                    Col("site", "Site", width=1.8),
                    Col("invoice_date", "Invoice date", "date", 1.1),
                    Col("due_date", "Due date", "date", 1.1),
                    Col("last_paid", "Last paid", "date", 1.1),
                    *(Col(c.key, c.label, c.kind, 1.15) for c in money_cols[2:]),
                    Col("status", "Status", "status", 1),
                ],
                data["invoices"],
                {"invoice_month": "Total", "currency": currencies[0]} | {k: money_totals[k] for k in month_overview_service.MONEY_KEYS}
                if one_currency
                else None,
            ),
        ]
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
        notes.append(
            "Invoices are included when the month they are for falls in this period, whenever they were issued or paid."
            if date_by == "month"
            else f"Invoices are included when their {basis.lower()} falls in this period."
        )
        sections = [
            Section(
                "Invoices",
                [
                    Col("invoice_number", "Invoice no.", width=1.3),
                    Col("billed_to", "Billed to", width=1.8),
                    Col("site", "Site", width=1.8),
                    Col("invoice_month", "Invoice month", "month", 1.3),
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
        csv_section=csv_section,
    )


def as_json(doc: ReportDoc) -> dict:
    """What the Reports screen draws: the PDF's figures, notes and tables."""

    def section(sec: Section) -> dict:
        # A column with no width is extra detail kept for the CSV and Excel files.
        cols = [c for c in sec.columns if c.width]
        keep = {c.key for c in cols} | {"currency", "invoice_id"}
        return {
            "title": sec.title,
            "columns": [{"key": c.key, "label": c.label, "kind": c.kind} for c in cols],
            "rows": [{k: v for k, v in r.items() if k in keep} for r in sec.rows],
            "totals": sec.totals and {k: v for k, v in sec.totals.items() if k in keep},
        }

    def stat(label: str, value: Any, kind: str) -> dict:
        base, _, currency = kind.partition(":")
        return {"label": label, "value": value, "kind": base, "currency": currency or None}

    return {
        "start": doc.start.isoformat(),
        "end": doc.end.isoformat(),
        "stats": [stat(*s) for s in doc.summary],
        "notes": doc.notes,
        "sections": [section(s) for s in doc.sections],
    }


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
