"""Deleting one published shift, with foreign keys enforced as Postgres enforces them.

SQLite ignores foreign keys unless asked, which is how a delete that always failed in
production went unnoticed. The session matches app.database.SessionLocal (autoflush off).
Set TEST_POSTGRES_URL to an empty scratch database to run the same tests on Postgres.
"""

import json
import os
from datetime import date, datetime
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import (
    Assignment,
    Attendance,
    Company,
    Guard,
    Incident,
    OvertimeRequest,
    RotaPlan,
    ShiftAuditLog,
    ShiftLateLog,
    Site,
    User,
)
from app.schemas import RotaPlanUpdate
from app.services import assignment_service, rota_plan_service, shift_audit_service

DAY = date(2026, 12, 25)


def _engine():
    url = os.environ.get("TEST_POSTGRES_URL")
    if url:
        return create_engine(url)
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )

    @event.listens_for(engine, "connect")
    def _fk_on(conn, _record):
        conn.execute("PRAGMA foreign_keys=ON")

    return engine


@pytest.fixture()
def world():
    engine = _engine()
    # users <-> companies reference each other, so build the pair inside one transaction.
    Base.metadata.create_all(engine)
    db = sessionmaker(bind=engine, autoflush=False)()
    admin = User(email="admin@t.co", full_name="Admin", password_hash="x", role="admin", is_active=True)
    db.add(admin)
    db.flush()
    company = Company(name="T Co", admin_id=admin.id, account_status="active", subscription_status="active")
    db.add(company)
    db.flush()
    admin.company_id = company.id
    site = Site(company_id=company.id, name="Montcalm Hotel")
    guard = Guard(company_id=company.id, full_name="Sam Staff", email="staff@t.co")
    plan = RotaPlan(
        company_id=company.id, name="December Week 4", start_date=date(2026, 12, 22),
        end_date=date(2026, 12, 28), day_count=7, status="published",
    )
    db.add_all([site, guard, plan])
    db.flush()

    def shift(start, end):
        a = Assignment(
            guard_id=guard.id, site_id=site.id, rota_plan_id=plan.id,
            date=DAY, shift_start=start, shift_end=end,
        )
        db.add(a)
        db.flush()
        shift_audit_service.log_assignment_event(
            db, company_id=company.id, user_id=admin.id, action="shift_assigned", assignment=a
        )
        return a

    target, other = shift("08:00", "20:00"), shift("21:00", "23:00")
    db.commit()
    yield SimpleNamespace(
        db=db, company=company, admin=admin, site=site, guard=guard, plan=plan, target=target, other=other
    )
    db.rollback()
    db.close()
    if os.environ.get("TEST_POSTGRES_URL"):
        with engine.begin() as conn:
            conn.exec_driver_sql("DROP SCHEMA public CASCADE")
            conn.exec_driver_sql("CREATE SCHEMA public")
    engine.dispose()


def _delete(w, assignment_id):
    with patch("app.services.rota_notify_service.notify_assignment_event") as notify:
        assignment_service.delete_assignment(w.db, assignment_id, w.admin.id)
    return notify


def test_a_newly_published_shift_can_be_deleted(world):
    target_id, other_id = world.target.id, world.other.id
    _delete(world, target_id)
    world.db.expire_all()

    assert [a.id for a in world.db.query(Assignment).all()] == [other_id]
    assert world.db.get(Guard, world.guard.id) is not None
    assert world.db.get(Site, world.site.id) is not None
    assert world.db.get(RotaPlan, world.plan.id).status == "published"


def test_the_deletion_stays_in_the_history(world):
    target_id, other_id = world.target.id, world.other.id
    _delete(world, target_id)
    world.db.expire_all()

    row = world.db.query(ShiftAuditLog).filter(ShiftAuditLog.action == "shift_deleted").one()
    assert row.assignment_id is None
    assert row.guard_name == "Sam Staff"
    assert row.site_name == "Montcalm Hotel"
    assert row.shift_date == DAY
    # The other shift's own history keeps its link.
    linked = world.db.query(ShiftAuditLog).filter(ShiftAuditLog.assignment_id == other_id).count()
    assert linked == 1


def test_related_records_are_kept_and_only_unlinked(world):
    db, w = world.db, world
    db.add_all([
        ShiftLateLog(
            company_id=w.company.id, assignment_id=w.target.id, guard_id=w.guard.id,
            shift_date=DAY, late_minutes=10, scheduled_start="08:00", actual_start="08:10",
        ),
        Incident(company_id=w.company.id, assignment_id=w.target.id, site_id=w.site.id,
                 reported_by_user_id=w.admin.id, notes="Noise complaint",
                 occurred_at=datetime(2026, 12, 25, 9, 0)),
        OvertimeRequest(
            company_id=w.company.id, assignment_id=w.target.id, guard_id=w.guard.id, shift_date=DAY,
            scheduled_end="20:00", base_end="20:00", requested_end="21:00", requested_minutes=60,
            reason="Cover",
        ),
    ])
    db.commit()
    _delete(world, w.target.id)
    db.expire_all()

    for model in (ShiftLateLog, Incident, OvertimeRequest):
        assert db.query(model).one().assignment_id is None


def test_a_shift_with_attendance_is_still_protected(world):
    db, w = world.db, world
    target_id = w.target.id
    db.add(Attendance(assignment_id=target_id, guard_id=w.guard.id, status="on_time"))
    db.commit()
    with pytest.raises(HTTPException) as err:
        _delete(world, target_id)
    assert err.value.status_code == 409
    assert "attendance" in err.value.detail
    assert db.get(Assignment, target_id) is not None


def test_staff_are_told_only_after_the_shift_is_gone(world):
    target_id = world.target.id
    seen = {}

    def notify(db, _uid, shift, kind):
        seen.update(
            kind=kind, id=shift.id, guard=shift.guard.full_name, site=shift.site.name,
            still_there=db.query(Assignment.id).filter(Assignment.id == target_id).first(),
        )

    with patch("app.services.rota_notify_service.notify_assignment_event", side_effect=notify):
        assignment_service.delete_assignment(world.db, target_id, world.admin.id)
    assert seen == {
        "kind": "removed", "id": target_id, "guard": "Sam Staff",
        "site": "Montcalm Hotel", "still_there": None,
    }


def _planner(w, *shifts):
    return json.dumps({"shifts": {str(w.guard.id): {DAY.isoformat(): [
        {"start": s, "end": e, "site": w.site.name, "breakM": 0} for s, e in shifts
    ]}}})


def _save_planner(w, *shifts):
    with patch("app.services.rota_notify_service.notify_assignment_event"):
        rota_plan_service.update_rota_plan(
            w.db, w.admin.id, w.plan.id, RotaPlanUpdate(planner_data=_planner(w, *shifts))
        )
    w.db.expire_all()


def test_web_removing_a_published_shift_from_the_planner(world):
    world.plan.planner_data = _planner(world, ("08:00", "20:00"), ("21:00", "23:00"))
    world.db.commit()
    _save_planner(world, ("21:00", "23:00"))

    left = [(a.shift_start, a.shift_end) for a in world.db.query(Assignment).all()]
    assert left == [("21:00", "23:00")]


def test_mobile_delete_followed_by_its_planner_save(world):
    world.plan.planner_data = _planner(world, ("08:00", "20:00"), ("21:00", "23:00"))
    world.db.commit()
    other_id = world.other.id
    _delete(world, world.target.id)
    _save_planner(world, ("21:00", "23:00"))

    # The remaining shift is the same row, not a republished copy.
    assert [a.id for a in world.db.query(Assignment).all()] == [other_id]
    assert "08:00" not in world.db.get(RotaPlan, world.plan.id).planner_data
