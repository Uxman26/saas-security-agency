"""Per-company on/off switches for each kind of email ControlOps sends.

Stored as JSON on ``companies.email_triggers_json`` ({key: bool}). A key that is
missing means "on", so new email types start enabled and existing tenants keep
today's behaviour until they turn something off.

Kept free of other app imports so email_service can use it without a cycle.
"""

import json
from typing import Any, Optional

# Order here is the order shown in Settings → Email → Triggers.
EMAIL_TRIGGERS: list[dict[str, str]] = [
    # Staff
    {
        "key": "shift_reminder",
        "label": "Shift reminders",
        "audience": "staff",
        "mode": "automatic",
        "description": "Email to staff when a shift is created for today or tomorrow, and the scheduled reminder before each shift starts.",
    },
    {
        "key": "rota_change",
        "label": "Rota changes",
        "audience": "staff",
        "mode": "automatic",
        "description": "Email to staff when a published rota adds, moves or removes their shifts.",
    },
    {
        "key": "lead_notifications",
        "label": "Lead notifications",
        "audience": "staff",
        "mode": "automatic",
        "description": "Email to team members about new leads, assignments, status changes, follow-ups and conversions.",
    },
    # Clients
    {
        "key": "invoice_sent",
        "label": "Invoice on marking Sent",
        "audience": "client",
        "mode": "automatic",
        "description": "Email the invoice to the client automatically when its status is changed to Sent.",
    },
    {
        "key": "payment_reminder",
        "label": "Overdue payment reminders",
        "audience": "client",
        "mode": "automatic",
        "description": "Every morning, invoices past their due date turn Overdue and the client is emailed one reminder with the invoice attached.",
    },
    {
        "key": "invoice_manual",
        "label": "Send invoice by email",
        "audience": "client",
        "mode": "manual",
        "description": "The Email / Send button on an invoice.",
    },
    {
        "key": "payment_reminder_manual",
        "label": "Send payment reminder",
        "audience": "client",
        "mode": "manual",
        "description": "The Send reminder button on an overdue invoice.",
    },
    {
        "key": "payment_receipt",
        "label": "Invoice payment receipts",
        "audience": "client",
        "mode": "manual",
        "description": "Emailing a receipt for a payment recorded against an invoice.",
    },
    {
        "key": "custom_receipt",
        "label": "Custom receipts",
        "audience": "client",
        "mode": "manual",
        "description": "Emailing a hand-made receipt from Client receipts.",
    },
    {
        "key": "custom_receipt_reminder",
        "label": "Custom receipt reminders",
        "audience": "client",
        "mode": "manual",
        "description": "The Send reminder button on a pending, part-paid or overdue custom receipt.",
    },
    {
        "key": "statement",
        "label": "Statements of account",
        "audience": "client",
        "mode": "manual",
        "description": "The Send to client button on a statement.",
    },
    # Suppliers
    {
        "key": "remittance_advice",
        "label": "Remittance advice",
        "audience": "supplier",
        "mode": "manual",
        "description": "Emailing remittance advice to a supplier when an expense is paid.",
    },
    # Internal
    {
        "key": "contract_expiry",
        "label": "Contract expiry alerts",
        "audience": "internal",
        "mode": "automatic",
        "description": "Email to the account admin when client contracts are due to end within 30 days.",
    },
    {
        "key": "lone_worker_escalation",
        "label": "Lone worker escalations",
        "audience": "internal",
        "mode": "automatic",
        "description": "Email to escalation contacts when a lone worker misses a check-in or raises an alarm. SMS and in-app alerts still go out when this is off.",
    },
]

TRIGGER_KEYS = {t["key"] for t in EMAIL_TRIGGERS}
_LABELS = {t["key"]: t["label"] for t in EMAIL_TRIGGERS}


def parse_triggers(raw: Optional[str]) -> dict[str, bool]:
    out = {k: True for k in TRIGGER_KEYS}
    if not raw:
        return out
    try:
        data = json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        return out
    if isinstance(data, dict):
        for k, v in data.items():
            if k in TRIGGER_KEYS:
                out[k] = bool(v)
    return out


def dump_triggers(current_raw: Optional[str], updates: dict[str, Any]) -> str:
    merged = parse_triggers(current_raw)
    for k, v in (updates or {}).items():
        if k in TRIGGER_KEYS:
            merged[k] = bool(v)
    return json.dumps(merged, sort_keys=True)


def is_trigger_enabled(company: Any, key: Optional[str]) -> bool:
    if not key or company is None:
        return True
    return parse_triggers(getattr(company, "email_triggers_json", None)).get(key, True)


def trigger_label(key: str) -> str:
    return _LABELS.get(key, key.replace("_", " ").capitalize())
