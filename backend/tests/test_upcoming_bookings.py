"""Rules for moving an upcoming booking onto a rota. No database is used."""

import json
from datetime import date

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
