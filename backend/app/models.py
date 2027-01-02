import enum
import uuid
from datetime import datetime, timezone
from sqlalchemy import Column, Integer, String, ForeignKey, Date, DateTime, Boolean, Float, Text, UniqueConstraint, Enum, Uuid, Index
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func
from sqlalchemy.sql.expression import true as sql_true
from app.database import Base


def _utcnow():
    return datetime.now(timezone.utc)


class ContractorKind(str, enum.Enum):
    main = "main"
    sub = "sub"


class Role(Base):
    __tablename__ = "roles"
    __table_args__ = (UniqueConstraint("company_id", "slug", name="uq_roles_company_slug"),)
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    name = Column(String, nullable=False)
    slug = Column(String, nullable=False)
    is_system = Column(Boolean, default=False)
    permissions_json = Column(Text, nullable=False, default="{}")
    company = relationship("Company", back_populates="roles")
    users = relationship("User", back_populates="role_row")
    module_permissions = relationship(
        "RoleModulePermission", back_populates="role", cascade="all, delete-orphan"
    )
    module_actions = relationship(
        "RoleModuleAction", back_populates="role", cascade="all, delete-orphan"
    )


class AppModule(Base):
    """Platform module registry — sidebar sections and permission matrix rows."""
    __tablename__ = "app_modules"
    id = Column(Integer, primary_key=True, index=True)
    key = Column(String, unique=True, nullable=False, index=True)
    name = Column(String, nullable=False)
    icon = Column(String, nullable=False, default="LayoutDashboard")
    sidebar_path = Column(String, nullable=False)
    sidebar_order = Column(Integer, default=0)
    section_key = Column(String, default="sectionOperations")
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    role_permissions = relationship("RoleModulePermission", back_populates="module")
    role_actions = relationship("RoleModuleAction", back_populates="module")


class RoleModulePermission(Base):
    __tablename__ = "role_module_permissions"
    __table_args__ = (UniqueConstraint("role_id", "module_id", name="uq_role_module_perm"),)
    id = Column(Integer, primary_key=True, index=True)
    role_id = Column(Integer, ForeignKey("roles.id"), nullable=False, index=True)
    module_id = Column(Integer, ForeignKey("app_modules.id"), nullable=False, index=True)
    can_view = Column(Boolean, default=False)
    can_create = Column(Boolean, default=False)
    can_edit = Column(Boolean, default=False)
    can_delete = Column(Boolean, default=False)
    role = relationship("Role", back_populates="module_permissions")
    module = relationship("AppModule", back_populates="role_permissions")


class RoleModuleAction(Base):
    """One granular action grant, e.g. role X may ``rota.publish``.

    ``RoleModulePermission`` above stays as the coarse view/create/edit/delete record
    that the legacy ``PERM_*`` expansion reads; this table carries the full action set
    defined in :mod:`app.module_actions`, including the four CRUD keys.
    """

    __tablename__ = "role_module_actions"
    __table_args__ = (
        UniqueConstraint("role_id", "module_id", "action_key", name="uq_role_module_action"),
    )
    id = Column(Integer, primary_key=True, index=True)
    role_id = Column(Integer, ForeignKey("roles.id"), nullable=False, index=True)
    module_id = Column(Integer, ForeignKey("app_modules.id"), nullable=False, index=True)
    action_key = Column(String, nullable=False, index=True)
    allowed = Column(Boolean, default=False)
    role = relationship("Role", back_populates="module_actions")
    module = relationship("AppModule", back_populates="role_actions")


class User(Base):
    __tablename__ = "users"
    id = Column(Integer, primary_key=True, index=True)
    email = Column(String, unique=True, index=True, nullable=False)
    password_hash = Column(String, nullable=False)
    full_name = Column(String, nullable=False)
    role = Column(String, default="company_admin")
    role_id = Column(Integer, ForeignKey("roles.id"), nullable=True)
    is_active = Column(Boolean, default=True)
    email_verified = Column(Boolean, default=False)
    auth_provider = Column(String, default="local")
    oauth_subject = Column(String, nullable=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"))
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=True)
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=True)
    sidebar_modules_json = Column(Text, nullable=True)
    theme_preference = Column(String, nullable=True)
    notification_sound_muted = Column(Boolean, default=False)
    # IANA name (e.g. "America/New_York") reported by the user's own device; drives every
    # clock, date boundary and notification time for this person. See timezone_service.
    timezone = Column(String(64), nullable=True)
    mfa_enabled = Column(Boolean, default=False)
    mfa_secret = Column(String, nullable=True)
    mfa_backup_codes_json = Column(Text, nullable=True)
    failed_login_count = Column(Integer, default=0)
    lockout_until = Column(DateTime(timezone=True), nullable=True)
    post_lockout_watch = Column(Boolean, default=False)
    must_reset_password = Column(Boolean, default=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company", back_populates="users", foreign_keys=[company_id])
    admin_company = relationship("Company", back_populates="admin", uselist=False, foreign_keys="Company.admin_id")
    role_row = relationship("Role", back_populates="users", foreign_keys=[role_id])
    site_pins = relationship("UserSite", back_populates="user", cascade="all, delete-orphan")
    company_memberships = relationship(
        "UserCompanyMembership",
        back_populates="user",
        cascade="all, delete-orphan",
        foreign_keys="UserCompanyMembership.user_id",
    )


class UserCompanyMembership(Base):
    """One employment / portal role for a login in a tenant.

    ``users.email`` stays globally unique so a person signs in once. Each row here
    is a separate tenant assignment (role, staff profile, client) so the same
    person can work for X Facilities Group and TSS without sharing rota or
    attendance data. ``users.company_id`` is the *active* tenant for this session.
    """

    __tablename__ = "user_company_memberships"
    __table_args__ = (
        UniqueConstraint("user_id", "company_id", name="uq_user_company_membership"),
    )
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    role_id = Column(Integer, ForeignKey("roles.id"), nullable=True)
    role = Column(String, nullable=True)
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=True)
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=True)
    is_active = Column(Boolean, default=True, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    user = relationship("User", back_populates="company_memberships", foreign_keys=[user_id])
    company = relationship("Company")
    role_row = relationship("Role", foreign_keys=[role_id])


class UserSite(Base):
    """Pins a portal login to specific sites.

    No rows for a user means "not pinned", which portal_access reads as the pre-existing
    behaviour: a client login sees every site of its client. Rows narrow that set; they can
    never widen it, so every write path must check the site belongs to the user's client.
    """

    __tablename__ = "user_sites"
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    site_id = Column(Integer, ForeignKey("sites.id"), nullable=False, index=True)
    # Denormalised so scope checks never have to join back through sites for the tenant.
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    __table_args__ = (UniqueConstraint("user_id", "site_id", name="uq_user_site"),)
    user = relationship("User", back_populates="site_pins")
    site = relationship("Site")


class Company(Base):
    __tablename__ = "companies"
    id = Column(Integer, primary_key=True, index=True)
    # Public Company ID for login. Not the integer primary key.
    login_id = Column(String(16), unique=True, nullable=True, index=True)
    name = Column(String, nullable=False)
    # IANA name; seeded from the administrator's device and used for background jobs that
    # have no request. NULL means "not known yet" — never an implicit region.
    timezone = Column(String(64), nullable=True)
    admin_id = Column(Integer, ForeignKey("users.id"), unique=True, nullable=False)
    subscription_tier = Column(String, default="basic")
    subscription_status = Column(String, default="pending")
    subscription_start = Column(DateTime(timezone=True))
    subscription_end = Column(DateTime(timezone=True))
    billing_cycle = Column(String, default="monthly")
    max_users = Column(Integer)
    enabled_modules_json = Column(Text)
    stripe_customer_id = Column(String)
    stripe_subscription_id = Column(String)
    stripe_connect_account_id = Column(String)
    stripe_payment_method_id = Column(String)
    card_verified_at = Column(DateTime(timezone=True), nullable=True)
    logo_path = Column(String)
    account_name = Column(String)
    bank_name = Column(String)
    sort_code = Column(String)
    account_number = Column(String)
    iban = Column(String)
    swift_code = Column(String)
    email = Column(String)
    phone = Column(String)
    address = Column(String)
    postcode = Column(String)
    address_line_2 = Column(String)
    town_city = Column(String)
    county = Column(String)
    country = Column(String)
    # Where staff may clock in and out at sites with a location: onsite, flexible_clock_out
    # or flexible. See clock_location_service.
    geofence_mode = Column(String(32), nullable=False, default="onsite", server_default="onsite")
    # Approximate headcount band picked at signup (e.g. "20–49").
    workforce_size = Column(String, nullable=True)
    website = Column(String)
    registration_number = Column(String)
    vat_number = Column(String)
    email_templates_json = Column(Text)
    # {trigger_key: bool}; see email_trigger_settings. Missing key = on.
    email_triggers_json = Column(Text, nullable=True)
    smtp_server = Column(String)
    smtp_port = Column(Integer, default=587)
    smtp_username = Column(String)
    smtp_password = Column(String)
    smtp_from = Column(String)
    smtp_from_name = Column(String)
    # Copied on every invoice and payment-reminder email the company sends.
    smtp_cc_email = Column(String, nullable=True)
    # IMAP side of the same mailbox, used only to file a copy of each sent email in Sent.
    imap_server = Column(String, nullable=True)  # blank: derived from the SMTP host
    imap_port = Column(Integer, nullable=True)  # blank: 993
    imap_sent_folder = Column(String, nullable=True)  # blank: auto-detected
    smtp_save_to_sent = Column(Boolean, nullable=False, default=True, server_default=sql_true())
    twilio_account_sid = Column(String)
    twilio_auth_token = Column(String)
    twilio_phone_number = Column(String)
    sms_templates_json = Column(Text)
    contract_expiry_alert_sent_date = Column(Date, nullable=True)
    account_status = Column(String, default="active")
    locked_at = Column(DateTime(timezone=True), nullable=True)
    locked_reason = Column(Text, nullable=True)
    archived_at = Column(DateTime(timezone=True), nullable=True)
    archived_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    # Platform billing credit from approved refunds (GBP). Does not replace Stripe balance.
    account_credit_balance = Column(Float, default=0)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    admin = relationship("User", back_populates="admin_company", foreign_keys=[admin_id])
    users = relationship("User", back_populates="company", foreign_keys="User.company_id")
    roles = relationship("Role", back_populates="company", cascade="all, delete-orphan")
    guards = relationship("Guard", back_populates="company", cascade="all, delete-orphan")
    sites = relationship("Site", back_populates="company", cascade="all, delete-orphan")
    clients = relationship("Client", back_populates="company", cascade="all, delete-orphan")
    bank_accounts = relationship("CompanyBankAccount", back_populates="company", cascade="all, delete-orphan")
    main_contractors = relationship("MainContractor", back_populates="company", cascade="all, delete-orphan")
    sub_contractors = relationship("SubContractor", back_populates="company", cascade="all, delete-orphan")
    allowances = relationship("Allowance", back_populates="company", cascade="all, delete-orphan")
    payrolls = relationship("Payroll", back_populates="company", cascade="all, delete-orphan")
    invoices = relationship("Invoice", back_populates="company", cascade="all, delete-orphan")
    payments = relationship("Payment", back_populates="company", cascade="all, delete-orphan")
    credit_notes = relationship("CreditNote", back_populates="company", cascade="all, delete-orphan")
    special_days = relationship("SpecialDay", back_populates="company", cascade="all, delete-orphan")
    directory_contractors = relationship("Contractor", back_populates="company", cascade="all, delete-orphan")
    job_titles = relationship("JobTitle", back_populates="company", cascade="all, delete-orphan")
    rota_plans = relationship("RotaPlan", back_populates="company", cascade="all, delete-orphan")
    subscription_receipts = relationship("SubscriptionReceipt", back_populates="company", cascade="all, delete-orphan")
    subscription_invoices = relationship("SubscriptionInvoice", back_populates="company", cascade="all, delete-orphan")
    company_subscriptions = relationship("CompanySubscription", back_populates="company", cascade="all, delete-orphan")
    billing_receipts = relationship("BillingReceipt", back_populates="company", cascade="all, delete-orphan")
    staff_requests = relationship("StaffRequest", back_populates="company", cascade="all, delete-orphan")
    expenses = relationship("Expense", back_populates="company", cascade="all, delete-orphan")
    sms_logs = relationship("SmsLog", back_populates="company", cascade="all, delete-orphan")
    email_logs = relationship("EmailLog", back_populates="company", cascade="all, delete-orphan")
    api_usage_logs = relationship("ApiUsageLog", back_populates="company", cascade="all, delete-orphan")
    leads = relationship("Lead", back_populates="company", cascade="all, delete-orphan")
    patrol_routes = relationship("PatrolRoute", back_populates="company", cascade="all, delete-orphan")
    patrol_checkpoints = relationship("PatrolCheckpoint", back_populates="company", cascade="all, delete-orphan")
    patrol_sessions = relationship("PatrolSession", back_populates="company", cascade="all, delete-orphan")
    patrol_logs = relationship("PatrolLog", back_populates="company", cascade="all, delete-orphan")
    patrol_alerts = relationship("PatrolAlert", back_populates="company", cascade="all, delete-orphan")
    incidents = relationship("Incident", back_populates="company", cascade="all, delete-orphan")


class SmsLog(Base):
    __tablename__ = "sms_logs"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    recipient = Column(String, nullable=False)
    body = Column(Text, nullable=False)
    template_key = Column(String)
    status = Column(String, default="sent")
    error_message = Column(String)
    twilio_sid = Column(String)
    sent_at = Column(DateTime(timezone=True), server_default=func.now())
    company = relationship("Company", back_populates="sms_logs")


class EmailLog(Base):
    __tablename__ = "email_logs"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    recipient = Column(String, nullable=False)
    subject = Column(String)
    template_key = Column(String)
    status = Column(String, default="sent")
    sent_at = Column(DateTime(timezone=True), server_default=func.now())
    company = relationship("Company", back_populates="email_logs")


class ApiUsageLog(Base):
    __tablename__ = "api_usage_logs"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    path = Column(String)
    method = Column(String, default="GET")
    status_code = Column(Integer, nullable=True, index=True)
    duration_ms = Column(Integer, nullable=True)
    logged_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    company = relationship("Company", back_populates="api_usage_logs")


class ServerMetricSnapshot(Base):
    """Periodic host/app metric sample for Super Admin historical charts."""

    __tablename__ = "server_metric_snapshots"
    id = Column(Integer, primary_key=True, index=True)
    captured_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    cpu_percent = Column(Float)
    ram_percent = Column(Float)
    ram_used_mb = Column(Float)
    disk_percent = Column(Float)
    disk_used_gb = Column(Float)
    load_1 = Column(Float)
    load_5 = Column(Float)
    load_15 = Column(Float)
    process_rss_mb = Column(Float)
    api_rps = Column(Float)
    api_error_rate = Column(Float)
    payload_json = Column(Text)


class SubscriptionReceipt(Base):
    __tablename__ = "subscription_receipts"
    id = Column(Integer, primary_key=True, index=True)
    ref_id = Column(String, unique=True, index=True, nullable=False)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    subscription_tier = Column(String, nullable=False)
    amount = Column(Float, nullable=False)
    period_days = Column(Integer, default=30)
    status = Column(String, default="pending")
    period_start = Column(DateTime(timezone=True))
    period_end = Column(DateTime(timezone=True))
    paid_at = Column(DateTime(timezone=True))
    stripe_checkout_session_id = Column(String)
    stripe_subscription_id = Column(String)
    billing_cycle = Column(String, default="monthly")
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    company = relationship("Company", back_populates="subscription_receipts")
    user = relationship("User")


class PlatformSetting(Base):
    __tablename__ = "platform_settings"
    key = Column(String, primary_key=True)
    value = Column(Text)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class StripePlanPrice(Base):
    __tablename__ = "stripe_plan_prices"
    __table_args__ = (UniqueConstraint("tier", "billing_cycle", name="uq_stripe_plan_price"),)
    id = Column(Integer, primary_key=True, index=True)
    tier = Column(String, nullable=False)
    billing_cycle = Column(String, nullable=False)
    stripe_product_id = Column(String)
    stripe_price_id = Column(String, unique=True, index=True)
    unit_amount = Column(Integer)
    currency = Column(String, default="gbp")
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class CompanySubscription(Base):
    __tablename__ = "company_subscriptions"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    stripe_customer_id = Column(String)
    stripe_subscription_id = Column(String, unique=True, index=True)
    stripe_price_id = Column(String)
    plan_tier = Column(String, nullable=False)
    billing_cycle = Column(String, default="monthly")
    status = Column(String, default="active")
    current_period_start = Column(DateTime(timezone=True))
    current_period_end = Column(DateTime(timezone=True))
    cancel_at_period_end = Column(Boolean, default=False)
    canceled_at = Column(DateTime(timezone=True))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    company = relationship("Company", back_populates="company_subscriptions")
    user = relationship("User")
    billing_receipts = relationship("BillingReceipt", back_populates="subscription")


class BillingReceipt(Base):
    __tablename__ = "billing_receipts"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    subscription_id = Column(Integer, ForeignKey("company_subscriptions.id"))
    stripe_invoice_id = Column(String, unique=True, index=True)
    receipt_number = Column(String, unique=True, index=True)
    amount = Column(Float, nullable=False)
    amount_refunded = Column(Float, default=0)
    currency = Column(String, default="gbp")
    plan_name = Column(String)
    billing_cycle = Column(String)
    payment_method_last4 = Column(String)
    invoice_url = Column(String)
    next_renewal_date = Column(DateTime(timezone=True))
    paid_at = Column(DateTime(timezone=True))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    company = relationship("Company", back_populates="billing_receipts")
    user = relationship("User")
    subscription = relationship("CompanySubscription", back_populates="billing_receipts")


class SubscriptionInvoice(Base):
    __tablename__ = "subscription_invoices"
    id = Column(Integer, primary_key=True, index=True)
    invoice_number = Column(String, unique=True, index=True, nullable=False)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    subscription_tier = Column(String, nullable=False)
    billing_cycle = Column(String, default="monthly")
    period_start = Column(DateTime(timezone=True))
    period_end = Column(DateTime(timezone=True))
    due_date = Column(Date, nullable=False)
    amount_ex_vat = Column(Float, nullable=False)
    vat_amount = Column(Float, nullable=False)
    total_amount = Column(Float, nullable=False)
    amount_paid = Column(Float, default=0)
    status = Column(String, default="unpaid")
    email_sent = Column(Boolean, default=False)
    sent_at = Column(DateTime(timezone=True))
    paid_at = Column(DateTime(timezone=True))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    company = relationship("Company", back_populates="subscription_invoices")


class LoginLog(Base):
    __tablename__ = "login_logs"
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    email = Column(String)
    full_name = Column(String)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=True, index=True)
    login_at = Column(DateTime(timezone=True), server_default=func.now())
    ip_address = Column(String)
    user_agent = Column(String)
    status = Column(String, nullable=False)


class UserSession(Base):
    """Server-side record of one signed-in session.

    Access tokens carry a `jti` that points here. Holding the session in the database
    is what makes logout and idle timeout real: a stateless JWT cannot be withdrawn
    before it expires, so "log out" used to mean nothing more than the tab forgetting
    its token. Every authenticated request checks the row, so revoking it takes effect
    on the next call from any tab or device.
    """

    __tablename__ = "user_sessions"
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    jti = Column(String(64), nullable=False, unique=True, index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    # Bumped on use; the idle window is measured from here.
    last_seen_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    # Hard ceiling, independent of activity.
    expires_at = Column(DateTime(timezone=True), nullable=False, index=True)
    # Idle window for this session specifically, so a "remember me" sign-in can be more
    # forgiving than a shared-terminal one without the expiry check needing to know why.
    idle_timeout_minutes = Column(Integer, nullable=False, default=30)
    revoked_at = Column(DateTime(timezone=True), nullable=True)
    ip_address = Column(String)
    user_agent = Column(String)
    # Impersonation. When set, this session belongs to a super admin acting AS
    # ``user_id``. ``expires_at`` above is a hard ceiling that ``touch()`` never extends,
    # so the short impersonation window cannot be stretched by activity.
    impersonator_user_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    # The super admin's own session, which stays live throughout and is what exiting
    # returns to. Re-checked on every request: if they log out, this session dies with it.
    parent_jti = Column(String(64), nullable=True, index=True)
    impersonation_mode = Column(String, nullable=True)
    impersonation_reason = Column(Text, nullable=True)
    # Tenant pinned at login. Subsequent requests use this, not a client-supplied company id.
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=True, index=True)
    user = relationship("User", foreign_keys=[user_id])
    impersonator = relationship("User", foreign_keys=[impersonator_user_id])


class JobTitle(Base):
    """A company's own list of staff job titles, managed from Staff → Job titles.

    Guard.job_title stays a plain string: this table is the pick-list the forms offer,
    not a foreign key, so an old title on a staff record never blocks editing the list.
    """

    __tablename__ = "job_titles"
    __table_args__ = (UniqueConstraint("company_id", "name", name="uq_job_title_company_name"),)
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    name = Column(String, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company", back_populates="job_titles")


class Contractor(Base):
    __tablename__ = "contractors"
    id = Column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    name = Column(String, nullable=False)
    type = Column(Enum(ContractorKind, values_callable=lambda x: [e.value for e in x], native_enum=False), nullable=False)
    contact_email = Column(String)
    contact_phone = Column(String)
    address = Column(String)
    town_city = Column(String)
    postcode = Column(String)
    address_line_2 = Column(String)
    county = Column(String)
    country = Column(String)
    # Same general details as a client or site.
    contact_person = Column(String, nullable=True)
    mobile = Column(String, nullable=True)
    website = Column(String, nullable=True)
    reference = Column(String, nullable=True)
    vat_number = Column(String, nullable=True)
    company_number = Column(String, nullable=True)
    billing_name = Column(String, nullable=True)
    billing_address = Column(String, nullable=True)
    billing_address_line_2 = Column(String, nullable=True)
    billing_town_city = Column(String, nullable=True)
    billing_county = Column(String, nullable=True)
    billing_postcode = Column(String, nullable=True)
    billing_country = Column(String, nullable=True)
    payment_terms_days = Column(Integer, nullable=True)
    contract_start_date = Column(Date, nullable=True)
    contract_end_date = Column(Date, nullable=True)
    color = Column(String, nullable=True)
    notes = Column(Text, nullable=True)
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), default=_utcnow)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), default=_utcnow, onupdate=_utcnow)
    company = relationship("Company", back_populates="directory_contractors")
    assignments_as_main = relationship(
        "ContractorAssignment",
        foreign_keys="ContractorAssignment.main_contractor_id",
        back_populates="main_contractor",
        cascade="all, delete-orphan",
    )
    assignments_as_sub = relationship(
        "ContractorAssignment",
        foreign_keys="ContractorAssignment.sub_contractor_id",
        back_populates="sub_contractor",
        cascade="all, delete-orphan",
    )
    guards = relationship("Guard", back_populates="contractor")
    sites = relationship("Site", back_populates="contractor")


class ContractorAssignment(Base):
    __tablename__ = "contractor_assignments"
    __table_args__ = (
        UniqueConstraint(
            "company_id",
            "main_contractor_id",
            "sub_contractor_id",
            "site_id",
            name="uq_contractor_assignment_company_main_sub_site",
        ),
    )
    id = Column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    main_contractor_id = Column(Uuid(as_uuid=True), ForeignKey("contractors.id"), nullable=False)
    sub_contractor_id = Column(Uuid(as_uuid=True), ForeignKey("contractors.id"), nullable=False)
    site_id = Column(Integer, ForeignKey("sites.id"))
    start_date = Column(Date)
    end_date = Column(Date)
    notes = Column(Text)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    company = relationship("Company")
    main_contractor = relationship("Contractor", foreign_keys=[main_contractor_id], back_populates="assignments_as_main")
    sub_contractor = relationship("Contractor", foreign_keys=[sub_contractor_id], back_populates="assignments_as_sub")
    site = relationship("Site", back_populates="contractor_assignments")


class IssuedStaffId(Base):
    """Every Staff ID ever handed out, so none is reused after a permanent delete."""

    __tablename__ = "issued_staff_ids"
    staff_id = Column(String(16), primary_key=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class Guard(Base):
    __tablename__ = "guards"
    id = Column(Integer, primary_key=True, index=True)
    # Shown to people; assigned once by staff_id_service. Not the integer primary key.
    staff_id = Column(String(16), unique=True, nullable=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    contractor_id = Column(Uuid(as_uuid=True), ForeignKey("contractors.id"))
    main_contractor_id = Column(Integer, ForeignKey("main_contractors.id"))
    sub_contractor_id = Column(Integer, ForeignKey("sub_contractors.id"))
    full_name = Column(String, nullable=False)
    title = Column(String)
    first_name = Column(String)
    middle_name = Column(String)
    last_name = Column(String)
    gender = Column(String)
    ethnicity = Column(String)
    date_of_birth = Column(Date)
    email = Column(String)
    phone = Column(String)
    work_phone = Column(String)
    job_title = Column(String)
    photo_path = Column(String)
    employment_start_date = Column(Date)
    probation_end_date = Column(Date)
    address_line_1 = Column(String)
    address_line_2 = Column(String)
    address_line_3 = Column(String)
    town_city = Column(String)
    county = Column(String)
    postcode = Column(String)
    country = Column(String)
    emergency_first_name = Column(String)
    emergency_last_name = Column(String)
    emergency_mobile = Column(String)
    emergency_home_phone = Column(String)
    emergency_work_phone = Column(String)
    emergency_relationship = Column(String)
    emergency_address_line_1 = Column(String)
    emergency_address_line_2 = Column(String)
    emergency_address_line_3 = Column(String)
    emergency_town_city = Column(String)
    emergency_county = Column(String)
    emergency_postcode = Column(String)
    emergency_country = Column(String)
    bank_account_name = Column(String)
    bank_name = Column(String)
    bank_branch = Column(String)
    bank_account_number = Column(String)
    bank_sort_code = Column(String)
    tax_code = Column(String)
    ni_number = Column(String)
    passport_number = Column(String)
    passport_country = Column(String)
    passport_expiry_date = Column(Date)
    driving_licence_country = Column(String)
    driving_licence_class = Column(String)
    driving_licence_expiry_date = Column(Date)
    holiday_jurisdiction = Column(String)
    employee_type = Column(String)
    working_time_pattern = Column(String)
    company_full_time_week_hrs = Column(Integer)
    company_full_time_week_mins = Column(Integer)
    entitlement_unit = Column(String)
    contracted_week_hrs = Column(Integer)
    contracted_week_mins = Column(Integer)
    average_day_hrs = Column(Integer)
    average_day_mins = Column(Integer)
    annual_leave_equivalent_hrs = Column(Integer)
    annual_leave_equivalent_mins = Column(Integer)
    leave_year_start_day = Column(Integer)
    leave_year_start_month = Column(Integer)
    leave_entitlement_hrs = Column(Integer)
    leave_entitlement_mins = Column(Integer)
    leave_allowance_hrs = Column(Integer)
    leave_allowance_mins = Column(Integer)
    badge_number = Column(String, unique=True)
    license_number = Column(String)
    sia_number = Column(String)
    sia_expiry_date = Column(Date)
    visa_status = Column(String)
    visa_expiry_date = Column(Date)
    share_code = Column(String)
    share_code_expiry_date = Column(Date)
    rtw_status = Column(String)
    employment_history = Column(Text)
    address = Column(String)
    dbs_status = Column(String)
    weekly_contracted_hours = Column(Float, default=40.0)
    service_area = Column(String)
    nearby_areas = Column(String)
    has_car = Column(Boolean, default=False)
    available_days = Column(String)
    availability_timing = Column(String)
    pay_frequency = Column(String, default="weekly")

    # --- Employee profile: Personal tab -------------------------------------------
    personal_email = Column(String)
    home_phone = Column(String)
    work_extension = Column(String)
    # Medical information is shown to the employee, so it is kept apart from the
    # Sensitive information section rather than mixed in with tax and eligibility.
    covid_vaccinated = Column(String)
    medical_notes = Column(Text)

    # --- Employee profile: Employment tab -----------------------------------------
    contract_type = Column(String)
    working_location = Column(String)
    reports_to = Column(String)
    probation_required = Column(Boolean, default=False)
    notice_period = Column(String)
    salary_amount = Column(Float)
    salary_rate = Column(String)
    salary_frequency = Column(String)
    employment_pay_type = Column(String)
    pay_method = Column(String)
    hourly_rate = Column(Float)
    per_job_rate = Column(Float)
    payroll_number = Column(String)
    pension_scheme = Column(String)
    pension_contribution = Column(String)
    external_reference = Column(String)
    employee_notes = Column(Text)
    sickness_entitlement_hrs = Column(Integer)
    sickness_entitlement_mins = Column(Integer)

    # --- Termination ---------------------------------------------------------------
    # A terminated employee is not archived: they stay in the lists behind the
    # "include terminated employees" switch, because their leaving date is what payroll
    # and reporting need. Archiving is the separate act of hiding the record entirely.
    termination_date = Column(Date)
    termination_reason = Column(String)
    termination_notes = Column(Text)

    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    # Soft delete ("archived"): the row stays for its history — past shifts, invoices and
    # payroll still resolve their names — but it is hidden from every list and picker
    # until restored. Permanent deletion is a separate, explicit action.
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company = relationship("Company", back_populates="guards")
    contractor = relationship("Contractor", foreign_keys=[contractor_id])
    main_contractor = relationship("MainContractor", back_populates="guards")
    sub_contractor = relationship("SubContractor", back_populates="guards")
    assignments = relationship("Assignment", back_populates="guard", cascade="all, delete-orphan")
    documents = relationship("GuardDocument", back_populates="guard", cascade="all, delete-orphan")
    rates = relationship("GuardRate", back_populates="guard", cascade="all, delete-orphan")
    attendances = relationship("Attendance", back_populates="guard", cascade="all, delete-orphan")
    payrolls = relationship("Payroll", back_populates="guard", cascade="all, delete-orphan")
    team_memberships = relationship("TeamMember", back_populates="guard", cascade="all, delete-orphan")
    absences = relationship("AbsenceRecord", back_populates="guard", cascade="all, delete-orphan")
    emergency_contacts = relationship("EmergencyContact", back_populates="guard", cascade="all, delete-orphan")

    @property
    def is_terminated(self) -> bool:
        return self.termination_date is not None

    @property
    def photo_url(self):
        if self.photo_path:
            return f"/guards/{self.id}/photo"
        return None

class GuardDocument(Base):
    __tablename__ = "guard_documents"
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=False)
    document_type = Column(String, nullable=False)
    file_path = Column(String, nullable=False)
    file_name = Column(String)
    expiry_date = Column(Date)
    # Folder is free text rather than a table: documents are filed per employee and the
    # folder is a label on the breadcrumb, not something to manage in its own screen.
    folder = Column(String)
    file_size = Column(Integer)
    mime_type = Column(String)
    uploaded_by_user_id = Column(Integer, ForeignKey("users.id"))
    # A date to chase the document again — a contract to re-sign, a certificate to renew.
    follow_up_date = Column(Date)
    # Settings tab: whether the employee sees it at all, and whether they must accept it.
    visible_to_employee = Column(Boolean, default=True, nullable=False)
    requires_acceptance = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    guard = relationship("Guard", back_populates="documents")
    uploaded_by = relationship("User", foreign_keys=[uploaded_by_user_id])
    receipts = relationship("DocumentReadReceipt", back_populates="document", cascade="all, delete-orphan")


class DocumentReadReceipt(Base):
    """Who has opened a document, and who has accepted it.

    One row per person per document: ``read_at`` is stamped the first time they open it,
    ``accepted_at`` only when the document asks for acceptance and they give it.
    """

    __tablename__ = "document_read_receipts"
    __table_args__ = (UniqueConstraint("document_id", "user_id", name="uq_document_receipt_user"),)
    id = Column(Integer, primary_key=True, index=True)
    document_id = Column(Integer, ForeignKey("guard_documents.id"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    read_at = Column(DateTime(timezone=True))
    accepted_at = Column(DateTime(timezone=True))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    document = relationship("GuardDocument", back_populates="receipts")
    user = relationship("User", foreign_keys=[user_id])


class CentreDocument(Base):
    """One item in the Document Centre ("Documents & Forms").

    The four types share this table and differ only in which parts they use:
    ``readable`` has a file, ``fillable`` has a form_schema, ``read_sign`` has a file and
    a declaration, ``fill_sign`` has a form_schema and a declaration. ``category`` says
    which section it is filed under, and the matching id says which site, client or
    employee it belongs to (company documents have none).
    """

    __tablename__ = "centre_documents"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    doc_type = Column(String, nullable=False, index=True)  # readable | fillable | read_sign | fill_sign
    category = Column(String, nullable=False, index=True)  # site | employee | client | company
    site_id = Column(Integer, ForeignKey("sites.id"), nullable=True, index=True)
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=True, index=True)
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=True, index=True)
    title = Column(String, nullable=False)
    description = Column(Text)
    version = Column(Integer, nullable=False, default=1)
    status = Column(String, nullable=False, default="draft", index=True)  # draft | published | archived
    file_path = Column(String)
    file_name = Column(String)
    mime_type = Column(String)
    file_size = Column(Integer)
    # JSON list of fields: {key, label, type, required, options, help, show_if: {key, equals}}
    form_schema = Column(Text)
    declaration_text = Column(Text)
    requires_signature = Column(Boolean, nullable=False, default=False)
    requires_countersign = Column(Boolean, nullable=False, default=False)
    requires_approval = Column(Boolean, nullable=False, default=False)
    allow_download = Column(Boolean, nullable=False, default=True)
    mandatory = Column(Boolean, nullable=False, default=False)
    notify_users = Column(Boolean, nullable=False, default=True)
    reminders_enabled = Column(Boolean, nullable=False, default=False)
    effective_date = Column(Date)
    due_date = Column(Date)
    expiry_date = Column(Date)
    created_by_user_id = Column(Integer, ForeignKey("users.id"))
    published_at = Column(DateTime(timezone=True))
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    site = relationship("Site", foreign_keys=[site_id])
    client = relationship("Client", foreign_keys=[client_id])
    guard = relationship("Guard", foreign_keys=[guard_id])
    created_by = relationship("User", foreign_keys=[created_by_user_id])
    assignments = relationship("CentreDocumentAssignment", back_populates="document", cascade="all, delete-orphan")
    submissions = relationship("CentreDocumentSubmission", back_populates="document", cascade="all, delete-orphan")
    versions = relationship(
        "CentreDocumentVersion",
        back_populates="document",
        cascade="all, delete-orphan",
        order_by="CentreDocumentVersion.version.desc()",
    )


class CentreDocumentAssignment(Base):
    """Who a Centre document is for. ``all`` = every staff member; ``role`` = a role id;
    ``site`` = staff rostered at that site; ``guard`` = one employee."""

    __tablename__ = "centre_document_assignments"
    id = Column(Integer, primary_key=True, index=True)
    document_id = Column(Integer, ForeignKey("centre_documents.id"), nullable=False, index=True)
    target_kind = Column(String, nullable=False)
    target_id = Column(Integer, nullable=True)
    due_date = Column(Date)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    document = relationship("CentreDocument", back_populates="assignments")


class CentreDocumentSubmission(Base):
    """One person's progress on one Centre document: viewed, filled, signed, reviewed.

    Approved rows are locked; a returned row can be corrected and submitted again.
    """

    __tablename__ = "centre_document_submissions"
    __table_args__ = (UniqueConstraint("document_id", "user_id", name="uq_centre_submission_user"),)
    id = Column(Integer, primary_key=True, index=True)
    document_id = Column(Integer, ForeignKey("centre_documents.id"), nullable=False, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=True, index=True)
    # viewed | draft | submitted | signed | approved | returned
    status = Column(String, nullable=False, default="viewed", index=True)
    document_version = Column(Integer, nullable=False, default=1)
    answers = Column(Text)  # JSON object keyed by field key
    attachments = Column(Text)  # JSON list of {name, path, mime, size}
    viewed_at = Column(DateTime(timezone=True))
    declaration_accepted = Column(Boolean, nullable=False, default=False)
    signature_name = Column(String)
    signature_data = Column(Text)
    signed_at = Column(DateTime(timezone=True))
    signer_ip = Column(String)
    user_agent = Column(String)
    submitted_at = Column(DateTime(timezone=True))
    countersigned_by_user_id = Column(Integer, ForeignKey("users.id"))
    countersign_name = Column(String)
    countersign_data = Column(Text)
    countersigned_at = Column(DateTime(timezone=True))
    reviewed_by_user_id = Column(Integer, ForeignKey("users.id"))
    reviewed_at = Column(DateTime(timezone=True))
    review_note = Column(Text)
    signed_pdf_path = Column(String)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    document = relationship("CentreDocument", back_populates="submissions")
    user = relationship("User", foreign_keys=[user_id])
    guard = relationship("Guard", foreign_keys=[guard_id])
    reviewed_by = relationship("User", foreign_keys=[reviewed_by_user_id])
    countersigned_by = relationship("User", foreign_keys=[countersigned_by_user_id])


class CentreDocumentVersion(Base):
    """A previous version of a Centre document, kept when a published one is replaced."""

    __tablename__ = "centre_document_versions"
    id = Column(Integer, primary_key=True, index=True)
    document_id = Column(Integer, ForeignKey("centre_documents.id"), nullable=False, index=True)
    version = Column(Integer, nullable=False)
    title = Column(String)
    file_path = Column(String)
    file_name = Column(String)
    mime_type = Column(String)
    form_schema = Column(Text)
    declaration_text = Column(Text)
    note = Column(Text)
    created_by_user_id = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    document = relationship("CentreDocument", back_populates="versions")


class Team(Base):
    """A named group of staff, used to group the Employee Hub and to filter reports."""

    __tablename__ = "teams"
    __table_args__ = (UniqueConstraint("company_id", "name", name="uq_team_company_name"),)
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    name = Column(String, nullable=False)
    description = Column(String)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company")
    members = relationship("TeamMember", back_populates="team", cascade="all, delete-orphan")


class TeamMember(Base):
    """Staff belong to any number of teams; the hub groups them by the first one."""

    __tablename__ = "team_members"
    __table_args__ = (UniqueConstraint("team_id", "guard_id", name="uq_team_member"),)
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    team_id = Column(Integer, ForeignKey("teams.id"), nullable=False, index=True)
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=False, index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    team = relationship("Team", back_populates="members")
    guard = relationship("Guard", back_populates="team_memberships")


# The four things the Absence tab records. Lateness is logged in minutes against a single
# day; the rest span a date range.
# "toil" is time off in lieu being *taken*; the hours earned live in toil_entries.
ABSENCE_KINDS = ("annual_leave", "sickness", "lateness", "other", "toil")
ABSENCE_STATUSES = ("pending", "approved", "declined")


class AbsenceRecord(Base):
    """One booked or logged absence: annual leave, sickness, lateness or other.

    Hours are stored rather than days because the rest of the system — contracted hours,
    rota, payroll — is measured in hours, and a part-day absence has to reconcile with a
    shift.
    """

    __tablename__ = "absence_records"
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=False, index=True)
    kind = Column(String, nullable=False, index=True)
    start_date = Column(Date, nullable=False, index=True)
    end_date = Column(Date, nullable=False, index=True)
    start_time = Column(String)
    end_time = Column(String)
    hours = Column(Float, default=0, nullable=False)
    status = Column(String, default="approved", nullable=False)
    reason = Column(String)
    notes = Column(Text)
    created_by_user_id = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    guard = relationship("Guard", back_populates="absences")
    created_by = relationship("User", foreign_keys=[created_by_user_id])


class LeaveEmbargo(Base):
    """A stretch of dates when holiday is restricted, e.g. Christmas or a big event.

    ``max_off`` is how many staff may be off on any one day inside it; None means no
    leave at all. Booking through the Holidays page checks against these.
    """

    __tablename__ = "leave_embargoes"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    name = Column(String, nullable=False)
    start_date = Column(Date, nullable=False, index=True)
    end_date = Column(Date, nullable=False, index=True)
    max_off = Column(Integer, nullable=True)
    notes = Column(Text)
    created_by_user_id = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class LeaveSettings(Base):
    """Company-wide holiday rules. A separate table so no ALTER is needed on companies."""

    __tablename__ = "leave_settings"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, unique=True, index=True)
    #: Allowance builds up through the leave year instead of being available on day one.
    accrual_enabled = Column(Boolean, default=False, nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class ToilEntry(Base):
    """Hours of time off in lieu earned, e.g. for overtime. Taken TOIL is an absence of kind "toil"."""

    __tablename__ = "toil_entries"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=False, index=True)
    earned_on = Column(Date, nullable=False)
    hours = Column(Float, nullable=False)
    reason = Column(String)
    created_by_user_id = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    guard = relationship("Guard")


class EmergencyContact(Base):
    """Emergency contacts for a staff member.

    Guard carries one legacy embedded contact from before this table existed; that one is
    migrated in on first read so nothing already captured is lost.
    """

    __tablename__ = "emergency_contacts"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=False, index=True)
    first_name = Column(String, nullable=False)
    last_name = Column(String)
    relationship_to_employee = Column(String)
    mobile_phone = Column(String)
    home_phone = Column(String)
    work_phone = Column(String)
    email = Column(String)
    address_line_1 = Column(String)
    address_line_2 = Column(String)
    address_line_3 = Column(String)
    town_city = Column(String)
    county = Column(String)
    postcode = Column(String)
    country = Column(String)
    is_primary = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    guard = relationship("Guard", back_populates="emergency_contacts")

class Client(Base):
    __tablename__ = "clients"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    name = Column(String, nullable=False)
    email = Column(String)
    # Comma-separated addresses copied in when an invoice for this client is emailed.
    invoice_cc_emails = Column(String, nullable=True)
    phone = Column(String)
    address = Column(String)
    town_city = Column(String)
    county = Column(String)
    postcode = Column(String)
    # Registered company name and billing address used on invoices. billing_address holds
    # the street lines; town, county and postcode each have their own column.
    billing_name = Column(String)
    billing_address = Column(String)
    billing_town_city = Column(String)
    billing_county = Column(String)
    billing_postcode = Column(String)
    address_line_2 = Column(String)
    country = Column(String)
    billing_address_line_2 = Column(String)
    billing_country = Column(String)
    contact_person = Column(String)
    double_rate_special_days = Column(Boolean, default=False)
    # General customer details, for businesses outside security too.
    status = Column(String, nullable=True, default="active")  # "active" or "inactive"; null = active
    customer_type = Column(String, nullable=True)  # "business" or "individual"; null = business
    mobile = Column(String, nullable=True)
    website = Column(String, nullable=True)
    vat_number = Column(String, nullable=True)
    company_number = Column(String, nullable=True)
    payment_terms_days = Column(Integer, nullable=True)
    notes = Column(Text, nullable=True)
    reference = Column(String, nullable=True)
    color = Column(String, nullable=True)
    contract_start_date = Column(Date, nullable=True)
    contract_end_date = Column(Date, nullable=True)
    contract_expiry_alert_sent_date = Column(Date, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    # Soft delete ("archived"): the row stays for its history — past shifts, invoices and
    # payroll still resolve their names — but it is hidden from every list and picker
    # until restored. Permanent deletion is a separate, explicit action.
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company = relationship("Company", back_populates="clients")
    sites = relationship("Site", back_populates="client")
    invoices = relationship("Invoice", back_populates="client", cascade="all, delete-orphan")
    contract_renewals = relationship("ClientContractRenewal", back_populates="client", cascade="all, delete-orphan")
    staff_requests = relationship("StaffRequest", back_populates="client", cascade="all, delete-orphan")
    bank_accounts = relationship("ClientBankAccount", back_populates="client", cascade="all, delete-orphan")


class ClientBankAccount(Base):
    __tablename__ = "client_bank_accounts"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=False, index=True)
    label = Column(String, nullable=False, default="Primary")
    account_name = Column(String)
    bank_name = Column(String)
    sort_code = Column(String)
    account_number = Column(String)
    iban = Column(String)
    swift_code = Column(String)
    is_default = Column(Boolean, default=False, index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    client = relationship("Client", back_populates="bank_accounts")
    company = relationship("Company")


class CompanyBankAccount(Base):
    __tablename__ = "company_bank_accounts"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    label = Column(String, nullable=False, default="Primary")
    account_name = Column(String)
    bank_name = Column(String)
    sort_code = Column(String)
    account_number = Column(String)
    iban = Column(String)
    swift_code = Column(String)
    is_default = Column(Boolean, default=False, index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company", back_populates="bank_accounts")


class ClientContractRenewal(Base):
    __tablename__ = "client_contract_renewals"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=False)
    previous_end_date = Column(Date, nullable=True)
    new_end_date = Column(Date, nullable=False)
    note = Column(Text, nullable=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    client = relationship("Client", back_populates="contract_renewals")
    company = relationship("Company")
    user = relationship("User")

class SpecialDay(Base):
    __tablename__ = "special_days"
    __table_args__ = (UniqueConstraint("company_id", "date", name="uq_special_days_company_date"),)
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    date = Column(Date, nullable=False)
    label = Column(String, nullable=False)
    company = relationship("Company", back_populates="special_days")

class Site(Base):
    __tablename__ = "sites"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    contractor_id = Column(Uuid(as_uuid=True), ForeignKey("contractors.id"))
    main_contractor_id = Column(Integer, ForeignKey("main_contractors.id"))
    sub_contractor_id = Column(Integer, ForeignKey("sub_contractors.id"))
    client_id = Column(Integer, ForeignKey("clients.id"))
    name = Column(String, nullable=False)
    color = Column(String, default="#3b82f6")
    address = Column(String)
    town_city = Column(String)
    county = Column(String)
    postcode = Column(String)
    # Registered company name and billing address for invoices; the rota keeps using
    # name / address. Blank falls back to the client's, then the site's own.
    # invoice_address holds the street lines; town, county and postcode have their own.
    billing_name = Column(String)
    invoice_address = Column(String)
    billing_town_city = Column(String)
    billing_county = Column(String)
    billing_postcode = Column(String)
    address_line_2 = Column(String)
    country = Column(String)
    billing_address_line_2 = Column(String)
    billing_country = Column(String)
    contact_person = Column(String)
    contact_email = Column(String)
    # Comma-separated addresses copied in when an invoice for this site is emailed.
    invoice_cc_emails = Column(String, nullable=True)
    contact_phone = Column(String)
    contract_start_date = Column(Date, nullable=True)
    contract_end_date = Column(Date, nullable=True)
    site_type = Column(Integer, nullable=False, default=1)
    reference = Column(String, nullable=True)
    default_hourly_rate = Column(Float)
    staff_hourly_rate = Column(Float)
    latitude = Column(Float, nullable=True)
    longitude = Column(Float, nullable=True)
    geofence_radius_m = Column(Float, nullable=True)
    # Secret in the QR code by the door, which clocks staff in when GPS does not register.
    # Never returned on SiteResponse: staff and client logins can read that.
    clock_qr_token = Column(String(64), nullable=True, unique=True, index=True)
    # Structured site briefing for assigned staff (bullets / sub-points as plain text).
    assignment_instructions = Column(Text)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    # Soft delete ("archived"): the row stays for its history — past shifts, invoices and
    # payroll still resolve their names — but it is hidden from every list and picker
    # until restored. Permanent deletion is a separate, explicit action.
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company = relationship("Company", back_populates="sites")
    contractor = relationship("Contractor", foreign_keys=[contractor_id])
    main_contractor = relationship("MainContractor", back_populates="sites")
    sub_contractor = relationship("SubContractor", back_populates="sites")
    client = relationship("Client", back_populates="sites")
    assignments = relationship("Assignment", back_populates="site", cascade="all, delete-orphan")
    contractor_assignments = relationship("ContractorAssignment", back_populates="site", cascade="all, delete-orphan")
    rates = relationship("SiteRate", back_populates="site", cascade="all, delete-orphan")
    invoice_lines = relationship("InvoiceLine", back_populates="site", cascade="all, delete-orphan")
    patrol_routes = relationship("PatrolRoute", back_populates="site", cascade="all, delete-orphan")
    patrol_checkpoints = relationship("PatrolCheckpoint", back_populates="site", cascade="all, delete-orphan")
    incidents = relationship("Incident", back_populates="site")
    instruction_acks = relationship(
        "SiteInstructionAck",
        back_populates="site",
        cascade="all, delete-orphan",
    )


class SiteInstructionAck(Base):
    """Per-user confirmation that they have read a site's assignment instructions.

    Completion is never shared across staff: each row is scoped to one
    ``user_id`` (and optionally ``guard_id``) for the current instructions hash.
    """

    __tablename__ = "site_instruction_acks"
    __table_args__ = (
        UniqueConstraint(
            "site_id",
            "user_id",
            "instructions_hash",
            name="uq_site_instruction_ack_user_hash",
        ),
    )
    id = Column(Integer, primary_key=True, index=True)
    site_id = Column(Integer, ForeignKey("sites.id"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=True, index=True)
    instructions_hash = Column(String, nullable=True)
    acknowledged_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    site = relationship("Site", back_populates="instruction_acks")
    user = relationship("User")
    guard = relationship("Guard")

class RotaPlan(Base):
    __tablename__ = "rota_plans"
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    name = Column(String, nullable=False)
    start_date = Column(Date, nullable=False)
    end_date = Column(Date, nullable=False)
    day_count = Column(Integer, nullable=False)
    view_mode = Column(String, default="table")
    budget = Column(Float, default=0)
    status = Column(String, default="draft")
    planner_data = Column(Text)
    published_at = Column(DateTime(timezone=True))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company", back_populates="rota_plans")
    assignments = relationship("Assignment", back_populates="rota_plan")
    staff_requests = relationship("StaffRequest", back_populates="rota_plan")


class UpcomingBooking(Base):
    """Work a client has booked ahead of the rota: one row per date.

    Each officer asked for is a slot, named ``"<booking id>:<n>"``. Adding a booking to a
    rota stamps that slot on the planner shift, and that stamp is the only record of the
    transfer: how much of a booking is on a rota is read back from the rotas themselves,
    so deleting the shift (or the whole rota) puts the officer back on the booking.
    """

    __tablename__ = "upcoming_bookings"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    # Both optional: work can be recorded before the client or site is known. A site is
    # needed before the booking goes on a rota.
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=True, index=True)
    site_id = Column(Integer, ForeignKey("sites.id"), nullable=True, index=True)
    title = Column(String, nullable=False)
    date = Column(Date, nullable=False, index=True)
    shift_start = Column(String, nullable=False)
    shift_end = Column(String, nullable=False)
    officers_required = Column(Integer, nullable=False, default=1)
    role = Column(String)
    break_minutes = Column(Integer, nullable=False, default=0)
    notes = Column(Text)
    client_reference = Column(String)
    # JSON list of guard ids; entry n is the officer for slot n, the rest are vacant.
    guard_ids = Column(Text)
    cancelled_at = Column(DateTime(timezone=True), nullable=True)
    created_by_user_id = Column(Integer, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    client = relationship("Client")
    site = relationship("Site")


class StaffRequest(Base):
    __tablename__ = "staff_requests"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=False)
    site_id = Column(Integer, ForeignKey("sites.id"), nullable=False)
    requested_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    shift_date = Column(Date, nullable=False)
    shift_start = Column(String, nullable=False)
    shift_end = Column(String, nullable=False)
    break_minutes = Column(Integer, default=30)
    staff_count = Column(Integer, default=1)
    client_notes = Column(Text)
    status = Column(String, default="pending")
    reviewer_user_id = Column(Integer, ForeignKey("users.id"))
    reviewer_comment = Column(Text)
    reviewed_at = Column(DateTime(timezone=True))
    rota_plan_id = Column(Integer, ForeignKey("rota_plans.id"))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company", back_populates="staff_requests")
    client = relationship("Client", back_populates="staff_requests")
    site = relationship("Site")
    requested_by = relationship("User", foreign_keys=[requested_by_user_id])
    reviewer = relationship("User", foreign_keys=[reviewer_user_id])
    rota_plan = relationship("RotaPlan", back_populates="staff_requests")


class Assignment(Base):
    __tablename__ = "assignments"
    id = Column(Integer, primary_key=True, index=True)
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=False, index=True)
    site_id = Column(Integer, ForeignKey("sites.id"), nullable=False, index=True)
    rota_plan_id = Column(Integer, ForeignKey("rota_plans.id"), index=True)
    date = Column(Date, nullable=False, index=True)
    shift_start = Column(String)
    shift_end = Column(String)
    break_minutes = Column(Integer, default=0)
    shift_type = Column(String, default="morning")
    shift_rate = Column(Float)
    # "hourly" pays shift_rate per payable hour; "per_job" pays shift_rate once for the
    # shift whatever its length. Null on rows published before the choice existed, which
    # fall back to the staff profile's payment method.
    pay_type = Column(String, nullable=True)
    # Hours agreed when the shift finished early, mirrored from the planner's adjustment:
    # payroll pays the first and invoices bill the second. Null means no figure was agreed
    # and the shift's own times decide.
    early_payable_hours = Column(Float, nullable=True)
    early_chargeable_hours = Column(Float, nullable=True)
    created_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    guard = relationship("Guard", back_populates="assignments")
    site = relationship("Site", back_populates="assignments")
    rota_plan = relationship("RotaPlan", back_populates="assignments")
    attendances = relationship("Attendance", back_populates="assignment", cascade="all, delete-orphan")

class OvertimeRequest(Base):
    """Overtime a staff member asks to be paid for, waiting on a manager's decision.

    A pending request changes nothing. Approval writes a ShiftOvertimeLog (which is what
    payroll pays from) and moves the shift's end on the rota; the scheduled times and the
    clock records are never rewritten. ``overtime_log_id`` is set exactly once, on
    approval, so a repeated approval cannot pay the same time twice.
    """

    __tablename__ = "overtime_requests"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    assignment_id = Column(Integer, ForeignKey("assignments.id", ondelete="SET NULL"), index=True)
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=False, index=True)
    site_id = Column(Integer, ForeignKey("sites.id"))
    rota_plan_id = Column(Integer, ForeignKey("rota_plans.id", ondelete="SET NULL"))
    shift_date = Column(Date, nullable=False, index=True)
    shift_start = Column(String)
    # The rota's own end, never changed by overtime.
    scheduled_end = Column(String, nullable=False)
    # Where the shift ended when the request was made: the scheduled end, or the end of
    # overtime already recorded. The requested time runs on from here, so two approved
    # periods can never overlap.
    base_end = Column(String, nullable=False)
    break_minutes = Column(Integer, default=0)
    requested_end = Column(String, nullable=False)
    requested_minutes = Column(Integer, nullable=False)
    reason = Column(Text, nullable=False)
    # Clock-out on record when the request was made, for the reviewer to check against.
    clock_out_at = Column(DateTime(timezone=True))
    status = Column(String, nullable=False, default="pending", index=True)
    requested_by = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    approved_end = Column(String)
    approved_minutes = Column(Integer)
    bill_client = Column(Boolean)
    reviewed_by = Column(Integer, ForeignKey("users.id"))
    reviewed_at = Column(DateTime(timezone=True))
    # Optional remarks on approval; the reason, and required, on rejection.
    review_note = Column(Text)
    overtime_log_id = Column(Integer, ForeignKey("shift_overtime_logs.id", ondelete="SET NULL"))
    # Rejected worked time waits here for payroll to look at it.
    payroll_review = Column(Boolean, nullable=False, default=False, server_default="false")
    payroll_reviewed_by = Column(Integer, ForeignKey("users.id"))
    payroll_reviewed_at = Column(DateTime(timezone=True))
    # Every step as JSON: [{"at", "by", "by_name", "action", "detail"}], oldest first.
    history = Column(Text)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    guard = relationship("Guard")
    site = relationship("Site")
    assignment = relationship("Assignment")
    requester = relationship("User", foreign_keys=[requested_by])
    reviewer = relationship("User", foreign_keys=[reviewed_by])


class ShiftOvertimeLog(Base):
    __tablename__ = "shift_overtime_logs"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    assignment_id = Column(Integer, ForeignKey("assignments.id"))
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=False)
    site_id = Column(Integer, ForeignKey("sites.id"))
    shift_date = Column(Date, nullable=False)
    shift_start = Column(String)
    scheduled_end = Column(String, nullable=False)
    new_end = Column(String, nullable=False)
    reason = Column(Text, nullable=False)
    recorded_by = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    guard = relationship("Guard")
    site = relationship("Site")
    assignment = relationship("Assignment")
    recorder = relationship("User", foreign_keys=[recorded_by])

class ShiftEarlyFinishLog(Base):
    __tablename__ = "shift_early_finish_logs"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    assignment_id = Column(Integer, ForeignKey("assignments.id"))
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=False)
    site_id = Column(Integer, ForeignKey("sites.id"))
    shift_date = Column(Date, nullable=False)
    shift_start = Column(String)
    scheduled_end = Column(String, nullable=False)
    actual_end = Column(String, nullable=False)
    reason = Column(Text, nullable=False)
    recorded_by = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    guard = relationship("Guard")
    site = relationship("Site")
    assignment = relationship("Assignment")
    recorder = relationship("User", foreign_keys=[recorded_by])

class ShiftLateLog(Base):
    __tablename__ = "shift_late_logs"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    assignment_id = Column(Integer, ForeignKey("assignments.id"))
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=False)
    site_id = Column(Integer, ForeignKey("sites.id"))
    shift_date = Column(Date, nullable=False)
    scheduled_start = Column(String, nullable=False)
    actual_start = Column(String, nullable=False)
    late_minutes = Column(Integer, nullable=False)
    note = Column(Text)
    recorded_by = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    guard = relationship("Guard")
    site = relationship("Site")
    assignment = relationship("Assignment")
    recorder = relationship("User", foreign_keys=[recorded_by])

class GuardRate(Base):
    __tablename__ = "guard_rates"
    id = Column(Integer, primary_key=True, index=True)
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=False, index=True)
    hourly_rate = Column(Float, nullable=False)
    effective_from = Column(Date, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    guard = relationship("Guard", back_populates="rates")

class SiteRate(Base):
    __tablename__ = "site_rates"
    id = Column(Integer, primary_key=True, index=True)
    site_id = Column(Integer, ForeignKey("sites.id"), nullable=False)
    shift_type = Column(String, default="morning")
    hourly_rate = Column(Float, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    site = relationship("Site", back_populates="rates")

class Allowance(Base):
    __tablename__ = "allowances"
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    name = Column(String, nullable=False)
    allowance_type = Column(String, default="fixed")
    amount = Column(Float, nullable=False)
    in_payroll = Column(Boolean, default=True)
    in_invoice = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company", back_populates="allowances")

class Attendance(Base):
    __tablename__ = "attendance"
    __table_args__ = (
        UniqueConstraint("assignment_id", "guard_id", name="uq_attendance_assignment_guard"),
    )
    id = Column(Integer, primary_key=True, index=True)
    assignment_id = Column(Integer, ForeignKey("assignments.id"), nullable=False)
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=False)
    booked_at = Column(DateTime(timezone=True))
    booked_off_at = Column(DateTime(timezone=True))
    status = Column(String, default="on_time")
    note = Column(Text)
    location_name = Column(String, nullable=True)
    latitude = Column(Float, nullable=True)
    longitude = Column(Float, nullable=True)
    accuracy_m = Column(Float, nullable=True)
    # How each clock event was accepted: gps, qr, office or unverified. Null before this
    # was recorded. Distance is metres from the site's pin, when both were known.
    clock_in_method = Column(String(16), nullable=True)
    clock_out_method = Column(String(16), nullable=True)
    clock_in_distance_m = Column(Float, nullable=True)
    clock_out_distance_m = Column(Float, nullable=True)
    # Hours agreed for payment when a shift is cancelled but still paid. Null for every
    # other status: those are paid on the shift's own span, not on a negotiated figure.
    paid_hours = Column(Float, nullable=True)
    # Hours agreed with the client for billing on a paid cancellation. Stored separately
    # from paid_hours so payroll and invoicing can use different negotiated figures.
    client_hours = Column(Float, nullable=True)
    # What happened on a cancelled shift (see cancel_reasons). Null on other statuses, and on
    # cancellations recorded before reasons existed.
    cancel_reason = Column(String(32), nullable=True)
    updated_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    assignment = relationship("Assignment", back_populates="attendances")
    guard = relationship("Guard", back_populates="attendances")
    updated_by = relationship("User", foreign_keys=[updated_by_user_id])

class Payroll(Base):
    __tablename__ = "payroll"
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=False)
    period_start = Column(Date, nullable=False)
    period_end = Column(Date, nullable=False)
    total_hours = Column(Float, default=0)
    hourly_rate = Column(Float, default=0)
    bank_amount = Column(Float, default=0)
    cash_amount = Column(Float, default=0)
    allowance_total = Column(Float, default=0)
    payment_mode = Column(String, default="100_bank")
    # pending -> approved -> processed (exported / paid). Any change to the figures
    # sends an approved or processed record back to pending.
    status = Column(String, default="pending")
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company", back_populates="payrolls")
    guard = relationship("Guard", back_populates="payrolls")

class Invoice(Base):
    __tablename__ = "invoices"
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=True)
    client_bank_account_id = Column(Integer, ForeignKey("client_bank_accounts.id"), nullable=True, index=True)
    period_start = Column(Date, nullable=False)
    period_end = Column(Date, nullable=False)
    invoice_date = Column(Date, nullable=True)
    due_date = Column(Date)
    # Optional number typed in by the user; blank means the invoice is shown as "#<id>".
    invoice_number = Column(String, nullable=True, index=True)
    # The site an invoice was raised against ("Invoice for: Site"). Each client, and each
    # site billed on its own, keeps a separate invoice number sequence.
    billed_site_id = Column(Integer, ForeignKey("sites.id"), nullable=True, index=True)
    # The contractor an invoice was raised to ("Invoice for: Contractor"). It then has no
    # client or billed site, and the contractor is the customer everywhere.
    billed_contractor_id = Column(Uuid(as_uuid=True), ForeignKey("contractors.id"), nullable=True, index=True)
    po_number = Column(String, nullable=True)
    notes = Column(Text)
    rota_review = Column(Text)
    payee_account_name = Column(String, nullable=True)
    payee_bank_name = Column(String, nullable=True)
    payee_sort_code = Column(String, nullable=True)
    payee_account_number = Column(String, nullable=True)
    payee_iban = Column(String, nullable=True)
    payee_swift_code = Column(String, nullable=True)
    column_headers_json = Column(Text, nullable=True)
    subtotal = Column(Float, default=0)
    tax_rate = Column(Float, default=0)
    tax_amount = Column(Float, default=0)
    total = Column(Float, default=0)
    status = Column(String, default="draft")
    # When the invoice was first sent to the client. The overdue clock runs from here,
    # so a draft (never sent) can never become overdue.
    sent_at = Column(DateTime(timezone=True), nullable=True)
    currency = Column(String, default="GBP", nullable=False)
    # True when the period was not typed in and the server filled it from the line dates /
    # invoice date. The period is then kept for reports but left off the client-facing invoice.
    period_auto = Column(Boolean, nullable=True)
    # The month the work belongs to, as its 1st, whenever it is raised or paid. NULL when
    # nobody chose one: it is then the month the period ends in (services/invoice_month).
    billing_month = Column(Date, nullable=True, index=True)
    pdf_path = Column(String)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company", back_populates="invoices")
    client = relationship("Client", back_populates="invoices")
    billed_contractor = relationship("Contractor")
    client_bank_account = relationship("ClientBankAccount", foreign_keys=[client_bank_account_id])
    lines = relationship("InvoiceLine", back_populates="invoice", cascade="all, delete-orphan")
    payments = relationship("Payment", back_populates="invoice", cascade="all, delete-orphan")
    credit_notes = relationship("CreditNote", back_populates="invoice", cascade="all, delete-orphan")

    @property
    def customer_name(self):
        """The client or contractor billed; None when only a site is."""
        party = self.client or self.billed_contractor
        return party.name if party else None


class CreditNote(Base):
    __tablename__ = "credit_notes"
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    invoice_id = Column(Integer, ForeignKey("invoices.id"), nullable=False, index=True)
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=True, index=True)
    site_id = Column(Integer, ForeignKey("sites.id"), nullable=True, index=True)
    number = Column(String, nullable=False, index=True)
    credit_date = Column(Date, nullable=False)
    reason = Column(Text)
    description = Column(Text)
    subtotal = Column(Float, default=0)
    tax_rate = Column(Float, default=0)
    tax_amount = Column(Float, default=0)
    total = Column(Float, default=0)
    status = Column(String, default="issued", index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company", back_populates="credit_notes")
    invoice = relationship("Invoice", back_populates="credit_notes")
    client = relationship("Client")
    site = relationship("Site")


class InvoiceLine(Base):
    __tablename__ = "invoice_lines"
    id = Column(Integer, primary_key=True, index=True)
    invoice_id = Column(Integer, ForeignKey("invoices.id"), nullable=False)
    # Nullable so an issued invoice survives its site being permanently deleted.
    site_id = Column(Integer, ForeignKey("sites.id"), nullable=True)
    guard_id = Column(Integer, ForeignKey("guards.id"))
    shift_date = Column(Date)
    shift_start = Column(String, nullable=True)
    shift_end = Column(String, nullable=True)
    description = Column(String)
    service_detail = Column(String, nullable=True)
    # No default: an empty Qty means operatives were not given (no Operatives column).
    quantity = Column(Float, nullable=True)
    hours = Column(Float, default=0)
    rate = Column(Float, default=0)
    amount = Column(Float, default=0)
    allowance_amount = Column(Float, default=0)
    # Staff name prints on the invoice only when someone picked the staff member by hand
    # (custom / manual lines). NULL (rota lines, older lines) keeps it off.
    show_staff = Column(Boolean, nullable=True)
    # Unpaid break taken off a custom line's Start-End hours; display only (hours is stored).
    break_minutes = Column(Integer, nullable=True)
    # Place on the invoice, as arranged in the form. Once any line has one, lines print one
    # row each in this order; NULL throughout (rota invoices) keeps the grouped-by-day view.
    position = Column(Integer, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    invoice = relationship("Invoice", back_populates="lines")
    site = relationship("Site", back_populates="invoice_lines")
    guard = relationship("Guard")

class Payment(Base):
    __tablename__ = "payments"
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    invoice_id = Column(Integer, ForeignKey("invoices.id"), nullable=False)
    amount = Column(Float, nullable=False)
    method = Column(String)
    # The account head the money landed in. Null on payments recorded before the choice
    # existed; those post to the default Bank account.
    account_id = Column(Integer, ForeignKey("accounts.id"), nullable=True)
    memo = Column(Text, nullable=True)
    paid_at = Column(DateTime(timezone=True), server_default=func.now())
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    # Set when someone ticks the transaction off as checked; null = not reviewed yet.
    reviewed_at = Column(DateTime(timezone=True), nullable=True)
    reviewed_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company = relationship("Company", back_populates="payments")
    invoice = relationship("Invoice", back_populates="payments")
    reviewed_by = relationship("User", foreign_keys=[reviewed_by_user_id])

    @property
    def site_names(self):
        """Distinct sites on the linked invoice's lines, in line order."""
        names = []
        for line in (self.invoice.lines if self.invoice else []):
            name = line.site.name if line.site else None
            if name and name not in names:
                names.append(name)
        return names

    @property
    def client_name(self):
        return self.invoice.customer_name if self.invoice else None

    @property
    def invoice_month(self):
        """The month the paid invoice's work belongs to, whenever the money came in."""
        from app.services.invoice_month import invoice_month

        return invoice_month(self.invoice) if self.invoice else None

    @property
    def reviewed_by_name(self):
        u = self.reviewed_by
        if not u:
            return None
        return u.full_name or u.email

class MainContractor(Base):
    __tablename__ = "main_contractors"
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    name = Column(String, nullable=False)
    contact_person = Column(String)
    phone = Column(String)
    email = Column(String)
    address = Column(String)
    town_city = Column(String)
    postcode = Column(String)
    registration_number = Column(String)
    contract_start_date = Column(Date)
    contract_end_date = Column(Date)
    status = Column(String, default="active")
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company", back_populates="main_contractors")
    sub_contractors = relationship("SubContractor", back_populates="main_contractor")
    guards = relationship("Guard", back_populates="main_contractor")
    sites = relationship("Site", back_populates="main_contractor")


class SubContractor(Base):
    __tablename__ = "sub_contractors"
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    main_contractor_id = Column(Integer, ForeignKey("main_contractors.id"))
    name = Column(String, nullable=False)
    email = Column(String)
    phone = Column(String)
    address = Column(String)
    town_city = Column(String)
    postcode = Column(String)
    contact_person = Column(String)
    license_number = Column(String)
    registration_number = Column(String)
    contract_start_date = Column(Date)
    contract_end_date = Column(Date)
    status = Column(String, default="active")
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company", back_populates="sub_contractors")
    main_contractor = relationship("MainContractor", back_populates="sub_contractors")
    guards = relationship("Guard", back_populates="sub_contractor")
    sites = relationship("Site", back_populates="sub_contractor")


class Expense(Base):
    __tablename__ = "expenses"
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    expense_date = Column(Date, nullable=False)
    category = Column(String, nullable=False)
    vendor_id = Column(Integer, ForeignKey("vendors.id"), nullable=True, index=True)
    vendor_name = Column(String)
    contractor_id = Column(Uuid(as_uuid=True), ForeignKey("contractors.id"), nullable=True, index=True)
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=True, index=True)
    reference_number = Column(String)
    description = Column(Text)
    amount_ex_vat = Column(Float, nullable=False, default=0)
    vat_amount = Column(Float, nullable=False, default=0)
    total_amount = Column(Float, nullable=False, default=0)
    vat_exempt = Column(Boolean, default=False, nullable=False)
    payment_method = Column(String)
    payment_status = Column(String, default="pending")
    # When it was marked paid, for the remittance. Null on older rows; those use expense_date.
    paid_on = Column(Date, nullable=True)
    document_path = Column(String)
    document_mime = Column(String)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company", back_populates="expenses")
    vendor = relationship("Vendor", foreign_keys=[vendor_id])
    contractor = relationship("Contractor")
    client = relationship("Client")


class CustomReceipt(Base):
    """A receipt typed in by hand, for money taken without an invoice in the app.

    Receipts for invoice payments are not stored: they are drawn from the payments.
    """
    __tablename__ = "custom_receipts"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    # Per-company running number, shown as RCPT-0001 unless custom_number is set.
    receipt_number = Column(Integer, nullable=False)
    # A number typed on the form (e.g. XFG-R-001), shown instead of RCPT-0001.
    custom_number = Column(String, nullable=True)
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=True)
    customer_name = Column(String, nullable=False)
    customer_email = Column(String)
    address = Column(Text)
    address_line_2 = Column(String)
    town_city = Column(String)
    county = Column(String)
    postcode = Column(String)
    country = Column(String)
    paid_on = Column(Date, nullable=False)
    payment_method = Column(String)
    currency = Column(String, nullable=False, default="GBP")
    # JSON list of {"description": str, "amount": float}.
    items_json = Column(Text, nullable=False, default="[]")
    # VAT as a percentage (20 = 20%), charged on the sum of the lines.
    tax_rate = Column(Float, nullable=True, default=0)
    # "paid", "part_paid" or "pending". Overdue is not stored: it is an unpaid receipt
    # whose due_date has passed. NULL on rows made before statuses existed = paid.
    status = Column(String, nullable=True, default="paid")
    # Money received so far; only read for part_paid (paid = the total, pending = 0).
    amount_paid = Column(Float, nullable=True)
    due_date = Column(Date, nullable=True)
    reminder_sent_at = Column(DateTime(timezone=True), nullable=True)
    # The bank account the form picked: "co:<id>" (company), "cl:<id>" (client) or NULL
    # (company default). bank_json snapshots its details so later edits to the account
    # never change a receipt already issued.
    bank_choice = Column(String, nullable=True)
    bank_json = Column(Text, nullable=True)
    notes = Column(Text)
    sent_at = Column(DateTime(timezone=True), nullable=True)
    created_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    __table_args__ = (UniqueConstraint("company_id", "receipt_number", name="uq_custom_receipt_number"),)
    client = relationship("Client")
    company = relationship("Company")


class Vendor(Base):
    __tablename__ = "vendors"
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    name = Column(String, nullable=False)
    email = Column(String)
    phone = Column(String)
    address = Column(Text)
    address_line_2 = Column(String)
    town_city = Column(String)
    county = Column(String)
    postcode = Column(String)
    country = Column(String)
    notes = Column(Text)
    status = Column(String, default="active")
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class FixedExpense(Base):
    __tablename__ = "fixed_expenses"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    vendor_id = Column(Integer, ForeignKey("vendors.id"), nullable=True)
    category = Column(String, nullable=False)
    description = Column(String, nullable=False)
    amount = Column(Float, nullable=False, default=0)
    vat_rate = Column(Float, default=20)
    day_of_month = Column(Integer, default=1)
    start_date = Column(Date, nullable=False)
    end_date = Column(Date, nullable=True)
    next_run = Column(Date, nullable=True)
    account_code = Column(String, nullable=True)
    status = Column(String, default="active")
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    vendor = relationship("Vendor", foreign_keys=[vendor_id])


class RecurringInvoice(Base):
    __tablename__ = "recurring_invoices"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=True)
    site_id = Column(Integer, ForeignKey("sites.id"), nullable=True)
    frequency = Column(String, default="monthly")
    day_of_month = Column(Integer, default=1)
    start_date = Column(Date, nullable=False)
    end_date = Column(Date, nullable=True)
    next_run = Column(Date, nullable=True)
    tax_rate = Column(Float, default=20)
    currency = Column(String, default="GBP", nullable=False)
    # Which month each invoice raised is for, counted from the run date's: 0 or -1.
    billing_month_offset = Column(Integer, default=0, server_default="0", nullable=False)
    notes = Column(Text)
    template_json = Column(Text)
    status = Column(String, default="active")
    last_invoice_id = Column(Integer, ForeignKey("invoices.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class Account(Base):
    __tablename__ = "accounts"
    __table_args__ = (UniqueConstraint("company_id", "code", name="uq_accounts_company_code"),)
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    code = Column(String, nullable=False, index=True)
    name = Column(String, nullable=False)
    account_type = Column(String, nullable=False)
    parent_id = Column(Integer, ForeignKey("accounts.id"), nullable=True)
    level = Column(Integer, default=1)
    is_system = Column(Boolean, default=False)
    status = Column(String, default="active")
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    parent = relationship("Account", remote_side=[id])


class JournalEntry(Base):
    __tablename__ = "journal_entries"
    __table_args__ = (
        Index("ix_journal_entries_company_date", "company_id", "entry_date"),
        Index("ix_journal_entries_company_source", "company_id", "source_type", "source_id"),
    )
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    entry_date = Column(Date, nullable=False)
    reference = Column(String)
    memo = Column(Text)
    source_type = Column(String)
    source_id = Column(Integer)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    lines = relationship("JournalLine", back_populates="entry", cascade="all, delete-orphan")


class JournalLine(Base):
    __tablename__ = "journal_lines"
    id = Column(Integer, primary_key=True, index=True)
    entry_id = Column(Integer, ForeignKey("journal_entries.id"), nullable=False, index=True)
    account_id = Column(Integer, ForeignKey("accounts.id"), nullable=False, index=True)
    debit = Column(Float, default=0)
    credit = Column(Float, default=0)
    entry = relationship("JournalEntry", back_populates="lines")
    account = relationship("Account")


DEFAULT_LEAD_STATUSES = (
    "new",
    "contacted",
    "follow_up",
    "meeting",
    "qualified",
    "proposal_sent",
    "negotiation",
    "won",
    "lost",
    "on_hold",
)


class Lead(Base):
    __tablename__ = "leads"
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    title = Column(String, nullable=False)
    organization = Column(String)
    contact_name = Column(String)
    designation = Column(String)
    email = Column(String, index=True)
    email_secondary = Column(String)
    phone = Column(String, index=True)
    phone_secondary = Column(String)
    address = Column(String)
    city = Column(String)
    postcode = Column(String)
    address_line_2 = Column(String)
    county = Column(String)
    country = Column(String)
    comments = Column(Text)
    source = Column(String)
    status = Column(String, default="new", nullable=False)
    priority = Column(String, default="moderate")
    estimated_value = Column(Float, default=0)
    assigned_user_id = Column(Integer, ForeignKey("users.id"))
    created_by = Column(Integer, ForeignKey("users.id"))
    converted = Column(Boolean, default=False)
    converted_at = Column(DateTime(timezone=True))
    converted_to_type = Column(String)
    converted_to_id = Column(Integer)
    next_follow_up_at = Column(DateTime(timezone=True))
    meeting_at = Column(DateTime(timezone=True))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company", back_populates="leads")
    assignee = relationship("User", foreign_keys=[assigned_user_id])
    creator = relationship("User", foreign_keys=[created_by])
    status_history = relationship("LeadStatusHistory", back_populates="lead", cascade="all, delete-orphan")
    notes = relationship("LeadNote", back_populates="lead", cascade="all, delete-orphan")
    follow_ups = relationship("LeadFollowUp", back_populates="lead", cascade="all, delete-orphan")
    communications = relationship("LeadCommunication", back_populates="lead", cascade="all, delete-orphan")
    conversions = relationship("LeadConversion", back_populates="lead", cascade="all, delete-orphan")
    documents = relationship("LeadDocument", back_populates="lead", cascade="all, delete-orphan")
    quotations = relationship("LeadQuotation", back_populates="lead", cascade="all, delete-orphan")


class LeadCustomStatus(Base):
    __tablename__ = "lead_custom_statuses"
    __table_args__ = (UniqueConstraint("company_id", "name", name="uq_lead_custom_status"),)
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    name = Column(String, nullable=False)
    sort_order = Column(Integer, default=0)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class LeadStatusHistory(Base):
    __tablename__ = "lead_status_history"
    id = Column(Integer, primary_key=True, index=True)
    lead_id = Column(Integer, ForeignKey("leads.id"), nullable=False, index=True)
    from_status = Column(String)
    to_status = Column(String, nullable=False)
    user_id = Column(Integer, ForeignKey("users.id"))
    note = Column(Text)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    lead = relationship("Lead", back_populates="status_history")
    user = relationship("User")


class LeadNote(Base):
    __tablename__ = "lead_notes"
    id = Column(Integer, primary_key=True, index=True)
    lead_id = Column(Integer, ForeignKey("leads.id"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id"))
    body = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    lead = relationship("Lead", back_populates="notes")
    user = relationship("User")


class LeadFollowUp(Base):
    __tablename__ = "lead_follow_ups"
    id = Column(Integer, primary_key=True, index=True)
    lead_id = Column(Integer, ForeignKey("leads.id"), nullable=False, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    activity_type = Column(String, nullable=False)
    title = Column(String)
    due_at = Column(DateTime(timezone=True), nullable=False)
    completed_at = Column(DateTime(timezone=True))
    assigned_user_id = Column(Integer, ForeignKey("users.id"))
    notes = Column(Text)
    created_by = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    lead = relationship("Lead", back_populates="follow_ups")
    assignee = relationship("User", foreign_keys=[assigned_user_id])


class LeadCommunication(Base):
    __tablename__ = "lead_communications"
    id = Column(Integer, primary_key=True, index=True)
    lead_id = Column(Integer, ForeignKey("leads.id"), nullable=False, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    channel = Column(String, nullable=False)
    subject = Column(String)
    body = Column(Text)
    attachment_path = Column(String)
    user_id = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    lead = relationship("Lead", back_populates="communications")
    user = relationship("User")


class LeadConversion(Base):
    __tablename__ = "lead_conversions"
    id = Column(Integer, primary_key=True, index=True)
    lead_id = Column(Integer, ForeignKey("leads.id"), nullable=False, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    target_type = Column(String, nullable=False)
    target_id = Column(Integer, nullable=False)
    user_id = Column(Integer, ForeignKey("users.id"))
    note = Column(Text)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    lead = relationship("Lead", back_populates="conversions")
    user = relationship("User")


class LeadDocument(Base):
    __tablename__ = "lead_documents"
    id = Column(Integer, primary_key=True, index=True)
    lead_id = Column(Integer, ForeignKey("leads.id"), nullable=False, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    file_name = Column(String, nullable=False)
    file_path = Column(String, nullable=False)
    uploaded_by = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    lead = relationship("Lead", back_populates="documents")


class LeadQuotation(Base):
    __tablename__ = "lead_quotations"
    id = Column(Integer, primary_key=True, index=True)
    lead_id = Column(Integer, ForeignKey("leads.id"), nullable=False, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    title = Column(String, nullable=False)
    amount = Column(Float, default=0)
    status = Column(String, default="draft")
    notes = Column(Text)
    created_by = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    lead = relationship("Lead", back_populates="quotations")


class LeadFilterPreset(Base):
    __tablename__ = "lead_filter_presets"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    name = Column(String, nullable=False)
    filters_json = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class AppNotification(Base):
    __tablename__ = "app_notifications"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    kind = Column(String, nullable=False)
    title = Column(String, nullable=False)
    body = Column(Text)
    entity_type = Column(String)
    entity_id = Column(Integer)
    read_at = Column(DateTime(timezone=True))
    cleared_at = Column(DateTime(timezone=True))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    # Mobile push delivery state. ``push_sent_at`` is set once FCM accepted the message
    # for at least one device; rows still NULL are retried (see missed_attendance_service).
    push_sent_at = Column(DateTime(timezone=True))
    push_attempts = Column(Integer, nullable=False, default=0, server_default="0")


class PushSubscription(Base):
    __tablename__ = "push_subscriptions"
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False)
    endpoint = Column(Text, nullable=False)
    p256dh = Column(String, nullable=False)
    auth = Column(String, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class MobileDeviceToken(Base):
    """FCM (or similar) device token for ControlOps mobile push."""

    __tablename__ = "mobile_device_tokens"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    fcm_token = Column(Text, nullable=False)
    platform = Column(String, nullable=False, default="android")
    device_id = Column(String, nullable=True, index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class MobileAnnouncement(Base):
    """Optional splash / marketing announcement for the mobile app."""

    __tablename__ = "mobile_announcements"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=True, index=True)
    title = Column(String, nullable=False)
    message = Column(Text)
    media_type = Column(String, default="message")  # message | image | video
    image_url = Column(Text)
    video_url = Column(Text)
    cta_label = Column(String, default="Got it")
    dismissible = Column(Boolean, default=True)
    priority = Column(Integer, default=0)
    starts_at = Column(DateTime(timezone=True), nullable=True)
    ends_at = Column(DateTime(timezone=True), nullable=True)
    status = Column(String, default="active")
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class SalesOpportunity(Base):
    __tablename__ = "sales_opportunities"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    lead_id = Column(Integer, ForeignKey("leads.id"))
    client_id = Column(Integer, ForeignKey("clients.id"))
    title = Column(String, nullable=False)
    value = Column(Float, default=0)
    status = Column(String, default="open")
    notes = Column(Text)
    created_by = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class SalesProject(Base):
    __tablename__ = "sales_projects"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    lead_id = Column(Integer, ForeignKey("leads.id"))
    client_id = Column(Integer, ForeignKey("clients.id"))
    title = Column(String, nullable=False)
    value = Column(Float, default=0)
    status = Column(String, default="planned")
    start_date = Column(Date)
    end_date = Column(Date)
    created_by = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class SalesContract(Base):
    __tablename__ = "sales_contracts"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    lead_id = Column(Integer, ForeignKey("leads.id"))
    client_id = Column(Integer, ForeignKey("clients.id"))
    title = Column(String, nullable=False)
    value = Column(Float, default=0)
    status = Column(String, default="draft")
    start_date = Column(Date)
    end_date = Column(Date)
    created_by = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class AuditLog(Base):
    __tablename__ = "audit_logs"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"))
    user_id = Column(Integer, ForeignKey("users.id"))
    action = Column(String, nullable=False)
    entity_type = Column(String, nullable=False)
    entity_id = Column(Integer)
    meta = Column(Text)
    # The human really behind the action. Equal to user_id normally; during an
    # impersonated session it is the super admin, so the trail never credits the
    # customer with something support did.
    actor_user_id = Column(Integer, ForeignKey("users.id"))
    impersonated = Column(Boolean, nullable=False, default=False)
    ip_address = Column(String)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class PlatformAuditLog(Base):
    """Append-only record of every super-admin action against the platform.

    Deliberately separate from ``audit_logs``: those rows are tenant-scoped and are
    destroyed along with the tenant, whereas the record of *who deleted that tenant* has
    to outlive it. Nothing here carries a delete cascade for the same reason, and the
    company is named as text as well as by id so the row still reads back after the
    company row is gone.
    """

    __tablename__ = "platform_audit_logs"
    id = Column(Integer, primary_key=True, index=True)
    # The real human behind the action, even when it was taken while impersonating.
    actor_user_id = Column(Integer, ForeignKey("users.id"), index=True)
    actor_email = Column(String)
    action = Column(String, nullable=False, index=True)
    target_type = Column(String, nullable=False)
    target_id = Column(Integer)
    target_label = Column(String)
    company_id = Column(Integer, index=True)
    company_name = Column(String)
    # JSON snapshots of the changed fields, before and after.
    before_json = Column(Text)
    after_json = Column(Text)
    note = Column(Text)
    ip_address = Column(String)
    user_agent = Column(String(500))
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)


class ShiftAuditLog(Base):
    """Append-only history of every shift change, whatever made it.

    Names are snapshotted alongside the foreign keys on purpose. A rota can be deleted,
    a guard archived, a site renamed — the history still has to read back as it did when
    the action happened, so the row keeps its own copy rather than joining for a label
    that may since have moved. Nothing in the API updates or deletes these rows.
    """

    __tablename__ = "shift_audit_logs"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    action = Column(String, nullable=False, index=True)
    # Stable per-shift reference (rota/guard/date/slot) so repeat edits to the same shift
    # line up in the report even though publishing rewrites the assignment rows.
    shift_ref = Column(String, index=True)
    assignment_id = Column(Integer, ForeignKey("assignments.id"))
    rota_plan_id = Column(Integer, ForeignKey("rota_plans.id"), index=True)
    rota_name = Column(String)
    guard_id = Column(Integer, ForeignKey("guards.id"), index=True)
    guard_name = Column(String)
    site_id = Column(Integer, ForeignKey("sites.id"), index=True)
    site_name = Column(String)
    shift_date = Column(Date, index=True)
    summary = Column(Text)
    # JSON: [{"field": ..., "label": ..., "from": ..., "to": ...}], plus full snapshots
    changes = Column(Text)
    before_json = Column(Text)
    after_json = Column(Text)
    source = Column(String, default="web")
    user_id = Column(Integer, ForeignKey("users.id"), index=True)
    user_name = Column(String)
    user_email = Column(String)
    user_role = Column(String)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    user = relationship("User", foreign_keys=[user_id])
    guard = relationship("Guard", foreign_keys=[guard_id])
    site = relationship("Site", foreign_keys=[site_id])


class PatrolRoute(Base):
    __tablename__ = "patrol_routes"
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    site_id = Column(Integer, ForeignKey("sites.id"), nullable=False, index=True)
    name = Column(String, nullable=False)
    frequency_minutes = Column(Integer, nullable=False, default=60)
    start_time = Column(String, nullable=False, default="22:00")
    end_time = Column(String, nullable=False, default="06:00")
    reminder_minutes = Column(Integer, nullable=False, default=10)
    grace_minutes = Column(Integer, nullable=False, default=15)
    status = Column(String, default="active")
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company", back_populates="patrol_routes")
    site = relationship("Site", back_populates="patrol_routes")
    checkpoints = relationship(
        "PatrolCheckpoint", back_populates="route", cascade="all, delete-orphan", order_by="PatrolCheckpoint.sort_order"
    )
    sessions = relationship("PatrolSession", back_populates="route", cascade="all, delete-orphan")
    logs = relationship("PatrolLog", back_populates="route")
    occurrences = relationship("PatrolOccurrence", back_populates="route", cascade="all, delete-orphan")


class PatrolCheckpoint(Base):
    __tablename__ = "patrol_checkpoints"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    site_id = Column(Integer, ForeignKey("sites.id"), nullable=False, index=True)
    route_id = Column(Integer, ForeignKey("patrol_routes.id"), nullable=False, index=True)
    code = Column(String, nullable=False, index=True)
    name = Column(String, nullable=False)
    floor = Column(String)
    description = Column(Text)
    qr_token = Column(String, nullable=False, unique=True, index=True)
    latitude = Column(Float, nullable=False)
    longitude = Column(Float, nullable=False)
    radius_m = Column(Float, default=20)
    sort_order = Column(Integer, default=0)
    status = Column(String, default="active")
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company", back_populates="patrol_checkpoints")
    site = relationship("Site", back_populates="patrol_checkpoints")
    route = relationship("PatrolRoute", back_populates="checkpoints")
    logs = relationship("PatrolLog", back_populates="checkpoint")
    occurrences = relationship("PatrolOccurrence", back_populates="checkpoint")


class PatrolSession(Base):
    __tablename__ = "patrol_sessions"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=False, index=True)
    route_id = Column(Integer, ForeignKey("patrol_routes.id"), nullable=False, index=True)
    assignment_id = Column(Integer, ForeignKey("assignments.id"))
    started_at = Column(DateTime(timezone=True), server_default=func.now())
    ended_at = Column(DateTime(timezone=True))
    status = Column(String, default="active")
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    company = relationship("Company", back_populates="patrol_sessions")
    guard = relationship("Guard")
    route = relationship("PatrolRoute", back_populates="sessions")
    logs = relationship("PatrolLog", back_populates="session")
    occurrences = relationship("PatrolOccurrence", back_populates="session")


class PatrolOccurrence(Base):
    """One scheduled patrol slot for a checkpoint + guard (hourly / configured frequency)."""

    __tablename__ = "patrol_occurrences"
    __table_args__ = (
        UniqueConstraint("checkpoint_id", "guard_id", "scheduled_at", name="uq_patrol_occ_cp_guard_sched"),
    )
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    site_id = Column(Integer, ForeignKey("sites.id"), nullable=False, index=True)
    route_id = Column(Integer, ForeignKey("patrol_routes.id"), nullable=False, index=True)
    checkpoint_id = Column(Integer, ForeignKey("patrol_checkpoints.id"), nullable=False, index=True)
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=False, index=True)
    session_id = Column(Integer, ForeignKey("patrol_sessions.id"))
    assignment_id = Column(Integer, ForeignKey("assignments.id"))
    scheduled_at = Column(DateTime(timezone=True), nullable=False, index=True)
    status = Column(String, nullable=False, default="scheduled", index=True)
    reminder_sent_at = Column(DateTime(timezone=True))
    completed_at = Column(DateTime(timezone=True))
    late_minutes = Column(Float)
    log_id = Column(Integer, ForeignKey("patrol_logs.id"))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company")
    site = relationship("Site")
    route = relationship("PatrolRoute", back_populates="occurrences")
    checkpoint = relationship("PatrolCheckpoint", back_populates="occurrences")
    guard = relationship("Guard")
    session = relationship("PatrolSession", back_populates="occurrences")
    log = relationship("PatrolLog", foreign_keys=[log_id])


class PatrolLog(Base):
    __tablename__ = "patrol_logs"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=False, index=True)
    checkpoint_id = Column(Integer, ForeignKey("patrol_checkpoints.id"), nullable=False, index=True)
    route_id = Column(Integer, ForeignKey("patrol_routes.id"), nullable=False, index=True)
    session_id = Column(Integer, ForeignKey("patrol_sessions.id"))
    assignment_id = Column(Integer, ForeignKey("assignments.id"))
    occurrence_id = Column(Integer, ForeignKey("patrol_occurrences.id"))
    scan_time = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    latitude = Column(Float)
    longitude = Column(Float)
    accuracy = Column(Float)
    device_id = Column(String)
    photo_path = Column(String)
    distance_m = Column(Float)
    status = Column(String, default="completed")
    notes = Column(Text)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    company = relationship("Company", back_populates="patrol_logs")
    guard = relationship("Guard")
    checkpoint = relationship("PatrolCheckpoint", back_populates="logs")
    route = relationship("PatrolRoute", back_populates="logs")
    session = relationship("PatrolSession", back_populates="logs")
    occurrence = relationship("PatrolOccurrence", foreign_keys=[occurrence_id])


class PatrolAlert(Base):
    __tablename__ = "patrol_alerts"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    route_id = Column(Integer, ForeignKey("patrol_routes.id"), nullable=False)
    checkpoint_id = Column(Integer, ForeignKey("patrol_checkpoints.id"))
    session_id = Column(Integer, ForeignKey("patrol_sessions.id"))
    guard_id = Column(Integer, ForeignKey("guards.id"))
    occurrence_id = Column(Integer, ForeignKey("patrol_occurrences.id"))
    alert_type = Column(String, default="missed_checkpoint")
    message = Column(Text)
    window_start = Column(DateTime(timezone=True))
    window_end = Column(DateTime(timezone=True))
    notified_at = Column(DateTime(timezone=True))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    company = relationship("Company", back_populates="patrol_alerts")


class Incident(Base):
    __tablename__ = "incidents"
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    client_id = Column(Integer, ForeignKey("clients.id"))
    site_id = Column(Integer, ForeignKey("sites.id"))
    reported_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    guard_id = Column(Integer, ForeignKey("guards.id"))
    assignment_id = Column(Integer, ForeignKey("assignments.id"))
    notes = Column(Text, nullable=False)
    # One category per incident, from app.incident_catalog. Drives the summary matrix.
    category = Column(String, default="other", index=True)
    # Independent of category: one incident can call out all three services.
    police_called = Column(Boolean, default=False)
    ambulance_called = Column(Boolean, default=False)
    fire_brigade_called = Column(Boolean, default=False)
    # HH:MM when each service was informed (required when the matching flag is set).
    police_time_informed = Column(String)
    ambulance_time_informed = Column(String)
    fire_brigade_time_informed = Column(String)
    # Action taken (mandatory on submit), reviewer name, and two drawn signatures:
    # signature_data is the reporting staff member's, reviewer_signature_data the
    # reviewer's ("Checked By"). Both are PNG data-URLs.
    action_taken = Column(Text)
    checked_by = Column(String)
    signature_name = Column(String)
    signature_data = Column(Text)  # staff signature (PNG base64)
    reviewer_signature_data = Column(Text)  # reviewer signature (PNG base64)
    latitude = Column(Float)
    longitude = Column(Float)
    accuracy = Column(Float)
    occurred_at = Column(DateTime(timezone=True), nullable=False)
    status = Column(String, default="open")
    # Two-stage workflow (same as the Daily Occurrences sheet): the staff member submits
    # (open -> reported, submitted_at), then a manager adds Checked By + their signature
    # (reported -> reviewed, reviewed_at / reviewed_by_user_id). Reviewed reports are locked.
    submitted_at = Column(DateTime(timezone=True), nullable=True)
    reviewed_at = Column(DateTime(timezone=True), nullable=True)
    reviewed_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company", back_populates="incidents")
    client = relationship("Client")
    site = relationship("Site", back_populates="incidents")
    reported_by = relationship("User", foreign_keys=[reported_by_user_id])
    reviewed_by = relationship("User", foreign_keys=[reviewed_by_user_id])
    guard = relationship("Guard")
    attachments = relationship("IncidentAttachment", back_populates="incident", cascade="all, delete-orphan")


class AccidentReport(Base):
    """Digital X-FORM-077. One row per accident, mirroring the paper log field for field.

    Times are stored as free "HH:MM" strings rather than datetimes because the form is
    filled in from memory on a shift and half the fields are routinely left blank — a
    typed column would force a value the supervisor does not have.
    """

    __tablename__ = "accident_reports"
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    site_id = Column(Integer, ForeignKey("sites.id"), index=True)
    client_id = Column(Integer, ForeignKey("clients.id"))
    guard_id = Column(Integer, ForeignKey("guards.id"))
    created_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    reference = Column(String, index=True)

    report_date = Column(Date, nullable=False)
    supervisor_name = Column(String, nullable=False)
    sia_number = Column(String)
    accident_type = Column(String)
    accident_time = Column(String)
    accident_location = Column(String)
    # Optional GPS captured when the report is filed (same pattern as incidents).
    latitude = Column(Float)
    longitude = Column(Float)
    accuracy = Column(Float)
    persons_involved = Column(Text)

    police_informed = Column(Boolean, default=False)
    police_time_informed = Column(String)
    police_time_attended = Column(String)
    police_time_left = Column(String)

    fire_informed = Column(Boolean, default=False)
    fire_time_informed = Column(String)
    fire_time_attended = Column(String)
    fire_time_left = Column(String)

    ambulance_informed = Column(Boolean, default=False)
    ambulance_time_informed = Column(String)
    ambulance_time_attended = Column(String)
    ambulance_time_left = Column(String)

    comments = Column(Text)
    action_taken = Column(Text)
    checked_by = Column(String)
    signature_name = Column(String)
    signature_data = Column(Text)  # staff signature (PNG base64)
    reviewer_signature_data = Column(Text)  # reviewer signature (PNG base64)
    status = Column(String, default="open")
    # Two-stage workflow, as on incidents / occurrence sheets (see Incident).
    submitted_at = Column(DateTime(timezone=True), nullable=True)
    reviewed_at = Column(DateTime(timezone=True), nullable=True)
    reviewed_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    company = relationship("Company")
    site = relationship("Site")
    client = relationship("Client")
    guard = relationship("Guard")
    created_by = relationship("User", foreign_keys=[created_by_user_id])
    reviewed_by = relationship("User", foreign_keys=[reviewed_by_user_id])
    attachments = relationship(
        "AccidentAttachment", back_populates="accident_report", cascade="all, delete-orphan"
    )


class IncidentAttachment(Base):
    __tablename__ = "incident_attachments"
    id = Column(Integer, primary_key=True, index=True)
    incident_id = Column(Integer, ForeignKey("incidents.id"), nullable=False, index=True)
    file_path = Column(String, nullable=False)
    mime_type = Column(String)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    incident = relationship("Incident", back_populates="attachments")


class AccidentAttachment(Base):
    __tablename__ = "accident_attachments"
    id = Column(Integer, primary_key=True, index=True)
    accident_report_id = Column(Integer, ForeignKey("accident_reports.id"), nullable=False, index=True)
    file_path = Column(String, nullable=False)
    mime_type = Column(String)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    accident_report = relationship("AccidentReport", back_populates="attachments")


class Task(Base):
    """A job assigned to one employee, with a due date and optional site.

    Assigned to a Guard rather than a User: the workforce lives in the guard directory
    and not every employee has a portal login, so assigning to a login would make half
    the staff unassignable.
    """

    __tablename__ = "tasks"
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    guard_id = Column(Integer, ForeignKey("guards.id"), index=True)
    site_id = Column(Integer, ForeignKey("sites.id"), index=True)
    created_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    completed_by_user_id = Column(Integer, ForeignKey("users.id"))

    title = Column(String, nullable=False)
    description = Column(Text)
    priority = Column(String, default="normal", index=True)
    status = Column(String, default="todo", index=True)
    due_date = Column(Date, index=True)
    completed_at = Column(DateTime(timezone=True))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    guard = relationship("Guard", foreign_keys=[guard_id])
    site = relationship("Site")
    created_by = relationship("User", foreign_keys=[created_by_user_id])
    completed_by = relationship("User", foreign_keys=[completed_by_user_id])


class OccurrenceSheet(Base):
    """Daily Occurrences Sheet header — one per site per shift."""

    __tablename__ = "occurrence_sheets"
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    site_id = Column(Integer, ForeignKey("sites.id"), index=True)
    client_id = Column(Integer, ForeignKey("clients.id"))
    guard_id = Column(Integer, ForeignKey("guards.id"))
    created_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    reference = Column(String, index=True)

    sheet_date = Column(Date, nullable=False, index=True)
    officer_names = Column(String)
    shift_start = Column(String)
    shift_end = Column(String)
    checked_by = Column(String)
    signature_name = Column(String)
    signature_data = Column(Text)  # staff signature (PNG base64)
    reviewer_signature_data = Column(Text)  # reviewer ("Checked By") signature (PNG base64)
    # Two-stage workflow: the officer signs and submits (status open -> reported,
    # submitted_at), then a reviewer adds Checked By + their signature (reported ->
    # reviewed, reviewed_at / reviewed_by_user_id). The officer's own submission and
    # signature are never rewritten by the review stage.
    submitted_at = Column(DateTime(timezone=True), nullable=True)
    reviewed_at = Column(DateTime(timezone=True), nullable=True)
    reviewed_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    status = Column(String, default="open")
    # Counts content changes. A reviewer signs a specific revision: if the officer edits the
    # report after the reviewer opened it, the sign-off is refused rather than covering text
    # the reviewer never saw.
    revision = Column(Integer, nullable=False, default=1, server_default="1")
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    site = relationship("Site")
    client = relationship("Client")
    guard = relationship("Guard")
    created_by = relationship("User", foreign_keys=[created_by_user_id])
    reviewed_by = relationship("User", foreign_keys=[reviewed_by_user_id])
    entries = relationship(
        "OccurrenceEntry",
        back_populates="sheet",
        cascade="all, delete-orphan",
        order_by="OccurrenceEntry.serial_no",
    )


class OccurrenceSheetRevision(Base):
    """A saved earlier state of an occurrence sheet (taken just before each change).

    The report stays editable after the officer submits it, so every overwrite first keeps
    what it replaces. Nothing here is ever updated or deleted by the app.
    """

    __tablename__ = "occurrence_sheet_revisions"
    id = Column(Integer, primary_key=True, index=True)
    sheet_id = Column(Integer, ForeignKey("occurrence_sheets.id", ondelete="CASCADE"), nullable=False, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    revision = Column(Integer, nullable=False)  # the sheet revision this snapshot is OF
    action = Column(String, nullable=False)  # edited | submitted | reviewed
    user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    snapshot_json = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    user = relationship("User", foreign_keys=[user_id])


class OccurrenceEntry(Base):
    """One numbered line of the occurrences sheet."""

    __tablename__ = "occurrence_entries"
    id = Column(Integer, primary_key=True, index=True)
    sheet_id = Column(Integer, ForeignKey("occurrence_sheets.id"), nullable=False, index=True)
    serial_no = Column(Integer, nullable=False, default=1)
    start_time = Column(String)
    finish_time = Column(String)
    occurrence = Column(Text)
    action_taken = Column(Text)
    informed_manager = Column(Boolean, default=False, nullable=False)
    informed_company = Column(Boolean, default=False, nullable=False)
    informed_client = Column(Boolean, default=False, nullable=False)
    # Wall-clock "HH:MM" (the reporting officer's own timezone, like start/finish) at
    # which each ticked party was told. NULL whenever the matching box is unticked.
    informed_manager_time = Column(String(10))
    informed_company_time = Column(String(10))
    informed_client_time = Column(String(10))
    sheet = relationship("OccurrenceSheet", back_populates="entries")


# --- Lone worker / check calls -------------------------------------------------------
# A lone worker starts a session on the mobile app, the app asks them to confirm they are
# safe every `check_in_minutes`, and a missed confirmation escalates through a ladder of
# contacts until a responder acknowledges and closes it off. Every step is written to
# LoneWorkerEvent, which is the permanent audit record for the whole flow.


class LoneWorkerPolicy(Base):
    """Check-call rules. One per site, or a company-wide default when site_id is NULL."""

    __tablename__ = "lone_worker_policies"
    id = Column(Integer, primary_key=True, index=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    site_id = Column(Integer, ForeignKey("sites.id"), index=True)
    name = Column(String, nullable=False)
    check_in_minutes = Column(Integer, nullable=False, default=60)
    reminder_minutes = Column(Integer, nullable=False, default=5)
    grace_minutes = Column(Integer, nullable=False, default=5)
    # Minutes to wait for an acknowledgement before moving to the next escalation level.
    escalation_interval_minutes = Column(Integer, nullable=False, default=5)
    require_location = Column(Boolean, default=False)
    status = Column(String, default="active")
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    site = relationship("Site")
    contacts = relationship(
        "LoneWorkerEscalationContact",
        back_populates="policy",
        cascade="all, delete-orphan",
        order_by="LoneWorkerEscalationContact.level",
    )


class LoneWorkerEscalationContact(Base):
    """One rung of the escalation ladder — level 1 supervisor, 2 manager, 3 ARC."""

    __tablename__ = "lone_worker_escalation_contacts"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    policy_id = Column(Integer, ForeignKey("lone_worker_policies.id"), nullable=False, index=True)
    level = Column(Integer, nullable=False, default=1)
    # A linked user gets the in-app notification as well; name/email/phone cover external
    # contacts such as a monitoring centre that has no ControlOps login.
    user_id = Column(Integer, ForeignKey("users.id"))
    name = Column(String)
    email = Column(String)
    phone = Column(String)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    policy = relationship("LoneWorkerPolicy", back_populates="contacts")
    user = relationship("User", foreign_keys=[user_id])


class LoneWorkerSession(Base):
    """One spell of lone working, from START to END LONE WORKING."""

    __tablename__ = "lone_worker_sessions"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    guard_id = Column(Integer, ForeignKey("guards.id"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id"))
    site_id = Column(Integer, ForeignKey("sites.id"), index=True)
    policy_id = Column(Integer, ForeignKey("lone_worker_policies.id"))
    assignment_id = Column(Integer, ForeignKey("assignments.id"))
    location_note = Column(String)
    # The rules are copied onto the session at start, so editing a policy mid-shift never
    # retroactively changes when a worker was considered overdue.
    check_in_minutes = Column(Integer, nullable=False, default=60)
    reminder_minutes = Column(Integer, nullable=False, default=5)
    grace_minutes = Column(Integer, nullable=False, default=5)
    escalation_interval_minutes = Column(Integer, nullable=False, default=5)
    started_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    expected_end_at = Column(DateTime(timezone=True))
    ended_at = Column(DateTime(timezone=True))
    # OFF_DUTY is the absence of a row; a live session is one of these.
    status = Column(String, default="active", index=True)
    last_check_in_at = Column(DateTime(timezone=True))
    latitude = Column(Float)
    longitude = Column(Float)
    accuracy = Column(Float)
    device_id = Column(String)
    source = Column(String, default="mobile")
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    guard = relationship("Guard")
    site = relationship("Site")
    policy = relationship("LoneWorkerPolicy")
    user = relationship("User", foreign_keys=[user_id])
    checks = relationship("LoneWorkerCheck", back_populates="session", cascade="all, delete-orphan")


class LoneWorkerCheck(Base):
    """One scheduled safety check. Exactly one row is `pending` per active session."""

    __tablename__ = "lone_worker_checks"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    session_id = Column(Integer, ForeignKey("lone_worker_sessions.id"), nullable=False, index=True)
    guard_id = Column(Integer, ForeignKey("guards.id"), index=True)
    sequence = Column(Integer, default=1)
    due_at = Column(DateTime(timezone=True), nullable=False, index=True)
    reminder_sent_at = Column(DateTime(timezone=True))
    responded_at = Column(DateTime(timezone=True))
    # pending | safe | safe_late | missed | cancelled
    status = Column(String, default="pending", index=True)
    latitude = Column(Float)
    longitude = Column(Float)
    accuracy = Column(Float)
    source = Column(String)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    session = relationship("LoneWorkerSession", back_populates="checks")
    guard = relationship("Guard")


class LoneWorkerIncident(Base):
    """A missed check call, an assistance request or an SOS, plus how it was closed."""

    __tablename__ = "lone_worker_incidents"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    session_id = Column(Integer, ForeignKey("lone_worker_sessions.id"), index=True)
    check_id = Column(Integer, ForeignKey("lone_worker_checks.id"))
    guard_id = Column(Integer, ForeignKey("guards.id"), index=True)
    site_id = Column(Integer, ForeignKey("sites.id"), index=True)
    # missed_check | assistance | sos
    kind = Column(String, nullable=False, default="missed_check", index=True)
    # escalating | acknowledged | resolved
    status = Column(String, nullable=False, default="escalating", index=True)
    escalation_level = Column(Integer, default=0)
    last_escalated_at = Column(DateTime(timezone=True))
    opened_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    acknowledged_at = Column(DateTime(timezone=True))
    acknowledged_by_user_id = Column(Integer, ForeignKey("users.id"))
    resolved_at = Column(DateTime(timezone=True))
    resolved_by_user_id = Column(Integer, ForeignKey("users.id"))
    # safe | incident | emergency — how it actually ended, kept separate from `status`.
    resolution = Column(String)
    notes = Column(Text)
    latitude = Column(Float)
    longitude = Column(Float)
    accuracy = Column(Float)
    # Set when a matching record was also raised in the main Incidents module.
    incident_id = Column(Integer, ForeignKey("incidents.id"))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    session = relationship("LoneWorkerSession")
    check = relationship("LoneWorkerCheck")
    guard = relationship("Guard")
    site = relationship("Site")
    acknowledged_by = relationship("User", foreign_keys=[acknowledged_by_user_id])
    resolved_by = relationship("User", foreign_keys=[resolved_by_user_id])


class LoneWorkerEvent(Base):
    """Append-only audit trail: session start/end, check-ins, misses, reminders,
    escalation notifications, acknowledgements, call attempts and final resolution.

    Nothing in the API updates or deletes these rows.
    """

    __tablename__ = "lone_worker_events"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    session_id = Column(Integer, ForeignKey("lone_worker_sessions.id"), index=True)
    incident_id = Column(Integer, ForeignKey("lone_worker_incidents.id"), index=True)
    check_id = Column(Integer, ForeignKey("lone_worker_checks.id"))
    guard_id = Column(Integer, ForeignKey("guards.id"), index=True)
    guard_name = Column(String)
    site_id = Column(Integer, ForeignKey("sites.id"), index=True)
    site_name = Column(String)
    event_type = Column(String, nullable=False, index=True)
    message = Column(Text)
    escalation_level = Column(Integer)
    # For notification events: how it was sent and to whom.
    channel = Column(String)
    recipient = Column(String)
    actor_user_id = Column(Integer, ForeignKey("users.id"), index=True)
    actor_name = Column(String)
    latitude = Column(Float)
    longitude = Column(Float)
    accuracy = Column(Float)
    source = Column(String, default="system")
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    actor = relationship("User", foreign_keys=[actor_user_id])


class SupportTicket(Base):
    __tablename__ = "support_tickets"
    id = Column(Integer, primary_key=True, index=True)
    ticket_number = Column(String, unique=True, index=True, nullable=False)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=True, index=True)
    created_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    assigned_to_user_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    subject = Column(String, nullable=False)
    category = Column(String, default="general")
    priority = Column(String, default="medium")
    status = Column(String, default="open", index=True)
    sla_due_at = Column(DateTime(timezone=True), nullable=True)
    sla_breached = Column(Boolean, default=False)
    escalated_at = Column(DateTime(timezone=True), nullable=True)
    resolved_at = Column(DateTime(timezone=True), nullable=True)
    closed_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company")
    created_by = relationship("User", foreign_keys=[created_by_user_id])
    assigned_to = relationship("User", foreign_keys=[assigned_to_user_id])
    messages = relationship("SupportTicketMessage", back_populates="ticket", cascade="all, delete-orphan")
    attachments = relationship("SupportTicketAttachment", back_populates="ticket", cascade="all, delete-orphan")


class SupportTicketMessage(Base):
    __tablename__ = "support_ticket_messages"
    id = Column(Integer, primary_key=True, index=True)
    ticket_id = Column(Integer, ForeignKey("support_tickets.id"), nullable=False, index=True)
    author_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    body = Column(Text, nullable=False)
    is_internal = Column(Boolean, default=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    ticket = relationship("SupportTicket", back_populates="messages")
    author = relationship("User")


class SupportTicketAttachment(Base):
    __tablename__ = "support_ticket_attachments"
    id = Column(Integer, primary_key=True, index=True)
    ticket_id = Column(Integer, ForeignKey("support_tickets.id"), nullable=False, index=True)
    message_id = Column(Integer, ForeignKey("support_ticket_messages.id"), nullable=True)
    file_name = Column(String, nullable=False)
    file_path = Column(String, nullable=False)
    content_type = Column(String)
    size_bytes = Column(Integer)
    uploaded_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    ticket = relationship("SupportTicket", back_populates="attachments")


class FeedbackSubmission(Base):
    __tablename__ = "feedback_submissions"
    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, unique=True, index=True, nullable=False)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    created_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    category = Column(String, nullable=False, index=True)
    subject = Column(String, nullable=False)
    description = Column(Text, nullable=False)
    status = Column(String, default="open", index=True)
    diagnostic_json = Column(Text)
    closed_at = Column(DateTime(timezone=True), nullable=True)
    closed_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True)
    deleted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    company = relationship("Company")
    created_by = relationship("User", foreign_keys=[created_by_user_id])
    closed_by = relationship("User", foreign_keys=[closed_by_user_id])
    messages = relationship("FeedbackMessage", back_populates="submission", cascade="all, delete-orphan")
    attachments = relationship("FeedbackAttachment", back_populates="submission", cascade="all, delete-orphan")


class FeedbackMessage(Base):
    __tablename__ = "feedback_messages"
    id = Column(Integer, primary_key=True, index=True)
    submission_id = Column(Integer, ForeignKey("feedback_submissions.id"), nullable=False, index=True)
    author_user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    body = Column(Text, nullable=False)
    is_staff = Column(Boolean, default=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    submission = relationship("FeedbackSubmission", back_populates="messages")
    author = relationship("User")


class FeedbackAttachment(Base):
    __tablename__ = "feedback_attachments"
    id = Column(Integer, primary_key=True, index=True)
    submission_id = Column(Integer, ForeignKey("feedback_submissions.id"), nullable=False, index=True)
    message_id = Column(Integer, ForeignKey("feedback_messages.id"), nullable=True)
    file_name = Column(String, nullable=False)
    file_path = Column(String, nullable=False)
    content_type = Column(String)
    size_bytes = Column(Integer)
    uploaded_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    submission = relationship("FeedbackSubmission", back_populates="attachments")


class TemporaryAccessSession(Base):
    __tablename__ = "temporary_access_sessions"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    granted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    reason = Column(Text, nullable=False)
    token = Column(String(64), unique=True, index=True, nullable=False)
    starts_at = Column(DateTime(timezone=True), server_default=func.now())
    expires_at = Column(DateTime(timezone=True), nullable=False, index=True)
    revoked_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    company = relationship("Company")
    granted_by = relationship("User")


class ErrorLog(Base):
    __tablename__ = "error_logs"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=True, index=True)
    source = Column(String, default="application", index=True)
    module = Column(String)
    severity = Column(String, default="error", index=True)
    status = Column(String, default="open", index=True)
    error_code = Column(String)
    message = Column(Text, nullable=False)
    stack_trace = Column(Text)
    request_id = Column(String, index=True)
    path = Column(String)
    method = Column(String)
    occurrence_count = Column(Integer, default=1)
    first_seen_at = Column(DateTime(timezone=True), server_default=func.now())
    last_seen_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    resolved_at = Column(DateTime(timezone=True), nullable=True)
    resolved_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    fingerprint = Column(String, index=True)
    meta_json = Column(Text)


class SecurityEvent(Base):
    __tablename__ = "security_events"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    event_type = Column(String, nullable=False, index=True)
    severity = Column(String, default="info")
    message = Column(Text)
    ip_address = Column(String)
    user_agent = Column(String(500))
    meta_json = Column(Text)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)


class FeatureFlag(Base):
    __tablename__ = "feature_flags"
    id = Column(Integer, primary_key=True, index=True)
    key = Column(String, unique=True, nullable=False, index=True)
    name = Column(String, nullable=False)
    description = Column(Text)
    enabled = Column(Boolean, default=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class TenantFeature(Base):
    __tablename__ = "tenant_features"
    __table_args__ = (UniqueConstraint("company_id", "feature_key", name="uq_tenant_feature"),)
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    feature_key = Column(String, nullable=False)
    enabled = Column(Boolean, default=True)
    limit_value = Column(Integer, nullable=True)
    config_json = Column(Text)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class SubscriptionChange(Base):
    __tablename__ = "subscription_changes"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    actor_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    change_type = Column(String, nullable=False)
    from_tier = Column(String)
    to_tier = Column(String)
    from_status = Column(String)
    to_status = Column(String)
    from_cycle = Column(String)
    to_cycle = Column(String)
    note = Column(Text)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)


class RefundPolicy(Base):
    """Configurable Super Admin refund policy. Applied when creating/previewing refunds."""

    __tablename__ = "refund_policies"
    id = Column(Integer, primary_key=True, index=True)
    code = Column(String, unique=True, nullable=False, index=True)
    name = Column(String, nullable=False)
    description = Column(Text)
    scenario_type = Column(String, nullable=False, index=True)
    calculation_type = Column(String, nullable=False, default="full")
    percentage = Column(Float, nullable=True)
    fixed_amount = Column(Float, nullable=True)
    requires_approval = Column(Boolean, default=True)
    auto_approve_below = Column(Float, nullable=True)
    max_refund_percent = Column(Float, nullable=True)
    max_refund_amount = Column(Float, nullable=True)
    min_days_after_payment = Column(Integer, default=0)
    max_days_after_payment = Column(Integer, nullable=True)
    eligible_payment_statuses_json = Column(Text)
    allow_stripe = Column(Boolean, default=True)
    allow_credit = Column(Boolean, default=True)
    allow_manual = Column(Boolean, default=True)
    default_refund_method = Column(String, default="stripe")
    is_active = Column(Boolean, default=True, index=True)
    priority = Column(Integer, default=100)
    updated_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class PaymentRefund(Base):
    __tablename__ = "payment_refunds"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    subscription_invoice_id = Column(Integer, ForeignKey("subscription_invoices.id"), nullable=True)
    billing_receipt_id = Column(Integer, ForeignKey("billing_receipts.id"), nullable=True, index=True)
    subscription_receipt_id = Column(Integer, ForeignKey("subscription_receipts.id"), nullable=True, index=True)
    policy_id = Column(Integer, ForeignKey("refund_policies.id"), nullable=True, index=True)
    amount = Column(Float, nullable=False)
    currency = Column(String, default="gbp")
    reason = Column(Text)
    status = Column(String, default="completed", index=True)
    actor_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    scenario_type = Column(String, index=True)
    calculation_type = Column(String)
    payment_source = Column(String, default="subscription_invoice")
    requested_amount = Column(Float)
    calculated_amount = Column(Float)
    approved_amount = Column(Float)
    processed_amount = Column(Float)
    original_paid_amount = Column(Float)
    previously_refunded_amount = Column(Float)
    remaining_refundable = Column(Float)
    refund_method = Column(String, default="manual")
    stripe_refund_id = Column(String, unique=True, index=True)
    stripe_invoice_id = Column(String, index=True)
    stripe_charge_id = Column(String)
    credit_applied = Column(Boolean, default=False)
    credit_amount = Column(Float, default=0)
    requires_approval = Column(Boolean, default=True)
    requested_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    approved_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    approved_at = Column(DateTime(timezone=True), nullable=True)
    rejected_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    rejected_at = Column(DateTime(timezone=True), nullable=True)
    rejection_reason = Column(Text)
    processed_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    processed_at = Column(DateTime(timezone=True), nullable=True)
    cancelled_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    cancelled_at = Column(DateTime(timezone=True), nullable=True)
    override_used = Column(Boolean, default=False)
    override_reason = Column(Text)
    idempotency_key = Column(String, unique=True, index=True)
    error_message = Column(Text)
    notes = Column(Text)
    metadata_json = Column(Text)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    events = relationship("RefundEvent", back_populates="refund", cascade="all, delete-orphan")
    policy = relationship("RefundPolicy")


class RefundEvent(Base):
    """Append-only refund workflow history (complements PlatformAuditLog)."""

    __tablename__ = "refund_events"
    id = Column(Integer, primary_key=True, index=True)
    refund_id = Column(Integer, ForeignKey("payment_refunds.id"), nullable=False, index=True)
    actor_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    action = Column(String, nullable=False, index=True)
    from_status = Column(String)
    to_status = Column(String)
    amount = Column(Float)
    note = Column(Text)
    detail_json = Column(Text)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    refund = relationship("PaymentRefund", back_populates="events")


class NotificationTemplate(Base):
    __tablename__ = "notification_templates"
    id = Column(Integer, primary_key=True, index=True)
    key = Column(String, unique=True, nullable=False, index=True)
    name = Column(String, nullable=False)
    channel = Column(String, default="email")
    subject = Column(String)
    body = Column(Text, nullable=False)
    is_active = Column(Boolean, default=True)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class PlatformNotification(Base):
    __tablename__ = "platform_notifications"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    template_key = Column(String)
    channel = Column(String, default="email")
    subject = Column(String)
    body = Column(Text)
    status = Column(String, default="queued")
    error_message = Column(Text)
    sent_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    sent_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)


class BackgroundJob(Base):
    __tablename__ = "background_jobs"
    id = Column(Integer, primary_key=True, index=True)
    job_name = Column(String, nullable=False, index=True)
    queue = Column(String, default="default")
    status = Column(String, default="queued", index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=True, index=True)
    payload_json = Column(Text)
    result_json = Column(Text)
    error_message = Column(Text)
    attempts = Column(Integer, default=0)
    max_attempts = Column(Integer, default=3)
    started_at = Column(DateTime(timezone=True), nullable=True)
    finished_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)


class WebhookLog(Base):
    __tablename__ = "webhook_logs"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=True, index=True)
    provider = Column(String, index=True)
    event_id = Column(String, unique=True, nullable=True, index=True)
    event_type = Column(String)
    status = Column(String, default="received")
    http_status = Column(Integer)
    request_body = Column(Text)
    response_body = Column(Text)
    error_message = Column(Text)
    attempts = Column(Integer, default=1)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)


class PlatformRole(Base):
    __tablename__ = "platform_roles"
    id = Column(Integer, primary_key=True, index=True)
    slug = Column(String, unique=True, nullable=False, index=True)
    name = Column(String, nullable=False)
    description = Column(Text)
    is_system = Column(Boolean, default=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class PlatformPermission(Base):
    __tablename__ = "platform_permissions"
    id = Column(Integer, primary_key=True, index=True)
    module = Column(String, nullable=False, index=True)
    action = Column(String, nullable=False)
    code = Column(String, unique=True, nullable=False, index=True)
    description = Column(String)
    is_sensitive = Column(Boolean, default=False)


class PlatformRolePermission(Base):
    __tablename__ = "platform_role_permissions"
    __table_args__ = (UniqueConstraint("role_id", "permission_id", name="uq_platform_role_perm"),)
    id = Column(Integer, primary_key=True, index=True)
    role_id = Column(Integer, ForeignKey("platform_roles.id"), nullable=False, index=True)
    permission_id = Column(Integer, ForeignKey("platform_permissions.id"), nullable=False)


class PlatformAdminRole(Base):
    __tablename__ = "platform_admin_roles"
    __table_args__ = (UniqueConstraint("user_id", "role_id", name="uq_platform_admin_role"),)
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    role_id = Column(Integer, ForeignKey("platform_roles.id"), nullable=False, index=True)
    assigned_at = Column(DateTime(timezone=True), server_default=func.now())


class PasswordResetRequest(Base):
    __tablename__ = "password_reset_requests"
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    requested_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    channel = Column(String, default="email")
    status = Column(String, default="sent")
    token_jti = Column(String, nullable=True, unique=True, index=True)
    ip_address = Column(String)
    used_at = Column(DateTime(timezone=True), nullable=True)
    expires_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class SystemConfiguration(Base):
    __tablename__ = "system_configurations"
    id = Column(Integer, primary_key=True, index=True)
    key = Column(String, unique=True, nullable=False, index=True)
    value_json = Column(Text)
    category = Column(String, default="general")
    is_sensitive = Column(Boolean, default=False)
    updated_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class TrialPeriod(Base):
    """Immutable history row for one trial grant. Company.subscription_* remains the runtime gate."""

    __tablename__ = "trial_periods"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    plan_tier = Column(String, nullable=False)
    status = Column(String, default="active", index=True)
    source = Column(String, default="admin")
    duration_days = Column(Integer, nullable=False)
    started_at = Column(DateTime(timezone=True), nullable=False)
    original_ends_at = Column(DateTime(timezone=True), nullable=False)
    ends_at = Column(DateTime(timezone=True), nullable=False, index=True)
    granted_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    converted_at = Column(DateTime(timezone=True), nullable=True)
    expired_at = Column(DateTime(timezone=True), nullable=True)
    stripe_subscription_id = Column(String)
    notes = Column(Text)
    reminder_sent_json = Column(Text)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    company = relationship("Company")
    extensions = relationship("TrialExtension", back_populates="trial", cascade="all, delete-orphan")


class TrialExtension(Base):
    __tablename__ = "trial_extensions"
    id = Column(Integer, primary_key=True, index=True)
    trial_id = Column(Integer, ForeignKey("trial_periods.id"), nullable=False, index=True)
    extended_by_user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    previous_ends_at = Column(DateTime(timezone=True), nullable=False)
    new_ends_at = Column(DateTime(timezone=True), nullable=False)
    extension_days = Column(Integer, nullable=False)
    reason = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    trial = relationship("TrialPeriod", back_populates="extensions")
    extended_by = relationship("User", foreign_keys=[extended_by_user_id])


class LiveSupportAgent(Base):
    __tablename__ = "live_support_agents"
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, unique=True, index=True)
    display_name = Column(String, nullable=False)
    is_available = Column(Boolean, default=True)
    last_assigned_at = Column(DateTime(timezone=True), nullable=True, index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    user = relationship("User")


class LiveChatConversation(Base):
    __tablename__ = "live_chat_conversations"
    id = Column(Integer, primary_key=True, index=True)
    public_id = Column(String, unique=True, nullable=False, index=True)
    visitor_token = Column(String, nullable=True, index=True)
    visitor_name = Column(String, nullable=False)
    visitor_email = Column(String, nullable=False, index=True)
    visitor_company = Column(String, nullable=False)
    visitor_city = Column(String, nullable=False)
    status = Column(String, default="queued", index=True)
    agent_id = Column(Integer, ForeignKey("live_support_agents.id"), nullable=True, index=True)
    assigned_at = Column(DateTime(timezone=True), nullable=True)
    closed_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    agent = relationship("LiveSupportAgent")
    messages = relationship("LiveChatMessage", back_populates="conversation", cascade="all, delete-orphan")
    events = relationship("LiveChatEvent", back_populates="conversation", cascade="all, delete-orphan")


class LiveChatMessage(Base):
    __tablename__ = "live_chat_messages"
    id = Column(Integer, primary_key=True, index=True)
    conversation_id = Column(Integer, ForeignKey("live_chat_conversations.id"), nullable=False, index=True)
    sender_type = Column(String, nullable=False)
    sender_name = Column(String)
    body = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    conversation = relationship("LiveChatConversation", back_populates="messages")


class LiveChatEvent(Base):
    __tablename__ = "live_chat_events"
    id = Column(Integer, primary_key=True, index=True)
    conversation_id = Column(Integer, ForeignKey("live_chat_conversations.id"), nullable=True, index=True)
    event_type = Column(String, nullable=False, index=True)
    actor_user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    detail_json = Column(Text)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    conversation = relationship("LiveChatConversation", back_populates="events")


class PortalMessageThread(Base):
    """Staff/controller DM thread for ControlOps mobile (cross-device sync)."""

    __tablename__ = "portal_message_threads"
    __table_args__ = (
        UniqueConstraint("company_id", "user_a_id", "user_b_id", name="uq_portal_msg_thread_pair"),
    )
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    user_a_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    user_b_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    last_message = Column(Text)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class PortalMessage(Base):
    __tablename__ = "portal_messages"
    id = Column(Integer, primary_key=True, index=True)
    company_id = Column(Integer, ForeignKey("companies.id"), nullable=False, index=True)
    thread_id = Column(Integer, ForeignKey("portal_message_threads.id"), nullable=False, index=True)
    sender_user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    body = Column(Text, nullable=False, default="")
    client_message_id = Column(String, nullable=True, index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    read_at = Column(DateTime(timezone=True), nullable=True)
