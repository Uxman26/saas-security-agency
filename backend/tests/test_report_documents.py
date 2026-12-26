"""Report totals, lateness de-duplication and file exports. No database is touched."""
import csv
import io
from datetime import date
from types import SimpleNamespace as NS
from zoneinfo import ZoneInfo

from openpyxl import load_workbook

from app.services import report_export_service as export
from app.services.report_document_service import Col, ReportDoc, Section, status_label
from app.services.shift_adjustment_service import current_late_logs
from app.services.staff_report_service import worked_hours


def test_missed_and_cancelled_shifts_have_no_worked_hours():
    for status in ("absent", "no_show", "cancelled", "cancelled_paid"):
        assert worked_hours(NS(actual_hours=8, attendance_status=status)) is None
    assert worked_hours(NS(actual_hours=7.5, attendance_status="on_time")) == 7.5


def _late(id, assignment_id, start="09:00", site_id=1):
    return NS(id=id, assignment_id=assignment_id, guard_id=1, shift_date=date(2026, 12, 1),
              site_id=site_id, scheduled_start=start)


def test_republished_lateness_is_reported_once():
    assert [x.id for x in current_late_logs([_late(3, 30), _late(2, None), _late(1, None, "08:57")])] == [3]
    assert [x.id for x in current_late_logs([_late(2, None), _late(1, None)])] == [2]
    assert [x.id for x in current_late_logs([_late(2, 20), _late(1, None, site_id=2)])] == [2, 1]


def _doc(rows):
    cols = [Col("name", "Name"), Col("day", "Day", "date"), Col("total", "Total", "money"),
            Col("at", "At", "datetime"), Col("status", "Status", "status")]
    return ReportDoc("Test", "Acme & Sons", date(2026, 7, 1), date(2026, 7, 31), ZoneInfo("Europe/London"),
                     [Section("Rows", cols, rows, {"name": "Total", "total": 1234.5})],
                     summary=[("Total", 1234.5, "money")])


ROW = {"name": '=1+1 <b>"x"', "day": "2026-07-02", "total": 1234.5, "at": "2026-07-02T10:00:00+00:00", "status": "on_time"}


def test_csv_is_plain_rows_with_uk_dates_and_local_time():
    out = list(csv.reader(io.StringIO(export.render(_doc([ROW]), "csv").decode("utf-8-sig"))))
    assert out == [["Name", "Day", "Total", "At", "Status"],
                   ["'" + ROW["name"], "02/07/2026", "1234.5", "02/07/2026 11:00", "On time"]]


def test_xlsx_keeps_numbers_and_never_runs_typed_text():
    wb = load_workbook(io.BytesIO(export.render(_doc([ROW]), "xlsx")))
    assert wb.sheetnames == ["Summary", "Rows"]
    ws = wb["Rows"]
    assert ws["A2"].data_type == "s" and ws["C2"].value == 1234.5 and ws["C3"].value == 1234.5


def test_pdf_handles_empty_and_very_long_cells():
    assert export.render(_doc([]), "pdf").startswith(b"%PDF")
    assert export.render(_doc([{**ROW, "name": "word " * 5000}]), "pdf").startswith(b"%PDF")


def test_status_labels_are_readable():
    assert status_label("no_show") == "No show"
    assert status_label("sent") == "Sent"
