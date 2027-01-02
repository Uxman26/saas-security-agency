import json
from sqlalchemy import String, cast, func, or_
from sqlalchemy.orm import Session
from fastapi import HTTPException
from typing import List, Optional
from datetime import date
from app.models import Client, Payroll, Guard, Site, RotaPlan
from app.schemas import PayrollCreate, PayrollUpdate, PayrollResponse
from app.services.early_finish_hours import agreed_early_finish_hours, agreed_hours_apply
from app.services.attendance_service import AGREED_HOURS_STATUSES, CANCELLED_PAID, LAST_MIN_COVER
from app.services.company_service import get_company_by_user_id
from app.services.work_filters import guard_ids_for_scope, resolve_work_scope
from app.services.recycle_bin import archive as _bin_archive

VALID_PAYMENT_MODES = {"100_bank", "100_cash", "split"}
VALID_PAYROLL_STATUSES = {"pending", "approved", "processed"}
# Editing any of these on an approved or processed record sends it back for approval.
_PAY_FIELDS = ("period_start", "period_end", "total_hours", "hourly_rate", "bank_amount", "cash_amount", "allowance_total", "payment_mode")

def _number(value, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _hours_from_shift(shift: dict) -> float:
    """Net paid hours: the shift's span less its unpaid break.

    Breaks always subtract. The planner used to carry an "inclBreaks" flag that could
    stop the deduction, which let a rota total more hours than payroll would ever pay;
    plans saved with it set are read here as if it were off.
    """

    def mins(raw: str) -> int:
        try:
            hour, minute = str(raw or "00:00").split(":")[:2]
            return int(hour) * 60 + int(minute)
        except (TypeError, ValueError):
            return 0

    duration = mins(shift.get("end")) - mins(shift.get("start"))
    if duration < 0:
        duration += 24 * 60
    duration -= int(shift.get("breakH") or 0) * 60 + int(shift.get("breakM") or 0)
    return max(0.0, duration / 60)


def _planner_payroll_lines(
    plan: RotaPlan,
    db: Session = None,
    company_id: int = None,
    site_id_by_name: dict | None = None,
    guards_by_id: dict | None = None,
) -> list[dict]:
    try:
        payload = json.loads(plan.planner_data or "{}")
    except (json.JSONDecodeError, TypeError):
        return []

    from app.services.rate_service import normalize_pay_type, resolve_shift_pay, shift_pay_amount

    if site_id_by_name is None:
        site_id_by_name = {}
        if db is not None and company_id is not None:
            site_id_by_name = {
                (name or "").strip().lower(): sid
                for sid, name in db.query(Site.id, Site.name).filter(Site.company_id == company_id).all()
                if name
            }

    lines: list[dict] = []
    attendance = payload.get("attendance") or {}
    for guard_id, by_date in (payload.get("shifts") or {}).items():
        for day, shifts in (by_date or {}).items():
            for index, shift in enumerate(shifts or []):
                if not isinstance(shift, dict):
                    continue
                record = attendance.get(f"{guard_id}:{day}:{index}") or {}
                status = str(record.get("status") or "").strip().lower().replace(" ", "_")
                if status == "present":
                    status = "on_time"
                agreed = agreed_early_finish_hours(shift)[0] if agreed_hours_apply(status) else None
                if status not in PAYABLE_STATUSES and agreed is None:
                    continue
                if status in AGREED_HOURS_STATUSES:
                    hours = max(0.0, _number(record.get("paidHours")))
                elif agreed is not None:
                    hours = agreed
                else:
                    hours = _hours_from_shift(shift)
                if hours <= 0:
                    continue
                locked = _number(shift.get("shiftRate"))
                pay_type = normalize_pay_type(shift.get("payType"))
                site_name = str(shift.get("site") or "").strip().lower()
                site_id = site_id_by_name.get(site_name)
                rate = locked
                amount = shift_pay_amount(hours, rate, pay_type)
                if db is not None and company_id is not None:
                    try:
                        on_date = date.fromisoformat(str(day)[:10])
                        pay = resolve_shift_pay(
                            db,
                            company_id,
                            guard_id=int(guard_id),
                            site_id=site_id,
                            shift_type=str(shift.get("shiftType") or "morning"),
                            shift_date=on_date,
                            hours=hours,
                            locked_shift_rate=locked if locked > 0 else None,
                            pay_type=pay_type,
                            guard=guards_by_id.get(int(guard_id)) if guards_by_id is not None else None,
                        )
                        rate = float(pay.get("rate") or 0)
                        amount = float(pay.get("amount") or 0)
                        pay_type = pay.get("basis") if pay.get("basis") == "per_job" else "hourly"
                    except (TypeError, ValueError):
                        pass
                lines.append(
                    {
                        "guardId": str(guard_id),
                        "date": str(day),
                        "site": shift.get("site") or "",
                        "hours": hours,
                        "rate": rate,
                        "amount": amount,
                        "payType": pay_type,
                        "status": status,
                    }
                )
    return lines


def _apply_payment_split(pr: Payroll, base: float) -> None:
    """Set bank/cash from total payable using the record's payment_mode."""
    mode = (pr.payment_mode or "100_bank").strip().lower()
    base = max(0.0, float(base))
    if mode == "100_cash":
        pr.bank_amount = 0.0
        pr.cash_amount = round(base, 2)
    elif mode == "split":
        prev = float(pr.bank_amount or 0) + float(pr.cash_amount or 0)
        if prev > 0:
            bank_share = float(pr.bank_amount or 0) / prev
            pr.bank_amount = round(base * bank_share, 2)
            pr.cash_amount = round(base - pr.bank_amount, 2)
        else:
            half = round(base / 2, 2)
            pr.bank_amount = half
            pr.cash_amount = round(base - half, 2)
    else:
        pr.bank_amount = round(base, 2)
        pr.cash_amount = 0.0


def _upsert_from_rota_lines(
    db: Session,
    company_id: int,
    guard_id: int,
    lines: list[dict],
    period_start: date,
    period_end: date,
) -> tuple[Payroll, bool]:
    """Import rota payable totals into a payroll row. Returns (record, created)."""
    total_hours = sum(max(0.0, _number(line.get("hours"))) for line in lines)
    total_amount = sum(max(0.0, _number(line.get("amount"))) for line in lines)
    if total_hours <= 0:
        raise HTTPException(status_code=400, detail="No payable rota hours found for this employee")
    hourly_rate = total_amount / total_hours

    existing = (
        db.query(Payroll)
        .filter(
            Payroll.company_id == company_id,
            Payroll.guard_id == guard_id,
            Payroll.period_start == period_start,
            Payroll.period_end == period_end,
            Payroll.deleted_at.is_(None),
        )
        .first()
    )
    if existing:
        before = (round(float(existing.total_hours or 0), 4), round(float(existing.bank_amount or 0) + float(existing.cash_amount or 0), 2))
        existing.total_hours = total_hours
        existing.hourly_rate = hourly_rate
        base = total_amount + float(existing.allowance_total or 0)
        _apply_payment_split(existing, base)
        after = (round(float(existing.total_hours or 0), 4), round(float(existing.bank_amount or 0) + float(existing.cash_amount or 0), 2))
        if before != after:
            existing.status = "pending"
        return existing, False

    pr = Payroll(
        company_id=company_id,
        guard_id=guard_id,
        period_start=period_start,
        period_end=period_end,
        total_hours=total_hours,
        hourly_rate=hourly_rate,
        bank_amount=total_amount,
        cash_amount=0.0,
        allowance_total=0.0,
        payment_mode="100_bank",
    )
    db.add(pr)
    return pr, True


def create_payroll(db: Session, data: PayrollCreate, user_id: int) -> Payroll:
    company = get_company_by_user_id(db, user_id)
    guard = db.query(Guard).filter(Guard.id == data.guard_id, Guard.company_id == company.id).first()
    if not guard:
        raise HTTPException(status_code=404, detail="Guard not found")
    payload = data.model_dump() if hasattr(data, "model_dump") else data.dict()
    pr = Payroll(company_id=company.id, **payload)
    db.add(pr)
    db.commit()
    db.refresh(pr)
    try:
        from app.services import accounting_service

        accounting_service.post_payroll(db, company.id, pr)
    except Exception:
        pass
    return pr

def get_payrolls(
    db: Session,
    user_id: int,
    guard_id: Optional[int] = None,
    period_start: Optional[date] = None,
    period_end: Optional[date] = None,
    search: Optional[str] = None,
    *,
    client_id: Optional[int] = None,
    site_id: Optional[int] = None,
    contractor_id: Optional[str] = None,
    sub_contractor_id: Optional[str] = None,
    job_title: Optional[str] = None,
) -> List[Payroll]:
    """Payroll records matching any combination of the screen's filters.

    A payroll record carries a person and a period but no site, so the site-side filters
    — client, site, contractor, sub-contractor — are answered through the rota: the
    people actually rota'd onto those sites within the period being asked about. A
    client resolves to every site assigned to it, so picking the client covers all ten
    of its sites without listing them.
    """
    company = get_company_by_user_id(db, user_id)
    q = db.query(Payroll).filter(Payroll.company_id == company.id, Payroll.deleted_at.is_(None))
    scope = resolve_work_scope(
        db,
        company.id,
        client_id=client_id,
        site_id=site_id,
        contractor_id=contractor_id,
        sub_contractor_id=sub_contractor_id,
        guard_id=guard_id,
        job_title=job_title,
    )
    if scope.active:
        allowed = guard_ids_for_scope(db, company.id, scope, period_start, period_end)
        if allowed is not None:
            q = q.filter(Payroll.guard_id.in_(tuple(allowed)))
    if period_start:
        q = q.filter(Payroll.period_end >= period_start)
    if period_end:
        q = q.filter(Payroll.period_start <= period_end)
    term = (search or "").strip()
    if term:
        # What the box on the screen offers: a guard's name, or any part of either period
        # date typed as it is displayed (2026-07, 2026-08-03…).
        like = f"%{term.lower()}%"
        q = q.join(Guard, Payroll.guard_id == Guard.id).filter(
            or_(
                func.lower(Guard.full_name).like(like),
                cast(Payroll.period_start, String).like(like),
                cast(Payroll.period_end, String).like(like),
            )
        )
    return q.order_by(Payroll.period_end.desc()).all()

def get_payroll(db: Session, payroll_id: int, user_id: int) -> Payroll:
    company = get_company_by_user_id(db, user_id)
    pr = db.query(Payroll).filter(
        Payroll.id == payroll_id, Payroll.company_id == company.id, Payroll.deleted_at.is_(None)
    ).first()
    if not pr:
        raise HTTPException(status_code=404, detail="Payroll not found")
    return pr

def calculate_payroll(db: Session, guard_id: int, period_start: date, period_end: date, user_id: int) -> Payroll:
    rows = calculate_payroll_batch(
        db,
        user_id,
        period_start,
        period_end,
        "employee",
        guard_id=guard_id,
    )
    return rows[0]


def calculate_payroll_batch(
    db: Session,
    user_id: int,
    period_start: date,
    period_end: date,
    mode: str,
    guard_id: Optional[int] = None,
    site_id: Optional[int] = None,
    rota_plan_id: Optional[int] = None,
    *,
    client_id: Optional[int] = None,
    contractor_id: Optional[str] = None,
    sub_contractor_id: Optional[str] = None,
    job_title: Optional[str] = None,
) -> List[Payroll]:
    """Import published rota hours into payroll records.

    ``mode`` says what the run is anchored on — one employee, one site, one rota, or a
    client (every site that client owns). Any of the filters may also be supplied
    alongside the mode and narrow the run further, in any combination.
    """
    company = get_company_by_user_id(db, user_id)
    mode = (mode or "employee").lower().strip()
    if period_start > period_end:
        raise HTTPException(status_code=400, detail="period_start cannot be after period_end")

    plans_query = db.query(RotaPlan).filter(
        RotaPlan.company_id == company.id,
        RotaPlan.status == "published",
        RotaPlan.end_date >= period_start,
        RotaPlan.start_date <= period_end,
    )
    selected_site_name: Optional[str] = None
    if mode == "employee":
        if not guard_id:
            raise HTTPException(status_code=400, detail="guard_id required for employee payroll")
        guard = db.query(Guard).filter(Guard.id == guard_id, Guard.company_id == company.id).first()
        if not guard:
            raise HTTPException(status_code=404, detail="Guard not found")
    elif mode == "site":
        if not site_id:
            raise HTTPException(status_code=400, detail="site_id required for site payroll")
        site = db.query(Site).filter(Site.id == site_id, Site.company_id == company.id).first()
        if not site:
            raise HTTPException(status_code=404, detail="Site not found")
        selected_site_name = (site.name or "").strip().lower()
    elif mode == "client":
        if not client_id:
            raise HTTPException(status_code=400, detail="client_id required for client payroll")
        client = db.query(Client).filter(Client.id == client_id, Client.company_id == company.id).first()
        if not client:
            raise HTTPException(status_code=404, detail="Client not found")
    elif mode == "rota":
        if not rota_plan_id:
            raise HTTPException(status_code=400, detail="rota_plan_id required for rota payroll")
        plan = db.query(RotaPlan).filter(RotaPlan.id == rota_plan_id, RotaPlan.company_id == company.id).first()
        if not plan:
            raise HTTPException(status_code=404, detail="Rota not found")
        if plan.status != "published":
            raise HTTPException(status_code=400, detail="Publish the rota before creating payroll")
        plans_query = plans_query.filter(RotaPlan.id == rota_plan_id)
    elif mode == "filter":
        # Nothing anchors the run but the filters themselves; at least one is required
        # so a mis-sent request cannot silently re-import the whole company.
        if not any((client_id, site_id, guard_id, contractor_id, sub_contractor_id, job_title)):
            raise HTTPException(status_code=400, detail="Select at least one filter for a filtered payroll run")
    else:
        raise HTTPException(status_code=400, detail="mode must be employee, site, client, rota, or filter")

    scope = resolve_work_scope(
        db,
        company.id,
        client_id=client_id,
        # The site anchor is matched by name below, exactly as before; feeding it to the
        # scope as well would double-apply it for no gain.
        site_id=site_id if mode != "site" else None,
        contractor_id=contractor_id,
        sub_contractor_id=sub_contractor_id,
        guard_id=guard_id if mode != "employee" else None,
        job_title=job_title,
    )
    # Planner shifts name their site as free text, so resolving the scope needs a
    # name → id map for the company's sites.
    site_id_by_name = {
        (name or "").strip().lower(): sid
        for sid, name in db.query(Site.id, Site.name).filter(Site.company_id == company.id).all()
        if name
    }

    guards_by_id = {g.id: g for g in db.query(Guard).filter(Guard.company_id == company.id).all()}
    by_guard: dict[int, list[dict]] = {}
    for plan in plans_query.all():
        for line in _planner_payroll_lines(
            plan, db, company.id, site_id_by_name=site_id_by_name, guards_by_id=guards_by_id
        ):
            try:
                line_date = date.fromisoformat(str(line.get("date")))
                line_guard_id = int(line.get("guardId"))
            except (TypeError, ValueError):
                continue
            if line_date < period_start or line_date > period_end:
                continue
            if mode == "employee" and line_guard_id != guard_id:
                continue
            line_site_name = str(line.get("site") or "").strip().lower()
            if mode == "site" and line_site_name != selected_site_name:
                continue
            if scope.active and not scope.matches(site_id_by_name.get(line_site_name), line_guard_id):
                continue
            by_guard.setdefault(line_guard_id, []).append(line)

    if not by_guard:
        raise HTTPException(
            status_code=400,
            detail=(
                "No payable shifts found in published rota data for the selected period "
                "(On time, Late, or a paid cancellation)"
            ),
        )

    created: list[Payroll] = []
    for gid, lines in by_guard.items():
        guard = guards_by_id.get(gid)
        if not guard:
            continue
        pr, _was_created = _upsert_from_rota_lines(
            db,
            company.id,
            gid,
            lines,
            period_start,
            period_end,
        )
        created.append(pr)
    if not created:
        raise HTTPException(status_code=400, detail="No valid employee payroll records could be created")
    db.commit()
    for pr in created:
        db.refresh(pr)
        try:
            from app.services import accounting_service

            accounting_service.post_payroll(db, company.id, pr)
        except Exception:
            pass
    return created

# Attendance marks that pay out. On time and Late were worked; a paid cancellation was
# not worked but was agreed to be paid anyway, on its own agreed hours rather than the
# shift's span. Anything else — absent, an unpaid cancellation, pending, or a future shift
# nobody has marked yet — is rota'd but not payable.
PAYABLE_STATUSES = frozenset({"on_time", "late", CANCELLED_PAID, LAST_MIN_COVER})
# How a worked shift reads once the person has clocked out. It was worked, so it is paid,
# on its clocked hours, exactly as it was payable a moment before they clocked out.
CLOCKED_OUT_STATUSES = frozenset({"booked_off", "completed", "early_leave"})
# Not due yet: a future shift, or one today that nobody has marked. Neither is missed.
UPCOMING_STATUSES = frozenset({"scheduled", "pending"})


def preview_pay(
    db: Session,
    user_id: int,
    guard_id: Optional[int],
    period_start: date,
    period_end: date,
    *,
    client_id: Optional[int] = None,
    site_id: Optional[int] = None,
    contractor_id: Optional[str] = None,
    sub_contractor_id: Optional[str] = None,
    job_title: Optional[str] = None,
) -> "PayrollPreviewResponse":
    """What is owed for a period, without saving anything.

    ``guard_id`` of None covers every employee, which is the default the screen opens
    on; pass one to drill into a single person.

    Pay follows attendance: only shifts marked On time or Late, or clocked out of, are payable. The rota'd
    totals are returned alongside so the gap is visible rather than silent — a site with
    30 hours rota'd and 20 attended reports both, and pays the 20. Hours come from the
    assignment's own times, so a logged late start or overtime is already reflected.
    """
    from app.schemas import (
        PayrollPreviewEmployee,
        PayrollPreviewResponse,
        PayrollPreviewShift,
        PayrollPreviewSite,
    )
    from app.services.rota_service import list_rota_details

    company = get_company_by_user_id(db, user_id)
    if period_start > period_end:
        raise HTTPException(status_code=400, detail="Period start cannot be after period end")
    guard = None
    if guard_id is not None:
        guard = db.query(Guard).filter(Guard.id == guard_id, Guard.company_id == company.id).first()
        if not guard:
            raise HTTPException(status_code=404, detail="Employee not found")

    details = list_rota_details(
        db,
        user_id,
        period_start,
        period_end,
        guard_id=guard_id,
        site_id=site_id,
        client_id=client_id,
        contractor_id=contractor_id,
        sub_contractor_id=sub_contractor_id,
        job_title=job_title,
    )

    shifts: list[PayrollPreviewShift] = []
    sites: dict[Optional[int], PayrollPreviewSite] = {}
    people: dict[int, PayrollPreviewEmployee] = {}
    missing_rate = 0
    unmarked_shifts = 0
    gross_by_key: dict[tuple, float] = {}

    from app.services.rate_service import resolve_shift_pay

    guards_by_id = {g.id: g for g in db.query(Guard).filter(Guard.company_id == company.id).all()}
    for d in details:
        scheduled_hours = round(float(d.hours or 0), 2)
        actual = getattr(d, "payable_hours", None)
        if actual is None:
            actual = getattr(d, "actual_hours", None)
        # paid_hours is only set on a paid cancellation, last minute cover (paid from
        # arrival) or an agreed early finish.
        agreed_hours = d.attendance_status in AGREED_HOURS_STATUSES or d.paid_hours is not None
        hours = (
            round(max(0.0, _number(d.paid_hours)), 2)
            if agreed_hours
            else (
                round(float(actual), 2)
                if actual is not None and float(actual) > 0
                else scheduled_hours
            )
        )
        locked = _number(d.shift_rate)
        pay = resolve_shift_pay(
            db,
            company.id,
            guard_id=d.guard_id,
            site_id=d.site_id,
            shift_type=getattr(d, "shift_type", None) or "morning",
            shift_date=d.date,
            hours=hours,
            locked_shift_rate=locked if locked > 0 else None,
            pay_type=getattr(d, "pay_type", None),
            guard=guards_by_id.get(d.guard_id),
        )
        rate = float(pay.get("rate") or 0)
        gross = float(pay.get("amount") or 0)
        pay_type = "per_job" if pay.get("basis") == "per_job" else "hourly"
        payable = (
            d.attendance_status in PAYABLE_STATUSES
            or d.attendance_status in CLOCKED_OUT_STATUSES
            or d.paid_hours is not None
        )
        amount = gross if payable else 0.0
        if payable and rate <= 0:
            missing_rate += 1
        unmarked = (
            not getattr(d, "attendance_marked", False)
            and d.attendance_status not in UPCOMING_STATUSES
            and (d.id or 0) > 0
        )
        if unmarked:
            unmarked_shifts += 1

        key = (d.id, d.guard_id, str(d.date), d.site_id)
        gross_by_key[key] = gross
        shifts.append(
            PayrollPreviewShift(
                assignment_id=d.id,
                guard_id=d.guard_id,
                guard_name=d.guard_name or "",
                date=d.date,
                site_id=d.site_id,
                site_name=d.site_name or "",
                shift_start=d.shift_start,
                shift_end=d.shift_end,
                break_minutes=d.break_minutes or 0,
                hours=hours,
                scheduled_hours=scheduled_hours,
                paid_hours=d.paid_hours,
                client_hours=getattr(d, "client_hours", None),
                cancel_reason=getattr(d, "cancel_reason", None),
                attendance_status=d.attendance_status,
                late_minutes=d.late_minutes,
                shift_rate=rate if rate > 0 else d.shift_rate,
                pay_type=pay_type,
                rota_plan_id=d.rota_plan_id,
                attendance_marked=not unmarked,
                payable=payable,
                amount=amount,
                note=getattr(d, "note", None),
            )
        )

        row = sites.get(d.site_id)
        if row is None:
            row = PayrollPreviewSite(site_id=d.site_id, site_name=d.site_name or "")
            sites[d.site_id] = row
        person = people.get(d.guard_id)
        if person is None:
            person = PayrollPreviewEmployee(guard_id=d.guard_id, guard_name=d.guard_name or "")
            people[d.guard_id] = person
        for bucket in (row, person):
            bucket.shifts += 1
            bucket.rota_hours = round(bucket.rota_hours + hours, 2)
            if payable:
                bucket.attended_hours = round(bucket.attended_hours + hours, 2)
                bucket.amount = round(bucket.amount + amount, 2)
            elif d.attendance_status in UPCOMING_STATUSES:
                bucket.upcoming_hours = round(bucket.upcoming_hours + hours, 2)
            else:
                bucket.unattended_hours = round(bucket.unattended_hours + hours, 2)
            if unmarked:
                bucket.unmarked_shifts += 1
                bucket.unmarked_hours = round(bucket.unmarked_hours + hours, 2)

    by_site = sorted(sites.values(), key=lambda r: r.site_name.lower())
    by_employee = sorted(people.values(), key=lambda r: (r.guard_name.strip().lower(), r.guard_id))
    rota_hours = round(sum(x.hours for x in shifts), 2)
    attended_hours = round(sum(x.hours for x in shifts if x.payable), 2)
    upcoming = [x for x in shifts if not x.payable and x.attendance_status in UPCOMING_STATUSES]
    upcoming_hours = round(sum(x.hours for x in upcoming), 2)
    missed = [x for x in shifts if not x.payable and x.attendance_status not in UPCOMING_STATUSES]

    return PayrollPreviewResponse(
        guard_id=guard.id if guard else None,
        guard_name=guard.full_name if guard else "All employees",
        period_start=period_start,
        period_end=period_end,
        total_shifts=len(shifts),
        attended_shifts=sum(1 for x in shifts if x.payable),
        rota_hours=rota_hours,
        attended_hours=attended_hours,
        unattended_hours=round(rota_hours - attended_hours - upcoming_hours, 2),
        amount=round(sum(x.amount for x in shifts), 2),
        rota_amount=round(sum(gross_by_key.values()), 2),
        upcoming_shifts=len(upcoming),
        upcoming_hours=upcoming_hours,
        held_back_amount=round(
            sum(
                gross_by_key.get((x.assignment_id, x.guard_id, str(x.date), x.site_id), 0.0)
                for x in missed
            ),
            2,
        ),
        shifts_missing_rate=missing_rate,
        unmarked_shifts=unmarked_shifts,
        unmarked_hours=round(sum(x.unmarked_hours for x in by_employee), 2),
        unmarked_employee_count=sum(1 for x in by_employee if x.unmarked_shifts),
        employee_count=len(by_employee),
        by_employee=by_employee,
        by_site=by_site,
        shifts=shifts,
    )


def delete_payroll(db: Session, payroll_id: int, user_id: int) -> None:
    company = get_company_by_user_id(db, user_id)
    pr = db.query(Payroll).filter(Payroll.id == payroll_id, Payroll.company_id == company.id).first()
    if not pr:
        raise HTTPException(status_code=404, detail="Payroll not found")
    _bin_archive(pr, user_id)
    db.commit()

def update_payroll(db: Session, payroll_id: int, data: PayrollUpdate, user_id: int) -> Payroll:
    company = get_company_by_user_id(db, user_id)
    pr = db.query(Payroll).filter(
        Payroll.id == payroll_id, Payroll.company_id == company.id, Payroll.deleted_at.is_(None)
    ).first()
    if not pr:
        raise HTTPException(status_code=404, detail="Payroll not found")
    payload = data.model_dump(exclude_unset=True) if hasattr(data, "model_dump") else data.dict(exclude_unset=True)
    if "payment_mode" in payload and payload["payment_mode"] is not None:
        mode = str(payload["payment_mode"]).strip().lower()
        if mode not in VALID_PAYMENT_MODES:
            raise HTTPException(status_code=400, detail="payment_mode must be 100_bank, 100_cash, or split")
        payload["payment_mode"] = mode
    if "period_start" in payload and "period_end" in payload:
        if payload["period_start"] and payload["period_end"] and payload["period_start"] > payload["period_end"]:
            raise HTTPException(status_code=400, detail="period_start cannot be after period_end")
    elif "period_start" in payload and payload["period_start"] and pr.period_end and payload["period_start"] > pr.period_end:
        raise HTTPException(status_code=400, detail="period_start cannot be after period_end")
    elif "period_end" in payload and payload["period_end"] and pr.period_start and payload["period_end"] < pr.period_start:
        raise HTTPException(status_code=400, detail="period_end cannot be before period_start")
    for field in ("total_hours", "hourly_rate", "bank_amount", "cash_amount", "allowance_total"):
        if field in payload and payload[field] is not None and payload[field] < 0:
            raise HTTPException(status_code=400, detail=f"{field} cannot be negative")
    if "status" in payload:
        st = str(payload["status"] or "").strip().lower()
        if st not in VALID_PAYROLL_STATUSES:
            raise HTTPException(status_code=400, detail="status must be pending, approved or processed")
        payload["status"] = st
    figures_changed = any(
        f in payload and payload[f] is not None and getattr(pr, f) != payload[f] for f in _PAY_FIELDS
    )
    for k, v in payload.items():
        setattr(pr, k, v)
    if figures_changed and "status" not in payload and (pr.status or "pending") != "pending":
        pr.status = "pending"
    # Keep bank/cash consistent with payment mode when mode changes and amounts not both provided
    mode = pr.payment_mode or "100_bank"
    base = float(pr.total_hours or 0) * float(pr.hourly_rate or 0) + float(pr.allowance_total or 0)
    if mode == "100_bank" and "bank_amount" not in payload and "cash_amount" not in payload:
        pr.bank_amount = base
        pr.cash_amount = 0.0
    elif mode == "100_cash" and "bank_amount" not in payload and "cash_amount" not in payload:
        pr.cash_amount = base
        pr.bank_amount = 0.0
    db.commit()
    db.refresh(pr)
    return pr


def set_payroll_status(db: Session, ids: list[int], status: str, user_id: int) -> list[Payroll]:
    """Approve, process or reopen several records at once (company-scoped)."""
    st = str(status or "").strip().lower()
    if st not in VALID_PAYROLL_STATUSES:
        raise HTTPException(status_code=400, detail="status must be pending, approved or processed")
    if not ids:
        return []
    company = get_company_by_user_id(db, user_id)
    rows = (
        db.query(Payroll)
        .filter(Payroll.id.in_(ids), Payroll.company_id == company.id, Payroll.deleted_at.is_(None))
        .all()
    )
    for pr in rows:
        pr.status = st
    db.commit()
    for pr in rows:
        db.refresh(pr)
    return rows
