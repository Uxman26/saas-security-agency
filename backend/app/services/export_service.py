import csv
import io
from typing import Any

from openpyxl import Workbook


def to_csv(rows: list[dict[str, Any]], columns: list[tuple[str, str]]) -> bytes:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow([c[1] for c in columns])
    for row in rows:
        w.writerow([row.get(c[0], "") for c in columns])
    return buf.getvalue().encode("utf-8-sig")


def to_xlsx(rows: list[dict[str, Any]], columns: list[tuple[str, str]], sheet_name: str = "Report") -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = sheet_name[:31]
    ws.append([c[1] for c in columns])
    for row in rows:
        ws.append([row.get(c[0], "") for c in columns])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
