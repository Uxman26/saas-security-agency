"""Rules for moving an upcoming booking onto a rota. Only the last test uses a database (SQLite)."""

import json
from datetime import date

import pytest

from app.config import settings
from app.services.rota_notify_service import fingerprint_from_planner_shifts
from app.services.rota_plan_service import _clear_awaiting_publish, _drop_stale_awaiting_publish
from app.services.upcoming_booking_service import _Busy, _clash, _window

DAY = date(2030, 5, 1)


def test_overnight_shift_clashes_with_the_next_morning():
    busy = [_Busy(7, *_window(DAY, "20:00", "04:00"), "Gala")]
    assert _clash(busy, 7, _window(date(2030, 5, 2), "03:00", "08:00"))
    assert _clash(busy, 7, _window(date(2030, 5, 2), "04:00", "08:00")) is None
    assert _clash(busy, 8, _window(DAY, "20:00", "04:00")) is None


def _planner(**extra):
    shift = {"start": "09:00", "end": "17:00", "site": "Arena", "bookingSlot": "1:0", **extra}
    return {"shifts": {"5": {"2030-05-01": [shift]}, "__open__": {"2030-05-01": [dict(shift, bookingSlot="1:1")]}}}


def test_shift_from_a_booking_is_not_part_of_the_published_rota():
    assert fingerprint_from_planner_shifts(_planner(awaitingPublish=True)["shifts"]) == set()
    assert len(fingerprint_from_planner_shifts(_planner()["shifts"])) == 1


def test_publishing_clears_the_mark_for_staff_but_not_vacant_shifts():
    data = _planner(awaitingPublish=True)
    assert _clear_awaiting_publish(data)
    assert "awaitingPublish" not in data["shifts"]["5"]["2030-05-01"][0]
    assert data["shifts"]["__open__"]["2030-05-01"][0]["awaitingPublish"]


def test_a_late_save_cannot_withdraw_a_published_booking_shift():
    late = json.dumps(_planner(awaitingPublish=True))
    kept = json.loads(_drop_stale_awaiting_publish(json.dumps(_planner()), late))
    assert "awaitingPublish" not in kept["shifts"]["5"]["2030-05-01"][0]
    assert _drop_stale_awaiting_publish(late, late) == late


def test_booking_shifts_without_a_type_get_one_from_the_start_time():
    from app.services.upcoming_booking_service import fill_shift_types

    day = [
        {"start": "08:00", "bookingSlot": "1:0"},
        {"start": "22:00", "bookingSlot": "2:0", "shiftType": None},
        {"start": "20:00", "bookingSlot": "3:0", "shiftType": "night"},
        {"start": "08:00"},
    ]
    planner = {"shifts": {"5": {"2026-12-28": day}}}
    assert fill_shift_types(planner) is True
    assert [sh.get("shiftType") for sh in day] == ["morning", "night", "night", None]
    assert fill_shift_types(planner) is False


@pytest.mark.skipif(not settings.database_url.startswith("sqlite"), reason="writes data: SQLite only")
def test_adding_a_booking_to_a_rota_sets_the_shift_type():
    import json
    from datetime import date, timedelta
    from uuid import uuid4

    from app.database import SessionLocal
    from app.models import Company, RotaPlan, Site, UpcomingBooking, User
    from app.schemas import UpcomingBookingImport
    from app.services.upcoming_booking_service import import_to_rota

    db = SessionLocal()
    tag, day = uuid4().hex[:8], date.today() + timedelta(days=3)
    user = User(email=f"{tag}@example.com", full_name="A", password_hash="x", role="admin", is_active=True)
    db.add(user)
    db.flush()
    co = Company(name=f"Co {tag}", admin_id=user.id, account_status="active", subscription_status="active", subscription_tier="enterprise")
    db.add(co)
    db.flush()
    user.company_id = co.id
    site = Site(company_id=co.id, name="Hotel", site_type=1)
    db.add(site)
    db.flush()
    plan = RotaPlan(
        company_id=co.id, name="W", start_date=day, end_date=day, day_count=1, status="draft",
        planner_data=json.dumps({"days": [day.isoformat()], "employees": [], "shifts": {}}),
    )
    booking = UpcomingBooking(
        company_id=co.id, site_id=site.id, title="Night cover", date=day, shift_start="22:00", shift_end="07:00", officers_required=1,
    )
    db.add_all([plan, booking])
    db.commit()
    import_to_rota(db, user.id, UpcomingBookingImport(rota_plan_id=plan.id, booking_ids=[booking.id]))
    db.refresh(plan)
    rows = json.loads(plan.planner_data)["shifts"].values()
    assert [sh["shiftType"] for r in rows for sh in r[day.isoformat()]] == ["night"]
    db.close()
