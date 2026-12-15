"""Staff to-do list — jobs assigned to an employee, with a due date and optional site."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Optional

from fastapi import HTTPException
from sqlalchemy import and_, or_
from sqlalchemy.orm import Session, joinedload

from app.services.timezone_service import today_in_zone as _today_in_zone
from app.models import Assignment, Guard, Site, Task, User
from app.schemas import TaskCounts, TaskCreate, TaskResponse, TaskUpdate
from app.services.company_service import get_company_by_user_id
from app.services.portal_access import (
    filter_sites_for_user,
    get_linked_guard,
    is_client_portal_user,
    is_portal_role,
    is_staff_portal_user,
)
from app.services.recycle_bin import archive as _bin_archive

PRIORITIES = ("low", "normal", "high", "urgent")
STATUSES = ("todo", "in_progress", "done", "cancelled")
OPEN_STATUSES = ("todo", "in_progress")


def _out(row: Task) -> TaskResponse:
    data = TaskResponse.model_validate(row)
    overdue = bool(
        row.due_date and row.status in OPEN_STATUSES and row.due_date < _today_in_zone()
    )

    def _name(rel) -> Optional[str]:
        try:
            value = getattr(rel, "full_name", None) if rel is not None else None
            if value is None and rel is not None:
                value = getattr(rel, "name", None)
            text = (value or "").strip()
            return text or None
        except Exception:
            return None

    return data.model_copy(
        update={
            "guard_name": _name(row.guard),
            "site_name": _name(row.site),
            "created_by_name": _name(row.created_by),
            "completed_by_name": _name(row.completed_by),
            "is_overdue": overdue,
        }
    )


def _minutes(value: Optional[str]) -> Optional[int]:
    raw = (value or "").strip()
    if "T" in raw:
        raw = raw.split("T", 1)[1]
    raw = raw[:5]
    if not raw or ":" not in raw:
        return None
    hour, minute = raw.split(":", 1)
    try:
        h, m = int(hour), int(minute)
    except ValueError:
        return None
    if h < 0 or m < 0:
        return None
    return h * 60 + m


def _overnight(start: Optional[str], end: Optional[str]) -> bool:
    start_m = _minutes(start)
    end_m = _minutes(end)
    return start_m is not None and end_m is not None and end_m < start_m


def active_shift_site_ids(db: Session, company_id: int, guard_id: int, today: date) -> set[int]:
    yesterday = today - timedelta(days=1)
    rows = (
        db.query(Assignment)
        .join(Site, Site.id == Assignment.site_id)
        .filter(
            Site.company_id == company_id,
            Assignment.guard_id == guard_id,
            Assignment.date.in_([today, yesterday]),
        )
        .all()
    )
    sites: set[int] = set()
    for row in rows:
        if row.date == today or (row.date == yesterday and _overnight(row.shift_start, row.shift_end)):
            sites.add(row.site_id)
    return sites


def _scope(db: Session, user: User, q):
    """What this login may see.

    Staff see tasks assigned to them, plus unassigned tasks at a site where they have
    a shift today (or an overnight shift that started yesterday). Another person's task
    stays hidden. Clients see tasks at their own sites.
    """
    if is_staff_portal_user(user):
        guard = get_linked_guard(db, user)
        if not guard:
            return q.filter(Task.id < 0)
        from app.models import Company
        from app.services.attendance_service import _company_zone

        company = db.query(Company).filter(Company.id == user.company_id).first()
        today = datetime.now(_company_zone(company)).date() if company else _today_in_zone()
        site_ids = active_shift_site_ids(db, user.company_id, guard.id, today)
        personal = Task.guard_id == guard.id
        if not site_ids:
            return q.filter(personal)
        return q.filter(or_(personal, and_(Task.guard_id.is_(None), Task.site_id.in_(site_ids))))
    if is_client_portal_user(user):
        allowed = {
            r[0]
            for r in filter_sites_for_user(
                db, user, db.query(Site.id).filter(Site.company_id == user.company_id)
            ).all()
        }
        return q.filter(Task.site_id.in_(allowed or {0}))
    return q


def _validate(db: Session, company_id: int, guard_id: Optional[int], site_id: Optional[int]) -> None:
    if guard_id is not None:
        if not db.query(Guard.id).filter(Guard.id == guard_id, Guard.company_id == company_id).first():
            raise HTTPException(status_code=404, detail="Employee not found")
    if site_id is not None:
        if not db.query(Site.id).filter(Site.id == site_id, Site.company_id == company_id).first():
            raise HTTPException(status_code=404, detail="Site not found")


def _base(db: Session, company_id: int):
    return (
        db.query(Task)
        .options(
            joinedload(Task.guard),
            joinedload(Task.site),
            joinedload(Task.created_by),
            joinedload(Task.completed_by),
        )
        .filter(Task.company_id == company_id, Task.deleted_at.is_(None))
    )


def _guard_user_id(db: Session, company_id: int, guard_id: int) -> Optional[int]:
    from app.services import membership_service

    ids = membership_service.user_ids_for_guard(db, company_id, guard_id)
    return next(iter(ids), None)


def _notify_task_assigned(db: Session, *, company_id: int, task: Task) -> None:
    """Push + inbox alert when a task is assigned to a staff member with a login."""
    if not task.guard_id or task.status not in OPEN_STATUSES:
        return
    uid = _guard_user_id(db, company_id, task.guard_id)
    if not uid:
        return
    site_label = ""
    if task.site_id:
        site = db.query(Site).filter(Site.id == task.site_id).first()
        if site and (site.name or "").strip():
            site_label = f" at {site.name.strip()}"
    due = f" · due {task.due_date.isoformat()}" if task.due_date else ""
    title = "New task assigned"
    body = f"{(task.title or 'Task').strip()}{site_label}{due}"[:500]
    try:
        from app.models import AppNotification
        from app.services import fcm_push_service

        row = AppNotification(
            company_id=company_id,
            user_id=uid,
            kind="task_assigned",
            title=title,
            body=body,
            entity_type="task",
            entity_id=task.id,
        )
        db.add(row)
        db.commit()
        try:
            db.refresh(row)
        except Exception:
            pass
        fcm_push_service.notify_after_app_notification(
            db,
            user_id=uid,
            notification_id=getattr(row, "id", None),
            kind="task_assigned",
            title=title,
            body=body,
            entity_type="task",
            entity_id=task.id,
            tag=f"task-{task.id}",
        )
        try:
            db.commit()
        except Exception:
            db.rollback()
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass


def create_task(db: Session, user: User, data: TaskCreate) -> TaskResponse:
    company = get_company_by_user_id(db, user.id)
    if is_portal_role(user):
        # Portal logins receive work, they do not hand it out.
        raise HTTPException(status_code=403, detail="Insufficient permissions")
    if data.priority not in PRIORITIES:
        raise HTTPException(status_code=422, detail=f"priority must be one of {', '.join(PRIORITIES)}")
    _validate(db, company.id, data.guard_id, data.site_id)
    row = Task(
        company_id=company.id,
        created_by_user_id=user.id,
        status="todo",
        **data.model_dump(),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    _notify_task_assigned(db, company_id=company.id, task=row)
    return get_task(db, user, row.id)


def list_tasks(
    db: Session,
    user: User,
    status: Optional[str] = None,
    guard_id: Optional[int] = None,
    site_id: Optional[int] = None,
    due_before: Optional[date] = None,
    overdue_only: bool = False,
) -> list[TaskResponse]:
    company = get_company_by_user_id(db, user.id)
    q = _scope(db, user, _base(db, company.id))
    if status:
        q = q.filter(Task.status == status)
    if guard_id:
        q = q.filter(Task.guard_id == guard_id)
    if site_id:
        q = q.filter(Task.site_id == site_id)
    if due_before:
        q = q.filter(Task.due_date <= due_before)
    if overdue_only:
        q = q.filter(Task.due_date < _today_in_zone(), Task.status.in_(OPEN_STATUSES))
    rows = q.order_by(Task.due_date.is_(None), Task.due_date, Task.id.desc()).limit(500).all()
    return [_out(r) for r in rows]


def counts(db: Session, user: User) -> TaskCounts:
    company = get_company_by_user_id(db, user.id)
    rows = _scope(
        db,
        user,
        db.query(Task).filter(Task.company_id == company.id, Task.deleted_at.is_(None)),
    ).all()
    today = _today_in_zone()
    out = TaskCounts()
    for r in rows:
        out.total += 1
        if r.status in ("todo", "in_progress", "done", "cancelled"):
            setattr(out, r.status, getattr(out, r.status) + 1)
        if r.due_date and r.status in OPEN_STATUSES and r.due_date < today:
            out.overdue += 1
    return out


def get_task(db: Session, user: User, task_id: int) -> TaskResponse:
    company = get_company_by_user_id(db, user.id)
    row = _scope(db, user, _base(db, company.id).filter(Task.id == task_id)).first()
    if not row:
        raise HTTPException(status_code=404, detail="Task not found")
    return _out(row)


def _row_for_write(db: Session, user: User, company_id: int, task_id: int) -> Task:
    q = db.query(Task).filter(
        Task.id == task_id,
        Task.company_id == company_id,
        Task.deleted_at.is_(None),
    )
    row = _scope(db, user, q).first()
    if not row:
        raise HTTPException(status_code=404, detail="Task not found")
    return row


def update_task(db: Session, user: User, task_id: int, data: TaskUpdate) -> TaskResponse:
    company = get_company_by_user_id(db, user.id)
    row = _row_for_write(db, user, company.id, task_id)
    payload = data.model_dump(exclude_unset=True)
    previous_guard_id = row.guard_id

    if is_portal_role(user):
        # The assignee may move their own task along; they may not re-assign it,
        # re-scope it or rewrite what was asked of them.
        allowed = {"status"}
        if set(payload) - allowed:
            raise HTTPException(status_code=403, detail="You can only change the status of your tasks")
    if "priority" in payload and payload["priority"] not in PRIORITIES:
        raise HTTPException(status_code=422, detail=f"priority must be one of {', '.join(PRIORITIES)}")
    if "status" in payload and payload["status"] not in STATUSES:
        raise HTTPException(status_code=422, detail=f"status must be one of {', '.join(STATUSES)}")
    _validate(db, company.id, payload.get("guard_id"), payload.get("site_id"))

    if "status" in payload:
        _apply_status(row, payload.pop("status"), user)
    for key, value in payload.items():
        setattr(row, key, value.strip() if isinstance(value, str) else value)
    db.commit()
    db.refresh(row)
    # Notify only when a staff member newly receives the task (not on every edit).
    if row.guard_id and row.guard_id != previous_guard_id and row.status in OPEN_STATUSES:
        _notify_task_assigned(db, company_id=company.id, task=row)
    return get_task(db, user, task_id)


def _apply_status(row: Task, status: str, user: User) -> None:
    if status == "done" and row.status == "done" and row.completed_by_user_id:
        return
    row.status = status
    if status == "done":
        row.completed_at = datetime.now(timezone.utc)
        row.completed_by_user_id = user.id
    else:
        # Reopening clears the completion stamp so it can never describe a live task.
        row.completed_at = None
        row.completed_by_user_id = None


def complete_task(db: Session, user: User, task_id: int, done: bool = True) -> TaskResponse:
    """Tick a task off. Separate from edit so an assignee can finish work without
    holding the permission to rewrite or reassign tasks."""
    company = get_company_by_user_id(db, user.id)
    row = _row_for_write(db, user, company.id, task_id)
    _apply_status(row, "done" if done else "todo", user)
    db.commit()
    return get_task(db, user, task_id)


def delete_task(db: Session, user: User, task_id: int) -> None:
    company = get_company_by_user_id(db, user.id)
    if is_portal_role(user):
        raise HTTPException(status_code=403, detail="Insufficient permissions")
    row = _row_for_write(db, user, company.id, task_id)
    _bin_archive(row, user.id)
    db.commit()
