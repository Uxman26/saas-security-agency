import logging
import threading
import time

from sqlalchemy.orm import Session
from sqlalchemy import func
from fastapi import HTTPException
from app.html_safe import esc
from app.models import User, Company, Guard, UserCompanyMembership
from app.schemas import UserCreate
from app.auth import (
    get_password_hash,
    create_access_token,
    SUPER_ADMIN_ROLE,
    create_password_reset_token,
    verify_password_reset_token,
    create_email_verification_token,
    verify_email_verification_token,
    requires_email_verification,
    AUTH_PROVIDER_LOCAL,
    OAUTH_AUTH_PROVIDERS,
)
from datetime import datetime, timedelta, timezone
from app.config import settings
from app.services.role_service import ensure_roles_for_company, get_role_by_slug
from app.services.receipt_service import company_login_blocked, create_receipt_for_signup, latest_pending_receipt
from app.plan_config import normalize_tier
from app.services import email_service
from app.services.module_service import modules_from_plan, dump_modules, is_module_enabled


MOBILE_APP_DENIED = {
    "code": "mobile_app_not_included",
    "message": "The mobile application is not included in your organisation's current package. Please contact your administrator or upgrade your subscription to enable mobile access.",
}

log = logging.getLogger("controlops.auth")


def _looks_like_phone_identifier(value: str) -> bool:
    raw = (value or "").strip()
    if not raw or "@" in raw:
        return False
    digits = "".join(ch for ch in raw if ch.isdigit())
    return len(digits) >= 7


def _find_user_by_phone(db: Session, phone_raw: str, company_login_id: str | None) -> User | None:
    """Resolve staff phone → Guard → User within the login company."""
    from app.services.company_login_id_service import normalize_login_id, resolve_login_company
    from app.services.guard_service import _normalize_phone

    phone = _normalize_phone(phone_raw)
    if len(phone) < 7:
        return None
    public_company_id = normalize_login_id(company_login_id)
    if not public_company_id:
        return None
    try:
        company, _is_platform = resolve_login_company(db, public_company_id)
    except Exception:
        return None
    if company is None:
        return None

    match_ids: list[int] = []
    for guard in db.query(Guard).filter(Guard.company_id == company.id).all():
        if _normalize_phone(getattr(guard, "phone", None)) == phone or _normalize_phone(
            getattr(guard, "work_phone", None)
        ) == phone:
            match_ids.append(guard.id)
    if not match_ids:
        return None

    membership = (
        db.query(UserCompanyMembership)
        .filter(
            UserCompanyMembership.company_id == company.id,
            UserCompanyMembership.guard_id.in_(match_ids),
            UserCompanyMembership.is_active.is_(True),
        )
        .first()
    )
    if membership is not None:
        return db.query(User).filter(User.id == membership.user_id).first()

    return (
        db.query(User)
        .filter(User.guard_id.in_(match_ids), User.company_id == company.id)
        .first()
    )


def _resolve_login_user(db: Session, identifier: str, company_id: str | None) -> User | None:
    from app.services.phone_login import phone_from_login_email

    raw = (identifier or "").strip()
    if not raw:
        return None
    # UserLogin turns a typed mobile number into its phone-login address. Try that
    # account first, then fall back to the staff member whose phone matches.
    phone = phone_from_login_email(raw)
    if phone is None and _looks_like_phone_identifier(raw):
        phone = raw
    if "@" in raw:
        user = db.query(User).filter(func.lower(User.email) == raw.lower()).first()
        if user is not None or phone is None:
            return user
    return _find_user_by_phone(db, phone, company_id)


def _assert_mobile_app_entitled(
    db: Session,
    user: User,
    client_source: str | None,
    ip_address: str | None,
    user_agent: str | None,
) -> None:
    if (client_source or "").strip().lower() != "mobile":
        return
    if getattr(user, "role", None) == SUPER_ADMIN_ROLE or not user.company_id:
        return
    import logging

    from app.services import login_log_service

    log = logging.getLogger("controlops.auth.mobile")
    co = db.query(Company).filter(Company.id == user.company_id).first()
    if not co:
        return
    from app.plan_config import feature_enabled

    entitled = is_module_enabled(co, "mobile_apps") and feature_enabled(co.subscription_tier, "mobile_apps")
    if entitled:
        log.info(
            "mobile_login_entitled user_id=%s company_id=%s tier=%s",
            user.id,
            user.company_id,
            co.subscription_tier,
        )
        return
    log.warning(
        "mobile_login_denied user_id=%s company_id=%s tier=%s role=%s",
        user.id,
        user.company_id,
        co.subscription_tier,
        getattr(user, "role", None),
    )
    login_log_service.log_login(db, email=user.email, status="failed", user=user, ip_address=ip_address, user_agent=user_agent)
    raise HTTPException(status_code=403, detail=MOBILE_APP_DENIED)


VERIFICATION_RESEND_COOLDOWN_SECONDS = 60
_verification_cooldown_local: dict[str, float] = {}
_verification_cooldown_lock = threading.Lock()


def claim_verification_cooldown(email: str) -> int:
    """Reserve the next verification send for this address.

    Returns 0 when the caller may send now (and starts a fresh 60s window), otherwise
    the seconds left. Keyed by the address, not the user, so the resend endpoint
    behaves the same whether or not an account exists. Redis keeps the window shared
    across workers; the in-process map is a fallback when Redis is unreachable.
    """
    key = (email or "").strip().lower()
    if not key:
        return 0
    ttl = VERIFICATION_RESEND_COOLDOWN_SECONDS
    try:
        from redis import Redis

        client = Redis.from_url(settings.redis_url, socket_timeout=1, socket_connect_timeout=1)
        rkey = f"verify_email_cooldown:{key}"
        if client.set(rkey, "1", nx=True, ex=ttl):
            return 0
        remaining = int(client.ttl(rkey) or 0)
        return remaining if remaining > 0 else ttl
    except Exception:
        pass
    now = time.monotonic()
    with _verification_cooldown_lock:
        until = _verification_cooldown_local.get(key, 0.0)
        if until > now:
            return max(1, int(until - now + 0.999))
        _verification_cooldown_local[key] = now + ttl
        if len(_verification_cooldown_local) > 10_000:
            for k, v in list(_verification_cooldown_local.items()):
                if v <= now:
                    _verification_cooldown_local.pop(k, None)
    return 0


def payment_step_for(db: Session, user: User) -> tuple[str, str] | None:
    """(receipt_ref, billing_cycle) while the tenant has no payment method on file.

    Covers a never-paid tenant and one on the card-free signup trial: both are sent to
    checkout, and for the trial Stripe only saves the card until the trial ends.
    """
    if not user.company_id:
        return None
    company = db.query(Company).filter(Company.id == user.company_id).first()
    if not company:
        return None
    status = (company.subscription_status or "pending").lower()
    if status == "trialing":
        if company.stripe_subscription_id:
            return None
    elif status != "pending":
        return None
    pending = latest_pending_receipt(db, company.id)
    if not pending:
        return None
    return pending.ref_id, (pending.billing_cycle or "monthly")


def send_verification_email(user: User) -> None:
    if not requires_email_verification(user):
        return
    if not email_service.is_configured():
        raise HTTPException(
            status_code=503,
            detail={
                "code": "smtp_not_configured",
                "message": "Platform SMTP is not configured. Configure it in Super Admin → SMTP email before new tenants can verify.",
            },
        )
    token = create_email_verification_token(user.id)
    from urllib.parse import urlencode
    from app.database import SessionLocal
    from app.services.platform_mail_service import send_template_email

    db = SessionLocal()
    try:
        # Carry the payment step in the link so verifying from the inbox (often a new
        # tab without the signup URL) still continues straight to payment.
        params = {"token": token}
        step = payment_step_for(db, user)
        if step:
            params["ref"], params["cycle"] = step
        link = f"{settings.frontend_url.rstrip('/')}/verify-email?{urlencode(params)}"
        sent = send_template_email(
            db,
            key="account_verification",
            to_email=user.email,
            variables={
                "full_name": user.full_name or user.email,
                "email": user.email,
                "verify_url": link,
                "company_name": "",
            },
            company_id=user.company_id,
            user_id=user.id,
            fallback_subject="Verify your email",
            fallback_body=f"Hi {user.full_name},\n\nVerify your email: {link}",
        )
        if not sent:
            # Synchronous fallback so delivery failures are visible in logs / callers.
            body = (
                f"<p>Hi {esc(user.full_name)},</p>"
                f"<p>Please verify your email address to activate your ControlOps account.</p>"
                f'<p><a href="{link}">Verify email</a></p>'
                f"<p>This link expires in 24 hours. If you did not create an account, you can ignore this email.</p>"
            )
            email_service.send_email(user.email, "Verify your email", body)
            log.info("verification_email_sent_fallback user_id=%s email=%s", user.id, user.email)
        else:
            log.info("verification_email_sent user_id=%s email=%s", user.id, user.email)
    finally:
        db.close()


def send_welcome_email(user: User, company_name: str = "") -> None:
    from app.database import SessionLocal
    from app.services.platform_mail_service import send_template_email
    from app.services.company_login_id_service import PLATFORM_LOGIN_ID, ensure_company_login_id

    login_url = f"{settings.frontend_url.rstrip('/')}/login"
    db = SessionLocal()
    try:
        company_login_id = PLATFORM_LOGIN_ID
        resolved_name = company_name or ""
        if user.company_id:
            company = db.query(Company).filter(Company.id == user.company_id).first()
            if company:
                company_login_id = ensure_company_login_id(db, company)
                resolved_name = resolved_name or company.name or ""
                db.commit()
        send_template_email(
            db,
            key="welcome_onboarding",
            to_email=user.email,
            variables={
                "full_name": user.full_name or user.email,
                "email": user.email,
                "company_name": resolved_name,
                "company_login_id": company_login_id,
                "login_url": login_url,
            },
            company_id=user.company_id,
            user_id=user.id,
            fallback_subject="Welcome to ControlOps",
            fallback_body=(
                f"Hi {user.full_name or user.email},\n\n"
                f"Welcome to ControlOps. Your company {resolved_name} is ready.\n\n"
                f"Your Company ID is {company_login_id}. Sign in at {login_url} with this "
                f"Company ID, your email, and your password.\n"
            ),
        )
    finally:
        db.close()


def verify_email_with_token(db: Session, token: str) -> dict:
    """Mark the address verified and say which step comes next.

    Idempotent: re-opening the link after verifying still returns the next step, so
    the tenant is never stranded on the verify page.
    """
    user_id = verify_email_verification_token(token)
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=400, detail="Invalid or expired verification link")
    first_verification = not bool(user.email_verified)
    if (getattr(user, "auth_provider", None) or AUTH_PROVIDER_LOCAL) not in OAUTH_AUTH_PROVIDERS:
        user.email_verified = True
        db.commit()
        db.refresh(user)

    company_login_id = None
    company = db.query(Company).filter(Company.id == user.company_id).first() if user.company_id else None
    if company:
        from app.services.company_login_id_service import ensure_company_login_id

        company_login_id = ensure_company_login_id(db, company)
        db.commit()
    if first_verification:
        # Signups that need verification never got the welcome email (it carries the
        # Company ID they sign in with), so send it the moment the address is confirmed.
        try:
            send_welcome_email(user, company.name if company else "")
        except Exception as e:
            log.warning("welcome_email_failed_after_verify user_id=%s reason=%s", user.id, e)

    id_note = (
        f" Your Company ID is {company_login_id} — you'll need it with your email and "
        "password to sign in. We've also emailed it to you."
        if company_login_id
        else ""
    )
    step = payment_step_for(db, user)
    if step:
        return {
            "message": f"Email verified.{id_note} Next, add your payment details to activate your account.",
            "next_step": "payment",
            "receipt_ref": step[0],
            "billing_cycle": step[1],
            "company_login_id": company_login_id,
        }
    return {
        "message": f"Email verified.{id_note} You can sign in now.",
        "next_step": "login",
        "company_login_id": company_login_id,
    }


def resend_verification_email(db: Session, email: str) -> None:
    wait = claim_verification_cooldown(email)
    if wait:
        raise HTTPException(
            status_code=429,
            detail={
                "code": "verification_cooldown",
                "message": f"Please wait {wait} seconds before requesting another verification email.",
                "retry_after_seconds": wait,
            },
            headers={"Retry-After": str(wait)},
        )
    user = db.query(User).filter(func.lower(User.email) == email.lower().strip()).first()
    if not user or not user.is_active or not requires_email_verification(user):
        return
    send_verification_email(user)

def create_user_and_company(db: Session, user_data: UserCreate) -> User:
    from app.services.email_uniqueness import DUPLICATE_EMAIL_MESSAGE, find_user_by_email, normalize_email

    email = normalize_email(user_data.email)
    existing = find_user_by_email(db, email)
    if existing:
        if requires_email_verification(existing):
            sent = False
            # Re-submitting the form must not bypass the resend cooldown.
            if claim_verification_cooldown(email):
                sent = True
            elif email_service.is_configured():
                try:
                    send_verification_email(existing)
                    sent = True
                except Exception as e:
                    reason = getattr(e, "detail", None) or str(e) or type(e).__name__
                    log.error(
                        "verification_email_failed existing_user_id=%s email=%s reason=%s",
                        existing.id,
                        existing.email,
                        reason,
                        exc_info=True,
                    )
            receipt_ref = None
            if existing.company_id:
                pending = latest_pending_receipt(db, existing.company_id)
                receipt_ref = pending.ref_id if pending else None
            raise HTTPException(
                status_code=403,
                detail={
                    "code": "email_verification_required",
                    "message": (
                        "Account exists but email is not verified. A new verification link has been sent."
                        if sent
                        else "Account exists but email is not verified. Verification email could not be sent — check Super Admin SMTP settings or try Resend."
                    ),
                    "email": existing.email,
                    "receipt_ref": receipt_ref,
                },
            )
        raise HTTPException(status_code=400, detail=DUPLICATE_EMAIL_MESSAGE)
    is_super = bool(getattr(settings, "super_admin_email", "")) and email == getattr(settings, "super_admin_email", "").lower()
    hashed_password = get_password_hash(user_data.password)
    user = User(
        email=email,
        password_hash=hashed_password,
        full_name=user_data.full_name,
        role=SUPER_ADMIN_ROLE if is_super else "admin",
        auth_provider=AUTH_PROVIDER_LOCAL,
        email_verified=is_super,
    )
    db.add(user)
    db.flush()
    if not is_super:
        # tier = user_data.subscription_tier if user_data.subscription_tier and user_data.subscription_tier in TIERS else "basic"
        tier = normalize_tier(user_data.subscription_tier)
        company = Company(
            name=user_data.company_name,
            admin_id=user.id,
            subscription_tier=tier,
            subscription_status="pending",
            enabled_modules_json=dump_modules(modules_from_plan(tier)),
        )
        db.add(company)
        db.flush()
        from app.services.company_login_id_service import ensure_company_login_id

        ensure_company_login_id(db, company)
        user.company_id = company.id
        ensure_roles_for_company(db, company.id)
        db.flush()
        ar = get_role_by_slug(db, company.id, "admin")
        if ar:
            user.role_id = ar.id
        user.role = "admin"
        receipt = create_receipt_for_signup(db, company, user, tier)
        if user_data.billing_cycle:
            receipt.billing_cycle = user_data.billing_cycle
    db.commit()
    db.refresh(user)
    if requires_email_verification(user):
        if email_service.is_configured():
            try:
                # Starts the 60s window so "Resend" can't fire right after signup.
                claim_verification_cooldown(user.email)
                send_verification_email(user)
            except Exception as e:
                # Do not auto-verify when SMTP is configured but delivery fails —
                # that previously left new tenants without a usable verification email.
                reason = getattr(e, "detail", None) or str(e) or type(e).__name__
                log.error(
                    "verification_email_failed user_id=%s email=%s reason=%s",
                    user.id,
                    user.email,
                    reason,
                    exc_info=True,
                )
        else:
            log.warning(
                "smtp_not_configured auto_verifying_signup user_id=%s email=%s",
                user.id,
                user.email,
            )
            user.email_verified = True
            db.commit()
            db.refresh(user)
            try:
                send_welcome_email(user, user_data.company_name or "")
            except Exception as e:
                log.warning("welcome_email_failed user_id=%s reason=%s", user.id, e)
    else:
        try:
            send_welcome_email(user, user_data.company_name if hasattr(user_data, "company_name") else "")
        except Exception as e:
            log.warning("welcome_email_failed user_id=%s reason=%s", user.id, e)
    return user


def start_signup_trial(db: Session, user: User) -> dict:
    """Put a brand-new tenant straight onto their free trial.

    Self-serve signup has no card yet, so `require_card` is skipped here — it still
    governs trials granted from the admin console. The trial length is whatever the
    super admin configured for the chosen package, falling back to the platform
    default. Failure is never fatal: the tenant keeps the pending receipt and can pay
    as before.
    """
    from app.services import trial_service

    if not user.company_id:
        return {"started": False, "reason": "Company signup required"}
    company = db.query(Company).filter(Company.id == user.company_id).first()
    if not company:
        return {"started": False, "reason": "Company not found"}
    cfg = trial_service.get_trial_config(db)
    if not cfg.get("enabled", True):
        return {"started": False, "reason": "Trials are disabled on this platform"}
    ok, reason = trial_service.is_eligible_for_trial(db, company, skip_card=True)
    if not ok:
        return {"started": False, "reason": reason}
    try:
        out = trial_service.start_trial(
            db,
            company.id,
            actor=None,
            source="signup",
            skip_card=True,
            user_id=user.id,
        )
    except HTTPException as e:
        return {"started": False, "reason": str(e.detail)}
    return {"started": True, "days": out.get("duration_days"), "ends_at": out.get("ends_at")}


def signup_with_receipt(db: Session, user_data: UserCreate):
    from app.models import SubscriptionReceipt
    user = create_user_and_company(db, user_data)
    if not user.company_id:
        raise HTTPException(status_code=400, detail="Company signup required")
    r = (
        db.query(SubscriptionReceipt)
        .filter(SubscriptionReceipt.user_id == user.id)
        .order_by(SubscriptionReceipt.id.desc())
        .first()
    )
    if not r:
        raise HTTPException(status_code=500, detail="Receipt not created")
    trial = {"started": False, "reason": "Trial not requested"}
    if user_data.start_trial is not False:
        trial = start_signup_trial(db, user)
    return user, r, requires_email_verification(user), trial

def _fail_login(
    db: Session,
    *,
    email: str,
    user: User | None,
    ip_address: str | None,
    user_agent: str | None,
    detail: str,
    record_password_failure: bool = False,
) -> None:
    from app.services import login_guard_service, login_log_service

    login_log_service.log_login(
        db, email=email, status="failed", ip_address=ip_address, user_agent=user_agent, user=user
    )
    try:
        from app.services.admin_platform_ext_service import record_security_event

        record_security_event(
            db,
            event_type="login.failed",
            message=f"Failed login for {email}",
            severity="warning",
            company_id=user.company_id if user else None,
            user_id=user.id if user else None,
            ip_address=ip_address,
            user_agent=user_agent,
        )
    except Exception:
        pass
    if record_password_failure and user:
        login_guard_service.record_failed_password_attempt(db, user)
    raise HTTPException(status_code=401, detail=detail)


def bind_user_to_login_company(db: Session, user: User, company_login_id: str) -> int | None:
    """Pin the user to the tenant identified by the public Company ID.

    Returns the internal companies.id, or None for platform administrators.
    """
    from app.services import membership_service
    from app.services.company_login_id_service import (
        LOGIN_FAILED_DETAIL,
        ensure_company_login_id,
        resolve_login_company,
    )

    company, is_platform = resolve_login_company(db, company_login_id)
    if is_platform:
        if getattr(user, "role", None) != SUPER_ADMIN_ROLE:
            raise HTTPException(status_code=401, detail=LOGIN_FAILED_DETAIL)
        return None
    if company is None or getattr(user, "role", None) == SUPER_ADMIN_ROLE:
        raise HTTPException(status_code=401, detail=LOGIN_FAILED_DETAIL)
    ensure_company_login_id(db, company)
    if not membership_service.belongs_to_company(db, user, company.id):
        raise HTTPException(status_code=401, detail=LOGIN_FAILED_DETAIL)
    from app.models import Role

    membership = membership_service.get_membership(db, user.id, company.id)
    if membership is None and user.company_id == company.id:
        role = db.query(Role).filter(Role.id == user.role_id).first() if user.role_id else None
        if role:
            membership = membership_service.upsert_membership(
                db,
                user=user,
                company_id=company.id,
                role=role,
                guard_id=user.guard_id,
                client_id=user.client_id,
                make_active_context=True,
            )
    if membership is not None:
        role = db.query(Role).filter(Role.id == membership.role_id).first() if membership.role_id else None
        membership_service.apply_membership_to_user(user, membership, role)
    else:
        user.company_id = company.id
    return company.id


def issue_access_session(
    db: Session,
    user: User,
    *,
    remember_me: bool,
    ip_address: str | None,
    user_agent: str | None,
    company_id: int | None,
) -> dict:
    from app.services import session_service

    if remember_me:
        access_token_expires = timedelta(days=settings.remember_me_expire_days)
    else:
        access_token_expires = timedelta(minutes=settings.access_token_expire_minutes)
    from app.middleware.client_source import get_client_source

    jti = session_service.new_jti()
    session_service.create_session(
        db,
        user.id,
        jti,
        expires_at=datetime.now(timezone.utc) + access_token_expires,
        remember_me=remember_me,
        ip_address=ip_address,
        user_agent=user_agent,
        company_id=company_id,
        client_source=get_client_source(),
    )
    token_data = {"sub": user.id, "jti": jti}
    if company_id is not None:
        token_data["cid"] = company_id
    access_token = create_access_token(data=token_data, expires_delta=access_token_expires)
    return {
        "access_token": str(access_token),
        "token_type": "bearer",
        "mfa_required": False,
        "mfa_token": None,
    }


def refresh_access_session(db: Session, token: str) -> dict:
    from jose import JWTError, jwt
    from app.auth import ACCESS_TOKEN_TYPE
    from app.middleware.client_source import get_client_source
    from app.services import session_service

    credentials_exception = HTTPException(
        status_code=401,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )
    try:
        payload = jwt.decode((token or "").strip(), settings.secret_key, algorithms=[settings.algorithm])
        if payload.get("type") != ACCESS_TOKEN_TYPE:
            raise credentials_exception
        sub = payload.get("sub")
        jti = payload.get("jti")
        if sub is None or not jti:
            raise credentials_exception
        user_id = int(sub)
    except (JWTError, ValueError):
        raise credentials_exception

    session = session_service.session_for_refresh(db, jti)
    if session is None or session.user_id != user_id:
        raise credentials_exception
    user = db.query(User).filter(User.id == user_id).first()
    if user is None or not user.is_active:
        raise credentials_exception

    now = datetime.now(timezone.utc)
    session.last_seen_at = now
    if get_client_source() == "mobile":
        mobile_idle = session_service.idle_timeout_minutes(False, client_source="mobile")
        if (session.idle_timeout_minutes or 0) < mobile_idle:
            session.idle_timeout_minutes = mobile_idle

    expires = session.expires_at
    if expires is not None and getattr(expires, "tzinfo", None) is None:
        expires = expires.replace(tzinfo=timezone.utc)
    remaining = (expires - now) if expires else timedelta(minutes=settings.access_token_expire_minutes)
    if remaining.total_seconds() < 60:
        remaining = timedelta(minutes=settings.access_token_expire_minutes)
        session.expires_at = now + remaining
    db.commit()

    token_data = {"sub": user.id, "jti": session.jti}
    if session.company_id is not None:
        token_data["cid"] = session.company_id
    access_token = create_access_token(data=token_data, expires_delta=remaining)
    return {
        "access_token": str(access_token),
        "token_type": "bearer",
        "mfa_required": False,
        "mfa_token": None,
    }


def authenticate_user(
    db: Session,
    email: str,
    password: str,
    ip_address: str | None = None,
    user_agent: str | None = None,
    remember_me: bool = False,
    client_source: str | None = None,
    company_id: str | None = None,
) -> dict:
    from app.auth import verify_password
    from app.services import login_guard_service, login_log_service
    from app.services.company_login_id_service import LOGIN_FAILED_DETAIL, normalize_login_id

    identifier = (email or "").strip()
    login_guard_service.assert_login_allowed(db, identifier, ip_address)
    public_company_id = normalize_login_id(company_id)

    user = _resolve_login_user(db, identifier, company_id)
    # Audit / lockout keys use the account email when resolved so phone and email
    # logins share the same failure counters.
    audit_email = (getattr(user, "email", None) or identifier) if user else identifier
    if not user or not verify_password(password, user.password_hash):
        if user and (getattr(user, "auth_provider", None) or AUTH_PROVIDER_LOCAL) in OAUTH_AUTH_PROVIDERS:
            login_log_service.log_login(
                db, email=audit_email, status="failed", ip_address=ip_address, user_agent=user_agent, user=user
            )
            raise HTTPException(
                status_code=401,
                detail="This account uses social sign-in. Please continue with Google, Microsoft, or Apple.",
            )
        _fail_login(
            db,
            email=audit_email,
            user=user,
            ip_address=ip_address,
            user_agent=user_agent,
            detail=LOGIN_FAILED_DETAIL,
            record_password_failure=True,
        )
    if not public_company_id:
        if getattr(user, "role", None) != SUPER_ADMIN_ROLE:
            _fail_login(
                db,
                email=audit_email,
                user=user,
                ip_address=ip_address,
                user_agent=user_agent,
                detail=LOGIN_FAILED_DETAIL,
            )
        tenant_company_id = None
    else:
        try:
            tenant_company_id = bind_user_to_login_company(db, user, public_company_id)
        except HTTPException as exc:
            if exc.status_code == 401:
                _fail_login(
                    db,
                    email=audit_email,
                    user=user,
                    ip_address=ip_address,
                    user_agent=user_agent,
                    detail=LOGIN_FAILED_DETAIL,
                )
            raise
    db.commit()
    db.refresh(user)
    if not user.is_active:
        login_log_service.log_login(db, email=audit_email, status="failed", user=user, ip_address=ip_address, user_agent=user_agent)
        raise HTTPException(status_code=403, detail="Account is deactivated")
    if requires_email_verification(user):
        login_log_service.log_login(db, email=audit_email, status="failed", user=user, ip_address=ip_address, user_agent=user_agent)
        receipt_ref = None
        if user.company_id:
            pending = latest_pending_receipt(db, user.company_id)
            receipt_ref = pending.ref_id if pending else None
        raise HTTPException(
            status_code=403,
            detail={
                "code": "email_verification_required",
                "message": "Email not verified. Check your inbox for the verification link.",
                "email": user.email,
                "receipt_ref": receipt_ref,
            },
        )
    try:
        block = company_login_blocked(db, user)
    except Exception:
        block = None
    if block:
        login_log_service.log_login(db, email=audit_email, status="failed", user=user, ip_address=ip_address, user_agent=user_agent)
        raise HTTPException(status_code=402, detail=block)

    _assert_mobile_app_entitled(db, user, client_source, ip_address, user_agent)

    try:
        login_guard_service.clear_login_failures(user)
        db.commit()
    except Exception:
        db.rollback()

    if getattr(user, "role", None) == SUPER_ADMIN_ROLE and getattr(user, "mfa_enabled", False):
        from app.services import mfa_service
        return {
            "access_token": None,
            "token_type": "bearer",
            "mfa_required": True,
            "mfa_token": mfa_service.create_mfa_challenge_token(
                user.id, remember_me=remember_me, company_id=tenant_company_id
            ),
        }

    try:
        login_log_service.log_login(db, email=audit_email, status="success", user=user, ip_address=ip_address, user_agent=user_agent)
    except Exception:
        db.rollback()
    return issue_access_session(
        db,
        user,
        remember_me=remember_me,
        ip_address=ip_address,
        user_agent=user_agent,
        company_id=tenant_company_id,
    )


def complete_mfa_login(
    db: Session,
    mfa_token: str,
    code: str,
    ip_address: str | None = None,
    user_agent: str | None = None,
) -> dict:
    from app.services import mfa_service, login_log_service

    user_id, remember_me, company_id = mfa_service.verify_mfa_challenge_token(mfa_token)
    user = db.query(User).filter(User.id == user_id).first()
    if not user or not user.is_active:
        raise HTTPException(status_code=401, detail="Invalid MFA challenge")
    if not mfa_service.validate_mfa_code(user, code):
        login_log_service.log_login(db, email=user.email, status="failed", user=user, ip_address=ip_address, user_agent=user_agent)
        raise HTTPException(status_code=401, detail="Invalid authenticator code")
    db.commit()
    login_log_service.log_login(db, email=user.email, status="success", user=user, ip_address=ip_address, user_agent=user_agent)
    return issue_access_session(
        db,
        user,
        remember_me=remember_me,
        ip_address=ip_address,
        user_agent=user_agent,
        company_id=company_id,
    )


def logout(db: Session, jti: str | None) -> None:
    """Revoke the presented session. Idempotent, so a double logout is not an error."""
    from app.services import session_service

    if jti:
        session_service.revoke(db, jti)


def logout_everywhere(db: Session, user_id: int) -> int:
    from app.services import session_service

    return session_service.revoke_all_for_user(db, user_id)


def request_password_reset(db: Session, email: str, *, requested_by_user_id: int | None = None, ip_address: str | None = None) -> None:
    import secrets
    from app.models import PasswordResetRequest
    from app.services.platform_mail_service import send_template_email

    user = db.query(User).filter(func.lower(User.email) == email.lower().strip()).first()
    if not user or not user.is_active:
        return
    jti = secrets.token_urlsafe(24)
    token = create_password_reset_token(user.id, jti)
    expires_at = datetime.now(timezone.utc) + timedelta(hours=1)
    db.query(PasswordResetRequest).filter(
        PasswordResetRequest.user_id == user.id,
        PasswordResetRequest.status == "sent",
        PasswordResetRequest.used_at.is_(None),
    ).update({"status": "superseded"}, synchronize_session=False)
    db.add(
        PasswordResetRequest(
            user_id=user.id,
            requested_by_user_id=requested_by_user_id,
            channel="email",
            status="sent",
            token_jti=jti,
            ip_address=ip_address,
            expires_at=expires_at,
        )
    )
    db.commit()
    link = f"{settings.frontend_url.rstrip('/')}/reset-password?token={token}"
    send_template_email(
        db,
        key="password_reset",
        to_email=user.email,
        variables={
            "full_name": user.full_name or user.email,
            "email": user.email,
            "reset_url": link,
            "company_name": "",
        },
        company_id=user.company_id,
        user_id=user.id,
        sent_by_user_id=requested_by_user_id,
        fallback_subject="Reset your password",
        fallback_body=f"Hi {user.full_name},\n\nReset your password: {link}",
    )


def reset_password_with_token(db: Session, token: str, new_password: str) -> None:
    from app.models import PasswordResetRequest
    from app.services import session_service, login_guard_service

    user_id, jti = verify_password_reset_token(token)
    row = (
        db.query(PasswordResetRequest)
        .filter(PasswordResetRequest.token_jti == jti, PasswordResetRequest.user_id == user_id)
        .first()
    )
    if not row or row.status in ("used", "superseded") or row.used_at is not None:
        raise HTTPException(status_code=400, detail="Invalid or expired reset link")
    if row.expires_at:
        exp = row.expires_at
        if exp.tzinfo is None:
            exp = exp.replace(tzinfo=timezone.utc)
        if exp < datetime.now(timezone.utc):
            raise HTTPException(status_code=400, detail="Invalid or expired reset link")
    user = db.query(User).filter(User.id == user_id).first()
    if not user or not user.is_active:
        raise HTTPException(status_code=400, detail="Invalid or expired reset link")
    user.password_hash = get_password_hash(new_password)
    login_guard_service.clear_lockout_state(user)
    row.status = "used"
    row.used_at = datetime.now(timezone.utc)
    db.commit()
    session_service.revoke_all_for_user(db, user.id)
