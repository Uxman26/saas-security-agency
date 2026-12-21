import asyncio
import logging
from datetime import date, timedelta
from typing import Any

from sqlalchemy.orm import Session

from app.services.timezone_service import today_in_zone as _today_in_zone
from app.database import SessionLocal
from app.models import Guard

logger = logging.getLogger("arq.worker")

def _track_job(job_name: str, fn):
    def wrapped() -> dict[str, Any]:
        from app.models import BackgroundJob
        from datetime import datetime, timezone

        db: Session = SessionLocal()
        row = BackgroundJob(job_name=job_name, queue="cron", status="running", started_at=datetime.now(timezone.utc), attempts=1)
        db.add(row)
        db.commit()
        db.refresh(row)
        try:
            result = fn()
            row.status = "completed"
            row.result_json = str(result)[:4000]
            row.finished_at = datetime.now(timezone.utc)
            db.commit()
            return result
        except Exception as e:
            row.status = "failed"
            row.error_message = str(e)[:1000]
            row.finished_at = datetime.now(timezone.utc)
            db.commit()
            raise
        finally:
            db.close()

    return wrapped


def _scheduled_maintenance_sync() -> dict[str, Any]:
    def run():
        db: Session = SessionLocal()
        try:
            today = _today_in_zone()
            soon = today + timedelta(days=30)
            q = (
                db.query(Guard)
                .filter(Guard.sia_expiry_date.isnot(None))
                .filter(Guard.sia_expiry_date <= soon)
            )
            due = q.count()
            logger.info("maintenance: guards with SIA expiry within 30 days: %s", due)

            from app.services import session_service

            purged = session_service.purge_expired(db)
            logger.info("maintenance: purged %s dead sessions", purged)
            try:
                from app.services import gdpr_service
                gdpr_service.purge_expired_logs(db)
            except Exception:
                logger.exception("retention purge failed")
            try:
                from app.services import lead_service
                n_purged = lead_service.purge_old_notifications(db)
                if n_purged:
                    logger.info("maintenance: purged %s read notifications", n_purged)
            except Exception:
                logger.exception("notification retention purge failed")
            try:
                from app.services import suspicious_activity_service
                suspicious_activity_service.scan_suspicious_activity(db)
            except Exception:
                logger.exception("suspicious scan failed")
            # Trial sync/reminders run on the hourly sweep_trials cron — do not
            # duplicate that work here (was causing double reminders / DB load).
            purged_jobs = 0
            try:
                from datetime import datetime, timezone, timedelta
                from app.models import BackgroundJob

                cutoff = datetime.now(timezone.utc) - timedelta(days=14)
                purged_jobs = (
                    db.query(BackgroundJob)
                    .filter(
                        BackgroundJob.status.in_(("completed", "failed")),
                        BackgroundJob.finished_at.isnot(None),
                        BackgroundJob.finished_at < cutoff,
                    )
                    .delete(synchronize_session=False)
                )
                if purged_jobs:
                    db.commit()
                    logger.info("maintenance: purged %s old background_job rows", purged_jobs)
            except Exception:
                logger.exception("background_job retention purge failed")
                db.rollback()
            return {
                "sia_expiry_due_count": due,
                "sessions_purged": purged,
                "background_jobs_purged": purged_jobs,
            }
        finally:
            db.close()

    return _track_job("scheduled_maintenance", run)()


async def scheduled_maintenance(ctx: dict[str, Any]) -> dict[str, Any]:
    return await asyncio.to_thread(_scheduled_maintenance_sync)


def _check_missed_patrols_sync() -> dict[str, Any]:
    def run():
        db: Session = SessionLocal()
        try:
            from app.services import patrol_service

            result = patrol_service.detect_missed_patrols(db)
            logger.info("missed patrols: %s", result)
            return result
        finally:
            db.close()

    return _track_job("check_missed_patrols", run)()


async def check_missed_patrols(ctx: dict[str, Any]) -> dict[str, Any]:
    return await asyncio.to_thread(_check_missed_patrols_sync)


def _sweep_lone_worker_sync() -> dict[str, Any]:
    def run():
        db: Session = SessionLocal()
        try:
            from app.services import lone_worker_service

            result = lone_worker_service.sweep(db)
            if any(result.values()):
                logger.info("lone worker sweep: %s", result)
            return result
        finally:
            db.close()

    return _track_job("sweep_lone_worker", run)()


async def sweep_lone_worker(ctx: dict[str, Any]) -> dict[str, Any]:
    return await asyncio.to_thread(_sweep_lone_worker_sync)


def _sweep_trials_sync() -> dict[str, Any]:
    def run():
        db: Session = SessionLocal()
        try:
            from app.services import trial_service
            expired = trial_service.sync_expired_trials(db)
            reminders = trial_service.send_trial_reminders(db)
            return {**expired, **reminders}
        finally:
            db.close()

    return _track_job("sweep_trials", run)()


async def sweep_trials(ctx: dict[str, Any]) -> dict[str, Any]:
    return await asyncio.to_thread(_sweep_trials_sync)


def _sweep_renewal_invoices_sync() -> dict[str, Any]:
    def run():
        db: Session = SessionLocal()
        try:
            from app.services import subscription_invoice_service as sub_inv

            created = sub_inv.ensure_renewal_invoices(db)
            notices = sub_inv.send_renewal_and_overdue_notices(db)
            return {"renewal_invoices_created": created, **notices}
        finally:
            db.close()

    return _track_job("sweep_renewal_invoices", run)()


async def sweep_renewal_invoices(ctx: dict[str, Any]) -> dict[str, Any]:
    return await asyncio.to_thread(_sweep_renewal_invoices_sync)


def _sweep_finance_recurring_sync() -> dict[str, Any]:
    def run():
        db: Session = SessionLocal()
        try:
            from app.services import accounting_service

            fixed = accounting_service.run_fixed_expenses(db)
            recurring = accounting_service.run_recurring_invoices(db)
            logger.info("finance recurring: fixed=%s recurring=%s", fixed, recurring)
            return {"fixed_expenses": fixed, "recurring_invoices": recurring}
        finally:
            db.close()

    return _track_job("sweep_finance_recurring", run)()


async def sweep_finance_recurring(ctx: dict[str, Any]) -> dict[str, Any]:
    return await asyncio.to_thread(_sweep_finance_recurring_sync)


def _sweep_overdue_invoices_sync() -> dict[str, Any]:
    def run():
        db: Session = SessionLocal()
        try:
            from app.services import invoice_service

            out = invoice_service.sweep_overdue_invoices(db)
            logger.info("overdue invoices: %s", out)
            return out
        finally:
            db.close()

    return _track_job("sweep_overdue_invoices", run)()


async def sweep_overdue_invoices(ctx: dict[str, Any]) -> dict[str, Any]:
    return await asyncio.to_thread(_sweep_overdue_invoices_sync)


def _snapshot_server_metrics_sync() -> dict[str, Any]:
    def run():
        db: Session = SessionLocal()
        try:
            from app.services import server_monitor_service

            result = server_monitor_service.snapshot_and_store(db)
            logger.info("server metric snapshot: %s", result)
            return result
        finally:
            db.close()

    return _track_job("snapshot_server_metrics", run)()


async def snapshot_server_metrics(ctx: dict[str, Any]) -> dict[str, Any]:
    return await asyncio.to_thread(_snapshot_server_metrics_sync)


def _sweep_shift_reminders_sync() -> dict[str, Any]:
    def run():
        db: Session = SessionLocal()
        try:
            from app.services import shift_reminder_service

            result = shift_reminder_service.sweep_shift_reminders(db)
            if result.get("sent"):
                logger.info("shift reminders: %s", result)
            return result
        finally:
            db.close()

    return _track_job("sweep_shift_reminders", run)()


async def sweep_shift_reminders(ctx: dict[str, Any]) -> dict[str, Any]:
    return await asyncio.to_thread(_sweep_shift_reminders_sync)


def _sweep_missed_attendance_sync() -> dict[str, Any]:
    def run():
        db: Session = SessionLocal()
        try:
            from app.services import missed_attendance_service

            result = missed_attendance_service.sweep_missed_attendance(db)
            if (
                result.get("missed_clock_in_sent")
                or result.get("missed_clock_out_sent")
                or result.get("push_retried")
            ):
                logger.info("missed attendance: %s", result)
            return result
        finally:
            db.close()

    return _track_job("sweep_missed_attendance", run)()


async def sweep_missed_attendance(ctx: dict[str, Any]) -> dict[str, Any]:
    return await asyncio.to_thread(_sweep_missed_attendance_sync)
