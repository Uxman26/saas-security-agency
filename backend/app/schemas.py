import re
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, model_validator
from datetime import date, datetime
from datetime import date as _Date
from typing import Any, List, Literal, Optional
from uuid import UUID

from app.validators import (
    CompanyNameStr,
    EMAIL_MAX,
    NameStr,
    OptNoteStr,
    OptShortTextStr,
    RequiredNoteStr,
    RequiredShortTextStr,
    SiteNameStr,
    ShortTextStr,
    TokenStr,
    validate_login_password,
    validate_password_strength,
)


class StrictModel(BaseModel):
    """Request model that rejects unknown fields outright.

    Pydantic's default is to silently discard extras, which already blocks mass
    assignment. Forbidding them turns a tampered payload into a 422 instead of a
    quietly-ignored field, which is what we want on anything touching credentials,
    identity or permissions.
    """

    model_config = ConfigDict(extra="forbid")


class UserBase(BaseModel):
    email: EmailStr = Field(max_length=EMAIL_MAX)
    full_name: str

class OAuthCompleteSignupRequest(StrictModel):
    signup_token: str = Field(min_length=1, max_length=4096)
    company_name: CompanyNameStr
    subscription_tier: Optional[ShortTextStr] = None
    start_trial: bool = False
    billing_cycle: Optional[Literal["monthly", "yearly"]] = None
    # Google only gives us a name and an email, so these are asked for before the
    # tenant is created. Stored on the company record.
    phone: str = Field(min_length=7, max_length=20)
    workforce_size: Literal["1–19", "20–49", "50–199", "200–999", "1000+"]
    postcode: str = Field(min_length=3, max_length=10)

    @field_validator("phone")
    @classmethod
    def check_phone(cls, v: str) -> str:
        v = v.strip()
        digits = re.sub(r"\D", "", v)
        if not re.fullmatch(r"\+?[0-9 ()\-]+", v) or not 7 <= len(digits) <= 15:
            raise ValueError("Enter a valid phone number")
        return v

    @field_validator("postcode")
    @classmethod
    def check_postcode(cls, v: str) -> str:
        v = " ".join(v.strip().upper().split())
        if not re.fullmatch(r"[A-Z0-9][A-Z0-9 \-]{1,8}[A-Z0-9]", v):
            raise ValueError("Enter a valid postcode")
        return v


class UserCreate(StrictModel):
    email: EmailStr = Field(max_length=EMAIL_MAX)
    full_name: NameStr
    password: str
    company_name: CompanyNameStr
    subscription_tier: Optional[ShortTextStr] = None
    # Opt-in to the free trial chosen on the pricing page. Defaults on so an older
    # client that predates the flag still lands on a trial rather than a payment wall.
    start_trial: Optional[bool] = True
    # Billing cycle picked on the pricing page; stored on the signup receipt so the
    # verification link can land the tenant on the right payment step later.
    billing_cycle: Optional[Literal["monthly", "yearly"]] = None

    @field_validator("email")
    @classmethod
    def normalize_email(cls, v: str) -> str:
        return v.strip().lower()

    @field_validator("password")
    @classmethod
    def password_rules(cls, v: str) -> str:
        return validate_password_strength(v)

class UserLogin(StrictModel):
    """Login identity is email or staff phone; field name stays ``email`` for API compatibility."""

    company_id: Optional[str] = Field(default=None, max_length=32)
    # An email address or a mobile number. A number is turned into the address its
    # phone login is stored under (see app.services.phone_login).
    email: str = Field(max_length=EMAIL_MAX)
    password: str
    remember_me: Optional[bool] = False

    @field_validator("email")
    @classmethod
    def email_or_phone(cls, v: str) -> str:
        from pydantic import TypeAdapter

        from app.services.phone_login import login_email_for

        resolved = login_email_for(v)
        if not resolved:
            raise ValueError("Enter a valid email address or mobile number")
        if "@" in (v or ""):
            TypeAdapter(EmailStr).validate_python(resolved)
        return resolved

    @field_validator("company_id")
    @classmethod
    def company_login_id_rules(cls, v: Optional[str]) -> Optional[str]:
        from app.services.company_login_id_service import normalize_login_id

        code = normalize_login_id(v)
        if not code:
            return None
        if len(code) < 3:
            raise ValueError("Company ID is required")
        return code

    @field_validator("email")
    @classmethod
    def email_or_phone_rules(cls, v: str) -> str:
        ident = (v or "").strip()
        if not ident:
            raise ValueError("Email or phone number is required")
        if "@" in ident:
            # Keep email shape checks without forcing EmailStr (phone is also valid).
            if ident.count("@") != 1 or "." not in ident.split("@", 1)[1]:
                raise ValueError("Invalid email address")
            return ident.lower()
        digits = "".join(ch for ch in ident if ch.isdigit())
        if len(digits) < 7:
            raise ValueError("Enter a valid email or phone number")
        return ident

    @field_validator("password")
    @classmethod
    def password_rules(cls, v: str) -> str:
        return validate_login_password(v)


class TokenResponse(BaseModel):
    access_token: Optional[str] = None
    token_type: str = "bearer"
    mfa_required: bool = False
    mfa_token: Optional[str] = None


class GoogleMobileLoginRequest(StrictModel):
    """Native Google Sign-In: Google ID token + Company ID (reuses web OAuth account linking)."""

    id_token: str = Field(min_length=20, max_length=8192)
    company_id: str = Field(min_length=3, max_length=32)
    remember_me: Optional[bool] = True

    @field_validator("company_id")
    @classmethod
    def company_login_id_rules(cls, v: str) -> str:
        from app.services.company_login_id_service import normalize_login_id

        code = normalize_login_id(v)
        if not code or len(code) < 3:
            raise ValueError("Company ID is required")
        return code


class MfaVerifyRequest(BaseModel):
    mfa_token: str
    code: str


class MfaConfirmRequest(BaseModel):
    code: str


class MessageResponse(BaseModel):
    message: str


class ForgotPasswordRequest(StrictModel):
    email: EmailStr = Field(max_length=EMAIL_MAX)


class EmailAvailabilityRequest(StrictModel):
    email: EmailStr = Field(max_length=EMAIL_MAX)
    exclude_user_id: Optional[int] = None

    @field_validator("email")
    @classmethod
    def normalize_email(cls, v: str) -> str:
        return v.strip().lower()


class EmailAvailabilityResponse(BaseModel):
    available: bool
    message: Optional[str] = None

class ResetPasswordRequest(StrictModel):
    token: TokenStr
    new_password: str

    @field_validator("new_password")
    @classmethod
    def password_rules(cls, v: str) -> str:
        return validate_password_strength(v)

class ResendVerificationRequest(StrictModel):
    email: EmailStr = Field(max_length=EMAIL_MAX)

class VerifyEmailRequest(StrictModel):
    token: TokenStr

class VerifyEmailResponse(BaseModel):
    message: str
    # "payment" → send the tenant to the payment step for receipt_ref; "login" otherwise.
    next_step: Literal["payment", "login"] = "login"
    receipt_ref: Optional[str] = None
    billing_cycle: Optional[str] = None
    company_login_id: Optional[str] = None

class ResendVerificationResponse(BaseModel):
    message: str
    retry_after_seconds: int

class UserResponse(UserBase):
    id: int
    role: Optional[str] = None
    role_id: Optional[int] = None
    company_id: Optional[int] = None
    client_id: Optional[int] = None
    guard_id: Optional[int] = None
    is_active: bool
    email_verified: bool = False
    auth_provider: Optional[str] = "local"
    timezone: Optional[str] = None
    created_at: datetime

    class Config:
        from_attributes = True


class TimezoneUpdate(BaseModel):
    """The device's IANA timezone, e.g. ``Asia/Karachi``. Validated server-side."""

    timezone: str = Field(min_length=1, max_length=64)


class ProfileUpdate(BaseModel):
    """Self-service profile edit. Name only — see auth.patch_my_profile."""

    full_name: NameStr


class ChangePasswordRequest(StrictModel):
    current_password: str
    new_password: str

    @field_validator("new_password")
    @classmethod
    def password_rules(cls, v: str) -> str:
        return validate_password_strength(v)


class ThemeUpdate(StrictModel):
    theme: Literal["light", "dark", "system"]


class NotificationSoundUpdate(StrictModel):
    muted: bool


class CompanyMembershipOut(BaseModel):
    company_id: int
    login_id: Optional[str] = None
    company_name: str
    role: Optional[str] = None
    role_id: Optional[int] = None
    guard_id: Optional[int] = None
    client_id: Optional[int] = None
    is_current: bool = False


class SwitchCompanyRequest(StrictModel):
    company_id: int


class UserMeResponse(UserResponse):
    permissions: List[str] = Field(default_factory=list)
    module_access: List[dict[str, Any]] = Field(default_factory=list)
    plan: Optional[dict[str, Any]] = None
    company_name: Optional[str] = None
    company_login_id: Optional[str] = None
    logo_url: Optional[str] = None
    #: Authenticated path for this user's staff photo (portal or guards), when one exists.
    photo_url: Optional[str] = None
    subscription_status: Optional[str] = None
    subscription_end: Optional[datetime] = None
    sidebar_modules: Optional[List[str]] = None
    enabled_modules: Optional[dict[str, bool]] = None
    theme_preference: Optional[str] = None
    notification_sound_muted: bool = False
    company_timezone: Optional[str] = None
    companies: List[CompanyMembershipOut] = Field(default_factory=list)


class SubscriptionReceiptResponse(BaseModel):
    id: int
    ref_id: str
    company_id: int
    company_name: Optional[str] = None
    user_email: Optional[str] = None
    subscription_tier: str
    amount: float
    period_days: int
    status: str
    period_start: Optional[datetime] = None
    period_end: Optional[datetime] = None
    paid_at: Optional[datetime] = None
    created_at: datetime

    class Config:
        from_attributes = True


class TrialStartedOut(BaseModel):
    started: bool = False
    days: Optional[int] = None
    ends_at: Optional[datetime] = None
    reason: Optional[str] = None


class SignupResponse(BaseModel):
    user: UserResponse
    receipt: SubscriptionReceiptResponse
    email_verification_required: bool = False
    trial: TrialStartedOut = Field(default_factory=TrialStartedOut)
    company_login_id: Optional[str] = None


class ReceiptPublicResponse(BaseModel):
    ref_id: str
    company_name: str
    subscription_tier: str
    amount: float
    period_days: int
    billing_cycle: str = "monthly"
    status: str
    created_at: datetime
    trial_ends_at: Optional[datetime] = None
    # Company subscription state, so the page can say what actually happened at checkout
    # (card saved for a trial vs. charged) and when the next charge falls.
    subscription_status: Optional[str] = None
    next_payment_date: Optional[datetime] = None
    card_on_file: bool = False
    company_login_id: Optional[str] = None


class BillingSettingsResponse(BaseModel):
    yearly_discount_percent: float
    yearly_discount_coupon_id: str
    payment_failed_lock_retries: int


class BillingSettingsPatch(BaseModel):
    yearly_discount_percent: float | None = None
    payment_failed_lock_retries: int | None = None


class BillingReceiptResponse(BaseModel):
    id: int
    receipt_number: str
    amount: float
    currency: str
    plan_name: str | None = None
    billing_cycle: str | None = None
    payment_method_last4: str | None = None
    invoice_url: str | None = None
    next_renewal_date: str | None = None
    paid_at: str | None = None


class AdminCouponCreate(BaseModel):
    percent_off: float | None = None
    amount_off: int | None = None
    duration: str = "once"
    max_redemptions: int | None = None


class AdminResetPassword(BaseModel):
    new_password: str

    @field_validator("new_password")
    @classmethod
    def password_rules(cls, v: str) -> str:
        return validate_password_strength(v)


class AdminSidebarPatch(BaseModel):
    sidebar_modules: List[str]


class AdminUserActivePatch(BaseModel):
    is_active: bool


class AdminUserListItem(BaseModel):
    id: int
    email: EmailStr
    full_name: str
    role: Optional[str] = None
    is_active: bool
    email_verified: bool = False
    created_at: datetime
    company_id: Optional[int] = None
    company_name: Optional[str] = None
    subscription_tier: Optional[str] = None
    subscription_status: Optional[str] = None
    enabled_modules: dict[str, bool] = Field(default_factory=dict)


class AdminCompanyUpdate(BaseModel):
    name: Optional[str] = None
    subscription_tier: Optional[str] = None
    subscription_status: Optional[str] = None
    subscription_end: Optional[datetime] = None
    billing_cycle: Optional[str] = None
    max_users: Optional[int] = None
    enabled_modules: Optional[dict[str, bool]] = None


class AdminModulesPatch(BaseModel):
    enabled_modules: dict[str, bool]


class PlanTierOut(BaseModel):
    tier: str
    name: Optional[str] = None
    description: Optional[str] = None
    custom: bool = False
    price_gbp: float
    max_guards: Optional[int] = None
    max_sites: Optional[int] = None
    max_users: Optional[int] = None
    features: dict[str, Any] = Field(default_factory=dict)
    trial_days: int = 30


class PlanTierUpdate(BaseModel):
    name: Optional[str] = Field(None, max_length=60)
    description: Optional[str] = Field(None, max_length=200)
    price_gbp: Optional[float] = Field(None, ge=0)
    max_guards: Optional[int] = None
    max_sites: Optional[int] = None
    max_users: Optional[int] = None
    features: Optional[dict[str, Any]] = None
    remove_features: Optional[list[str]] = None
    trial_days: Optional[int] = None


class PlanTierCreate(BaseModel):
    tier: str = Field(..., min_length=1, max_length=32)
    name: str = Field(..., min_length=1, max_length=60)
    description: str = Field("", max_length=200)
    price_gbp: float = Field(0, ge=0)
    max_guards: Optional[int] = None
    max_sites: Optional[int] = None
    max_users: Optional[int] = None
    features: Optional[dict[str, Any]] = None
    trial_days: Optional[int] = None


class PublicTrialConfigOut(BaseModel):
    """What the unauthenticated pricing/signup pages need to offer a trial."""

    enabled: bool = True
    default_days: Optional[int] = None
    require_card: bool = False
    eligible_tiers: List[str] = Field(default_factory=list)


class PackageFeatureOut(BaseModel):
    key: str
    label: str
    description: str = ""
    group: str = "apps"
    tenant_module: Optional[str] = None
    custom: bool = False


class PackageFeatureCreate(BaseModel):
    key: str
    label: str
    description: str = ""
    group: str = "apps"


class AdminUserDetail(BaseModel):
    id: int
    email: EmailStr
    full_name: str
    role: Optional[str] = None
    is_active: bool
    created_at: datetime
    company_id: Optional[int] = None
    company_name: Optional[str] = None
    subscription_tier: Optional[str] = None
    subscription_status: Optional[str] = None
    subscription_start: Optional[datetime] = None
    subscription_end: Optional[datetime] = None
    subscription_days_left: Optional[int] = None
    billing_cycle: Optional[str] = None
    max_users: Optional[int] = None
    user_count: Optional[int] = None
    enabled_modules: dict[str, bool] = Field(default_factory=dict)
    usage: dict[str, Any] = Field(default_factory=dict)
    sidebar_modules: List[str] = Field(default_factory=list)
    receipts: List[SubscriptionReceiptResponse] = Field(default_factory=list)


class SubscriptionInvoiceResponse(BaseModel):
    id: int
    invoice_number: str
    company_id: int
    company_name: Optional[str] = None
    tenant_email: Optional[str] = None
    subscription_tier: str
    billing_cycle: str
    period_start: Optional[datetime] = None
    period_end: Optional[datetime] = None
    due_date: date
    amount_ex_vat: float
    vat_amount: float
    total_amount: float
    amount_paid: float = 0
    status: str
    email_sent: bool = False
    sent_at: Optional[datetime] = None
    paid_at: Optional[datetime] = None
    created_at: datetime


class SubscriptionInvoiceStatusPatch(BaseModel):
    status: str


class SubscriptionInvoicePaymentPatch(BaseModel):
    amount: float


class LoginLogResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: Optional[int] = None
    email: Optional[str] = None
    full_name: Optional[str] = None
    company_id: Optional[int] = None
    login_at: datetime
    ip_address: Optional[str] = None
    user_agent: Optional[str] = None
    status: str


class PlatformAuditLogResponse(BaseModel):
    """One super-admin action, for the platform audit trail screen."""

    id: int
    actor_user_id: Optional[int] = None
    actor_email: Optional[str] = None
    action: str
    target_type: str
    target_id: Optional[int] = None
    target_label: Optional[str] = None
    company_id: Optional[int] = None
    company_name: Optional[str] = None
    before_json: Optional[str] = None
    after_json: Optional[str] = None
    note: Optional[str] = None
    ip_address: Optional[str] = None
    user_agent: Optional[str] = None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class CompanyBase(BaseModel):
    name: str


class CompanyResponse(CompanyBase):
    id: int
    login_id: Optional[str] = None
    admin_id: int
    subscription_tier: Optional[str] = None
    subscription_status: Optional[str] = None
    subscription_start: Optional[datetime] = None
    subscription_end: Optional[datetime] = None
    billing_cycle: Optional[str] = None
    max_users: Optional[int] = None
    created_at: datetime

    class Config:
        from_attributes = True


class CompanyAdminResponse(CompanyBase):
    id: int
    login_id: Optional[str] = None
    admin_id: int
    subscription_tier: Optional[str] = None
    subscription_status: Optional[str] = None
    subscription_start: Optional[datetime] = None
    subscription_end: Optional[datetime] = None
    billing_cycle: Optional[str] = None
    max_users: Optional[int] = None
    user_count: Optional[int] = None
    enabled_modules: dict[str, bool] = Field(default_factory=dict)
    usage: dict[str, Any] = Field(default_factory=dict)
    account_status: Optional[str] = "active"
    locked_at: Optional[datetime] = None
    locked_reason: Optional[str] = None
    archived_at: Optional[datetime] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    trial: Optional[dict[str, Any]] = None
    created_at: datetime


class AdminDashboardResponse(BaseModel):
    total_companies: int
    active_subscriptions: int
    total_invoices: int
    paid_invoices: int
    unpaid_invoices: int
    overdue_invoices: int
    partial_invoices: int
    outstanding_balance: float
    total_collected: float
    platform_usage: dict[str, Any] = Field(default_factory=dict)
    inactive_tenants: Optional[int] = None
    new_tenants_7d: Optional[int] = None
    active_users: Optional[int] = None
    locked_accounts: Optional[int] = None
    trial_subscriptions: Optional[int] = None
    expiring_subscriptions: Optional[int] = None
    open_tickets: Optional[int] = None
    sla_breaches: Optional[int] = None
    critical_errors: Optional[int] = None
    failed_jobs: Optional[int] = None


class CompanyProfileUpdate(BaseModel):
    name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    address: Optional[str] = None
    postcode: Optional[str] = None
    address_line_2: Optional[str] = None
    town_city: Optional[str] = None
    county: Optional[str] = None
    country: Optional[str] = None
    website: Optional[str] = None
    registration_number: Optional[str] = None
    vat_number: Optional[str] = None
    account_name: Optional[str] = None
    bank_name: Optional[str] = None
    sort_code: Optional[str] = None
    account_number: Optional[str] = None
    iban: Optional[str] = None
    swift_code: Optional[str] = None


class CompanyProfileResponse(BaseModel):
    id: int
    login_id: Optional[str] = None
    name: str
    email: Optional[str] = None
    phone: Optional[str] = None
    address: Optional[str] = None
    postcode: Optional[str] = None
    address_line_2: Optional[str] = None
    town_city: Optional[str] = None
    county: Optional[str] = None
    country: Optional[str] = None
    website: Optional[str] = None
    registration_number: Optional[str] = None
    vat_number: Optional[str] = None
    logo_url: Optional[str] = None
    account_name: Optional[str] = None
    bank_name: Optional[str] = None
    sort_code: Optional[str] = None
    account_number: Optional[str] = None
    iban: Optional[str] = None
    swift_code: Optional[str] = None

class GuardBase(BaseModel):
    full_name: Optional[str] = None
    title: Optional[str] = None
    first_name: Optional[str] = None
    middle_name: Optional[str] = None
    last_name: Optional[str] = None
    gender: Optional[str] = None
    ethnicity: Optional[str] = None
    date_of_birth: Optional[date] = None
    email: Optional[EmailStr] = None
    phone: Optional[str] = None
    work_phone: Optional[str] = None
    job_title: Optional[str] = None
    employment_start_date: Optional[date] = None
    probation_end_date: Optional[date] = None
    # --- Employee Profile: Personal tab ---
    personal_email: Optional[EmailStr] = None
    home_phone: Optional[str] = None
    work_extension: Optional[str] = None
    covid_vaccinated: Optional[str] = None
    medical_notes: Optional[str] = None
    # --- Employee Profile: Employment tab ---
    contract_type: Optional[str] = None
    working_location: Optional[str] = None
    reports_to: Optional[str] = None
    probation_required: Optional[bool] = None
    notice_period: Optional[str] = None
    salary_amount: Optional[float] = None
    salary_rate: Optional[str] = None
    salary_frequency: Optional[str] = None
    # Salaried vs non-salaried pay structure (separate from employee_type fixed/variable).
    employment_pay_type: Optional[str] = None
    pay_method: Optional[str] = None
    hourly_rate: Optional[float] = None
    per_job_rate: Optional[float] = None
    payroll_number: Optional[str] = None
    pension_scheme: Optional[str] = None
    pension_contribution: Optional[str] = None
    external_reference: Optional[str] = None
    employee_notes: Optional[str] = None
    sickness_entitlement_hrs: Optional[int] = None
    sickness_entitlement_mins: Optional[int] = None
    # --- Termination: a leaving date, not an archive. See Guard.is_terminated. ---
    termination_date: Optional[date] = None
    termination_reason: Optional[str] = None
    termination_notes: Optional[str] = None
    address_line_1: Optional[str] = None
    address_line_2: Optional[str] = None
    address_line_3: Optional[str] = None
    town_city: Optional[str] = None
    county: Optional[str] = None
    postcode: Optional[str] = None
    country: Optional[str] = None
    address: Optional[str] = None
    emergency_first_name: Optional[str] = None
    emergency_last_name: Optional[str] = None
    emergency_mobile: Optional[str] = None
    emergency_home_phone: Optional[str] = None
    emergency_work_phone: Optional[str] = None
    emergency_relationship: Optional[str] = None
    emergency_address_line_1: Optional[str] = None
    emergency_address_line_2: Optional[str] = None
    emergency_address_line_3: Optional[str] = None
    emergency_town_city: Optional[str] = None
    emergency_county: Optional[str] = None
    emergency_postcode: Optional[str] = None
    emergency_country: Optional[str] = None
    bank_account_name: Optional[str] = None
    bank_name: Optional[str] = None
    bank_branch: Optional[str] = None
    bank_account_number: Optional[str] = None
    bank_sort_code: Optional[str] = None
    tax_code: Optional[str] = None
    ni_number: Optional[str] = None
    passport_number: Optional[str] = None
    passport_country: Optional[str] = None
    passport_expiry_date: Optional[date] = None
    license_number: Optional[str] = None
    driving_licence_country: Optional[str] = None
    driving_licence_class: Optional[str] = None
    driving_licence_expiry_date: Optional[date] = None
    holiday_jurisdiction: Optional[str] = None
    employee_type: Optional[str] = None
    working_time_pattern: Optional[str] = None
    company_full_time_week_hrs: Optional[int] = None
    company_full_time_week_mins: Optional[int] = None
    entitlement_unit: Optional[str] = None
    contracted_week_hrs: Optional[int] = None
    contracted_week_mins: Optional[int] = None
    average_day_hrs: Optional[int] = None
    average_day_mins: Optional[int] = None
    annual_leave_equivalent_hrs: Optional[int] = None
    annual_leave_equivalent_mins: Optional[int] = None
    leave_year_start_day: Optional[int] = None
    leave_year_start_month: Optional[int] = None
    leave_entitlement_hrs: Optional[int] = None
    leave_entitlement_mins: Optional[int] = None
    leave_allowance_hrs: Optional[int] = None
    leave_allowance_mins: Optional[int] = None
    badge_number: Optional[str] = None
    sia_number: Optional[str] = None
    sia_expiry_date: Optional[date] = None
    visa_status: Optional[str] = None
    visa_expiry_date: Optional[date] = None
    share_code: Optional[str] = None
    share_code_expiry_date: Optional[date] = None
    rtw_status: Optional[str] = None
    employment_history: Optional[str] = None
    dbs_status: Optional[str] = None
    main_contractor_id: Optional[int] = None
    sub_contractor_id: Optional[int] = None
    contractor_id: Optional[UUID] = None
    weekly_contracted_hours: Optional[float] = 40.0
    service_area: Optional[str] = None
    nearby_areas: Optional[str] = None
    has_car: Optional[bool] = False
    available_days: Optional[str] = None
    availability_timing: Optional[str] = None
    pay_frequency: Optional[str] = "weekly"

    @model_validator(mode="before")
    @classmethod
    def normalize_guard(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        d = dict(data)
        for k, v in list(d.items()):
            if v == "":
                d[k] = None
        fn = (d.get("first_name") or "").strip()
        ln = (d.get("last_name") or "").strip()
        if fn or ln:
            parts = [d.get("title"), fn, (d.get("middle_name") or "").strip() or None, ln]
            d["full_name"] = " ".join(p for p in parts if p)
        hrs = d.get("contracted_week_hrs")
        mins = d.get("contracted_week_mins")
        if (hrs or 0) > 0 or (mins or 0) > 0:
            d["weekly_contracted_hours"] = float(hrs or 0) + float(mins or 0) / 60.0
        lines = [d.get("address_line_1"), d.get("address_line_2"), d.get("address_line_3"), d.get("town_city"), d.get("county"), d.get("postcode"), d.get("country")]
        joined = ", ".join(x.strip() for x in lines if x and str(x).strip())
        if joined and not d.get("address"):
            d["address"] = joined
        return d

    @model_validator(mode="after")
    def require_identity(self) -> "GuardBase":
        if not (self.full_name or "").strip():
            if not ((self.first_name or "").strip() and (self.last_name or "").strip()):
                raise ValueError("First name and last name are required")
        return self

    @model_validator(mode="after")
    def validate_employment_pay(self) -> "GuardBase":
        pay_type = (self.employment_pay_type or "").strip().lower() or None
        if pay_type and pay_type not in ("salaried", "non_salaried"):
            raise ValueError("Employment type must be salaried or non_salaried")
        method = (self.pay_method or "").strip().lower() or None
        if method and method not in ("per_hour", "per_job"):
            raise ValueError("Payment method must be per_hour or per_job")
        if pay_type == "salaried":
            if self.salary_amount is not None and self.salary_amount < 0:
                raise ValueError("Salary cannot be negative")
            if self.weekly_contracted_hours is not None and self.weekly_contracted_hours < 0:
                raise ValueError("Weekly hours cannot be negative")
        if pay_type == "non_salaried":
            if method == "per_hour" and self.hourly_rate is not None and self.hourly_rate < 0:
                raise ValueError("Hourly rate cannot be negative")
            if method == "per_job" and self.per_job_rate is not None and self.per_job_rate < 0:
                raise ValueError("Per job rate cannot be negative")
        return self

class GuardByName(BaseModel):
    full_name: str = Field(min_length=2, max_length=120)

    @field_validator("full_name", mode="before")
    @classmethod
    def _tidy(cls, v):
        return " ".join(v.split()) if isinstance(v, str) else v


class GuardCreate(GuardBase):
    # Opt-in portal login created alongside the staff record. When set, `email` becomes
    # the login username, so it is required too (enforced in create_guard). Declared here
    # rather than on GuardBase so they never appear on GuardResponse.
    create_login: bool = False
    login_password: Optional[str] = None
    # What the new login signs in with: the email or the mobile number above.
    login_with: Literal["email", "phone"] = "email"

    @field_validator("login_password")
    @classmethod
    def login_password_rules(cls, v: Optional[str]) -> Optional[str]:
        if v is None or v == "":
            return None
        return validate_password_strength(v)

class GuardResponse(GuardBase):
    id: int
    # Generated by the server, so it is only ever returned, never accepted.
    staff_id: Optional[str] = None
    # True only in the reply to a create whose new login was linked to one another company
    # already has (it keeps that login's password, not the one sent).
    portal_login_linked_existing: bool = False
    company_id: int
    full_name: str
    created_at: datetime
    photo_url: Optional[str] = None
    # Set only on archived (soft-deleted) records; null on everything in the normal lists.
    deleted_at: Optional[datetime] = None

    class Config:
        from_attributes = True

_CC_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _clean_cc_emails(v):
    """Comma/semicolon/space separated addresses -> 'a@x.com, b@y.com' (max 10), or None."""
    if v is None:
        return None
    parts = v if isinstance(v, (list, tuple)) else re.split(r"[,;\s]+", str(v))
    seen, out = set(), []
    for a in parts:
        a = (a or "").strip()
        if not a or a.lower() in seen:
            continue
        if not _CC_EMAIL_RE.match(a):
            raise ValueError(f"'{a}' is not a valid email address")
        seen.add(a.lower())
        out.append(a)
    if len(out) > 10:
        raise ValueError("Up to 10 CC addresses")
    return ", ".join(out) or None


class SiteBase(BaseModel):
    name: str
    color: Optional[str] = "#3b82f6"
    client_id: Optional[int] = None
    address: Optional[str] = None
    town_city: Optional[str] = None
    county: Optional[str] = Field(default=None, max_length=100)
    postcode: Optional[str] = None
    # Registered company name and billing address printed under "Bill to" on the site's
    # invoices; blank uses the client's, then the site's own name / address.
    billing_name: Optional[str] = Field(default=None, max_length=200)
    # Street lines of the billing address; town, county and postcode follow on their own.
    invoice_address: Optional[str] = Field(default=None, max_length=500)
    billing_town_city: Optional[str] = Field(default=None, max_length=200)
    billing_county: Optional[str] = Field(default=None, max_length=100)
    billing_postcode: Optional[str] = Field(default=None, max_length=20)
    address_line_2: Optional[str] = Field(default=None, max_length=200)
    country: Optional[str] = Field(default=None, max_length=100)
    billing_address_line_2: Optional[str] = Field(default=None, max_length=200)
    billing_country: Optional[str] = Field(default=None, max_length=100)
    contact_person: Optional[str] = None
    contact_email: Optional[EmailStr] = None
    # Copied in on every invoice email for this site (comma-separated, max 10).
    invoice_cc_emails: Optional[str] = None
    contact_phone: Optional[str] = None
    contract_start_date: Optional[date] = None
    contract_end_date: Optional[date] = None
    site_type: int = Field(ge=1, le=2, description="1=Regular, 2=Ad-hoc")
    reference: Optional[str] = Field(default=None, max_length=200)
    default_hourly_rate: Optional[float] = None
    staff_hourly_rate: Optional[float] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    geofence_radius_m: Optional[float] = Field(default=None, ge=20, le=5000)
    main_contractor_id: Optional[int] = None
    sub_contractor_id: Optional[int] = None
    contractor_id: Optional[UUID] = None
    # Bullet / sub-point site briefing shown to assigned staff on mobile and web.
    assignment_instructions: Optional[str] = Field(default=None, max_length=20000)

    @model_validator(mode="after")
    def staff_rate_not_above_site_rate(self):
        staff = self.staff_hourly_rate
        site = self.default_hourly_rate
        if staff is not None and site is not None and staff > site:
            raise ValueError("Staff rate cannot be greater than site rate")
        return self

class SiteCreate(SiteBase):
    # Capped on the way in only. SiteResponse keeps SiteBase's plain str so sites
    # saved before this limit existed still serialise.
    name: SiteNameStr
    # Opt-in portal login created alongside the site, pinned to just this site. Mirrors
    # ClientCreate.create_login, but the login identity is given explicitly rather than
    # reusing contact_email/contact_person: the site contact is often the guard supervisor
    # or a landlord, not the person who should get portal access.
    create_login: bool = False
    login_email: Optional[EmailStr] = Field(default=None, max_length=EMAIL_MAX)
    login_full_name: Optional[str] = Field(default=None, max_length=100)
    login_password: Optional[str] = None

    @field_validator("invoice_cc_emails", mode="before")
    @classmethod
    def _cc_emails(cls, v):
        return _clean_cc_emails(v)

    @field_validator("login_password")
    @classmethod
    def login_password_rules(cls, v: Optional[str]) -> Optional[str]:
        if v is None or v == "":
            return None
        return validate_password_strength(v)

class SiteResponse(SiteBase):
    id: int
    company_id: int
    created_at: datetime
    # Set only on archived (soft-deleted) records; null on everything in the normal lists.
    deleted_at: Optional[datetime] = None
    # True when the current user has acknowledged the current instructions text.
    instructions_acknowledged: bool = False

    class Config:
        from_attributes = True


class SiteInstructionAckRequest(BaseModel):
    acknowledged: bool = True

class AssignmentBase(BaseModel):
    guard_id: int
    site_id: int
    date: date
    shift_start: Optional[str] = None
    shift_end: Optional[str] = None
    break_minutes: Optional[int] = 0
    shift_type: Optional[str] = "morning"
    shift_rate: Optional[float] = None
    # "hourly" (rate per hour) or "per_job" (rate paid once); None follows the staff profile.
    pay_type: Optional[Literal["hourly", "per_job"]] = None
    rota_plan_id: Optional[int] = None

class AssignmentCreate(AssignmentBase):
    pass

class AssignmentResponse(AssignmentBase):
    id: int
    created_at: datetime
    
    class Config:
        from_attributes = True

class OpenShiftResponse(BaseModel):
    """A shift on a rota's Open shifts row: work with nobody on it yet."""

    key: str
    rota_plan_id: int
    rota_name: str
    site_id: Optional[int] = None
    site_name: str
    date: date
    shift_start: str
    shift_end: str
    break_minutes: int = 0
    shift_type: Optional[str] = None
    notes: str = ""


class RotaPlanCreate(BaseModel):
    name: RequiredShortTextStr
    start_date: date
    day_count: int
    view_mode: str = "table"
    budget: float = 0
    planner_data: Optional[str] = None

class RotaPlanCopy(BaseModel):
    name: RequiredShortTextStr
    start_date: date
    day_count: Optional[int] = None
    view_mode: Optional[str] = None
    budget: Optional[float] = None
    # When false (default), attendance, notes, OT, early finish are not copied
    include_attendance_and_notes: bool = False

class RotaPlanUpdate(BaseModel):
    name: Optional[str] = None
    view_mode: Optional[str] = None
    budget: Optional[float] = None
    planner_data: Optional[str] = None
    status: Optional[str] = None
    day_count: Optional[int] = None
    start_date: Optional[date] = None
    is_undo: Optional[bool] = None
    undo_of: Optional[str] = None

class RotaPlanListItem(BaseModel):
    id: int
    name: str
    start_date: date
    end_date: date
    day_count: int
    view_mode: str
    budget: float
    status: str
    shift_count: int = 0
    staff_count: int = 0
    # The sites (and their clients) this rota actually puts people on, so the list can
    # say who the work is for without opening each rota. Derived: from the assignments
    # for a published rota, from the planner's own shift site names for a draft.
    site_names: List[str] = Field(default_factory=list)
    client_names: List[str] = Field(default_factory=list)
    # Shifts already past with no attendance recorded. These are silently unpaid, so the
    # rota list flags them rather than letting payroll be the first to notice.
    unmarked_attendance_count: int = 0
    # Staff on a published rota whose own shifts were never published. Publishing is
    # per-employee, so "Published" does not mean everyone on it was sent.
    unpublished_staff_count: int = 0
    # Shifts on the planner grid. shift_count is what reached staff (published
    # assignments) on a published rota, so shift_count / planned is the coverage.
    planned_shift_count: int = 0
    created_at: datetime
    updated_at: Optional[datetime] = None
    published_at: Optional[datetime] = None

    class Config:
        from_attributes = True

class RotaPlanDetail(RotaPlanListItem):
    planner_data: Optional[str] = None
    published_guard_ids: List[int] = Field(default_factory=list)
    # Rows whose staff record was permanently deleted: their shifts cannot be published.
    missing_staff_ids: List[int] = Field(default_factory=list)

class RotaPlanPublishResult(BaseModel):
    created: int
    skipped: int
    errors: List[str] = Field(default_factory=list)
    published_guard_ids: List[int] = Field(default_factory=list)

class PlannerExportRequest(BaseModel):
    planner_data: str
    format: str = "pdf"

class RotaResponse(BaseModel):
    guard_id: int
    guard_name: str
    site_id: int
    site_name: str
    # Derived from the site so mobile Shifts filters can list clients without a
    # second round-trip. Optional for open / unlinked sites.
    client_id: Optional[int] = None
    client_name: Optional[str] = None
    date: date
    shift_start: Optional[str] = None
    shift_end: Optional[str] = None
    break_minutes: Optional[int] = None
    shift_type: Optional[str] = None

    class Config:
        from_attributes = True


class RotaDetailResponse(BaseModel):
    id: int
    guard_id: int
    guard_name: str
    site_id: int
    site_name: str
    client_id: Optional[int] = None
    client_name: Optional[str] = None
    date: date
    shift_start: Optional[str] = None
    # Current end: the approved overtime finish when one has been recorded, otherwise
    # the scheduled end. ``scheduled_end`` keeps the original rota finish for audit.
    shift_end: Optional[str] = None
    scheduled_end: Optional[str] = None
    overtime_end: Optional[str] = None
    has_overtime: bool = False
    break_minutes: int = 0
    shift_type: str = "morning"
    hours: float = 0
    actual_hours: Optional[float] = None
    payable_hours: Optional[float] = None
    attendance_status: str
    # Whether anyone recorded attendance for this shift. A past shift with no record
    # reports attendance_status "absent" exactly like a marked absence, so this is the
    # only way to spot a mark that was forgotten rather than made.
    attendance_marked: bool = False
    rota_plan_id: Optional[int] = None
    late_minutes: Optional[int] = None
    # The rate stored on the shift itself. Optional so older callers are unaffected.
    shift_rate: Optional[float] = None
    # "hourly" or "per_job". None on shifts saved before job types existed.
    pay_type: Optional[str] = None
    # Hours agreed for payment on a paid cancellation. ``hours`` stays the shift's own
    # span so rota and staff reports keep reporting what was rota'd.
    paid_hours: Optional[float] = None
    # Hours agreed with the client for billing on a paid cancellation.
    client_hours: Optional[float] = None
    # Why the shift is "cancelled" / "cancelled_paid"; see services/cancel_reasons.
    cancel_reason: Optional[str] = None
    note: Optional[str] = None
    gps_verified: Optional[bool] = None

    class Config:
        from_attributes = True


class PayrollPreviewShift(BaseModel):
    """One rota'd shift, with whether it is payable and why."""

    assignment_id: int
    guard_id: int
    guard_name: str = ""
    date: date
    site_id: Optional[int] = None
    site_name: str = ""
    shift_start: Optional[str] = None
    shift_end: Optional[str] = None
    break_minutes: int = 0
    hours: float = 0
    attendance_status: str
    # False only when this shift needs a mark and has not got one: it has already been
    # and gone, is a published assignment, and nobody recorded attendance. A future shift
    # is not overdue, so it reports True.
    attendance_marked: bool = True
    late_minutes: Optional[int] = None
    shift_rate: Optional[float] = None
    # "hourly" pays shift_rate per hour; "per_job" pays it once for the shift.
    pay_type: Optional[str] = None
    rota_plan_id: Optional[int] = None
    # Set on a paid cancellation, where ``hours`` is the agreed figure rather than the
    # shift's span. ``scheduled_hours`` keeps the span for reference.
    paid_hours: Optional[float] = None
    client_hours: Optional[float] = None
    # Why the shift is "cancelled" / "cancelled_paid"; see services/cancel_reasons.
    cancel_reason: Optional[str] = None
    scheduled_hours: float = 0
    payable: bool = False
    amount: float = 0
    note: Optional[str] = None


class PayrollPreviewSite(BaseModel):
    site_id: Optional[int] = None
    site_name: str = ""
    shifts: int = 0
    rota_hours: float = 0
    attended_hours: float = 0
    unattended_hours: float = 0
    # Not worked yet: a future shift with no mark is neither paid nor missed.
    upcoming_hours: float = 0
    # The subset of unattended work that is unpaid only because nobody marked it.
    unmarked_shifts: int = 0
    unmarked_hours: float = 0
    amount: float = 0


class PayrollPreviewEmployee(BaseModel):
    guard_id: int
    guard_name: str
    shifts: int = 0
    rota_hours: float = 0
    attended_hours: float = 0
    unattended_hours: float = 0
    upcoming_hours: float = 0
    unmarked_shifts: int = 0
    unmarked_hours: float = 0
    amount: float = 0


class PayrollPreviewResponse(BaseModel):
    # None means every employee; the by_employee rows carry the split in that case.
    guard_id: Optional[int] = None
    guard_name: str = "All employees"
    period_start: date
    period_end: date
    total_shifts: int = 0
    attended_shifts: int = 0
    # Everything rota'd in the period, against what attendance says was actually worked.
    rota_hours: float = 0
    attended_hours: float = 0
    unattended_hours: float = 0
    # Pay follows attendance; rota_amount is the same sum over every rota'd shift, so the
    # difference between the two is exactly what the unattended shifts would have cost.
    amount: float = 0
    rota_amount: float = 0
    upcoming_shifts: int = 0
    upcoming_hours: float = 0
    # What the missed (past, not paid) shifts would have cost; upcoming work is excluded.
    held_back_amount: float = 0
    shifts_missing_rate: int = 0
    # Shifts that have been and gone with no attendance recorded at all. These are held
    # back from pay indistinguishably from real absences, so they are counted separately
    # and surfaced before payroll is generated.
    unmarked_shifts: int = 0
    unmarked_hours: float = 0
    unmarked_employee_count: int = 0
    employee_count: int = 0
    by_employee: List[PayrollPreviewEmployee] = []
    by_site: List[PayrollPreviewSite] = []
    shifts: List[PayrollPreviewShift] = []


class RotaSummaryRow(BaseModel):
    guard_id: int
    guard_name: str
    total_hours: float
    late_arrivals: int
    overtime_hours: float
    committed_hours: float

    class Config:
        from_attributes = True


class ClientBase(BaseModel):
    name: str
    email: Optional[EmailStr] = None
    # Copied in on every invoice email for this client (comma-separated, max 10).
    invoice_cc_emails: Optional[str] = None
    phone: Optional[str] = None
    address: Optional[str] = None
    town_city: Optional[str] = None
    county: Optional[str] = Field(default=None, max_length=100)
    postcode: Optional[str] = None
    # Registered company name and billing address used on invoices (the trading
    # name / address above stay on the rota). Blank falls back to name / address.
    billing_name: Optional[str] = Field(default=None, max_length=200)
    # Street lines of the billing address; town, county and postcode follow on their own.
    billing_address: Optional[str] = Field(default=None, max_length=500)
    billing_town_city: Optional[str] = Field(default=None, max_length=200)
    billing_county: Optional[str] = Field(default=None, max_length=100)
    billing_postcode: Optional[str] = Field(default=None, max_length=20)
    address_line_2: Optional[str] = Field(default=None, max_length=200)
    country: Optional[str] = Field(default=None, max_length=100)
    billing_address_line_2: Optional[str] = Field(default=None, max_length=200)
    billing_country: Optional[str] = Field(default=None, max_length=100)
    contact_person: Optional[str] = None
    double_rate_special_days: bool = False
    contract_start_date: Optional[date] = None
    contract_end_date: Optional[date] = None
    # Whether you still work with them; null (older records) reads as active.
    status: Optional[Literal["active", "inactive"]] = None
    # General customer details.
    customer_type: Optional[Literal["business", "individual"]] = None
    mobile: Optional[str] = Field(default=None, max_length=50)
    website: Optional[str] = Field(default=None, max_length=255)
    vat_number: Optional[str] = Field(default=None, max_length=50)
    company_number: Optional[str] = Field(default=None, max_length=50)
    payment_terms_days: Optional[int] = Field(default=None, ge=0, le=365)
    notes: Optional[str] = Field(default=None, max_length=5000)
    # Who referred this client, and its colour in lists (as on sites).
    reference: Optional[str] = Field(default=None, max_length=200)
    color: Optional[str] = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")

    @field_validator("color", "reference", mode="before")
    @classmethod
    def _blank_to_none(cls, v):
        return (v.strip() or None) if isinstance(v, str) else v


class SpecialDayCreate(BaseModel):
    date: date
    label: RequiredShortTextStr


class SpecialDayResponse(BaseModel):
    id: int
    company_id: int
    date: date
    label: str

    class Config:
        from_attributes = True


class SeedUkYear(BaseModel):
    year: int


class ClientCreate(ClientBase):
    # Tightened on input only; ClientResponse keeps ClientBase's plain str.
    # 100 to match clientSchema in frontend/lib/validation.ts — a tighter cap here
    # would 422 input the UI accepted.
    name: CompanyNameStr
    # Opt-in portal login created alongside the client record. When set, `email` becomes
    # the login username, so it is required too (enforced in create_client).
    create_login: bool = False
    login_password: Optional[str] = None

    @field_validator("invoice_cc_emails", mode="before")
    @classmethod
    def _cc_emails(cls, v):
        return _clean_cc_emails(v)

    @field_validator("login_password")
    @classmethod
    def login_password_rules(cls, v: Optional[str]) -> Optional[str]:
        if v is None or v == "":
            return None
        return validate_password_strength(v)

class ClientResponse(ClientBase):
    id: int
    company_id: int
    created_at: datetime
    # Set only on archived (soft-deleted) records; null on everything in the normal lists.
    deleted_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class ClientRenewContract(BaseModel):
    new_end_date: date
    note: Optional[str] = None


class ClientContractRenewalResponse(BaseModel):
    id: int
    client_id: int
    previous_end_date: Optional[date] = None
    new_end_date: date
    note: Optional[str] = None
    user_id: Optional[int] = None
    created_at: datetime

    class Config:
        from_attributes = True


class ContractExpiryAlert(BaseModel):
    client_id: int
    client_name: str
    contract_end_date: date

class MainContractorBase(BaseModel):
    name: str
    contact_person: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[EmailStr] = None
    address: Optional[str] = None
    town_city: Optional[str] = None
    postcode: Optional[str] = None
    registration_number: Optional[str] = None
    contract_start_date: Optional[date] = None
    contract_end_date: Optional[date] = None
    status: str = "active"


class MainContractorCreate(MainContractorBase):
    # Tightened on input only; the Response model keeps the base's plain str.
    # 100 to match mainContractorSchema in frontend/lib/validation.ts.
    name: CompanyNameStr


class MainContractorResponse(MainContractorBase):
    id: int
    company_id: int
    created_at: datetime

    class Config:
        from_attributes = True


class SubContractorBase(BaseModel):
    name: str
    contact_person: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[EmailStr] = None
    address: Optional[str] = None
    town_city: Optional[str] = None
    postcode: Optional[str] = None
    registration_number: Optional[str] = None
    contract_start_date: Optional[date] = None
    contract_end_date: Optional[date] = None
    status: str = "active"


class SubContractorCreate(SubContractorBase):
    main_contractor_id: int
    # Tightened on input only; the Response model keeps the base's plain str.
    name: CompanyNameStr


class SubContractorResponse(SubContractorBase):
    id: int
    company_id: int
    main_contractor_id: Optional[int] = None
    created_at: datetime

    @model_validator(mode='before')
    @classmethod
    def _map_license(cls, data):
        if isinstance(data, dict):
            return data
        if getattr(data, '__tablename__', None) == 'sub_contractors':
            reg = getattr(data, 'registration_number', None) or getattr(data, 'license_number', None)
            return {
                'id': data.id,
                'company_id': data.company_id,
                'main_contractor_id': getattr(data, 'main_contractor_id', None),
                'name': data.name,
                'contact_person': data.contact_person,
                'phone': data.phone,
                'email': data.email,
                'address': data.address,
                'registration_number': reg,
                'contract_start_date': getattr(data, 'contract_start_date', None),
                'contract_end_date': getattr(data, 'contract_end_date', None),
                'status': getattr(data, 'status', None) or 'active',
                'created_at': data.created_at,
            }
        return data

    class Config:
        from_attributes = True

class EmailRequest(BaseModel):
    to_email: str
    subject: str
    body: str


class EmailTestRequest(BaseModel):
    to_email: str
    subject: Optional[str] = None
    body: Optional[str] = None


class EmailConfigResponse(BaseModel):
    smtp_configured: bool
    mail_server: Optional[str] = None
    mail_port: Optional[int] = None
    mail_username: Optional[str] = None
    password_set: bool = False
    mail_from: Optional[str] = None
    mail_from_name: Optional[str] = None
    mail_cc_email: Optional[str] = None
    # Where a copy of every sent email is filed so it shows in the user's Sent folder.
    imap_server: Optional[str] = None
    imap_port: Optional[int] = None
    imap_sent_folder: Optional[str] = None
    save_to_sent: bool = True
    templates: dict[str, str] = Field(default_factory=dict)
    enabled: bool = True
    triggers: dict[str, bool] = Field(default_factory=dict)
    trigger_catalog: list[dict[str, str]] = Field(default_factory=list)


class EmailConfigUpdate(BaseModel):
    templates: Optional[dict[str, str]] = None
    triggers: Optional[dict[str, bool]] = None
    mail_server: Optional[str] = None
    mail_port: Optional[int] = None
    mail_username: Optional[str] = None
    mail_password: Optional[str] = None
    mail_from: Optional[str] = None
    mail_from_name: Optional[str] = None
    # Always copied on invoice emails; "" clears it.
    mail_cc_email: Optional[str] = Field(default=None, max_length=254)
    # "" clears each; blank host/port/folder mean "work it out from the SMTP host".
    imap_server: Optional[str] = Field(default=None, max_length=255)
    imap_port: Optional[int] = Field(default=None, ge=0, le=65535)  # 0 clears
    imap_sent_folder: Optional[str] = Field(default=None, max_length=255)
    save_to_sent: Optional[bool] = None


class EmailLogResponse(BaseModel):
    id: int
    recipient: str
    subject: Optional[str] = None
    template_key: Optional[str] = None
    status: str
    sent_at: datetime

    class Config:
        from_attributes = True


class SmtpConfigResponse(BaseModel):
    mail_server: str = ""
    mail_port: int = 587
    mail_from: str = ""
    mail_from_name: str = ""
    mail_use_tls: bool = True
    mail_username: str = ""
    username_set: bool = False
    password_set: bool = False
    configured: bool = False


class SmtpConfigUpdate(BaseModel):
    mail_server: Optional[str] = None
    mail_port: Optional[int] = None
    mail_username: Optional[str] = None
    mail_password: Optional[str] = None
    mail_from: Optional[str] = None
    mail_from_name: Optional[str] = None
    mail_use_tls: Optional[bool] = None


class SmtpTestRequest(StrictModel):
    to_email: EmailStr


class SmtpTestResponse(BaseModel):
    ok: bool
    code: str
    message: str
    mail_server: Optional[str] = None
    mail_port: Optional[int] = None


class GuardDocumentBase(BaseModel):
    document_type: str
    file_path: Optional[str] = None
    file_name: Optional[str] = None
    expiry_date: Optional[date] = None

class GuardDocumentCreate(GuardDocumentBase):
    # Tightened on input only; GuardDocumentResponse keeps the base's plain str.
    document_type: RequiredShortTextStr

class GuardDocumentCreateFlat(GuardDocumentBase):
    guard_id: int
    document_type: RequiredShortTextStr

class GuardDocumentResponse(GuardDocumentBase):
    id: int
    guard_id: int
    created_at: datetime

    class Config:
        from_attributes = True

class GuardRateBase(BaseModel):
    hourly_rate: float
    effective_from: date

class GuardRateCreate(GuardRateBase):
    pass

class GuardRateResponse(GuardRateBase):
    id: int
    guard_id: int
    created_at: datetime

    class Config:
        from_attributes = True

class SiteRateBase(BaseModel):
    shift_type: str = "morning"
    hourly_rate: float

class SiteRateCreate(SiteRateBase):
    pass

class SiteRateResponse(SiteRateBase):
    id: int
    site_id: int
    created_at: datetime

    class Config:
        from_attributes = True

class AllowanceBase(BaseModel):
    name: str
    allowance_type: str = "fixed"
    amount: float
    in_payroll: bool = True
    in_invoice: bool = True

class AllowanceCreate(AllowanceBase):
    # Tightened on input only; AllowanceResponse keeps the base's plain str.
    # 255: this field uses the UI's default input cap, so anything lower would reject
    # values the form allows.
    name: RequiredShortTextStr

class AllowanceResponse(AllowanceBase):
    id: int
    company_id: int
    created_at: datetime

    class Config:
        from_attributes = True

class AttendanceBase(BaseModel):
    assignment_id: int
    guard_id: int
    booked_at: Optional[datetime] = None
    booked_off_at: Optional[datetime] = None
    status: Optional[str] = "on_time"
    note: Optional[str] = None
    # Only meaningful on status "cancelled_paid" (hours agreed for payment when a shift
    # was cancelled after pay had been agreed) or "last_min_cover" (last-minute booking: hours payable to staff).
    paid_hours: Optional[float] = None
    # Only meaningful on "cancelled_paid" / "last_min_cover": hours billed to the client.
    client_hours: Optional[float] = None
    # Why the shift is "cancelled" / "cancelled_paid"; see services/cancel_reasons.
    cancel_reason: Optional[str] = None

class AttendanceCreate(AttendanceBase):
    pass

class AttendanceUpdate(BaseModel):
    booked_at: Optional[datetime] = None
    booked_off_at: Optional[datetime] = None
    status: Optional[str] = None
    note: Optional[str] = None
    paid_hours: Optional[float] = None
    client_hours: Optional[float] = None
    # Why the shift is "cancelled" / "cancelled_paid"; see services/cancel_reasons.
    cancel_reason: Optional[str] = None

class AttendanceResponse(AttendanceBase):
    id: int
    created_at: datetime
    updated_at: Optional[datetime] = None
    updated_by_user_id: Optional[int] = None
    updated_by_name: Optional[str] = None
    guard_name: Optional[str] = None
    site_id: Optional[int] = None
    site_name: Optional[str] = None
    shift_date: Optional[date] = None
    shift_start: Optional[str] = None
    shift_end: Optional[str] = None
    scheduled_end: Optional[str] = None
    has_overtime: bool = False
    has_early_finish: bool = False
    overtime_end: Optional[str] = None
    early_finish_end: Optional[str] = None
    late_minutes: Optional[int] = None
    # Booked off after the end, or never booked off once the shift was over (minutes None).
    late_book_off: bool = False
    late_off_minutes: Optional[int] = None
    scheduled_hours: Optional[float] = None
    actual_hours: Optional[float] = None
    location_name: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    accuracy_m: Optional[float] = None
    gps_verified: Optional[bool] = None
    clock_in_method: Optional[str] = None  # gps | qr | office | unverified
    clock_out_method: Optional[str] = None
    clock_in_distance_m: Optional[float] = None
    clock_out_distance_m: Optional[float] = None

    class Config:
        from_attributes = True


class ClockRules(BaseModel):
    """Where staff may clock in and out at sites that have a location."""

    geofence_mode: Literal["onsite", "flexible_clock_out", "flexible"]


class SiteLocationUpdate(BaseModel):
    """The site's pin and boundary. Null latitude and longitude remove the pin."""

    latitude: Optional[float] = Field(ge=-90, le=90)
    longitude: Optional[float] = Field(ge=-180, le=180)
    geofence_radius_m: Optional[float] = Field(default=None, ge=20, le=5000)

    @model_validator(mode="after")
    def both_or_neither(self):
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError("Give both latitude and longitude, or neither")
        return self


class GeocodeResult(BaseModel):
    label: str
    latitude: float
    longitude: float


class ClockQrShift(BaseModel):
    assignment_id: int
    date: _Date
    shift_start: Optional[str] = None
    shift_end: Optional[str] = None
    booked_at: Optional[datetime] = None
    booked_off_at: Optional[datetime] = None


class ClockQrResponse(BaseModel):
    """What a signed-in person sees after scanning a site's door QR code."""

    site_id: int
    site_name: str
    shifts: List[ClockQrShift] = []


class WhosInRow(BaseModel):
    assignment_id: int
    guard_id: int
    guard_name: str = ""
    site_id: Optional[int] = None
    site_name: str = ""
    date: _Date
    shift_start: Optional[str] = None
    shift_end: Optional[str] = None
    state: str  # clocked_in | not_in | upcoming | clocked_out
    overdue: bool = False  # not in after the start, or still in after the end
    booked_at: Optional[datetime] = None
    booked_off_at: Optional[datetime] = None
    clock_in_method: Optional[str] = None
    clock_out_method: Optional[str] = None
    clock_in_distance_m: Optional[float] = None
    clock_out_distance_m: Optional[float] = None


class WhosInResponse(BaseModel):
    as_of: datetime
    rows: List[WhosInRow] = []


class MissedAttendanceItem(BaseModel):
    """Unresolved missed Clock-In / Clock-Out on a live (published) rota assignment."""

    assignment_id: int
    guard_id: int
    guard_name: str = ""
    site_id: Optional[int] = None
    site_name: str = ""
    date: Optional[_Date] = None
    shift_start: Optional[str] = None
    shift_end: Optional[str] = None
    kind: str  # missed_clock_in | missed_clock_out
    attendance_id: Optional[int] = None


class MissedAttendanceSummary(BaseModel):
    missed_clock_in_count: int = 0
    missed_clock_out_count: int = 0
    missed_clock_ins: List[MissedAttendanceItem] = []
    missed_clock_outs: List[MissedAttendanceItem] = []


class AttendanceByShiftRequest(BaseModel):
    guard_id: int
    date: date
    shift_start: str
    site_name: str = ""
    status: str
    note: Optional[str] = ""
    hours: Optional[float] = None
    paid_hours: Optional[float] = None
    client_hours: Optional[float] = None
    # Why the shift is "cancelled" / "cancelled_paid"; see services/cancel_reasons.
    cancel_reason: Optional[str] = None
    # Last-minute booking only: HH:MM the staff member got to site; becomes the book-on.
    arrived_at: Optional[str] = None
    # HH:MM they clocked out (book-off), taken nearest the shift end; clear_clock_out removes it.
    clock_out: Optional[str] = None
    clear_clock_out: bool = False

    @field_validator("hours", "paid_hours", "client_hours", mode="before")
    @classmethod
    def coerce_hours(cls, v):
        if v is None or v == "":
            return None
        try:
            return float(v)
        except (TypeError, ValueError):
            return None

    @field_validator("note")
    @classmethod
    def note_strip(cls, v: Optional[str]) -> str:
        return (v or "").strip()


class AttendanceClearByShiftRequest(BaseModel):
    guard_id: int
    date: date
    shift_start: str
    site_name: str = ""


class BookingOnOff(BaseModel):
    assignment_id: int
    book_off: bool = False
    # Office use: record the rota'd start (clock in) or end (clock out) instead of now, so
    # the shift is on time. Ignored for staff clocking themselves in.
    at_shift_time: bool = False
    # Optional GPS from mobile book-on / book-off. When present, the server validates
    # site geofence (when the site has coordinates) and records the fix on the note.
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    accuracy_m: Optional[float] = None
    accuracy: Optional[float] = None  # alias used by some clients
    device_id: Optional[str] = None
    captured_at: Optional[datetime] = None
    location_name: Optional[str] = None
    # Scanned from the site's door QR code (bare token or the full link). Accepted in
    # place of a GPS fix when it belongs to this shift's site.
    site_qr_token: Optional[str] = Field(default=None, max_length=500)
    # Late arrival / early finish / overtime reason from Clock In / Clock Out.
    note: Optional[str] = None


class PortalPushTokenRequest(BaseModel):
    fcm_token: str = Field(min_length=8, max_length=4096)
    platform: str = Field(default="android", max_length=32)
    device_id: Optional[str] = Field(default=None, max_length=128)


class PortalNotificationResponse(BaseModel):
    """Mobile-friendly notification shape (mirrors AppNotification + read/type aliases)."""

    id: int
    title: str
    body: Optional[str] = None
    type: Optional[str] = None
    kind: Optional[str] = None
    read: bool = False
    read_at: Optional[datetime] = None
    created_at: datetime
    data: dict = {}
    entity_type: Optional[str] = None
    entity_id: Optional[int] = None


class PortalAnnouncementResponse(BaseModel):
    active: bool = False
    announcement: Optional[dict] = None


class PortalMessageCreateRequest(BaseModel):
    body: str = Field(min_length=1, max_length=5000)
    client_message_id: Optional[str] = Field(default=None, max_length=120)


class PortalThreadCreateRequest(BaseModel):
    peer_id: str = Field(min_length=3, max_length=64)

class PayrollBase(BaseModel):
    guard_id: int
    period_start: date
    period_end: date
    total_hours: Optional[float] = 0
    hourly_rate: Optional[float] = 0
    bank_amount: Optional[float] = 0
    cash_amount: Optional[float] = 0
    allowance_total: Optional[float] = 0
    payment_mode: Optional[str] = "100_bank"

class PayrollCreate(PayrollBase):
    pass

class PayrollUpdate(BaseModel):
    period_start: Optional[date] = None
    period_end: Optional[date] = None
    total_hours: Optional[float] = None
    hourly_rate: Optional[float] = None
    bank_amount: Optional[float] = None
    cash_amount: Optional[float] = None
    allowance_total: Optional[float] = None
    payment_mode: Optional[str] = None
    status: Optional[str] = None

class PayrollResponse(PayrollBase):
    id: int
    company_id: int
    status: Optional[str] = "pending"
    created_at: datetime
    updated_at: Optional[datetime] = None

    class Config:
        from_attributes = True

class InvoiceLineBase(BaseModel):
    # Optional: a manual line on a client invoice need not name a site.
    site_id: Optional[int] = None
    guard_id: Optional[int] = None
    shift_date: Optional[date] = None
    shift_start: Optional[str] = None
    shift_end: Optional[str] = None
    description: Optional[str] = None
    service_detail: Optional[str] = None
    quantity: Optional[float] = None
    hours: float = 0
    rate: float = 0
    amount: float = 0
    allowance_amount: float = 0
    break_minutes: Optional[int] = Field(default=None, ge=0, le=1440)

class InvoiceLineResponse(InvoiceLineBase):
    # None once the line's site has been permanently deleted.
    site_id: Optional[int] = None
    id: int
    invoice_id: int
    created_at: datetime
    site_name: Optional[str] = None
    guard_name: Optional[str] = None
    show_staff: Optional[bool] = None
    shift_timing: Optional[str] = None
    position: Optional[int] = None

    class Config:
        from_attributes = True

class InvoiceLineOrder(BaseModel):
    """Every line of the invoice, in the order it should print."""
    line_ids: List[int] = Field(min_length=1, max_length=2000)

class InvoiceLineUpdate(BaseModel):
    site_id: Optional[int] = None
    guard_id: Optional[int] = None
    shift_date: Optional[date] = None
    shift_start: Optional[str] = None
    shift_end: Optional[str] = None
    description: Optional[str] = None
    service_detail: Optional[str] = None
    quantity: Optional[float] = None
    hours: Optional[float] = None
    rate: Optional[float] = None
    allowance_amount: Optional[float] = None
    amount: Optional[float] = None
    break_minutes: Optional[int] = Field(default=None, ge=0, le=1440)

def _parse_month(value):
    from app.services.invoice_month import parse_month

    return parse_month(value)


class InvoiceBase(BaseModel):
    client_id: int
    period_start: date
    period_end: date
    total: Optional[float] = 0
    status: Optional[str] = "draft"
    due_date: Optional[date] = None
    invoice_date: Optional[date] = None
    invoice_number: Optional[str] = Field(default=None, max_length=50)
    po_number: Optional[str] = None
    notes: Optional[str] = None
    rota_review: Optional[str] = None
    client_bank_account_id: Optional[int] = None
    tax_rate: float = 20
    subtotal: float = 0
    tax_amount: float = 0
    currency: str = "GBP"
    # The month the work belongs to: "2026-11" or any date in it. Left out, it is the
    # month the service period ends in.
    billing_month: Optional[date] = None

    _billing_month = field_validator("billing_month", mode="before")(_parse_month)

class InvoiceCreate(InvoiceBase):
    # Bill a client, or a single site (client_id then follows the site's own client,
    # if it has one, and every line is put on that site). One of client, site or contractor is required.
    client_id: Optional[int] = None
    site_id: Optional[int] = None
    # Or bill a contractor from the directory.
    contractor_id: Optional[UUID] = None
    # Optional on a custom invoice: left out, the period follows the line dates
    # (or the invoice date when no line has one).
    period_start: Optional[date] = None
    period_end: Optional[date] = None
    lines: Optional[list[InvoiceLineBase]] = None
    # Pay into one of the company's own bank accounts (Company → Bank accounts) instead
    # of a client account. Takes precedence over client_bank_account_id.
    company_bank_account_id: Optional[int] = None

class InvoiceUpdate(BaseModel):
    due_date: Optional[date] = None
    invoice_date: Optional[date] = None
    invoice_number: Optional[str] = Field(default=None, max_length=50)
    po_number: Optional[str] = None
    notes: Optional[str] = None
    rota_review: Optional[str] = None
    client_bank_account_id: Optional[int] = None
    company_bank_account_id: Optional[int] = None
    # Re-bill the invoice to another client, or to a single site (every line then moves
    # onto that site). Send one of the two.
    client_id: Optional[int] = None
    site_id: Optional[int] = None
    # Or re-bill it to a contractor.
    contractor_id: Optional[UUID] = None
    currency: Optional[str] = None
    tax_rate: Optional[float] = None
    status: Optional[str] = None
    period_start: Optional[date] = None
    period_end: Optional[date] = None
    # "2026-11" or any date in the month; null goes back to following the service period.
    billing_month: Optional[date] = None
    column_headers: Optional[dict] = None

    _billing_month = field_validator("billing_month", mode="before")(_parse_month)

class InvoiceResponse(InvoiceBase):
    id: int
    company_id: int
    client_id: Optional[int] = None
    billed_site_id: Optional[int] = None
    billed_contractor_id: Optional[UUID] = None
    pdf_path: Optional[str] = None
    created_at: datetime
    updated_at: Optional[datetime] = None
    sent_at: Optional[datetime] = None
    # invoice_date falls back to the created date; this says none was actually entered.
    invoice_date_blank: bool = False
    # The period was filled in by the server, not typed: keep it off the client-facing invoice.
    period_auto: bool = False
    # Someone chose ``billing_month``; otherwise it is worked out from the service period.
    billing_month_set: bool = False
    # For the list's hover preview: the latest time it was emailed (invoice or reminder)
    # and the latest payment, each None when there has been none.
    last_sent_at: Optional[datetime] = None
    last_paid_at: Optional[datetime] = None
    # When the receipt was last emailed; None if it never was, or a payment came in since.
    receipt_sent_at: Optional[datetime] = None
    client_name: Optional[str] = None
    company_name: Optional[str] = None
    company_email: Optional[str] = None
    company_phone: Optional[str] = None
    company_address: Optional[str] = None
    company_website: Optional[str] = None
    company_registration_number: Optional[str] = None
    company_vat_number: Optional[str] = None
    company_logo_url: Optional[str] = None
    account_name: Optional[str] = None
    bank_name: Optional[str] = None
    sort_code: Optional[str] = None
    account_number: Optional[str] = None
    iban: Optional[str] = None
    swift_code: Optional[str] = None
    client_bank_account_id: Optional[int] = None
    client_email: Optional[str] = None
    # CC addresses saved on the client and billed site, prefilled when sending.
    default_cc: list[str] = []
    # Where this invoice was last emailed (To and CC), so a receipt goes to the same people.
    last_sent_to: Optional[str] = None
    last_sent_cc: list[str] = []
    # Generated from the rota, so the lines can be re-generated for a new period.
    rota_generated: bool = False
    # Among the customer's unpaid invoices, oldest first: this is number `unpaid_rank` of
    # `unpaid_count` (list only; None when the invoice is not unpaid).
    unpaid_rank: Optional[int] = None
    unpaid_count: Optional[int] = None
    client_phone: Optional[str] = None
    client_address: Optional[str] = None
    client_town: Optional[str] = None
    client_postcode: Optional[str] = None
    client_contact_person: Optional[str] = None
    # What "Bill to" shows: the registered company name and billing address.
    bill_to_name: Optional[str] = None
    bill_to_address: Optional[str] = None
    lines: list[InvoiceLineResponse] = []
    amount_paid: float = 0
    credit_applied: float = 0
    balance_due: float = 0
    payments: list["PaymentResponse"] = []
    credit_notes: list["CreditNoteResponse"] = []
    column_headers: Optional[dict] = None

    class Config:
        from_attributes = True


class ClientBankAccountBase(BaseModel):
    label: str = "Primary"
    account_name: Optional[str] = None
    bank_name: Optional[str] = None
    sort_code: Optional[str] = None
    account_number: Optional[str] = None
    iban: Optional[str] = None
    swift_code: Optional[str] = None
    is_default: bool = False


class ClientBankAccountCreate(ClientBankAccountBase):
    pass


class ClientBankAccountUpdate(BaseModel):
    label: Optional[str] = None
    account_name: Optional[str] = None
    bank_name: Optional[str] = None
    sort_code: Optional[str] = None
    account_number: Optional[str] = None
    iban: Optional[str] = None
    swift_code: Optional[str] = None
    is_default: Optional[bool] = None


class ClientBankAccountResponse(ClientBankAccountBase):
    id: int
    company_id: int
    client_id: int
    created_at: datetime

    class Config:
        from_attributes = True


class CompanyBankAccountBase(BaseModel):
    label: str = "Primary"
    account_name: Optional[str] = None
    bank_name: Optional[str] = None
    sort_code: Optional[str] = None
    account_number: Optional[str] = None
    iban: Optional[str] = None
    swift_code: Optional[str] = None
    is_default: bool = False


class CompanyBankAccountCreate(CompanyBankAccountBase):
    pass


class CompanyBankAccountUpdate(BaseModel):
    label: Optional[str] = None
    account_name: Optional[str] = None
    bank_name: Optional[str] = None
    sort_code: Optional[str] = None
    account_number: Optional[str] = None
    iban: Optional[str] = None
    swift_code: Optional[str] = None
    is_default: Optional[bool] = None


class CompanyBankAccountResponse(CompanyBankAccountBase):
    id: int
    company_id: int
    created_at: datetime

    class Config:
        from_attributes = True


class InvoiceStatementLine(BaseModel):
    date: str
    kind: str
    item: str
    amount: float
    balance: float
    invoice_id: Optional[int] = None
    due_date: Optional[str] = None
    period_start: Optional[str] = None
    period_end: Optional[str] = None
    # Set only when a month was chosen on the invoice.
    billing_month: Optional[str] = None
    status: Optional[str] = None
    method: Optional[str] = None
    # Payment status as at the statement date (see invoice_statement_service._annotate_status).
    pay_status: Optional[str] = None
    paid_date: Optional[str] = None
    overdue_days: Optional[int] = None
    outstanding: Optional[float] = None


class InvoiceStatementResponse(BaseModel):
    company: dict
    client: dict
    site: Optional[dict] = None
    date_from: str
    date_to: str
    currency: str = "GBP"
    statement_type: str = "all"
    # What the PDF is called when downloaded or emailed.
    filename: str
    summary: dict
    as_of: Optional[str] = None
    lines: list[InvoiceStatementLine]


class InvoiceAuditEntry(BaseModel):
    id: int
    created_at: datetime
    user_id: Optional[int] = None
    user_name: Optional[str] = None
    action: str
    meta: Optional[dict[str, Any]] = None

def _payment_date_to_datetime(value: Any) -> Any:
    """A payment is dated by day; accept a bare YYYY-MM-DD as well as a full timestamp."""
    if isinstance(value, str) and len(value.strip()) == 10:
        return f"{value.strip()}T00:00:00"
    return value


class PaymentBase(BaseModel):
    invoice_id: Optional[int] = None
    amount: float = Field(..., gt=0, le=99_999_999.99)
    method: Optional[str] = None
    account_id: Optional[int] = None
    memo: Optional[str] = Field(None, max_length=1000)
    paid_at: Optional[datetime] = None

    _normalize_paid_at = field_validator("paid_at", mode="before")(_payment_date_to_datetime)

class PaymentCreate(PaymentBase):
    invoice_id: int

class PaymentUpdate(BaseModel):
    invoice_id: Optional[int] = None
    amount: Optional[float] = Field(None, gt=0, le=99_999_999.99)
    method: Optional[str] = None
    account_id: Optional[int] = None
    memo: Optional[str] = Field(None, max_length=1000)
    paid_at: Optional[datetime] = None

    _normalize_paid_at = field_validator("paid_at", mode="before")(_payment_date_to_datetime)

class PaymentAccountOption(BaseModel):
    id: int
    code: str
    name: str

    class Config:
        from_attributes = True

class PaymentResponse(PaymentBase):
    id: int
    company_id: int
    created_at: datetime
    reviewed_at: Optional[datetime] = None
    reviewed_by_user_id: Optional[int] = None
    reviewed_by_name: Optional[str] = None
    site_names: List[str] = []
    client_name: Optional[str] = None
    # The month the invoice's work belongs to, which may be well before paid_at.
    invoice_month: Optional[date] = None


class PaymentReviewUpdate(BaseModel):
    reviewed: bool

    class Config:
        from_attributes = True


class CreditNoteCreate(BaseModel):
    invoice_id: int
    client_id: Optional[int] = None
    site_id: Optional[int] = None
    credit_date: Optional[date] = None
    reason: Optional[str] = None
    description: Optional[str] = None
    subtotal: float = Field(..., gt=0, le=99_999_999.99)
    tax_rate: Optional[float] = None
    status: Optional[str] = "issued"
    number: Optional[str] = None


class CreditNoteUpdate(BaseModel):
    site_id: Optional[int] = None
    credit_date: Optional[date] = None
    reason: Optional[str] = None
    description: Optional[str] = None
    subtotal: Optional[float] = Field(None, gt=0, le=99_999_999.99)
    tax_rate: Optional[float] = None
    status: Optional[str] = None


class CreditNoteResponse(BaseModel):
    id: int
    company_id: int
    invoice_id: int
    client_id: Optional[int] = None
    site_id: Optional[int] = None
    number: str
    credit_date: date
    reason: Optional[str] = None
    description: Optional[str] = None
    subtotal: float
    tax_rate: float = 0
    tax_amount: float = 0
    total: float
    status: str
    created_at: datetime
    updated_at: Optional[datetime] = None
    invoice_number: Optional[str] = None
    client_name: Optional[str] = None
    site_name: Optional[str] = None

    class Config:
        from_attributes = True


InvoiceResponse.model_rebuild()


class AdminPaymentResponse(PaymentBase):
    id: int
    company_id: int
    created_at: datetime
    company_name: Optional[str] = None
    invoice_total: Optional[float] = None

    class Config:
        from_attributes = True

class SubscriptionUpdate(BaseModel):
    subscription_tier: str

class ChartPoint(BaseModel):
    label: str
    value: float


class DashboardStats(BaseModel):
    active_guards: int
    sites_count: int = 0
    clients_count: int = 0
    expiring_documents: int
    sia_expiring_30d: int = 0
    revenue_total: float
    payroll_mtd: float = 0
    invoice_total: float = 0
    invoice_outstanding: float = 0
    late_count: int
    present_count: int = 0
    absent_count: int = 0
    upcoming_shifts: int
    shifts_today: int = 0
    main_contractors_total: int = 0
    main_contractors_active: int = 0
    sub_contractors_total: int = 0
    sub_contractors_active: int = 0
    contracts_expiring_soon: int = 0
    rotas_total: int = 0
    rotas_active: int = 0


class DashboardOverview(BaseModel):
    stats: DashboardStats
    shifts_by_day: List[ChartPoint] = Field(default_factory=list)
    attendance_by_status: List[ChartPoint] = Field(default_factory=list)
    payroll_by_month: List[ChartPoint] = Field(default_factory=list)
    operations_compare: List[ChartPoint] = Field(default_factory=list)

class ComplianceAlert(BaseModel):
    guard_id: int
    guard_name: str
    document_type: str
    expiry_date: date


class RoleOut(BaseModel):
    id: int
    company_id: int
    name: str
    slug: str
    is_system: bool
    matrix: dict[str, Any]
    uses_matrix: bool


class RoleCreate(StrictModel):
    name: NameStr
    matrix: dict[str, Any]


class RoleUpdate(StrictModel):
    name: Optional[NameStr] = None
    matrix: Optional[dict[str, Any]] = None


class AppModuleActionOut(BaseModel):
    """One tickable permission on a module row in Roles & Permissions."""

    key: str
    label: str
    parent: Optional[str] = None


class AppModuleOut(BaseModel):
    id: int
    key: str
    name: str
    icon: str
    sidebar_path: str
    sidebar_order: int
    section_key: str
    is_active: bool
    actions: List[AppModuleActionOut] = Field(default_factory=list)


class AppModuleCreate(StrictModel):
    key: str = Field(min_length=2, max_length=64)
    name: str = Field(min_length=2, max_length=120)
    icon: str = Field(default="LayoutDashboard", max_length=64)
    sidebar_path: str = Field(min_length=1, max_length=200)
    sidebar_order: int = 0
    section_key: str = Field(default="sectionOperations", max_length=64)


class AppModuleUpdate(StrictModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    icon: Optional[str] = Field(default=None, max_length=64)
    sidebar_path: Optional[str] = Field(default=None, max_length=200)
    sidebar_order: Optional[int] = None
    section_key: Optional[str] = Field(default=None, max_length=64)
    is_active: Optional[bool] = None


class CompanyUserOut(BaseModel):
    id: int
    email: EmailStr
    # Set for a login that signs in with a mobile number; email is then internal.
    login_phone: Optional[str] = None
    full_name: str
    role_id: Optional[int] = None
    role_slug: Optional[str] = None
    role_name: Optional[str] = None
    client_id: Optional[int] = None
    guard_id: Optional[int] = None
    # Empty means the login is not pinned: a Client-role user then sees every site of
    # its client. Populated means it is restricted to exactly these sites.
    site_ids: list[int] = []
    # True only in the reply to a create that found this person already signing in at
    # another company: that login was linked here and keeps its own password.
    linked_existing_login: bool = False


class UserRolePatch(StrictModel):
    role_id: int


def _phone_to_login_email(data: Any) -> Any:
    """A `phone` sent instead of `email` becomes the address its phone login is stored
    under (see app.services.phone_login); the `phone` key itself is dropped."""
    if not isinstance(data, dict):
        return data
    phone = (data.get("phone") or "").strip()
    if phone and not (data.get("email") or "").strip():
        from app.services.phone_login import normalize_login_phone, phone_login_email

        digits = normalize_login_phone(phone)
        if not digits:
            raise ValueError("Enter a valid mobile number")
        data = {**data, "email": phone_login_email(digits)}
    return {k: v for k, v in data.items() if k != "phone"}


class CompanyUserCreate(StrictModel):
    # Give an email, or a mobile number (`phone`) for a login that signs in with it.
    email: EmailStr = Field(max_length=EMAIL_MAX)
    password: str
    full_name: str = Field(min_length=2, max_length=100)
    role_id: int
    client_id: Optional[int] = None
    guard_id: Optional[int] = None
    # Restricts the login to these sites. Omitted or empty leaves it unpinned, i.e. a
    # Client-role user sees every site of its client — the behaviour before pins existed.
    site_ids: Optional[list[int]] = None

    @model_validator(mode="before")
    @classmethod
    def phone_instead_of_email(cls, data: Any) -> Any:
        return _phone_to_login_email(data)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, v: str) -> str:
        return v.strip().lower()

    @field_validator("password")
    @classmethod
    def password_rules(cls, v: str) -> str:
        return validate_password_strength(v)


class CompanyUserUpdate(StrictModel):
    # Change what the login signs in with: a new email, or `phone` to switch it to a
    # mobile number (send one or the other).
    email: Optional[EmailStr] = Field(default=None, max_length=EMAIL_MAX)
    full_name: Optional[str] = Field(default=None, min_length=2, max_length=100)
    password: Optional[str] = None
    role_id: Optional[int] = None
    client_id: Optional[int] = None
    guard_id: Optional[int] = None
    # None leaves existing pins alone; [] clears them back to client-wide access.
    site_ids: Optional[list[int]] = None

    @model_validator(mode="before")
    @classmethod
    def phone_instead_of_email(cls, data: Any) -> Any:
        return _phone_to_login_email(data)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return v.strip().lower()

    @field_validator("password")
    @classmethod
    def password_rules(cls, v: Optional[str]) -> Optional[str]:
        if v is None or v == "":
            return None
        return validate_password_strength(v)


class CompanyUserResetPassword(StrictModel):
    new_password: str

    @field_validator("new_password")
    @classmethod
    def password_rules(cls, v: str) -> str:
        return validate_password_strength(v)


class PortalLoginCreate(StrictModel):
    """Provision a portal login for a record that does not have one yet."""

    # Optional: falls back to the record's own email when omitted.
    email: Optional[EmailStr] = Field(default=None, max_length=EMAIL_MAX)
    # A mobile number to sign in with instead of an email (staff logins).
    phone: Optional[str] = Field(default=None, max_length=32)
    password: str

    @field_validator("password")
    @classmethod
    def password_rules(cls, v: str) -> str:
        return validate_password_strength(v)


class PortalLoginIdentity(StrictModel):
    """New sign-in for an existing portal login: an email, or a mobile number."""

    email: Optional[str] = Field(default=None, max_length=EMAIL_MAX)
    phone: Optional[str] = Field(default=None, max_length=32)


class PortalLoginOut(BaseModel):
    """A portal login attached to a client or a site, as shown on their edit screens."""

    id: int
    email: str
    # Set for a login that signs in with a mobile number; email is then internal.
    login_phone: Optional[str] = None
    full_name: str = ""
    role_name: str = ""
    is_active: bool = True
    # Sites this login is pinned to; empty means it is not pinned to any.
    site_ids: List[int] = Field(default_factory=list)
    # True only in the reply to a create that linked a login another company already has.
    linked_existing_login: bool = False

    model_config = ConfigDict(from_attributes=True)


_HM = r"^([01]\d|2[0-3]):[0-5]\d$"


class _UpcomingBookingFields(BaseModel):
    # Optional: a site is needed only when the booking is added to a rota.
    client_id: Optional[int] = None
    site_id: Optional[int] = None
    # Shown as "Shift notes"; may be left blank.
    title: str = Field(default="", max_length=120)
    shift_start: str = Field(pattern=_HM)
    shift_end: str = Field(pattern=_HM)
    officers_required: int = Field(default=1, ge=1, le=100)
    role: Optional[str] = Field(default=None, max_length=80)
    break_minutes: int = Field(default=0, ge=0, le=720)
    notes: Optional[str] = Field(default=None, max_length=4000)
    client_reference: Optional[str] = Field(default=None, max_length=80)
    guard_ids: list[int] = Field(default_factory=list, max_length=100)
    # Save even though an officer already has work at that time.
    allow_conflicts: bool = False

    @field_validator("title", "role", "notes", "client_reference", mode="before")
    @classmethod
    def _trim(cls, v):
        return v.strip() if isinstance(v, str) else v


class UpcomingBookingCreate(_UpcomingBookingFields):
    dates: list[date] = Field(min_length=1, max_length=90)


class UpcomingBookingUpdate(_UpcomingBookingFields):
    date: _Date


class UpcomingBookingGuard(BaseModel):
    id: int
    name: str


class UpcomingBookingRota(BaseModel):
    id: int
    name: str


class UpcomingBookingResponse(BaseModel):
    id: int
    client_id: Optional[int] = None
    client_name: str = ""
    site_id: Optional[int] = None
    site_name: str = ""
    title: str
    date: _Date
    shift_start: str
    shift_end: str
    officers_required: int
    role: Optional[str] = None
    break_minutes: int = 0
    notes: Optional[str] = None
    client_reference: Optional[str] = None
    guard_ids: list[int] = []
    # Who is on it now: from the rota once a place is on one, from the booking until then.
    guards: list[UpcomingBookingGuard] = []
    officers_on_rota: int = 0
    status: Literal["pending", "partial", "added", "cancelled"]
    allocation: Literal["unallocated", "partial", "allocated"]
    rotas: list[UpcomingBookingRota] = []
    created_at: Optional[datetime] = None


class UpcomingBookingConflict(BaseModel):
    booking_id: Optional[int] = None
    title: str
    date: _Date
    guard_id: int
    guard_name: str
    clashes_with: str


class UpcomingBookingImport(BaseModel):
    rota_plan_id: int
    booking_ids: list[int] = Field(min_length=1, max_length=200)
    on_conflict: Optional[Literal["vacant", "skip"]] = None


class UpcomingBookingImportResult(BaseModel):
    added: int
    vacant: int
    left_on_booking: int = 0


class StaffRequestCreate(BaseModel):
    client_id: Optional[int] = None
    site_id: int
    shift_date: date
    shift_start: str
    shift_end: str
    break_minutes: int = 30
    staff_count: int = Field(default=1, ge=1, le=50)
    client_notes: Optional[str] = None


class StaffRequestShiftItem(BaseModel):
    shift_date: date
    shift_start: Optional[str] = None
    shift_end: Optional[str] = None
    break_minutes: Optional[int] = Field(default=None, ge=0)
    staff_count: Optional[int] = Field(default=None, ge=1, le=50)


class StaffRequestBulkCreate(BaseModel):
    client_id: Optional[int] = None
    site_id: int
    shift_start: str
    shift_end: str
    break_minutes: int = 30
    staff_count: int = Field(default=1, ge=1, le=50)
    client_notes: Optional[str] = None
    shifts: list[StaffRequestShiftItem] = Field(min_length=1, max_length=31)


class StaffRequestReview(BaseModel):
    comment: Optional[str] = None


class PortalHoursResponse(BaseModel):
    period: str
    start_date: date
    end_date: date
    total_hours: float
    shifts_count: int
    # Staff only: what the logged-in guard earned over the period. None for client
    # logins, which must never see guard wages.
    total_pay: Optional[float] = None
    early_exits: int = 0
    overtime_hours: float = 0


class OpsEligibilityResponse(BaseModel):
    patrol_enabled: bool = False
    patrol_reason: Optional[str] = None
    patrol_route_id: Optional[int] = None
    lone_worker_enabled: bool = False
    lone_worker_reason: Optional[str] = None
    site_id: Optional[int] = None
    assignment_id: Optional[int] = None


class StaffRequestResponse(BaseModel):
    id: int
    company_id: int
    client_id: int
    client_name: str
    site_id: int
    site_name: str
    requested_by_user_id: int
    requested_by_name: str
    shift_date: date
    shift_start: str
    shift_end: str
    break_minutes: int
    staff_count: int
    client_notes: Optional[str] = None
    status: str
    reviewer_user_id: Optional[int] = None
    reviewer_name: Optional[str] = None
    reviewer_comment: Optional[str] = None
    reviewed_at: Optional[datetime] = None
    rota_plan_id: Optional[int] = None
    created_at: datetime

    class Config:
        from_attributes = True


class ExpenseBase(BaseModel):
    expense_date: date
    category: str
    vendor_id: Optional[int] = None
    vendor_name: OptShortTextStr = None
    contractor_id: Optional[UUID] = None
    client_id: Optional[int] = None
    reference_number: OptShortTextStr = None
    description: OptNoteStr = None
    amount_ex_vat: float
    vat_exempt: bool = False
    payment_method: Optional[str] = None
    payment_status: Optional[str] = "pending"


class ExpenseCreate(ExpenseBase):
    category: RequiredShortTextStr


class ExpenseUpdate(BaseModel):
    expense_date: Optional[date] = None
    category: Optional[str] = None
    vendor_id: Optional[int] = None
    vendor_name: OptShortTextStr = None
    contractor_id: Optional[UUID] = None
    client_id: Optional[int] = None
    reference_number: OptShortTextStr = None
    description: OptNoteStr = None
    amount_ex_vat: Optional[float] = None
    vat_exempt: Optional[bool] = None
    payment_method: Optional[str] = None
    payment_status: Optional[str] = None


class SendPaymentDocumentRequest(BaseModel):
    """Who to email a receipt or remittance to. Blank uses the address on record."""

    to: Optional[EmailStr] = None
    # Extra addresses copied in (invoice and receipt emails).
    cc: list[EmailStr] = Field(default_factory=list, max_length=10)
    # Optional note typed when sending; shown in the invoice email under the invoice sentence.
    message: Optional[str] = Field(default=None, max_length=2000)
    # Invoice emails only: replaces the usual subject line. One line; blank keeps the usual one.
    subject: Optional[str] = Field(default=None, max_length=200)

    @field_validator("subject", mode="before")
    @classmethod
    def _one_line(cls, v):
        return " ".join(v.split()) or None if isinstance(v, str) else v

    @field_validator("to", mode="before")
    @classmethod
    def _blank_is_none(cls, v):
        return v.strip() or None if isinstance(v, str) else v

    @field_validator("cc", mode="before")
    @classmethod
    def _clean_cc(cls, v):
        if v is None:
            return []
        if isinstance(v, str):
            v = v.replace(";", ",").split(",")
        seen, out = set(), []
        for a in v:
            a = (a or "").strip() if isinstance(a, str) else a
            if a and a.lower() not in seen:
                seen.add(a.lower())
                out.append(a)
        return out


class InvoiceEmailPreviewRequest(BaseModel):
    """What the Send dialog holds so far, to show the email before it goes."""

    message: Optional[str] = Field(default=None, max_length=2000)
    attachment_names: list[str] = Field(default_factory=list, max_length=10)


class ExpenseResponse(BaseModel):
    id: int
    company_id: int
    expense_date: date
    category: str
    vendor_id: Optional[int] = None
    vendor_name: Optional[str] = None
    contractor_id: Optional[UUID] = None
    contractor_name: Optional[str] = None
    client_id: Optional[int] = None
    client_name: Optional[str] = None
    reference_number: Optional[str] = None
    description: Optional[str] = None
    amount_ex_vat: float
    vat_amount: float
    total_amount: float
    vat_exempt: bool = False
    payment_method: Optional[str] = None
    payment_status: str
    paid_on: Optional[date] = None
    vendor_email: Optional[str] = None
    has_document: bool = False
    created_at: datetime
    updated_at: Optional[datetime] = None


class ExpenseBreakdownItem(BaseModel):
    key: str
    count: int
    total_ex_vat: float
    total_vat: float
    total_inc_vat: float


class ExpenseReportResponse(BaseModel):
    period_start: date
    period_end: date
    group_by: str
    totals: dict
    breakdown: List[ExpenseBreakdownItem]


class VatReportResponse(BaseModel):
    period_start: date
    period_end: date
    expense_vat_total: float
    invoice_vat_total: float
    issued_invoice_count: int = 0
    net_vat_summary: float
    total_vat_report: dict
    expense_totals: dict


class ExpenseDashboardResponse(BaseModel):
    period_start: date
    period_end: date
    total_expenses_ex_vat: float
    total_expense_vat: float
    total_invoice_vat: float
    issued_invoice_count: int = 0
    net_vat_payable: float
    total_expenses_inc_vat: float
    category_summary: List[dict]
    recent_expenses: List[ExpenseResponse]
    quarterly_vat: List[dict]


class ReportsHubResponse(BaseModel):
    period_start: date
    period_end: date
    total_revenue: float
    outstanding_invoices: float
    total_expenses: float
    expense_vat: float
    invoice_vat: float
    net_vat: float
    active_users: int
    staff_hours: float
    sms_usage: int
    email_usage: int
    monthly_trends: List[dict] = Field(default_factory=list)
    subscription_trend: List[dict] = Field(default_factory=list)


class ShiftHistoryChange(BaseModel):
    field: str
    label: str
    from_value: Optional[Any] = Field(default=None, alias="from")
    to_value: Optional[Any] = Field(default=None, alias="to")

    model_config = ConfigDict(populate_by_name=True)


class ShiftHistoryRow(BaseModel):
    """One immutable audit entry from the Shift History report."""

    id: int
    shift_ref: str = ""
    assignment_id: Optional[int] = None
    rota_plan_id: Optional[int] = None
    rota_name: str = ""
    site_id: Optional[int] = None
    site: str = ""
    guard_id: Optional[int] = None
    guard: str = ""
    shift_date: str = ""
    action: str
    action_label: str = ""
    summary: str = ""
    changes: List[ShiftHistoryChange] = Field(default_factory=list)
    previous_values: str = ""
    new_values: str = ""
    source: str = ""
    user_id: Optional[int] = None
    user: str = ""
    user_email: str = ""
    user_role: str = ""
    action_date: str = ""
    action_time: str = ""
    created_at: str = ""


class SubscriptionReportSummary(BaseModel):
    subscription_tier: Optional[str] = None
    subscription_status: Optional[str] = None
    billing_cycle: str = "monthly"
    subscription_end: Optional[str] = None
    days_until_expiry: Optional[int] = None
    is_active: bool = False
    is_expiring: bool = False
    invoice_count: int = 0
    total_billed: float = 0
    total_paid: float = 0
    outstanding: float = 0


class StaffIndividualReportResponse(BaseModel):
    guard_id: int
    guard_name: str
    period_start: date
    period_end: date
    total_shifts: int
    scheduled_shifts: int
    completed_shifts: int
    total_hours: float
    overtime_hours: float
    attendance_summary: dict
    shifts: List[dict] = Field(default_factory=list)


class StaffMonthlyReportResponse(BaseModel):
    period_start: date
    period_end: date
    group_by: str
    by_employee: List[dict]
    grouped_summary: List[dict]
    workforce_total_hours: float
    total_employees: int


class SmsConfigResponse(BaseModel):
    account_sid_set: bool
    auth_token_set: bool
    phone_number: Optional[str] = None
    templates: dict[str, str] = Field(default_factory=dict)
    enabled: bool = True


class SmsConfigUpdate(BaseModel):
    twilio_account_sid: Optional[str] = None
    twilio_auth_token: Optional[str] = None
    twilio_phone_number: Optional[str] = None
    templates: Optional[dict[str, str]] = None


class SmsSendRequest(BaseModel):
    recipient: str
    body: str
    template_key: Optional[str] = None


class SmsLogResponse(BaseModel):
    id: int
    company_id: int
    recipient: str
    body: str
    template_key: Optional[str] = None
    status: str
    error_message: Optional[str] = None
    twilio_sid: Optional[str] = None
    sent_at: datetime

    class Config:
        from_attributes = True


class ShiftOvertimeRequest(BaseModel):
    new_end: str
    reason: RequiredShortTextStr


class ShiftEarlyFinishRequest(BaseModel):
    actual_end: str
    reason: RequiredShortTextStr


class ShiftAdjustmentByShiftRequest(BaseModel):
    guard_id: int
    date: date
    shift_start: str
    # A lookup key, not a new name: capped generously so a site saved before
    # SITE_NAME_MAX existed can still be matched, but never blank.
    site_name: RequiredShortTextStr
    new_end: Optional[str] = None
    actual_end: Optional[str] = None
    reason: RequiredShortTextStr


class ShiftAdjustmentLogResponse(BaseModel):
    id: int
    assignment_id: Optional[int] = None
    guard_id: int
    site_id: Optional[int] = None
    shift_date: date
    shift_start: Optional[str] = None
    scheduled_end: str
    reason: str
    recorded_by: Optional[int] = None
    created_at: datetime

    class Config:
        from_attributes = True


class ShiftOvertimeLogResponse(ShiftAdjustmentLogResponse):
    new_end: str
    # Set when a staff member's overtime went in as a request instead of being recorded:
    # "pending" until a manager decides. Absent on overtime recorded by a manager.
    status: Optional[str] = None
    overtime_request_id: Optional[int] = None


class OvertimeRequestCreate(BaseModel):
    assignment_id: int
    actual_end: str
    reason: RequiredShortTextStr


class OvertimeRequestApprove(BaseModel):
    # Leave out to approve the time asked for; give another end to amend it.
    approved_end: Optional[str] = None
    bill_client: bool = False
    # Required: the approver's reason is kept on the request.
    note: RequiredShortTextStr


class OvertimeRequestReject(BaseModel):
    reason: RequiredShortTextStr


class OvertimeRequestHistoryEntry(BaseModel):
    at: str
    by: Optional[int] = None
    by_name: Optional[str] = None
    action: str
    detail: Optional[str] = None


class OvertimeRequestResponse(BaseModel):
    id: int
    assignment_id: Optional[int] = None
    guard_id: int
    guard_name: str = ""
    site_id: Optional[int] = None
    site_name: str = ""
    rota_plan_id: Optional[int] = None
    shift_date: date
    shift_start: Optional[str] = None
    scheduled_end: str
    base_end: str
    break_minutes: int = 0
    requested_end: str
    requested_minutes: int
    reason: str
    clock_out_at: Optional[datetime] = None
    clock_out: Optional[str] = None
    status: str
    requested_by: Optional[int] = None
    requested_by_name: Optional[str] = None
    created_at: Optional[datetime] = None
    approved_end: Optional[str] = None
    approved_minutes: Optional[int] = None
    bill_client: Optional[bool] = None
    reviewed_by: Optional[int] = None
    reviewed_by_name: Optional[str] = None
    reviewed_at: Optional[datetime] = None
    review_note: Optional[str] = None
    payroll_review: bool = False
    payroll_reviewed_at: Optional[datetime] = None
    # Hours from start to end, net of the break: before, and with this overtime.
    original_hours: float = 0
    revised_hours: float = 0
    history: list[OvertimeRequestHistoryEntry] = []


class OvertimeRequestCounts(BaseModel):
    pending: int = 0
    approved: int = 0
    rejected: int = 0
    payroll_review: int = 0


class ShiftEarlyFinishLogResponse(ShiftAdjustmentLogResponse):
    actual_end: str


class ShiftLatenessRequest(BaseModel):
    late_minutes: int
    scheduled_start: Optional[str] = None
    note: Optional[str] = None


class ShiftLatenessByShiftRequest(BaseModel):
    guard_id: int
    date: date
    shift_start: str
    # A lookup key — see ShiftAdjustmentByShiftRequest.site_name.
    site_name: RequiredShortTextStr
    late_minutes: int
    note: OptNoteStr = None


class ShiftLateLogResponse(BaseModel):
    id: int
    assignment_id: Optional[int] = None
    guard_id: int
    site_id: Optional[int] = None
    shift_date: date
    scheduled_start: str
    actual_start: str
    late_minutes: int
    note: Optional[str] = None
    recorded_by: Optional[int] = None
    created_at: datetime

    class Config:
        from_attributes = True


class LeadCreate(BaseModel):
    title: Optional[str] = None
    organization: Optional[str] = None
    contact_name: Optional[str] = None
    designation: Optional[str] = None
    email: Optional[str] = None
    email_secondary: Optional[str] = None
    phone: Optional[str] = None
    phone_secondary: Optional[str] = None
    address: Optional[str] = None
    city: Optional[str] = None
    postcode: Optional[str] = None
    address_line_2: Optional[str] = None
    county: Optional[str] = None
    country: Optional[str] = None
    comments: Optional[str] = None
    source: Optional[str] = None
    status: Optional[str] = "new"
    priority: Optional[str] = "moderate"
    estimated_value: Optional[float] = 0
    assigned_user_id: Optional[int] = None
    next_follow_up_at: Optional[datetime] = None
    meeting_at: Optional[datetime] = None
    force_duplicate: Optional[bool] = False


class LeadUpdate(BaseModel):
    title: Optional[str] = None
    organization: Optional[str] = None
    contact_name: Optional[str] = None
    designation: Optional[str] = None
    email: Optional[str] = None
    email_secondary: Optional[str] = None
    phone: Optional[str] = None
    phone_secondary: Optional[str] = None
    address: Optional[str] = None
    city: Optional[str] = None
    postcode: Optional[str] = None
    address_line_2: Optional[str] = None
    county: Optional[str] = None
    country: Optional[str] = None
    comments: Optional[str] = None
    source: Optional[str] = None
    status: Optional[str] = None
    priority: Optional[str] = None
    estimated_value: Optional[float] = None
    assigned_user_id: Optional[int] = None
    next_follow_up_at: Optional[datetime] = None
    meeting_at: Optional[datetime] = None
    force_duplicate: Optional[bool] = False


class LeadStatusChange(BaseModel):
    status: str
    note: Optional[str] = None


class LeadNoteCreate(BaseModel):
    body: RequiredNoteStr


class LeadFollowUpCreate(BaseModel):
    activity_type: RequiredShortTextStr
    title: OptShortTextStr = None
    due_at: datetime
    assigned_user_id: Optional[int] = None
    notes: OptNoteStr = None


class LeadCommunicationCreate(BaseModel):
    channel: RequiredShortTextStr
    subject: OptShortTextStr = None
    body: OptNoteStr = None


class LeadQuotationCreate(BaseModel):
    title: RequiredShortTextStr
    amount: Optional[float] = 0
    status: OptShortTextStr = "draft"
    notes: OptNoteStr = None


class LeadDocumentResponse(BaseModel):
    """Deliberately omits file_path — that is an absolute path on the server."""

    id: int
    lead_id: int
    file_name: str
    created_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class LeadQuotationResponse(BaseModel):
    id: int
    lead_id: int
    title: str
    amount: Optional[float] = 0
    status: Optional[str] = None
    notes: Optional[str] = None
    created_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class LeadConvertRequest(BaseModel):
    target_type: str
    note: Optional[str] = None


class LeadFilterPresetCreate(BaseModel):
    name: RequiredShortTextStr
    filters: dict


class LeadDuplicateCheck(BaseModel):
    email: Optional[str] = None
    phone: Optional[str] = None
    exclude_id: Optional[int] = None


class LeadCustomStatusCreate(BaseModel):
    name: RequiredShortTextStr


class LeadResponse(BaseModel):
    id: int
    company_id: int
    title: str
    organization: Optional[str] = None
    contact_name: Optional[str] = None
    designation: Optional[str] = None
    email: Optional[str] = None
    email_secondary: Optional[str] = None
    phone: Optional[str] = None
    phone_secondary: Optional[str] = None
    address: Optional[str] = None
    city: Optional[str] = None
    postcode: Optional[str] = None
    address_line_2: Optional[str] = None
    county: Optional[str] = None
    country: Optional[str] = None
    comments: Optional[str] = None
    source: Optional[str] = None
    status: str
    priority: Optional[str] = None
    estimated_value: Optional[float] = 0
    assigned_user_id: Optional[int] = None
    created_by: Optional[int] = None
    converted: bool = False
    converted_at: Optional[datetime] = None
    converted_to_type: Optional[str] = None
    converted_to_id: Optional[int] = None
    next_follow_up_at: Optional[datetime] = None
    meeting_at: Optional[datetime] = None
    created_at: datetime
    updated_at: datetime

    class Config:
        from_attributes = True


class LeadNoteResponse(BaseModel):
    id: int
    lead_id: int
    user_id: Optional[int] = None
    body: str
    created_at: datetime

    class Config:
        from_attributes = True


class LeadFollowUpResponse(BaseModel):
    id: int
    lead_id: int
    activity_type: str
    title: Optional[str] = None
    due_at: datetime
    completed_at: Optional[datetime] = None
    assigned_user_id: Optional[int] = None
    notes: Optional[str] = None
    created_at: datetime

    class Config:
        from_attributes = True


class LeadCommunicationResponse(BaseModel):
    id: int
    lead_id: int
    channel: str
    subject: Optional[str] = None
    body: Optional[str] = None
    user_id: Optional[int] = None
    created_at: datetime

    class Config:
        from_attributes = True


class LeadConversionResponse(BaseModel):
    id: int
    lead_id: int
    target_type: str
    target_id: int
    user_id: Optional[int] = None
    note: Optional[str] = None
    created_at: datetime

    class Config:
        from_attributes = True


class AppNotificationResponse(BaseModel):
    id: int
    kind: str
    title: str
    body: Optional[str] = None
    entity_type: Optional[str] = None
    entity_id: Optional[int] = None
    read_at: Optional[datetime] = None
    created_at: datetime

    class Config:
        from_attributes = True


class PushSubscribeRequest(BaseModel):
    endpoint: str
    p256dh: str
    auth: str


# --- Patrol ---

class PatrolRouteCreate(BaseModel):
    site_id: int
    name: str = Field(min_length=2, max_length=120)
    frequency_minutes: int = Field(default=60, ge=5, le=24 * 60)
    start_time: str = "22:00"
    end_time: str = "06:00"
    reminder_minutes: int = Field(default=10, ge=0, le=120)
    grace_minutes: int = Field(default=15, ge=0, le=120)
    status: str = "active"


class PatrolRouteUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    frequency_minutes: Optional[int] = Field(default=None, ge=5, le=24 * 60)
    start_time: Optional[str] = None
    end_time: Optional[str] = None
    reminder_minutes: Optional[int] = Field(default=None, ge=0, le=120)
    grace_minutes: Optional[int] = Field(default=None, ge=0, le=120)
    status: Optional[str] = None


class PatrolCheckpointCreate(BaseModel):
    route_id: int
    name: str = Field(min_length=1, max_length=120)
    floor: Optional[str] = None
    description: Optional[str] = None
    latitude: float
    longitude: float
    radius_m: float = Field(default=20, ge=5, le=500)
    sort_order: int = 0
    status: str = "active"


class PatrolCheckpointUpdate(BaseModel):
    name: Optional[str] = None
    floor: Optional[str] = None
    description: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    radius_m: Optional[float] = Field(default=None, ge=5, le=500)
    sort_order: Optional[int] = None
    status: Optional[str] = None


class PatrolCheckpointResponse(BaseModel):
    id: int
    company_id: int
    site_id: int
    route_id: int
    code: str
    name: str
    floor: Optional[str] = None
    description: Optional[str] = None
    qr_token: str
    qr_url: str
    latitude: float
    longitude: float
    radius_m: float
    sort_order: int
    status: str
    created_at: datetime

    class Config:
        from_attributes = True


class PatrolRouteResponse(BaseModel):
    id: int
    company_id: int
    site_id: int
    site_name: Optional[str] = None
    name: str
    frequency_minutes: int
    start_time: str
    end_time: str
    reminder_minutes: int = 10
    grace_minutes: int = 15
    status: str
    checkpoint_count: int = 0
    created_at: datetime
    checkpoints: list[PatrolCheckpointResponse] = []

    class Config:
        from_attributes = True


class PatrolOccurrenceResponse(BaseModel):
    id: int
    company_id: int
    site_id: int
    site_name: Optional[str] = None
    route_id: int
    route_name: Optional[str] = None
    checkpoint_id: int
    checkpoint_name: Optional[str] = None
    checkpoint_code: Optional[str] = None
    guard_id: int
    guard_name: Optional[str] = None
    session_id: Optional[int] = None
    assignment_id: Optional[int] = None
    scheduled_at: datetime
    status: str
    reminder_sent_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None
    late_minutes: Optional[float] = None
    log_id: Optional[int] = None

    class Config:
        from_attributes = True


class PatrolDashboardKpis(BaseModel):
    total_scheduled: int = 0
    completed: int = 0
    on_time: int = 0
    late: int = 0
    missed: int = 0
    pending: int = 0
    average_lateness_minutes: float = 0
    completion_rate_pct: float = 100
    missed_by_site: list[dict] = []
    missed_by_guard: list[dict] = []
    late_by_site: list[dict] = []
    late_by_guard: list[dict] = []


class PatrolSessionStart(BaseModel):
    route_id: int
    assignment_id: Optional[int] = None
    guard_id: Optional[int] = None


class PatrolSessionResponse(BaseModel):
    id: int
    company_id: int
    guard_id: int
    route_id: int
    assignment_id: Optional[int] = None
    started_at: datetime
    ended_at: Optional[datetime] = None
    status: str

    class Config:
        from_attributes = True


class PatrolScanRequest(BaseModel):
    qr_token: str
    latitude: float
    longitude: float
    accuracy: Optional[float] = None
    device_id: Optional[str] = None
    session_id: Optional[int] = None
    assignment_id: Optional[int] = None
    guard_id: Optional[int] = None
    photo: Optional[str] = None


class PatrolLogResponse(BaseModel):
    id: int
    company_id: int
    guard_id: int
    guard_name: Optional[str] = None
    checkpoint_id: int
    checkpoint_name: Optional[str] = None
    checkpoint_code: Optional[str] = None
    route_id: int
    route_name: Optional[str] = None
    session_id: Optional[int] = None
    assignment_id: Optional[int] = None
    scan_time: datetime
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    accuracy: Optional[float] = None
    device_id: Optional[str] = None
    photo_url: Optional[str] = None
    distance_m: Optional[float] = None
    status: str
    notes: Optional[str] = None

    class Config:
        from_attributes = True


class PatrolComplianceRow(BaseModel):
    site_id: int
    site_name: str
    client_id: Optional[int] = None
    client_name: Optional[str] = None
    route_id: int
    route_name: str
    guard_id: Optional[int] = None
    guard_name: Optional[str] = None
    date: date
    required_patrols: int
    completed: int
    missed: int
    late: int
    compliance_pct: float


class PatrolTodayResponse(BaseModel):
    session: Optional[PatrolSessionResponse] = None
    route_id: Optional[int] = None
    route_name: Optional[str] = None
    site_name: Optional[str] = None
    next_checkpoint: Optional[PatrolCheckpointResponse] = None
    checkpoints: list[PatrolCheckpointResponse] = []
    due_at: Optional[str] = None
    recent_logs: list[PatrolLogResponse] = []


# --- Incidents ---

class IncidentCreate(BaseModel):
    notes: str = Field(min_length=1, max_length=5000)
    category: Optional[str] = None
    police_called: bool = False
    ambulance_called: bool = False
    fire_brigade_called: bool = False
    police_time_informed: Optional[str] = Field(default=None, max_length=10)
    ambulance_time_informed: Optional[str] = Field(default=None, max_length=10)
    fire_brigade_time_informed: Optional[str] = Field(default=None, max_length=10)
    # Stage one (staff): site, action taken, informed times and the staff signature are
    # mandatory on submit; the service reports every missing one at once (see
    # report_validation). Checked By / reviewer signature are stage two: they are only
    # ever written through POST /incidents/{id}/review, so values sent here are ignored.
    action_taken: Optional[str] = Field(default=None, max_length=5000)
    checked_by: Optional[str] = Field(default=None, max_length=100)
    signature_name: Optional[str] = Field(default=None, max_length=100)
    signature_data: Optional[str] = Field(default=None, max_length=600000)
    reviewer_signature_data: Optional[str] = Field(default=None, max_length=600000)
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    accuracy: Optional[float] = None
    occurred_at: Optional[datetime] = None
    site_id: Optional[int] = None
    client_id: Optional[int] = None
    assignment_id: Optional[int] = None
    guard_id: Optional[int] = None
    # False saves a draft (status "open"). True submits it for the manager in one step
    # (status "reported"), which enforces the stage-one rules and notifies the reviewers.
    submit: bool = False


class IncidentUpdate(BaseModel):
    notes: Optional[str] = None
    status: Optional[str] = None
    site_id: Optional[int] = None
    category: Optional[str] = None
    police_called: Optional[bool] = None
    ambulance_called: Optional[bool] = None
    fire_brigade_called: Optional[bool] = None
    police_time_informed: Optional[str] = Field(default=None, max_length=10)
    ambulance_time_informed: Optional[str] = Field(default=None, max_length=10)
    fire_brigade_time_informed: Optional[str] = Field(default=None, max_length=10)
    action_taken: Optional[str] = Field(default=None, max_length=5000)
    checked_by: Optional[str] = Field(default=None, max_length=100)
    signature_name: Optional[str] = None
    signature_data: Optional[str] = Field(default=None, max_length=600000)
    reviewer_signature_data: Optional[str] = Field(default=None, max_length=600000)
    # Submit a draft for the manager (open -> reported) without needing the
    # status-change permission. Same rules as submit on create.
    submit: Optional[bool] = None

    @field_validator("status")
    @classmethod
    def _status_ok(cls, v):
        if v is None:
            return v
        s = str(v).strip().lower().replace(" ", "_")
        if s == "under_review":
            s = "reviewing"
        if s in ("submit", "submitted"):
            s = "reported"
        if s not in ("open", "reviewing", "reported", "reviewed", "closed"):
            raise ValueError("status must be open, reviewing, reported, reviewed, or closed")
        return s


class ReportReviewRequest(BaseModel):
    """Stage two for Incident and Accident reports: Checked By (name & designation) and
    the reviewer's drawn signature. Left optional so the service can answer with the
    same friendly messages as the rest of the workflow."""

    checked_by: Optional[str] = Field(default=None, max_length=100)
    reviewer_signature_data: Optional[str] = Field(default=None, max_length=600000)


class IncidentAttachmentResponse(BaseModel):
    id: int
    file_path: str
    mime_type: Optional[str] = None
    url: Optional[str] = None
    created_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class IncidentResponse(BaseModel):
    id: int
    company_id: int
    client_id: Optional[int] = None
    client_name: Optional[str] = None
    site_id: Optional[int] = None
    site_name: Optional[str] = None
    reported_by_user_id: int
    reported_by_name: Optional[str] = None
    guard_id: Optional[int] = None
    assignment_id: Optional[int] = None
    notes: str
    category: str = "other"
    category_label: Optional[str] = None
    police_called: bool = False
    ambulance_called: bool = False
    fire_brigade_called: bool = False
    police_time_informed: Optional[str] = None
    ambulance_time_informed: Optional[str] = None
    fire_brigade_time_informed: Optional[str] = None
    action_taken: Optional[str] = None
    checked_by: Optional[str] = None
    signature_name: Optional[str] = None
    signature_data: Optional[str] = None
    reviewer_signature_data: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    accuracy: Optional[float] = None
    occurred_at: datetime
    status: str
    submitted_at: Optional[datetime] = None
    reviewed_at: Optional[datetime] = None
    reviewed_by_user_id: Optional[int] = None
    reviewed_by_name: Optional[str] = None
    created_at: datetime
    attachments: list[IncidentAttachmentResponse] = []

    class Config:
        from_attributes = True


class IncidentSummaryRow(BaseModel):
    status: str
    count: int
    site_id: Optional[int] = None
    site_name: Optional[str] = None


class TaskBase(BaseModel):
    title: NameStr
    description: Optional[str] = Field(default=None, max_length=5000)
    guard_id: Optional[int] = None
    site_id: Optional[int] = None
    due_date: Optional[date] = None
    priority: str = "normal"


class TaskCreate(TaskBase):
    pass


class TaskUpdate(BaseModel):
    title: Optional[str] = Field(default=None, max_length=100)
    description: Optional[str] = None
    guard_id: Optional[int] = None
    site_id: Optional[int] = None
    due_date: Optional[date] = None
    priority: Optional[str] = None
    status: Optional[str] = None


class TaskResponse(TaskBase):
    id: int
    company_id: int
    status: str = "todo"
    guard_name: Optional[str] = None
    site_name: Optional[str] = None
    created_by_user_id: int
    created_by_name: Optional[str] = None
    completed_by_name: Optional[str] = None
    completed_at: Optional[datetime] = None
    # Derived, not stored: a task is overdue only while it is still outstanding.
    is_overdue: bool = False
    created_at: datetime

    class Config:
        from_attributes = True


class TaskCounts(BaseModel):
    todo: int = 0
    in_progress: int = 0
    done: int = 0
    cancelled: int = 0
    overdue: int = 0
    total: int = 0


class OccurrenceEntryIn(BaseModel):
    serial_no: Optional[int] = None
    start_time: Optional[str] = Field(default=None, max_length=10)
    finish_time: Optional[str] = Field(default=None, max_length=10)
    occurrence: Optional[str] = Field(default=None, max_length=2000)
    action_taken: Optional[str] = Field(default=None, max_length=2000)
    informed_manager: bool = False
    informed_company: bool = False
    informed_client: bool = False
    # "HH:MM" each ticked party was told (the officer's own clock). Required on submit for
    # every ticked party and dropped for any that is unticked.
    informed_manager_time: Optional[str] = Field(default=None, max_length=10)
    informed_company_time: Optional[str] = Field(default=None, max_length=10)
    informed_client_time: Optional[str] = Field(default=None, max_length=10)


class OccurrenceEntryResponse(OccurrenceEntryIn):
    id: int
    serial_no: int

    class Config:
        from_attributes = True


class OccurrenceSheetBase(BaseModel):
    sheet_date: date
    site_id: Optional[int] = None
    guard_id: Optional[int] = None
    officer_names: Optional[str] = Field(default=None, max_length=300)
    shift_start: Optional[str] = Field(default=None, max_length=10)
    shift_end: Optional[str] = Field(default=None, max_length=10)
    signature_name: Optional[str] = Field(default=None, max_length=100)
    # The reporting officer's drawn signature, given when they submit the sheet.
    signature_data: Optional[str] = Field(default=None, max_length=600000)


class OccurrenceSheetCreate(OccurrenceSheetBase):
    entries: List[OccurrenceEntryIn] = []
    # False saves a draft (status "open"). True submits it for review in one step, which
    # enforces the submission rules and notifies the reviewers.
    submit: bool = False


class OccurrenceSheetUpdate(BaseModel):
    sheet_date: Optional[date] = None
    site_id: Optional[int] = None
    guard_id: Optional[int] = None
    officer_names: Optional[str] = None
    shift_start: Optional[str] = None
    shift_end: Optional[str] = None
    signature_name: Optional[str] = None
    signature_data: Optional[str] = Field(default=None, max_length=600000)
    status: Optional[str] = None
    # When present, replaces the whole line set — the sheet is edited as one document.
    entries: Optional[List[OccurrenceEntryIn]] = None


class OccurrenceReviewRequest(BaseModel):
    """Stage two: the reviewer's name and drawn signature."""

    checked_by: str = Field(min_length=1, max_length=100)
    reviewer_signature_data: str = Field(min_length=1, max_length=600000)
    # The revision the reviewer was shown. If the report changed since, the sign-off is
    # refused (409) so the signature only ever covers what was reviewed.
    revision: Optional[int] = Field(default=None, ge=1)


class OccurrenceSheetResponse(OccurrenceSheetBase):
    id: int
    company_id: int
    client_id: Optional[int] = None
    reference: Optional[str] = None
    status: str = "open"
    site_name: Optional[str] = None
    guard_name: Optional[str] = None
    created_by_user_id: int
    created_by_name: Optional[str] = None
    entry_count: int = 0
    entries: List[OccurrenceEntryResponse] = []
    checked_by: Optional[str] = None
    reviewer_signature_data: Optional[str] = None
    submitted_at: Optional[datetime] = None
    reviewed_at: Optional[datetime] = None
    reviewed_by_user_id: Optional[int] = None
    reviewed_by_name: Optional[str] = None
    revision: int = 1
    created_at: datetime

    class Config:
        from_attributes = True


class OccurrenceRevisionResponse(BaseModel):
    id: int
    revision: int
    action: str
    user_id: Optional[int] = None
    user_name: Optional[str] = None
    created_at: Optional[datetime] = None
    # The earlier state, without signature images (flags say whether each was present).
    snapshot: dict = {}


class IncidentMatrixRow(BaseModel):
    """One site's row of the Incident Reports Summary."""

    site_id: Optional[int] = None
    site_name: str = ""
    supplier: str = ""
    # category key -> count, and service key -> count. Keyed maps rather than fixed
    # fields so the catalogue can gain a category without a schema change.
    categories: dict[str, int] = {}
    services: dict[str, int] = {}
    total_incidents: int = 0


class IncidentMatrixReport(BaseModel):
    period_start: Optional[date] = None
    period_end: Optional[date] = None
    company_name: str = ""
    category_columns: list[dict[str, str]] = []
    service_columns: list[dict[str, str]] = []
    rows: list[IncidentMatrixRow] = []
    totals: IncidentMatrixRow = IncidentMatrixRow()


class AccidentAttachmentResponse(BaseModel):
    id: int
    file_path: str
    mime_type: Optional[str] = None
    url: Optional[str] = None
    created_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class AccidentReportBase(BaseModel):
    """Shared write fields. Input caps stay here; the response model below is unbounded
    so rows saved before a limit existed (or longer supervisor names) still serialise.
    """

    report_date: date
    supervisor_name: NameStr
    site_id: Optional[int] = None
    guard_id: Optional[int] = None
    sia_number: Optional[str] = Field(default=None, max_length=40)
    accident_type: Optional[str] = Field(default=None, max_length=200)
    accident_time: Optional[str] = Field(default=None, max_length=10)
    accident_location: Optional[str] = Field(default=None, max_length=300)
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    accuracy: Optional[float] = None
    persons_involved: Optional[str] = Field(default=None, max_length=5000)
    police_informed: bool = False
    police_time_informed: Optional[str] = Field(default=None, max_length=10)
    police_time_attended: Optional[str] = Field(default=None, max_length=10)
    police_time_left: Optional[str] = Field(default=None, max_length=10)
    fire_informed: bool = False
    fire_time_informed: Optional[str] = Field(default=None, max_length=10)
    fire_time_attended: Optional[str] = Field(default=None, max_length=10)
    fire_time_left: Optional[str] = Field(default=None, max_length=10)
    ambulance_informed: bool = False
    ambulance_time_informed: Optional[str] = Field(default=None, max_length=10)
    ambulance_time_attended: Optional[str] = Field(default=None, max_length=10)
    ambulance_time_left: Optional[str] = Field(default=None, max_length=10)
    comments: Optional[str] = Field(default=None, max_length=5000)
    action_taken: Optional[str] = Field(default=None, max_length=5000)
    checked_by: Optional[str] = Field(default=None, max_length=100)
    signature_name: Optional[str] = Field(default=None, max_length=100)
    signature_data: Optional[str] = Field(default=None, max_length=600000)
    reviewer_signature_data: Optional[str] = Field(default=None, max_length=600000)


class AccidentReportCreate(AccidentReportBase):
    # False saves a draft (status "open"); True submits it for the manager (status
    # "reported") under the stage-one rules. checked_by / reviewer_signature_data are
    # stage two (POST /accident-reports/{id}/review) and are ignored here.
    submit: bool = False


class AccidentReportUpdate(BaseModel):
    report_date: Optional[date] = None
    supervisor_name: Optional[str] = Field(default=None, max_length=100)
    site_id: Optional[int] = None
    guard_id: Optional[int] = None
    sia_number: Optional[str] = None
    accident_type: Optional[str] = None
    accident_time: Optional[str] = None
    accident_location: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    accuracy: Optional[float] = None
    persons_involved: Optional[str] = None
    police_informed: Optional[bool] = None
    police_time_informed: Optional[str] = None
    police_time_attended: Optional[str] = None
    police_time_left: Optional[str] = None
    fire_informed: Optional[bool] = None
    fire_time_informed: Optional[str] = None
    fire_time_attended: Optional[str] = None
    fire_time_left: Optional[str] = None
    ambulance_informed: Optional[bool] = None
    ambulance_time_informed: Optional[str] = None
    ambulance_time_attended: Optional[str] = None
    ambulance_time_left: Optional[str] = None
    comments: Optional[str] = None
    action_taken: Optional[str] = Field(default=None, max_length=5000)
    checked_by: Optional[str] = Field(default=None, max_length=100)
    signature_name: Optional[str] = None
    signature_data: Optional[str] = Field(default=None, max_length=600000)
    reviewer_signature_data: Optional[str] = Field(default=None, max_length=600000)
    status: Optional[str] = None
    # Submit a draft for the manager (open -> reported); no status permission needed.
    submit: Optional[bool] = None


class AccidentReportResponse(BaseModel):
    """Read model — deliberately unbounded so legacy / long fields still list."""

    id: int
    company_id: int
    client_id: Optional[int] = None
    created_by_user_id: int
    created_by_name: Optional[str] = None
    site_id: Optional[int] = None
    site_name: Optional[str] = None
    guard_id: Optional[int] = None
    guard_name: Optional[str] = None
    reference: Optional[str] = None
    report_date: date
    supervisor_name: str
    sia_number: Optional[str] = None
    accident_type: Optional[str] = None
    accident_time: Optional[str] = None
    accident_location: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    accuracy: Optional[float] = None
    persons_involved: Optional[str] = None
    police_informed: bool = False
    police_time_informed: Optional[str] = None
    police_time_attended: Optional[str] = None
    police_time_left: Optional[str] = None
    fire_informed: bool = False
    fire_time_informed: Optional[str] = None
    fire_time_attended: Optional[str] = None
    fire_time_left: Optional[str] = None
    ambulance_informed: bool = False
    ambulance_time_informed: Optional[str] = None
    ambulance_time_attended: Optional[str] = None
    ambulance_time_left: Optional[str] = None
    comments: Optional[str] = None
    action_taken: Optional[str] = None
    checked_by: Optional[str] = None
    signature_name: Optional[str] = None
    signature_data: Optional[str] = None
    reviewer_signature_data: Optional[str] = None
    status: str = "open"
    submitted_at: Optional[datetime] = None
    reviewed_at: Optional[datetime] = None
    reviewed_by_user_id: Optional[int] = None
    reviewed_by_name: Optional[str] = None
    created_at: datetime
    attachments: list[AccidentAttachmentResponse] = []

    class Config:
        from_attributes = True


# --- Lone worker / check calls -------------------------------------------------------


class LoneWorkerContactIn(BaseModel):
    level: int = Field(ge=1, le=9)
    user_id: Optional[int] = None
    name: Optional[str] = Field(default=None, max_length=120)
    email: Optional[str] = Field(default=None, max_length=EMAIL_MAX)
    phone: Optional[str] = Field(default=None, max_length=40)


class LoneWorkerContactResponse(LoneWorkerContactIn):
    id: int
    policy_id: int

    model_config = ConfigDict(from_attributes=True)


class LoneWorkerPolicyCreate(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    site_id: Optional[int] = None
    check_in_minutes: int = Field(default=60, ge=1, le=24 * 60)
    reminder_minutes: int = Field(default=5, ge=0, le=120)
    grace_minutes: int = Field(default=5, ge=0, le=120)
    escalation_interval_minutes: int = Field(default=5, ge=1, le=120)
    require_location: bool = False
    status: str = "active"
    contacts: List[LoneWorkerContactIn] = Field(default_factory=list)


class LoneWorkerPolicyUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    site_id: Optional[int] = None
    check_in_minutes: Optional[int] = Field(default=None, ge=1, le=24 * 60)
    reminder_minutes: Optional[int] = Field(default=None, ge=0, le=120)
    grace_minutes: Optional[int] = Field(default=None, ge=0, le=120)
    escalation_interval_minutes: Optional[int] = Field(default=None, ge=1, le=120)
    require_location: Optional[bool] = None
    status: Optional[str] = None
    # When supplied the ladder is replaced wholesale; omit it to leave contacts alone.
    contacts: Optional[List[LoneWorkerContactIn]] = None


class LoneWorkerPolicyResponse(BaseModel):
    id: int
    company_id: int
    site_id: Optional[int] = None
    site_name: Optional[str] = None
    name: str
    check_in_minutes: int
    reminder_minutes: int
    grace_minutes: int
    escalation_interval_minutes: int
    require_location: bool = False
    status: str
    contacts: List[LoneWorkerContactResponse] = Field(default_factory=list)

    model_config = ConfigDict(from_attributes=True)


class LoneWorkerSessionStart(BaseModel):
    site_id: Optional[int] = None
    guard_id: Optional[int] = None
    policy_id: Optional[int] = None
    assignment_id: Optional[int] = None
    location_note: Optional[str] = Field(default=None, max_length=200)
    expected_end_at: Optional[datetime] = None
    # Overrides the policy for this session only; the monitoring rules are then frozen.
    check_in_minutes: Optional[int] = Field(default=None, ge=1, le=24 * 60)
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    accuracy: Optional[float] = None
    device_id: Optional[str] = Field(default=None, max_length=120)


class LoneWorkerCheckIn(BaseModel):
    """I'M SAFE. `check_id` is optional — the open check is used when it is omitted."""

    session_id: Optional[int] = None
    check_id: Optional[int] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    accuracy: Optional[float] = None
    note: Optional[str] = Field(default=None, max_length=500)


class LoneWorkerAlarmRequest(BaseModel):
    """I NEED ASSISTANCE / SOS."""

    session_id: Optional[int] = None
    kind: str = "sos"
    notes: Optional[str] = Field(default=None, max_length=500)
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    accuracy: Optional[float] = None


class LoneWorkerSessionEnd(BaseModel):
    session_id: Optional[int] = None
    confirm_safe: bool = True
    note: Optional[str] = Field(default=None, max_length=500)
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    accuracy: Optional[float] = None


class LoneWorkerCheckResponse(BaseModel):
    id: int
    session_id: int
    sequence: int
    due_at: datetime
    reminder_sent_at: Optional[datetime] = None
    responded_at: Optional[datetime] = None
    status: str

    model_config = ConfigDict(from_attributes=True)


class LoneWorkerSessionResponse(BaseModel):
    id: int
    company_id: int
    guard_id: int
    guard_name: Optional[str] = None
    site_id: Optional[int] = None
    site_name: Optional[str] = None
    policy_id: Optional[int] = None
    location_note: Optional[str] = None
    check_in_minutes: int
    reminder_minutes: int
    grace_minutes: int
    started_at: Optional[datetime] = None
    expected_end_at: Optional[datetime] = None
    ended_at: Optional[datetime] = None
    last_check_in_at: Optional[datetime] = None
    status: str
    source: Optional[str] = None
    # Derived live state, the thing the mobile timer and the monitor board render.
    display_status: str = "SESSION ACTIVE"
    next_check_due_at: Optional[datetime] = None
    seconds_to_next_check: Optional[int] = None
    open_incident_id: Optional[int] = None
    open_incident_kind: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None

    model_config = ConfigDict(from_attributes=True)


class LoneWorkerIncidentResponse(BaseModel):
    id: int
    company_id: int
    session_id: Optional[int] = None
    check_id: Optional[int] = None
    guard_id: Optional[int] = None
    guard_name: Optional[str] = None
    site_id: Optional[int] = None
    site_name: Optional[str] = None
    guard_phone: Optional[str] = None
    kind: str
    status: str
    escalation_level: int = 0
    opened_at: Optional[datetime] = None
    acknowledged_at: Optional[datetime] = None
    acknowledged_by: Optional[str] = None
    resolved_at: Optional[datetime] = None
    resolved_by: Optional[str] = None
    resolution: Optional[str] = None
    notes: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    display_status: str = "ESCALATING"

    model_config = ConfigDict(from_attributes=True)


class LoneWorkerIncidentAction(BaseModel):
    notes: Optional[str] = Field(default=None, max_length=1000)


class LoneWorkerResolveRequest(BaseModel):
    # safe | incident | emergency
    resolution: str = "safe"
    notes: Optional[str] = Field(default=None, max_length=1000)


class LoneWorkerContactAttempt(BaseModel):
    """Supervisor logging that they tried to reach the worker."""

    method: str = "call"
    outcome: Optional[str] = Field(default=None, max_length=200)


class LoneWorkerEventResponse(BaseModel):
    id: int
    session_id: Optional[int] = None
    incident_id: Optional[int] = None
    guard_id: Optional[int] = None
    guard: str = ""
    site: str = ""
    event_type: str
    event_label: str = ""
    message: str = ""
    escalation_level: Optional[int] = None
    channel: Optional[str] = None
    recipient: Optional[str] = None
    user: str = ""
    source: str = ""
    event_date: str = ""
    event_time: str = ""
    created_at: str = ""


class JobTitleCreate(StrictModel):
    name: RequiredShortTextStr


class JobTitleUpdate(StrictModel):
    name: RequiredShortTextStr


class JobTitleResponse(BaseModel):
    id: int
    company_id: int
    name: str
    #: Staff currently carrying this title, so the screen can warn before a rename or delete.
    staff_count: int = 0
    created_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)


class DeleteImpactRecord(BaseModel):
    """One thing a permanent delete would take with it."""

    label: str
    count: int
    # What they are, one line each; capped, so there may be fewer than ``count``.
    items: List[str] = []


class DeleteImpactResponse(BaseModel):
    """What pressing "Delete permanently" would actually do to this record.

    ``blockers`` is what stops it outright — a site still carrying shifts, say. When it is
    non-empty the delete will be refused, and archiving is the way forward instead.
    """

    id: int
    name: str
    archived: bool
    records: List[DeleteImpactRecord] = []
    blockers: List[str] = []


# --- HR module: teams -------------------------------------------------------------

class TeamCreate(BaseModel):
    name: str
    description: Optional[str] = None


class TeamUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None


class TeamMembersUpdate(BaseModel):
    guard_ids: List[int] = []


class TeamResponse(BaseModel):
    id: int
    company_id: int
    name: str
    description: Optional[str] = None
    member_count: int = 0
    member_ids: List[int] = []
    created_at: Optional[datetime] = None


class TeamRef(BaseModel):
    """A team as it appears against an employee, e.g. the list view's Team(s) column."""

    id: int
    name: str


# --- HR module: absence -----------------------------------------------------------

class AbsenceCreate(BaseModel):
    guard_id: int
    kind: str
    start_date: date
    end_date: Optional[date] = None
    start_time: Optional[str] = None
    end_time: Optional[str] = None
    #: Omit to bill the employee's own average working day for each day in the range.
    hours: Optional[float] = None
    status: Optional[str] = "approved"
    reason: Optional[str] = None
    notes: Optional[str] = None


class AbsenceUpdate(BaseModel):
    kind: Optional[str] = None
    start_date: Optional[date] = None
    end_date: Optional[date] = None
    start_time: Optional[str] = None
    end_time: Optional[str] = None
    hours: Optional[float] = None
    status: Optional[str] = None
    reason: Optional[str] = None
    notes: Optional[str] = None


class AbsenceResponse(BaseModel):
    id: int
    company_id: int
    guard_id: int
    kind: str
    start_date: date
    end_date: date
    start_time: Optional[str] = None
    end_time: Optional[str] = None
    hours: float = 0
    status: str
    reason: Optional[str] = None
    notes: Optional[str] = None
    created_at: Optional[datetime] = None
    guard_name: Optional[str] = None

    class Config:
        from_attributes = True


class AbsenceKindSummary(BaseModel):
    kind: str
    #: None where the kind has no entitlement to measure against (lateness, other).
    entitlement_hours: Optional[float] = None
    taken_hours: float = 0
    remaining_hours: Optional[float] = None
    pending_hours: float = 0
    logged: int = 0
    pending_count: int = 0


class AbsenceSummaryResponse(BaseModel):
    guard_id: int
    guard_name: str
    period_start: date
    period_end: date
    annual_leave: AbsenceKindSummary
    sickness: AbsenceKindSummary
    lateness: AbsenceKindSummary
    other: AbsenceKindSummary


# --- HR module: emergency contacts -------------------------------------------------

class EmergencyContactBase(BaseModel):
    first_name: str
    last_name: Optional[str] = None
    relationship_to_employee: Optional[str] = None
    mobile_phone: Optional[str] = None
    home_phone: Optional[str] = None
    work_phone: Optional[str] = None
    email: Optional[str] = None
    address_line_1: Optional[str] = None
    address_line_2: Optional[str] = None
    address_line_3: Optional[str] = None
    town_city: Optional[str] = None
    county: Optional[str] = None
    postcode: Optional[str] = None
    country: Optional[str] = None
    is_primary: Optional[bool] = None


class EmergencyContactResponse(EmergencyContactBase):
    id: int
    guard_id: int
    is_primary: bool = False
    created_at: Optional[datetime] = None

    class Config:
        from_attributes = True


# --- HR module: the Employee Hub row ------------------------------------------------

class EmployeeHubRow(BaseModel):
    """One employee as the hub shows them, in either Teams View or List View."""

    id: int
    staff_id: Optional[str] = None
    full_name: str
    job_title: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    photo_url: Optional[str] = None
    teams: List[TeamRef] = []
    #: True once a termination date is set; these are hidden unless asked for.
    terminated: bool = False
    termination_date: Optional[date] = None
    #: Whether this person has a portal login. Drives the "not registered" count.
    registered: bool = False
    archived: bool = False


class EmployeeHubGroup(BaseModel):
    """A team and the employees in it. Team id 0 is the "No team" bucket."""

    team_id: int
    team_name: str
    employees: List[EmployeeHubRow] = []


class EmployeeHubResponse(BaseModel):
    total: int
    #: Membership before the Status filter — keeps the KPI cards stable when View is used.
    scope_total: int = 0
    #: How many of the scope have no portal login yet (independent of Status).
    not_registered: int
    terminated_count: int
    groups: List[EmployeeHubGroup] = []
    employees: List[EmployeeHubRow] = []


# --- HR module: documents ----------------------------------------------------------

class DocumentDetailResponse(BaseModel):
    """One document as the Details tab shows it."""

    id: int
    guard_id: int
    guard_name: Optional[str] = None
    document_type: str
    file_name: Optional[str] = None
    folder: Optional[str] = None
    #: Short label for the Information panel — "Word", "Pdf", "Image".
    file_type: str
    mime_type: str
    file_size: Optional[int] = None
    #: False means the page shows "Preview unavailable for this file type" instead.
    previewable: bool = False
    expiry_date: Optional[date] = None
    follow_up_date: Optional[date] = None
    visible_to_employee: bool = True
    requires_acceptance: bool = False
    uploaded_by: Optional[str] = None
    created_at: Optional[datetime] = None


class DocumentSettingsUpdate(BaseModel):
    document_type: Optional[str] = None
    folder: Optional[str] = None
    expiry_date: Optional[date] = None
    follow_up_date: Optional[date] = None
    visible_to_employee: Optional[bool] = None
    requires_acceptance: Optional[bool] = None


class DocumentReceiptRow(BaseModel):
    user_id: int
    name: Optional[str] = None
    email: Optional[str] = None
    read_at: Optional[datetime] = None
    accepted_at: Optional[datetime] = None
