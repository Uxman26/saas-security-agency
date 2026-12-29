import json
from typing import Optional

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models import EmailLog
from app.services.company_service import get_company_by_user_id
from app.services import email_service
from app.services.email_trigger_settings import EMAIL_TRIGGERS, dump_triggers, parse_triggers
from app.services.module_service import is_module_enabled

DEFAULT_TEMPLATES = {
    "shift_reminder": "<p>Reminder: You have a shift on {date} at {site}. {shift}</p>",
    "rota_change": "<p>Your rota has been updated.</p><p>{message}</p><p>{date} · {site} · {shift}</p>",
    "invoice_sent": (
        "<p>Hi {client_name},</p>"
        "<p>Please find attached invoice <strong>{invoice_number}</strong> for <strong>{amount}</strong>, "
        "due on <strong>{due_date}</strong>.</p>"
        "<p>If you have any questions about this invoice, just reply to this email.</p>"
        "<p>Thank you for your business.<br>{company_name}</p>"
    ),
    "payment_reminder": (
        "<p>Hi {client_name},</p>"
        "<p>This is a friendly reminder that invoice <strong>{invoice_number}</strong> was due on "
        "<strong>{due_date}</strong> and <strong>{amount}</strong> is still outstanding. A copy of the invoice is attached.</p>"
        "<p>If you have already paid, please ignore this message. Otherwise we would be grateful if you could "
        "arrange payment as soon as possible.</p>"
        "<p>Thank you,<br>{company_name}</p>"
    ),
    "payment_receipt": "<p>Thank you for your payment. Your receipt for invoice #{invoice_id}, showing {amount} received, is attached.</p>",
    "custom_receipt": "<p>Thank you for your payment. Your receipt {receipt_number}, showing {amount} received, is attached.</p>",
    "custom_receipt_reminder": (
        "<p>Hi {client_name},</p>"
        "<p>This is a friendly reminder that <strong>{amount}</strong> is still outstanding on "
        "<strong>{receipt_number}</strong>{due_text}. A copy is attached.</p>"
        "<p>If you have already paid, please ignore this message.</p>"
        "<p>Thank you,<br>{company_name}</p>"
    ),
    "statement": (
        "<p>Hi {client_name},</p>"
        "<p>Please find attached your statement of account for {period}. "
        "The outstanding balance is <strong>{amount}</strong>.</p>"
        "<p>If you have any questions about this statement, just reply to this email.</p>"
        "<p>Thank you for your business.<br>{company_name}</p>"
    ),
    "remittance_advice": "<p>Please find attached our remittance advice confirming a payment of {amount}, reference {reference}.</p>",
    "appointment": "<p>Appointment reminder for {date} at {time}.</p>",
    "alert": "<p>{message}</p>",
}


def parse_templates(raw: str | None) -> dict[str, str]:
    base = dict(DEFAULT_TEMPLATES)
    if not raw:
        return base
    try:
        d = json.loads(raw)
        if isinstance(d, dict):
            base.update({k: str(v) for k, v in d.items()})
    except json.JSONDecodeError:
        pass
    return base


def get_email_config(db: Session, user_id: int) -> dict:
    company = get_company_by_user_id(db, user_id)
    configured = email_service.is_company_configured(company)
    # Only return what the tenant saved — no platform/env defaults in the form.
    return {
        "smtp_configured": configured,
        "mail_server": company.smtp_server or "",
        "mail_port": int(company.smtp_port or 587) if company.smtp_server else None,
        "mail_username": company.smtp_username or "",
        "password_set": bool(company.smtp_password),
        "mail_from": company.smtp_from or "",
        "mail_from_name": company.smtp_from_name or "",
        "mail_cc_email": company.smtp_cc_email or "",
        "imap_server": company.imap_server or "",
        "imap_port": int(company.imap_port) if company.imap_port else None,
        "imap_sent_folder": company.imap_sent_folder or "",
        "save_to_sent": company.smtp_save_to_sent is not False,
        "templates": parse_templates(company.email_templates_json),
        "enabled": is_module_enabled(company, "email"),
        "triggers": parse_triggers(company.email_triggers_json),
        "trigger_catalog": EMAIL_TRIGGERS,
    }


def update_email_config(db: Session, user_id: int, payload: dict) -> dict:
    company = get_company_by_user_id(db, user_id)
    if "templates" in payload and payload["templates"] is not None:
        company.email_templates_json = json.dumps(payload["templates"])
    if payload.get("triggers") is not None:
        company.email_triggers_json = dump_triggers(company.email_triggers_json, payload["triggers"])
    if "mail_server" in payload and payload["mail_server"] is not None:
        company.smtp_server = payload["mail_server"].strip() or None
    if "mail_port" in payload and payload["mail_port"] is not None:
        try:
            company.smtp_port = int(payload["mail_port"])
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="mail_port must be a number")
    if "mail_username" in payload and payload["mail_username"] is not None:
        company.smtp_username = payload["mail_username"].strip() or None
    if payload.get("mail_password"):
        company.smtp_password = payload["mail_password"]
    if "mail_from" in payload and payload["mail_from"] is not None:
        company.smtp_from = payload["mail_from"].strip() or None
    if "mail_from_name" in payload and payload["mail_from_name"] is not None:
        company.smtp_from_name = payload["mail_from_name"].strip() or None
    if "mail_cc_email" in payload and payload["mail_cc_email"] is not None:
        cc_email = payload["mail_cc_email"].strip()
        if cc_email and (cc_email.count("@") != 1 or any(c.isspace() for c in cc_email) or "." not in cc_email.split("@")[1]):
            raise HTTPException(status_code=400, detail="Enter a valid CC email address.")
        company.smtp_cc_email = cc_email or None
    if "imap_server" in payload and payload["imap_server"] is not None:
        host = payload["imap_server"].strip()
        if host and (any(c.isspace() for c in host) or "/" in host or "@" in host):
            raise HTTPException(status_code=400, detail="Enter a valid IMAP server host name, for example imap.example.com.")
        company.imap_server = host or None
    if "imap_port" in payload and payload["imap_port"] is not None:
        company.imap_port = int(payload["imap_port"]) or None
    if "imap_sent_folder" in payload and payload["imap_sent_folder"] is not None:
        company.imap_sent_folder = payload["imap_sent_folder"].strip() or None
    if payload.get("save_to_sent") is not None:
        company.smtp_save_to_sent = bool(payload["save_to_sent"])
    db.commit()
    db.refresh(company)
    return get_email_config(db, user_id)


def list_email_logs(db: Session, user_id: int, limit: int = 100) -> list[EmailLog]:
    company = get_company_by_user_id(db, user_id)
    return (
        db.query(EmailLog)
        .filter(EmailLog.company_id == company.id)
        .order_by(EmailLog.id.desc())
        .limit(limit)
        .all()
    )


def clear_email_logs(db: Session, user_id: int) -> int:
    company = get_company_by_user_id(db, user_id)
    deleted = (
        db.query(EmailLog)
        .filter(EmailLog.company_id == company.id)
        .delete(synchronize_session=False)
    )
    db.commit()
    return int(deleted or 0)


def send_tenant_email(
    db: Session,
    user_id: int,
    to_email: str,
    subject: str,
    body: str,
    template_key: Optional[str] = None,
    attachments: Optional[list[tuple[str, bytes]]] = None,
    inline_images: Optional[list[tuple[str, bytes]]] = None,
    cc: Optional[list[str]] = None,
    trigger: Optional[str] = None,
) -> EmailLog:
    company = get_company_by_user_id(db, user_id)
    if not is_module_enabled(company, "email"):
        raise HTTPException(status_code=403, detail="Email module is not enabled")
    if not email_service.is_company_configured(company):
        raise HTTPException(status_code=400, detail="SMTP not configured. Add your mail server settings first.")
    return email_service.send_and_log(
        db, company.id, to_email.strip(), subject, body, template_key, attachments, inline_images, cc, trigger
    )
