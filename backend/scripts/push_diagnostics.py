"""Diagnose mobile push (FCM / APNs) on the machine it runs on.

Run it INSIDE the worker container, because that is where the missed Clock-In/Out sweep
sends from:

    docker compose exec worker python scripts/push_diagnostics.py
    docker compose exec worker python scripts/push_diagnostics.py --email staff@x.com
    docker compose exec worker python scripts/push_diagnostics.py --email staff@x.com --send

With no flags it reports whether Firebase Admin initialises, how many device tokens exist
per platform, and how many missed Clock-In/Out pushes are still undelivered.
--email   also lists that user's tokens and last missed notifications, and DRY-RUNS an
          FCM send to every token (validates credentials + token without delivering).
--send    additionally delivers a real "Missed Clock-In" test push to that user's devices
          (same channel / sound / APNs payload as the real alert). Ask them to try it with
          the app in the foreground, background, and swiped away.
"""

import argparse
import os
import sys
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.database import SessionLocal  # noqa: E402
from app.models import AppNotification, MobileDeviceToken, User  # noqa: E402
from app.services import fcm_push_service  # noqa: E402


def _ok(msg):
    print(f"  [OK]   {msg}")


def _bad(msg):
    print(f"  [FAIL] {msg}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--email")
    ap.add_argument("--send", action="store_true", help="deliver a real test push (needs --email)")
    args = ap.parse_args()

    problems = 0
    print("1. Firebase Admin")
    if fcm_push_service.firebase_ready():
        app = fcm_push_service._ensure_app()
        _ok(f"initialised (project_id={getattr(app, 'project_id', '?')})")
    else:
        _bad(
            "NOT initialised — no push can be sent from this process. Set FIREBASE_CREDENTIALS_JSON "
            "(or FIREBASE_PROJECT_ID/CLIENT_EMAIL/PRIVATE_KEY) and, if it is a file path, make sure "
            "the file exists inside THIS container."
        )
        return 1

    db = SessionLocal()
    try:
        print("2. Registered device tokens")
        rows = db.query(MobileDeviceToken).all()
        by_platform: dict[str, int] = {}
        for r in rows:
            by_platform[r.platform or "?"] = by_platform.get(r.platform or "?", 0) + 1
        if rows:
            _ok(f"{len(rows)} token(s): {by_platform}")
        else:
            _bad("no device tokens registered — users must open the app (signed in) once")
            problems += 1

        print("3. Undelivered missed Clock-In/Out pushes (last 6h)")
        since = datetime.now(timezone.utc) - timedelta(hours=6)
        pending = (
            db.query(AppNotification)
            .filter(
                AppNotification.kind.in_(("missed_clock_in", "missed_clock_out")),
                AppNotification.push_sent_at == None,  # noqa: E711
                AppNotification.created_at >= since,
            )
            .count()
        )
        (_ok if pending == 0 else _bad)(f"{pending} pending (retried every minute by the worker)")

        if not args.email:
            return 1 if problems else 0

        print(f"4. User {args.email}")
        user = db.query(User).filter(User.email == args.email.strip()).first()
        if not user:
            _bad("user not found")
            return 1
        _ok(f"id={user.id} role={user.role}")
        tokens = fcm_push_service.tokens_for_user(db, user.id)
        if not tokens:
            _bad("this user has NO device token — the app never registered one (permission denied, "
                 "no network at login, or signed in on a build without Firebase)")
            return 1
        for t in tokens:
            print(f"      token ...{t.fcm_token[-8:]} platform={t.platform} device={t.device_id} updated={t.updated_at}")

        recent = (
            db.query(AppNotification)
            .filter(
                AppNotification.user_id == user.id,
                AppNotification.kind.in_(("missed_clock_in", "missed_clock_out")),
            )
            .order_by(AppNotification.id.desc())
            .limit(5)
            .all()
        )
        for n in recent:
            print(f"      notif #{n.id} {n.kind} created={n.created_at} push_sent_at={n.push_sent_at} attempts={n.push_attempts}")

        print("5. FCM dry-run per token (validates credentials + token, delivers nothing)")
        from firebase_admin import messaging

        for t in tokens:
            try:
                messaging.send(
                    messaging.Message(token=t.fcm_token, notification=messaging.Notification(title="dry", body="run")),
                    dry_run=True,
                )
                _ok(f"{t.platform} token ...{t.fcm_token[-8:]} accepted by FCM")
            except Exception as e:  # noqa: BLE001
                problems += 1
                _bad(f"{t.platform} token ...{t.fcm_token[-8:]}: {type(e).__name__}: {e}")

        if args.send:
            print("6. Real test push")
            outcome = fcm_push_service.send_to_user_detailed(
                db,
                user.id,
                title="Missed Clock-In (test)",
                body="Push diagnostics test — if you can read this, push works.",
                data={"type": "missed_clock_in", "screen": "rota", "sound": "1"},
                sound=True,
                tag="push-diagnostics",
            )
            db.commit()
            (_ok if outcome.success else _bad)(
                f"sent to {outcome.success}/{outcome.tokens} device(s) ({outcome.reason}); "
                "see 'FCM send failed' lines above for the error code"
            )
            problems += 0 if outcome.success else 1
        return 1 if problems else 0
    finally:
        db.close()


if __name__ == "__main__":
    sys.exit(main())
