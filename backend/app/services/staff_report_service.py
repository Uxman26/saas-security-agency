from datetime import date
from typing import Optional

from sqlalchemy.orm import Session

from app.services.timezone_service import today_in_zone as _today_in_zone
from app.models import Client, Guard, Site
from app.services.cancel_reasons import cancelled_label
from app.services.company_service import get_company_by_user_id
from app.services.rota_service import list_rota_details, rota_summary


# Outcomes where nobody worked the shift, whatever clock time is still on the record.
NOT_WORKED_STATUSES = frozenset({"absent", "no_show", "cancelled", "cancelled_paid"})


def worked_hours(detail) -> Optional[float]:
    """Hours actually worked on a shift, or None when nobody has booked on (or it was missed)."""
    if detail.attendance_status in NOT_WORKED_STATUSES or detail.actual_hours is None:
        return None
    return round(float(detail.actual_hours), 2)


def hours_by_site(db: Session, company_id: int, details, *, client_id: Optional[int] = None,
                  site_id: Optional[int] = None, allowed_sites: Optional[set[int]] = None) -> list[dict]:
    """Shifts, staff and hours for each site, busiest first.

    With a client picked, every site linked to that client is listed, including the ones
    with no shifts in the period, so the breakdown always accounts for the whole client.
    """
    buckets: dict[int, dict] = {}

    def bucket(sid, site_name, client_name) -> dict:
        return buckets.setdefault(
            sid or 0,
            {
                "site_id": sid,
                "site": site_name or "No site",
                "client": client_name or "",
                "shifts": 0,
                "scheduled_hours": 0.0,
                "actual_hours": 0.0,
                "_staff": set(),
            },
        )

    if client_id:
        q = (
            db.query(Site.id, Site.name, Client.name)
            .join(Client, Client.id == Site.client_id)
            .filter(Site.company_id == company_id, Site.client_id == client_id)
        )
        if site_id:
            q = q.filter(Site.id == site_id)
        for sid, name, client_name in q.all():
            if allowed_sites is None or sid in allowed_sites:
                bucket(sid, name, client_name)
    for d in details:
        b = bucket(d.site_id, d.site_name, d.client_name)
        b["shifts"] += 1
        b["scheduled_hours"] += float(d.hours or 0)
        b["actual_hours"] += worked_hours(d) or 0.0
        if d.guard_id:
            b["_staff"].add(d.guard_id)
    out = []
    for b in buckets.values():
        staff = b.pop("_staff")
        out.append(
            {
                **b,
                "staff_count": len(staff),
                "scheduled_hours": round(b["scheduled_hours"], 2),
                "actual_hours": round(b["actual_hours"], 2),
            }
        )
    out.sort(key=lambda b: (-b["scheduled_hours"], b["site"].lower()))
    return out


def hours_totals(details, by_site: list[dict]) -> dict:
    return {
        "total_sites": len(by_site),
        "total_shifts": len(details),
        "total_staff": len({d.guard_id for d in details if d.guard_id}),
        "total_scheduled_hours": round(sum(float(d.hours or 0) for d in details), 2),
        "total_actual_hours": round(sum(worked_hours(d) or 0.0 for d in details), 2),
    }


def report_clients(db: Session, user_id: int) -> list[dict]:
    """Clients to offer in the report filters, with how many sites each one covers."""
    from app.models import User
    from app.services.portal_access import pinned_site_ids

    company = get_company_by_user_id(db, user_id)
    user = db.query(User).filter(User.id == user_id).first()
    allowed = pinned_site_ids(db, user) if user else None
    counts: dict[int, int] = {}
    for sid, cid in db.query(Site.id, Site.client_id).filter(
        Site.company_id == company.id, Site.client_id.isnot(None)
    ):
        if allowed is None or sid in allowed:
            counts[cid] = counts.get(cid, 0) + 1
    rows = db.query(Client.id, Client.name).filter(Client.company_id == company.id).order_by(Client.name).all()
    return [
        {"id": cid, "name": name, "site_count": counts.get(cid, 0)}
        for cid, name in rows
        if allowed is None or cid in counts
    ]


def _committed_hours(guard: Optional[Guard], start_date: date, end_date: date) -> float:
    days = (end_date - start_date).days + 1
    if days < 1:
        days = 1
    wh = float(guard.weekly_contracted_hours) if guard and guard.weekly_contracted_hours is not None else 40.0
    return round(wh * (days / 7.0), 2)


def _all_employee_rows(db: Session, company_id: int, start_date: date, end_date: date, summary_rows) -> list[dict]:
    summary_map = {r.guard_id: r.model_dump() for r in summary_rows}
    guards = (
        db.query(Guard)
        .filter(Guard.company_id == company_id, Guard.deleted_at.is_(None))
        .order_by(Guard.full_name)
        .all()
    )
    rows = []
    for g in guards:
        if g.id in summary_map:
            rows.append(summary_map[g.id])
        else:
            rows.append(
                {
                    "guard_id": g.id,
                    "guard_name": g.full_name,
                    "total_hours": 0.0,
                    "late_arrivals": 0,
                    "overtime_hours": 0.0,
                    "committed_hours": _committed_hours(g, start_date, end_date),
                }
            )
    return rows


def employee_hours_rows(
    db: Session, company_id: int, facts: list[dict], start_date: date, end_date: date
) -> list[dict]:
    """Hours per employee with contracted hours and overtime, by name."""
    from app.services.shift_hours_breakdown import grouped

    rows = {r["guard_id"]: r for r in grouped(facts, "guard_id", "employee")}
    guards = {g.id: g for g in db.query(Guard).filter(Guard.company_id == company_id)}
    for gid, r in rows.items():
        # Open shifts have nobody to be contracted.
        r["committed_hours"] = _committed_hours(guards.get(gid), start_date, end_date) if gid else 0.0
        r["overtime_hours"] = round(max(0.0, r["scheduled_hours"] - r["committed_hours"]), 2) if gid else 0.0
    return sorted(rows.values(), key=lambda r: (r["guard_id"] is None, (r["employee"] or "").lower()))


def staff_individual_report(db: Session, user_id: int, guard_id: int, start_date: date, end_date: date) -> dict:
    company = get_company_by_user_id(db, user_id)
    guard = db.query(Guard).filter(Guard.id == guard_id, Guard.company_id == company.id).first()
    if not guard:
        return {}
    details = list_rota_details(db, user_id, start_date, end_date, guard_id=guard_id)
    today = _today_in_zone()
    scheduled = sum(1 for d in details if d.date >= today or d.attendance_status == "scheduled")
    completed = sum(1 for d in details if d.date < today and d.attendance_status in ("on_time", "late", "last_min_cover", "absent"))
    total_hours = round(sum(d.hours for d in details), 2)
    summary = rota_summary(db, user_id, start_date, end_date, guard_id=guard_id)
    ot = summary[0].overtime_hours if summary else 0
    att = {
        "on_time": sum(1 for d in details if d.attendance_status == "on_time"),
        "late": sum(1 for d in details if d.attendance_status == "late"),
        "absent": sum(1 for d in details if d.attendance_status == "absent"),
        "scheduled": sum(1 for d in details if d.attendance_status == "scheduled"),
        "pending": sum(1 for d in details if d.attendance_status == "pending"),
    }
    return {
        "guard_id": guard_id,
        "guard_name": guard.full_name,
        "period_start": start_date,
        "period_end": end_date,
        "total_shifts": len(details),
        "scheduled_shifts": scheduled,
        "completed_shifts": completed,
        "total_hours": total_hours,
        "overtime_hours": ot,
        "attendance_summary": att,
        "shifts": [d.model_dump() for d in details],
    }


def staff_monthly_report(
    db: Session,
    user_id: int,
    start_date: date,
    end_date: date,
    group_by: str = "guard",
) -> dict:
    company = get_company_by_user_id(db, user_id)
    details = list_rota_details(db, user_id, start_date, end_date)
    summary_rows = rota_summary(db, user_id, start_date, end_date)
    by_employee = _all_employee_rows(db, company.id, start_date, end_date, summary_rows)
    bucket_store: dict[str, dict] = {}
    if group_by in ("site", "client", "site_client"):
        for d in details:
            if group_by == "site":
                key = d.site_name or str(d.site_id)
            elif group_by == "client":
                key = d.client_name or "Unknown"
            else:
                client = d.client_name or "Unknown"
                site = d.site_name or str(d.site_id)
                key = f"{client} · {site}"
            if key not in bucket_store:
                bucket_store[key] = {"key": key, "total_shifts": 0, "total_hours": 0.0, "guards": set()}
            bucket = bucket_store[key]
            bucket["total_shifts"] += 1
            bucket["total_hours"] = round(bucket["total_hours"] + d.hours, 2)
            bucket["guards"].add(d.guard_name)
    grouped = []
    for v in bucket_store.values():
        grouped.append({**v, "guard_count": len(v["guards"]), "guards": sorted(v["guards"])})
    grouped.sort(key=lambda x: x["total_hours"], reverse=True)
    workforce_hours = round(sum(r["total_hours"] for r in by_employee), 2)
    return {
        "period_start": start_date,
        "period_end": end_date,
        "group_by": group_by,
        "by_employee": by_employee,
        "grouped_summary": grouped,
        "workforce_total_hours": workforce_hours,
        "total_employees": len(by_employee),
    }


def shift_row(d) -> dict:
    return {
        "guard": d.guard_name,
        "guard_id": d.guard_id,
        "site": d.site_name or "",
        "site_id": d.site_id,
        "client": d.client_name or "",
        "client_id": d.client_id,
        "date": d.date.isoformat(),
        "shift": f"{d.shift_start or ''}–{d.shift_end or ''}",
        "shift_start": d.shift_start or "",
        "shift_end": d.shift_end or "",
        "break_minutes": d.break_minutes or 0,
        "hours": round(float(d.hours or 0), 2),
        "scheduled_hours": round(float(d.hours or 0), 2),
        "actual_hours": worked if (worked := worked_hours(d)) is not None else "",
        "status": d.attendance_status,
        # What the Status column prints: a cancelled shift says what happened.
        "outcome": cancelled_label(d.attendance_status, d.cancel_reason) or d.attendance_status,
        "late_minutes": d.late_minutes if d.late_minutes is not None else "",
    }


def shift_hours_report(
    db: Session,
    user_id: int,
    start_date: date,
    end_date: date,
    guard_id: Optional[int] = None,
    site_id: Optional[int] = None,
    client_id: Optional[int] = None,
) -> dict:
    company = get_company_by_user_id(db, user_id)
    details = list_rota_details(db, user_id, start_date, end_date, guard_id=guard_id, site_id=site_id, client_id=client_id)
    summary_rows = rota_summary(db, user_id, start_date, end_date, guard_id=guard_id, site_id=site_id, client_id=client_id)
    by_employee = [r.model_dump() for r in summary_rows]
    guard_ids_with_shifts = {r["guard_id"] for r in by_employee}
    by_site = hours_by_site(db, company.id, details, client_id=client_id, site_id=site_id)
    shift_rows = [shift_row(d) for d in details]
    return {
        "period_start": start_date,
        "period_end": end_date,
        "guard_id": guard_id,
        "site_id": site_id,
        "client_id": client_id,
        "by_employee": by_employee,
        "by_site": by_site,
        **hours_totals(details, by_site),
        "shifts": shift_rows,
        "total_shifts": len(shift_rows),
        "workforce_total_hours": round(sum(r["total_hours"] for r in by_employee), 2),
        "total_employees": len(by_employee),
        "guards_with_shifts": len(guard_ids_with_shifts),
    }


def attendance_report_rows(db: Session, user_id: int, start_date: date, end_date: date, guard_id: Optional[int] = None) -> list[dict]:
    details = list_rota_details(db, user_id, start_date, end_date, guard_id=guard_id)
    return [
        {
            "guard": d.guard_name,
            "site": d.site_name,
            "date": d.date.isoformat(),
            "shift": f"{d.shift_start or ''}-{d.shift_end or ''}",
            "shift_start": d.shift_start or "",
            "shift_end": d.shift_end or "",
            "hours": d.hours,
            "scheduled_hours": d.hours,
            "actual_hours": worked if (worked := worked_hours(d)) is not None else "",
            "status": d.attendance_status,
            # What the Status column prints: a cancelled shift says what happened.
            "outcome": cancelled_label(d.attendance_status, d.cancel_reason) or d.attendance_status,
            "late_minutes": d.late_minutes or "",
        }
        for d in details
    ]
