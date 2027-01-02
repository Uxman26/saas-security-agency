"""Shift hours added up by month, client, site, contractor or employee.

Every total comes in two forms. *Including breaks* is the whole shift, start to finish.
*Excluding breaks* takes the unpaid break off, which is what pay and overtime use.
"""
from __future__ import annotations

from typing import Iterable, Optional

from sqlalchemy.orm import Session, joinedload

from app.models import ContractorAssignment, Guard, Site
from app.services.invoice_month import month_start
from app.services.staff_report_service import _today_in_zone, worked_hours

NO_CONTRACTOR = {"main": "No main contractor", "sub": "No subcontractor"}
OPEN_SHIFTS = "Open shifts (no employee)"
HOUR_KEYS = ("scheduled_gross", "scheduled_hours", "worked_gross", "actual_hours")


def with_break(hours: Optional[float], break_minutes: Optional[int]) -> float:
    """Hours with the unpaid break put back on; a shift with no hours has no break either."""
    hours = float(hours or 0)
    return round(hours + max(0, int(break_minutes or 0)) / 60, 2) if hours > 0 else 0.0


class ContractorNames:
    """The one main contractor and one subcontractor each shift counts under.

    Sites and staff can both be linked to a contractor. A main contractor is taken from the
    site first and a subcontractor from the employee first, each falling back to the other,
    so a shift is never counted twice and contractor totals add up to the report's total.
    """

    def __init__(self, db: Session, company_id: int):
        def own(row, kind: str) -> Optional[str]:
            c = row.contractor
            if c is not None and getattr(c.type, "value", c.type) == kind:
                return c.name
            legacy = row.main_contractor if kind == "main" else row.sub_contractor
            return legacy.name if legacy is not None else None

        def load(model) -> dict:
            rows = (
                db.query(model)
                .options(joinedload(model.contractor), joinedload(model.main_contractor), joinedload(model.sub_contractor))
                .filter(model.company_id == company_id)
            )
            return {r.id: {k: own(r, k) for k in ("main", "sub")} for r in rows}

        self._guards, self._sites = load(Guard), load(Site)
        # Contractors placed on a site through the contractor directory instead.
        placed: dict[tuple[int, str], set[str]] = {}
        for a in (
            db.query(ContractorAssignment)
            .options(joinedload(ContractorAssignment.main_contractor), joinedload(ContractorAssignment.sub_contractor))
            .filter(ContractorAssignment.company_id == company_id, ContractorAssignment.site_id.isnot(None))
        ):
            for kind, c in (("main", a.main_contractor), ("sub", a.sub_contractor)):
                if c is not None:
                    placed.setdefault((a.site_id, kind), set()).add(c.name)
        for (site_id, kind), names in placed.items():
            if site_id in self._sites and not self._sites[site_id][kind]:
                self._sites[site_id][kind] = ", ".join(sorted(names))

    def of(self, kind: str, site_id: Optional[int], guard_id: Optional[int]) -> Optional[str]:
        site = self._sites.get(site_id, {}).get(kind)
        guard = self._guards.get(guard_id, {}).get(kind)
        return (site or guard) if kind == "main" else (guard or site)

    def all(self, kind: str) -> list[str]:
        names = {row[kind] for rows in (self._sites, self._guards) for row in rows.values() if row[kind]}
        return sorted(names, key=str.lower)


def shift_facts(details: Iterable, names: ContractorNames) -> list[dict]:
    """One row per shift, holding everything the breakdowns group by."""
    out, today = [], _today_in_zone()
    for d in details:
        scheduled, worked = round(float(d.hours or 0), 2), worked_hours(d) or 0.0
        out.append(
            {
                "month": month_start(d.date).isoformat(),
                "guard_id": d.guard_id or None,
                "employee": d.guard_name if d.guard_id else OPEN_SHIFTS,
                "client": d.client_name or "No client",
                "site": d.site_name or "No site",
                "main_contractor": names.of("main", d.site_id, d.guard_id) or NO_CONTRACTOR["main"],
                "sub_contractor": names.of("sub", d.site_id, d.guard_id) or NO_CONTRACTOR["sub"],
                "scheduled_gross": with_break(scheduled, d.break_minutes),
                "scheduled_hours": scheduled,
                "worked_gross": with_break(worked, d.break_minutes),
                "actual_hours": worked,
                "late": d.attendance_status == "late",
                # Planner rows that are not published yet have made-up negative ids.
                "unpublished": (d.id or 0) < 0,
                # Over, but nobody said whether it was worked: its hours worked read as nil.
                "unmarked": d.date < today and not d.attendance_marked,
            }
        )
    return out


def totals(facts: list[dict]) -> dict:
    return {
        "shifts": len(facts),
        "staff_count": len({f["guard_id"] for f in facts if f["guard_id"]}),
        "late_arrivals": sum(1 for f in facts if f["late"]),
        **{k: round(sum(f[k] for f in facts), 2) for k in HOUR_KEYS},
    }


def grouped(facts: list[dict], *keys: str) -> list[dict]:
    """Totals for each combination of ``keys``: months in order, then most hours first."""
    buckets: dict[tuple, list[dict]] = {}
    for f in facts:
        buckets.setdefault(tuple(f[k] for k in keys), []).append(f)
    rows = [{**dict(zip(keys, key)), **totals(items)} for key, items in buckets.items()]
    rows.sort(key=lambda r: (r.get("month", ""), -r["scheduled_hours"], str(r[keys[-1]] or "").lower()))
    return rows
