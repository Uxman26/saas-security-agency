export interface PlanSummary {
  tier: string;
  max_guards: number | null;
  max_sites: number | null;
  max_users?: number | null;
  guards_used: number;
  sites_used: number;
  users_used?: number;
  features: Record<string, boolean>;
}

/** Module key -> action key -> granted. Action keys come from the module's
 *  `actions` catalogue, not a fixed CRUD set. */
export interface PermissionMatrix {
  [module: string]: Record<string, boolean>;
}

export interface AppModuleActionDef {
  key: string;
  label: string;
  parent: string | null;
}

export interface Role {
  id: number;
  company_id: number;
  name: string;
  slug: string;
  is_system: boolean;
  matrix: PermissionMatrix;
  uses_matrix: boolean;
}

export interface CompanyUser {
  id: number;
  email: string;
  /** "+447700900123" when the login signs in with a mobile number (email is then internal). */
  login_phone?: string | null;
  full_name: string;
  /** Only on a create reply: linked to a login another company already has. */
  linked_existing_login?: boolean;
  role_id: number | null;
  role_slug: string | null;
  role_name: string | null;
  client_id?: number | null;
  guard_id?: number | null;
  /** Sites this login is restricted to. Empty means unpinned: a Client-role user then
   * sees every site of its client. */
  site_ids?: number[];
}

export interface CompanyMembership {
  company_id: number;
  login_id?: string | null;
  company_name: string;
  role?: string | null;
  role_id?: number | null;
  guard_id?: number | null;
  client_id?: number | null;
  is_current?: boolean;
}

export interface User {
  id: number;
  email: string;
  full_name: string;
  role?: string;
  role_id?: number | null;
  company_id?: number | null;
  company_login_id?: string | null;
  is_active: boolean;
  created_at: string;
  permissions?: string[];
  plan?: PlanSummary | null;
  company_name?: string | null;
  logo_url?: string | null;
  subscription_status?: string | null;
  subscription_end?: string | null;
  sidebar_modules?: string[] | null;
  enabled_modules?: Record<string, boolean> | null;
  theme_preference?: 'light' | 'dark' | 'system' | null;
  notification_sound_muted?: boolean;
  /** IANA zone saved from this person's own device. */
  timezone?: string | null;
  company_timezone?: string | null;
  client_id?: number | null;
  guard_id?: number | null;
  module_access?: ModuleAccess[];
  companies?: CompanyMembership[];
}

export interface ModuleAccess {
  key: string;
  name: string;
  icon: string;
  sidebar_path: string;
  sidebar_order: number;
  section_key: string;
  can_view: boolean;
  can_create: boolean;
  can_edit: boolean;
  can_delete: boolean;
  /** Every granular action on this module and whether the user holds it. */
  actions?: Record<string, boolean>;
}

export interface AppModule {
  id: number;
  key: string;
  name: string;
  icon: string;
  sidebar_path: string;
  sidebar_order: number;
  section_key: string;
  is_active: boolean;
  actions?: AppModuleActionDef[];
}

export interface StaffRequest {
  id: number;
  company_id: number;
  client_id: number;
  client_name: string;
  site_id: number;
  site_name: string;
  requested_by_user_id: number;
  requested_by_name: string;
  shift_date: string;
  shift_start: string;
  shift_end: string;
  break_minutes: number;
  staff_count: number;
  client_notes?: string | null;
  status: 'pending' | 'approved' | 'rejected' | string;
  reviewer_user_id?: number | null;
  reviewer_name?: string | null;
  reviewer_comment?: string | null;
  reviewed_at?: string | null;
  rota_plan_id?: number | null;
  created_at: string;
}

export interface SubscriptionReceipt {
  id: number;
  ref_id: string;
  company_id: number;
  company_name?: string | null;
  user_email?: string | null;
  subscription_tier: string;
  amount: number;
  period_days: number;
  status: string;
  period_start?: string | null;
  period_end?: string | null;
  paid_at?: string | null;
  created_at: string;
}

export interface ReceiptPublic {
  ref_id: string;
  company_name: string;
  subscription_tier: string;
  amount: number;
  period_days: number;
  billing_cycle?: string;
  status: string;
  created_at: string;
  trial_ends_at?: string | null;
  subscription_status?: string | null;
  next_payment_date?: string | null;
  card_on_file?: boolean;
  company_login_id?: string | null;
}

export interface VerifyEmailResult {
  message: string;
  next_step: 'payment' | 'login';
  receipt_ref?: string | null;
  billing_cycle?: string | null;
  company_login_id?: string | null;
}

export interface SignupTrial {
  started: boolean;
  days?: number | null;
  ends_at?: string | null;
  reason?: string | null;
}

export interface SignupResponse {
  user: User;
  receipt: SubscriptionReceipt;
  email_verification_required?: boolean;
  trial?: SignupTrial;
  company_login_id?: string | null;
}

export interface PaymentPendingDetail {
  code: string;
  subscription_status: string;
  receipt_ref?: string | null;
  amount: number;
  tier?: string;
  company_name?: string;
}

export interface SubscriptionRequiredDetail {
  code: string;
  message?: string;
  subscription_status?: string;
  receipt_ref?: string | null;
  amount?: number;
  tier?: string;
  company_name?: string;
  trial_ends_on?: string | null;
  days_remaining?: number | null;
  label?: string;
}

export interface TrialExtension {
  id: number;
  previous_ends_at: string;
  new_ends_at: string;
  extension_days: number;
  reason: string;
  extended_by_user_id?: number | null;
  extended_by_email?: string | null;
  extended_by_name?: string | null;
  created_at: string;
}

export interface TrialPeriod {
  id: number;
  company_id: number;
  company_name?: string | null;
  user_id?: number | null;
  plan_tier?: string | null;
  status: string;
  source?: string | null;
  duration_days: number;
  started_at: string;
  original_ends_at: string;
  ends_at: string;
  days_remaining?: number | null;
  granted_by_user_id?: number | null;
  converted_at?: string | null;
  expired_at?: string | null;
  stripe_subscription_id?: string | null;
  notes?: string | null;
  created_at: string;
  extensions?: TrialExtension[];
}

export interface TrialStatus {
  subscription_status?: string | null;
  label?: string;
  trial_active: boolean;
  trial_expired: boolean;
  trial_starts_on?: string | null;
  trial_ends_on?: string | null;
  original_ends_on?: string | null;
  days_remaining?: number | null;
  plan_tier?: string | null;
  billing_cycle?: string | null;
  trial_id?: number | null;
  duration_days?: number | null;
  can_use_paid_features: boolean;
  can_create_records?: boolean;
  can_edit_existing?: boolean;
  subscription_required: boolean;
  restriction?: string | null;
}

export interface TrialConfig {
  default_days: number;
  allowed_days: number[];
  allow_repeat: boolean;
  require_card: boolean;
  reminder_days: number[];
  eligible_tiers: string[];
  enabled: boolean;
}

/** The unauthenticated slice of TrialConfig the pricing and signup pages read. */
export interface PublicTrialConfig {
  enabled: boolean;
  default_days?: number | null;
  require_card: boolean;
  eligible_tiers: string[];
}

export interface CompanyTrialsResponse {
  company_id: number;
  eligible_for_new_trial: boolean;
  eligibility_reason: string;
  current: TrialStatus;
  history: TrialPeriod[];
}

export interface AdminUserDetail {
  id: number;
  email: string;
  full_name: string;
  role?: string | null;
  is_active: boolean;
  created_at: string;
  company_id?: number | null;
  company_name?: string | null;
  subscription_tier?: string | null;
  subscription_status?: string | null;
  subscription_start?: string | null;
  subscription_end?: string | null;
  subscription_days_left?: number | null;
  billing_cycle?: string | null;
  max_users?: number | null;
  user_count?: number | null;
  enabled_modules?: Record<string, boolean>;
  usage?: TenantUsage;
  sidebar_modules: string[];
  receipts: SubscriptionReceipt[];
}

export interface TenantUsage {
  company_id: number;
  active_users: number;
  max_users?: number | null;
  user_slots_remaining?: number | null;
  guards_count: number;
  storage_bytes: number;
  storage_mb: number;
  database_records: number;
  api_requests: number;
  email_sent: number;
  whatsapp_sent: number;
  mobile_app_sessions: number;
  enabled_modules: Record<string, boolean>;
  billing_cycle: string;
}

export interface SubscriptionInvoice {
  id: number;
  invoice_number: string;
  company_id: number;
  company_name?: string | null;
  tenant_email?: string | null;
  subscription_tier: string;
  billing_cycle: string;
  period_start?: string | null;
  period_end?: string | null;
  due_date: string;
  amount_ex_vat: number;
  vat_amount: number;
  total_amount: number;
  amount_paid: number;
  status: string;
  email_sent: boolean;
  sent_at?: string | null;
  paid_at?: string | null;
  created_at: string;
}

export interface BillingReceipt {
  id: number;
  receipt_number: string;
  amount: number;
  amount_refunded?: number;
  currency: string;
  plan_name?: string;
  billing_cycle?: string;
  payment_method_last4?: string;
  invoice_url?: string;
  status?: string;
  next_renewal_date?: string;
  paid_at?: string;
}

export interface LoginLog {
  id: number;
  user_id?: number | null;
  email?: string | null;
  full_name?: string | null;
  company_id?: number | null;
  login_at: string;
  ip_address?: string | null;
  user_agent?: string | null;
  status: string;
}

/** One super-admin action, from the platform audit trail. */
export interface PlatformAuditLog {
  id: number;
  actor_user_id?: number | null;
  actor_email?: string | null;
  action: string;
  target_type: string;
  target_id?: number | null;
  target_label?: string | null;
  company_id?: number | null;
  company_name?: string | null;
  /** JSON strings; parsed lazily for the detail view. */
  before_json?: string | null;
  after_json?: string | null;
  note?: string | null;
  ip_address?: string | null;
  user_agent?: string | null;
  created_at: string;
}

export interface AdminDashboard {
  total_companies: number;
  active_subscriptions: number;
  total_invoices: number;
  paid_invoices: number;
  unpaid_invoices: number;
  overdue_invoices: number;
  partial_invoices: number;
  outstanding_balance: number;
  total_collected: number;
  platform_usage: {
    total_companies: number;
    total_active_users: number;
    storage_mb: number;
    api_requests: number;
    email_sent: number;
    whatsapp_sent: number;
    mobile_app_sessions: number;
  };
  inactive_tenants?: number;
  new_tenants_7d?: number;
  active_users?: number;
  locked_accounts?: number;
  trial_subscriptions?: number;
  expiring_subscriptions?: number;
  open_tickets?: number;
  sla_breaches?: number;
  critical_errors?: number;
  failed_jobs?: number;
}

export interface AdminUserListItem {
  id: number;
  email: string;
  full_name: string;
  role?: string | null;
  is_active: boolean;
  email_verified?: boolean;
  created_at: string;
  company_id?: number | null;
  company_name?: string | null;
  subscription_tier?: string | null;
  subscription_status?: string | null;
  enabled_modules?: Record<string, boolean>;
}

export interface PlanTier {
  tier: string;
  /** Set when a super admin named the package; built-ins otherwise use translations. */
  name?: string | null;
  description?: string | null;
  custom?: boolean;
  price_gbp: number;
  max_guards?: number | null;
  max_sites?: number | null;
  max_users?: number | null;
  features: Record<string, boolean>;
  trial_days?: number;
}

export interface PackageFeature {
  key: string;
  label: string;
  description: string;
  group: string;
  tenant_module?: string | null;
  custom: boolean;
}

export interface AdminPayment extends Payment {
  company_name?: string | null;
  invoice_total?: number | null;
}

export interface CompanyProfile {
  id: number;
  login_id?: string | null;
  name: string;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  postcode?: string | null;
  address_line_2?: string | null;
  town_city?: string | null;
  county?: string | null;
  country?: string | null;
  registration_number?: string | null;
  vat_number?: string | null;
  logo_url?: string | null;
  website?: string | null;
  account_name?: string | null;
  bank_name?: string | null;
  sort_code?: string | null;
  account_number?: string | null;
  iban?: string | null;
  swift_code?: string | null;
}

export interface Company {
  id: number;
  login_id?: string | null;
  name: string;
  admin_id: number;
  subscription_tier?: string;
  subscription_status?: string;
  subscription_start?: string;
  subscription_end?: string;
  billing_cycle?: string;
  max_users?: number | null;
  user_count?: number;
  enabled_modules?: Record<string, boolean>;
  usage?: TenantUsage;
  account_status?: string;
  locked_at?: string | null;
  locked_reason?: string | null;
  email?: string | null;
  phone?: string | null;
  created_at: string;
  trial?: TrialStatus;
}

export interface SupportTicketMessage {
  id: number;
  author_user_id?: number | null;
  author_name?: string | null;
  author_email?: string | null;
  body: string;
  is_internal: boolean;
  created_at: string;
}

export interface SupportTicket {
  id: number;
  ticket_number: string;
  company_id?: number | null;
  company_name?: string | null;
  created_by_user_id?: number | null;
  assigned_to_user_id?: number | null;
  assigned_to_name?: string | null;
  subject: string;
  category?: string;
  priority?: string;
  status?: string;
  sla_due_at?: string | null;
  sla_breached?: boolean;
  escalated_at?: string | null;
  resolved_at?: string | null;
  closed_at?: string | null;
  created_at: string;
  updated_at?: string;
  message_count?: number;
  messages?: SupportTicketMessage[];
  attachments?: { id: number; file_name: string; content_type?: string; size_bytes?: number; created_at?: string }[];
}

export interface FeedbackMessage {
  id: number;
  author_user_id?: number | null;
  author_name?: string | null;
  author_email?: string | null;
  body: string;
  is_staff: boolean;
  created_at: string;
}

export interface FeedbackAttachment {
  id: number;
  file_name: string;
  content_type?: string | null;
  size_bytes?: number | null;
  created_at?: string;
}

export interface FeedbackSubmission {
  id: number;
  reference: string;
  company_id: number;
  company_name?: string | null;
  created_by_user_id: number;
  submitted_by?: string | null;
  submitted_by_email?: string | null;
  category: string;
  subject: string;
  description?: string;
  status: string;
  created_at: string;
  updated_at?: string | null;
  closed_at?: string | null;
  message_count?: number;
  attachment_count?: number;
  diagnostic?: Record<string, unknown> | null;
  tenant?: {
    company_id: number;
    company_name?: string | null;
    contact_person?: string | null;
    contact_email?: string | null;
    contact_phone?: string | null;
  };
  messages?: FeedbackMessage[];
  attachments?: FeedbackAttachment[];
}

export interface ErrorLogItem {
  id: number;
  company_id?: number | null;
  source?: string | null;
  module?: string | null;
  severity?: string;
  status?: string;
  error_code?: string | null;
  message?: string;
  stack_trace?: string | null;
  path?: string | null;
  method?: string | null;
  occurrence_count?: number;
  first_seen_at?: string | null;
  last_seen_at?: string | null;
  resolved_at?: string | null;
  reference?: string | null;
  company_name?: string | null;
  companies?: { id: number; name?: string | null }[];
  meta?: {
    references?: string[];
    last_user_id?: number | null;
    last_user_email?: string | null;
    status_code?: number;
    exception?: string;
    query?: string;
    user_agent?: string;
    [key: string]: unknown;
  };
}

export interface AdminSession {
  id: number;
  user_id: number;
  email?: string | null;
  full_name?: string | null;
  company_id?: number | null;
  ip_address?: string | null;
  user_agent?: string | null;
  last_seen_at?: string | null;
  expires_at?: string | null;
  is_impersonation?: boolean;
  impersonator_user_id?: number | null;
}

export interface FeatureFlag {
  id?: number;
  key: string;
  name?: string | null;
  description?: string | null;
  enabled: boolean;
}

export interface BackgroundJobItem {
  id: number;
  job_name?: string;
  queue?: string | null;
  status?: string;
  company_id?: number | null;
  attempts?: number;
  error_message?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
  created_at?: string;
}

export interface GlobalSearchResult {
  tenants: { id: number; name: string; status?: string | null }[];
  users: { id: number; email: string; full_name?: string | null; company_id?: number | null; role?: string | null }[];
  tickets: { id: number; ticket_number: string; subject: string; status?: string; company_id?: number | null }[];
  invoices: { id: number; invoice_number: string; status?: string; company_id?: number | null; total_amount?: number }[];
  errors: { id: number; message: string; severity?: string; status?: string }[];
}

export type TenantSearchHit = {
  id: number | string;
  name: string;
  href: string;
  subtitle?: string | null;
};

export type TenantSearchResults = {
  guards: TenantSearchHit[];
  sites: TenantSearchHit[];
  clients: TenantSearchHit[];
  invoices: TenantSearchHit[];
  leads?: TenantSearchHit[];
  rota_plans?: TenantSearchHit[];
  incidents?: TenantSearchHit[];
  tasks?: TenantSearchHit[];
  contractors?: TenantSearchHit[];
  documents?: TenantSearchHit[];
  patrol_routes?: TenantSearchHit[];
  accident_reports?: TenantSearchHit[];
  occurrence_sheets?: TenantSearchHit[];
  expenses?: TenantSearchHit[];
  vendors?: TenantSearchHit[];
  allowances?: TenantSearchHit[];
  payrolls?: TenantSearchHit[];
  payments?: TenantSearchHit[];
  staff_requests?: TenantSearchHit[];
  credit_notes?: TenantSearchHit[];
  accounts?: TenantSearchHit[];
  pages?: TenantSearchHit[];
};

export type TenantSupportView = Company & {
  address?: string | null;
  postcode?: string | null;
  website?: string | null;
  registration_number?: string | null;
  vat_number?: string | null;
  archived_at?: string | null;
  primary_contact?: Record<string, unknown> | null;
  administrators?: Record<string, unknown>[];
  users?: Record<string, unknown>[];
  login_history?: Record<string, unknown>[];
  security_events?: Record<string, unknown>[];
  recent_activities?: Record<string, unknown>[];
  support_tickets?: SupportTicket[];
  recent_errors?: Record<string, unknown>[];
  email_logs?: Record<string, unknown>[];
  api_request_count?: number;
};

export interface AdminReportsSummary {
  period_days: number;
  new_tenants: number;
  revenue_collected: number;
  refunds_total?: number;
  net_revenue?: number;
  invoices_created: number;
  logins: number;
  open_tickets: number;
  errors: number;
  api_calls: number;
  tenants_by_tier: Record<string, number>;
  active_tenants: number;
}

export interface AdminHqSnapshot {
  generated_at?: string;
  tenants: {
    total: number;
    active: number;
    trialing: number;
    trial_expired: number;
    past_due: number;
    cancelled: number;
    locked: number;
    new_7d: number;
    new_30d: number;
    expiring_14d: number;
    by_tier: Record<string, number>;
    by_status: Record<string, number>;
    active_users: number;
  };
  billing: {
    mrr: number;
    arr: number;
    collected_all_time: number;
    outstanding: number;
    net_revenue: number;
    refunds_total: number;
    refunds_30d: number;
    refunds_pending: number;
    credit_liability: number;
    failed_subscriptions: number;
    failed_invoices: number;
    churn_rate_30d_pct: number;
    cancelled_30d: number;
    billing_receipts: number;
  };
  trials: { active_rows: number; companies_trialing: number; companies_expired: number };
  ops: {
    open_tickets: number;
    sla_breaches: number;
    critical_errors: number;
    failed_jobs: number;
    queued_jobs: number;
    webhook_failure_count: number;
    notification_failures: number;
    api_calls_7d: number;
    logins_7d: number;
    platform_usage?: Record<string, unknown>;
  };
  lists: {
    upcoming_renewals: {
      company_id: number;
      company_name: string;
      subscription_end?: string;
      tier?: string | null;
      billing_cycle?: string | null;
    }[];
    recent_security_events: { id: number; event_type?: string; severity?: string; message?: string | null; created_at?: string }[];
    recent_refunds: { id: number; company_id: number; amount: number; status?: string; created_at?: string }[];
    recent_webhooks: { id: number; event_type?: string | null; status?: string; created_at?: string }[];
    failed_webhooks: {
      id: number;
      event_type?: string | null;
      status?: string;
      error_message?: string | null;
      created_at?: string;
    }[];
  };
}

export interface OpsHealth {
  status: string;
  issues: string[];
  ops?: Record<string, unknown>;
  billing_alerts?: Record<string, unknown>;
  generated_at?: string;
}

export interface WebhookLogItem {
  id: number;
  company_id?: number | null;
  provider?: string | null;
  event_type?: string | null;
  status?: string | null;
  http_status?: number | null;
  error_message?: string | null;
  attempts?: number | null;
  created_at?: string;
}

export interface Guard {
  id: number;
  /** Company initials + 6 digits, generated by the server; read-only. */
  staff_id?: string | null;
  /** Only on a create reply: the new login was linked to one another company already has. */
  portal_login_linked_existing?: boolean;
  company_id: number;
  full_name: string;
  /** Set when the record is archived (soft deleted); null on everything live. */
  deleted_at?: string | null;
  title?: string;
  first_name?: string;
  middle_name?: string;
  last_name?: string;
  gender?: string;
  ethnicity?: string;
  date_of_birth?: string;
  email?: string;
  phone?: string;
  work_phone?: string;
  job_title?: string;
  // --- Employee Profile: Personal tab ---
  personal_email?: string | null;
  home_phone?: string | null;
  work_extension?: string | null;
  covid_vaccinated?: string | null;
  medical_notes?: string | null;
  // --- Employee Profile: Employment tab ---
  contract_type?: string | null;
  working_location?: string | null;
  reports_to?: string | null;
  probation_required?: boolean | null;
  notice_period?: string | null;
  salary_amount?: number | null;
  salary_rate?: string | null;
  salary_frequency?: string | null;
  employment_pay_type?: string | null;
  pay_method?: string | null;
  hourly_rate?: number | null;
  per_job_rate?: number | null;
  payroll_number?: string | null;
  pension_scheme?: string | null;
  pension_contribution?: string | null;
  external_reference?: string | null;
  employee_notes?: string | null;
  sickness_entitlement_hrs?: number | null;
  sickness_entitlement_mins?: number | null;
  /** A leaving date, not an archive: terminated staff stay in the hub behind a switch. */
  termination_date?: string | null;
  termination_reason?: string | null;
  termination_notes?: string | null;
  employment_start_date?: string;
  probation_end_date?: string;
  address_line_1?: string;
  address_line_2?: string;
  address_line_3?: string;
  town_city?: string;
  county?: string;
  postcode?: string;
  country?: string | null;
  address?: string;
  emergency_first_name?: string;
  emergency_last_name?: string;
  emergency_mobile?: string;
  emergency_home_phone?: string;
  emergency_work_phone?: string;
  emergency_relationship?: string;
  emergency_address_line_1?: string;
  emergency_address_line_2?: string;
  emergency_address_line_3?: string;
  emergency_town_city?: string;
  emergency_county?: string;
  emergency_postcode?: string;
  emergency_country?: string | null;
  bank_account_name?: string;
  bank_name?: string;
  bank_branch?: string;
  bank_account_number?: string;
  bank_sort_code?: string;
  tax_code?: string;
  ni_number?: string;
  passport_number?: string;
  passport_country?: string;
  passport_expiry_date?: string;
  license_number?: string;
  driving_licence_country?: string;
  driving_licence_class?: string;
  driving_licence_expiry_date?: string;
  holiday_jurisdiction?: string;
  employee_type?: string;
  working_time_pattern?: string;
  company_full_time_week_hrs?: number;
  company_full_time_week_mins?: number;
  entitlement_unit?: string;
  contracted_week_hrs?: number;
  contracted_week_mins?: number;
  average_day_hrs?: number;
  average_day_mins?: number;
  annual_leave_equivalent_hrs?: number;
  annual_leave_equivalent_mins?: number;
  leave_year_start_day?: number;
  leave_year_start_month?: number;
  leave_entitlement_hrs?: number;
  leave_entitlement_mins?: number;
  leave_allowance_hrs?: number;
  leave_allowance_mins?: number;
  badge_number?: string;
  sia_number?: string;
  sia_expiry_date?: string;
  visa_status?: string;
  visa_expiry_date?: string;
  share_code?: string;
  share_code_expiry_date?: string;
  rtw_status?: string;
  employment_history?: string;
  dbs_status?: string;
  main_contractor_id?: number | null;
  sub_contractor_id?: number | null;
  contractor_id?: string | null;
  weekly_contracted_hours?: number | null;
  service_area?: string;
  nearby_areas?: string;
  has_car?: boolean;
  available_days?: string;
  availability_timing?: string;
  pay_frequency?: string;
  photo_url?: string | null;
  created_at: string;
  /** Write-only, POST /guards only: provisions a Staff-role portal login. Never returned. */
  create_login?: boolean;
  login_password?: string;
  /** Write-only: the new login signs in with the email (default) or the mobile number. */
  login_with?: 'email' | 'phone';
}

export interface Site {
  id: number;
  company_id: number;
  client_id?: number | null;
  name: string;
  /** Set when the record is archived (soft deleted); null on everything live. */
  deleted_at?: string | null;
  color?: string;
  address?: string;
  town_city?: string | null;
  county?: string | null;
  postcode?: string;
  /** Registered company name on this site's invoices; blank uses the client's, then the site name. */
  billing_name?: string | null;
  /** Street lines of the billing address on this site's invoices; blank uses the client's, then the site address. */
  invoice_address?: string | null;
  billing_town_city?: string | null;
  billing_county?: string | null;
  billing_postcode?: string | null;
  address_line_2?: string | null;
  country?: string | null;
  billing_address_line_2?: string | null;
  billing_country?: string | null;
  contact_person?: string;
  contact_email?: string;
  /** Comma-separated addresses copied in on this site's invoice emails. */
  invoice_cc_emails?: string | null;
  contact_phone?: string;
  contract_start_date?: string;
  contract_end_date?: string;
  /** 1 = Regular, 2 = Ad-hoc */
  site_type: 1 | 2;
  reference?: string | null;
  default_hourly_rate?: number;
  /** Staff pay rate for this site (£/hr) */
  staff_hourly_rate?: number;
  main_contractor_id?: number | null;
  sub_contractor_id?: number | null;
  contractor_id?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  geofence_radius_m?: number | null;
  assignment_instructions?: string | null;
  instructions_acknowledged?: boolean;
  created_at: string;
  /** Write-only, POST /sites only: provisions a Client-role portal login pinned to this
   * site. Rejected on PUT. Never returned. */
  create_login?: boolean;
  login_email?: string;
  login_full_name?: string;
  login_password?: string;
}

export interface Assignment {
  id: number;
  rota_plan_id?: number | null;
  guard_id: number;
  site_id: number;
  date: string;
  shift_start?: string;
  shift_end?: string;
  break_minutes?: number;
  shift_type?: string;
  shift_rate?: number | null;
  /** "per_job" pays shift_rate once per shift; "hourly" pays it per hour. */
  pay_type?: 'hourly' | 'per_job' | null;
  created_at: string;
}

/** A shift on a rota's Open shifts row: work with nobody on it yet. */
export interface OpenShift {
  key: string;
  rota_plan_id: number;
  rota_name: string;
  site_id?: number | null;
  site_name: string;
  date: string;
  shift_start: string;
  shift_end: string;
  break_minutes: number;
  shift_type?: string | null;
  notes: string;
}

/** Work booked ahead of its rota, one row per date. */
export interface UpcomingBooking {
  id: number;
  client_id: number | null;
  client_name: string;
  site_id: number | null;
  site_name: string;
  title: string;
  date: string;
  shift_start: string;
  shift_end: string;
  officers_required: number;
  role?: string | null;
  break_minutes: number;
  notes?: string | null;
  client_reference?: string | null;
  guard_ids: number[];
  /** From the rota once a place is on one, from the booking until then. */
  guards: { id: number; name: string }[];
  officers_on_rota: number;
  status: 'pending' | 'partial' | 'added' | 'cancelled';
  allocation: 'unallocated' | 'partial' | 'allocated';
  rotas: { id: number; name: string }[];
  created_at?: string | null;
}

export type UpcomingBookingInput = {
  client_id: number | null;
  site_id: number | null;
  title: string;
  shift_start: string;
  shift_end: string;
  officers_required: number;
  role?: string | null;
  break_minutes: number;
  notes?: string | null;
  client_reference?: string | null;
  guard_ids: number[];
  allow_conflicts?: boolean;
};

export type UpcomingBookingConflict = {
  booking_id?: number | null;
  title: string;
  date: string;
  guard_id: number;
  guard_name: string;
  clashes_with: string;
};

export type UpcomingBookingImportResult = { added: number; vacant: number; left_on_booking: number };

export interface ShiftOvertimeLog {
  id: number;
  assignment_id?: number | null;
  guard_id: number;
  site_id?: number | null;
  shift_date: string;
  shift_start?: string | null;
  scheduled_end: string;
  new_end: string;
  reason: string;
  recorded_by?: number | null;
  created_at: string;
}

export interface ShiftEarlyFinishLog {
  id: number;
  assignment_id?: number | null;
  guard_id: number;
  site_id?: number | null;
  shift_date: string;
  shift_start?: string | null;
  scheduled_end: string;
  actual_end: string;
  reason: string;
  recorded_by?: number | null;
  created_at: string;
}

export interface ShiftLateLog {
  id: number;
  assignment_id?: number | null;
  guard_id: number;
  site_id?: number | null;
  shift_date: string;
  scheduled_start: string;
  actual_start: string;
  late_minutes: number;
  note?: string | null;
  recorded_by?: number | null;
  created_at: string;
}

export interface RotaPlanListItem {
  id: number;
  name: string;
  start_date: string;
  end_date: string;
  day_count: number;
  view_mode: string;
  budget: number;
  status: string;
  shift_count: number;
  staff_count: number;
  /** Sites this rota puts people on, and the clients those sites belong to. Derived
   *  server-side from assignments (published) or planner shift site names (draft). */
  site_names: string[];
  client_names: string[];
  /** Shifts already past with no attendance recorded — silently unpaid until marked. */
  unmarked_attendance_count: number;
  /** Staff on a published rota whose own shifts were never published. */
  unpublished_staff_count: number;
  /** Shifts on the planner grid; shift_count / planned_shift_count is the coverage. */
  planned_shift_count?: number;
  created_at: string;
  updated_at?: string | null;
  published_at?: string | null;
}

export interface RotaPlanDetail extends RotaPlanListItem {
  planner_data?: string | null;
  published_guard_ids?: number[];
  /** Rows whose staff record was deleted for good; their shifts cannot be published. */
  missing_staff_ids?: number[];
}

export interface RotaPlanPublishResult {
  created: number;
  skipped: number;
  errors: string[];
  published_guard_ids?: number[];
}

export interface Rota {
  guard_id: number;
  guard_name: string;
  site_id: number;
  site_name: string;
  date: string;
  shift_start?: string;
  shift_end?: string;
  break_minutes?: number;
  shift_type?: string;
}

export interface PortalHours {
  period: string;
  start_date: string;
  end_date: string;
  total_hours: number;
  shifts_count: number;
  /** Staff logins only. Null for client logins, which never see guard wages. */
  total_pay?: number | null;
  early_exits?: number;
  overtime_hours?: number;
}

export interface RotaDetail {
  id: number;
  guard_id: number;
  guard_name: string;
  site_id: number;
  site_name: string;
  client_id?: number | null;
  client_name?: string | null;
  date: string;
  shift_start?: string;
  shift_end?: string;
  scheduled_end?: string | null;
  overtime_end?: string | null;
  has_overtime?: boolean;
  break_minutes: number;
  shift_type: string;
  hours: number;
  actual_hours?: number | null;
  payable_hours?: number | null;
  attendance_status: string;
  attendance_marked?: boolean;
  rota_plan_id?: number | null;
  late_minutes?: number | null;
}

export interface RotaSummary {
  guard_id: number;
  guard_name: string;
  total_hours: number;
  late_arrivals: number;
  overtime_hours: number;
  committed_hours: number;
}

export interface LoginResponse {
  access_token: string | null;
  token_type: string;
  mfa_required?: boolean;
  mfa_token?: string | null;
}

export interface MfaStatus {
  enabled: boolean;
  required_for_role?: boolean;
}

export interface MfaSetupResponse {
  secret: string;
  otpauth_uri: string;
  enabled: boolean;
}

export interface MfaConfirmResponse {
  enabled: boolean;
  backup_codes: string[];
}

export interface ApiUsageSummary {
  total: number;
  days: number;
  by_company: { company_id: number | null; company_name?: string | null; count: number }[];
  by_path: { path: string | null; count: number }[];
  recent: { id: number; company_id?: number | null; path?: string | null; method?: string | null; logged_at?: string }[];
}

export interface ServerMonitorAlert {
  severity: string;
  code: string;
  title: string;
  detail: string;
  recommended_action: string;
  timestamp: string;
}

export interface ServerMonitorTenantRow {
  company_id: number;
  company_name?: string | null;
  subscription_tier?: string | null;
  subscription_status?: string | null;
  api_requests: number;
  api_requests_per_minute: number;
  api_failed: number;
  api_avg_duration_ms?: number | null;
  api_peak_duration_ms?: number | null;
  active_users: number;
  concurrent_sessions: number;
  background_jobs: number;
  logo_storage_mb: number;
  cpu_ram_attribution?: { measurement: string; note?: string };
  storage_attribution?: { measurement: string; note?: string };
}

export interface ServerMonitorReport {
  generated_at: string;
  window_hours: number;
  host: Record<string, any>;
  redis: Record<string, any>;
  database: Record<string, any>;
  api: Record<string, any>;
  jobs: Record<string, any>;
  tenants: { window_hours: number; tenants: ServerMonitorTenantRow[]; measurement_notes?: string[] };
  history: {
    captured_at?: string | null;
    cpu_percent?: number | null;
    ram_percent?: number | null;
    disk_percent?: number | null;
    load_1?: number | null;
    api_rps?: number | null;
    api_error_rate?: number | null;
  }[];
  alerts: ServerMonitorAlert[];
  thresholds: Record<string, number>;
  data_quality: Record<string, any>;
}

export interface RefundPolicy {
  id: number;
  code: string;
  name: string;
  description?: string | null;
  scenario_type: string;
  calculation_type: string;
  percentage?: number | null;
  fixed_amount?: number | null;
  requires_approval: boolean;
  auto_approve_below?: number | null;
  max_refund_percent?: number | null;
  max_refund_amount?: number | null;
  min_days_after_payment?: number | null;
  max_days_after_payment?: number | null;
  eligible_payment_statuses?: string[];
  allow_stripe: boolean;
  allow_credit: boolean;
  allow_manual: boolean;
  default_refund_method?: string | null;
  is_active: boolean;
  priority?: number;
  updated_at?: string | null;
  created_at?: string | null;
}

export interface PaymentRefund {
  id: number;
  company_id: number;
  company_name?: string | null;
  subscription_invoice_id?: number | null;
  billing_receipt_id?: number | null;
  subscription_receipt_id?: number | null;
  policy_id?: number | null;
  policy_code?: string | null;
  amount: number;
  currency?: string;
  reason?: string | null;
  status?: string;
  actor_user_id?: number | null;
  scenario_type?: string | null;
  calculation_type?: string | null;
  payment_source?: string | null;
  requested_amount?: number | null;
  calculated_amount?: number | null;
  approved_amount?: number | null;
  processed_amount?: number | null;
  original_paid_amount?: number | null;
  previously_refunded_amount?: number | null;
  remaining_refundable?: number | null;
  refund_method?: string | null;
  stripe_refund_id?: string | null;
  stripe_invoice_id?: string | null;
  credit_applied?: boolean;
  credit_amount?: number | null;
  requires_approval?: boolean;
  requested_by_user_id?: number | null;
  approved_by_user_id?: number | null;
  approved_at?: string | null;
  rejected_by_user_id?: number | null;
  rejected_at?: string | null;
  rejection_reason?: string | null;
  processed_by_user_id?: number | null;
  processed_at?: string | null;
  cancelled_by_user_id?: number | null;
  cancelled_at?: string | null;
  override_used?: boolean;
  override_reason?: string | null;
  idempotency_key?: string | null;
  error_message?: string | null;
  notes?: string | null;
  created_at?: string;
  updated_at?: string | null;
  events?: RefundEvent[];
  policy?: RefundPolicy;
}

export interface RefundEvent {
  id: number;
  action: string;
  from_status?: string | null;
  to_status?: string | null;
  amount?: number | null;
  note?: string | null;
  actor_user_id?: number | null;
  created_at?: string;
  detail?: Record<string, unknown> | null;
}

export interface RefundPreview {
  eligible: boolean;
  errors: string[];
  company_id: number;
  company_name?: string | null;
  payment_source?: string;
  payment_label?: string | null;
  payment_status?: string;
  subscription_status?: string | null;
  subscription_tier?: string | null;
  original_paid_amount: number;
  previously_refunded_amount: number;
  remaining_refundable: number;
  calculated_amount: number;
  currency?: string;
  requires_approval: boolean;
  refund_method?: string;
  stripe_invoice_id?: string | null;
  account_credit_balance?: number;
  days_since_payment?: number | null;
  policy: RefundPolicy;
  invoice_id?: number | null;
  billing_receipt_id?: number | null;
  subscription_receipt_id?: number | null;
}

export interface NotificationTemplate {
  id: number;
  key: string;
  name?: string | null;
  channel?: string | null;
  subject?: string | null;
  body?: string | null;
  is_active?: boolean;
  updated_at?: string | null;
}

export interface NotificationLogItem {
  id: number;
  channel?: string | null;
  recipient?: string | null;
  subject?: string | null;
  status?: string | null;
  company_id?: number | null;
  user_id?: number | null;
  template_key?: string | null;
  created_at?: string;
  sent_at?: string | null;
  error_message?: string | null;
}

export interface RetentionPolicy {
  login_logs_days: number;
  audit_logs_days: number;
  api_usage_days: number;
  email_logs_days: number;
  error_logs_days: number;
  security_events_days: number;
}

export interface PasswordPolicy {
  min_length: number;
  require_upper: boolean;
  require_lower: boolean;
  require_digit: boolean;
  require_special: boolean;
  max_age_days?: number | null;
}

export interface MaintenanceConfig {
  enabled: boolean;
  message?: string | null;
}

export interface SuspiciousEvent {
  id: number;
  event_type?: string;
  severity?: string;
  message?: string | null;
  company_id?: number | null;
  user_id?: number | null;
  ip_address?: string | null;
  created_at?: string;
}

export interface PlatformRoleAssignment {
  user_id: number;
  email?: string | null;
  full_name?: string | null;
  role_id?: number;
  role_slug?: string | null;
  role_name?: string | null;
  assigned_at?: string | null;
}

export interface PlatformRole {
  id: number;
  slug: string;
  name: string;
  description?: string | null;
  is_system?: boolean;
  permissions: string[];
}

export interface PlatformPermissionDef {
  module: string;
  action: string;
  code: string;
  sensitive: boolean;
}

export interface PlatformAdmin {
  id: number;
  email: string;
  full_name: string;
  is_active: boolean;
  created_at?: string | null;
  roles: { slug: string; name: string }[];
  legacy_full_access: boolean;
  /** The Super Admin account: always full access, cannot be changed by others. */
  owner?: boolean;
  full_access: boolean;
  permission_count: number;
}

export interface AdminReportsTimeseries {
  labels: string[];
  new_tenants: number[];
  revenue: number[];
  logins: number[];
  tickets: number[];
}

export interface JobTitle {
  id: number;
  company_id: number;
  name: string;
  /** Staff currently carrying this title. */
  staff_count: number;
  created_at?: string;
}

export interface ClientBankAccount {
  id: number;
  company_id: number;
  client_id: number;
  label: string;
  account_name?: string | null;
  bank_name?: string | null;
  sort_code?: string | null;
  account_number?: string | null;
  iban?: string | null;
  swift_code?: string | null;
  is_default: boolean;
  created_at: string;
}

export interface CompanyBankAccount {
  id: number;
  company_id: number;
  label: string;
  account_name?: string | null;
  bank_name?: string | null;
  sort_code?: string | null;
  account_number?: string | null;
  iban?: string | null;
  swift_code?: string | null;
  is_default: boolean;
  created_at: string;
}

export type OvertimeRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface OvertimeRequest {
  id: number;
  assignment_id?: number | null;
  guard_id: number;
  guard_name: string;
  site_id?: number | null;
  site_name: string;
  rota_plan_id?: number | null;
  shift_date: string;
  shift_start?: string | null;
  scheduled_end: string;
  /** Where the shift ended when asked: the scheduled end or earlier overtime's end. */
  base_end: string;
  break_minutes: number;
  requested_end: string;
  requested_minutes: number;
  reason: string;
  clock_out_at?: string | null;
  /** Clock-out at the time of the request, HH:MM in the company's zone. */
  clock_out?: string | null;
  status: OvertimeRequestStatus;
  requested_by?: number | null;
  requested_by_name?: string | null;
  created_at?: string | null;
  approved_end?: string | null;
  approved_minutes?: number | null;
  bill_client?: boolean | null;
  reviewed_by?: number | null;
  reviewed_by_name?: string | null;
  reviewed_at?: string | null;
  review_note?: string | null;
  payroll_review: boolean;
  payroll_reviewed_at?: string | null;
  original_hours: number;
  revised_hours: number;
  history: Array<{ at: string; by?: number | null; by_name?: string | null; action: string; detail?: string | null }>;
}

export interface OvertimeRequestCounts {
  pending: number;
  approved: number;
  rejected: number;
  payroll_review: number;
}

export interface InvoiceStatementLine {
  date: string;
  kind: string;
  item: string;
  amount: number;
  balance: number;
  invoice_id?: number | null;
  due_date?: string | null;
  period_start?: string | null;
  period_end?: string | null;
  /** The month chosen for the invoice (its 1st). */
  billing_month?: string | null;
  status?: string | null;
  method?: string | null;
  /** Payment status as at the statement end date. */
  pay_status?: 'paid' | 'part_paid' | 'overdue' | 'due' | 'credited' | null;
  /** Day the line was paid off (or the payment/credit date itself). */
  paid_date?: string | null;
  overdue_days?: number | null;
  outstanding?: number | null;
}

export interface InvoiceStatement {
  company: {
    id: number;
    name: string;
    email?: string | null;
    phone?: string | null;
    address?: string | null;
    town_city?: string | null;
    postcode?: string | null;
    logo_url?: string | null;
  };
  client: {
    id: number;
    name: string;
    contact_name?: string | null;
    address?: string | null;
    town_city?: string | null;
    postcode?: string | null;
    /** Where the statement is emailed: the client's address, else the site's. */
    email?: string | null;
    default_cc?: string[];
  };
  site?: { id: number; name: string; address?: string | null } | null;
  /** What the PDF is called when downloaded or emailed. */
  filename: string;
  date_from: string;
  date_to: string;
  currency: string;
  statement_type?: 'all' | 'outstanding' | string;
  summary: {
    opening_balance: number;
    invoiced: number;
    credit_balance: number;
    paid: number;
    refunded: number;
    closing_balance: number;
    total_outstanding: number;
    overdue_total?: number;
    overdue_count?: number;
    unpaid_total?: number;
    unpaid_invoices?: Array<{ invoice_id: number; number: string; outstanding: number; overdue: boolean }>;
  };
  /** Date the payment statuses are worked out at (the statement end date). */
  as_of?: string;
  lines: InvoiceStatementLine[];
}

export interface Client {
  id: number;
  company_id: number;
  name: string;
  /** Set when the record is archived (soft deleted); null on everything live. */
  deleted_at?: string | null;
  email?: string;
  /** Comma-separated addresses copied in on this client's invoice emails. */
  invoice_cc_emails?: string | null;
  phone?: string;
  address?: string;
  town_city?: string | null;
  county?: string | null;
  postcode?: string;
  /** Registered company name used on invoices (name stays on the rota). */
  billing_name?: string | null;
  /** Street lines of the billing address used on invoices (address stays on the rota). */
  billing_address?: string | null;
  billing_town_city?: string | null;
  billing_county?: string | null;
  billing_postcode?: string | null;
  address_line_2?: string | null;
  country?: string | null;
  billing_address_line_2?: string | null;
  billing_country?: string | null;
  contact_person?: string;
  /** Null on older records, which read as active. */
  status?: 'active' | 'inactive' | null;
  customer_type?: 'business' | 'individual' | null;
  mobile?: string | null;
  website?: string | null;
  vat_number?: string | null;
  company_number?: string | null;
  payment_terms_days?: number | null;
  notes?: string | null;
  reference?: string | null;
  color?: string | null;
  double_rate_special_days?: boolean;
  contract_start_date?: string;
  contract_end_date?: string;
  created_at: string;
  /** Write-only, POST /clients only: provisions a Client-role portal login. Never returned. */
  create_login?: boolean;
  login_password?: string;
}

export interface ClientContractRenewal {
  id: number;
  client_id: number;
  previous_end_date?: string;
  new_end_date: string;
  note?: string;
  user_id?: number;
  created_at: string;
}

export interface Lead {
  id: number;
  company_id: number;
  title: string;
  organization?: string | null;
  contact_name?: string | null;
  designation?: string | null;
  email?: string | null;
  email_secondary?: string | null;
  phone?: string | null;
  phone_secondary?: string | null;
  address?: string | null;
  city?: string | null;
  postcode?: string | null;
  address_line_2?: string | null;
  county?: string | null;
  country?: string | null;
  comments?: string | null;
  source?: string | null;
  status: string;
  priority?: string | null;
  estimated_value?: number;
  assigned_user_id?: number | null;
  created_by?: number | null;
  converted: boolean;
  converted_at?: string | null;
  converted_to_type?: string | null;
  converted_to_id?: number | null;
  next_follow_up_at?: string | null;
  meeting_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface LeadDashboard {
  total_leads: number;
  period_leads: number;
  conversion_rate: number;
  monthly_growth: number;
  revenue_forecast: number;
  missed_follow_ups: number;
  funnel: { status: string; count: number }[];
  sources: { source: string; count: number }[];
  trend: { date: string; count: number }[];
  period_start: string;
  period_end: string;
}

export interface SpecialDay {
  id: number;
  company_id: number;
  date: string;
  label: string;
}

export interface MainContractor {
  id: number;
  company_id: number;
  name: string;
  contact_person?: string;
  phone?: string;
  email?: string;
  address?: string;
  town_city?: string;
  postcode?: string;
  registration_number?: string;
  contract_start_date?: string;
  contract_end_date?: string;
  status: string;
  created_at: string;
}

export interface SubContractor {
  id: number;
  company_id: number;
  main_contractor_id?: number | null;
  name: string;
  email?: string;
  phone?: string;
  address?: string;
  town_city?: string;
  postcode?: string;
  contact_person?: string;
  license_number?: string;
  registration_number?: string;
  contract_start_date?: string;
  contract_end_date?: string;
  status: string;
  created_at: string;
}

export interface ChartPoint {
  label: string;
  value: number;
}

export interface DashboardStats {
  active_guards: number;
  sites_count: number;
  clients_count: number;
  expiring_documents: number;
  sia_expiring_30d: number;
  revenue_total: number;
  payroll_mtd: number;
  invoice_total: number;
  invoice_outstanding: number;
  late_count: number;
  present_count: number;
  absent_count: number;
  upcoming_shifts: number;
  shifts_today: number;
  main_contractors_total: number;
  main_contractors_active: number;
  sub_contractors_total: number;
  sub_contractors_active: number;
  contracts_expiring_soon: number;
  rotas_total: number;
  rotas_active: number;
}

export interface DashboardOverview {
  stats: DashboardStats;
  shifts_by_day: ChartPoint[];
  attendance_by_status: ChartPoint[];
  payroll_by_month: ChartPoint[];
  operations_compare: ChartPoint[];
}

export interface KpiMetric {
  value: number;
  previous: number | null;
  series: number[];
}

export type TodayShiftStatus = 'scheduled' | 'on_duty' | 'late' | 'completed' | 'absent' | 'cancelled';

export type ActivityType = 'clock_in' | 'clock_in_late' | 'clock_out' | 'incident' | 'document' | 'payment' | 'request';

export interface DashboardInsights {
  range: { start: string; end: string; previous_start: string; previous_end: string; today: string };
  generated_at: string;
  live: {
    shifts_today: number;
    present: number;
    late: number;
    absent: number;
    in_progress: number;
    open_incidents: number | null;
    lone_workers_active: number | null;
  };
  kpis: {
    staff: KpiMetric;
    sites: KpiMetric;
    clients: KpiMetric;
    rotas_active: KpiMetric;
    contracts_expiring: KpiMetric;
    compliance_score: KpiMetric | null;
  };
  shifts: { date: string; shifts: number; hours: number; coverage: number | null }[];
  attendance: {
    on_time: number;
    late: number;
    absent: number;
    cancelled: number;
    unrecorded: number;
    on_time_rate: number | null;
    previous_on_time_rate: number | null;
  };
  today_shifts: {
    id: number;
    guard_id: number;
    guard_name: string;
    site_id: number;
    site_name: string;
    site_color: string | null;
    start: string | null;
    end: string | null;
    status: TodayShiftStatus;
  }[];
  finance: {
    invoiced: number;
    invoiced_previous: number;
    collected: number;
    collected_previous: number;
    payroll: number | null;
    payroll_previous: number | null;
    invoiced_all_time: number;
    outstanding: number;
    overdue_amount: number;
    overdue_count: number;
    months: { month: string; invoiced: number; collected: number; payroll: number | null }[];
    overdue_invoices: { id: number; client_name: string; outstanding: number; due_date: string; days_overdue: number }[];
    top_clients: { id: number; name: string; revenue: number; share: number }[];
  } | null;
  staff_requests: {
    count: number;
    items: {
      id: number;
      client_name: string;
      site_name: string;
      shift_date: string;
      shift_start: string;
      shift_end: string;
      staff_count: number;
    }[];
  } | null;
  sia_alerts: { guard_id: number; guard_name: string; expiry_date: string }[] | null;
  activity: { type: ActivityType; at: string; actor: string; target: string; amount?: number; href: string }[];
}

export interface ContractExpiryAlert {
  client_id: number;
  client_name: string;
  contract_end_date: string;
}

export interface ComplianceAlert {
  guard_id: number;
  guard_name: string;
  document_type: string;
  expiry_date: string;
}

export interface Payroll {
  id: number;
  company_id: number;
  guard_id: number;
  period_start: string;
  period_end: string;
  total_hours: number;
  hourly_rate: number;
  bank_amount: number;
  cash_amount: number;
  allowance_total: number;
  payment_mode: string;
  /** pending → approved → processed. Editing the figures sends it back to pending. */
  status?: PayrollStatus | null;
  created_at: string;
  updated_at?: string | null;
}

export type PayrollStatus = 'pending' | 'approved' | 'processed';

export interface PayrollPreviewShift {
  assignment_id: number;
  guard_id: number;
  guard_name: string;
  date: string;
  site_id: number | null;
  site_name: string;
  shift_start: string | null;
  shift_end: string | null;
  break_minutes: number;
  hours: number;
  attendance_status: string;
  /** False when nobody recorded attendance — a past shift with no record reports
   *  attendance_status "absent" exactly like a marked absence. */
  attendance_marked: boolean;
  late_minutes: number | null;
  shift_rate: number | null;
  /** "per_job" pays shift_rate once per shift; "hourly" pays it per hour. */
  pay_type?: 'hourly' | 'per_job' | null;
  rota_plan_id: number | null;
  /** Agreed paid hours on a paid cancellation; `hours` is then that figure, not the span. */
  paid_hours: number | null;
  /** Hours agreed with the client for billing on a paid cancellation. */
  client_hours?: number | null;
  /** What happened on a cancelled shift; null on every other status. */
  cancel_reason?: string | null;
  /** The shift's own rota'd span, kept for reference when `hours` is an agreed figure. */
  scheduled_hours: number;
  payable: boolean;
  amount: number;
  note?: string | null;
}

export interface PayrollPreviewSite {
  site_id: number | null;
  site_name: string;
  shifts: number;
  rota_hours: number;
  attended_hours: number;
  unattended_hours: number;
  upcoming_hours: number;
  /** The subset of unattended work that is unpaid only because nobody marked it. */
  unmarked_shifts: number;
  unmarked_hours: number;
  amount: number;
}

export interface PayrollPreviewEmployee {
  guard_id: number;
  guard_name: string;
  shifts: number;
  rota_hours: number;
  attended_hours: number;
  unattended_hours: number;
  upcoming_hours: number;
  unmarked_shifts: number;
  unmarked_hours: number;
  amount: number;
}

export interface PayrollPreview {
  guard_id: number | null;
  guard_name: string;
  period_start: string;
  period_end: string;
  total_shifts: number;
  attended_shifts: number;
  rota_hours: number;
  attended_hours: number;
  unattended_hours: number;
  upcoming_hours: number;
  amount: number;
  rota_amount: number;
  upcoming_shifts: number;
  held_back_amount: number;
  shifts_missing_rate: number;
  /** Shifts that have been and gone with no attendance recorded at all. */
  unmarked_shifts: number;
  unmarked_hours: number;
  unmarked_employee_count: number;
  employee_count: number;
  by_employee: PayrollPreviewEmployee[];
  by_site: PayrollPreviewSite[];
  shifts: PayrollPreviewShift[];
}

export interface Invoice {
  id: number;
  company_id: number;
  /** Null when the invoice was raised against a site that belongs to no client. */
  client_id: number | null;
  /** The site the invoice is billed to, when it was raised for one site. */
  billed_site_id?: number | null;
  /** The contractor the invoice is billed to; it then has no client or billed site. */
  billed_contractor_id?: string | null;
  client_bank_account_id?: number | null;
  period_start: string;
  period_end: string;
  invoice_date?: string | null;
  /** No invoice date was entered (invoice_date then holds the created date). */
  invoice_date_blank?: boolean;
  /** The period was filled in by the server, not typed: kept off the client-facing invoice. */
  period_auto?: boolean;
  /** The month the work belongs to (its 1st); the month the period ends in until one is chosen. */
  billing_month?: string | null;
  /** Someone chose `billing_month`, so it prints on the invoice. */
  billing_month_set?: boolean;
  total: number;
  status: string;
  /** When the invoice was first sent; null for drafts. Overdue is counted from here. */
  sent_at?: string | null;
  /** List only: the latest time it was emailed (invoice or reminder), and the latest payment. */
  last_sent_at?: string | null;
  last_paid_at?: string | null;
  /** When the receipt was last emailed; null if it never was, or a payment came in since. */
  receipt_sent_at?: string | null;
  due_date?: string | null;
  /** Number typed in by the user; when empty the invoice is shown as "#<id>". */
  invoice_number?: string | null;
  po_number?: string | null;
  notes?: string | null;
  rota_review?: string | null;
  tax_rate: number;
  subtotal: number;
  tax_amount: number;
  currency?: string;
  pdf_path?: string;
  created_at: string;
  updated_at?: string;
  client_name?: string | null;
  company_name?: string | null;
  company_email?: string | null;
  company_phone?: string | null;
  company_address?: string | null;
  company_website?: string | null;
  company_registration_number?: string | null;
  company_vat_number?: string | null;
  company_logo_url?: string | null;
  account_name?: string | null;
  bank_name?: string | null;
  sort_code?: string | null;
  account_number?: string | null;
  iban?: string | null;
  swift_code?: string | null;
  payee_account_name?: string | null;
  payee_bank_name?: string | null;
  payee_sort_code?: string | null;
  payee_account_number?: string | null;
  payee_iban?: string | null;
  payee_swift_code?: string | null;
  client_email?: string | null;
  /** CC addresses saved on the client and billed site; prefilled when sending. */
  default_cc?: string[];
  /** Where the invoice was last emailed (To and CC); a receipt goes to the same people. */
  last_sent_to?: string | null;
  last_sent_cc?: string[];
  /** Generated from the rota: its lines can be re-generated for a new period. */
  rota_generated?: boolean;
  /** This is the customer's n-th (`unpaid_rank`) of `unpaid_count` unpaid invoices, oldest first. */
  unpaid_rank?: number | null;
  unpaid_count?: number | null;
  client_phone?: string | null;
  client_address?: string | null;
  client_town?: string | null;
  client_postcode?: string | null;
  client_contact_person?: string | null;
  /** What "Bill to" shows: the registered company name and billing address. */
  bill_to_name?: string | null;
  bill_to_address?: string | null;
  lines?: InvoiceLine[];
  amount_paid?: number;
  credit_applied?: number;
  balance_due?: number;
  payments?: Payment[];
  credit_notes?: CreditNote[];
  column_headers?: Record<string, string> | null;
}

export interface CreditNote {
  id: number;
  company_id: number;
  invoice_id: number;
  client_id?: number | null;
  site_id?: number | null;
  number: string;
  credit_date: string;
  reason?: string | null;
  description?: string | null;
  subtotal: number;
  tax_rate: number;
  tax_amount: number;
  total: number;
  status: string;
  created_at: string;
  updated_at?: string | null;
  invoice_number?: string | null;
  client_name?: string | null;
  site_name?: string | null;
}

export interface ReportsHub {
  period_start: string;
  period_end: string;
  total_revenue: number;
  outstanding_invoices: number;
  total_expenses: number;
  expense_vat: number;
  invoice_vat: number;
  net_vat: number;
  active_users: number;
  staff_hours: number;
  sms_usage: number;
  email_usage: number;
  monthly_trends: { label: string; revenue: number; expenses: number; staff_hours: number }[];
  subscription_trend: { label: string; amount: number; invoices: number }[];
}

export interface SubscriptionReportSummary {
  subscription_tier?: string | null;
  subscription_status?: string | null;
  billing_cycle: string;
  subscription_end?: string | null;
  days_until_expiry?: number | null;
  is_active: boolean;
  is_expiring: boolean;
  invoice_count: number;
  total_billed: number;
  total_paid: number;
  outstanding: number;
}

/** Hours for one site, and for Shift history the changes logged against it. */
export interface ReportSiteHours {
  site_id: number | null;
  site: string;
  client: string;
  shifts: number;
  staff_count: number;
  scheduled_hours: number;
  actual_hours: number;
  changes?: number;
}

export interface ReportHoursTotals {
  total_sites: number;
  total_shifts: number;
  total_staff: number;
  total_scheduled_hours: number;
  total_actual_hours: number;
  by_site: ReportSiteHours[];
}

export interface ShiftHistorySummary extends ReportHoursTotals {
  total_changes: number;
}

/** A client in the report filters, with how many sites are linked to it. */
export interface ReportClient {
  id: number;
  name: string;
  site_count: number;
}

/** A portal login attached to a client or pinned to a site. */
export interface PortalLogin {
  id: number;
  email: string;
  /** "+447700900123" when the login signs in with a mobile number (email is then internal). */
  login_phone?: string | null;
  full_name: string;
  role_name: string;
  is_active: boolean;
  site_ids: number[];
  /** Only on a create reply: linked to a login another company already has. */
  linked_existing_login?: boolean;
}

/** One immutable entry in the Shift History audit trail. */
export interface ShiftHistoryRow {
  id: number;
  shift_ref: string;
  assignment_id: number | null;
  rota_plan_id: number | null;
  rota_name: string;
  site_id: number | null;
  site: string;
  guard_id: number | null;
  guard: string;
  shift_date: string;
  action: string;
  action_label: string;
  summary: string;
  changes: { field: string; label: string; from: unknown; to: unknown }[];
  previous_values: string;
  new_values: string;
  source: string;
  user_id: number | null;
  user: string;
  user_email: string;
  user_role: string;
  action_date: string;
  action_time: string;
  created_at: string;
}

export interface StaffIndividualReport {
  guard_id: number;
  guard_name: string;
  period_start: string;
  period_end: string;
  total_shifts: number;
  scheduled_shifts: number;
  completed_shifts: number;
  total_hours: number;
  overtime_hours: number;
  attendance_summary: Record<string, number>;
  shifts: Record<string, unknown>[];
}

export interface SmsConfig {
  account_sid_set: boolean;
  auth_token_set: boolean;
  phone_number?: string | null;
  templates: Record<string, string>;
  enabled: boolean;
}

export interface SmsLog {
  id: number;
  company_id: number;
  recipient: string;
  body: string;
  template_key?: string | null;
  status: string;
  error_message?: string | null;
  twilio_sid?: string | null;
  sent_at: string;
}

export interface EmailConfig {
  smtp_configured: boolean;
  mail_server?: string | null;
  mail_port?: number | null;
  mail_username?: string | null;
  password_set?: boolean;
  mail_from?: string | null;
  mail_from_name?: string | null;
  mail_cc_email?: string | null;
  /** Mailbox settings used to file a copy of each sent email in the Sent folder. */
  imap_server?: string | null;
  imap_port?: number | null;
  imap_sent_folder?: string | null;
  save_to_sent?: boolean;
  templates: Record<string, string>;
  enabled: boolean;
  triggers?: Record<string, boolean>;
  trigger_catalog?: EmailTriggerInfo[];
}

export interface EmailTriggerInfo {
  key: string;
  label: string;
  audience: 'staff' | 'client' | 'supplier' | 'internal';
  mode: 'automatic' | 'manual';
  description: string;
}

export interface EmailLog {
  id: number;
  recipient: string;
  subject?: string | null;
  template_key?: string | null;
  status: string;
  sent_at: string;
}

export interface SmtpConfig {
  mail_server: string;
  mail_port: number;
  mail_from: string;
  mail_from_name: string;
  mail_use_tls?: boolean;
  mail_username?: string;
  username_set: boolean;
  password_set: boolean;
  configured: boolean;
}

export interface InvoiceLine {
  id: number;
  invoice_id: number;
  site_id: number;
  guard_id?: number;
  shift_date?: string | null;
  shift_start?: string | null;
  shift_end?: string | null;
  shift_timing?: string | null;
  description?: string | null;
  service_detail?: string | null;
  quantity?: number | null;
  hours: number;
  rate: number;
  amount: number;
  allowance_amount: number;
  created_at: string;
  site_name?: string | null;
  guard_name?: string | null;
  /** True when the staff member was picked by hand; only then is the name printed. */
  show_staff?: boolean | null;
  /** Unpaid break (minutes) taken off a custom line's Start-End hours. */
  break_minutes?: number | null;
  /** Place on the invoice when the lines were arranged by hand; null = grouped by day. */
  position?: number | null;
}

export interface InvoiceAuditEntry {
  id: number;
  created_at: string;
  user_id?: number | null;
  user_name?: string | null;
  action: string;
  meta?: Record<string, unknown> | null;
}

export interface Allowance {
  id: number;
  company_id: number;
  name: string;
  allowance_type: string;
  amount: number;
  in_payroll: boolean;
  in_invoice: boolean;
  created_at: string;
}

export interface GuardDocument {
  id: number;
  guard_id: number;
  document_type: string;
  file_path?: string;
  file_name?: string;
  expiry_date?: string;
  created_at: string;
}

export interface Attendance {
  id: number;
  assignment_id: number;
  guard_id: number;
  booked_at?: string;
  booked_off_at?: string;
  status?: string;
  note?: string | null;
  /** Hours agreed for payment on a cancelled-but-paid shift; null on every other status. */
  paid_hours?: number | null;
  /** Hours agreed with the client for billing on a cancelled-but-paid shift. */
  client_hours?: number | null;
  /** What happened on a cancelled shift; null on every other status. */
  cancel_reason?: string | null;
  updated_at?: string | null;
  updated_by_user_id?: number | null;
  updated_by_name?: string | null;
  created_at: string;
  guard_name?: string | null;
  site_id?: number | null;
  site_name?: string | null;
  shift_date?: string | null;
  shift_start?: string | null;
  shift_end?: string | null;
  has_overtime?: boolean;
  has_early_finish?: boolean;
  overtime_end?: string | null;
  early_finish_end?: string | null;
  late_minutes?: number | null;
  /** Booked off after the end, or never booked off once the shift was over. */
  late_book_off?: boolean;
  /** Minutes past the end; null when nobody booked off. */
  late_off_minutes?: number | null;
  scheduled_hours?: number | null;
  actual_hours?: number | null;
  location_name?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  /** gps, qr, office or unverified; null on records from before this was kept. */
  clock_in_method?: string | null;
  clock_out_method?: string | null;
  /** Metres from the site's pin. */
  clock_in_distance_m?: number | null;
  clock_out_distance_m?: number | null;
}

/** Where staff must be to clock in and out, at sites that have a location. */
export type GeofenceMode = 'onsite' | 'flexible_clock_out' | 'flexible';

export interface GeocodeResult {
  label: string;
  latitude: number;
  longitude: number;
}

export interface ClockQrShift {
  assignment_id: number;
  date: string;
  shift_start?: string | null;
  shift_end?: string | null;
  booked_at?: string | null;
  booked_off_at?: string | null;
}

export interface WhosInRow extends ClockQrShift {
  guard_id: number;
  guard_name: string;
  site_id?: number | null;
  site_name: string;
  state: 'clocked_in' | 'not_in' | 'upcoming' | 'clocked_out';
  /** Not in after the start, or still in after the end. */
  overdue: boolean;
  clock_in_method?: string | null;
  clock_out_method?: string | null;
  clock_in_distance_m?: number | null;
  clock_out_distance_m?: number | null;
}

export interface Payment {
  id: number;
  company_id: number;
  invoice_id?: number;
  /** The month the paid invoice's work belongs to (its 1st). */
  invoice_month?: string | null;
  amount: number;
  method: string;
  account_id?: number | null;
  memo?: string | null;
  paid_at: string;
  created_at: string;
  /** Null until someone marks the transaction as reviewed. */
  reviewed_at?: string | null;
  reviewed_by_user_id?: number | null;
  reviewed_by_name?: string | null;
  /** Sites on the linked invoice's lines. */
  site_names?: string[];
  client_name?: string | null;
}

export interface GuardRate {
  id: number;
  guard_id: number;
  hourly_rate: number;
  effective_from: string;
  created_at: string;
}

export interface SiteRate {
  id: number;
  site_id: number;
  shift_type: string;
  hourly_rate: number;
  created_at: string;
}

export interface DirectoryContractorList {
  id: string;
  name: string;
  type: 'main' | 'sub';
  is_active: boolean;
  contact_email?: string | null;
}

/** General details a contractor shares with clients and sites. */
export interface ContractorExtraFields {
  contact_person: string | null;
  mobile: string | null;
  website: string | null;
  reference: string | null;
  vat_number: string | null;
  company_number: string | null;
  billing_name: string | null;
  billing_address: string | null;
  billing_address_line_2: string | null;
  billing_town_city: string | null;
  billing_county: string | null;
  billing_postcode: string | null;
  billing_country: string | null;
  payment_terms_days: number | null;
  contract_start_date: string | null;
  contract_end_date: string | null;
  color: string | null;
  notes: string | null;
}

export interface DirectoryContractor extends Partial<ContractorExtraFields> {
  id: string;
  company_id: number;
  name: string;
  type: 'main' | 'sub';
  contact_email?: string | null;
  contact_phone?: string | null;
  address?: string | null;
  town_city?: string | null;
  postcode?: string | null;
  address_line_2?: string | null;
  county?: string | null;
  country?: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface DirectoryContractorAssignment {
  id: string;
  company_id: number;
  main_contractor_id: string;
  sub_contractor_id: string;
  site_id?: number | null;
  start_date?: string | null;
  end_date?: string | null;
  notes?: string | null;
  created_at: string;
  main_contractor: DirectoryContractorList;
  sub_contractor: DirectoryContractorList;
}

export interface Expense {
  id: number;
  company_id: number;
  expense_date: string;
  category: string;
  vendor_id?: number | null;
  vendor_name?: string | null;
  contractor_id?: string | null;
  contractor_name?: string | null;
  client_id?: number | null;
  client_name?: string | null;
  reference_number?: string | null;
  description?: string | null;
  amount_ex_vat: number;
  vat_amount: number;
  total_amount: number;
  vat_exempt?: boolean;
  payment_method?: string | null;
  payment_status: string;
  paid_on?: string | null;
  vendor_email?: string | null;
  has_document: boolean;
  created_at: string;
  updated_at?: string | null;
}

export interface Vendor {
  id: number;
  name: string;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  address_line_2?: string | null;
  town_city?: string | null;
  county?: string | null;
  postcode?: string | null;
  country?: string | null;
  notes?: string | null;
  status: string;
}

export interface FixedExpense {
  id: number;
  vendor_id?: number | null;
  category: string;
  description: string;
  amount: number;
  vat_rate: number;
  day_of_month: number;
  start_date?: string | null;
  end_date?: string | null;
  next_run?: string | null;
  status: string;
  account_code?: string | null;
}

export interface RecurringInvoice {
  id: number;
  client_id?: number | null;
  site_id?: number | null;
  frequency: string;
  day_of_month: number;
  start_date?: string | null;
  end_date?: string | null;
  next_run?: string | null;
  tax_rate: number;
  currency?: string;
  notes?: string | null;
  template_json?: string | null;
  /** Invoice month of each run: 0 = the month it is raised in, -1 = the month before. */
  billing_month_offset?: number;
  status: string;
  last_invoice_id?: number | null;
}

export interface Account {
  id: number;
  code: string;
  name: string;
  account_type: string;
  parent_id?: number | null;
  level: number;
  is_system?: boolean;
  status?: string;
}

export interface TrialBalanceRow {
  code: string;
  name: string;
  type: string;
  debit: number;
  credit: number;
}

export interface ProfitLossReport {
  income: number;
  expenses: number;
  net: number;
  date_from?: string | null;
  date_to?: string | null;
  rows: TrialBalanceRow[];
}

export interface BalanceSheetReport {
  assets: number;
  liabilities: number;
  equity: number;
  as_of?: string | null;
  rows: TrialBalanceRow[];
}

export interface CashFlowReport {
  inflows: number;
  outflows: number;
  net: number;
  date_from?: string | null;
  date_to?: string | null;
  rows: {
    date: string;
    reference?: string | null;
    memo?: string | null;
    direction: string;
    amount: number;
    source_type?: string | null;
  }[];
}

export interface GeneralLedgerRow {
  entry_id: number;
  date: string;
  reference?: string | null;
  memo?: string | null;
  source_type?: string | null;
  source_id?: number | null;
  account_id: number;
  account_code: string;
  account_name: string;
  debit: number;
  credit: number;
}

export interface AgingReport {
  as_of: string;
  buckets: Record<string, number>;
  total: number;
  rows: Record<string, string | number | null>[];
}

export interface ExpenseMeta {
  categories: string[];
  payment_methods: string[];
  payment_statuses: string[];
  vat_rate: number;
  max_document_bytes: number;
}

export interface ExpenseBreakdownItem {
  key: string;
  count: number;
  total_ex_vat: number;
  total_vat: number;
  total_inc_vat: number;
}

export interface ExpenseReport {
  period_start: string;
  period_end: string;
  group_by: string;
  totals: { total_ex_vat: number; total_vat: number; total_inc_vat: number };
  breakdown: ExpenseBreakdownItem[];
}

export interface VatReport {
  period_start: string;
  period_end: string;
  expense_vat_total: number;
  invoice_vat_total: number;
  issued_invoice_count?: number;
  net_vat_summary: number;
  total_vat_report: {
    collected_on_invoices: number;
    paid_on_expenses: number;
    net_payable_or_refundable: number;
  };
  expense_totals: { total_ex_vat: number; total_vat: number; total_inc_vat: number };
}

export interface ExpenseDashboard {
  period_start: string;
  period_end: string;
  total_expenses_ex_vat: number;
  total_expense_vat: number;
  total_invoice_vat: number;
  issued_invoice_count?: number;
  net_vat_payable: number;
  total_expenses_inc_vat: number;
  category_summary: { category: string; total_inc_vat: number; vat_amount: number; count: number }[];
  recent_expenses: Expense[];
  quarterly_vat: {
    quarter: string;
    start_date: string;
    end_date: string;
    expense_vat: number;
    invoice_vat: number;
    net_vat: number;
  }[];
}

export interface PatrolCheckpoint {
  id: number;
  company_id: number;
  site_id: number;
  route_id: number;
  code: string;
  name: string;
  floor?: string | null;
  description?: string | null;
  qr_token: string;
  qr_url: string;
  latitude: number;
  longitude: number;
  radius_m: number;
  sort_order: number;
  status: string;
  created_at: string;
}

export interface PatrolRoute {
  id: number;
  company_id: number;
  site_id: number;
  site_name?: string | null;
  name: string;
  frequency_minutes: number;
  start_time: string;
  end_time: string;
  reminder_minutes?: number;
  grace_minutes?: number;
  status: string;
  checkpoint_count: number;
  created_at: string;
  checkpoints?: PatrolCheckpoint[];
}

export interface PatrolOccurrence {
  id: number;
  company_id: number;
  site_id: number;
  site_name?: string | null;
  route_id: number;
  route_name?: string | null;
  checkpoint_id: number;
  checkpoint_name?: string | null;
  checkpoint_code?: string | null;
  guard_id: number;
  guard_name?: string | null;
  session_id?: number | null;
  assignment_id?: number | null;
  scheduled_at: string;
  status: string;
  reminder_sent_at?: string | null;
  completed_at?: string | null;
  late_minutes?: number | null;
  log_id?: number | null;
}

export interface PatrolDashboardKpis {
  total_scheduled: number;
  completed: number;
  on_time: number;
  late: number;
  missed: number;
  pending: number;
  average_lateness_minutes: number;
  completion_rate_pct: number;
  missed_by_site: { site_id: number; site_name?: string; missed: number; late: number; completed: number }[];
  missed_by_guard: { guard_id: number; guard_name?: string; missed: number; late: number; completed: number }[];
  late_by_site: { site_id: number; site_name?: string; missed: number; late: number; completed: number }[];
  late_by_guard: { guard_id: number; guard_name?: string; missed: number; late: number; completed: number }[];
}

export interface PatrolLog {
  id: number;
  company_id: number;
  guard_id: number;
  guard_name?: string | null;
  checkpoint_id: number;
  checkpoint_name?: string | null;
  checkpoint_code?: string | null;
  route_id: number;
  route_name?: string | null;
  session_id?: number | null;
  scan_time: string;
  latitude?: number | null;
  longitude?: number | null;
  distance_m?: number | null;
  status: string;
  notes?: string | null;
  photo_url?: string | null;
}

export interface PatrolComplianceRow {
  site_id: number;
  site_name: string;
  client_id?: number | null;
  client_name?: string | null;
  route_id: number;
  route_name: string;
  date: string;
  required_patrols: number;
  completed: number;
  missed: number;
  late: number;
  compliance_pct: number;
}

export interface PatrolToday {
  session?: { id: number; route_id: number; status: string } | null;
  route_id?: number | null;
  route_name?: string | null;
  site_name?: string | null;
  next_checkpoint?: PatrolCheckpoint | null;
  due_at?: string | null;
  recent_logs?: PatrolLog[];
}

export interface IncidentAttachment {
  id: number;
  file_path: string;
  mime_type?: string | null;
  url?: string | null;
  created_at: string;
}

export interface Task {
  id: number;
  company_id: number;
  title: string;
  description?: string | null;
  guard_id?: number | null;
  guard_name?: string | null;
  site_id?: number | null;
  site_name?: string | null;
  due_date?: string | null;
  priority: string;
  status: string;
  created_by_user_id: number;
  created_by_name?: string | null;
  completed_by_name?: string | null;
  completed_at?: string | null;
  is_overdue: boolean;
  created_at: string;
}

export interface TaskCounts {
  todo: number;
  in_progress: number;
  done: number;
  cancelled: number;
  overdue: number;
  total: number;
}

export interface OccurrenceEntry {
  id?: number;
  serial_no?: number | null;
  start_time?: string | null;
  finish_time?: string | null;
  occurrence?: string | null;
  action_taken?: string | null;
  informed_manager?: boolean;
  informed_company?: boolean;
  informed_client?: boolean;
  /** "HH:MM" each ticked party was told, in the user's own timezone. Null when unticked. */
  informed_manager_time?: string | null;
  informed_company_time?: string | null;
  informed_client_time?: string | null;
}

export interface OccurrenceSheet {
  id: number;
  company_id: number;
  client_id?: number | null;
  reference?: string | null;
  sheet_date: string;
  site_id?: number | null;
  site_name?: string | null;
  guard_id?: number | null;
  guard_name?: string | null;
  officer_names?: string | null;
  shift_start?: string | null;
  shift_end?: string | null;
  checked_by?: string | null;
  signature_name?: string | null;
  /** Staff member's drawn signature. */
  signature_data?: string | null;
  /** Reviewer's ("Checked By") drawn signature. */
  reviewer_signature_data?: string | null;
  /** Workflow: open (draft) → reported (submitted for the manager, still editable) → reviewed (manager signed, locked) → closed. */
  status: string;
  /** Bumps on every content change; the manager signs a specific revision. */
  revision?: number;
  submitted_at?: string | null;
  reviewed_at?: string | null;
  reviewed_by_user_id?: number | null;
  reviewed_by_name?: string | null;
  created_by_user_id: number;
  created_by_name?: string | null;
  entry_count: number;
  entries: OccurrenceEntry[];
  created_at: string;
}

/** An earlier state of an occurrence sheet (signature images are omitted). */
export interface OccurrenceRevision {
  id: number;
  revision: number;
  action: 'edited' | 'submitted' | 'reviewed' | string;
  user_id?: number | null;
  user_name?: string | null;
  created_at: string;
  snapshot: Record<string, unknown>;
}

export interface CatalogueOption { key: string; label: string }
export interface IncidentCatalogue { categories: CatalogueOption[]; services: CatalogueOption[] }

export interface IncidentMatrixRow {
  site_id: number | null;
  site_name: string;
  supplier: string;
  categories: Record<string, number>;
  services: Record<string, number>;
  total_incidents: number;
}

export interface IncidentMatrixReport {
  period_start: string | null;
  period_end: string | null;
  company_name: string;
  category_columns: CatalogueOption[];
  service_columns: CatalogueOption[];
  rows: IncidentMatrixRow[];
  totals: IncidentMatrixRow;
}

export interface AccidentAttachment {
  id: number;
  file_path: string;
  mime_type?: string | null;
  url?: string | null;
  created_at: string;
}

export interface AccidentReport {
  id: number;
  company_id: number;
  client_id?: number | null;
  site_id?: number | null;
  site_name?: string | null;
  guard_id?: number | null;
  guard_name?: string | null;
  created_by_user_id: number;
  created_by_name?: string | null;
  reference?: string | null;
  report_date: string;
  supervisor_name: string;
  sia_number?: string | null;
  accident_type?: string | null;
  accident_time?: string | null;
  accident_location?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  accuracy?: number | null;
  persons_involved?: string | null;
  police_informed: boolean;
  police_time_informed?: string | null;
  police_time_attended?: string | null;
  police_time_left?: string | null;
  fire_informed: boolean;
  fire_time_informed?: string | null;
  fire_time_attended?: string | null;
  fire_time_left?: string | null;
  ambulance_informed: boolean;
  ambulance_time_informed?: string | null;
  ambulance_time_attended?: string | null;
  ambulance_time_left?: string | null;
  comments?: string | null;
  action_taken?: string | null;
  checked_by?: string | null;
  signature_name?: string | null;
  /** Staff member's drawn signature (PNG data-URL). */
  signature_data?: string | null;
  /** Reviewer's ("Checked By") drawn signature (PNG data-URL). */
  reviewer_signature_data?: string | null;
  /** Stage one: when the staff member submitted the report to the manager. */
  submitted_at?: string | null;
  /** Stage two: when the manager signed it off (content is locked from then on). */
  reviewed_at?: string | null;
  reviewed_by_user_id?: number | null;
  reviewed_by_name?: string | null;
  status: string;
  created_at: string;
  attachments?: AccidentAttachment[];
}

export interface Incident {
  id: number;
  company_id: number;
  client_id?: number | null;
  client_name?: string | null;
  site_id?: number | null;
  site_name?: string | null;
  reported_by_user_id: number;
  reported_by_name?: string | null;
  guard_id?: number | null;
  notes: string;
  category?: string;
  category_label?: string | null;
  police_called?: boolean;
  ambulance_called?: boolean;
  fire_brigade_called?: boolean;
  police_time_informed?: string | null;
  ambulance_time_informed?: string | null;
  fire_brigade_time_informed?: string | null;
  action_taken?: string | null;
  checked_by?: string | null;
  signature_name?: string | null;
  /** Staff member's drawn signature (PNG data-URL). */
  signature_data?: string | null;
  /** Reviewer's ("Checked By") drawn signature (PNG data-URL). */
  reviewer_signature_data?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  accuracy?: number | null;
  occurred_at: string;
  /** Stage one: when the staff member submitted the report to the manager. */
  submitted_at?: string | null;
  /** Stage two: when the manager signed it off (content is locked from then on). */
  reviewed_at?: string | null;
  reviewed_by_user_id?: number | null;
  reviewed_by_name?: string | null;
  status: string;
  created_at: string;
  attachments?: IncidentAttachment[];
}

export interface IncidentSummaryRow {
  status: string;
  count: number;
  site_id?: number | null;
  site_name?: string | null;
}

// --- Lone worker / check calls ---

export interface LoneWorkerContact {
  id?: number;
  policy_id?: number;
  level: number;
  user_id?: number | null;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
}

export interface LoneWorkerPolicy {
  id: number;
  company_id: number;
  site_id?: number | null;
  site_name?: string | null;
  name: string;
  check_in_minutes: number;
  reminder_minutes: number;
  grace_minutes: number;
  escalation_interval_minutes: number;
  require_location: boolean;
  status: string;
  contacts: LoneWorkerContact[];
}

/** A live (or finished) spell of lone working. `display_status` is the label to show. */
export interface LoneWorkerSession {
  id: number;
  company_id: number;
  guard_id: number;
  guard_name?: string | null;
  site_id?: number | null;
  site_name?: string | null;
  policy_id?: number | null;
  location_note?: string | null;
  check_in_minutes: number;
  reminder_minutes: number;
  grace_minutes: number;
  started_at?: string | null;
  expected_end_at?: string | null;
  ended_at?: string | null;
  last_check_in_at?: string | null;
  status: string;
  source?: string | null;
  display_status: string;
  next_check_due_at?: string | null;
  seconds_to_next_check?: number | null;
  open_incident_id?: number | null;
  open_incident_kind?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

export interface LoneWorkerIncident {
  id: number;
  company_id: number;
  session_id?: number | null;
  check_id?: number | null;
  guard_id?: number | null;
  guard_name?: string | null;
  site_id?: number | null;
  site_name?: string | null;
  guard_phone?: string | null;
  kind: string;
  status: string;
  escalation_level: number;
  opened_at?: string | null;
  acknowledged_at?: string | null;
  acknowledged_by?: string | null;
  resolved_at?: string | null;
  resolved_by?: string | null;
  resolution?: string | null;
  notes?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  display_status: string;
}

/** One immutable entry in the lone worker audit trail. */
export interface LoneWorkerEvent {
  id: number;
  session_id?: number | null;
  incident_id?: number | null;
  guard_id?: number | null;
  guard: string;
  site: string;
  event_type: string;
  event_label: string;
  message: string;
  escalation_level?: number | null;
  channel?: string | null;
  recipient?: string | null;
  user: string;
  source: string;
  event_date: string;
  event_time: string;
  created_at: string;
}

/**
 * The filter set Invoices, Payroll and Rota share.
 *
 * `client_id` covers every site assigned to that client, so a client with ten sites is
 * one pick rather than ten. Contractor ids are the directory's UUIDs. All six combine
 * with AND; leave a field out to mean "all".
 */
export interface WorkFilterParams {
  client_id?: number;
  site_id?: number;
  contractor_id?: string;
  sub_contractor_id?: string;
  guard_id?: number;
  job_title?: string;
}


/** Which slice of a soft-deletable list to read. Omit for the live records. */
export type RecordView = 'active' | 'archived' | 'all';

/** What a permanent delete would actually do, read before the confirmation is offered. */
export interface DeleteImpact {
  id: number;
  name: string;
  archived: boolean;
  /** Things that would be destroyed along with the record. */
  records: { label: string; count: number; /** One line each; capped, so may be fewer than count. */ items?: string[] }[];
  /** Things that refuse the delete outright. Archiving is the way forward instead. */
  blockers: string[];
}

// --- HR module -------------------------------------------------------------------

export interface Team {
  id: number;
  company_id: number;
  name: string;
  description?: string | null;
  member_count: number;
  member_ids: number[];
  created_at?: string;
}

/** A team as it appears against an employee. */
export interface TeamRef {
  id: number;
  name: string;
}

export type AbsenceKind = 'annual_leave' | 'sickness' | 'lateness' | 'other' | 'toil';
export type AbsenceStatus = 'pending' | 'approved' | 'declined';

export interface AbsenceRecord {
  id: number;
  company_id: number;
  guard_id: number;
  kind: AbsenceKind;
  start_date: string;
  end_date: string;
  start_time?: string | null;
  end_time?: string | null;
  hours: number;
  status: AbsenceStatus;
  reason?: string | null;
  notes?: string | null;
  created_at?: string;
  guard_name?: string | null;
}

export interface AbsenceKindSummary {
  kind: AbsenceKind;
  /** Null where the kind has no entitlement to measure against. */
  entitlement_hours?: number | null;
  taken_hours: number;
  remaining_hours?: number | null;
  pending_hours: number;
  logged: number;
  pending_count: number;
}

export interface AbsenceSummary {
  guard_id: number;
  guard_name: string;
  period_start: string;
  period_end: string;
  annual_leave: AbsenceKindSummary;
  sickness: AbsenceKindSummary;
  lateness: AbsenceKindSummary;
  other: AbsenceKindSummary;
}

export interface EmergencyContact {
  id: number;
  guard_id: number;
  first_name: string;
  last_name?: string | null;
  relationship_to_employee?: string | null;
  mobile_phone?: string | null;
  home_phone?: string | null;
  work_phone?: string | null;
  email?: string | null;
  address_line_1?: string | null;
  address_line_2?: string | null;
  address_line_3?: string | null;
  town_city?: string | null;
  county?: string | null;
  postcode?: string | null;
  country?: string | null;
  is_primary: boolean;
  created_at?: string;
}

/** One employee as the Employee Hub shows them, in either view. */
export interface EmployeeHubRow {
  id: number;
  staff_id?: string | null;
  full_name: string;
  job_title?: string | null;
  email?: string | null;
  phone?: string | null;
  photo_url?: string | null;
  teams: TeamRef[];
  terminated: boolean;
  termination_date?: string | null;
  /** Whether this person has a portal login yet. */
  registered: boolean;
  archived: boolean;
}

/** Team id 0 is the "No team" bucket. */
export interface EmployeeHubGroup {
  team_id: number;
  team_name: string;
  employees: EmployeeHubRow[];
}

export interface EmployeeHub {
  total: number;
  scope_total?: number;
  not_registered: number;
  terminated_count: number;
  groups: EmployeeHubGroup[];
  employees: EmployeeHubRow[];
}

export interface DocumentDetail {
  id: number;
  guard_id: number;
  guard_name?: string | null;
  document_type: string;
  file_name?: string | null;
  folder?: string | null;
  /** Short label for the Information panel — "Word", "Pdf", "Image". */
  file_type: string;
  mime_type: string;
  file_size?: number | null;
  /** False means the page shows "Preview unavailable for this file type". */
  previewable: boolean;
  expiry_date?: string | null;
  follow_up_date?: string | null;
  visible_to_employee: boolean;
  requires_acceptance: boolean;
  uploaded_by?: string | null;
  created_at?: string;
}

export interface DocumentReceipt {
  user_id: number;
  name?: string | null;
  email?: string | null;
  read_at?: string | null;
  accepted_at?: string | null;
}

export interface RecycleBinItem {
  resource: string;
  resource_label: string;
  id: string;
  title: string;
  subtitle: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
}

export interface RecycleBinResource {
  key: string;
  label: string;
  plural: string;
  can_restore: boolean;
  can_purge: boolean;
}

export interface RecycleBinResponse {
  items: RecycleBinItem[];
  counts: Record<string, number>;
  total: number;
  resources: RecycleBinResource[];
}

/** A receipt drawn from the payments recorded on an invoice (not stored on its own). */
export interface InvoiceReceiptRow {
  invoice_id: number;
  reference: string;
  customer_name: string | null;
  customer_email: string | null;
  paid_on: string | null;
  amount: number;
  currency: string;
  balance: number;
  payments: number;
  status: 'paid' | 'part_paid';
  /** When the receipt was last emailed; null once a newer payment makes that copy out of date. */
  sent_at: string | null;
}

/** A custom receipt line, shaped like an invoice line. */
export interface CustomReceiptItem {
  description: string;
  /** Line total: hours × rate when both are given, otherwise typed. */
  amount: number;
  service_detail?: string | null;
  date?: string | null;
  start?: string | null;
  end?: string | null;
  break_minutes?: number | null;
  quantity?: number | null;
  hours?: number | null;
  rate?: number | null;
}

/** A receipt typed in by hand, for money taken without an invoice in the app. */
export interface CustomReceipt {
  id: number;
  reference: string;
  receipt_number: number;
  /** The typed number, '' when it uses the automatic RCPT-0001 style. */
  custom_number: string;
  client_id: number | null;
  customer_name: string;
  customer_email: string | null;
  address: string | null;
  address_line_2: string | null;
  town_city: string | null;
  county: string | null;
  postcode: string | null;
  country: string | null;
  paid_on: string;
  payment_method: string | null;
  currency: string;
  items: CustomReceiptItem[];
  /** Sum of the lines, before VAT. */
  subtotal: number;
  /** VAT as a percentage (20 = 20%). */
  tax_rate: number;
  tax_amount: number;
  /** Total including VAT. */
  amount: number;
  /** What the list shows: overdue is an unpaid receipt past its due date. */
  status: CustomReceiptStatus | 'overdue';
  /** What was saved, for the form. */
  saved_status: CustomReceiptStatus;
  /** Received so far. */
  amount_paid: number;
  /** Still to pay. */
  balance: number;
  due_date: string | null;
  reminder_sent_at: string | null;
  /** "co:<id>", "cl:<id>" or "" (company default), as on invoices. */
  bank_account: string;
  /** The account details printed on the receipt. */
  bank: Partial<Record<'label' | 'account_name' | 'bank_name' | 'sort_code' | 'account_number' | 'iban' | 'swift_code', string>> | null;
  notes: string | null;
  sent_at: string | null;
  created_at: string | null;
}

export type CustomReceiptStatus = 'paid' | 'part_paid' | 'pending';

export type CustomReceiptInput = Omit<
  CustomReceipt,
  | 'id'
  | 'reference'
  | 'receipt_number'
  | 'subtotal'
  | 'tax_amount'
  | 'amount'
  | 'status'
  | 'saved_status'
  | 'amount_paid'
  | 'balance'
  | 'reminder_sent_at'
  | 'bank'
  | 'sent_at'
  | 'created_at'
  | 'custom_number'
> & {
  /** Typed number; blank for the next automatic one. */
  receipt_number: string | null;
  status: CustomReceiptStatus;
  amount_paid: number | null;
};

// --- Holidays (company-wide leave planner) -------------------------------------------

export type HolidayUnit = 'days' | 'hours';

export interface HolidayStaffRow {
  guard_id: number;
  name: string;
  job_title?: string | null;
  unit: HolidayUnit;
  hours_per_day: number;
  year_start: string;
  year_end: string;
  entitlement_hours: number;
  /** Equal to entitlement unless accrual is on. */
  accrued_hours: number;
  /** Approved leave in the leave year: taken + booked. */
  used_hours: number;
  taken_hours: number;
  booked_hours: number;
  pending_hours: number;
  remaining_hours: number;
  toil_earned_hours: number;
  toil_taken_hours: number;
  toil_balance_hours: number;
}

export interface LeaveConflict {
  embargo_id: number;
  name: string;
  start_date: string;
  end_date: string;
  message: string;
}

export interface HolidayRequest {
  id: number;
  guard_id: number;
  guard_name?: string | null;
  kind: 'annual_leave' | 'toil';
  start_date: string;
  end_date: string;
  hours: number;
  days?: number | null;
  unit: HolidayUnit;
  notes?: string | null;
  conflicts: LeaveConflict[];
}

export interface HolidayOverview {
  on: string;
  accrual_enabled: boolean;
  staff: HolidayStaffRow[];
  pending: HolidayRequest[];
}

export interface LeaveEmbargo {
  id: number;
  name: string;
  start_date: string;
  end_date: string;
  /** null = no leave at all. */
  max_off: number | null;
  notes?: string | null;
}

export type LeaveEmbargoInput = Omit<LeaveEmbargo, 'id'>;

export interface HolidayCalendarAbsence {
  id: number;
  guard_id: number;
  guard_name?: string | null;
  kind: AbsenceKind;
  status: AbsenceStatus;
  start_date: string;
  end_date: string;
  hours: number;
}

export interface HolidayCalendar {
  start_date: string;
  end_date: string;
  absences: HolidayCalendarAbsence[];
  embargoes: LeaveEmbargo[];
}

export interface ToilEntry {
  id: number;
  guard_id: number;
  guard_name?: string | null;
  earned_on: string;
  hours: number;
  reason?: string | null;
  created_at?: string | null;
}

export interface HolidayBookInput {
  guard_id: number;
  kind: 'annual_leave' | 'toil';
  start_date: string;
  end_date?: string;
  hours?: number;
  status?: 'approved' | 'pending';
  notes?: string;
  override?: boolean;
}

/** One proposed shift from an AI Rota request. Saved nowhere until added to the rota. */
export type RotaAiRow = {
  key: string;
  /** Which line / sentence of the request it came from (0-based). */
  instruction: number;
  source: string;
  typed_name: string;
  /** "An unallocated shift": goes on the Open shifts row, with nobody on it. */
  vacant?: boolean;
  guard_id: number | null;
  guard_name: string | null;
  /** Close matches to pick from when the name fits more than one person, or none. */
  guard_options: { id: number; name: string }[];
  typed_site: string;
  site_id: number | null;
  site_name: string | null;
  site_color: string | null;
  site_options: { id: number; name: string }[];
  date: string;
  shift_start: string | null;
  shift_end: string | null;
  /** Problems that stop it being added as it stands. */
  issues: string[];
  /** Work this person already has published on another rota at that time. */
  clashes: string[];
};

export type RotaAiParseResult = {
  rows: RotaAiRow[];
  /** Lines that could not be read, and why. */
  notes: string[];
  /** This rota's first and last day. */
  rota_days: string[];
};
