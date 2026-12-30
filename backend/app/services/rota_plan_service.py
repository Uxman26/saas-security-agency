import json
from datetime import date, datetime, timedelta, timezone
from typing import List, Optional

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.orm import Session, joinedload, load_only

from app.models import Assignment, Attendance, Client, Guard, RotaPlan, ShiftLateLog, Site
from app.schemas import OpenShiftResponse, RotaPlanCopy, RotaPlanCreate, RotaPlanDetail, RotaPlanListItem, RotaPlanPublishResult, RotaPlanUpdate
from app.services import shift_audit_service
from app.services.recycle_bin import archive as _bin_archive
from app.services.cancel_reasons import planner_cancel_reason
from app.services.company_service import get_company_by_user_id
from app.services.attendance_service import AGREED_HOURS_STATUSES, CANCELLED_PAID, CANCELLED_UNPAID, LAST_MIN_COVER
from app.services.early_finish_hours import agreed_early_finish_hours
from app.services.rate_service import normalize_pay_type
from app.services.rota_service import _late_minutes, normalize_shift_type
from app.services.shift_clock import local_now, shift_has_started
from app.services.work_filters import WorkScope, resolve_work_scope


def _block_portal_roles(db: Session, user_id: int) -> None:
    """Refuse a portal login outright. Used on every path that writes a plan.

    Editing is all-or-nothing: planner_data is one JSON tree covering every employee and
    every site in the company, so a client saving it would be writing other clients'
    shifts. Reads are different — see _portal_user, which serves portal logins a copy
    rebuilt from their own sites' assignments instead of the stored tree.
    """
    from app.models import User
    from app.services.portal_access import is_portal_role

    user = db.query(User).filter(User.id == user_id).first()
    if user and is_portal_role(user):
        raise HTTPException(status_code=403, detail="Insufficient permissions")


def _portal_user(db: Session, user_id: int):
    """The caller if they are a portal login, else None."""
    from app.models import User
    from app.services.portal_access import is_portal_role

    user = db.query(User).filter(User.id == user_id).first()
    if user and is_portal_role(user):
        return user
    return None


def _visible_site_ids(db: Session, user) -> set[int]:
    """Site ids this portal login may see, via the same filter the Sites list uses."""
    from app.services.portal_access import filter_sites_for_user

    q = filter_sites_for_user(db, user, db.query(Site.id).filter(Site.company_id == user.company_id))
    return {row[0] for row in q.all()}


def _portal_guard_id(db: Session, user) -> Optional[int]:
    """The guard a Staff login is limited to, or None for a Client login.

    Site scope alone is too wide for Staff. staff_site_ids resolves to every site the
    guard has ever been rota'd onto, so filtering a rota by site would show them every
    colleague's shifts, rates and hours at those sites — which is what the Assignments
    and attendance modules already refuse via filter_assignments_for_user. Clients are
    different: a rota for their own site is theirs to read in full.

    Returns _NO_GUARD when a Staff login has no guard record, so callers fail closed
    instead of falling back to the client-style site-wide scope.
    """
    from app.services.portal_access import get_linked_guard, is_staff_portal_user

    if not is_staff_portal_user(user):
        return None
    guard = get_linked_guard(db, user)
    return guard.id if guard else _NO_GUARD


# No guard row can have this id, so it matches nothing.
_NO_GUARD = -1


def _end_date(start: date, day_count: int) -> date:
    return start + timedelta(days=max(1, day_count) - 1)


def _count_shifts_from_json(planner_data: Optional[str]) -> int:
    if not planner_data:
        return 0
    try:
        data = json.loads(planner_data)
    except json.JSONDecodeError:
        return 0
    n = 0
    for by_d in (data.get("shifts") or {}).values():
        for day_shifts in (by_d or {}).values():
            n += len(day_shifts or [])
    return n


def _count_staff_from_json(planner_data: Optional[str]) -> int:
    if not planner_data:
        return 0
    try:
        data = json.loads(planner_data)
    except json.JSONDecodeError:
        return 0
    return len(data.get("employees") or [])


def _span_from_planner_days(planner_data: Optional[str]) -> Optional[tuple]:
    """Derive start/end/day_count from planner days[] when present."""
    if not planner_data:
        return None
    try:
        data = json.loads(planner_data)
    except json.JSONDecodeError:
        return None
    if not isinstance(data, dict):
        return None
    days = data.get("days") or []
    if not isinstance(days, list) or not days:
        return None
    try:
        start = date.fromisoformat(str(days[0])[:10])
        end = date.fromisoformat(str(days[-1])[:10])
    except ValueError:
        return None
    return start, end, len(days)


def _apply_plan_span(plan: RotaPlan, start: date, day_count: int) -> None:
    n = max(1, min(90, int(day_count)))
    plan.start_date = start
    plan.day_count = n
    plan.end_date = _end_date(start, n)


def _site_names_from_json(planner_data: Optional[str]) -> List[str]:
    """Distinct site names a draft's planner shifts name, in first-seen order.

    A draft has no assignments yet — its shifts carry the site as free text — so this is
    the only place the sites can come from until the rota is published.
    """
    if not planner_data:
        return []
    try:
        data = json.loads(planner_data)
    except json.JSONDecodeError:
        return []
    if not isinstance(data, dict):
        return []
    seen: dict[str, str] = {}
    for by_day in (data.get("shifts") or {}).values():
        for day_shifts in (by_day or {}).values():
            for sh in day_shifts or []:
                if not isinstance(sh, dict):
                    continue
                name = str(sh.get("site") or "").strip()
                if name and name.lower() not in seen:
                    seen[name.lower()] = name
    return list(seen.values())


def _plan_site_and_client_names(db: Session, plan: RotaPlan) -> tuple[List[str], List[str]]:
    """The sites this rota works, and the clients those sites belong to."""
    if plan.status == "published":
        rows = (
            db.query(Site.name, Client.name)
            .select_from(Assignment)
            .join(Site, Site.id == Assignment.site_id)
            .outerjoin(Client, Client.id == Site.client_id)
            .filter(Assignment.rota_plan_id == plan.id)
            .distinct()
            .all()
        )
        sites = sorted({r[0] for r in rows if r[0]})
        clients = sorted({r[1] for r in rows if r[1]})
        return sites, clients

    sites = _site_names_from_json(plan.planner_data)
    if not sites:
        return [], []
    lowered = [n.lower() for n in sites]
    rows = (
        db.query(Site.name, Client.name)
        .outerjoin(Client, Client.id == Site.client_id)
        .filter(Site.company_id == plan.company_id, func.lower(Site.name).in_(lowered))
        .all()
    )
    clients = sorted({r[1] for r in rows if r[1]})
    return sorted(sites), clients


def _staff_ids_with_shifts_from_json(planner_data: Optional[str]) -> set:
    """Staff who actually hold shifts on this rota, by id.

    The planner's employees[] is only who appears on the grid; somebody added to the rota
    but never given a shift has nothing to publish and must not be counted as missing.
    """
    if not planner_data:
        return set()
    try:
        data = json.loads(planner_data)
    except json.JSONDecodeError:
        return set()
    if not isinstance(data, dict):
        return set()
    out = set()
    for emp_id, by_day in (data.get("shifts") or {}).items():
        has_shift = any(day_shifts for day_shifts in (by_day or {}).values())
        if not has_shift:
            continue
        try:
            out.add(int(emp_id))
        except (TypeError, ValueError):
            continue
    return out


def _unpublished_staff_count(db: Session, plan: RotaPlan) -> int:
    """Staff on a published rota whose shifts were never published.

    Publishing is per-employee, so a rota can read "Published" while some people on it
    were never sent — their shifts exist only in the planner and so are invisible to
    attendance, payroll and invoicing. A draft returns 0: its status already says that
    nothing on it is published, and repeating that per-head is just noise.
    """
    if plan.status != "published":
        return 0
    with_shifts = _staff_ids_with_shifts_from_json(plan.planner_data)
    if not with_shifts:
        return 0
    return len(with_shifts - set(_published_guard_ids(db, plan.id)))


def _unmarked_counts(db: Session, plan_ids: List[int], now: datetime) -> dict:
    if not plan_ids:
        return {}
    rows = (
        db.query(Assignment)
        .filter(Assignment.rota_plan_id.in_(plan_ids), Assignment.date <= now.date())
        .all()
    )
    if not rows:
        return {}
    ids = [row.id for row in rows]
    att_map = {}
    for att in db.query(Attendance).filter(Attendance.assignment_id.in_(ids)).all():
        att_map.setdefault(att.assignment_id, att)
    late_ids = {
        row[0]
        for row in db.query(ShiftLateLog.assignment_id).filter(ShiftLateLog.assignment_id.in_(ids)).distinct()
    }
    counts: dict = {}
    for row in rows:
        if row.id in late_ids:
            continue
        att = att_map.get(row.id)
        if att and (att.booked_at or (att.status or "").strip()):
            continue
        if not shift_has_started(row.date, row.shift_start, now):
            continue
        counts[row.rota_plan_id] = counts.get(row.rota_plan_id, 0) + 1
    return counts


def _unmarked_attendance_count(db: Session, plan: RotaPlan) -> int:
    if plan.status != "published":
        return 0
    return int(_unmarked_counts(db, [plan.id], local_now(getattr(plan, "company", None))).get(plan.id, 0) or 0)


def _to_list_item(db: Session, plan: RotaPlan, *, include_counts: bool = True) -> RotaPlanListItem:
    if plan.status == "published":
        shift_count = db.query(Assignment).filter(Assignment.rota_plan_id == plan.id).count()
        staff_count = (
            db.query(func.count(func.distinct(Assignment.guard_id)))
            .filter(Assignment.rota_plan_id == plan.id)
            .scalar()
            or 0
        )
    else:
        shift_count = _count_shifts_from_json(plan.planner_data)
        staff_count = _count_staff_from_json(plan.planner_data)
    # Prefer live planner length so list dates update when days are added/removed
    span = _span_from_planner_days(plan.planner_data)
    start_date = span[0] if span else plan.start_date
    end_date = span[1] if span else plan.end_date
    day_count = span[2] if span else plan.day_count
    site_names, client_names = _plan_site_and_client_names(db, plan)
    return RotaPlanListItem(
        id=plan.id,
        name=plan.name,
        start_date=start_date,
        end_date=end_date,
        day_count=day_count,
        view_mode=plan.view_mode,
        budget=float(plan.budget or 0),
        status=plan.status,
        shift_count=shift_count,
        staff_count=int(staff_count),
        site_names=site_names,
        client_names=client_names,
        unmarked_attendance_count=_unmarked_attendance_count(db, plan) if include_counts else 0,
        unpublished_staff_count=_unpublished_staff_count(db, plan) if include_counts else 0,
        planned_shift_count=_count_shifts_from_json(plan.planner_data),
        created_at=plan.created_at,
        updated_at=plan.updated_at,
        published_at=plan.published_at,
    )


def _compact_list_item(plan: RotaPlan) -> RotaPlanListItem:
    return RotaPlanListItem(
        id=plan.id,
        name=plan.name,
        start_date=plan.start_date,
        end_date=plan.end_date,
        day_count=plan.day_count,
        view_mode=plan.view_mode,
        budget=float(plan.budget or 0),
        status=plan.status,
        created_at=plan.created_at,
        updated_at=plan.updated_at,
        published_at=plan.published_at,
    )


def _to_list_items(db: Session, plans: List[RotaPlan]) -> List[RotaPlanListItem]:
    if not plans:
        return []
    published_ids = [p.id for p in plans if p.status == "published"]
    counts: dict = {}
    staff_counts: dict = {}
    names: dict = {}
    unmarked: dict = {}
    published_guards: dict = {}
    if published_ids:
        for pid, sc, stc in (
            db.query(
                Assignment.rota_plan_id,
                func.count(Assignment.id),
                func.count(func.distinct(Assignment.guard_id)),
            )
            .filter(Assignment.rota_plan_id.in_(published_ids))
            .group_by(Assignment.rota_plan_id)
        ):
            counts[pid] = sc
            staff_counts[pid] = stc
        for pid, sname, cname in (
            db.query(Assignment.rota_plan_id, Site.name, Client.name)
            .select_from(Assignment)
            .join(Site, Site.id == Assignment.site_id)
            .outerjoin(Client, Client.id == Site.client_id)
            .filter(Assignment.rota_plan_id.in_(published_ids))
            .distinct()
        ):
            bucket = names.setdefault(pid, (set(), set()))
            if sname:
                bucket[0].add(sname)
            if cname:
                bucket[1].add(cname)
        for pid, gid in (
            db.query(Assignment.rota_plan_id, Assignment.guard_id)
            .filter(Assignment.rota_plan_id.in_(published_ids), Assignment.guard_id.isnot(None))
            .distinct()
        ):
            published_guards.setdefault(pid, set()).add(int(gid))
        unmarked = _unmarked_counts(db, published_ids, local_now(getattr(plans[0], "company", None)))

    draft_site_lower: dict = {}
    company_id = plans[0].company_id
    draft_names = []
    for plan in plans:
        if plan.status != "published":
            draft_names.extend(_site_names_from_json(plan.planner_data))
    lowered = list({n.lower() for n in draft_names if n})
    if lowered:
        for sname, cname in (
            db.query(Site.name, Client.name)
            .outerjoin(Client, Client.id == Site.client_id)
            .filter(Site.company_id == company_id, func.lower(Site.name).in_(lowered))
            .all()
        ):
            if sname:
                draft_site_lower[sname.lower()] = cname

    out: List[RotaPlanListItem] = []
    for plan in plans:
        span = _span_from_planner_days(plan.planner_data)
        start_date = span[0] if span else plan.start_date
        end_date = span[1] if span else plan.end_date
        day_count = span[2] if span else plan.day_count
        if plan.status == "published":
            site_set, client_set = names.get(plan.id, (set(), set()))
            with_shifts = _staff_ids_with_shifts_from_json(plan.planner_data)
            unpublished = len(with_shifts - published_guards.get(plan.id, set())) if with_shifts else 0
            out.append(
                RotaPlanListItem(
                    id=plan.id,
                    name=plan.name,
                    start_date=start_date,
                    end_date=end_date,
                    day_count=day_count,
                    view_mode=plan.view_mode,
                    budget=float(plan.budget or 0),
                    status=plan.status,
                    shift_count=int(counts.get(plan.id, 0) or 0),
                    staff_count=int(staff_counts.get(plan.id, 0) or 0),
                    site_names=sorted(site_set),
                    client_names=sorted(client_set),
                    unmarked_attendance_count=int(unmarked.get(plan.id, 0) or 0),
                    unpublished_staff_count=unpublished,
                    planned_shift_count=_count_shifts_from_json(plan.planner_data),
                    created_at=plan.created_at,
                    updated_at=plan.updated_at,
                    published_at=plan.published_at,
                )
            )
            continue
        sites = _site_names_from_json(plan.planner_data)
        clients = sorted(
            {draft_site_lower[n.lower()] for n in sites if n and n.lower() in draft_site_lower and draft_site_lower[n.lower()]}
        )
        out.append(
            RotaPlanListItem(
                id=plan.id,
                name=plan.name,
                start_date=start_date,
                end_date=end_date,
                day_count=day_count,
                view_mode=plan.view_mode,
                budget=float(plan.budget or 0),
                status=plan.status,
                shift_count=_count_shifts_from_json(plan.planner_data),
                staff_count=_count_staff_from_json(plan.planner_data),
                site_names=sorted(sites),
                client_names=clients,
                unmarked_attendance_count=0,
                unpublished_staff_count=0,
                planned_shift_count=_count_shifts_from_json(plan.planner_data),
                created_at=plan.created_at,
                updated_at=plan.updated_at,
                published_at=plan.published_at,
            )
        )
    return out


def _plan_matches_scope(db: Session, plan: RotaPlan, scope: WorkScope, site_ids_by_name: dict) -> bool:
    """Whether a rota holds at least one shift the filters allow.

    A published rota is checked against its assignments; a draft only exists as planner
    JSON, whose shifts name their site as free text, so those names are matched back to
    site records before the scope is applied.
    """
    if plan.status == "published":
        q = db.query(Assignment.id).filter(Assignment.rota_plan_id == plan.id)
        q = scope.apply(q, Assignment.site_id, Assignment.guard_id)
        return db.query(q.exists()).scalar() is True

    try:
        data = json.loads(plan.planner_data or "{}")
    except (json.JSONDecodeError, TypeError):
        return False
    if not isinstance(data, dict):
        return False
    for emp_id, by_day in (data.get("shifts") or {}).items():
        try:
            gid = int(emp_id)
        except (TypeError, ValueError):
            continue
        for day_shifts in (by_day or {}).values():
            for sh in day_shifts or []:
                if not isinstance(sh, dict):
                    continue
                name = str(sh.get("site") or "").strip().lower()
                if scope.matches(site_ids_by_name.get(name), gid):
                    return True
    return False


def list_rota_plans(
    db: Session,
    user_id: int,
    *,
    client_id: Optional[int] = None,
    site_id: Optional[int] = None,
    contractor_id: Optional[str] = None,
    sub_contractor_id: Optional[str] = None,
    guard_id: Optional[int] = None,
    job_title: Optional[str] = None,
    compact: bool = False,
) -> List[RotaPlanListItem]:
    """The rota list, optionally narrowed to rotas that contain matching shifts.

    Picking a client keeps every rota touching any of that client's sites — the scope
    resolves the client to its site ids first, so all ten of its sites are covered by
    the one pick.
    """
    company = get_company_by_user_id(db, user_id)
    q = db.query(RotaPlan).filter(RotaPlan.company_id == company.id)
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
    portal = _portal_user(db, user_id)
    if compact and not portal and not scope.active:
        rows = (
            q.options(
                load_only(
                    RotaPlan.id,
                    RotaPlan.company_id,
                    RotaPlan.name,
                    RotaPlan.start_date,
                    RotaPlan.end_date,
                    RotaPlan.day_count,
                    RotaPlan.view_mode,
                    RotaPlan.budget,
                    RotaPlan.status,
                    RotaPlan.created_at,
                    RotaPlan.updated_at,
                    RotaPlan.published_at,
                )
            )
            .order_by(RotaPlan.created_at.desc())
            .all()
        )
        return [_compact_list_item(p) for p in rows]

    rows = q.order_by(RotaPlan.created_at.desc()).all()
    if scope.active:
        site_ids_by_name = {
            (name or "").strip().lower(): sid
            for sid, name in db.query(Site.id, Site.name).filter(Site.company_id == company.id).all()
            if name
        }
        rows = [p for p in rows if _plan_matches_scope(db, p, scope, site_ids_by_name)]
    if not portal:
        return _to_list_items(db, rows)

    # A portal login sees a rota only if it holds shifts it is allowed to read — their
    # own sites for a Client, their own shifts for a member of Staff — and the counts
    # describe just those shifts, never the whole company's. Drafts are invisible:
    # nothing is committed to a site until the rota is published, and the draft tree
    # names sites as free text with no site_id to filter on.
    site_ids = _visible_site_ids(db, portal)
    guard_id = _portal_guard_id(db, portal)
    out: List[RotaPlanListItem] = []
    if not site_ids:
        return out
    scope = [Assignment.site_id.in_(site_ids)]
    if guard_id is not None:
        scope.append(Assignment.guard_id == guard_id)
    for plan in rows:
        if plan.status != "published":
            continue
        visible = db.query(Assignment).filter(Assignment.rota_plan_id == plan.id, *scope)
        shift_count = visible.count()
        if not shift_count:
            continue
        staff_count = (
            db.query(func.count(func.distinct(Assignment.guard_id)))
            .filter(Assignment.rota_plan_id == plan.id, *scope)
            .scalar()
            or 0
        )
        item = _to_list_item(db, plan)
        # Metadata must match what this login can see — never the whole shared plan.
        site_q = (
            db.query(Site.name, Client.name)
            .select_from(Assignment)
            .join(Site, Site.id == Assignment.site_id)
            .outerjoin(Client, Client.id == Site.client_id)
            .filter(Assignment.rota_plan_id == plan.id, *scope)
            .distinct()
            .all()
        )
        s_names = sorted({(n or "").strip() for n, _ in site_q if n})
        c_names = sorted({(n or "").strip() for _, n in site_q if n})
        out.append(
            item.model_copy(
                update={
                    "shift_count": shift_count,
                    "staff_count": int(staff_count),
                    "site_names": s_names,
                    "client_names": c_names,
                    "budget": 0.0,
                    "unmarked_attendance_count": 0,
                    "unpublished_staff_count": 0,
                    # Planner totals are company-wide; a portal login sees only its share.
                    "planned_shift_count": shift_count,
                }
            )
        )
    return out


_AVATAR_PALETTE = ["#3b82f6", "#8b5cf6", "#10b981", "#f59e0b", "#ef4444", "#ec4899", "#06b6d4", "#f97316"]
_SHIFT_COLOR_OPTS = [
    "#3b82f6",
    "#8b5cf6",
    "#6366f1",
    "#06b6d4",
    "#0ea5e9",
    "#14b8a6",
    "#10b981",
    "#22c55e",
    "#84cc16",
    "#eab308",
    "#f59e0b",
    "#f97316",
    "#ef4444",
    "#ec4899",
    "#d946ef",
    "#a855f7",
    "#64748b",
    "#78716f",
]
_SHIFT_COLOR = _SHIFT_COLOR_OPTS[0]


def _parse_planner(raw: Optional[str]) -> Optional[dict]:
    if not raw:
        return None
    try:
        data = json.loads(raw)
        return data if isinstance(data, dict) else None
    except json.JSONDecodeError:
        return None


def _shift_count(shifts: Optional[dict]) -> int:
    n = 0
    for by_d in (shifts or {}).values():
        for blocks in (by_d or {}).values():
            n += len(blocks or [])
    return n


def _parse_shift_rate(raw) -> Optional[float]:
    if raw is None or raw == "":
        return None
    try:
        v = float(raw)
        return v if v >= 0 else None
    except (TypeError, ValueError):
        return None


def _parse_invoice_without_break(raw) -> bool:
    """Whether the client is billed the full shift with no break taken off.

    True unless the shift explicitly says otherwise: staff go unpaid for their break, but
    the client is charged for the post being covered, so the staff deduction is never
    carried onto the invoice by default.
    """
    if raw is None or raw == "":
        return True
    if isinstance(raw, str):
        return raw.strip().lower() not in ("0", "false", "no", "off")
    return bool(raw)


def _employee_profile_rate(
    db: Session,
    company_id: int,
    guard_id: int,
    on_date: date,
    *,
    guards_by_id: Optional[dict] = None,
    rates_by_guard: Optional[dict] = None,
    pay_type: Optional[str] = None,
) -> Optional[float]:
    """The staff profile's rate for a shift of the given job type.

    With no job type the profile decides, as before: a per-job profile gives its job rate.
    An hourly shift for per-job staff, or a per-job shift for hourly staff, takes the rate
    of the type asked for.
    """
    from app.models import GuardRate
    from app.services.rate_service import PAY_HOURLY, PAY_PER_JOB, normalize_pay_type, profile_hourly_rate, profile_per_job_rate

    guard = (guards_by_id or {}).get(guard_id)
    if guard is None:
        guard = db.query(Guard).filter(Guard.id == guard_id, Guard.company_id == company_id).first()
    kind = normalize_pay_type(pay_type)
    job = profile_per_job_rate(guard)
    if kind == PAY_PER_JOB:
        if job is not None:
            return float(job)
        raw_job = getattr(guard, "per_job_rate", None) if guard else None
        return float(raw_job) if raw_job is not None and float(raw_job) > 0 else None
    if job is not None and kind != PAY_HOURLY:
        return float(job)
    if kind == PAY_HOURLY and job is not None and guard is not None:
        hr = getattr(guard, "hourly_rate", None)
        if hr is not None and float(hr) > 0:
            return float(hr)
    profile = profile_hourly_rate(guard)
    if profile is not None and profile > 0:
        return float(profile)
    if rates_by_guard is not None:
        for gr in rates_by_guard.get(guard_id) or []:
            if gr.effective_from and gr.effective_from <= on_date:
                if gr.hourly_rate is not None and float(gr.hourly_rate) > 0:
                    return float(gr.hourly_rate)
                break
        return None
    gr = (
        db.query(GuardRate)
        .filter(GuardRate.guard_id == guard_id, GuardRate.effective_from <= on_date)
        .order_by(GuardRate.effective_from.desc())
        .first()
    )
    if gr and gr.hourly_rate is not None and float(gr.hourly_rate) > 0:
        return float(gr.hourly_rate)
    return None


def _load_rate_lookups(db: Session, company_id: int) -> tuple[dict, dict]:
    from app.models import GuardRate

    guards = db.query(Guard).filter(Guard.company_id == company_id).all()
    guards_by_id = {g.id: g for g in guards}
    rates = (
        db.query(GuardRate)
        .filter(GuardRate.guard_id.in_(list(guards_by_id.keys()) or [-1]))
        .order_by(GuardRate.guard_id, GuardRate.effective_from.desc())
        .all()
    )
    rates_by_guard: dict = {}
    for gr in rates:
        rates_by_guard.setdefault(gr.guard_id, []).append(gr)
    return guards_by_id, rates_by_guard


def _enforce_rates_on_reassign(db: Session, company_id: int, old_json: Optional[str], new_json: Optional[str]) -> Optional[str]:
    if not new_json:
        return new_json
    try:
        new_data = json.loads(new_json)
    except (json.JSONDecodeError, TypeError):
        return new_json
    if not isinstance(new_data, dict):
        return new_json
    events = shift_audit_service.diff_planner(
        shift_audit_service._parse(old_json),
        shift_audit_service._parse(new_json),
    )
    changed = False
    for ev in events:
        if ev.get("action") != "shift_reassigned":
            continue
        after = ev.get("after") or {}
        gid = after.get("guard_id")
        dk = after.get("date")
        slot = int(after.get("slot") or 0)
        if gid is None or not dk:
            continue
        try:
            on_date = date.fromisoformat(str(dk)[:10])
        except ValueError:
            continue
        from app.services.rate_service import profile_pay_type

        by_emp = new_data.setdefault("shifts", {}).setdefault(str(int(gid)), {})
        blocks = by_emp.get(str(dk)[:10])
        if not isinstance(blocks, list) or slot < 0 or slot >= len(blocks):
            continue
        block = blocks[slot]
        if not isinstance(block, dict):
            continue
        cur = _parse_shift_rate(block.get("shiftRate"))
        # A rate that differs from the one the shift had was chosen for this person in the
        # shift dialog: whatever the rate box showed is what gets saved.
        if cur is not None and cur != _parse_shift_rate((ev.get("before") or {}).get("rate")):
            continue
        # Otherwise the shift takes the new person's own terms: their job type and rate.
        guard = db.query(Guard).filter(Guard.id == int(gid), Guard.company_id == company_id).first()
        pay_type = profile_pay_type(guard)
        rate = _employee_profile_rate(db, company_id, int(gid), on_date, pay_type=pay_type)
        # No profile rate to take: keep the shift's rate rather than blanking it.
        if rate is None:
            continue
        if cur != rate:
            block["shiftRate"] = rate
            changed = True
        if block.get("payType") != pay_type:
            block["payType"] = pay_type
            changed = True
    return json.dumps(new_data) if changed else new_json


def _delete_plan_assignments(db: Session, plan_id: int, guard_id: Optional[int] = None) -> None:
    q = db.query(Assignment.id).filter(Assignment.rota_plan_id == plan_id)
    if guard_id is not None:
        q = q.filter(Assignment.guard_id == guard_id)
    assignment_ids = [row[0] for row in q.all()]
    if assignment_ids:
        db.query(Attendance).filter(Attendance.assignment_id.in_(assignment_ids)).delete(
            synchronize_session=False
        )
        # Republishing recreates assignment rows, so history rows keep their snapshot and
        # drop the pointer rather than being deleted along with the assignment.
        shift_audit_service.detach_assignments(db, assignment_ids)
    del_q = db.query(Assignment).filter(Assignment.rota_plan_id == plan_id)
    if guard_id is not None:
        del_q = del_q.filter(Assignment.guard_id == guard_id)
    del_q.delete(synchronize_session=False)


def _published_guard_ids(db: Session, plan_id: int) -> List[int]:
    rows = (
        db.query(Assignment.guard_id)
        .filter(Assignment.rota_plan_id == plan_id)
        .distinct()
        .all()
    )
    return sorted({int(r[0]) for r in rows if r[0] is not None})


def _missing_staff_ids(db: Session, plan: RotaPlan) -> List[int]:
    """Staff on the planner whose record no longer exists (deleted for good, not archived)."""
    ids = {
        int(str(e.get("id")))
        for e in (_parse_planner(plan.planner_data) or {}).get("employees") or []
        if isinstance(e, dict) and str(e.get("id")).isdigit()
    }
    if not ids:
        return []
    found = {r[0] for r in db.query(Guard.id).filter(Guard.company_id == plan.company_id, Guard.id.in_(ids))}
    return sorted(ids - found)


def get_rota_plan(db: Session, user_id: int, plan_id: int) -> RotaPlanDetail:
    company = get_company_by_user_id(db, user_id)
    plan = db.query(RotaPlan).filter(RotaPlan.id == plan_id, RotaPlan.company_id == company.id).first()
    if not plan:
        raise HTTPException(status_code=404, detail="Rota not found")
    portal = _portal_user(db, user_id)
    if portal:
        return _portal_rota_detail(db, portal, plan)
    base = _to_list_item(db, plan, include_counts=False)
    return RotaPlanDetail(
        **base.model_dump(),
        # Not the stored planner verbatim: attendance recorded against the assignments —
        # from Attendance, the staff portal, the by-shift API — is laid over the planner's
        # own copy first. Without that the rota screen only ever sees what was marked on
        # the rota screen, so a shift marked absent elsewhere still reads as unmarked and
        # keeps asking to be marked.
        planner_data=_planner_data_with_recorded_attendance(db, plan),
        published_guard_ids=_published_guard_ids(db, plan.id),
        missing_staff_ids=_missing_staff_ids(db, plan),
    )


def _planner_data_with_recorded_attendance(db: Session, plan: RotaPlan) -> Optional[str]:
    """The plan's planner data, reconciled with the attendance actually on record.

    The merge is written back rather than just returned. Leaving the two copies to
    disagree is what made this a data-loss bug and not only a display one: publishing
    rebuilds attendance from the stored planner, so a stale ``on_time`` there would
    overwrite an absence recorded on the Attendance screen the next time anyone
    republished. Healing the stored copy on read keeps a single answer in the system.
    """
    payload = _parse_planner(plan.planner_data)
    if not payload:
        return plan.planner_data
    cleaned = False
    if '"bookingSlot"' in plan.planner_data:
        from app.services.upcoming_booking_service import clear_booking_text, fill_shift_types

        cleaned = clear_booking_text(db, plan.company_id, payload)
        cleaned = fill_shift_types(payload) or cleaned
    merged = _overlay_recorded_attendance(db, plan, payload)
    if not cleaned and (merged is payload or merged.get("attendance") == payload.get("attendance")):
        return plan.planner_data
    plan.planner_data = json.dumps(merged)
    db.commit()
    return plan.planner_data


def _portal_rota_detail(db: Session, user, plan: RotaPlan) -> RotaPlanDetail:
    """A rota as a portal login may see it: their own sites for a Client, their own
    shifts for a member of Staff.

    The stored planner_data is never handed over. The payload is rebuilt from the
    Assignment rows for this plan that the login is allowed to read, so a client cannot
    read another client's shifts, and a guard cannot read a colleague's, even though
    all of them live in the same plan.
    """
    site_ids = _visible_site_ids(db, user)
    guard_id = _portal_guard_id(db, user)
    if plan.status != "published" or not site_ids:
        raise HTTPException(status_code=404, detail="Rota not found")
    payload = _payload_from_assignments(
        db, plan, _parse_planner(plan.planner_data), site_ids=site_ids, guard_id=guard_id
    )
    if not payload["shifts"]:
        raise HTTPException(status_code=404, detail="Rota not found")
    from app.services.portal_access import is_client_portal_user

    if is_client_portal_user(user):
        payload["budget"] = 0.0
        for by_day in payload["shifts"].values():
            for blocks in by_day.values():
                for sh in blocks or []:
                    if isinstance(sh, dict):
                        sh["shiftRate"] = None
    shift_count = sum(len(v) for by_day in payload["shifts"].values() for v in by_day.values())
    site_q = (
        db.query(Site.name, Client.name)
        .select_from(Assignment)
        .join(Site, Site.id == Assignment.site_id)
        .outerjoin(Client, Client.id == Site.client_id)
        .filter(Assignment.rota_plan_id == plan.id, Assignment.site_id.in_(site_ids))
    )
    if guard_id is not None:
        site_q = site_q.filter(Assignment.guard_id == guard_id)
    site_rows = site_q.distinct().all()
    s_names = sorted({(n or "").strip() for n, _ in site_rows if n})
    c_names = sorted({(n or "").strip() for _, n in site_rows if n})
    base = _to_list_item(db, plan, include_counts=False).model_copy(
        update={
            "shift_count": shift_count,
            "staff_count": len(payload["employees"]),
            "site_names": s_names,
            "client_names": c_names,
            "budget": 0.0,
            "unmarked_attendance_count": 0,
            "unpublished_staff_count": 0,
        }
    )
    return RotaPlanDetail(
        **base.model_dump(),
        planner_data=json.dumps(payload),
        # Publish state is an internal concern and drives buttons this login cannot use.
        published_guard_ids=[],
    )


_SHIFT_TYPES = {"morning", "afternoon", "evening", "night"}


def _parse_shift_type(value) -> Optional[str]:
    v = str(value or "").strip().lower()
    return v if v in _SHIFT_TYPES else None


def _normalize_shift(block: dict, idx: int = 0) -> dict:
    b = dict(block or {})
    color = (b.get("color") or "").strip()
    if not color:
        color = _SHIFT_COLOR_OPTS[idx % len(_SHIFT_COLOR_OPTS)]
    out = {
        "start": b.get("start") or "09:00",
        "end": b.get("end") or "17:00",
        "site": b.get("site") or "",
        "notes": b.get("notes") or "",
        "breakH": int(b.get("breakH") or 0),
        "breakM": int(b.get("breakM") or 0),
        "color": color,
        "label": b.get("label") or "",
        "shiftType": _parse_shift_type(b.get("shiftType")),
        "shiftRate": _parse_shift_rate(b.get("shiftRate")),
        "payType": normalize_pay_type(b.get("payType")),
        "invoiceWithoutBreak": _parse_invoice_without_break(b.get("invoiceWithoutBreak")),
        "scheduledEnd": b.get("scheduledEnd") or "",
        "adjustments": b.get("adjustments") or [],
    }
    scheduled_start = (b.get("scheduledStart") or "").strip()
    if scheduled_start:
        out["scheduledStart"] = scheduled_start
    return out


def _normalize_employee(emp: dict, idx: int) -> dict:
    e = dict(emp or {})
    eid = str(e.get("id") or "")
    color = (e.get("avatarColor") or "").strip()
    if not color:
        color = _AVATAR_PALETTE[idx % len(_AVATAR_PALETTE)]
    return {
        "id": eid,
        "name": e.get("name") or "",
        "role": e.get("role") or "Staff",
        "avatarColor": color,
        "rotaPending": bool(e.get("rotaPending")),
    }


def _normalize_shifts_tree(shifts: Optional[dict]) -> dict[str, dict[str, list]]:
    out: dict[str, dict[str, list]] = {}
    for emp_id, by_d in (shifts or {}).items():
        emp_map: dict[str, list] = {}
        for dk, blocks in (by_d or {}).items():
            emp_map[str(dk)] = [_normalize_shift(b, i) for i, b in enumerate(blocks or []) if isinstance(b, dict)]
        if emp_map:
            out[str(emp_id)] = emp_map
    return out


def _planner_shift_lookup(planner: Optional[dict]) -> dict[tuple[str, str, str, str], dict]:
    lookup: dict[tuple[str, str, str, str], dict] = {}
    for emp_id, by_d in (planner.get("shifts") or {}).items() if planner else {}:
        for dk, blocks in (by_d or {}).items():
            for b in blocks or []:
                if not isinstance(b, dict):
                    continue
                key = (str(emp_id), str(dk), str(b.get("start") or ""), str(b.get("end") or ""))
                lookup[key] = b
    return lookup


def _normalize_payload(data: dict, plan: RotaPlan) -> dict:
    employees_raw = data.get("employees") or []
    employees = [_normalize_employee(e, i) for i, e in enumerate(employees_raw) if isinstance(e, dict)]
    emp_by_id = {e["id"]: e for e in employees}
    for i, e in enumerate(employees):
        if not e["id"]:
            continue
        emp_by_id[e["id"]] = e

    attendance = {}
    for key, rec in (data.get("attendance") or {}).items():
        if isinstance(rec, dict):
            attendance[str(key)] = dict(rec)

    return {
        "rotaView": data.get("rotaView") or plan.view_mode or "table",
        "days": list(data.get("days") or _day_keys(plan.start_date, plan.day_count)),
        "employees": employees,
        "shifts": _normalize_shifts_tree(data.get("shifts")),
        "attendance": attendance,
        "budget": float(data.get("budget") if data.get("budget") is not None else plan.budget or 0),
        "inclBreaks": bool(data.get("inclBreaks", False)),
    }


def _merge_planner_with_assignments(planner: dict, built: dict, plan: RotaPlan) -> dict:
    lookup = _planner_shift_lookup(planner)
    p_shifts = _normalize_shifts_tree(planner.get("shifts"))
    merged_shifts = dict(p_shifts)

    for emp_id, by_d in (built.get("shifts") or {}).items():
        for dk, blocks in (by_d or {}).items():
            for i, b in enumerate(blocks or []):
                if not isinstance(b, dict):
                    continue
                key = (str(emp_id), str(dk), str(b.get("start") or ""), str(b.get("end") or ""))
                if key in lookup:
                    merged_shifts.setdefault(str(emp_id), {}).setdefault(str(dk), []).append(
                        _normalize_shift(lookup[key], i)
                    )
                elif str(emp_id) not in merged_shifts or str(dk) not in merged_shifts.get(str(emp_id), {}):
                    merged_shifts.setdefault(str(emp_id), {}).setdefault(str(dk), []).append(_normalize_shift(b, i))

    p_emps = {
        str(e["id"]): _normalize_employee(e, i)
        for i, e in enumerate(planner.get("employees") or [])
        if isinstance(e, dict) and e.get("id")
    }
    b_emps = {
        str(e["id"]): _normalize_employee(e, i)
        for i, e in enumerate(built.get("employees") or [])
        if isinstance(e, dict) and e.get("id")
    }
    employees = []
    seen: set[str] = set()
    for src in (planner.get("employees") or []) + (built.get("employees") or []):
        if not isinstance(src, dict) or not src.get("id"):
            continue
        eid = str(src["id"])
        if eid in seen:
            continue
        seen.add(eid)
        pe = p_emps.get(eid, {})
        be = b_emps.get(eid, {})
        # Prefer live guard name/job_title (built) so rota always reflects Staff profile
        employees.append(
            {
                "id": eid,
                "name": be.get("name") or pe.get("name") or "",
                "role": be.get("role") or pe.get("role") or "Staff",
                "avatarColor": pe.get("avatarColor") or be.get("avatarColor") or _AVATAR_PALETTE[len(employees) % len(_AVATAR_PALETTE)],
            }
        )

    return {
        "rotaView": planner.get("rotaView") or built.get("rotaView") or plan.view_mode or "table",
        "days": list(planner.get("days") or built.get("days") or _day_keys(plan.start_date, plan.day_count)),
        "employees": employees,
        "shifts": merged_shifts if merged_shifts else _normalize_shifts_tree(built.get("shifts")),
        "attendance": dict(planner.get("attendance") or {}),
        "budget": float(
            planner.get("budget") if planner.get("budget") is not None else built.get("budget") if built.get("budget") is not None else plan.budget or 0
        ),
        "inclBreaks": bool(planner.get("inclBreaks", built.get("inclBreaks", False))),
    }


def _day_keys(start: date, day_count: int) -> list[str]:
    n = max(1, day_count)
    return [(start + timedelta(days=i)).isoformat() for i in range(n)]


def _payload_from_assignments(
    db: Session,
    plan: RotaPlan,
    planner: Optional[dict] = None,
    site_ids: Optional[set[int]] = None,
    guard_id: Optional[int] = None,
) -> dict:
    """Rebuild a planner payload from this plan's assignment rows.

    ``site_ids`` narrows it to those sites, which is what makes the result safe to hand
    a portal login: assignments carry a real site_id, unlike the draft tree's free-text
    site names. ``guard_id`` narrows it further to one guard's own shifts, which is the
    scope a Staff login gets.
    """
    lookup = _planner_shift_lookup(planner)
    q = (
        db.query(Assignment)
        .options(joinedload(Assignment.guard), joinedload(Assignment.site))
        .filter(Assignment.rota_plan_id == plan.id)
    )
    if site_ids is not None:
        q = q.filter(Assignment.site_id.in_(site_ids or {0}))
    if guard_id is not None:
        q = q.filter(Assignment.guard_id == guard_id)
    rows = q.order_by(Assignment.date, Assignment.id).all()
    days = _day_keys(plan.start_date, plan.day_count)
    employees: dict[str, dict] = {}
    shifts: dict[str, dict[str, list]] = {}
    slot_by_assignment: dict[int, str] = {}
    shift_idx = 0
    for a in rows:
        if not a.guard:
            continue
        eid = str(a.guard_id)
        if eid not in employees:
            idx = len(employees)
            pe = None
            if planner:
                for e in planner.get("employees") or []:
                    if isinstance(e, dict) and str(e.get("id")) == eid:
                        pe = e
                        break
            employees[eid] = _normalize_employee(
                {
                    "id": eid,
                    "name": a.guard.full_name,
                    "role": a.guard.job_title or "Staff",
                    "avatarColor": (pe or {}).get("avatarColor"),
                },
                idx,
            )
        dk = a.date.isoformat()
        if dk not in days:
            continue
        bm = int(a.break_minutes or 0)
        base = {
            "start": a.shift_start or "09:00",
            "end": a.shift_end or "17:00",
            "site": (a.site.name if a.site else "") or "",
            "notes": "",
            "breakH": bm // 60,
            "breakM": bm % 60,
            "color": "",
            "label": "",
            "shiftRate": a.shift_rate,
            "payType": a.pay_type,
        }
        matched = lookup.get((eid, dk, base["start"], base["end"]))
        if matched:
            base = {**base, **matched}
        slot = len(shifts.setdefault(eid, {}).setdefault(dk, []))
        shifts[eid][dk].append(_normalize_shift(base, shift_idx))
        slot_by_assignment[a.id] = f"{eid}:{dk}:{slot}"
        shift_idx += 1

    if site_ids is None:
        attendance = dict((planner or {}).get("attendance") or {})
    else:
        # The stored attendance map is keyed by the full planner's slot indices and
        # covers every site, so it cannot be reused for a filtered payload. Rebuild it
        # from the attendance rows of the shifts actually included.
        attendance = _attendance_for_assignments(db, slot_by_assignment)

    return {
        "rotaView": (planner or {}).get("rotaView") or plan.view_mode or "table",
        "days": list((planner or {}).get("days") or days),
        "employees": list(employees.values()),
        "shifts": shifts,
        "attendance": attendance,
        "budget": float((planner or {}).get("budget") if (planner or {}).get("budget") is not None else plan.budget or 0),
        "inclBreaks": bool((planner or {}).get("inclBreaks", False)),
    }


def _local_hm(moment: datetime, zone=None) -> str:
    """HH:MM of a stored (UTC) timestamp in the company's zone."""
    from app.services import timezone_service

    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(zone or timezone_service.zone_for_company(None)).strftime("%H:%M")


def _attendance_for_assignments(db: Session, slot_by_assignment: dict[int, str], zone=None) -> dict:
    """Attendance map keyed by the rebuilt slot indices, for the given assignments only."""
    if not slot_by_assignment:
        return {}
    ids = list(slot_by_assignment)
    out: dict[str, dict] = {}
    rows = db.query(Attendance).filter(Attendance.assignment_id.in_(ids)).all()
    late_logs = {
        log.assignment_id: log
        for log in db.query(ShiftLateLog).filter(ShiftLateLog.assignment_id.in_(ids)).all()
    }
    assignments = {a.id: a for a in db.query(Assignment).filter(Assignment.id.in_(ids)).all()}
    for att in rows:
        key = slot_by_assignment.get(att.assignment_id)
        if not key or key in out:
            continue
        emp_id, dk, si = key.split(":")
        late_m = _late_minutes(
            assignments.get(att.assignment_id),
            att,
            late_logs.get(att.assignment_id),
            zone=zone,
        )
        rec = {
            "status": (att.status or "").strip(),
            "hours": "",
            "paidHours": "" if att.paid_hours is None else str(att.paid_hours),
            "clientHours": "" if att.client_hours is None else str(att.client_hours),
            "cancelReason": planner_cancel_reason(att.status, att.cancel_reason),
            "note": (att.note or ""),
            "empId": emp_id,
            "dk": dk,
            "si": int(si),
        }
        if late_m and (att.status or "").strip().lower() == "late":
            rec["lateMinutes"] = int(late_m)
        if (att.status or "").strip() == LAST_MIN_COVER and att.booked_at:
            rec["arrivedAt"] = _local_hm(att.booked_at, zone)
        if att.booked_off_at:
            rec["clockOut"] = _local_hm(att.booked_off_at, zone)
        out[key] = rec
    return out


ATTENDANCE_STATUSES = {
    "on_time",
    "late",
    "absent",
    "no_show",
    "early_leave",
    CANCELLED_UNPAID,
    CANCELLED_PAID,
    LAST_MIN_COVER,
}


def _parse_paid_hours(raw) -> Optional[float]:
    """Agreed paid hours off a planner attendance record, or None when absent/unusable."""
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        return None
    try:
        return round(float(raw), 2)
    except (TypeError, ValueError):
        return None


def _parse_client_hours(raw) -> Optional[float]:
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        return None
    try:
        return round(float(raw), 2)
    except (TypeError, ValueError):
        return None


def _attendance_shift_key(guard_id: int, shift_date: date, start, site_id) -> tuple:
    """Identity of a shift that survives its assignment row being rebuilt on publish."""
    return (int(guard_id), shift_date, (start or "").strip(), site_id)


def _recorded_attendance_by_shift(
    db: Session, plan_id: int, guard_id: Optional[int] = None
) -> dict[tuple, dict]:
    q = (
        db.query(Attendance, Assignment)
        .join(Assignment, Attendance.assignment_id == Assignment.id)
        .filter(Assignment.rota_plan_id == plan_id)
    )
    if guard_id is not None:
        q = q.filter(Assignment.guard_id == guard_id)
    out: dict[tuple, dict] = {}
    for att, a in q.all():
        status = (att.status or "").strip()
        if status not in ATTENDANCE_STATUSES:
            continue
        key = _attendance_shift_key(a.guard_id, a.date, a.shift_start, a.site_id)
        out.setdefault(
            key,
            {
                "status": status,
                "note": att.note,
                "booked_at": att.booked_at,
                "paid_hours": att.paid_hours,
                "client_hours": att.client_hours,
                "cancel_reason": att.cancel_reason,
            },
        )
    return out


def apply_recorded_attendance_overlay(payload: dict, slots: dict[int, str], recorded: dict) -> dict:
    merged = dict(payload.get("attendance") or {})
    for _aid, key in slots.items():
        rec = recorded.get(key)
        if rec and str(rec.get("status") or "").strip():
            existing = merged.get(key)
            combined = {**existing, **rec} if isinstance(existing, dict) else dict(rec)
            status = str(rec.get("status") or "").strip().lower()
            if isinstance(existing, dict):
                if not rec.get("hours") and existing.get("hours"):
                    combined["hours"] = existing["hours"]
            if status == "late":
                if rec.get("lateMinutes") is not None:
                    combined["lateMinutes"] = rec["lateMinutes"]
                elif isinstance(existing, dict) and existing.get("lateMinutes"):
                    combined["lateMinutes"] = existing["lateMinutes"]
                else:
                    combined.pop("lateMinutes", None)
            else:
                combined.pop("lateMinutes", None)
            merged[key] = combined
        else:
            merged.pop(key, None)
    out = dict(payload)
    out["attendance"] = merged
    return out


def strip_assignment_attendance(db: Session, assignment: Assignment) -> None:
    if not assignment.rota_plan_id:
        return
    plan = db.query(RotaPlan).filter(RotaPlan.id == assignment.rota_plan_id).first()
    if not plan:
        return
    payload = _parse_planner(plan.planner_data)
    if not payload:
        return
    slots = _slot_map_for_plan(db, plan, payload)
    key = slots.get(assignment.id)
    attendance = dict(payload.get("attendance") or {})
    if not key:
        gid = str(assignment.guard_id)
        dk = assignment.date.isoformat() if isinstance(assignment.date, date) else str(assignment.date)[:10]
        prefix = f"{gid}:{dk}:"
        matches = [k for k in attendance if str(k).startswith(prefix)]
        if len(matches) == 1:
            key = matches[0]
    if not key or key not in attendance:
        return
    attendance.pop(key, None)
    payload["attendance"] = attendance
    plan.planner_data = json.dumps(payload)


def _overlay_recorded_attendance(db: Session, plan: RotaPlan, payload: dict) -> dict:
    """Let attendance recorded against assignments win over the planner's own copy.

    The planner keeps a map of attendance keyed by slot so a draft can be marked before it
    is published, but it is only ever written by the rota screen. Anything marked through
    Attendance, the staff portal or the by-shift API lands on the assignment row instead,
    and without this the rota would keep reporting those shifts as unmarked and keep
    offering to mark them — then overwrite the real record on the next publish.

    Assigned slots with no attendance row are treated as unmarked so an undo cannot be
    resurrected from leftover planner JSON. Unpublished slots keep the planner copy.
    """
    slots = _slot_map_for_plan(db, plan, payload)
    if not slots:
        return payload
    from app.models import Company
    from app.services.attendance_service import _company_zone

    company = db.query(Company).filter(Company.id == plan.company_id).first()
    recorded = _attendance_for_assignments(db, slots, zone=_company_zone(company))
    return apply_recorded_attendance_overlay(payload, slots, recorded)


def _slot_map_for_plan(db: Session, plan: RotaPlan, payload: dict) -> dict[int, str]:
    """assignment id -> "emp:day:slot", matched against the payload actually being returned."""
    rows = (
        db.query(Assignment)
        .filter(Assignment.rota_plan_id == plan.id)
        .order_by(Assignment.date, Assignment.id)
        .all()
    )
    if not rows:
        return {}
    shifts = payload.get("shifts") or {}
    used: set[str] = set()
    out: dict[int, str] = {}
    for a in rows:
        eid = str(a.guard_id)
        dk = a.date.isoformat()
        blocks = (shifts.get(eid) or {}).get(dk) or []
        for slot, block in enumerate(blocks):
            if not isinstance(block, dict):
                continue
            key = f"{eid}:{dk}:{slot}"
            if key in used or block.get("awaitingPublish"):
                continue
            start = (block.get("scheduledStart") or block.get("start") or "").strip()
            if start and (a.shift_start or "").strip() and start != (a.shift_start or "").strip():
                continue
            used.add(key)
            out[a.id] = key
            break
    return out


def _extract_payload(db: Session, plan: RotaPlan) -> dict:
    planner = _parse_planner(plan.planner_data)
    built = _payload_from_assignments(db, plan, planner)

    if planner and _shift_count(planner.get("shifts")) > 0:
        payload = _normalize_payload(planner, plan)
    elif _shift_count(built.get("shifts")) > 0:
        payload = (
            _merge_planner_with_assignments(planner, built, plan)
            if planner
            else _normalize_payload(built, plan)
        )
    elif planner:
        payload = _normalize_payload(planner, plan)
    else:
        payload = _normalize_payload(built, plan)

    return _overlay_recorded_attendance(db, plan, payload)


def _remap_payload(
    data: dict,
    old_start: date,
    old_day_count: int,
    new_start: date,
    new_day_count: int,
) -> dict:
    old_days = data.get("days") or _day_keys(old_start, old_day_count)
    new_days = _day_keys(new_start, new_day_count)
    day_map = {old_days[i]: new_days[i] for i in range(min(len(old_days), len(new_days)))}

    new_shifts: dict[str, dict[str, list]] = {}
    for emp_id, by_d in (data.get("shifts") or {}).items():
        emp_map: dict[str, list] = {}
        for old_dk, blocks in (by_d or {}).items():
            new_dk = day_map.get(old_dk)
            if new_dk and blocks:
                emp_map[new_dk] = [_normalize_shift(b, i) for i, b in enumerate(blocks) if isinstance(b, dict)]
        if emp_map:
            new_shifts[str(emp_id)] = emp_map

    new_attendance: dict[str, dict] = {}
    for key, rec in (data.get("attendance") or {}).items():
        parts = str(key).split(":", 2)
        if len(parts) != 3:
            continue
        emp_id, old_dk, si = parts[0], parts[1], parts[2]
        new_dk = day_map.get(old_dk)
        if not new_dk:
            continue
        entry = dict(rec) if isinstance(rec, dict) else {}
        entry["dk"] = new_dk
        entry["empId"] = emp_id
        try:
            entry["si"] = int(si)
        except (TypeError, ValueError):
            pass
        new_attendance[f"{emp_id}:{new_dk}:{si}"] = entry

    out = dict(data)
    out["days"] = new_days
    out["shifts"] = new_shifts
    out["attendance"] = new_attendance
    out["employees"] = [_normalize_employee(e, i) for i, e in enumerate(out.get("employees") or []) if isinstance(e, dict)]
    return out


def _strip_attendance_and_notes(payload: dict) -> dict:
    """Remove attendance records and shift notes / OT / early-finish adjustments."""
    out = dict(payload)
    out["attendance"] = {}
    cleaned_shifts: dict = {}
    for emp_id, by_d in (out.get("shifts") or {}).items():
        emp_map: dict = {}
        for dk, blocks in (by_d or {}).items():
            cleaned = []
            for i, b in enumerate(blocks or []):
                if not isinstance(b, dict):
                    continue
                sh = _normalize_shift(b, i)
                sh["notes"] = ""
                sh["adjustments"] = []
                sh["scheduledEnd"] = ""
                sh.pop("scheduledStart", None)
                cleaned.append(sh)
            if cleaned:
                emp_map[dk] = cleaned
        if emp_map:
            cleaned_shifts[str(emp_id)] = emp_map
    out["shifts"] = cleaned_shifts
    return out


def list_open_shifts(
    db: Session, user_id: int, start: Optional[date] = None, end: Optional[date] = None
) -> List[OpenShiftResponse]:
    """Every shift on a rota's Open shifts row between two dates, soonest first."""
    from app.models import User
    from app.services.portal_access import pinned_site_ids
    from app.services.staff_request_service import OPEN_EMP_ID

    if _portal_user(db, user_id):
        return []
    company = get_company_by_user_id(db, user_id)
    user = db.query(User).filter(User.id == user_id).first()
    allowed_sites = pinned_site_ids(db, user) if user else None
    q = db.query(RotaPlan).filter(
        RotaPlan.company_id == company.id,
        RotaPlan.deleted_at.is_(None),
        RotaPlan.planner_data.contains(f'"{OPEN_EMP_ID}"'),
    )
    if start:
        q = q.filter(RotaPlan.end_date >= start)
    if end:
        q = q.filter(RotaPlan.start_date <= end)
    sites = {
        " ".join(s.name.lower().split()): s for s in db.query(Site).filter(Site.company_id == company.id).all()
    }
    out: List[OpenShiftResponse] = []
    for plan in q.all():
        by_day = ((_parse_planner(plan.planner_data) or {}).get("shifts") or {}).get(OPEN_EMP_ID) or {}
        for dk, blocks in by_day.items():
            try:
                day = date.fromisoformat(str(dk)[:10])
            except ValueError:
                continue
            if (start and day < start) or (end and day > end):
                continue
            for idx, sh in enumerate(blocks or []):
                if not isinstance(sh, dict):
                    continue
                name = (sh.get("site") or "").strip()
                site = sites.get(" ".join(name.lower().split()))
                if allowed_sites is not None and (site is None or site.id not in allowed_sites):
                    continue
                out.append(
                    OpenShiftResponse(
                        key=f"{plan.id}:{day.isoformat()}:{idx}",
                        rota_plan_id=plan.id,
                        rota_name=plan.name,
                        site_id=site.id if site else None,
                        site_name=site.name if site else name,
                        date=day,
                        shift_start=sh.get("start") or "",
                        shift_end=sh.get("end") or "",
                        break_minutes=int(sh.get("breakH") or 0) * 60 + int(sh.get("breakM") or 0),
                        shift_type=normalize_shift_type(sh.get("shiftType"), sh.get("start")),
                        notes=sh.get("notes") or "",
                    )
                )
    return sorted(out, key=lambda o: (o.date, o.shift_start, o.key))


def copy_rota_plan(db: Session, user_id: int, source_id: int, data: RotaPlanCopy) -> RotaPlanDetail:
    _block_portal_roles(db, user_id)
    company = get_company_by_user_id(db, user_id)
    source = db.query(RotaPlan).filter(RotaPlan.id == source_id, RotaPlan.company_id == company.id).first()
    if not source:
        raise HTTPException(status_code=404, detail="Source rota not found")

    day_count = max(1, min(90, data.day_count if data.day_count is not None else source.day_count))
    payload = _extract_payload(db, source)
    remapped = _remap_payload(payload, source.start_date, source.day_count, data.start_date, day_count)
    if not getattr(data, "include_attendance_and_notes", False):
        remapped = _strip_attendance_and_notes(remapped)
    if data.view_mode:
        remapped["rotaView"] = data.view_mode
    if data.budget is not None:
        remapped["budget"] = float(data.budget)

    return create_rota_plan(
        db,
        user_id,
        RotaPlanCreate(
            name=data.name.strip(),
            start_date=data.start_date,
            day_count=day_count,
            view_mode=data.view_mode or remapped.get("rotaView") or source.view_mode or "table",
            budget=float(data.budget if data.budget is not None else source.budget or 0),
            planner_data=json.dumps(remapped),
        ),
    )


def _log_rota_change(db: Session, company_id: int, user_id: int, plan: RotaPlan, prev: dict) -> None:
    """Record a rota-level change (rename or re-dated period) against its shift history."""
    changes = []
    if prev.get("name") != plan.name:
        changes.append({"field": "rota_name", "label": "Rota name", "from": prev.get("name"), "to": plan.name})
    if prev.get("start") != plan.start_date or prev.get("end") != plan.end_date:
        changes.append(
            {
                "field": "rota_period",
                "label": "Rota period",
                "from": f"{prev.get('start')} – {prev.get('end')}",
                "to": f"{plan.start_date} – {plan.end_date}",
            }
        )
    if not changes:
        return
    row = shift_audit_service.record(
        db,
        company_id=company_id,
        user_id=user_id,
        action="shift_rota_changed",
        rota_plan=plan,
        summary=f"Rota changed · {shift_audit_service.format_changes(changes)}",
    )
    row.changes = json.dumps(changes)


def create_rota_plan(db: Session, user_id: int, data: RotaPlanCreate) -> RotaPlanDetail:
    _block_portal_roles(db, user_id)
    company = get_company_by_user_id(db, user_id)
    day_count = max(1, min(90, data.day_count))
    plan = RotaPlan(
        company_id=company.id,
        name=data.name.strip(),
        start_date=data.start_date,
        end_date=_end_date(data.start_date, day_count),
        day_count=day_count,
        view_mode=data.view_mode or "table",
        budget=float(data.budget or 0),
        status="draft",
        planner_data=data.planner_data,
    )
    db.add(plan)
    db.flush()
    shift_audit_service.log_plan_shifts(
        db,
        company_id=company.id,
        user_id=user_id,
        plan=plan,
        planner_json=plan.planner_data,
        action="shift_created",
    )
    db.commit()
    db.refresh(plan)
    return get_rota_plan(db, user_id, plan.id)


def update_rota_plan(db: Session, user_id: int, plan_id: int, data: RotaPlanUpdate) -> RotaPlanDetail:
    _block_portal_roles(db, user_id)
    company = get_company_by_user_id(db, user_id)
    plan = db.query(RotaPlan).filter(RotaPlan.id == plan_id, RotaPlan.company_id == company.id).first()
    if not plan:
        raise HTTPException(status_code=404, detail="Rota not found")
    payload = data.model_dump(exclude_unset=True)
    is_undo = bool(payload.pop("is_undo", False) or False)
    undo_of = (payload.pop("undo_of", None) or None)
    if isinstance(undo_of, str):
        undo_of = undo_of.strip() or None
    else:
        undo_of = None
    was_published = plan.status == "published"
    prev_planner = plan.planner_data
    prev_rota = {"name": plan.name, "start": plan.start_date, "end": plan.end_date}
    if "name" in payload and payload["name"]:
        plan.name = payload["name"].strip()
    if "view_mode" in payload and payload["view_mode"]:
        plan.view_mode = payload["view_mode"]
    if "budget" in payload and payload["budget"] is not None:
        plan.budget = float(payload["budget"])
    if "planner_data" in payload:
        incoming = payload["planner_data"]
        if not is_undo:
            incoming = _enforce_rates_on_reassign(db, company.id, prev_planner, incoming)
        incoming = _drop_stale_awaiting_publish(prev_planner, incoming)
        plan.planner_data = incoming
        span = _span_from_planner_days(plan.planner_data)
        if span:
            _apply_plan_span(plan, span[0], span[2])
    if "start_date" in payload and payload["start_date"] is not None:
        start = payload["start_date"]
        count = payload.get("day_count")
        if count is None:
            count = plan.day_count
        _apply_plan_span(plan, start, count)
    elif "day_count" in payload and payload["day_count"] is not None:
        _apply_plan_span(plan, plan.start_date, payload["day_count"])
    if "status" in payload and payload["status"]:
        plan.status = payload["status"]
    if "planner_data" in payload:
        shift_audit_service.log_planner_change(
            db,
            company_id=company.id,
            user_id=user_id,
            plan=plan,
            old_planner_json=prev_planner,
            new_planner_json=plan.planner_data,
            is_undo=is_undo,
            undo_of=undo_of,
        )
    _log_rota_change(db, company.id, user_id, plan, prev_rota)
    db.commit()
    if "planner_data" in payload:
        if was_published:
            from app.services import attendance_service, rota_notify_service, shift_adjustment_service

            try:
                new_data = json.loads(plan.planner_data or "{}")
            except json.JSONDecodeError:
                new_data = {}
            # One query for every published guard's shifts, then one republish covering
            # all the guards whose shifts actually moved.
            before_by_guard: dict[int, set] = {}
            for key in rota_notify_service.fingerprint_from_assignments(db, plan.id):
                before_by_guard.setdefault(key[0], set()).add(key)
            after_all = rota_notify_service.fingerprint_from_planner_shifts(new_data.get("shifts"))
            after_by_guard: dict[int, set] = {}
            for key in after_all:
                after_by_guard.setdefault(key[0], set()).add(key)
            changed_guards = {
                gid for gid in before_by_guard if before_by_guard[gid] != after_by_guard.get(gid, set())
            }
            structural = bool(changed_guards)
            if structural:
                _publish_guards(db, user_id, plan.id, changed_guards, include_awaiting=False)
            # Rate and job type are not part of a shift's identity, so editing them on a
            # published shift never triggered a republish and the assignment kept the old
            # figures. Carry them across in place.
            if _sync_published_pay_terms(db, plan, new_data):
                db.commit()
            if not structural:
                shift_adjustment_service.sync_published_plan_adjustments(db, user_id, plan)
                shift_adjustment_service.sync_published_plan_lateness(db, user_id, plan)
                attendance_service.sync_published_plan_attendance(db, user_id, plan)
        else:
            from app.services import attendance_service, shift_adjustment_service
            shift_adjustment_service.sync_published_plan_adjustments(db, user_id, plan)
            shift_adjustment_service.sync_published_plan_lateness(db, user_id, plan)
            attendance_service.sync_published_plan_attendance(db, user_id, plan)
    db.refresh(plan)
    return get_rota_plan(db, user_id, plan.id)


def _sync_published_pay_terms(db: Session, plan: RotaPlan, data: dict) -> bool:
    """Copy each planner shift's rate and job type onto its published assignment."""
    rows = (
        db.query(Assignment)
        .options(joinedload(Assignment.site))
        .filter(Assignment.rota_plan_id == plan.id)
        .all()
    )
    if not rows:
        return False
    by_key: dict[tuple, list] = {}
    for a in rows:
        key = (
            int(a.guard_id),
            a.date.isoformat(),
            (a.shift_start or "").strip(),
            " ".join(((a.site.name if a.site else "") or "").lower().split()),
        )
        by_key.setdefault(key, []).append(a)
    changed = False
    for emp_id, by_d in (data.get("shifts") or {}).items():
        try:
            gid = int(emp_id)
        except (TypeError, ValueError):
            continue
        for dk, blocks in (by_d or {}).items():
            for sh in blocks or []:
                if not isinstance(sh, dict):
                    continue
                key = (gid, str(dk)[:10], str(sh.get("start") or "").strip(), " ".join(str(sh.get("site") or "").lower().split()))
                matches = by_key.get(key) or []
                if len(matches) != 1:
                    continue
                a = matches[0]
                rate = _parse_shift_rate(sh.get("shiftRate"))
                pay_type = normalize_pay_type(sh.get("payType"))
                if rate is not None and a.shift_rate != rate:
                    a.shift_rate = rate
                    changed = True
                if pay_type is not None and a.pay_type != pay_type:
                    a.pay_type = pay_type
                    changed = True
                payable, chargeable = agreed_early_finish_hours(sh)
                if a.early_payable_hours != payable or a.early_chargeable_hours != chargeable:
                    a.early_payable_hours = payable
                    a.early_chargeable_hours = chargeable
                    changed = True
    return changed


def delete_rota_plan(db: Session, user_id: int, plan_id: int) -> None:
    _block_portal_roles(db, user_id)
    company = get_company_by_user_id(db, user_id)
    plan = db.query(RotaPlan).filter(RotaPlan.id == plan_id, RotaPlan.company_id == company.id).first()
    if not plan:
        raise HTTPException(status_code=404, detail="Rota not found")
    # Log before the rows go: the history keeps its own copy of the rota name and shift
    # detail, so it still reads correctly once the plan itself is gone.
    shift_audit_service.log_plan_shifts(
        db,
        company_id=company.id,
        user_id=user_id,
        plan=plan,
        planner_json=plan.planner_data,
        action="shift_deleted",
    )
    # The plan goes to the Recycle Bin rather than being destroyed, so its planner data —
    # the part that took work to build — can be brought back. Its published assignments are
    # still withdrawn, because a deleted rota must stop driving attendance, payroll and
    # invoicing the moment it is deleted; restoring returns it as an unpublished draft.
    # The audit trail keeps pointing at the surviving plan row.
    _delete_plan_assignments(db, plan.id)
    plan.status = "draft"
    plan.published_at = None
    _bin_archive(plan, user_id)
    db.commit()


def publish_rota_plan(
    db: Session, user_id: int, plan_id: int, guard_id: Optional[int] = None
) -> RotaPlanPublishResult:
    return _publish_guards(db, user_id, plan_id, {guard_id} if guard_id is not None else None)


def _clear_awaiting_publish(data: dict, guard_ids: Optional[set[int]] = None) -> bool:
    """Drop the "not published yet" mark from the shifts being published now."""
    changed = False
    for emp_id, by_d in (data.get("shifts") or {}).items():
        try:
            gid = int(emp_id)
        except (TypeError, ValueError):
            continue
        if guard_ids is not None and gid not in guard_ids:
            continue
        for blocks in (by_d or {}).values():
            for sh in blocks or []:
                if isinstance(sh, dict) and sh.pop("awaitingPublish", None) is not None:
                    changed = True
    return changed


def _drop_stale_awaiting_publish(old_json: Optional[str], new_json: Optional[str]) -> Optional[str]:
    """A booking shift published already cannot go back to "not published" by a late save.

    A rota screen still holding the copy it loaded before the publish would otherwise send
    the mark back, and the save would quietly withdraw the published shift.
    """
    if not new_json or '"awaitingPublish"' not in new_json or not old_json:
        return new_json
    try:
        old, new = json.loads(old_json), json.loads(new_json)
    except (json.JSONDecodeError, TypeError):
        return new_json
    if not isinstance(old, dict) or not isinstance(new, dict):
        return new_json

    def _blocks(data: dict):
        for by_d in (data.get("shifts") or {}).values():
            for blocks in (by_d or {}).values():
                yield from (sh for sh in blocks or [] if isinstance(sh, dict))

    settled = {sh["bookingSlot"] for sh in _blocks(old) if sh.get("bookingSlot") and not sh.get("awaitingPublish")}
    changed = False
    for sh in _blocks(new):
        if sh.get("awaitingPublish") and sh.get("bookingSlot") in settled:
            sh.pop("awaitingPublish")
            changed = True
    return json.dumps(new) if changed else new_json


def _publish_guards(
    db: Session,
    user_id: int,
    plan_id: int,
    guard_ids: Optional[set[int]] = None,
    include_awaiting: bool = True,
) -> RotaPlanPublishResult:
    """Rebuild the assignment rows for ``guard_ids`` (every guard when None) in one pass.

    ``include_awaiting`` is False when a plain save is refreshing shifts that are already
    out: shifts added from a booking then stay off until someone presses Publish.

    Saving a published rota used to republish each changed employee with its own call,
    and every call reloaded the company's sites, guards and rate history from scratch.
    """
    _block_portal_roles(db, user_id)
    company = get_company_by_user_id(db, user_id)
    plan = db.query(RotaPlan).filter(RotaPlan.id == plan_id, RotaPlan.company_id == company.id).first()
    if not plan:
        raise HTTPException(status_code=404, detail="Rota not found")
    if not plan.planner_data:
        raise HTTPException(status_code=400, detail="Rota has no planner data to publish")

    try:
        data = json.loads(plan.planner_data)
    except json.JSONDecodeError:
        raise HTTPException(status_code=400, detail="Invalid planner data")

    from app.services import rota_notify_service

    guards_by_id, rates_by_guard = _load_rate_lookups(db, company.id)
    if guard_ids is not None and not set(guard_ids) <= set(guards_by_id):
        raise HTTPException(
            status_code=404,
            detail="This person has been deleted from Staff, so their shifts cannot be published. "
            "Move the shifts to someone else first.",
        )
    # The rota-notify and attendance helpers take one guard or all of them.
    only_guard = next(iter(guard_ids)) if guard_ids is not None and len(guard_ids) == 1 else None
    if include_awaiting and _clear_awaiting_publish(data, guard_ids):
        plan.planner_data = json.dumps(data)

    def _before_fp():
        if guard_ids is None or only_guard is not None:
            return rota_notify_service.fingerprint_from_assignments(db, plan.id, only_guard)
        return {k for k in rota_notify_service.fingerprint_from_assignments(db, plan.id) if k[0] in guard_ids}

    before_fp = _before_fp()

    sites = db.query(Site).filter(Site.company_id == company.id).all()
    site_by_name = {s.name.strip().lower(): s.id for s in sites}

    def _resolve_site_id(raw_name: Optional[str], color: Optional[str] = None) -> Optional[int]:
        """Match existing site by name (case-insensitive) or create it from the shift form name."""
        name = (raw_name or "").strip()
        if not name:
            return None
        key = name.lower()
        existing = site_by_name.get(key)
        if existing:
            return existing
        # Collapse internal whitespace variants (e.g. double spaces)
        compact = " ".join(name.split()).lower()
        for k, sid in site_by_name.items():
            if " ".join(k.split()) == compact:
                return sid
        from app.services.plan_enforcement import enforce_site_quota

        try:
            enforce_site_quota(db, company)
        except HTTPException:
            return None
        site = Site(
            company_id=company.id,
            name=name,
            color=(color or "").strip() or "#3b82f6",
            site_type=1,
        )
        db.add(site)
        db.flush()
        site_by_name[key] = site.id
        return site.id

    # Publishing rebuilds the assignment rows from scratch, which takes their attendance
    # with them. Anything marked outside the rota screen — Attendance, the staff portal,
    # the by-shift API — lives only on those rows, so it is carried across by shift
    # identity and re-applied below wherever the planner has nothing to say.
    prior_attendance = _recorded_attendance_by_shift(db, plan.id, only_guard)
    if guard_ids is None or only_guard is not None:
        _delete_plan_assignments(db, plan.id, only_guard)
    else:
        for gid in guard_ids:
            _delete_plan_assignments(db, plan.id, gid)

    created = 0
    skipped = 0
    errors: list[str] = []
    shifts = data.get("shifts") or {}

    guard_ids_in_company = set(guards_by_id.keys())
    planner_names = {
        str(e.get("id")): str(e.get("name") or "").strip() for e in data.get("employees") or [] if isinstance(e, dict)
    }
    rate_cache: dict[tuple[int, date, str], Optional[float]] = {}
    from app.services import shift_adjustment_service
    from app.services.rate_service import profile_pay_type

    # Assignments are inserted together and flushed once; their adjustments and
    # attendance need the new ids, so that work runs in a second pass.
    pending: list[tuple[Assignment, dict, str, str, int, int]] = []
    for emp_id, by_d in shifts.items():
        try:
            emp_guard_id = int(emp_id)
        except (TypeError, ValueError):
            # The Open shifts row: nobody is on those yet, so there is nothing to publish.
            continue
        if guard_ids is not None and emp_guard_id not in guard_ids:
            continue
        if emp_guard_id not in guard_ids_in_company:
            lost = sum(len(blocks or []) for blocks in (by_d or {}).values())
            if lost:
                skipped += lost
                who = planner_names.get(str(emp_id)) or f"Staff {emp_id}"
                errors.append(
                    f"{who} has been deleted from Staff, so their {lost} shift{'' if lost == 1 else 's'} "
                    "could not be published. Use Move shifts on their row to give them to someone else."
                )
            continue
        for dk, day_shifts in (by_d or {}).items():
            for idx, sh in enumerate(day_shifts or []):
                if sh.get("awaitingPublish"):
                    continue
                site_name = (sh.get("site") or "").strip()
                site_id = _resolve_site_id(site_name, sh.get("color"))
                if not site_id:
                    skipped += 1
                    errors.append(
                        f'No site named "{sh.get("site")}" ({dk}) — create it under Sites or free up site quota'
                        if site_name
                        else f"Missing site on {dk}"
                    )
                    continue
                break_m = int(sh.get("breakM") or 0) + int(sh.get("breakH") or 0) * 60
                on_date = date.fromisoformat(dk)
                # Lock the job type with the rate, so a later change to the staff
                # profile cannot turn a published per-job shift into an hourly one.
                pay_type = normalize_pay_type(sh.get("payType")) or profile_pay_type(guards_by_id.get(emp_guard_id))
                locked_rate = _parse_shift_rate(sh.get("shiftRate"))
                if locked_rate is None:
                    cache_key = (emp_guard_id, on_date, pay_type)
                    if cache_key not in rate_cache:
                        rate_cache[cache_key] = _employee_profile_rate(
                            db,
                            company.id,
                            emp_guard_id,
                            on_date,
                            guards_by_id=guards_by_id,
                            rates_by_guard=rates_by_guard,
                            pay_type=pay_type,
                        )
                    locked_rate = rate_cache[cache_key]
                early_payable, early_chargeable = agreed_early_finish_hours(sh)
                assignment = Assignment(
                        guard_id=emp_guard_id,
                        site_id=site_id,
                        rota_plan_id=plan.id,
                        date=on_date,
                        shift_start=sh.get("start"),
                        shift_end=sh.get("end"),
                        break_minutes=break_m,
                        shift_type=normalize_shift_type(
                            sh.get("shiftType") or sh.get("shift_type"),
                            sh.get("start"),
                        ),
                        shift_rate=locked_rate,
                        pay_type=pay_type,
                        early_payable_hours=early_payable,
                        early_chargeable_hours=early_chargeable,
                        created_by_user_id=user_id,
                    )
                db.add(assignment)
                pending.append((assignment, sh, emp_id, dk, idx, emp_guard_id))

    db.flush()
    for assignment, sh, emp_id, dk, idx, emp_guard_id in pending:
        site_id = assignment.site_id
        shift_adjustment_service.apply_planner_adjustments(
            db, user_id, company.id, assignment, sh.get("adjustments") or []
        )
        scheduled = (sh.get("scheduledStart") or "").strip()
        att_key = f"{emp_id}:{dk}:{idx}"
        att_rec = (data.get("attendance") or {}).get(att_key) or {}
        late_m = int(att_rec.get("lateMinutes") or 0)
        if late_m <= 0 and scheduled and sh.get("start") and scheduled != sh.get("start"):
            late_m = max(
                0,
                shift_adjustment_service._parse_mins(sh.get("start"))
                - shift_adjustment_service._parse_mins(scheduled),
            )
        if late_m > 0:
            start = sh.get("start") or ""
            sched = scheduled or shift_adjustment_service._mins_to_time(
                shift_adjustment_service._parse_mins(start) - late_m
            )
            shift_adjustment_service.apply_planner_lateness(
                db, user_id, company.id, assignment, sched, late_m, att_rec.get("note")
            )
        raw_status = str(att_rec.get("status") or "").strip().lower().replace(" ", "_")
        status = "on_time" if raw_status == "present" else raw_status
        note = (att_rec.get("note") or "").strip() or None
        booked_at = None
        paid_hours = _parse_paid_hours(att_rec.get("paidHours"))
        client_hours = _parse_client_hours(att_rec.get("clientHours"))
        cancel_reason = att_rec.get("cancelReason")
        if status not in ATTENDANCE_STATUSES:
            carried = prior_attendance.get(
                _attendance_shift_key(emp_guard_id, assignment.date, sh.get("start"), site_id)
            )
            if carried:
                status, note, booked_at = carried["status"], carried["note"], carried["booked_at"]
                paid_hours = carried.get("paid_hours")
                client_hours = carried.get("client_hours")
                cancel_reason = carried.get("cancel_reason")
        if status == LAST_MIN_COVER and att_rec.get("arrivedAt"):
            # A last-minute booking records when they actually got to site: that is the book-on.
            from app.services.attendance_service import _company_zone, arrival_booked_at

            arrived = arrival_booked_at(
                assignment.date, scheduled or sh.get("start"), att_rec.get("arrivedAt"), _company_zone(company)
            )
            if arrived is not None:
                booked_at = arrived
        if status in ATTENDANCE_STATUSES:
            marked = Attendance(
                assignment_id=assignment.id,
                guard_id=emp_guard_id,
                status=status,
                note=note,
                paid_hours=paid_hours if status in AGREED_HOURS_STATUSES else None,
                client_hours=client_hours if status in AGREED_HOURS_STATUSES else None,
                cancel_reason=planner_cancel_reason(status, cancel_reason),
                updated_by_user_id=user_id,
            )
            if booked_at:
                marked.booked_at = booked_at
            elif status in {"on_time", "late", LAST_MIN_COVER}:
                marked.booked_at = datetime.now(timezone.utc)
            db.add(marked)
        created += 1

    published_ids = _published_guard_ids(db, plan.id)
    if published_ids:
        plan.status = "published"
        plan.published_at = datetime.now(timezone.utc)
    else:
        plan.status = "draft"
        plan.published_at = None
    db.commit()

    after_fp = _before_fp()
    changes = rota_notify_service.diff_shift_fingerprints(before_fp, after_fp)
    if changes:
        shift_audit_service.log_publish_changes(
            db, company_id=company.id, user_id=user_id, plan=plan, changes=changes, published=True
        )
        db.commit()
        rota_notify_service.notify_shift_changes(db, user_id, plan, changes)

    return RotaPlanPublishResult(
        created=created, skipped=skipped, errors=errors, published_guard_ids=published_ids
    )


def unpublish_rota_plan_guard(
    db: Session, user_id: int, plan_id: int, guard_id: int
) -> RotaPlanPublishResult:
    _block_portal_roles(db, user_id)
    company = get_company_by_user_id(db, user_id)
    plan = db.query(RotaPlan).filter(RotaPlan.id == plan_id, RotaPlan.company_id == company.id).first()
    if not plan:
        raise HTTPException(status_code=404, detail="Rota not found")
    guard = db.query(Guard).filter(Guard.id == guard_id, Guard.company_id == company.id).first()
    if not guard:
        raise HTTPException(status_code=404, detail="Staff not found")

    from app.services import rota_notify_service

    before_fp = rota_notify_service.fingerprint_from_assignments(db, plan.id, guard_id)
    _delete_plan_assignments(db, plan.id, guard_id)
    published_ids = _published_guard_ids(db, plan.id)
    if published_ids:
        plan.status = "published"
    else:
        plan.status = "draft"
        plan.published_at = None
    db.commit()
    changes = rota_notify_service.diff_shift_fingerprints(before_fp, set())
    if changes:
        shift_audit_service.log_publish_changes(
            db, company_id=company.id, user_id=user_id, plan=plan, changes=changes, published=False
        )
        db.commit()
        rota_notify_service.notify_shift_changes(db, user_id, plan, changes)
    return RotaPlanPublishResult(
        created=0, skipped=0, errors=[], published_guard_ids=published_ids
    )


def unpublish_rota_plan(db: Session, user_id: int, plan_id: int) -> RotaPlanPublishResult:
    """Unpublish the entire rota (remove all published assignments)."""
    _block_portal_roles(db, user_id)
    company = get_company_by_user_id(db, user_id)
    plan = db.query(RotaPlan).filter(RotaPlan.id == plan_id, RotaPlan.company_id == company.id).first()
    if not plan:
        raise HTTPException(status_code=404, detail="Rota not found")
    from app.services import rota_notify_service

    before_fp = rota_notify_service.fingerprint_from_assignments(db, plan.id)
    _delete_plan_assignments(db, plan.id)
    plan.status = "draft"
    plan.published_at = None
    db.commit()
    changes = rota_notify_service.diff_shift_fingerprints(before_fp, set())
    if changes:
        shift_audit_service.log_publish_changes(
            db, company_id=company.id, user_id=user_id, plan=plan, changes=changes, published=False
        )
        db.commit()
        rota_notify_service.notify_shift_changes(db, user_id, plan, changes)
    return RotaPlanPublishResult(created=0, skipped=0, errors=[], published_guard_ids=[])
