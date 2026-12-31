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
from app.services.staff_report_service import hours_by_site, hours_totals


def _shift(site_id, guard_id, hours, actual, status="on_time"):
    return NS(site_id=site_id, site_name=f"Site {site_id}", client_name="Client", guard_id=guard_id,
              hours=hours, actual_hours=actual, attendance_status=status)


def test_site_hours_add_up_to_the_total():
    shifts = [_shift(1, 1, 8, 7.5), _shift(1, 2, 8, None, "scheduled"), _shift(2, 1, 5, 5)]
    rows = hours_by_site(None, 1, shifts)
    totals = hours_totals(shifts, rows)
    assert [(r["site"], r["shifts"], r["staff_count"]) for r in rows] == [("Site 1", 2, 2), ("Site 2", 1, 1)]
    assert totals["total_actual_hours"] == sum(r["actual_hours"] for r in rows) == 12.5
    assert totals["total_scheduled_hours"] == sum(r["scheduled_hours"] for r in rows) == 21
    assert totals["total_staff"] == 2


def test_missed_and_cancelled_shifts_have_no_worked_hours():
    shifts = [_shift(1, 1, 8, 8, s) for s in ("absent", "no_show", "cancelled", "cancelled_paid")]
    assert hours_totals(shifts, hours_by_site(None, 1, shifts))["total_actual_hours"] == 0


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


def test_letterhead_and_page_numbers_are_drawn(monkeypatch):
    from reportlab.pdfgen.canvas import Canvas

    drawn = []
    for name in ("drawString", "drawRightString", "drawCentredString"):
        real = getattr(Canvas, name)
        monkeypatch.setattr(
            Canvas, name, lambda self, x, y, text, *a, _real=real, **k: (drawn.append(text), _real(self, x, y, text, *a, **k))[1]
        )
    doc = _doc([ROW] * 80)
    doc.contact, doc.prepared_by = ["1 High Street, London"], "Sam Jones"
    assert export.render(doc, "pdf").startswith(b"%PDF")
    text = " ".join(drawn)
    assert "Page 1 of" in text and "Powered by ControlOps" in text
    assert "Sign up" not in text
    ws = load_workbook(io.BytesIO(export.render(doc, "xlsx")))["Summary"]
    cells = [c.value for row in ws.iter_rows() for c in row if c.value]
    assert {"Acme & Sons", "1 High Street, London", "Sam Jones", "01/07/2026 to 31/07/2026"} <= set(cells)
