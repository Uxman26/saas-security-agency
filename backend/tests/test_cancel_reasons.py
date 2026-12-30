"""The reason under "Others" on the rota. The last test writes data, so SQLite only."""

import json
from datetime import date, timedelta
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.config import settings
from app.services.cancel_reasons import cancelled_label, planner_cancel_reason, validated_cancel_reason


def test_reason_is_only_kept_on_cancelled_statuses():
    assert validated_cancel_reason("cancelled", "fell_asleep") == "fell_asleep"
    assert validated_cancel_reason("cancelled_paid", None) == "cancelled"
    assert validated_cancel_reason("late", "late_arrival") is None
    with pytest.raises(HTTPException):
        validated_cancel_reason("cancelled", "nonsense")
    assert planner_cancel_reason("cancelled", "nonsense") == "cancelled"


def test_labels_name_the_reason_and_whether_it_was_paid():
    assert cancelled_label("cancelled", "fell_asleep") == "Fell asleep (not paid)"
    assert cancelled_label("cancelled_paid", "late_arrival") == "Late arrival (paid)"
    assert cancelled_label("cancelled", None) == "Cancelled (not paid)"
    assert cancelled_label("on_time", "fell_asleep") is None


@pytest.mark.skipif(not settings.database_url.startswith("sqlite"), reason="writes data: SQLite only")
def test_reason_survives_republish_and_reaches_reports():
    from app.database import SessionLocal
    from app.models import Attendance, Company, Guard, RotaPlan, Site, User
    from app.schemas import AttendanceByShiftRequest, AttendanceUpdate
    from app.services import attendance_service, rota_plan_service, staff_report_service

    db = SessionLocal()
    tag, day = uuid4().hex[:8], date.today() - timedelta(days=1)
    user = User(email=f"{tag}@example.com", full_name="A", password_hash="x", role="admin", is_active=True)
    db.add(user)
    db.flush()
    co = Company(name=f"Co {tag}", admin_id=user.id, account_status="active", subscription_status="active", subscription_tier="enterprise")
    db.add(co)
    db.flush()
    user.company_id = co.id
    site = Site(company_id=co.id, name="Hotel", site_type=1)
    guard = Guard(company_id=co.id, full_name="Sam", email=f"g{tag}@example.com")
    db.add_all([site, guard])
    db.flush()
    dk, gid = day.isoformat(), str(guard.id)
    shift = {"start": "09:00", "end": "17:00", "site": "Hotel", "breakH": 0, "breakM": 0}
    plan = RotaPlan(
        company_id=co.id, name="W", start_date=day, end_date=day, day_count=1, status="draft",
        planner_data=json.dumps({"days": [dk], "employees": [{"id": gid, "name": "Sam"}], "shifts": {gid: {dk: [shift]}}}),
    )
    db.add(plan)
    db.commit()
    rota_plan_service.publish_rota_plan(db, user.id, plan.id, guard_id=guard.id)

    def mark(**kw):
        return attendance_service.upsert_attendance_by_shift(
            db, user.id,
            AttendanceByShiftRequest(guard_id=guard.id, date=day, shift_start="09:00", site_name="Hotel", note="x", **kw),
        )

    assert mark(status="cancelled", cancel_reason="fell_asleep").cancel_reason == "fell_asleep"
    # Callers that predate reasons do not wipe the one recorded.
    assert mark(status="cancelled").cancel_reason == "fell_asleep"

    rota_plan_service.publish_rota_plan(db, user.id, plan.id, guard_id=guard.id)
    att = db.query(Attendance).filter(Attendance.guard_id == guard.id).one()
    assert (att.status, att.cancel_reason) == ("cancelled", "fell_asleep")

    row = staff_report_service.attendance_report_rows(db, user.id, day, day)[0]
    assert (row["status"], row["outcome"]) == ("cancelled", "Fell asleep (not paid)")
    listed = [a for a in attendance_service.get_all_attendance(db, user.id) if a.guard_id == guard.id]
    assert listed[0].cancel_reason == "fell_asleep"

    changed = attendance_service.update_attendance(db, att.id, AttendanceUpdate(cancel_reason="late_arrival"), user.id)
    assert changed.cancel_reason == "late_arrival"
    assert mark(status="on_time").cancel_reason is None
    db.close()
