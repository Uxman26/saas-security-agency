"""Why a shift was marked "Others" on the rota.

The attendance status stays "cancelled" / "cancelled_paid", which is what payroll and
invoicing branch on; the reason only says what happened. To offer another reason, add it
here and to CANCEL_REASON_OPTS in frontend/lib/rota-shifts-types.ts.
"""
from typing import Any, Optional

from fastapi import HTTPException

CANCEL_REASONS = {
    "cancelled": "Cancelled",
    "fell_asleep": "Fell asleep",
    "late_arrival": "Late arrival",
}
# Also what a cancellation recorded before reasons existed means.
DEFAULT_CANCEL_REASON = "cancelled"
_PAID_SUFFIX = {"cancelled": "not paid", "cancelled_paid": "paid"}


def validated_cancel_reason(status: Any, raw: Any) -> Optional[str]:
    """The reason to store with ``status``: None unless it is one of the cancelled statuses."""
    if str(status or "") not in _PAID_SUFFIX:
        return None
    reason = str(raw or "").strip().lower() or DEFAULT_CANCEL_REASON
    if reason not in CANCEL_REASONS:
        raise HTTPException(status_code=400, detail="Invalid reason")
    return reason


def planner_cancel_reason(status: Any, raw: Any) -> Optional[str]:
    """As above for saved planner data, where an unknown reason must not block the save."""
    reason = str(raw or "").strip().lower()
    return validated_cancel_reason(status, reason if reason in CANCEL_REASONS else None)


def cancelled_label(status: Any, reason: Any) -> Optional[str]:
    """ "Fell asleep (not paid)" for a cancelled shift, None for every other status."""
    paid = _PAID_SUFFIX.get(str(status or "").strip().lower())
    if paid is None:
        return None
    name = CANCEL_REASONS.get(str(reason or "").strip().lower(), CANCEL_REASONS[DEFAULT_CANCEL_REASON])
    return f"{name} ({paid})"
