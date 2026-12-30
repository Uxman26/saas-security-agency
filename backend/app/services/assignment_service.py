from types import SimpleNamespace

from sqlalchemy.orm import Session
from fastapi import HTTPException
from typing import List, Optional
from datetime import date
from app.models import Assignment, Client, Guard, Site, User
from app.schemas import AssignmentCreate, RotaResponse
from app.services import shift_audit_service
from app.services.company_service import get_company_by_user_id
from app.services.rota_service import normalize_shift_type
from app.services.work_filters import resolve_work_scope


def _update_action(before: dict, after: dict) -> str:
    """Name the edit after the most significant thing that moved."""
    if before.get("guard_id") != after.get("guard_id"):
        return "shift_reassigned"
    if before.get("date") != after.get("date"):
        return "shift_date_changed"
    if before.get("start") != after.get("start") or before.get("end") != after.get("end"):
        return "shift_time_changed"
    return "shift_updated"

def create_assignment(db: Session, assignment: AssignmentCreate, user_id: int) -> Assignment:
    company = get_company_by_user_id(db, user_id)
    user = db.query(User).filter(User.id == user_id).first()
    from app.services.portal_access import is_portal_role

    if user and is_portal_role(user):
        raise HTTPException(status_code=403, detail="Insufficient permissions")
    
    guard = db.query(Guard).filter(Guard.id == assignment.guard_id, Guard.company_id == company.id).first()
    if not guard:
        raise HTTPException(status_code=404, detail="Guard not found")

    site = db.query(Site).filter(Site.id == assignment.site_id, Site.company_id == company.id).first()
    if not site:
        raise HTTPException(status_code=404, detail="Site not found")
    # Existing shifts on an archived record stay readable; new ones would quietly bring
    # it back into use, so they are refused until it is restored.
    if guard.deleted_at is not None:
        raise HTTPException(
            status_code=409,
            detail=f"“{guard.full_name}” is archived. Restore them before scheduling shifts.",
        )
    if site.deleted_at is not None:
        raise HTTPException(
            status_code=409,
            detail=f"“{site.name}” is archived. Restore it before scheduling shifts.",
        )

    data = assignment.model_dump() if hasattr(assignment, "model_dump") else assignment.dict()
    data["shift_type"] = normalize_shift_type(data.get("shift_type"), data.get("shift_start"))
    data["created_by_user_id"] = user_id
    db_assignment = Assignment(**data)
    db.add(db_assignment)
    db.flush()
    shift_audit_service.log_assignment_event(
        db,
        company_id=company.id,
        user_id=user_id,
        action="shift_assigned",
        assignment=db_assignment,
    )
    db.commit()
    db.refresh(db_assignment)
    from app.services import rota_notify_service, sms_trigger_service, email_trigger_service
    sms_trigger_service.notify_shift_assignment(db, user_id, db_assignment)
    email_trigger_service.notify_shift_assignment(db, user_id, db_assignment)
    try:
        rota_notify_service.notify_assignment_event(db, user_id, db_assignment, "added")
    except Exception:
        pass
    return db_assignment

def get_assignments(
    db: Session,
    user_id: int,
    guard_id: Optional[int] = None,
    site_id: Optional[int] = None,
    client_id: Optional[int] = None,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    *,
    contractor_id: Optional[str] = None,
    sub_contractor_id: Optional[str] = None,
    job_title: Optional[str] = None,
) -> List[Assignment]:
    company = get_company_by_user_id(db, user_id)

    query = db.query(Assignment).join(Guard).join(Site).filter(Guard.company_id == company.id)

    user = db.query(User).filter(User.id == user_id).first()
    if user:
        from app.services.portal_access import filter_assignments_for_user, is_portal_role

        if is_portal_role(user):
            query = filter_assignments_for_user(db, user, query)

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
    query = scope.apply(query, Assignment.site_id, Assignment.guard_id)
    if start_date:
        query = query.filter(Assignment.date >= start_date)
    if end_date:
        query = query.filter(Assignment.date <= end_date)

    return query.all()

def get_rota(
    db: Session,
    user_id: int,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    guard_id: Optional[int] = None,
    site_id: Optional[int] = None,
    client_id: Optional[int] = None,
    *,
    contractor_id: Optional[str] = None,
    sub_contractor_id: Optional[str] = None,
    job_title: Optional[str] = None,
) -> List[RotaResponse]:
    company = get_company_by_user_id(db, user_id)
    
    query = (
        db.query(
            Assignment.guard_id,
            Guard.full_name.label("guard_name"),
            Assignment.site_id,
            Site.name.label("site_name"),
            Site.client_id.label("client_id"),
            Client.name.label("client_name"),
            Assignment.date,
            Assignment.shift_start,
            Assignment.shift_end,
            Assignment.break_minutes,
            Assignment.shift_type,
        )
        .join(Guard)
        .join(Site)
        .outerjoin(Client, Client.id == Site.client_id)
        .filter(Guard.company_id == company.id)
    )

    # Same portal narrowing get_assignments applies. Without it this endpoint handed a
    # guard the whole company's rota — every colleague's name, site and shift — because
    # guard_id/site_id/client_id below come from the query string and select *within* a
    # scope rather than establishing one.
    user = db.query(User).filter(User.id == user_id).first()
    if user:
        from app.services.portal_access import filter_assignments_for_user, is_portal_role

        if is_portal_role(user):
            query = filter_assignments_for_user(db, user, query)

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
    query = scope.apply(query, Assignment.site_id, Assignment.guard_id)
    if start_date:
        query = query.filter(Assignment.date >= start_date)
    if end_date:
        query = query.filter(Assignment.date <= end_date)
    results = query.all()
    return [
        RotaResponse(
            guard_id=r.guard_id,
            guard_name=r.guard_name,
            site_id=r.site_id,
            site_name=r.site_name,
            client_id=r.client_id,
            client_name=r.client_name,
            date=r.date,
            shift_start=r.shift_start,
            shift_end=r.shift_end,
            break_minutes=r.break_minutes,
            shift_type=r.shift_type,
        )
        for r in results
    ]

def _assignment_for_user(db: Session, company_id: int, assignment_id: int, user_id: int) -> Assignment:
    """The assignment, if this caller may see it.

    Company scope alone is too wide for a portal login: the /assignments list is
    narrowed by filter_assignments_for_user, but reading, editing or deleting one by id
    went straight to the company, so a guard could pull or rewrite any colleague's shift
    by walking the ids. 404 rather than 403, matching authz.owned_or_404.
    """
    from app.services.portal_access import filter_assignments_for_user, is_portal_role

    q = (
        db.query(Assignment)
        .join(Guard)
        .outerjoin(Site)
        .filter(Assignment.id == assignment_id, Guard.company_id == company_id)
    )
    user = db.query(User).filter(User.id == user_id).first()
    if user and is_portal_role(user):
        q = filter_assignments_for_user(db, user, q)
    a = q.first()
    if not a:
        raise HTTPException(status_code=404, detail="Assignment not found")
    return a


def get_assignment_by_id(db: Session, assignment_id: int, user_id: int) -> Assignment:
    company = get_company_by_user_id(db, user_id)
    return _assignment_for_user(db, company.id, assignment_id, user_id)

def update_assignment(db: Session, assignment_id: int, assignment: AssignmentCreate, user_id: int) -> Assignment:
    company = get_company_by_user_id(db, user_id)
    user = db.query(User).filter(User.id == user_id).first()
    from app.services.portal_access import is_portal_role

    if user and is_portal_role(user):
        raise HTTPException(status_code=403, detail="Insufficient permissions")

    db_assignment = _assignment_for_user(db, company.id, assignment_id, user_id)
    
    guard = db.query(Guard).filter(Guard.id == assignment.guard_id, Guard.company_id == company.id).first()
    if not guard:
        raise HTTPException(status_code=404, detail="Guard not found")
    
    site = db.query(Site).filter(Site.id == assignment.site_id, Site.company_id == company.id).first()
    if not site:
        raise HTTPException(status_code=404, detail="Site not found")

    data = assignment.model_dump() if hasattr(assignment, "model_dump") else assignment.dict()
    data["shift_type"] = normalize_shift_type(data.get("shift_type"), data.get("shift_start"))
    before = shift_audit_service.snapshot_from_assignment(db_assignment)
    for key, value in data.items():
        setattr(db_assignment, key, value)

    db.flush()
    after = shift_audit_service.snapshot_from_assignment(db_assignment)
    if before != after:
        shift_audit_service.log_assignment_event(
            db,
            company_id=company.id,
            user_id=user_id,
            action=_update_action(before, after),
            assignment=db_assignment,
            before=before,
            after=after,
        )
    db.commit()
    db.refresh(db_assignment)
    if before != after:
        try:
            from app.services import rota_notify_service
            kind = "changed"
            if before.get("start") != after.get("start") or before.get("end") != after.get("end"):
                kind = "time_changed"
            elif before.get("site") != after.get("site"):
                kind = "site_changed"
            rota_notify_service.notify_assignment_event(db, user_id, db_assignment, kind)
            # The person who lost the shift is told only about their own shift. The
            # replacement's name stays with controllers.
            prev_guard = before.get("guard_id")
            if prev_guard and int(prev_guard) != int(db_assignment.guard_id):
                rota_notify_service.notify_guard_shift_removed(
                    db,
                    user_id,
                    guard_id=int(prev_guard),
                    assignment_id=db_assignment.id,
                    date_str=str(before.get("date") or ""),
                    start=str(before.get("start") or ""),
                    end=str(before.get("end") or ""),
                    site_name=str(before.get("site") or ""),
                )
        except Exception:
            pass
    return db_assignment

def delete_assignment(db: Session, assignment_id: int, user_id: int) -> None:
    company = get_company_by_user_id(db, user_id)
    user = db.query(User).filter(User.id == user_id).first()
    from app.services.portal_access import is_portal_role

    if user and is_portal_role(user):
        raise HTTPException(status_code=403, detail="Insufficient permissions")

    assignment = _assignment_for_user(db, company.id, assignment_id, user_id)
    from app.models import Attendance

    if db.query(Attendance.id).filter(Attendance.assignment_id == assignment.id).first():
        raise HTTPException(
            status_code=409,
            detail="This shift already has clock-in/attendance recorded, so it can't be deleted. "
            "Remove the attendance record first, or edit the shift instead.",
        )
    # The row is gone by the time staff are told, so keep what the message needs.
    removed = SimpleNamespace(
        id=assignment.id,
        guard=assignment.guard,
        guard_id=assignment.guard_id,
        site=assignment.site,
        site_id=assignment.site_id,
        date=assignment.date,
        shift_start=assignment.shift_start,
        shift_end=assignment.shift_end,
    )

    shift_audit_service.log_assignment_event(
        db,
        company_id=company.id,
        user_id=user_id,
        action="shift_deleted",
        assignment=assignment,
        before=shift_audit_service.snapshot_from_assignment(assignment),
    )
    # Sessions don't autoflush: without this the history row above is still pending when
    # the links are cleared, gets inserted pointing at the shift, and Postgres then
    # refuses the delete.
    db.flush()
    shift_audit_service.detach_assignments(db, [assignment.id])
    db.delete(assignment)
    db.commit()

    # Only after the commit, so nobody is told a shift was removed when it wasn't.
    try:
        from app.services import rota_notify_service
        rota_notify_service.notify_assignment_event(db, user_id, removed, "removed")
    except Exception:
        pass
