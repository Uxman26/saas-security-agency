import logging
import threading
from typing import Any, Optional

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.config import settings
from app.models import Company, EmailLog
from app.services.email_trigger_settings import is_trigger_enabled, trigger_label
from app.services.platform_smtp_service import _safe_smtp_error, get_smtp_config, send_with_config

logger = logging.getLogger(__name__)


def is_configured() -> bool:
    cfg = get_smtp_config()
    return bool(cfg.get("mail_username") and cfg.get("mail_password"))


def is_company_configured(company: Optional[Company]) -> bool:
    if not company:
        return False
    return bool(company.smtp_server and company.smtp_username and company.smtp_password)


def company_smtp_config(company: Company) -> dict[str, Any]:
    if not is_company_configured(company):
        raise HTTPException(status_code=400, detail="SMTP not configured. Add your mail server settings in Email settings.")
    return {
        "mail_server": company.smtp_server,
        "mail_port": int(company.smtp_port or 587),
        "mail_username": company.smtp_username,
        "mail_password": company.smtp_password,
        "mail_from": (company.smtp_from or company.smtp_username or company.email or settings.mail_from or "").strip(),
        "mail_from_name": (company.smtp_from_name or company.name or settings.mail_from_name or "").strip(),
        # After sending, the same message is filed in the mailbox's Sent folder over IMAP,
        # because SMTP alone never puts anything there.
        "save_to_sent": company.smtp_save_to_sent is not False,
        "imap_server": (company.imap_server or "").strip(),
        "imap_port": company.imap_port,
        "imap_sent_folder": (company.imap_sent_folder or "").strip(),
    }


def _send_with_config(
    cfg: dict[str, Any],
    to_email: str,
    subject: str,
    body: str,
    attachments: Optional[list[tuple[str, bytes]]] = None,
    inline_images: Optional[list[tuple[str, bytes]]] = None,
    cc: Optional[list[str]] = None,
) -> None:
    send_with_config(cfg, to_email, subject, body, attachments, inline_images, cc)


def send_email_async(to_email: str, subject: str, body: str) -> None:
    def _run():
        try:
            send_email(to_email, subject, body)
        except Exception as e:
            # str(HTTPException) is empty, which previously logged a bare
            # "failed:" with no cause. Log the detail and a traceback instead.
            reason = getattr(e, "detail", None) or str(e) or type(e).__name__
            logger.warning("Background email to %s failed: %s", to_email, reason, exc_info=True)

    threading.Thread(target=_run, daemon=True).start()


def send_email(
    to_email: str,
    subject: str,
    body: str,
    attachments: Optional[list[tuple[str, bytes]]] = None,
    inline_images: Optional[list[tuple[str, bytes]]] = None,
) -> bool:
    if not is_configured():
        raise HTTPException(
            status_code=400,
            detail={"code": "smtp_not_configured", "message": "Platform SMTP is not configured. Add host, username, and password in Super Admin → SMTP."},
        )
    if not to_email:
        raise HTTPException(status_code=400, detail="Recipient email is required")
    cfg = get_smtp_config()
    try:
        _send_with_config(cfg, to_email, subject, body, attachments, inline_images)
        return True
    except HTTPException:
        raise
    except Exception as e:
        logger.error("SMTP send to %s failed: %s", to_email, type(e).__name__, exc_info=True)
        _, code, message = _safe_smtp_error(e, host=cfg.get("mail_server"), port=cfg.get("mail_port"))
        raise HTTPException(status_code=400, detail={"code": code, "message": message})


def send_company_email(
    company: Company,
    to_email: str,
    subject: str,
    body: str,
    attachments: Optional[list[tuple[str, bytes]]] = None,
    inline_images: Optional[list[tuple[str, bytes]]] = None,
    cc: Optional[list[str]] = None,
) -> bool:
    if not to_email:
        raise HTTPException(status_code=400, detail="Recipient email is required")
    cfg = company_smtp_config(company)
    try:
        _send_with_config(cfg, to_email, subject, body, attachments, inline_images, cc)
        return True
    except HTTPException:
        raise
    except Exception as e:
        logger.error("SMTP send to %s failed: %s", to_email, type(e).__name__, exc_info=True)
        _, code, message = _safe_smtp_error(e, host=cfg.get("mail_server"), port=cfg.get("mail_port"))
        raise HTTPException(status_code=400, detail={"code": code, "message": message})


# Emails the company is copied on, at the address set in Settings → Email.
COMPANY_CC_TEMPLATES = frozenset({"invoice_sent", "payment_reminder"})


def with_company_cc(
    company: Company, to_email: str, cc: Optional[list[str]], template_key: Optional[str]
) -> Optional[list[str]]:
    """Add the company's own CC address to an invoice email, once and never as the recipient."""
    own = (getattr(company, "smtp_cc_email", None) or "").strip()
    if not own or template_key not in COMPANY_CC_TEMPLATES:
        return cc
    current = [c for c in (cc or []) if c and c.strip()]
    taken = {c.strip().lower() for c in current} | {(to_email or "").strip().lower()}
    if own.lower() in taken:
        return current or cc
    return current + [own]


def send_and_log(
    db: Session,
    company_id: int,
    to_email: str,
    subject: str,
    body: str,
    template_key: Optional[str] = None,
    attachments: Optional[list[tuple[str, bytes]]] = None,
    inline_images: Optional[list[tuple[str, bytes]]] = None,
    cc: Optional[list[str]] = None,
    trigger: Optional[str] = None,
) -> EmailLog:
    company = db.query(Company).filter(Company.id == company_id).first()
    if not company:
        raise HTTPException(status_code=404, detail="Company not found")
    cc = with_company_cc(company, to_email, cc, template_key)
    if not is_trigger_enabled(company, trigger):
        # Raised before the log row is written. Automatic senders swallow this;
        # a person who clicked Send sees the reason.
        raise HTTPException(
            status_code=409,
            detail=f"{trigger_label(trigger)} emails are turned off in Settings → Email → Triggers.",
        )
    log = EmailLog(
        company_id=company_id,
        recipient=to_email + (f" (cc: {', '.join(cc)})" if cc else ""),
        subject=subject,
        template_key=template_key,
        status="pending",
    )
    db.add(log)
    db.flush()
    try:
        send_company_email(company, to_email, subject, body, attachments, inline_images, cc)
        log.status = "sent"
    except HTTPException as e:
        log.status = "failed"
        db.commit()
        raise e
    db.commit()
    db.refresh(log)
    return log
