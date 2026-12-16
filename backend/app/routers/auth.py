import os

from fastapi import APIRouter, Depends, HTTPException, status, Request, Form
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy.orm import Session
from app.database import get_db
from app.services.turnstile_service import require_turnstile
from app.models import User, Company
from app.schemas import (
    EmailAvailabilityRequest,
    EmailAvailabilityResponse,
    ForgotPasswordRequest,
    MessageResponse,
    MfaConfirmRequest,
    MfaVerifyRequest,
    OAuthCompleteSignupRequest,
    ChangePasswordRequest,
    ProfileUpdate,
    ThemeUpdate,
    TimezoneUpdate,
    NotificationSoundUpdate,
    ResendVerificationRequest,
    ResetPasswordRequest,
    SignupResponse,
    TrialStartedOut,
    SubscriptionReceiptResponse,
    TokenResponse,
    GoogleMobileLoginRequest,
    UserCreate,
    UserLogin,
    SwitchCompanyRequest,
    UserMeResponse,
    UserResponse,
    VerifyEmailRequest,
    VerifyEmailResponse,
    ResendVerificationResponse,
)
from app.auth import (
    current_session_jti,
    get_current_user,
    get_optional_user,
    oauth2_scheme,
    SUPER_ADMIN_ROLE,
    get_password_hash,
    verify_password,
)
from app.services import auth_service, oauth_service
from typing import Optional
from app.rbac import permissions_for_user_db, permission_bypass
from app.services.module_service import ensure_app_modules, module_access_for_role
from app.services.plan_enforcement import plan_summary
from app.services.receipt_service import parse_sidebar_modules
from app.services.module_service import parse_modules, path_allowed_by_modules
from app.storage_paths import resolve_storage_path
from app.services.image_avif_service import AVIF_EXT, AVIF_MIME

router = APIRouter(prefix="/auth", tags=["auth"])


def _signup_response(db: Session, user: User, receipt, needs_verify: bool, trial: dict) -> SignupResponse:
    co = db.query(Company).filter(Company.id == user.company_id).first()
    from app.services.company_login_id_service import ensure_company_login_id

    company_login_id = ensure_company_login_id(db, co) if co else None
    return SignupResponse(
        user=UserResponse.model_validate(user),
        receipt=SubscriptionReceiptResponse(
            id=receipt.id,
            ref_id=receipt.ref_id,
            company_id=receipt.company_id,
            company_name=co.name if co else None,
            user_email=user.email,
            subscription_tier=receipt.subscription_tier,
            amount=receipt.amount,
            period_days=receipt.period_days,
            status=receipt.status,
            period_start=receipt.period_start,
            period_end=receipt.period_end,
            paid_at=receipt.paid_at,
            created_at=receipt.created_at,
        ),
        email_verification_required=needs_verify,
        trial=TrialStartedOut(**trial),
        company_login_id=company_login_id,
    )


@router.post("/signup", response_model=SignupResponse, status_code=status.HTTP_201_CREATED)
def signup(user_data: UserCreate, db: Session = Depends(get_db), _ts: None = Depends(require_turnstile)):
    user, receipt, needs_verify, trial = auth_service.signup_with_receipt(db, user_data)
    return _signup_response(db, user, receipt, needs_verify, trial)


@router.post("/check-email", response_model=EmailAvailabilityResponse)
def check_email(
    body: EmailAvailabilityRequest,
    db: Session = Depends(get_db),
    current_user: User | None = Depends(get_optional_user),
):
    from app.services.email_uniqueness import DUPLICATE_EMAIL_MESSAGE, find_user_by_email
    from app.services import membership_service

    existing = find_user_by_email(db, body.email, exclude_user_id=body.exclude_user_id)
    if existing is None:
        return EmailAvailabilityResponse(available=True, message=None)
    # Signup (unauthenticated) still requires a unique login identity.
    if current_user is None or not current_user.company_id:
        return EmailAvailabilityResponse(available=False, message=DUPLICATE_EMAIL_MESSAGE)
    if membership_service.belongs_to_company(db, existing, current_user.company_id):
        return EmailAvailabilityResponse(
            available=False,
            message="This person already has a login for this company.",
        )
    # Same email in another tenant can be linked as a membership, not a second user.
    return EmailAvailabilityResponse(available=True, message=None)


@router.post("/login", response_model=TokenResponse)
def login(credentials: UserLogin, request: Request, db: Session = Depends(get_db), _ts: None = Depends(require_turnstile)):
    ip = request.client.host if request.client else None
    ua = request.headers.get("user-agent")
    from app.middleware.client_source import get_client_source

    return auth_service.authenticate_user(
        db,
        credentials.email,
        credentials.password,
        ip_address=ip,
        user_agent=ua,
        remember_me=bool(credentials.remember_me),
        client_source=get_client_source(),
        company_id=credentials.company_id,
    )


@router.post("/refresh", response_model=TokenResponse)
def refresh_session(
    db: Session = Depends(get_db),
    token: str | None = Depends(oauth2_scheme),
):
    if not (token or "").strip():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return auth_service.refresh_access_session(db, token)


@router.get("/oauth/providers")
def oauth_providers():
    return {"providers": oauth_service.list_enabled_providers()}


@router.post("/oauth/complete-signup", response_model=SignupResponse, status_code=status.HTTP_201_CREATED)
def oauth_complete_signup(body: OAuthCompleteSignupRequest, db: Session = Depends(get_db)):
    user, receipt, trial = oauth_service.complete_oauth_signup(
        db,
        signup_token=body.signup_token,
        company_name=body.company_name,
        subscription_tier=body.subscription_tier,
        billing_cycle=body.billing_cycle,
        start_trial=body.start_trial,
        phone=body.phone,
        workforce_size=body.workforce_size,
        postcode=body.postcode,
    )
    return _signup_response(db, user, receipt, False, trial)
@router.post("/oauth/google/mobile", response_model=TokenResponse)
def oauth_google_mobile(
    body: GoogleMobileLoginRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    """Mobile Google Sign-In — verifies Google ID token using existing OAuth account linking."""
    ip = request.client.host if request.client else None
    ua = request.headers.get("user-agent")
    result = oauth_service.complete_google_id_token_login(
        db,
        id_token=body.id_token,
        company_id=body.company_id or "",
        remember_me=bool(body.remember_me),
        ip_address=ip,
        user_agent=ua,
        allow_create_tenant=False,
    )
    if result.get("payment_pending"):
        raise HTTPException(status_code=402, detail=result)
    if result.get("mfa_required"):
        return TokenResponse(
            access_token=None,
            token_type="bearer",
            mfa_required=True,
            mfa_token=result.get("mfa_token"),
        )
    token = result.get("access_token")
    if not token:
        raise HTTPException(status_code=401, detail="Google sign-in failed")
    return TokenResponse(access_token=token, token_type="bearer", mfa_required=False)


@router.get("/oauth/{provider}/start")
def oauth_start(
    provider: str,
    remember_me: bool = True,
    company_id: str = "",
    tier: str = "",
    cycle: str = "",
    trial: bool = False,
):
    url = oauth_service.authorization_url(
        provider.lower().strip(),
        remember_me=remember_me,
        company_id=company_id,
        tier=tier,
        cycle=cycle,
        trial=trial,
    )
    return RedirectResponse(url=url, status_code=302)


def _oauth_finish(
    provider: str,
    *,
    code: Optional[str],
    state: Optional[str],
    error: Optional[str],
    request: Request,
    db: Session,
    apple_user: Optional[str] = None,
):
    provider = provider.lower().strip()
    if error:
        return RedirectResponse(
            oauth_service.frontend_callback_url("", error=str(error)),
            status_code=302,
        )
    if not code or not state:
        return RedirectResponse(
            oauth_service.frontend_callback_url("", error="Missing authorization code"),
            status_code=302,
        )
    ip = request.client.host if request.client else None
    ua = request.headers.get("user-agent")
    try:
        result = oauth_service.complete_oauth_login(
            db,
            provider=provider,
            code=code,
            state=state,
            ip_address=ip,
            user_agent=ua,
            apple_user=apple_user,
        )
        if result.get("signup_token"):
            return RedirectResponse(oauth_service.frontend_signup_url(result), status_code=302)
        if result.get("payment_pending"):
            return RedirectResponse(
                oauth_service.frontend_callback_url(
                    None,
                    receipt_ref=result.get("receipt_ref"),
                    payment_pending=True,
                ),
                status_code=302,
            )
        return RedirectResponse(
            oauth_service.frontend_callback_url(
                result.get("access_token"),
                receipt_ref=result.get("receipt_ref"),
            ),
            status_code=302,
        )
    except HTTPException as e:
        detail = e.detail
        if isinstance(detail, dict):
            if detail.get("code") == "payment_pending" and detail.get("receipt_ref"):
                return RedirectResponse(
                    oauth_service.frontend_callback_url(
                        None, receipt_ref=detail.get("receipt_ref"), payment_pending=True
                    ),
                    status_code=302,
                )
            msg = detail.get("message") or detail.get("code") or "OAuth sign-in failed"
        else:
            msg = str(detail)
        return RedirectResponse(oauth_service.frontend_callback_url(error=msg), status_code=302)
    except Exception:
        return RedirectResponse(
            oauth_service.frontend_callback_url(error="OAuth sign-in failed"),
            status_code=302,
        )


@router.get("/oauth/{provider}/callback")
def oauth_callback_get(
    provider: str,
    request: Request,
    db: Session = Depends(get_db),
    code: Optional[str] = None,
    state: Optional[str] = None,
    error: Optional[str] = None,
):
    return _oauth_finish(provider, code=code, state=state, error=error, request=request, db=db)


@router.post("/oauth/{provider}/callback")
async def oauth_callback_post(
    provider: str,
    request: Request,
    db: Session = Depends(get_db),
    code: Optional[str] = Form(None),
    state: Optional[str] = Form(None),
    error: Optional[str] = Form(None),
    user: Optional[str] = Form(None),
):
    # Apple uses response_mode=form_post
    return _oauth_finish(
        provider, code=code, state=state, error=error, request=request, db=db, apple_user=user
    )


@router.post("/mfa/verify", response_model=TokenResponse)
def mfa_verify(body: MfaVerifyRequest, request: Request, db: Session = Depends(get_db)):
    ip = request.client.host if request.client else None
    ua = request.headers.get("user-agent")
    return auth_service.complete_mfa_login(db, body.mfa_token, body.code, ip_address=ip, user_agent=ua)


@router.post("/mfa/setup")
def mfa_setup(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    from app.services import mfa_service
    if getattr(current_user, "role", None) != SUPER_ADMIN_ROLE:
        raise HTTPException(status_code=403, detail="Super admin only")
    return mfa_service.setup_mfa(db, current_user)


@router.post("/mfa/confirm")
def mfa_confirm(body: MfaConfirmRequest, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    from app.services import mfa_service
    if getattr(current_user, "role", None) != SUPER_ADMIN_ROLE:
        raise HTTPException(status_code=403, detail="Super admin only")
    return mfa_service.confirm_mfa(db, current_user, body.code)


@router.post("/mfa/disable")
def mfa_disable(body: MfaConfirmRequest, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    from app.services import mfa_service
    if getattr(current_user, "role", None) != SUPER_ADMIN_ROLE:
        raise HTTPException(status_code=403, detail="Super admin only")
    return mfa_service.disable_mfa(db, current_user, body.code)


@router.get("/mfa/status")
def mfa_status(current_user: User = Depends(get_current_user)):
    return {
        "enabled": bool(getattr(current_user, "mfa_enabled", False)),
        "required_for_role": getattr(current_user, "role", None) == SUPER_ADMIN_ROLE,
    }


@router.post("/swagger-login", response_model=TokenResponse, include_in_schema=False)
def swagger_login(
    request: Request,
    credentials: OAuth2PasswordRequestForm = Depends(),
    db: Session = Depends(get_db),
):
    """OAuth2 form adapter used only by Swagger UI's Authorize dialog.

    Username is ``CompanyID email`` (example: ``CO7K2M9QP4 you@company.com``).
    Super administrators use email only.
    """
    ip = request.client.host if request.client else None
    ua = request.headers.get("user-agent")
    from app.middleware.client_source import get_client_source

    raw = (credentials.username or "").strip()
    company_id, email = (raw.split(None, 1) + [""])[:2] if " " in raw else ("", raw)
    return auth_service.authenticate_user(
        db,
        email or raw,
        credentials.password,
        ip_address=ip,
        user_agent=ua,
        remember_me=False,
        client_source=get_client_source(),
        company_id=company_id,
    )


@router.post("/logout", response_model=MessageResponse)
def logout(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    jti: str | None = Depends(current_session_jti),
):
    """Revoke this session server-side.

    Clearing the token client-side left the session usable from any other tab or a
    copy of the token. Revoking the row means the next request on it fails, wherever it
    comes from.
    """
    auth_service.logout(db, jti)
    return {"message": "Signed out."}


@router.post("/logout-all", response_model=MessageResponse)
def logout_all(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Sign out of every device, for use after a suspected compromise."""
    count = auth_service.logout_everywhere(db, current_user.id)
    return {"message": f"Signed out of {count} session(s)."}


@router.post("/forgot-password", response_model=MessageResponse)
def forgot_password(body: ForgotPasswordRequest, db: Session = Depends(get_db), _ts: None = Depends(require_turnstile)):
    auth_service.request_password_reset(db, body.email)
    return {"message": "If an account exists for that email, a reset link has been sent."}


@router.post("/reset-password", response_model=MessageResponse)
def reset_password(body: ResetPasswordRequest, db: Session = Depends(get_db)):
    auth_service.reset_password_with_token(db, body.token, body.new_password)
    return {"message": "Password updated. You can sign in now."}


@router.post("/verify-email", response_model=VerifyEmailResponse)
def verify_email(body: VerifyEmailRequest, db: Session = Depends(get_db)):
    return auth_service.verify_email_with_token(db, body.token)


@router.post("/resend-verification", response_model=ResendVerificationResponse)
def resend_verification(body: ResendVerificationRequest, db: Session = Depends(get_db)):
    auth_service.resend_verification_email(db, body.email)
    return {
        "message": "If an account exists and needs verification, a new link has been sent.",
        "retry_after_seconds": auth_service.VERIFICATION_RESEND_COOLDOWN_SECONDS,
    }


def _me_response(db: Session, current_user: User) -> UserMeResponse:
    import logging

    log = logging.getLogger("controlops.auth.me")
    try:
        perms = permissions_for_user_db(db, current_user)
    except Exception:
        log.exception("permissions_for_user_db failed for user %s", current_user.id)
        perms = []
    plan = None
    company_name = None
    logo_url = None
    co = None
    if current_user.company_id:
        co = db.query(Company).filter(Company.id == current_user.company_id).first()
        if co:
            company_name = co.name
            try:
                plan = plan_summary(db, co)
            except Exception:
                log.exception("plan_summary failed for company %s", co.id)
                plan = {"tier": co.subscription_tier}
            try:
                from app.services.company_profile_service import company_logo_url as _company_logo_url

                logo_url = _company_logo_url(co)
            except Exception:
                logo_url = None
    sub_status = None
    sub_end = None
    sidebar_modules = None
    enabled_modules = None
    if current_user.company_id and co:
        sub_status = co.subscription_status
        sub_end = co.subscription_end
        try:
            enabled_modules = parse_modules(co.enabled_modules_json)
        except Exception:
            enabled_modules = None
    if getattr(current_user, "role", None) != SUPER_ADMIN_ROLE:
        sidebar_modules = parse_sidebar_modules(current_user.sidebar_modules_json)
        if sidebar_modules and co:
            try:
                sidebar_modules = [p for p in sidebar_modules if path_allowed_by_modules(co, p)]
            except Exception:
                pass
    try:
        ensure_app_modules(db)
        module_access = module_access_for_role(
            db,
            current_user.role_id,
            permission_bypass(db, current_user),
        )
    except Exception:
        log.exception("module_access failed for user %s", current_user.id)
        module_access = []
    raw_theme = getattr(current_user, "theme_preference", None)
    theme_preference = raw_theme if raw_theme in ("light", "dark", "system") else None
    base = UserResponse.model_validate(current_user)
    from app.services import membership_service

    companies = membership_service.list_company_options(db, current_user)
    photo_url = None
    try:
        from app.services.portal_access import get_linked_guard, is_staff_portal_user

        linked = get_linked_guard(db, current_user)
        if linked is not None and getattr(linked, "photo_path", None):
            # Staff fetch through the portal; management accounts use the guards route.
            photo_url = (
                "/portal/me/photo"
                if is_staff_portal_user(current_user)
                else f"/guards/{linked.id}/photo"
            )
    except Exception:
        photo_url = None
    return UserMeResponse(
        **base.model_dump(),
        permissions=perms,
        module_access=module_access,
        plan=plan,
        company_name=company_name,
        company_login_id=(getattr(co, "login_id", None) if co else None),
        logo_url=logo_url,
        photo_url=photo_url,
        subscription_status=sub_status,
        subscription_end=sub_end,
        sidebar_modules=sidebar_modules,
        enabled_modules=enabled_modules,
        theme_preference=theme_preference,
        notification_sound_muted=bool(getattr(current_user, "notification_sound_muted", False)),
        company_timezone=(getattr(co, "timezone", None) if co else None),
        companies=companies,
    )


@router.get("/me", response_model=UserMeResponse)
def get_me(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    return _me_response(db, current_user)


@router.post("/switch-company", response_model=UserMeResponse)
def switch_company(
    body: SwitchCompanyRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    raise HTTPException(
        status_code=403,
        detail="Sign in with that company's Company ID to change tenant. In-session company switching is not available.",
    )


@router.patch("/me/profile", response_model=UserMeResponse)
def patch_my_profile(
    body: ProfileUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Rename yourself.

    Deliberately ungated beyond being signed in: a display name is the caller's own,
    not a tenant record, so requiring roles.users_edit would leave every Staff and
    Client login unable to correct their own name. It writes nothing else — role,
    email and company are not settable here.
    """
    current_user.full_name = body.full_name
    db.commit()
    db.refresh(current_user)
    return _me_response(db, current_user)


@router.post("/me/password", response_model=MessageResponse)
def change_my_password(
    body: ChangePasswordRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    jti: str | None = Depends(current_session_jti),
):
    if (current_user.auth_provider or "local") != "local":
        raise HTTPException(status_code=400, detail="Password change is not available for this sign-in method")
    if not current_user.password_hash or not verify_password(body.current_password, current_user.password_hash):
        raise HTTPException(status_code=400, detail="Current password is incorrect")
    if body.current_password == body.new_password:
        raise HTTPException(status_code=400, detail="New password must be different from the current password")
    current_user.password_hash = get_password_hash(body.new_password)
    db.commit()
    from app.services import session_service

    session_service.revoke_all_for_user(db, current_user.id, except_jti=jti)
    return MessageResponse(message="Password updated")


@router.patch("/me/theme", response_model=UserMeResponse)
def patch_my_theme(
    body: ThemeUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    current_user.theme_preference = body.theme
    db.commit()
    db.refresh(current_user)
    return _me_response(db, current_user)


@router.patch("/me/timezone", response_model=UserMeResponse)
def patch_my_timezone(
    body: TimezoneUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Record the timezone the user's own device reports (IANA name).

    Ungated beyond being signed in: it is the caller's own clock and affects only how
    their own times, "today" boundaries and notifications are computed. The company default
    is seeded from an administrator's device only (see timezone_service).
    """
    from app.services import timezone_service

    if timezone_service.remember_user_timezone(db, current_user, body.timezone) is None:
        raise HTTPException(status_code=422, detail="Unknown timezone. Use an IANA name such as Europe/Paris.")
    return _me_response(db, current_user)


@router.patch("/me/notification-sound", response_model=UserMeResponse)
def patch_my_notification_sound(
    body: NotificationSoundUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    current_user.notification_sound_muted = bool(body.muted)
    db.commit()
    db.refresh(current_user)
    return _me_response(db, current_user)


@router.get("/company-logo")
def company_logo(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    if not current_user.company_id:
        raise HTTPException(status_code=404, detail="No company")
    co = db.query(Company).filter(Company.id == current_user.company_id).first()
    path = resolve_storage_path(co.logo_path) if co else None
    if not path:
        raise HTTPException(status_code=404, detail="Logo not found")
    ext = os.path.splitext(path)[1].lower()
    media_type = AVIF_MIME if ext == AVIF_EXT else None
    return FileResponse(
        path,
        media_type=media_type,
        headers={"Cache-Control": "private, max-age=0, must-revalidate"},
    )
