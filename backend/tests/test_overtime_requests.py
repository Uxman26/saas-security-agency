"""Overtime requests: staff ask, managers approve (paying and moving the rota) or reject.

Hermetic: an in-memory SQLite schema, Firebase stubbed. Never touches the live database.
"""

import json
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import (
    AppNotification,
    Assignment,
    Attendance,
    Company,
    Guard,
    OvertimeRequest,
    RotaPlan,
    ShiftOvertimeLog,
    Site,
    User,
)
from app.services import fcm_push_service
from app.services import overtime_request_service as svc
from app.services.attendance_service import compute_worked_hours
from app.services.invoice_service import unbilled_overtime_minutes
from app.services.shift_adjustment_service import record_overtime

YESTERDAY = date.today() - timedelta(days=1)


@pytest.fixture()
def world():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    db = sessionmaker(bind=engine, autoflush=False)()
    admin = User(email="admin@t.co", full_name="Admin", password_hash="x", role="admin", is_active=True)
    db.add(admin)
    db.flush()
    company = Company(
        name="T Co", admin_id=admin.id, account_status="active", subscription_status="active", timezone="UTC"
    )
    db.add(company)
    db.flush()
    admin.company_id = company.id
    site = Site(company_id=company.id, name="THE HIVE BANQUETING")
    guard = Guard(company_id=company.id, full_name="Nicholas Kusi", email="nk@t.co")
    db.add_all([site, guard])
    db.flush()
    staff = User(
        email="nk@t.co", full_name="Nicholas Kusi", password_hash="x",
        role="staff", is_active=True, company_id=company.id, guard_id=guard.id,
    )
    db.add(staff)
    db.flush()
    db.commit()
    w = SimpleNamespace(db=db, company=company, site=site, guard=guard, admin=admin, staff=staff)
    with patch.object(fcm_push_service, "_ensure_app", return_value=None):
        yield w
    db.close()
    engine.dispose()


def _shift(w, start="14:00", end="22:15", day=YESTERDAY, clock_out=None):
    plan = RotaPlan(
        company_id=w.company.id,
        name="December Week 4",
        start_date=day,
        end_date=day + timedelta(days=1),
        day_count=2,
        status="published",
    )
    w.db.add(plan)
    w.db.flush()
    plan.planner_data = json.dumps(
        {
            "days": [day.isoformat()],
            "employees": [{"id": str(w.guard.id), "name": w.guard.full_name}],
            "shifts": {
                str(w.guard.id): {
                    day.isoformat(): [{"start": start, "end": end, "site": w.site.name, "breakH": 0, "breakM": 0}]
                }
            },
        }
    )
    a = Assignment(
        guard_id=w.guard.id, site_id=w.site.id, rota_plan_id=plan.id, date=day,
        shift_start=start, shift_end=end, break_minutes=0,
    )
    w.db.add(a)
    w.db.flush()
    booked_at = datetime(day.year, day.month, day.day, int(start[:2]), int(start[3:]))
    w.db.add(Attendance(assignment_id=a.id, guard_id=w.guard.id, booked_at=booked_at, booked_off_at=clock_out, status="on_time"))
    w.db.commit()
    return a, plan


def _planner_shift(w, plan):
    w.db.refresh(plan)
    data = json.loads(plan.planner_data)
    return data["shifts"][str(w.guard.id)][YESTERDAY.isoformat()][0]


def _paid_hours(w, a):
    log = w.db.query(ShiftOvertimeLog).filter(ShiftOvertimeLog.assignment_id == a.id).order_by(ShiftOvertimeLog.id.desc()).first()
    att = w.db.query(Attendance).filter(Attendance.assignment_id == a.id).first()
    return compute_worked_hours(
        shift_date=a.date, shift_start=a.shift_start, shift_end=a.shift_end, break_minutes=0,
        booked_at=att.booked_at, booked_off_at=att.booked_off_at,
        overtime_end=log.new_end if log else None, cap_early_start=True,
    )


def test_request_is_pending_and_changes_nothing(world):
    w = world
    a, plan = _shift(w)
    r = svc.create_request(w.db, w.staff.id, a.id, "22:45", "Client requested additional security coverage.")
    assert r.status == "pending"
    assert r.requested_minutes == 30
    assert r.base_end == "22:15" and r.scheduled_end == "22:15"
    assert w.db.query(ShiftOvertimeLog).count() == 0
    assert _planner_shift(w, plan)["end"] == "22:15"
    assert _paid_hours(w, a) == 8.25
    rows = w.db.query(AppNotification).filter(AppNotification.kind == "overtime_request").all()
    notified = {n.user_id for n in rows}
    assert w.admin.id in notified and w.staff.id not in notified
    assert rows and "Status: pending" in (rows[0].body or "")
    assert "extend time" in (rows[0].body or "")


def test_controller_is_notified_and_rejection_reaches_staff(world):
    w = world
    controller = User(
        email="controller@t.co",
        full_name="Site Controller",
        password_hash="x",
        role="controller",
        is_active=True,
        company_id=w.company.id,
    )
    w.db.add(controller)
    w.db.commit()
    a, _ = _shift(w)
    r = svc.create_request(w.db, w.staff.id, a.id, "22:45", "Client asked us to stay")
    notified = {
        n.user_id
        for n in w.db.query(AppNotification).filter(AppNotification.kind == "overtime_request")
    }
    assert controller.id in notified and w.admin.id in notified
    svc.reject_request(w.db, controller.id, r.id, "Cover was not agreed")
    rejected = w.db.query(AppNotification).filter(
        AppNotification.kind == "overtime_rejected", AppNotification.user_id == w.staff.id
    ).all()
    assert len(rejected) == 1
    assert "Status: rejected" in (rejected[0].body or "")
    assert "Cover was not agreed" in (rejected[0].body or "")
    # A second decision must not create another staff alert.
    with pytest.raises(HTTPException):
        svc.reject_request(w.db, w.admin.id, r.id, "Again")
    assert w.db.query(AppNotification).filter(AppNotification.kind == "overtime_rejected").count() == 1


def test_duplicate_pending_request_is_refused(world):
    w = world
    a, _ = _shift(w)
    svc.create_request(w.db, w.staff.id, a.id, "22:45", "Cover")
    with pytest.raises(HTTPException) as e:
        svc.create_request(w.db, w.staff.id, a.id, "23:00", "Cover again")
    assert e.value.status_code == 409


def test_approval_pays_moves_rota_and_cannot_pay_twice(world):
    w = world
    a, plan = _shift(w)
    r = svc.create_request(w.db, w.staff.id, a.id, "22:45", "Cover")
    with pytest.raises(HTTPException):
        svc.approve_request(w.db, w.admin.id, r.id, approved_end=None, bill_client=True, note=None)
    r = svc.approve_request(w.db, w.admin.id, r.id, approved_end=None, bill_client=True, note="Client agreed the cover")
    assert r.status == "approved" and r.approved_minutes == 30 and r.overtime_log_id
    assert r.review_note == "Client agreed the cover" and r.reviewed_by == w.admin.id and r.reviewed_at
    assert _paid_hours(w, a) == 8.75
    sh = _planner_shift(w, plan)
    assert sh["end"] == "22:45" and sh["scheduledEnd"] == "22:15"
    assert sh["adjustments"][-1]["billEnd"] == "22:45" and sh["adjustments"][-1]["synced"] is True
    assert unbilled_overtime_minutes(sh) == 0
    # Scheduled times and clock records are untouched.
    w.db.refresh(a)
    assert a.shift_end == "22:15"
    with pytest.raises(HTTPException) as e:
        svc.approve_request(w.db, w.admin.id, r.id, approved_end=None, bill_client=True, note="Again")
    assert e.value.status_code == 409
    assert w.db.query(ShiftOvertimeLog).count() == 1
    approved = w.db.query(AppNotification).filter(
        AppNotification.kind == "overtime_approved", AppNotification.user_id == w.staff.id
    ).all()
    assert len(approved) == 1
    assert "Status: approved" in (approved[0].body or "")
    assert "22:45" in (approved[0].body or "")


def test_amended_unbilled_approval(world):
    w = world
    a, plan = _shift(w)
    r = svc.create_request(w.db, w.staff.id, a.id, "22:45", "Cover")
    r = svc.approve_request(w.db, w.admin.id, r.id, approved_end="22:40", bill_client=False, note="Only 25 agreed")
    assert r.approved_minutes == 25 and r.approved_end == "22:40"
    assert [h["action"] for h in json.loads(r.history)] == ["requested", "amended", "approved"]
    sh = _planner_shift(w, plan)
    assert sh["adjustments"][-1]["billEnd"] == "22:15"
    assert unbilled_overtime_minutes(sh) == 25


def test_overnight_shift(world):
    w = world
    a, _ = _shift(w, start="20:00", end="08:00", day=YESTERDAY - timedelta(days=1))
    r = svc.create_request(w.db, w.staff.id, a.id, "08:30", "Relief late")
    assert r.requested_minutes == 30


def test_end_must_be_after_shift_and_not_in_future(world):
    w = world
    a, _ = _shift(w)
    with pytest.raises(HTTPException):
        svc.create_request(w.db, w.staff.id, a.id, "22:00", "Cover")
    future, _ = _shift(w, day=date.today() + timedelta(days=2))
    with pytest.raises(HTTPException) as e:
        svc.create_request(w.db, w.staff.id, future.id, "22:45", "Cover")
    assert "worked" in e.value.detail


def test_rejection_needs_reason_and_flags_payroll(world):
    w = world
    a, plan = _shift(w)
    r = svc.create_request(w.db, w.staff.id, a.id, "22:45", "Cover")
    with pytest.raises(HTTPException):
        svc.reject_request(w.db, w.admin.id, r.id, "  ")
    r = svc.reject_request(w.db, w.admin.id, r.id, "Not authorised by the client")
    assert r.status == "rejected" and r.payroll_review is True
    assert w.db.query(ShiftOvertimeLog).count() == 0
    assert _planner_shift(w, plan)["end"] == "22:15"
    r = svc.mark_payroll_reviewed(w.db, w.admin.id, r.id)
    assert r.payroll_review is False


def test_staff_cannot_decide(world):
    w = world
    a, _ = _shift(w)
    r = svc.create_request(w.db, w.staff.id, a.id, "22:45", "Cover")
    with pytest.raises(HTTPException) as e:
        svc.approve_request(w.db, w.staff.id, r.id, approved_end=None, bill_client=False, note="No")
    assert e.value.status_code == 403


def test_next_request_runs_on_from_approved_end(world):
    w = world
    a, _ = _shift(w)
    r = svc.create_request(w.db, w.staff.id, a.id, "22:45", "Cover")
    svc.approve_request(w.db, w.admin.id, r.id, approved_end=None, bill_client=True, note="Agreed")
    with pytest.raises(HTTPException):
        svc.create_request(w.db, w.staff.id, a.id, "22:30", "Overlaps the approved time")
    r2 = svc.create_request(w.db, w.staff.id, a.id, "23:00", "Stayed longer")
    assert r2.base_end == "22:45" and r2.requested_minutes == 15


def test_stale_request_cannot_be_approved(world):
    w = world
    a, _ = _shift(w)
    r = svc.create_request(w.db, w.staff.id, a.id, "22:45", "Cover")
    record_overtime(w.db, w.admin.id, a.id, "23:00", "Manager recorded")
    with pytest.raises(HTTPException) as e:
        svc.approve_request(w.db, w.admin.id, r.id, approved_end=None, bill_client=True, note="Agreed")
    assert e.value.status_code == 409


def test_staff_using_old_mobile_endpoint_gets_a_request(world):
    w = world
    a, _ = _shift(w)
    out = record_overtime(w.db, w.staff.id, a.id, "22:45", "Cover")
    assert out["status"] == "pending" and out["new_end"] == "22:45"
    assert w.db.query(ShiftOvertimeLog).count() == 0
    assert w.db.query(OvertimeRequest).count() == 1


def test_extend_time_while_clocked_in_can_end_later_today(world):
    w = world
    now = datetime.now()
    start_dt = now - timedelta(hours=2)
    asked = now + timedelta(hours=2, minutes=10)
    if start_dt.date() != now.date() or asked.date() != now.date():
        pytest.skip("needs a shift that starts and is extended on the same day")
    a, _ = _shift(w, start=start_dt.strftime("%H:%M"), end=(now - timedelta(minutes=5)).strftime("%H:%M"), day=now.date())
    att = w.db.query(Attendance).filter(Attendance.assignment_id == a.id).first()
    att.booked_off_at = None
    w.db.commit()
    r = svc.create_request(w.db, w.staff.id, a.id, asked.strftime("%H:%M"), "Client asked us to stay")
    assert r.status == "pending"
    assert r.scheduled_end == a.shift_end
    assert a.shift_start == r.shift_start


def test_approved_extension_is_the_shift_end_on_the_rota(world):
    from app.services.rota_service import list_rota_details

    w = world
    a, _ = _shift(w)
    r = svc.create_request(w.db, w.staff.id, a.id, "22:45", "Cover")
    svc.approve_request(w.db, w.admin.id, r.id, approved_end=None, bill_client=False, note="Agreed with the client")
    rows = list_rota_details(w.db, w.admin.id, YESTERDAY, YESTERDAY, guard_id=w.guard.id)
    match = [row for row in rows if row.id == a.id]
    assert len(match) == 1
    assert match[0].shift_start == "14:00"
    assert match[0].shift_end == "22:45"
    assert match[0].scheduled_end == "22:15"
    w.db.refresh(a)
    assert a.shift_end == "22:15"
