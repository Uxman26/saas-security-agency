"""Missed Clock-In/Out push delivery: retry, tracking, token pruning, commit ordering."""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.models import AppNotification, MobileDeviceToken, User
from app.services import fcm_push_service, missed_attendance_service
from app.services.fcm_push_service import SendOutcome, _is_dead_token_error
from app.services.missed_attendance_service import (
    KIND_CLOCK_IN,
    PUSH_RETRY_MAX_ATTEMPTS,
    retry_pending_pushes,
)


@pytest.fixture()
def db():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(
        engine,
        tables=[User.__table__, AppNotification.__table__, MobileDeviceToken.__table__],
    )
    session = sessionmaker(bind=engine)()
    yield session
    session.close()
    engine.dispose()


def _row(db, *, minutes_old=1, sent=False, attempts=0, kind=KIND_CLOCK_IN, uid=5):
    created = datetime.now(timezone.utc) - timedelta(minutes=minutes_old)
    row = AppNotification(
        company_id=1,
        user_id=uid,
        kind=kind,
        title="Missed Clock-In",
        body="Missed Clock-In: ...",
        entity_type="assignment",
        entity_id=42,
        created_at=created,
        push_sent_at=created if sent else None,
        push_attempts=attempts,
    )
    db.add(row)
    db.commit()
    return row


def _retry(db, outcome):
    with patch.object(fcm_push_service, "firebase_ready", return_value=True), patch.object(
        fcm_push_service, "send_to_user_detailed", return_value=outcome
    ) as send:
        result = retry_pending_pushes(db)
    return result, send


# --- retry ----------------------------------------------------------------------------


def test_undelivered_push_is_retried_and_marked_sent(db):
    row = _row(db)
    result, send = _retry(db, SendOutcome(success=1, tokens=1))
    assert result == {"retried": 1, "delivered": 1}
    send.assert_called_once()
    kwargs = send.call_args.kwargs
    assert kwargs["data"]["type"] == "missed_clock_in"
    assert kwargs["data"]["entity_id"] == 42
    assert kwargs["data"]["screen"] == "rota"
    assert kwargs["data"]["notification_id"] == row.id
    db.refresh(row)
    assert row.push_sent_at is not None
    assert row.push_attempts == 1

    # Delivered once => never sent again (no duplicates).
    result, send = _retry(db, SendOutcome(success=1, tokens=1))
    assert result == {"retried": 0, "delivered": 0}
    send.assert_not_called()


def test_undelivered_overtime_push_is_retried_once(db):
    row = _row(db, kind="overtime_approved")
    row.entity_type = "overtime_request"
    row.entity_id = 17
    row.title = "Extend time approved"
    row.body = "Status: approved. Shift now ends 22:45"
    db.commit()
    result, send = _retry(db, SendOutcome(success=1, tokens=1))
    assert result == {"retried": 1, "delivered": 1}
    kwargs = send.call_args.kwargs
    assert kwargs["tag"] == "overtime_approved-17"
    assert kwargs["data"]["status"] == "approved"
    assert kwargs["data"]["overtime_request_id"] == "17"
    db.refresh(row)
    assert row.push_sent_at is not None

    result, send = _retry(db, SendOutcome(success=1, tokens=1))
    assert result == {"retried": 0, "delivered": 0}
    send.assert_not_called()


def test_no_device_token_stays_pending_without_burning_attempts(db):
    row = _row(db)
    result, _ = _retry(db, SendOutcome(success=0, tokens=0, reason="no_tokens"))
    assert result == {"retried": 0, "delivered": 0}
    db.refresh(row)
    assert row.push_sent_at is None
    assert row.push_attempts == 0  # token registered later => still deliverable

    result, _ = _retry(db, SendOutcome(success=1, tokens=1))
    assert result["delivered"] == 1


def test_failed_send_counts_attempt_and_stops_at_cap(db):
    row = _row(db, attempts=PUSH_RETRY_MAX_ATTEMPTS - 1)
    result, _ = _retry(db, SendOutcome(success=0, tokens=1, reason="send_failed"))
    assert result == {"retried": 1, "delivered": 0}
    db.refresh(row)
    assert row.push_attempts == PUSH_RETRY_MAX_ATTEMPTS
    assert row.push_sent_at is None

    result, send = _retry(db, SendOutcome(success=1, tokens=1))
    assert result["retried"] == 0
    send.assert_not_called()


def test_old_sent_and_other_kinds_are_not_retried(db):
    _row(db, minutes_old=60 * 7)  # outside retry window
    _row(db, sent=True)  # already delivered
    _row(db, kind="shift_reminder")  # not a missed-attendance alert
    result, send = _retry(db, SendOutcome(success=1, tokens=1))
    assert result == {"retried": 0, "delivered": 0}
    send.assert_not_called()


def test_firebase_unavailable_leaves_rows_pending(db):
    row = _row(db)
    with patch.object(fcm_push_service, "firebase_ready", return_value=False), patch.object(
        fcm_push_service, "send_to_user_detailed"
    ) as send:
        result = retry_pending_pushes(db)
    assert result == {"retried": 0, "delivered": 0}
    send.assert_not_called()
    db.refresh(row)
    assert row.push_sent_at is None


# --- token pruning ----------------------------------------------------------------------


def test_only_dead_tokens_are_pruned():
    assert _is_dead_token_error("UNREGISTERED", Exception("x"))
    assert _is_dead_token_error("NOT_FOUND", Exception("x"))
    # Malformed *message* must not delete a user's devices.
    assert not _is_dead_token_error("INVALID_ARGUMENT", Exception("Invalid JSON payload"))
    assert _is_dead_token_error(
        "INVALID_ARGUMENT", Exception("The registration token is not a valid FCM registration token")
    )
    assert not _is_dead_token_error("UNAVAILABLE", Exception("try later"))
    assert not _is_dead_token_error("THIRD_PARTY_AUTH_ERROR", Exception("APNs auth"))


# --- delivery tracking ------------------------------------------------------------------


def test_notify_after_app_notification_records_delivery(db):
    row = _row(db)
    with patch.object(
        fcm_push_service, "send_to_user_detailed", return_value=SendOutcome(success=2, tokens=2)
    ):
        fcm_push_service.notify_after_app_notification(
            db,
            user_id=5,
            notification_id=row.id,
            kind=KIND_CLOCK_IN,
            title="t",
            body="b",
            entity_type="assignment",
            entity_id=42,
        )
    db.commit()
    db.refresh(row)
    assert row.push_sent_at is not None
    assert row.push_attempts == 1


# --- sweep ordering ---------------------------------------------------------------------


def test_inbox_rows_are_committed_before_any_push_is_sent():
    """A later failure/rollback must not leave sent pushes without a dedupe row."""
    events = []
    db = MagicMock()
    db.commit.side_effect = lambda: events.append("commit")
    db.query.return_value.filter.return_value.first.return_value = SimpleNamespace(
        notification_sound_muted=False
    )

    def fake_notify(*args, **kwargs):
        events.append("push")
        return SendOutcome(success=1, tokens=1)

    assignment = SimpleNamespace(
        id=42,
        guard_id=7,
        site_id=3,
        date=datetime(2026, 11, 19).date(),
        shift_start="09:00",
        shift_end="17:00",
        guard=SimpleNamespace(id=7, full_name="Alex Smith", name="Alex Smith"),
        site=SimpleNamespace(id=3, name="Gate A"),
    )
    company = SimpleNamespace(id=1, admin_id=99, timezone="Europe/London")
    from zoneinfo import ZoneInfo

    zone = ZoneInfo("Europe/London")

    # The AppNotification row only needs an id once flushed.
    def flush():
        for call in db.add.call_args_list:
            row = call.args[0]
            if getattr(row, "id", None) is None:
                row.id = 100 + len(events)

    db.flush.side_effect = flush

    with patch.object(missed_attendance_service, "_staff_user_id", return_value=10), patch.object(
        missed_attendance_service, "_oversight_user_ids", return_value=[11]
    ), patch.object(missed_attendance_service, "_already_sent", return_value=False), patch(
        "app.services.timezone_service.zone_for_user", return_value=zone
    ), patch(
        "app.services.fcm_push_service.notify_after_app_notification", side_effect=fake_notify
    ):
        ok = missed_attendance_service._notify(
            db,
            company=company,
            assignment=assignment,
            kind=KIND_CLOCK_IN,
            zone=zone,
            now_utc=datetime(2026, 11, 19, 9, 10, tzinfo=timezone.utc),
            scheduled_label="09:00",
            scheduled_utc=datetime(2026, 11, 19, 9, 0, tzinfo=timezone.utc),
        )

    assert ok is True
    assert events[0] == "commit"
    assert events.count("push") == 2  # staff + one oversight user
    assert events.index("commit") < events.index("push")
