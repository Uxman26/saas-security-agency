"""Readable one-line descriptions of the rows a permanent delete would remove, so the
confirmation can list them rather than only count them."""

from __future__ import annotations

import re
from datetime import date, datetime
from typing import Any, Callable, Optional

ITEM_LIMIT = 50


def day(v: Any) -> str:
    return v.strftime("%d/%m/%Y") if isinstance(v, (date, datetime)) else ""


def times(start: Optional[str], end: Optional[str]) -> str:
    return "–".join(t for t in ((start or "").strip(), (end or "").strip()) if t)


def text(*parts: Any) -> str:
    return " · ".join(str(p).strip() for p in parts if p not in (None, "") and str(p).strip())


def record(label: str, query, describe: Callable[[Any], str], order_by=None) -> Optional[dict]:
    """``{label, count, items}`` for the rows of ``query`` (first ITEM_LIMIT listed), or None."""
    count = query.order_by(None).count()
    if not count:
        return None
    if count == 1:
        # "1 site that will…", not "1 sites that will…".
        label = re.sub(r"s(?= that |$)", "", label, count=1)
    if order_by is not None:
        query = query.order_by(order_by)
    return {"label": label, "count": count, "items": [describe(r) or "—" for r in query.limit(ITEM_LIMIT)]}


def counts_only(records: list[dict]) -> list[dict]:
    """The records without their item lists, for the audit log."""
    return [{"label": r["label"], "count": r["count"]} for r in records]


def booking(b) -> str:
    return text(
        day(b.date),
        times(b.shift_start, b.shift_end),
        b.title,
        b.site.name if b.site else None,
        "cancelled" if b.cancelled_at else None,
    )


def shift(a) -> str:
    return text(
        day(a.date),
        times(a.shift_start, a.shift_end),
        a.guard.full_name if a.guard else None,
        a.site.name if a.site else None,
    )


def staff_request(r) -> str:
    return text(day(r.shift_date), times(r.shift_start, r.shift_end), r.site.name if r.site else None, r.status)


def login(u) -> str:
    return text(u.full_name, u.email)
