"""Single source of truth for "what time is it for this person?".

Nothing in the platform may assume a fixed region. A zone is always one of, in order:

1. the zone the requesting device reports (``X-Timezone`` header, an IANA name such as
   ``America/New_York``) — the user's actual, current timezone;
2. the signed-in user's saved account timezone (``users.timezone``);
3. the company's saved timezone (``companies.timezone``), or its administrator's;
4. UTC — a neutral, explicit last resort. It is never a particular region.

Background jobs have no request, so they resolve a *recipient's* zone with
:func:`zone_for_user` (their account timezone, then the company's) instead of the
request-scoped value.

The request value lives in a context variable set by ``TimezoneMiddleware`` so the many
service functions below the routers do not need a zone threaded through every signature.
It holds a small mutable holder (not the zone itself) because ``get_current_user`` is a
synchronous dependency: it runs in a worker thread whose context is a copy, so a rebinding
there would be lost, but mutating the shared holder is visible to the endpoint.
"""

from __future__ import annotations

from contextvars import ContextVar
from dataclasses import dataclass
from datetime import date, datetime
from typing import Optional
from zoneinfo import ZoneInfo

FALLBACK_ZONE_NAME = "UTC"
_MAX_NAME_LEN = 64


def valid_zone_name(raw: object) -> Optional[str]:
    """The IANA name if ``raw`` is a real timezone, else None. Never raises."""
    name = str(raw or "").strip()
    if not name or len(name) > _MAX_NAME_LEN or ".." in name or name.startswith("/"):
        return None
    try:
        ZoneInfo(name)
    except Exception:
        return None
    return name


def fallback_zone() -> ZoneInfo:
    return ZoneInfo(FALLBACK_ZONE_NAME)


@dataclass
class RequestTimezone:
    device: Optional[str] = None  # from the X-Timezone request header
    account: Optional[str] = None  # the authenticated user's saved timezone


_request_tz: ContextVar[Optional[RequestTimezone]] = ContextVar("request_timezone", default=None)


def begin_request(device_header: object) -> tuple[RequestTimezone, object]:
    holder = RequestTimezone(device=valid_zone_name(device_header))
    token = _request_tz.set(holder)
    return holder, token


def end_request(token: object) -> None:
    _request_tz.reset(token)  # type: ignore[arg-type]


def note_account_timezone(name: object) -> None:
    """Called once the user is authenticated, so requests without the header still use
    the account setting."""
    holder = _request_tz.get()
    if holder is not None:
        holder.account = valid_zone_name(name)


def request_zone_name() -> Optional[str]:
    holder = _request_tz.get()
    if holder is None:
        return None
    return holder.device or holder.account


def request_zone() -> Optional[ZoneInfo]:
    name = request_zone_name()
    return ZoneInfo(name) if name else None


def company_zone_name(company: object) -> Optional[str]:
    """The company's own saved zone, else its administrator's account zone."""
    if company is None:
        return None
    name = valid_zone_name(getattr(company, "timezone", None))
    if name:
        return name
    try:
        admin = getattr(company, "admin", None)
    except Exception:
        admin = None
    return valid_zone_name(getattr(admin, "timezone", None)) if admin is not None else None


def zone_for_company(company: object = None, *, use_request: bool = True) -> ZoneInfo:
    """Zone for a company-wide calculation (rota day boundaries, "today", reports)."""
    if use_request:
        name = request_zone_name()
        if name:
            return ZoneInfo(name)
    name = company_zone_name(company)
    return ZoneInfo(name) if name else fallback_zone()


def zone_for_user(user: object, company: object = None) -> ZoneInfo:
    """Zone for something addressed to a specific person (a notification, a reminder)."""
    name = valid_zone_name(getattr(user, "timezone", None))
    if name:
        return ZoneInfo(name)
    return zone_for_company(company, use_request=False)


def now_in_zone(company: object = None) -> datetime:
    return datetime.now(zone_for_company(company))


def today_in_zone(company: object = None) -> date:
    return now_in_zone(company).date()


def remember_user_timezone(db, user, name: object) -> Optional[str]:
    """Persist the device-reported zone on the account (and seed the company default).

    Returns the stored name, or None if ``name`` was not a valid IANA timezone.
    """
    valid = valid_zone_name(name)
    if not valid:
        return None
    changed = False
    if getattr(user, "timezone", None) != valid:
        user.timezone = valid
        changed = True
    company = getattr(user, "company", None)
    # The company default is only ever *seeded* from an administrator's device; it is
    # never overwritten by an ordinary member's.
    if company is not None and not getattr(company, "timezone", None) and _is_company_admin(user, company):
        company.timezone = valid
        changed = True
    if changed:
        db.commit()
        db.refresh(user)
    return valid


def _is_company_admin(user: object, company: object) -> bool:
    if getattr(company, "admin_id", None) == getattr(user, "id", None):
        return True
    return "admin" in str(getattr(user, "role", "") or "").lower()
