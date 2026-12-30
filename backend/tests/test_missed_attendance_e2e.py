"""End-to-end: missed Clock-In / Clock-Out sweep -> inbox rows -> FCM multicast.

Runs the real sweep against a real (in-memory) schema with a Tenant Admin, a Controller
and a Staff user, each with a registered device token. Only the Firebase network call is
stubbed, so trigger rules, recipient selection, token lookup, payload/channel/APNs
construction, de-duplication and the retry path are all exercised for real.
"""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch

import pytest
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
    MobileDeviceToken,
    Site,
    User,
)
from app.services import fcm_push_service, missed_attendance_service


@pytest.fixture()
def world():
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(engine)
    db = sessionmaker(bind=engine, autoflush=False)()

    admin = User(email="admin@t.co", full_name="Admin", password_hash="x", role="admin", is_active=True)
    db.add(admin)
    db.flush()
    company = Company(
        name="T Co",
        admin_id=admin.id,
        account_status="active",
        subscription_status="active",
        timezone="UTC",
    )
    db.add(company)
    db.flush()
    admin.company_id = company.id
    site = Site(company_id=company.id, name="Gate A")
    guard = Guard(company_id=company.id, full_name="Sam Staff", email="staff@t.co")
    db.add_all([site, guard])
    db.flush()
    controller = User(
        email="ctrl@t.co", full_name="Casey Controller", password_hash="x",
        role="controller", is_active=True, company_id=company.id,
    )
    staff = User(
        email="staff@t.co", full_name="Sam Staff", password_hash="x",
        role="staff", is_active=True, company_id=company.id, guard_id=guard.id,
    )
    db.add_all([controller, staff])
    db.flush()
    db.commit()
    yield SimpleNamespace(
        db=db, company=company, site=site, guard=guard, admin=admin, controller=controller, staff=staff
    )
    db.close()
    engine.dispose()


def _token(w, user, value, platform):
    w.db.add(
        MobileDeviceToken(
            company_id=w.company.id, user_id=user.id, fcm_token=value * 12,
            platform=platform, device_id=f"dev-{value}",
        )
    )
    w.db.commit()


def _assignment(w, start: datetime, end: datetime, *, booked_in=False):
    a = Assignment(
        guard_id=w.guard.id, site_id=w.site.id, date=start.date(),
        shift_start=start.strftime("%H:%M"), shift_end=end.strftime("%H:%M"),
    )
    w.db.add(a)
    w.db.flush()
    if booked_in:
        w.db.add(Attendance(assignment_id=a.id, guard_id=w.guard.id, booked_at=start, status="on_time"))
    w.db.commit()
    return a


class FakeFcm:
    """Stands in for firebase_admin.messaging.send_each_for_multicast."""

    def __init__(self):
        self.messages = []

    def __call__(self, message):
        self.messages.append(message)
        responses = [SimpleNamespace(success=True, exception=None) for _ in message.tokens]
        return SimpleNamespace(responses=responses, success_count=len(responses))

    def tokens_sent(self):
        return sorted(t for m in self.messages for t in m.tokens)


def _sweep(w, fcm, now=None):
    with patch.object(fcm_push_service, "_ensure_app", return_value=object()), patch(
        "firebase_admin.messaging.send_each_for_multicast", fcm
    ):
        return missed_attendance_service.sweep_missed_attendance(w.db)


def _now_minus(minutes):
    return datetime.now(timezone.utc).replace(second=0, microsecond=0) - timedelta(minutes=minutes)


def test_missed_clock_in_pushes_staff_controller_and_admin_once(world):
    w = world
    _token(w, w.staff, "S", "android")
    _token(w, w.controller, "C", "ios")
    _token(w, w.admin, "A", "android")
    start = _now_minus(30)
    _assignment(w, start, start + timedelta(hours=8))

    fcm = FakeFcm()
    result = _sweep(w, fcm)

    assert result["missed_clock_in_sent"] == 1
    rows = w.db.query(AppNotification).filter(AppNotification.kind == "missed_clock_in").all()
    assert {r.user_id for r in rows} == {w.staff.id, w.controller.id, w.admin.id}
    assert all(r.push_sent_at is not None and r.push_attempts == 1 for r in rows)
    assert fcm.tokens_sent() == sorted(["S" * 12, "C" * 12, "A" * 12])

    msg = fcm.messages[0]
    assert msg.data["type"] == "missed_clock_in"
    assert msg.data["screen"] == "rota"
    assert msg.notification.title == "Missed Clock-In"
    assert msg.android.notification.channel_id == "controlops_missed_book_v2"
    assert msg.android.notification.sound == "missed_book"
    assert msg.apns.payload.aps.sound == "missed_book.wav"
    assert msg.apns.payload.aps.alert.title == "Missed Clock-In"

    # The next minutes of cron must not re-send (no duplicates).
    for _ in range(3):
        again = _sweep(w, fcm)
        assert again["missed_clock_in_sent"] == 0
    assert len(fcm.tokens_sent()) == 3


def test_missed_clock_out_pushes_all_roles(world):
    w = world
    for user, v in ((w.staff, "S"), (w.controller, "C"), (w.admin, "A")):
        _token(w, user, v, "android")
    start = _now_minus(9 * 60)
    _assignment(w, start, _now_minus(30), booked_in=True)

    fcm = FakeFcm()
    result = _sweep(w, fcm)

    assert result["missed_clock_out_sent"] == 1
    assert result["missed_clock_in_sent"] == 0  # booked on => no missed clock-in
    assert fcm.messages[0].data["type"] == "missed_clock_out"
    assert fcm.messages[0].notification.title == "Missed Clock-Out"
    assert fcm.tokens_sent() == sorted(["S" * 12, "C" * 12, "A" * 12])


def test_clocked_in_staff_is_not_flagged(world):
    w = world
    _token(w, w.staff, "S", "android")
    start = _now_minus(30)
    _assignment(w, start, start + timedelta(hours=8), booked_in=True)
    fcm = FakeFcm()
    assert _sweep(w, fcm)["missed_clock_in_sent"] == 0
    assert fcm.messages == []


def test_late_token_registration_still_gets_the_push(world):
    """In-app row exists but no device was registered yet -> delivered once it registers."""
    w = world
    _token(w, w.staff, "S", "android")  # Controller / Admin have no token yet
    start = _now_minus(30)
    _assignment(w, start, start + timedelta(hours=8))

    fcm = FakeFcm()
    _sweep(w, fcm)
    assert fcm.tokens_sent() == ["S" * 12]
    pending = (
        w.db.query(AppNotification)
        .filter(AppNotification.push_sent_at == None)  # noqa: E711
        .all()
    )
    assert {r.user_id for r in pending} == {w.controller.id, w.admin.id}

    _token(w, w.controller, "C", "ios")  # Controller opens the app and registers
    result = _sweep(w, fcm)
    assert result["push_retry_delivered"] == 1
    assert fcm.tokens_sent() == sorted(["S" * 12, "C" * 12])  # staff NOT re-sent

    _token(w, w.admin, "A", "android")
    _sweep(w, fcm)
    assert fcm.tokens_sent() == sorted(["S" * 12, "C" * 12, "A" * 12])
    assert w.db.query(AppNotification).filter(AppNotification.push_sent_at == None).count() == 0  # noqa: E711


def test_firebase_outage_recovers_without_duplicates(world):
    w = world
    _token(w, w.staff, "S", "ios")
    start = _now_minus(30)
    _assignment(w, start, start + timedelta(hours=8))

    # Firebase unavailable at sweep time.
    with patch.object(fcm_push_service, "_ensure_app", return_value=None):
        missed_attendance_service.sweep_missed_attendance(w.db)
    assert w.db.query(AppNotification).filter(AppNotification.kind == "missed_clock_in").count() == 3
    assert w.db.query(AppNotification).filter(AppNotification.push_sent_at != None).count() == 0  # noqa: E711

    fcm = FakeFcm()
    _sweep(w, fcm)  # Firebase back; staff has a token
    assert fcm.tokens_sent() == ["S" * 12]
    _sweep(w, fcm)
    assert fcm.tokens_sent() == ["S" * 12]  # still exactly once
