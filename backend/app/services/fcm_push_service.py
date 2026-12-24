"""FCM push delivery for ControlOps mobile device tokens.

Configured via env (any one of):
- FIREBASE_CREDENTIALS_JSON: path to service-account JSON, or raw JSON string
- GOOGLE_APPLICATION_CREDENTIALS: path to service-account JSON
- FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY

When credentials are missing, send helpers no-op (token registration still works) but
now say so loudly in the logs — a silent no-op used to look exactly like "in-app works,
push does not".

Delivery is tracked on ``AppNotification.push_sent_at`` / ``push_attempts`` so a push
that could not be delivered when the row was created is retried (see
``missed_attendance_service.retry_pending_pushes``) rather than lost.
"""

from __future__ import annotations

import json
import logging
import os
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy.orm import Session

from app.config import settings
from app.models import AppNotification, MobileDeviceToken

logger = logging.getLogger(__name__)

_app = None
_init_failed_at: Optional[float] = None
# A failed Firebase init (transient network, credentials mounted late) used to be cached
# for the life of the process, silently disabling every push until a restart.
_INIT_RETRY_SECONDS = 300.0
_warned_at: dict[str, float] = {}
_WARN_EVERY_SECONDS = 300.0


def _warn_throttled(key: str, message: str, *args: Any) -> None:
    """WARNING at most once per few minutes per key (sweeps run every minute)."""
    now = time.monotonic()
    last = _warned_at.get(key)
    if last is not None and now - last < _WARN_EVERY_SECONDS:
        return
    _warned_at[key] = now
    logger.warning(message, *args)


def _credentials_dict() -> Optional[dict]:
    raw = (getattr(settings, "firebase_credentials_json", None) or "").strip()
    if raw:
        if raw.startswith("{"):
            try:
                return json.loads(raw)
            except json.JSONDecodeError:
                logger.warning("FIREBASE_CREDENTIALS_JSON is not valid JSON")
                return None
        try:
            with open(raw, "r", encoding="utf-8") as f:
                return json.load(f)
        except OSError as e:
            logger.warning("Could not read FIREBASE_CREDENTIALS_JSON path: %s", e)
            return None

    project_id = (getattr(settings, "firebase_project_id", None) or "").strip()
    client_email = (getattr(settings, "firebase_client_email", None) or "").strip()
    private_key = (getattr(settings, "firebase_private_key", None) or "").strip()
    if project_id and client_email and private_key:
        return {
            "type": "service_account",
            "project_id": project_id,
            "client_email": client_email,
            "private_key": private_key.replace("\\n", "\n"),
            "token_uri": "https://oauth2.googleapis.com/token",
        }
    return None


def firebase_ready() -> bool:
    return _ensure_app() is not None


def _ensure_app():
    global _app, _init_failed_at
    if _app is not None:
        return _app
    if _init_failed_at is not None and time.monotonic() - _init_failed_at < _INIT_RETRY_SECONDS:
        return None
    try:
        import firebase_admin
        from firebase_admin import credentials
    except ImportError:
        _init_failed_at = time.monotonic()
        _warn_throttled("no_firebase_admin", "firebase-admin not installed; FCM send disabled")
        return None

    if firebase_admin._apps:
        _app = firebase_admin.get_app()
        return _app

    creds = _credentials_dict()
    if creds:
        try:
            _app = firebase_admin.initialize_app(credentials.Certificate(creds))
            logger.info("Firebase Admin initialised (project=%s)", creds.get("project_id"))
            return _app
        except Exception as e:
            logger.warning("Firebase init from explicit credentials failed: %s", e)

    # ADC / GOOGLE_APPLICATION_CREDENTIALS. ``initialize_app()`` alone "succeeds" even when
    # there are no credentials and no project, and then every send fails with "Project ID is
    # required". So only accept ADC when real credentials AND a project id resolve.
    try:
        import google.auth

        adc_creds, adc_project = google.auth.default()
        project = (
            (getattr(settings, "firebase_project_id", None) or "").strip()
            or (adc_project or "")
            or (os.environ.get("GOOGLE_CLOUD_PROJECT") or "").strip()
        )
        if not project:
            raise RuntimeError(
                "application default credentials found but no project id "
                "(set FIREBASE_PROJECT_ID)"
            )
        _app = firebase_admin.initialize_app(adc_creds, {"projectId": project})
        logger.info("Firebase Admin initialised from application default credentials (project=%s)", project)
        return _app
    except Exception as e:
        # Retry after a cool-down instead of caching the failure forever.
        _init_failed_at = time.monotonic()
        _warn_throttled(
            "firebase_not_configured",
            "Firebase Admin is NOT configured (%s): mobile push is disabled. Set "
            "FIREBASE_CREDENTIALS_JSON (or FIREBASE_PROJECT_ID / FIREBASE_CLIENT_EMAIL / "
            "FIREBASE_PRIVATE_KEY) on BOTH the backend and the worker service.",
            e,
        )
        return None


def tokens_for_user(db: Session, user_id: int) -> list[MobileDeviceToken]:
    return (
        db.query(MobileDeviceToken)
        .filter(MobileDeviceToken.user_id == user_id)
        .order_by(MobileDeviceToken.updated_at.desc())
        .all()
    )


def _sound_assets_for_kind(kind: Optional[str]) -> tuple[str, str, str]:
    """Return (android_channel_id, android_raw_name, ios_sound_file) for [kind].

    Must stay in sync with mobile ``NotificationSoundKind`` / bundled wav files.
    """
    key = (kind or "").strip().lower()
    if key in {"clock_in", "clock_out", "book_on", "book_off"}:
        return ("controlops_book_on_off_v2", "book_on_off", "book_on_off.wav")
    if key in {"missed_clock_in", "missed_clock_out", "missed_book_on", "missed_book_off"}:
        return ("controlops_missed_book_v2", "missed_book", "missed_book.wav")
    if key in {"shift_reminder", "rest_reminder", "patrol_reminder", "rest_remind"}:
        return ("controlops_rest_reminder_v2", "rest_reminder", "rest_reminder.wav")
    # New id: Android ignores sound changes on a channel that already exists.
    return ("controlops_ops_alert_v3", "alert", "alert.wav")


@dataclass
class SendOutcome:
    """Result of one send. ``reason`` explains a zero ``success`` for logs / retry logic."""

    success: int = 0
    tokens: int = 0
    # "ok" | "firebase_unavailable" | "no_tokens" | "send_failed"
    reason: str = "ok"

    @property
    def retryable(self) -> bool:
        return self.success == 0


# FCM error codes that mean *the token* is dead. INVALID_ARGUMENT is deliberately not in
# this set on its own: it is also what FCM returns for a malformed *message*, and treating
# that as a dead token used to delete every registered device of the recipient.
_DEAD_TOKEN_CODES = ("UNREGISTERED", "NOT_FOUND", "registration-token-not-registered")


def _is_dead_token_error(code: str, err: Any) -> bool:
    if any(x in code for x in _DEAD_TOKEN_CODES):
        return True
    if "INVALID_ARGUMENT" in code or "invalid-argument" in code:
        return "registration token" in str(err).lower()
    return False


def send_to_user_detailed(
    db: Session,
    user_id: int,
    *,
    title: str,
    body: str,
    data: Optional[dict[str, Any]] = None,
    sound: bool = True,
    tag: Optional[str] = None,
) -> SendOutcome:
    """Send a data+notification message to every registered token for this user.

    Never raises to callers.
    """
    if _ensure_app() is None:
        return SendOutcome(reason="firebase_unavailable")
    rows = tokens_for_user(db, user_id)
    tokens = [r.fcm_token for r in rows if r.fcm_token]
    if not tokens:
        logger.info("push skipped: no device tokens for user=%s", user_id)
        return SendOutcome(reason="no_tokens")

    try:
        from firebase_admin import messaging
    except ImportError:
        return SendOutcome(tokens=len(tokens), reason="firebase_unavailable")

    payload = {str(k): str(v) for k, v in (data or {}).items() if v is not None}
    payload.setdefault("title", title)
    payload.setdefault("body", body)

    # Pick channel + bundled sound from notification kind so Book-On, Missed, and
    # Rest Reminders stay distinct in background / terminated (OS plays FCM sound).
    kind = str(payload.get("type") or payload.get("kind") or "")
    android_channel, android_raw, ios_file = _sound_assets_for_kind(kind)
    android_sound = android_raw if sound else None
    ios_sound = ios_file if sound else None

    collapse = (tag or "").strip()[:64] or None
    apns_headers = {"apns-priority": "10", "apns-push-type": "alert"}
    if collapse:
        # Same event replaces an earlier banner instead of stacking a duplicate.
        apns_headers["apns-collapse-id"] = collapse

    message = messaging.MulticastMessage(
        notification=messaging.Notification(title=title, body=body),
        data=payload,
        tokens=tokens,
        android=messaging.AndroidConfig(
            priority="high",
            collapse_key=collapse,
            notification=messaging.AndroidNotification(
                channel_id=android_channel,
                sound=android_sound,
                default_sound=False,
                default_vibrate_timings=True,
                priority="high",
                visibility="public",
                tag=tag,
            ),
        ),
        apns=messaging.APNSConfig(
            headers=apns_headers,
            payload=messaging.APNSPayload(
                aps=messaging.Aps(
                    alert=messaging.ApsAlert(title=title, body=body),
                    sound=ios_sound,
                    badge=1,
                    content_available=True,
                )
            ),
        ),
    )

    try:
        response = messaging.send_each_for_multicast(message)
    except Exception as e:
        logger.warning("FCM multicast failed (user=%s kind=%s): %s", user_id, kind, e)
        return SendOutcome(tokens=len(tokens), reason="send_failed")

    # Drop dead tokens in-session only — never commit here. Callers (patrol sweep,
    # messaging, rota) own the surrounding transaction; committing mid-sweep previously
    # flushed half-applied reminder/miss state.
    for idx, send_resp in enumerate(response.responses):
        if send_resp.success:
            continue
        err = send_resp.exception
        code = getattr(getattr(err, "code", None), "name", None) or str(getattr(err, "code", "")) or str(err)
        dead = _is_dead_token_error(code, err)
        # Every failure is now visible; previously only dead tokens were acted on, silently.
        logger.warning(
            "FCM send failed user=%s kind=%s platform_token=%s code=%s dead_token=%s error=%s",
            user_id,
            kind,
            f"...{tokens[idx][-8:]}",
            code,
            dead,
            err,
        )
        if dead:
            db.query(MobileDeviceToken).filter(MobileDeviceToken.fcm_token == tokens[idx]).delete(
                synchronize_session=False
            )

    success = int(getattr(response, "success_count", 0) or 0)
    return SendOutcome(
        success=success,
        tokens=len(tokens),
        reason="ok" if success else "send_failed",
    )


def send_to_user(
    db: Session,
    user_id: int,
    *,
    title: str,
    body: str,
    data: Optional[dict[str, Any]] = None,
    sound: bool = True,
    tag: Optional[str] = None,
) -> int:
    """Back-compat wrapper: number of successful device sends. Never raises."""
    return send_to_user_detailed(
        db, user_id, title=title, body=body, data=data, sound=sound, tag=tag
    ).success


def build_push_payload(
    *,
    kind: str,
    notification_id: Optional[int],
    entity_type: Optional[str],
    entity_id: Optional[int],
    sound: bool,
    data: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "type": kind,
        "notification_id": notification_id,
        "entity_type": entity_type,
        "entity_id": entity_id,
        "screen": (
            "rota"
            if entity_type in {"rota", "assignment"}
            else ("tasks" if entity_type == "task" else entity_type)
        ),
        "sound": "1" if sound else "0",
    }
    if data:
        payload.update({k: v for k, v in data.items() if v is not None})
    return payload


def record_push_result(db: Session, notification_id: Optional[int], outcome: SendOutcome) -> None:
    """Persist delivery state on the inbox row (flush only — the caller commits)."""
    if not notification_id:
        return
    row = db.query(AppNotification).filter(AppNotification.id == notification_id).first()
    if row is None:
        return
    if outcome.tokens:
        # Only real FCM attempts count; "no token yet" is free to retry.
        row.push_attempts = int(getattr(row, "push_attempts", 0) or 0) + 1
    if outcome.success > 0 and getattr(row, "push_sent_at", None) is None:
        row.push_sent_at = datetime.now(timezone.utc)
    db.flush()


def notify_after_app_notification(
    db: Session,
    *,
    user_id: int,
    notification_id: Optional[int],
    kind: str,
    title: str,
    body: str,
    entity_type: Optional[str] = None,
    entity_id: Optional[int] = None,
    sound: bool = True,
    tag: Optional[str] = None,
    data: Optional[dict[str, Any]] = None,
) -> SendOutcome:
    payload = build_push_payload(
        kind=kind,
        notification_id=notification_id,
        entity_type=entity_type,
        entity_id=entity_id,
        sound=sound,
        data=data,
    )
    outcome = send_to_user_detailed(
        db,
        user_id,
        title=title,
        body=body or "",
        data=payload,
        sound=sound,
        tag=tag,
    )
    try:
        record_push_result(db, notification_id, outcome)
    except Exception:
        logger.exception("could not record push result notification=%s", notification_id)
    return outcome
