import type { User, Guard, JobTitle, Site, Assignment, Rota, RotaDetail, RotaSummary, RotaPlanListItem, RotaPlanDetail, RotaPlanPublishResult, UpcomingBooking, UpcomingBookingImportResult, OvertimeRequest, OvertimeRequestCounts, UpcomingBookingInput, RotaAiParseResult, OpenShift, LoginResponse, Client, MainContractor, SubContractor, DashboardOverview, ComplianceAlert, ContractExpiryAlert, ClientContractRenewal, PortalLogin, Payroll, PayrollPreview, Invoice, Allowance, GuardDocument, Attendance, Payment, GuardRate, SiteRate, Role, CompanyUser, PermissionMatrix, SpecialDay, DirectoryContractor, DirectoryContractorList, DirectoryContractorAssignment, SignupResponse, VerifyEmailResult, SubscriptionReceipt, ReceiptPublic, AdminUserDetail, AdminUserListItem, AdminPayment, PlanTier, Expense, ExpenseMeta, ExpenseDashboard, ExpenseReport, VatReport, WorkFilterParams, MfaStatus, MfaSetupResponse, MfaConfirmResponse, ApiUsageSummary, PaymentRefund, RefundPolicy, RefundPreview, NotificationTemplate, NotificationLogItem, RetentionPolicy, PasswordPolicy, MaintenanceConfig, SuspiciousEvent, PlatformRoleAssignment, AdminReportsTimeseries, AbsenceKind, AbsenceRecord, AbsenceSummary, DeleteImpact, DocumentDetail, DocumentReceipt, EmergencyContact, EmployeeHub, RecordView, Team, SubscriptionInvoice, BillingReceipt } from './types';
import { storageGet, storageRemove } from '@/lib/safe-storage';
import { loginPathForSession } from '@/lib/auth-routes';
import { consumeTurnstileHeader } from '@/lib/turnstile';
import { deviceTimeZone } from '@/lib/timezone';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

class ApiError extends Error {
  status: number;
  detail?: unknown;
  retryAfterSeconds?: number;
  code?: string;

  constructor(status: number, message: string, detail?: unknown, retryAfterSeconds?: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
    this.retryAfterSeconds = retryAfterSeconds;
    if (detail && typeof detail === 'object' && detail !== null && 'code' in detail) {
      this.code = String((detail as { code?: string }).code || '');
    }
  }
}

function detailMessage(d: unknown): string {
  if (Array.isArray(d)) {
    // FastAPI validation errors: name the field so the user knows what to fix.
    return (
      d
        .map((x: { msg?: string; loc?: unknown[] }) => {
          if (!x?.msg) return '';
          const msg = x.msg.replace(/^Value error,\s*/i, '');
          const field = Array.isArray(x.loc)
            ? x.loc.filter((p) => typeof p === 'string' && !['body', 'query', 'path'].includes(p)).pop()
            : undefined;
          if (typeof field !== 'string') return msg;
          const label = field.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
          return `${label}: ${msg}`;
        })
        .filter(Boolean)
        .join('; ') || 'Request failed'
    );
  }
  if (typeof d === 'string') return d;
  if (d && typeof d === 'object') {
    const obj = d as { message?: unknown; detail?: unknown; msg?: unknown };
    if (typeof obj.message === 'string' && obj.message.trim()) return obj.message;
    if (typeof obj.msg === 'string' && obj.msg.trim()) return obj.msg;
    if (obj.detail !== undefined) return detailMessage(obj.detail);
  }
  return 'Request failed';
}

function gatewayUnavailableMessage(status: number): string {
  if (status === 502 || status === 503 || status === 504) {
    return 'The API server is temporarily unavailable. Please try again in a moment.';
  }
  if (status >= 500) {
    return `Something went wrong on our side (error ${status}). Please try again in a moment.`;
  }
  return `The request couldn't be completed (error ${status}). Please check the details and try again.`;
}

async function readErrorDetail(response: Response): Promise<unknown> {
  const ct = (response.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('application/json')) {
    const body = await response.json().catch(() => null);
    if (body && typeof body === 'object' && 'detail' in body) return (body as { detail: unknown }).detail;
    return body;
  }
  const text = (await response.text().catch(() => '')).trim();
  if (!text || /^error code:\s*\d+$/i.test(text) || text.startsWith('<!')) {
    return gatewayUnavailableMessage(response.status);
  }
  return text.slice(0, 300);
}

async function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  try {
    // Every call carries the device's own timezone so the server never has to assume one.
    const headers = new Headers(init?.headers);
    if (!headers.has('X-Timezone')) headers.set('X-Timezone', deviceTimeZone());
    return await fetch(input, { ...init, headers });
  } catch {
    throw new ApiError(
      0,
      'Cannot reach the API server. Check your connection, or wait a moment and try again.',
    );
  }
}

async function request<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const raw = typeof window !== 'undefined' ? storageGet('token') : null;
  const token = raw ? raw.trim() : null;

  const response = await apiFetch(`${API_URL}${endpoint}`, {
    ...options,
    headers: {
      // The browser sets its own multipart header for a form with files.
      ...(options?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      // Tags the caller in the shift history audit trail; the mobile app sends 'mobile'.
      'X-Client-App': 'web',
      ...(token && { Authorization: `Bearer ${token}` }),
      ...options?.headers,
    },
  });

  if (response.status === 401) {
    const d = await readErrorDetail(response);
    const msg = typeof d === 'string' ? d : 'Unauthorized';
    if (token && typeof window !== 'undefined') {
      storageRemove('token');
      window.location.href = loginPathForSession();
    }
    throw new ApiError(401, msg, d);
  }

  if (!response.ok) {
    const d = await readErrorDetail(response);
    if (
      response.status === 402 &&
      d &&
      typeof d === 'object' &&
      ((d as { code?: string }).code === 'payment_pending' ||
        (d as { code?: string }).code === 'subscription_required')
    ) {
      const obj = d as { restriction?: string; message?: string; code?: string };
      throw new ApiError(
        402,
        String(obj.restriction || obj.message || JSON.stringify(d)),
        d
      );
    }
    const retryHeader = response.headers.get('Retry-After');
    const retryFromDetail =
      d && typeof d === 'object' && d !== null && 'retry_after_seconds' in d
        ? Number((d as { retry_after_seconds?: number }).retry_after_seconds)
        : undefined;
    const retryAfterSeconds =
      Number.isFinite(retryFromDetail) && (retryFromDetail as number) > 0
        ? (retryFromDetail as number)
        : retryHeader
          ? parseInt(retryHeader, 10)
          : undefined;
    // Prefer structured API error messages (e.g. SMTP test failures) over the
    // generic gateway copy — proxies sometimes remap SMTP 5xx to HTML 502 pages,
    // but when JSON detail is present we must surface it.
    const structured = detailMessage(d);
    const message =
      typeof d === 'string' && d.trim()
        ? d
        : structured !== 'Request failed'
          ? structured
          : gatewayUnavailableMessage(response.status);
    throw new ApiError(response.status, message, d, retryAfterSeconds);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return response.json();
}

async function requestBlob(
  endpoint: string,
  options?: { method?: string; body?: string }
): Promise<Blob> {
  const raw = typeof window !== 'undefined' ? storageGet('token') : null;
  const token = raw ? raw.trim() : null;
  const response = await apiFetch(`${API_URL}${endpoint}`, {
    method: options?.method || 'GET',
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(options?.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options?.body,
  });
  if (response.status === 401) {
    const d = await readErrorDetail(response);
    const msg = typeof d === 'string' ? d : 'Unauthorized';
    if (token && typeof window !== 'undefined') {
      storageRemove('token');
      window.location.href = loginPathForSession();
    }
    throw new ApiError(401, msg);
  }
  if (!response.ok) {
    const d = await readErrorDetail(response);
    const msg =
      typeof d === 'string'
        ? d
        : detailMessage(d) !== 'Request failed'
          ? detailMessage(d)
          : gatewayUnavailableMessage(response.status);
    throw new ApiError(response.status, msg);
  }
  return response.blob();
}

function sanitizeInput(input: string): string {
  return input.trim().replace(/[<>]/g, '');
}

/**
 * Writes the shared Client / Site / Contractor / Sub-contractor / Staff / Job title
 * filters onto a query string. Every endpoint behind Invoices, Payroll and Rota reads
 * the same six names, so they are serialised in one place.
 *
 * Blank values are left off entirely — an empty `client_id=` would be a filter the
 * server has to guess at, while an absent one plainly means "all".
 */
function appendWorkFilters(q: URLSearchParams, params?: WorkFilterParams): URLSearchParams {
  if (!params) return q;
  if (params.client_id) q.append('client_id', String(params.client_id));
  if (params.site_id) q.append('site_id', String(params.site_id));
  if (params.contractor_id) q.append('contractor_id', String(params.contractor_id));
  if (params.sub_contractor_id) q.append('sub_contractor_id', String(params.sub_contractor_id));
  if (params.guard_id) q.append('guard_id', String(params.guard_id));
  if (params.job_title) q.append('job_title', params.job_title);
  return q;
}

export type StatementParams = {
  client_id?: number;
  site_id?: number;
  date_from: string;
  date_to: string;
  statement_type?: 'all' | 'outstanding';
};

function statementQuery(params: StatementParams): string {
  const q = new URLSearchParams({ date_from: params.date_from, date_to: params.date_to });
  if (params.client_id) q.append('client_id', String(params.client_id));
  if (params.site_id) q.append('site_id', String(params.site_id));
  if (params.statement_type) q.append('statement_type', params.statement_type);
  return q.toString();
}

export const api = {
  auth: {
    signup: (data: {
      email: string;
      password: string;
      full_name: string;
      company_name: string;
      subscription_tier?: string;
      start_trial?: boolean;
      billing_cycle?: 'monthly' | 'yearly';
    }): Promise<SignupResponse> => {
      const sanitized = {
        email: sanitizeInput(data.email),
        password: data.password,
        full_name: sanitizeInput(data.full_name),
        company_name: sanitizeInput(data.company_name),
        ...(data.subscription_tier && { subscription_tier: sanitizeInput(data.subscription_tier) }),
        ...(data.start_trial !== undefined && { start_trial: data.start_trial }),
        ...(data.billing_cycle && { billing_cycle: data.billing_cycle }),
      };
      return request<SignupResponse>('/auth/signup', {
        method: 'POST',
        headers: consumeTurnstileHeader(),
        body: JSON.stringify(sanitized),
      });
    },
    login: (data: {
      company_id?: string;
      email: string;
      password: string;
      remember_me?: boolean;
    }): Promise<LoginResponse> => {
      const company = sanitizeInput(data.company_id || '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '');
      const sanitized: Record<string, unknown> = {
        email: sanitizeInput(data.email),
        password: data.password,
        remember_me: data.remember_me ?? true,
      };
      if (company) sanitized.company_id = company;
      return request<LoginResponse>('/auth/login', {
        method: 'POST',
        headers: consumeTurnstileHeader(),
        body: JSON.stringify(sanitized),
      });
    },
    completeOAuthSignup: (data: {
      signup_token: string;
      company_name: string;
      subscription_tier?: string;
      start_trial: boolean;
      billing_cycle: 'monthly' | 'yearly';
      phone: string;
      workforce_size: string;
      postcode: string;
    }): Promise<SignupResponse> =>
      request<SignupResponse>('/auth/oauth/complete-signup', {
        method: 'POST',
        body: JSON.stringify({
          ...data,
          company_name: sanitizeInput(data.company_name),
          phone: sanitizeInput(data.phone),
          postcode: sanitizeInput(data.postcode),
        }),
      }),
    oauthProviders: (): Promise<{ providers: { provider: string; enabled: boolean }[] }> =>
      request<{ providers: { provider: string; enabled: boolean }[] }>('/auth/oauth/providers'),
    oauthStartUrl: (
      provider: string,
      rememberMe = true,
      companyId = '',
      plan?: { tier: string; cycle: 'monthly' | 'yearly'; trial: boolean }
    ) => {
      const q = new URLSearchParams({
        remember_me: rememberMe ? 'true' : 'false',
        company_id: companyId.trim(),
      });
      if (plan) {
        q.set('tier', plan.tier);
        q.set('cycle', plan.cycle);
        q.set('trial', plan.trial ? 'true' : 'false');
      }
      return `${API_URL}/auth/oauth/${encodeURIComponent(provider)}/start?${q.toString()}`;
    },
    checkEmail: (
      email: string,
      exclude_user_id?: number
    ): Promise<{ available: boolean; message?: string | null }> =>
      request<{ available: boolean; message?: string | null }>('/auth/check-email', {
        method: 'POST',
        body: JSON.stringify({
          email,
          ...(exclude_user_id != null ? { exclude_user_id } : {}),
        }),
      }),
    me: async (): Promise<User> => {
      const user = await request<User>('/auth/me');
      // Keep the saved account zone equal to the device's, so notifications and background
      // jobs (which have no request) are computed in the zone the person is actually in.
      const zone = deviceTimeZone();
      if (user && user.timezone !== zone) {
        request<User>('/auth/me/timezone', { method: 'PATCH', body: JSON.stringify({ timezone: zone }) })
          .then((saved) => {
            user.timezone = saved.timezone;
            user.company_timezone = saved.company_timezone;
          })
          .catch(() => undefined);
      }
      return user;
    },
    switchCompany: (company_id: number): Promise<User> =>
      request<User>('/auth/switch-company', {
        method: 'POST',
        body: JSON.stringify({ company_id }),
      }),
    updateProfile: (full_name: string): Promise<User> =>
      request<User>('/auth/me/profile', {
        method: 'PATCH',
        body: JSON.stringify({ full_name: sanitizeInput(full_name) }),
      }),
    changePassword: (current_password: string, new_password: string): Promise<{ message: string }> =>
      request<{ message: string }>('/auth/me/password', {
        method: 'POST',
        body: JSON.stringify({ current_password, new_password }),
      }),
    updateTheme: (theme: 'light' | 'dark' | 'system'): Promise<User> =>
      request<User>('/auth/me/theme', {
        method: 'PATCH',
        body: JSON.stringify({ theme }),
      }),
    updateNotificationSound: (muted: boolean): Promise<User> =>
      request<User>('/auth/me/notification-sound', {
        method: 'PATCH',
        body: JSON.stringify({ muted }),
      }),
    logout: (): Promise<{ message: string }> =>
      request<{ message: string }>('/auth/logout', { method: 'POST' }),
    logoutAll: (): Promise<{ message: string }> =>
      request<{ message: string }>('/auth/logout-all', { method: 'POST' }),
    forgotPassword: (email: string): Promise<{ message: string }> =>
      request<{ message: string }>('/auth/forgot-password', {
        method: 'POST',
        headers: consumeTurnstileHeader(),
        body: JSON.stringify({ email: sanitizeInput(email) }),
      }),
    resetPassword: (token: string, new_password: string): Promise<{ message: string }> =>
      request<{ message: string }>('/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token, new_password }),
      }),
    verifyEmail: (token: string): Promise<VerifyEmailResult> =>
      request<VerifyEmailResult>('/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify({ token }),
      }),
    resendVerification: (email: string): Promise<{ message: string; retry_after_seconds: number }> =>
      request<{ message: string; retry_after_seconds: number }>('/auth/resend-verification', {
        method: 'POST',
        body: JSON.stringify({ email: sanitizeInput(email) }),
      }),
    verifyMfa: (mfa_token: string, code: string): Promise<LoginResponse> =>
      request<LoginResponse>('/auth/mfa/verify', {
        method: 'POST',
        body: JSON.stringify({ mfa_token, code }),
      }),
    mfaSetup: (): Promise<MfaSetupResponse> =>
      request<MfaSetupResponse>('/auth/mfa/setup', { method: 'POST' }),
    mfaConfirm: (code: string): Promise<MfaConfirmResponse> =>
      request<MfaConfirmResponse>('/auth/mfa/confirm', {
        method: 'POST',
        body: JSON.stringify({ code }),
      }),
    mfaDisable: (code: string): Promise<{ enabled: boolean }> =>
      request<{ enabled: boolean }>('/auth/mfa/disable', {
        method: 'POST',
        body: JSON.stringify({ code }),
      }),
    mfaStatus: (): Promise<MfaStatus> => request<MfaStatus>('/auth/mfa/status'),
  },
  /** The company's job title pick-list, managed on Staff → Job titles. */
  jobTitles: {
    list: (): Promise<JobTitle[]> => request<JobTitle[]>('/job-titles'),
    create: (name: string): Promise<JobTitle> =>
      request<JobTitle>('/job-titles', { method: 'POST', body: JSON.stringify({ name: sanitizeInput(name) }) }),
    update: (id: number, name: string): Promise<JobTitle> =>
      request<JobTitle>(`/job-titles/${id}`, { method: 'PUT', body: JSON.stringify({ name: sanitizeInput(name) }) }),
    delete: (id: number): Promise<void> => request<void>(`/job-titles/${id}`, { method: 'DELETE' }),
  },
  guards: {
    list: (params?: { area?: string; postcode?: string; nearby?: string; view?: RecordView }): Promise<Guard[]> => {
      const q = new URLSearchParams();
      if (params?.area) q.append('area', params.area);
      if (params?.postcode) q.append('postcode', params.postcode);
      if (params?.nearby) q.append('nearby', params.nearby);
      if (params?.view && params.view !== 'active') q.append('view', params.view);
      const qs = q.toString();
      return request<Guard[]>(`/guards${qs ? `?${qs}` : ''}`);
    },
    get: (id: number): Promise<Guard> => request<Guard>(`/guards/${id}`),
    /** Email / mobile already used by another staff member of the company. */
    checkDuplicate: (data: { email?: string; phone?: string; exclude_id?: number }) => {
      const q = new URLSearchParams();
      if (data.email) q.append('email', data.email);
      if (data.phone) q.append('phone', data.phone);
      if (data.exclude_id != null) q.append('exclude_id', String(data.exclude_id));
      return request<{ field: 'email' | 'phone'; message: string }[]>(`/guards/check-duplicate?${q.toString()}`);
    },
    /** Staff with only a name, for AI Rota; returns the existing person if already in Staff. */
    createByName: (full_name: string): Promise<Guard> =>
      request<Guard>('/guards/by-name', { method: 'POST', body: JSON.stringify({ full_name }) }),
    create: (data: Omit<Guard, 'id' | 'company_id' | 'created_at'>): Promise<Guard> => {
      const sanitized = Object.fromEntries(
        Object.entries(data).map(([k, v]) => [k, typeof v === 'string' ? sanitizeInput(v) : v])
      );
      return request<Guard>('/guards', { method: 'POST', body: JSON.stringify(sanitized) });
    },
    update: (id: number, data: Partial<Omit<Guard, 'id' | 'company_id' | 'created_at'>>): Promise<Guard> => {
      const sanitized = Object.fromEntries(
        Object.entries(data).map(([k, v]) => [k, typeof v === 'string' ? sanitizeInput(v) : v])
      );
      return request<Guard>(`/guards/${id}`, { method: 'PUT', body: JSON.stringify(sanitized) });
    },
    /** Archives by default; `permanent` destroys the record and everything cascading from it. */
    delete: (id: number, opts?: { permanent?: boolean }): Promise<void> =>
      request<void>(`/guards/${id}${opts?.permanent ? '?permanent=true' : ''}`, { method: 'DELETE' }),
    restore: (id: number): Promise<Guard> => request<Guard>(`/guards/${id}/restore`, { method: 'POST' }),
    /** Everyone in the Employee Hub, grouped by team and flat, from one call. */
    hub: (params?: {
      search?: string;
      team_id?: number;
      status?: string;
      sort?: string;
      include_terminated?: boolean;
      view?: RecordView;
    } & WorkFilterParams): Promise<EmployeeHub> => {
      const q = appendWorkFilters(new URLSearchParams(), params);
      if (params?.search) q.append('search', params.search);
      if (params?.team_id != null) q.append('team_id', String(params.team_id));
      if (params?.status && params.status !== 'all') q.append('status', params.status);
      if (params?.sort) q.append('sort', params.sort);
      if (params?.include_terminated) q.append('include_terminated', 'true');
      if (params?.view && params.view !== 'active') q.append('view', params.view);
      const qs = q.toString();
      return request<EmployeeHub>(`/guards/hub${qs ? `?${qs}` : ''}`);
    },
    teams: (id: number): Promise<number[]> => request<number[]>(`/guards/${id}/teams`),
    setTeams: (id: number, teamIds: number[]): Promise<number[]> =>
      request<number[]>(`/guards/${id}/teams`, { method: 'PUT', body: JSON.stringify(teamIds) }),
    emergencyContacts: (id: number): Promise<EmergencyContact[]> =>
      request<EmergencyContact[]>(`/guards/${id}/emergency-contacts`),
    createEmergencyContact: (id: number, data: Partial<EmergencyContact>): Promise<EmergencyContact> =>
      request<EmergencyContact>(`/guards/${id}/emergency-contacts`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    updateEmergencyContact: (
      id: number,
      contactId: number,
      data: Partial<EmergencyContact>
    ): Promise<EmergencyContact> =>
      request<EmergencyContact>(`/guards/${id}/emergency-contacts/${contactId}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    deleteEmergencyContact: (id: number, contactId: number): Promise<void> =>
      request<void>(`/guards/${id}/emergency-contacts/${contactId}`, { method: 'DELETE' }),
    deleteImpact: (id: number): Promise<DeleteImpact> => request<DeleteImpact>(`/guards/${id}/delete-impact`),
    portalLogins: (id: number): Promise<PortalLogin[]> => request<PortalLogin[]>(`/guards/${id}/portal-logins`),
    createPortalLogin: (id: number, data: { email?: string; phone?: string; password: string }): Promise<PortalLogin> =>
      request<PortalLogin>(`/guards/${id}/portal-logins`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    setPortalLoginPassword: (id: number, loginUserId: number, new_password: string): Promise<PortalLogin> =>
      request<PortalLogin>(`/guards/${id}/portal-logins/${loginUserId}/password`, {
        method: 'POST',
        body: JSON.stringify({ new_password }),
      }),
    /** Switch a staff login to sign in with a new email, or with a mobile number. */
    changePortalLoginIdentity: (
      id: number,
      loginUserId: number,
      data: { email?: string; phone?: string }
    ): Promise<PortalLogin> =>
      request<PortalLogin>(`/guards/${id}/portal-logins/${loginUserId}/identity`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    uploadPhoto: async (id: number, file: File): Promise<Guard> => {
      const token = typeof window !== 'undefined' ? storageGet('token')?.trim() : null;
      const form = new FormData();
      form.append('file', file);
      const response = await fetch(`${API_URL}/guards/${id}/photo`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({ detail: 'Upload failed' }));
        const d = error.detail;
        const msg = typeof d === 'string' ? d : 'Upload failed';
        throw new ApiError(response.status, msg);
      }
      return response.json();
    },
  },
  sites: {
    list: (params?: { view?: RecordView }): Promise<Site[]> =>
      request<Site[]>(`/sites${params?.view && params.view !== 'active' ? `?view=${params.view}` : ''}`),
    get: (id: number): Promise<Site> => request<Site>(`/sites/${id}`),
    geocode: (q: string): Promise<import('./types').GeocodeResult[]> =>
      request(`/sites/geocode?q=${encodeURIComponent(q)}`),
    updateLocation: (
      id: number,
      data: { latitude: number | null; longitude: number | null; geofence_radius_m: number | null }
    ): Promise<Site> => request<Site>(`/sites/${id}/location`, { method: 'PATCH', body: JSON.stringify(data) }),
    clockQr: (id: number, format: 'png' | 'pdf'): Promise<Blob> => requestBlob(`/sites/${id}/clock-qr.${format}`),
    rotateClockQr: (id: number): Promise<void> => request<void>(`/sites/${id}/clock-qr/rotate`, { method: 'POST' }),
    acknowledgeInstructions: (id: number): Promise<Site> =>
      request<Site>(`/sites/${id}/acknowledge-instructions`, { method: 'POST', body: JSON.stringify({ acknowledged: true }) }),
    create: (data: Omit<Site, 'id' | 'company_id' | 'created_at'>): Promise<Site> => {
      const sanitized = Object.fromEntries(
        Object.entries(data).map(([k, v]) => [k, typeof v === 'string' ? sanitizeInput(v) : v])
      );
      return request<Site>('/sites', { method: 'POST', body: JSON.stringify(sanitized) });
    },
    update: (id: number, data: Partial<Omit<Site, 'id' | 'company_id' | 'created_at'>>): Promise<Site> => {
      const sanitized = Object.fromEntries(
        Object.entries(data).map(([k, v]) => [k, typeof v === 'string' ? sanitizeInput(v) : v])
      );
      return request<Site>(`/sites/${id}`, { method: 'PUT', body: JSON.stringify(sanitized) });
    },
    /** Archives by default; `permanent` destroys the record, and is refused while anything still uses it. */
    delete: (id: number, opts?: { permanent?: boolean }): Promise<void> =>
      request<void>(`/sites/${id}${opts?.permanent ? '?permanent=true' : ''}`, { method: 'DELETE' }),
    restore: (id: number): Promise<Site> => request<Site>(`/sites/${id}/restore`, { method: 'POST' }),
    deleteImpact: (id: number): Promise<DeleteImpact> => request<DeleteImpact>(`/sites/${id}/delete-impact`),
    portalLogins: (id: number): Promise<PortalLogin[]> => request<PortalLogin[]>(`/sites/${id}/portal-logins`),
    setPortalLoginPassword: (id: number, loginUserId: number, new_password: string): Promise<PortalLogin> =>
      request<PortalLogin>(`/sites/${id}/portal-logins/${loginUserId}/password`, {
        method: 'POST',
        body: JSON.stringify({ new_password }),
      }),
  },
  bulk: {
    template: (module: string, format: 'xlsx' | 'csv' = 'xlsx'): Promise<Blob> =>
      requestBlob(`/bulk/${module}/template?format=${format}`),
    export: (module: string, opts?: { format?: 'xlsx' | 'csv'; ids?: Array<string | number> }): Promise<Blob> => {
      const q = new URLSearchParams();
      q.set('format', opts?.format || 'xlsx');
      for (const id of opts?.ids || []) q.append('ids', String(id));
      return requestBlob(`/bulk/${module}/export?${q.toString()}`);
    },
    previewImport: async (
      module: string,
      file: File,
      update_existing = false
    ): Promise<{
      module: string;
      label: string;
      update_existing: boolean;
      total: number;
      valid: number;
      invalid: number;
      duplicate: number;
      policy: string;
      rows: Array<{
        row: number;
        status: string;
        errors: string[];
        existing_id?: string | null;
        data: Record<string, string>;
      }>;
    }> => {
      const token = typeof window !== 'undefined' ? storageGet('token')?.trim() : null;
      const form = new FormData();
      form.append('file', file);
      form.append('update_existing', update_existing ? 'true' : 'false');
      const response = await apiFetch(`${API_URL}/bulk/${module}/import/preview`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({ detail: 'Preview failed' }));
        const d = error.detail;
        throw new ApiError(response.status, typeof d === 'string' ? d : 'Preview failed');
      }
      return response.json();
    },
    commitImport: async (
      module: string,
      file: File,
      update_existing = false
    ): Promise<{
      module: string;
      label: string;
      created: number;
      updated: number;
      skipped: number;
      failed: number;
      duplicate: number;
      results: Array<{ row: number; status: string; errors?: string[]; id?: string | number }>;
    }> => {
      const token = typeof window !== 'undefined' ? storageGet('token')?.trim() : null;
      const form = new FormData();
      form.append('file', file);
      form.append('update_existing', update_existing ? 'true' : 'false');
      const response = await apiFetch(`${API_URL}/bulk/${module}/import`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({ detail: 'Import failed' }));
        const d = error.detail;
        throw new ApiError(response.status, typeof d === 'string' ? d : 'Import failed');
      }
      return response.json();
    },
  },
  assignments: {
    list: (params?: { start_date?: string; end_date?: string } & WorkFilterParams): Promise<Assignment[]> => {
      const query = appendWorkFilters(new URLSearchParams(), params);
      if (params?.start_date) query.append('start_date', params.start_date);
      if (params?.end_date) query.append('end_date', params.end_date);
      return request<Assignment[]>(`/assignments?${query.toString()}`);
    },
    openShifts: (startDate: string): Promise<OpenShift[]> =>
      request<OpenShift[]>(`/assignments/open-shifts?start_date=${startDate}`),
    rota: (params?: { start_date?: string; end_date?: string } & WorkFilterParams): Promise<Rota[]> => {
      const query = appendWorkFilters(new URLSearchParams(), params);
      if (params?.start_date) query.append('start_date', params.start_date);
      if (params?.end_date) query.append('end_date', params.end_date);
      return request<Rota[]>(`/assignments/rota?${query.toString()}`);
    },
    rotaDetail: (
      params: {
        start_date: string;
        end_date: string;
        unmarked_only?: boolean;
        rota_plan_ids?: number[];
      } & WorkFilterParams
    ): Promise<RotaDetail[]> => {
      const query = appendWorkFilters(new URLSearchParams(), params);
      query.append('start_date', params.start_date);
      query.append('end_date', params.end_date);
      if (params.unmarked_only) query.append('unmarked_only', 'true');
      for (const id of params.rota_plan_ids || []) {
        if (Number.isFinite(id)) query.append('rota_plan_id', String(id));
      }
      return request<RotaDetail[]>(`/assignments/rota/detail?${query.toString()}`);
    },
    rotaSummary: (params: { start_date: string; end_date: string } & WorkFilterParams): Promise<RotaSummary[]> => {
      const query = appendWorkFilters(new URLSearchParams(), params);
      query.append('start_date', params.start_date);
      query.append('end_date', params.end_date);
      return request<RotaSummary[]>(`/assignments/rota/summary?${query.toString()}`);
    },
    rotaExport: (params: { start_date: string; end_date: string; format?: 'xlsx' | 'pdf' } & WorkFilterParams): Promise<Blob> => {
      const query = appendWorkFilters(new URLSearchParams(), params);
      query.append('start_date', params.start_date);
      query.append('end_date', params.end_date);
      query.append('format', params.format || 'xlsx');
      return requestBlob(`/assignments/rota/export?${query.toString()}`);
    },
    create: (data: Omit<Assignment, 'id' | 'created_at'>): Promise<Assignment> => {
      return request<Assignment>('/assignments', { method: 'POST', body: JSON.stringify(data) });
    },
    update: (id: number, data: Partial<Omit<Assignment, 'id' | 'created_at'>>): Promise<Assignment> => {
      return request<Assignment>(`/assignments/${id}`, { method: 'PUT', body: JSON.stringify(data) });
    },
    delete: (id: number): Promise<void> => request<void>(`/assignments/${id}`, { method: 'DELETE' }),
    overtime: (id: number, data: { new_end: string; reason: string }) =>
      request<import('./types').ShiftOvertimeLog>(`/assignments/${id}/overtime`, { method: 'POST', body: JSON.stringify(data) }),
    earlyFinish: (id: number, data: { actual_end: string; reason: string }) =>
      request<import('./types').ShiftEarlyFinishLog>(`/assignments/${id}/early-finish`, { method: 'POST', body: JSON.stringify(data) }),
    overtimeByShift: (data: { guard_id: number; date: string; shift_start: string; site_name: string; new_end: string; reason: string }) =>
      request<import('./types').ShiftOvertimeLog>('/assignments/by-shift/overtime', { method: 'POST', body: JSON.stringify(data) }),
    earlyFinishByShift: (data: { guard_id: number; date: string; shift_start: string; site_name: string; actual_end: string; reason: string }) =>
      request<import('./types').ShiftEarlyFinishLog>('/assignments/by-shift/early-finish', { method: 'POST', body: JSON.stringify(data) }),
    lateness: (id: number, data: { late_minutes: number; scheduled_start?: string; note?: string }) =>
      request<import('./types').ShiftLateLog>(`/assignments/${id}/lateness`, { method: 'POST', body: JSON.stringify(data) }),
    latenessByShift: (data: { guard_id: number; date: string; shift_start: string; site_name: string; late_minutes: number; note?: string }) =>
      request<import('./types').ShiftLateLog>('/assignments/by-shift/lateness', { method: 'POST', body: JSON.stringify(data) }),
  },
  overtimeRequests: {
    list: (params?: {
      status?: string;
      payroll_review?: boolean;
      guard_id?: number;
      rota_plan_id?: number;
      start_date?: string;
      end_date?: string;
    }): Promise<OvertimeRequest[]> => {
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries(params || {})) {
        if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
      }
      const qs = q.toString();
      return request<OvertimeRequest[]>(`/overtime-requests${qs ? `?${qs}` : ''}`);
    },
    counts: (): Promise<OvertimeRequestCounts> => request<OvertimeRequestCounts>('/overtime-requests/counts'),
    create: (data: { assignment_id: number; actual_end: string; reason: string }): Promise<OvertimeRequest> =>
      request<OvertimeRequest>('/overtime-requests', { method: 'POST', body: JSON.stringify(data) }),
    cancel: (id: number): Promise<OvertimeRequest> =>
      request<OvertimeRequest>(`/overtime-requests/${id}/cancel`, { method: 'POST' }),
    approve: (id: number, data: { approved_end?: string; bill_client: boolean; note: string }): Promise<OvertimeRequest> =>
      request<OvertimeRequest>(`/overtime-requests/${id}/approve`, { method: 'POST', body: JSON.stringify(data) }),
    reject: (id: number, reason: string): Promise<OvertimeRequest> =>
      request<OvertimeRequest>(`/overtime-requests/${id}/reject`, { method: 'POST', body: JSON.stringify({ reason }) }),
    payrollReviewed: (id: number): Promise<OvertimeRequest> =>
      request<OvertimeRequest>(`/overtime-requests/${id}/payroll-reviewed`, { method: 'POST' }),
  },
  upcomingBookings: {
    list: (params?: { start_date?: string; end_date?: string }): Promise<UpcomingBooking[]> => {
      const q = new URLSearchParams();
      if (params?.start_date) q.set('start_date', params.start_date);
      if (params?.end_date) q.set('end_date', params.end_date);
      const qs = q.toString();
      return request<UpcomingBooking[]>(`/upcoming-bookings${qs ? `?${qs}` : ''}`);
    },
    create: (data: UpcomingBookingInput & { dates: string[] }): Promise<UpcomingBooking[]> =>
      request<UpcomingBooking[]>('/upcoming-bookings', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: number, data: UpcomingBookingInput & { date: string }): Promise<UpcomingBooking> =>
      request<UpcomingBooking>(`/upcoming-bookings/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    cancel: (id: number): Promise<UpcomingBooking> =>
      request<UpcomingBooking>(`/upcoming-bookings/${id}/cancel`, { method: 'POST' }),
    reopen: (id: number): Promise<UpcomingBooking> =>
      request<UpcomingBooking>(`/upcoming-bookings/${id}/reopen`, { method: 'POST' }),
    delete: (id: number): Promise<void> => request<void>(`/upcoming-bookings/${id}`, { method: 'DELETE' }),
    addToRota: (data: {
      rota_plan_id: number;
      booking_ids: number[];
      on_conflict?: 'vacant' | 'skip';
    }): Promise<UpcomingBookingImportResult> =>
      request<UpcomingBookingImportResult>('/upcoming-bookings/add-to-rota', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
  },
  rotaPlans: {
    /** AI Rota: read a typed or pasted request into proposed shifts. Saves nothing. */
    aiParse: (planId: number, message: string): Promise<RotaAiParseResult> =>
      request<RotaAiParseResult>(`/rotas/${planId}/ai-parse`, { method: 'POST', body: JSON.stringify({ message }) }),
    list: (params?: WorkFilterParams & { compact?: boolean }): Promise<RotaPlanListItem[]> => {
      const q = appendWorkFilters(new URLSearchParams(), params);
      if (params?.compact) q.set('compact', 'true');
      const qs = q.toString();
      return request<RotaPlanListItem[]>(`/rotas${qs ? `?${qs}` : ''}`);
    },
    get: (id: number): Promise<RotaPlanDetail> => request<RotaPlanDetail>(`/rotas/${id}`),
    create: (data: {
      name: string;
      start_date: string;
      day_count: number;
      view_mode: string;
      budget?: number;
      planner_data?: string;
    }): Promise<RotaPlanDetail> =>
      request<RotaPlanDetail>('/rotas', { method: 'POST', body: JSON.stringify(data) }),
    update: (
      id: number,
      data: Partial<{
        name: string;
        view_mode: string;
        budget: number;
        planner_data: string;
        day_count: number;
        start_date: string;
        is_undo: boolean;
        undo_of: string;
      }>
    ): Promise<RotaPlanDetail> =>
      request<RotaPlanDetail>(`/rotas/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    delete: (id: number): Promise<void> => request<void>(`/rotas/${id}`, { method: 'DELETE' }),
    publish: (id: number, guardId?: number): Promise<RotaPlanPublishResult> =>
      request<RotaPlanPublishResult>(
        guardId != null ? `/rotas/${id}/publish?guard_id=${guardId}` : `/rotas/${id}/publish`,
        { method: 'POST' }
      ),
    unpublishGuard: (id: number, guardId: number): Promise<RotaPlanPublishResult> =>
      request<RotaPlanPublishResult>(`/rotas/${id}/unpublish/${guardId}`, { method: 'POST' }),
    unpublish: (id: number): Promise<RotaPlanPublishResult> =>
      request<RotaPlanPublishResult>(`/rotas/${id}/unpublish`, { method: 'POST' }),
    copy: (
      id: number,
      data: {
        name: string;
        start_date: string;
        day_count?: number;
        view_mode?: string;
        budget?: number;
        include_attendance_and_notes?: boolean;
      }
    ): Promise<RotaPlanDetail> =>
      request<RotaPlanDetail>(`/rotas/${id}/copy`, { method: 'POST', body: JSON.stringify(data) }),
    exportPlanner: (planner_data: string, format: 'pdf' = 'pdf'): Promise<Blob> =>
      requestBlob('/rotas/export', {
        method: 'POST',
        body: JSON.stringify({ planner_data, format }),
      }),
  },
  recycleBin: {
    list: (params?: { resource?: string; search?: string }): Promise<import('./types').RecycleBinResponse> => {
      const q = new URLSearchParams();
      if (params?.resource) q.set('resource', params.resource);
      if (params?.search) q.set('search', params.search);
      const qs = q.toString();
      return request<import('./types').RecycleBinResponse>(`/recycle-bin${qs ? `?${qs}` : ''}`);
    },
    restore: (resource: string, id: string): Promise<void> =>
      request<void>(`/recycle-bin/${resource}/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
    purge: (resource: string, id: string): Promise<void> =>
      request<void>(`/recycle-bin/${resource}/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },
  staffRequests: {
    list: (status?: string): Promise<import('./types').StaffRequest[]> =>
      request<import('./types').StaffRequest[]>(status ? `/staff-requests?status=${status}` : '/staff-requests'),
    get: (id: number): Promise<import('./types').StaffRequest> =>
      request<import('./types').StaffRequest>(`/staff-requests/${id}`),
    createBulk: (data: {
      client_id?: number;
      site_id: number;
      shift_start: string;
      shift_end: string;
      break_minutes?: number;
      staff_count?: number;
      client_notes?: string;
      shifts: {
        shift_date: string;
        shift_start?: string;
        shift_end?: string;
        break_minutes?: number;
        staff_count?: number;
      }[];
    }): Promise<import('./types').StaffRequest[]> =>
      request<import('./types').StaffRequest[]>('/staff-requests/bulk', { method: 'POST', body: JSON.stringify(data) }),
    approve: (id: number, comment?: string): Promise<import('./types').StaffRequest> =>
      request<import('./types').StaffRequest>(`/staff-requests/${id}/approve`, {
        method: 'POST',
        body: JSON.stringify({ comment: comment || '' }),
      }),
    reject: (id: number, comment?: string): Promise<import('./types').StaffRequest> =>
      request<import('./types').StaffRequest>(`/staff-requests/${id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ comment: comment || '' }),
      }),
  },
  portal: {
    sites: (): Promise<Site[]> => request<Site[]>('/portal/sites'),
    // site_id narrows to one of the caller's own sites; the API 404s anything else, so
    // passing it is a convenience filter, not the access control itself.
    rotaCurrent: (site_id?: number): Promise<RotaDetail[]> =>
      request<RotaDetail[]>(`/portal/rota/current${site_id ? `?site_id=${site_id}` : ''}`),
    rotaUpcoming: (site_id?: number): Promise<RotaDetail[]> =>
      request<RotaDetail[]>(`/portal/rota/upcoming${site_id ? `?site_id=${site_id}` : ''}`),
    rotaPrevious: (site_id?: number): Promise<RotaDetail[]> =>
      request<RotaDetail[]>(`/portal/rota/previous${site_id ? `?site_id=${site_id}` : ''}`),
    hours: (params?: { period?: string; start_date?: string; end_date?: string; site_id?: number }): Promise<import('./types').PortalHours> => {
      const q = new URLSearchParams();
      if (params?.period) q.set('period', params.period);
      if (params?.start_date) q.set('start_date', params.start_date);
      if (params?.end_date) q.set('end_date', params.end_date);
      if (params?.site_id) q.set('site_id', String(params.site_id));
      const qs = q.toString();
      return request<import('./types').PortalHours>(`/portal/hours${qs ? `?${qs}` : ''}`);
    },
    patrolToday: (): Promise<import('./types').PatrolToday> => request('/portal/patrol/today'),
    patrolCompliance: (start_date: string, end_date: string, site_id?: number) => {
      const q = new URLSearchParams({ start_date, end_date });
      if (site_id) q.set('site_id', String(site_id));
      return request<import('./types').PatrolComplianceRow[]>(`/portal/patrol/compliance?${q}`);
    },
    incidents: (params?: { status?: string; site_id?: number }) => {
      const q = new URLSearchParams();
      if (params?.status) q.set('status', params.status);
      if (params?.site_id) q.set('site_id', String(params.site_id));
      const qs = q.toString();
      return request<import('./types').Incident[]>(`/portal/incidents${qs ? `?${qs}` : ''}`);
    },
    createIncident: (data: Partial<import('./types').Incident> & { notes: string }) =>
      request<import('./types').Incident>('/portal/incidents', { method: 'POST', body: JSON.stringify(data) }),
  },
  patrol: {
    listRoutes: (site_id?: number) =>
      request<import('./types').PatrolRoute[]>(`/patrol/routes${site_id ? `?site_id=${site_id}` : ''}`),
    getRoute: (id: number) => request<import('./types').PatrolRoute>(`/patrol/routes/${id}`),
    createRoute: (data: Record<string, unknown>) =>
      request<import('./types').PatrolRoute>('/patrol/routes', { method: 'POST', body: JSON.stringify(data) }),
    updateRoute: (id: number, data: Record<string, unknown>) =>
      request<import('./types').PatrolRoute>(`/patrol/routes/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    deleteRoute: (id: number) => request<void>(`/patrol/routes/${id}`, { method: 'DELETE' }),
    createCheckpoint: (data: Record<string, unknown>) =>
      request<import('./types').PatrolCheckpoint>('/patrol/checkpoints', { method: 'POST', body: JSON.stringify(data) }),
    updateCheckpoint: (id: number, data: Record<string, unknown>) =>
      request<import('./types').PatrolCheckpoint>(`/patrol/checkpoints/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    deleteCheckpoint: (id: number) => request<void>(`/patrol/checkpoints/${id}`, { method: 'DELETE' }),
    qrPngUrl: (id: number) => `${API_URL}/patrol/checkpoints/${id}/qr.png`,
    qrPdfUrl: (id: number) => `${API_URL}/patrol/checkpoints/${id}/qr.pdf`,
    downloadQr: (id: number, kind: 'png' | 'pdf' = 'png') =>
      requestBlob(`/patrol/checkpoints/${id}/qr.${kind}`),
    startSession: (data: { route_id: number; guard_id?: number; assignment_id?: number }) =>
      request('/patrol/sessions/start', { method: 'POST', body: JSON.stringify(data) }),
    scan: (data: Record<string, unknown>) =>
      request<import('./types').PatrolLog>('/patrol/checkpoint-scan', { method: 'POST', body: JSON.stringify(data) }),
    logs: (params?: Record<string, string | number | undefined>) => {
      const q = new URLSearchParams();
      if (params) Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== '') q.set(k, String(v)); });
      const qs = q.toString();
      return request<import('./types').PatrolLog[]>(`/patrol/logs${qs ? `?${qs}` : ''}`);
    },
    compliance: (start_date: string, end_date: string, site_id?: number) => {
      const q = new URLSearchParams({ start_date, end_date });
      if (site_id) q.set('site_id', String(site_id));
      return request<import('./types').PatrolComplianceRow[]>(`/patrol/reports/compliance?${q}`);
    },
    detail: (start_date: string, end_date: string, route_id?: number) => {
      const q = new URLSearchParams({ start_date, end_date });
      if (route_id) q.set('route_id', String(route_id));
      return request<import('./types').PatrolLog[]>(`/patrol/reports/detail?${q}`);
    },
    dashboardKpis: (start_date?: string, end_date?: string) => {
      const q = new URLSearchParams();
      if (start_date) q.set('start_date', start_date);
      if (end_date) q.set('end_date', end_date);
      const qs = q.toString();
      return request<import('./types').PatrolDashboardKpis>(`/patrol/dashboard/kpis${qs ? `?${qs}` : ''}`);
    },
    occurrences: (params?: Record<string, string | number | undefined>) => {
      const q = new URLSearchParams();
      if (params) Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== '') q.set(k, String(v)); });
      const qs = q.toString();
      return request<import('./types').PatrolOccurrence[]>(`/patrol/occurrences${qs ? `?${qs}` : ''}`);
    },
    deleteOccurrence: (id: number) => request<void>(`/patrol/occurrences/${id}`, { method: 'DELETE' }),
    bulkDeleteOccurrences: (data: { ids?: number[]; status?: string; start_date?: string; end_date?: string }) =>
      request<{ deleted: number }>('/patrol/occurrences/bulk-delete', { method: 'POST', body: JSON.stringify(data) }),
    today: (): Promise<import('./types').PatrolToday> => request('/patrol/today'),
  },
  loneWorker: {
    listPolicies: (site_id?: number) =>
      request<import('./types').LoneWorkerPolicy[]>(`/lone-worker/policies${site_id ? `?site_id=${site_id}` : ''}`),
    createPolicy: (data: Record<string, unknown>) =>
      request<import('./types').LoneWorkerPolicy>('/lone-worker/policies', { method: 'POST', body: JSON.stringify(data) }),
    updatePolicy: (id: number, data: Record<string, unknown>) =>
      request<import('./types').LoneWorkerPolicy>(`/lone-worker/policies/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    deletePolicy: (id: number) => request<void>(`/lone-worker/policies/${id}`, { method: 'DELETE' }),

    // Worker-facing — the same endpoints the mobile app calls.
    currentSession: () =>
      request<import('./types').LoneWorkerSession | null>('/lone-worker/session/current'),
    startSession: (data: Record<string, unknown>) =>
      request<import('./types').LoneWorkerSession>('/lone-worker/session/start', { method: 'POST', body: JSON.stringify(data) }),
    checkIn: (data: Record<string, unknown> = {}) =>
      request<import('./types').LoneWorkerSession>('/lone-worker/session/check-in', { method: 'POST', body: JSON.stringify(data) }),
    alarm: (data: Record<string, unknown>) =>
      request<import('./types').LoneWorkerIncident>('/lone-worker/session/alarm', { method: 'POST', body: JSON.stringify(data) }),
    endSession: (data: Record<string, unknown> = {}) =>
      request<import('./types').LoneWorkerSession>('/lone-worker/session/end', { method: 'POST', body: JSON.stringify(data) }),

    // Monitoring.
    sessions: (params?: Record<string, string | number | undefined>) => {
      const q = new URLSearchParams();
      if (params) Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== '') q.set(k, String(v)); });
      const qs = q.toString();
      return request<import('./types').LoneWorkerSession[]>(`/lone-worker/sessions${qs ? `?${qs}` : ''}`);
    },
    incidents: (params?: Record<string, string | number | undefined>) => {
      const q = new URLSearchParams();
      if (params) Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== '') q.set(k, String(v)); });
      const qs = q.toString();
      return request<import('./types').LoneWorkerIncident[]>(`/lone-worker/incidents${qs ? `?${qs}` : ''}`);
    },
    acknowledge: (id: number, notes?: string) =>
      request<import('./types').LoneWorkerIncident>(`/lone-worker/incidents/${id}/acknowledge`, { method: 'POST', body: JSON.stringify({ notes }) }),
    escalate: (id: number, notes?: string) =>
      request<import('./types').LoneWorkerIncident>(`/lone-worker/incidents/${id}/escalate`, { method: 'POST', body: JSON.stringify({ notes }) }),
    contactAttempt: (id: number, method: string, outcome?: string) =>
      request<import('./types').LoneWorkerIncident>(`/lone-worker/incidents/${id}/contact-attempt`, { method: 'POST', body: JSON.stringify({ method, outcome }) }),
    resolve: (id: number, resolution: string, notes?: string) =>
      request<import('./types').LoneWorkerIncident>(`/lone-worker/incidents/${id}/resolve`, { method: 'POST', body: JSON.stringify({ resolution, notes }) }),

    // Audit trail.
    events: (params?: Record<string, string | number | undefined>) => {
      const q = new URLSearchParams();
      if (params) Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== '') q.set(k, String(v)); });
      const qs = q.toString();
      return request<import('./types').LoneWorkerEvent[]>(`/lone-worker/events${qs ? `?${qs}` : ''}`);
    },
    eventTypes: () => request<{ value: string; label: string }[]>('/lone-worker/event-types'),
  },
  incidents: {
    list: (params?: Record<string, string | undefined>) => {
      const q = new URLSearchParams();
      if (params) Object.entries(params).forEach(([k, v]) => { if (v) q.set(k, v); });
      const qs = q.toString();
      return request<import('./types').Incident[]>(`/incidents${qs ? `?${qs}` : ''}`);
    },
    get: (id: number) => request<import('./types').Incident>(`/incidents/${id}`),
    locationName: (lat: number, lng: number) =>
      request<{ location_name?: string | null }>(
        `/incidents/location?lat=${encodeURIComponent(String(lat))}&lng=${encodeURIComponent(String(lng))}`,
      ),
    create: (data: Record<string, unknown>) =>
      request<import('./types').Incident>('/incidents', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: number, data: Record<string, unknown>) =>
      request<import('./types').Incident>(`/incidents/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    /** Stage two: Checked By + reviewer signature. Locks the report. */
    review: (id: number, data: { checked_by: string; reviewer_signature_data: string }) =>
      request<import('./types').Incident>(`/incidents/${id}/review`, { method: 'POST', body: JSON.stringify(data) }),
    remove: (id: number) => request<void>(`/incidents/${id}`, { method: 'DELETE' }),
    summary: (start_date?: string, end_date?: string) => {
      const q = new URLSearchParams();
      if (start_date) q.set('start_date', start_date);
      if (end_date) q.set('end_date', end_date);
      const qs = q.toString();
      return request<import('./types').IncidentSummaryRow[]>(`/incidents/reports/summary${qs ? `?${qs}` : ''}`);
    },
    // requestBlob carries the auth header — a bare <a href> would 401.
    pdf: (id: number): Promise<Blob> => requestBlob(`/incidents/${id}/pdf`),
    /** Multipart create with photo attachments (field name `images`). */
    createWithImages: (form: FormData): Promise<import('./types').Incident> =>
      request<import('./types').Incident>('/incidents/with-images', { method: 'POST', body: form }),
    catalogue: () => request<import('./types').IncidentCatalogue>('/incidents/catalogue'),
    matrix: (start_date?: string, end_date?: string, site_id?: number) => {
      const q = new URLSearchParams();
      if (start_date) q.set('start_date', start_date);
      if (end_date) q.set('end_date', end_date);
      if (site_id) q.set('site_id', String(site_id));
      const qs = q.toString();
      return request<import('./types').IncidentMatrixReport>(`/incidents/reports/matrix${qs ? `?${qs}` : ''}`);
    },
  },
  tasks: {
    list: (params?: Record<string, string | undefined>) => {
      const q = new URLSearchParams();
      if (params) Object.entries(params).forEach(([k, v]) => { if (v) q.set(k, v); });
      const qs = q.toString();
      return request<import('./types').Task[]>(`/tasks${qs ? `?${qs}` : ''}`);
    },
    counts: () => request<import('./types').TaskCounts>('/tasks/counts'),
    create: (data: Record<string, unknown>) =>
      request<import('./types').Task>('/tasks', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: number, data: Record<string, unknown>) =>
      request<import('./types').Task>(`/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    complete: (id: number, done = true) =>
      request<import('./types').Task>(`/tasks/${id}/complete?done=${done}`, { method: 'POST' }),
    remove: (id: number) => request<void>(`/tasks/${id}`, { method: 'DELETE' }),
  },
  occurrenceSheets: {
    list: (params?: Record<string, string | undefined>) => {
      const q = new URLSearchParams();
      if (params) Object.entries(params).forEach(([k, v]) => { if (v) q.set(k, v); });
      const qs = q.toString();
      return request<import('./types').OccurrenceSheet[]>(`/occurrence-sheets${qs ? `?${qs}` : ''}`);
    },
    get: (id: number) => request<import('./types').OccurrenceSheet>(`/occurrence-sheets/${id}`),
    create: (data: Record<string, unknown>) =>
      request<import('./types').OccurrenceSheet>('/occurrence-sheets', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: number, data: Record<string, unknown>) =>
      request<import('./types').OccurrenceSheet>(`/occurrence-sheets/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    /** The manager's sign-off (done from a Staff account): Checked By + signature, against a revision. */
    review: (id: number, data: { checked_by: string; reviewer_signature_data: string; revision?: number }) =>
      request<import('./types').OccurrenceSheet>(`/occurrence-sheets/${id}/review`, { method: 'POST', body: JSON.stringify(data) }),
    history: (id: number) => request<import('./types').OccurrenceRevision[]>(`/occurrence-sheets/${id}/history`),
    remove: (id: number) => request<void>(`/occurrence-sheets/${id}`, { method: 'DELETE' }),
    pdf: (id: number): Promise<Blob> => requestBlob(`/occurrence-sheets/${id}/pdf`),
    blankPdf: (): Promise<Blob> => requestBlob('/occurrence-sheets/blank.pdf'),
  },
  accidentReports: {
    list: (params?: Record<string, string | undefined>) => {
      const q = new URLSearchParams();
      if (params) Object.entries(params).forEach(([k, v]) => { if (v) q.set(k, v); });
      const qs = q.toString();
      return request<import('./types').AccidentReport[]>(`/accident-reports${qs ? `?${qs}` : ''}`);
    },
    get: (id: number) => request<import('./types').AccidentReport>(`/accident-reports/${id}`),
    create: (data: Record<string, unknown>) =>
      request<import('./types').AccidentReport>('/accident-reports', { method: 'POST', body: JSON.stringify(data) }),
    createWithImages: (form: FormData): Promise<import('./types').AccidentReport> =>
      request<import('./types').AccidentReport>('/accident-reports/with-images', { method: 'POST', body: form }),
    update: (id: number, data: Record<string, unknown>) =>
      request<import('./types').AccidentReport>(`/accident-reports/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    /** Stage two: Checked By + reviewer signature. Locks the report. */
    review: (id: number, data: { checked_by: string; reviewer_signature_data: string }) =>
      request<import('./types').AccidentReport>(`/accident-reports/${id}/review`, { method: 'POST', body: JSON.stringify(data) }),
    remove: (id: number) => request<void>(`/accident-reports/${id}`, { method: 'DELETE' }),
    // requestBlob carries the auth header — a bare <a href> would 401.
    pdf: (id: number): Promise<Blob> => requestBlob(`/accident-reports/${id}/pdf`),
    blankPdf: (): Promise<Blob> => requestBlob('/accident-reports/blank.pdf'),
  },
  clients: {
    list: (params?: { view?: RecordView }): Promise<Client[]> =>
      request<Client[]>(`/clients${params?.view && params.view !== 'active' ? `?view=${params.view}` : ''}`),
    get: (id: number): Promise<Client> => request<Client>(`/clients/${id}`),
    create: (data: Omit<Client, 'id' | 'company_id' | 'created_at'>): Promise<Client> => {
      const sanitized = Object.fromEntries(
        Object.entries(data).map(([k, v]) => [k, typeof v === 'string' ? sanitizeInput(v) : v])
      );
      return request<Client>('/clients', { method: 'POST', body: JSON.stringify(sanitized) });
    },
    update: (id: number, data: Partial<Omit<Client, 'id' | 'company_id' | 'created_at'>>): Promise<Client> => {
      const sanitized = Object.fromEntries(
        Object.entries(data).map(([k, v]) => [k, typeof v === 'string' ? sanitizeInput(v) : v])
      );
      return request<Client>(`/clients/${id}`, { method: 'PUT', body: JSON.stringify(sanitized) });
    },
    /** Archives by default; `permanent` destroys the client and its invoices. */
    delete: (id: number, opts?: { permanent?: boolean }): Promise<void> =>
      request<void>(`/clients/${id}${opts?.permanent ? '?permanent=true' : ''}`, { method: 'DELETE' }),
    restore: (id: number): Promise<Client> => request<Client>(`/clients/${id}/restore`, { method: 'POST' }),
    deleteImpact: (id: number): Promise<DeleteImpact> => request<DeleteImpact>(`/clients/${id}/delete-impact`),
    renew: (id: number, data: { new_end_date: string; note?: string }): Promise<ClientContractRenewal> =>
      request<ClientContractRenewal>(`/clients/${id}/renew`, { method: 'POST', body: JSON.stringify(data) }),
    renewals: (id: number): Promise<ClientContractRenewal[]> => request<ClientContractRenewal[]>(`/clients/${id}/renewals`),
    portalLogins: (id: number): Promise<PortalLogin[]> => request<PortalLogin[]>(`/clients/${id}/portal-logins`),
    setPortalLoginPassword: (id: number, loginUserId: number, new_password: string): Promise<PortalLogin> =>
      request<PortalLogin>(`/clients/${id}/portal-logins/${loginUserId}/password`, {
        method: 'POST',
        body: JSON.stringify({ new_password }),
      }),
    bankAccounts: (id: number): Promise<import('./types').ClientBankAccount[]> =>
      request<import('./types').ClientBankAccount[]>(`/clients/${id}/bank-accounts`),
    createBankAccount: (id: number, data: Partial<import('./types').ClientBankAccount>): Promise<import('./types').ClientBankAccount> =>
      request<import('./types').ClientBankAccount>(`/clients/${id}/bank-accounts`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    updateBankAccount: (
      id: number,
      accountId: number,
      data: Partial<import('./types').ClientBankAccount>
    ): Promise<import('./types').ClientBankAccount> =>
      request<import('./types').ClientBankAccount>(`/clients/${id}/bank-accounts/${accountId}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    setDefaultBankAccount: (id: number, accountId: number): Promise<import('./types').ClientBankAccount> =>
      request<import('./types').ClientBankAccount>(`/clients/${id}/bank-accounts/${accountId}/default`, {
        method: 'POST',
      }),
    deleteBankAccount: (id: number, accountId: number): Promise<void> =>
      request<void>(`/clients/${id}/bank-accounts/${accountId}`, { method: 'DELETE' }),
  },
  leads: {
    list: (params?: Record<string, string | number | boolean | undefined>) => {
      const q = new URLSearchParams();
      if (params) {
        Object.entries(params).forEach(([k, v]) => {
          if (v !== undefined && v !== '' && v !== '__all') q.append(k, String(v));
        });
      }
      const qs = q.toString();
      return request<import('./types').Lead[]>(`/leads${qs ? `?${qs}` : ''}`);
    },
    get: (id: number) => request<import('./types').Lead>(`/leads/${id}`),
    create: (data: Record<string, unknown>) => request<import('./types').Lead>('/leads', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: number, data: Record<string, unknown>) =>
      request<import('./types').Lead>(`/leads/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: number) => request<void>(`/leads/${id}`, { method: 'DELETE' }),
    statuses: () => request<{ name: string; custom: boolean; id?: number }[]>('/leads/statuses'),
    changeStatus: (id: number, status: string, note?: string) =>
      request<import('./types').Lead>(`/leads/${id}/status`, { method: 'POST', body: JSON.stringify({ status, note }) }),
    assign: (id: number, assigned_user_id: number) =>
      request<import('./types').Lead>(`/leads/${id}/assign?assigned_user_id=${assigned_user_id}`, { method: 'POST' }),
    checkDuplicate: (data: { email?: string; phone?: string; exclude_id?: number }) =>
      request<{ field: string; lead_id: number; title: string }[]>('/leads/check-duplicate', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    dashboard: (start_date?: string, end_date?: string) => {
      const q = new URLSearchParams();
      if (start_date) q.append('start_date', start_date);
      if (end_date) q.append('end_date', end_date);
      const qs = q.toString();
      return request<import('./types').LeadDashboard>(`/leads/dashboard${qs ? `?${qs}` : ''}`);
    },
    addNote: (id: number, body: string) =>
      request<Record<string, unknown>>(`/leads/${id}/notes`, { method: 'POST', body: JSON.stringify({ body }) }),
    addFollowUp: (id: number, data: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/leads/${id}/follow-ups`, { method: 'POST', body: JSON.stringify(data) }),
    completeFollowUp: (id: number) =>
      request<Record<string, unknown>>(`/leads/follow-ups/${id}/complete`, { method: 'POST' }),
    addCommunication: (id: number, data: Record<string, unknown>) =>
      request<Record<string, unknown>>(`/leads/${id}/communications`, { method: 'POST', body: JSON.stringify(data) }),
    convert: (id: number, target_type: string, note?: string) =>
      request<Record<string, unknown>>(`/leads/${id}/convert`, { method: 'POST', body: JSON.stringify({ target_type, note }) }),
    audit: (id: number) => request<Record<string, unknown>[]>(`/leads/${id}/audit`),
    detail: (id: number) => request<Record<string, unknown>>(`/leads/${id}/detail`),
    listPresets: () => request<{ id: number; name: string; filters: Record<string, unknown> }[]>('/leads/filter-presets'),
    savePreset: (name: string, filters: Record<string, unknown>) =>
      request<{ id: number; name: string }>('/leads/filter-presets', { method: 'POST', body: JSON.stringify({ name, filters }) }),
    deletePreset: (id: number) => request<void>(`/leads/filter-presets/${id}`, { method: 'DELETE' }),
    followUpCalendar: (start_date: string, end_date: string, assigned_user_id?: number) => {
      const q = new URLSearchParams({ start_date, end_date });
      if (assigned_user_id) q.append('assigned_user_id', String(assigned_user_id));
      return request<Record<string, unknown>[]>(`/leads/follow-ups/calendar?${q}`);
    },
    uploadDocument: async (id: number, file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      const token = typeof window !== 'undefined' ? storageGet('token') : null;
      const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';
      const res = await fetch(`${API_URL}/leads/${id}/documents`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: fd,
      });
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    },
    documentUrl: (leadId: number, docId: number) => {
      const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';
      return `${API_URL}/leads/${leadId}/documents/${docId}/file`;
    },
    addQuotation: (id: number, data: { title: string; amount?: number; status?: string; notes?: string }) =>
      request<Record<string, unknown>>(`/leads/${id}/quotations`, { method: 'POST', body: JSON.stringify(data) }),
    pushSubscribe: (data: { endpoint: string; p256dh: string; auth: string }) =>
      request<{ ok: boolean }>('/leads/push/subscribe', { method: 'POST', body: JSON.stringify(data) }),
    notifications: (unread_only?: boolean) =>
      request<Record<string, unknown>[]>(`/leads/notifications${unread_only ? '?unread_only=true' : ''}`),
    unreadNotificationCount: () =>
      request<{ count: number }>('/leads/notifications/unread-count'),
    readNotification: (id: number) =>
      request<Record<string, unknown>>(`/leads/notifications/${id}/read`, { method: 'POST' }),
    readAllNotifications: () =>
      request<{ updated: number }>('/leads/notifications/read-all', { method: 'POST' }),
    exportUrl: (params?: Record<string, string>) => {
      const q = new URLSearchParams(params);
      return `/api/leads/export?${q}`;
    },
  },
  stripe: {
    config: () => request<{ enabled: boolean; publishable_key: string; yearly_discount_percent?: number }>('/stripe/config'),
    checkoutSession: (ref_id: string, billing_cycle?: string, coupon?: string) =>
      request<{ url: string; session_id: string }>('/stripe/checkout-session', {
        method: 'POST',
        body: JSON.stringify({ ref_id, billing_cycle: billing_cycle || 'monthly', coupon }),
      }),
    sessionStatus: (session_id: string) =>
      request<{ payment_status: string; paid: boolean; receipt_ref?: string }>(
        `/stripe/session-status?session_id=${encodeURIComponent(session_id)}`
      ),
    portal: () => request<{ url: string }>('/stripe/portal', { method: 'POST' }),
    previewChange: (tier: string, billing_cycle: string) =>
      request<{ amount_due: number; currency: string }>('/stripe/preview-change', {
        method: 'POST',
        body: JSON.stringify({ tier, billing_cycle }),
      }),
    changePlan: (tier: string, billing_cycle: string, proration_behavior?: string) =>
      request<Record<string, unknown>>('/stripe/change-plan', {
        method: 'POST',
        body: JSON.stringify({ tier, billing_cycle, proration_behavior }),
      }),
    cancel: () => request<Record<string, unknown>>('/stripe/cancel', { method: 'POST' }),
    reactivate: () => request<Record<string, unknown>>('/stripe/reactivate', { method: 'POST' }),
    connectOnboard: (return_url: string, refresh_url: string) =>
      request<{ url: string }>('/stripe/connect/onboard', {
        method: 'POST',
        body: JSON.stringify({ return_url, refresh_url }),
      }),
  },
  billing: {
    receipts: () => request<BillingReceipt[]>('/billing/receipts'),
    receipt: (id: number) => request<BillingReceipt>(`/billing/receipts/${id}`),
    receiptPdf: (id: number): Promise<Blob> => requestBlob(`/billing/receipts/${id}/pdf`),
    invoices: () => request<SubscriptionInvoice[]>('/billing/invoices'),
    invoice: (id: number) => request<SubscriptionInvoice>(`/billing/invoices/${id}`),
    invoicePdf: (id: number): Promise<Blob> => requestBlob(`/billing/invoices/${id}/pdf`),
  },
  mainContractors: {
    list: (): Promise<MainContractor[]> => request<MainContractor[]>('/main-contractors'),
    get: (id: number): Promise<MainContractor> => request<MainContractor>(`/main-contractors/${id}`),
    create: (data: Omit<MainContractor, 'id' | 'company_id' | 'created_at'>): Promise<MainContractor> => {
      const sanitized = Object.fromEntries(
        Object.entries(data).map(([k, v]) => [k, typeof v === 'string' ? sanitizeInput(v) : v])
      );
      return request<MainContractor>('/main-contractors', { method: 'POST', body: JSON.stringify(sanitized) });
    },
    update: (id: number, data: Partial<Omit<MainContractor, 'id' | 'company_id' | 'created_at'>>): Promise<MainContractor> => {
      const sanitized = Object.fromEntries(
        Object.entries(data).map(([k, v]) => [k, typeof v === 'string' ? sanitizeInput(v) : v])
      );
      return request<MainContractor>(`/main-contractors/${id}`, { method: 'PUT', body: JSON.stringify(sanitized) });
    },
    delete: (id: number): Promise<void> => request<void>(`/main-contractors/${id}`, { method: 'DELETE' }),
  },
  subContractors: {
    list: (mainContractorId?: number): Promise<SubContractor[]> => {
      const q = mainContractorId != null ? `?main_contractor_id=${mainContractorId}` : '';
      return request<SubContractor[]>(`/sub-contractors${q}`);
    },
    get: (id: number): Promise<SubContractor> => request<SubContractor>(`/sub-contractors/${id}`),
    create: (data: Omit<SubContractor, 'id' | 'company_id' | 'created_at'> & { main_contractor_id: number }): Promise<SubContractor> => {
      const sanitized = Object.fromEntries(
        Object.entries(data).map(([k, v]) => [k, typeof v === 'string' ? sanitizeInput(v) : v])
      );
      return request<SubContractor>('/sub-contractors', { method: 'POST', body: JSON.stringify(sanitized) });
    },
    update: (id: number, data: Partial<Omit<SubContractor, 'id' | 'company_id' | 'created_at'>>): Promise<SubContractor> => {
      const sanitized = Object.fromEntries(
        Object.entries(data).map(([k, v]) => [k, typeof v === 'string' ? sanitizeInput(v) : v])
      );
      return request<SubContractor>(`/sub-contractors/${id}`, { method: 'PUT', body: JSON.stringify(sanitized) });
    },
    delete: (id: number): Promise<void> => request<void>(`/sub-contractors/${id}`, { method: 'DELETE' }),
  },
  email: {
    config: (): Promise<import('./types').EmailConfig> => request<import('./types').EmailConfig>('/email/config'),
    updateConfig: (data: {
      templates?: Record<string, string>;
      triggers?: Record<string, boolean>;
      mail_server?: string;
      mail_port?: number | null;
      mail_username?: string;
      mail_password?: string;
      mail_from?: string;
      mail_from_name?: string;
      mail_cc_email?: string;
      imap_server?: string;
      imap_port?: number;
      imap_sent_folder?: string;
      save_to_sent?: boolean;
    }) => request<import('./types').EmailConfig>('/email/config', { method: 'PATCH', body: JSON.stringify(data) }),
    send: (data: { to_email: string; subject: string; body: string }): Promise<import('./types').EmailLog> => {
      const sanitized = {
        to_email: sanitizeInput(data.to_email),
        subject: sanitizeInput(data.subject),
        body: data.body,
      };
      return request<import('./types').EmailLog>('/email/send', { method: 'POST', body: JSON.stringify(sanitized) });
    },
    test: (data: { to_email: string; subject?: string; body?: string }) =>
      request<import('./types').EmailLog>('/email/test', { method: 'POST', body: JSON.stringify(data) }),
    logs: (): Promise<import('./types').EmailLog[]> => request<import('./types').EmailLog[]>('/email/logs'),
    clearLogs: (): Promise<{ deleted: number }> =>
      request<{ deleted: number }>('/email/logs', { method: 'DELETE' }),
  },
  assistant: {
    chat: (data: {
      message?: string;
      path?: string;
      confirm_proposal?: Record<string, unknown> | null;
      clarify_selection?: {
        clarification_type: string;
        selected_id: number;
        partial?: Record<string, unknown>;
      } | null;
    }) =>
      request<{
        reply: string;
        sources: { id: string; title: string; href?: string }[];
        navigation: { label: string; href: string }[];
        proposal: Record<string, unknown> | null;
        actions: Record<string, unknown>[];
        mode: string;
      }>('/assistant/chat', { method: 'POST', body: JSON.stringify(data) }),
  },
  search: {
    query: (q: string, limit = 8) =>
      request<import('./types').TenantSearchResults>(
        `/search?q=${encodeURIComponent(q)}&limit=${limit}`
      ),
  },
  reports: {
    dashboard: (): Promise<DashboardOverview> => request<DashboardOverview>('/reports/dashboard'),
    insights: (start: string, end: string) =>
      request<import('./types').DashboardInsights>(`/reports/dashboard/insights?start=${start}&end=${end}`),
    compliance: (days?: number): Promise<ComplianceAlert[]> => request<ComplianceAlert[]>(`/reports/compliance${days != null ? `?days=${days}` : ''}`),
    contractsExpiring: (days?: number): Promise<ContractExpiryAlert[]> =>
      request<ContractExpiryAlert[]>(`/reports/contracts-expiring${days != null ? `?days=${days}` : ''}`),
    hub: (start_date: string, end_date: string): Promise<import('./types').ReportsHub> =>
      request<import('./types').ReportsHub>(`/reports/hub?start_date=${start_date}&end_date=${end_date}`),
    staffIndividual: (guard_id: number, start_date: string, end_date: string): Promise<import('./types').StaffIndividualReport> =>
      request<import('./types').StaffIndividualReport>(`/reports/staff/${guard_id}?start_date=${start_date}&end_date=${end_date}`),
    staffMonthly: (start_date: string, end_date: string, group_by = 'guard') =>
      request<import('./types').StaffMonthlyReport>(`/reports/staff/monthly?start_date=${start_date}&end_date=${end_date}&group_by=${group_by}`),
    /** Names for the Client filter in reports. */
    clients: () => request<import('./types').ReportClient[]>('/reports/clients'),
    shiftHours: (
      start_date: string,
      end_date: string,
      opts: { guard_id?: number; site_id?: number; client_id?: number } = {}
    ) => {
      const q = new URLSearchParams({ start_date, end_date });
      if (opts.guard_id) q.append('guard_id', String(opts.guard_id));
      if (opts.site_id) q.append('site_id', String(opts.site_id));
      if (opts.client_id) q.append('client_id', String(opts.client_id));
      return request<import('./types').ShiftHoursReport>(`/reports/staff/shift-hours?${q}`);
    },
    attendance: (start_date: string, end_date: string, guard_id?: number) => {
      const q = new URLSearchParams({ start_date, end_date });
      if (guard_id) q.append('guard_id', String(guard_id));
      return request<Record<string, unknown>[]>(`/reports/attendance?${q}`);
    },
    shiftOvertime: (start_date: string, end_date: string, guard_id?: number) => {
      const q = new URLSearchParams({ start_date, end_date });
      if (guard_id) q.append('guard_id', String(guard_id));
      return request<Record<string, unknown>[]>(`/reports/shift-overtime?${q}`);
    },
    shiftEarlyFinish: (start_date: string, end_date: string, guard_id?: number) => {
      const q = new URLSearchParams({ start_date, end_date });
      if (guard_id) q.append('guard_id', String(guard_id));
      return request<Record<string, unknown>[]>(`/reports/shift-early-finish?${q}`);
    },
    shiftLateness: (start_date: string, end_date: string, guard_id?: number) => {
      const q = new URLSearchParams({ start_date, end_date });
      if (guard_id) q.append('guard_id', String(guard_id));
      return request<Record<string, unknown>[]>(`/reports/shift-lateness?${q}`);
    },
    shiftHistory: (
      start_date: string,
      end_date: string,
      opts: { guard_id?: number; site_id?: number; client_id?: number; action?: string; user_id?: number; source?: string; limit?: number } = {}
    ) => {
      const q = new URLSearchParams({ start_date, end_date });
      if (opts.guard_id) q.append('guard_id', String(opts.guard_id));
      if (opts.site_id) q.append('site_id', String(opts.site_id));
      if (opts.client_id) q.append('client_id', String(opts.client_id));
      if (opts.action) q.append('action', opts.action);
      if (opts.user_id) q.append('user_id', String(opts.user_id));
      if (opts.source) q.append('source', opts.source);
      if (opts.limit) q.append('limit', String(opts.limit));
      return request<import('./types').ShiftHistoryRow[]>(`/reports/shift-history?${q}`);
    },
    shiftHistorySummary: (
      start_date: string,
      end_date: string,
      opts: { guard_id?: number; site_id?: number; client_id?: number; action?: string } = {}
    ) => {
      const q = new URLSearchParams({ start_date, end_date });
      if (opts.guard_id) q.append('guard_id', String(opts.guard_id));
      if (opts.site_id) q.append('site_id', String(opts.site_id));
      if (opts.client_id) q.append('client_id', String(opts.client_id));
      if (opts.action) q.append('action', opts.action);
      return request<import('./types').ShiftHistorySummary>(`/reports/shift-history/summary?${q}`);
    },
    shiftHistoryActions: () =>
      request<{ value: string; label: string }[]>('/reports/shift-history/actions'),
    financialInvoices: (start_date: string, end_date: string, date_by = 'service') =>
      request<Record<string, unknown>[]>(`/reports/financial/invoices?start_date=${start_date}&end_date=${end_date}&date_by=${date_by}`),
    subscriptionSummary: () => request<import('./types').SubscriptionReportSummary>('/reports/subscription/summary'),
    subscriptionInvoices: (start_date: string, end_date: string) =>
      request<Record<string, unknown>[]>(`/reports/subscription/invoices?start_date=${start_date}&end_date=${end_date}`),
    usageLogins: (start_date: string, end_date: string) => {
      const q = new URLSearchParams({ start_date, end_date });
      return request<Record<string, unknown>[]>(`/reports/usage/logins?${q}`);
    },
    export: async (
      report_type: string,
      start_date: string,
      end_date: string,
      format: string,
      opts: { guard_id?: number; site_id?: number; client_id?: number; group_by?: string; action?: string; date_by?: string } = {}
    ) => {
      const q = new URLSearchParams({ start_date, end_date, format });
      if (opts.guard_id) q.append('guard_id', String(opts.guard_id));
      if (opts.site_id) q.append('site_id', String(opts.site_id));
      if (opts.client_id) q.append('client_id', String(opts.client_id));
      if (opts.group_by) q.append('group_by', opts.group_by);
      if (opts.action) q.append('action', opts.action);
      if (opts.date_by) q.append('date_by', opts.date_by);
      return requestBlob(`/reports/export/${report_type}?${q}`);
    },
  },
  sms: {
    config: (): Promise<import('./types').SmsConfig> => request<import('./types').SmsConfig>('/sms/config'),
    updateConfig: (data: Partial<{ twilio_account_sid: string; twilio_auth_token: string; twilio_phone_number: string; templates: Record<string, string> }>) =>
      request<import('./types').SmsConfig>('/sms/config', { method: 'PATCH', body: JSON.stringify(data) }),
    send: (recipient: string, body: string, template_key?: string) =>
      request<import('./types').SmsLog>('/sms/send', { method: 'POST', body: JSON.stringify({ recipient, body, template_key }) }),
    logs: (params?: { start_date?: string; end_date?: string }): Promise<import('./types').SmsLog[]> => {
      const q = new URLSearchParams();
      if (params?.start_date) q.set('start_date', params.start_date);
      if (params?.end_date) q.set('end_date', params.end_date);
      const s = q.toString();
      return request<import('./types').SmsLog[]>(`/sms/logs${s ? `?${s}` : ''}`);
    },
  },
  payroll: {
    list: (params?: {
      period_start?: string;
      period_end?: string;
      /** Matches guard name or either period date, server-side. */
      search?: string;
    } & WorkFilterParams): Promise<Payroll[]> => {
      const q = appendWorkFilters(new URLSearchParams(), params);
      if (params?.period_start) q.append('period_start', params.period_start);
      if (params?.period_end) q.append('period_end', params.period_end);
      if (params?.search) q.append('search', params.search);
      return request<Payroll[]>(`/payroll?${q.toString()}`);
    },
    get: (id: number): Promise<Payroll> => request<Payroll>(`/payroll/${id}`),
    /** The records table as a PDF, filtered exactly as the screen filtered it. */
    exportPdf: (params?: {
      period_start?: string;
      period_end?: string;
      search?: string;
    } & WorkFilterParams): Promise<Blob> => {
      const q = appendWorkFilters(new URLSearchParams(), params);
      if (params?.period_start) q.append('period_start', params.period_start);
      if (params?.period_end) q.append('period_end', params.period_end);
      if (params?.search) q.append('search', params.search);
      const qs = q.toString();
      return requestBlob(`/payroll/export/pdf${qs ? `?${qs}` : ''}`);
    },
    /** Employee hours & pay as a PDF; with guard_id it is that breakdown alone. */
    previewPdf: (
      period_start: string,
      period_end: string,
      guard_id?: number,
      filters?: WorkFilterParams
    ): Promise<Blob> => {
      const q = appendWorkFilters(new URLSearchParams({ period_start, period_end }), {
        ...filters,
        guard_id,
      });
      return requestBlob(`/payroll/preview/pdf?${q.toString()}`);
    },
    /** Omit guard_id for every employee. */
    preview: (
      period_start: string,
      period_end: string,
      guard_id?: number,
      filters?: WorkFilterParams
    ): Promise<PayrollPreview> => {
      const q = appendWorkFilters(new URLSearchParams({ period_start, period_end }), {
        ...filters,
        guard_id,
      });
      return request<PayrollPreview>(`/payroll/preview?${q.toString()}`);
    },
    create: (data: Partial<Payroll>): Promise<Payroll> => request<Payroll>('/payroll', { method: 'POST', body: JSON.stringify(data) }),
    calculate: (guard_id: number, period_start: string, period_end: string): Promise<Payroll> =>
      request<Payroll>(`/payroll/calculate?guard_id=${guard_id}&period_start=${period_start}&period_end=${period_end}`, { method: 'POST' }),
    calculateBatch: (data: {
      mode: 'employee' | 'site' | 'client' | 'rota' | 'filter';
      period_start: string;
      period_end: string;
      rota_plan_id?: number;
    } & WorkFilterParams): Promise<Payroll[]> =>
      request<Payroll[]>('/payroll/calculate-batch', { method: 'POST', body: JSON.stringify(data) }),
    update: (
      id: number,
      data: Partial<Pick<Payroll, 'period_start' | 'period_end' | 'total_hours' | 'hourly_rate' | 'bank_amount' | 'cash_amount' | 'allowance_total' | 'payment_mode'>>
    ): Promise<Payroll> => request<Payroll>(`/payroll/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: number): Promise<void> => request<void>(`/payroll/${id}`, { method: 'DELETE' }),
    /** Approve, mark processed or reopen several records at once. */
    setStatus: (ids: number[], status: 'pending' | 'approved' | 'processed'): Promise<Payroll[]> =>
      request<Payroll[]>('/payroll/status', { method: 'POST', body: JSON.stringify({ ids, status }) }),
  },
  invoices: {
    list: (params?: {
      status?: string;
      status_group?: 'unpaid' | 'draft' | 'all';
      due_from?: string;
      due_to?: string;
      search?: string;
    } & WorkFilterParams): Promise<Invoice[]> => {
      const q = appendWorkFilters(new URLSearchParams(), params);
      if (params?.status) q.append('status', params.status);
      if (params?.status_group && params.status_group !== 'all') q.append('status_group', params.status_group);
      if (params?.due_from) q.append('due_from', params.due_from);
      if (params?.due_to) q.append('due_to', params.due_to);
      if (params?.search) q.append('search', params.search);
      const qs = q.toString();
      return request<Invoice[]>(`/invoices${qs ? `?${qs}` : ''}`);
    },
    get: (id: number): Promise<Invoice> => request<Invoice>(`/invoices/${id}`),
    pdf: (id: number): Promise<Blob> => requestBlob(`/invoices/${id}/pdf`),
    statement: (params: StatementParams): Promise<import('./types').InvoiceStatement> =>
      request<import('./types').InvoiceStatement>(`/invoices/statement?${statementQuery(params)}`),
    statementPdf: (params: StatementParams): Promise<Blob> =>
      requestBlob(`/invoices/statement/pdf?${statementQuery(params)}`),
    /** The statement email as it would be sent; sends nothing. */
    statementEmailPreview: (params: StatementParams, message: string): Promise<{ subject: string; body: string }> =>
      request(`/invoices/statement/email-preview?${statementQuery(params)}`, {
        method: 'POST',
        body: JSON.stringify({ message: message.trim() || null }),
      }),
    /** Emails the statement PDF to `to`. */
    sendStatement: (
      params: StatementParams,
      to: string,
      cc: string[] = [],
      message?: string,
      subject?: string
    ): Promise<{ message: string; recipient: string }> =>
      request(`/invoices/statement/send?${statementQuery(params)}`, {
        method: 'POST',
        body: JSON.stringify({
          to: to || null,
          cc,
          message: message?.trim() || null,
          subject: subject?.trim() || null,
        }),
      }),
    audit: (id: number): Promise<import('./types').InvoiceAuditEntry[]> =>
      request<import('./types').InvoiceAuditEntry[]>(`/invoices/${id}/audit`),
    patch: (
      id: number,
      data: {
        due_date?: string | null;
        invoice_date?: string | null;
        invoice_number?: string | null;
        po_number?: string | null;
        notes?: string | null;
        rota_review?: string | null;
        client_bank_account_id?: number | null;
        company_bank_account_id?: number;
        client_id?: number;
        site_id?: number;
        contractor_id?: string;
        currency?: string;
        tax_rate?: number;
        status?: string;
        period_start?: string;
        period_end?: string;
        column_headers?: Record<string, string> | null;
      }
    ): Promise<Invoice> => request<Invoice>(`/invoices/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    updateLine: (
      invoiceId: number,
      lineId: number,
      data: {
        site_id?: number | null;
        guard_id?: number | null;
        shift_date?: string | null;
        shift_start?: string | null;
        shift_end?: string | null;
        description?: string | null;
        service_detail?: string | null;
        quantity?: number | null;
        hours?: number;
        rate?: number;
        allowance_amount?: number;
        amount?: number;
      }
    ): Promise<import('./types').InvoiceLine> =>
      request<import('./types').InvoiceLine>(`/invoices/${invoiceId}/lines/${lineId}`, { method: 'PUT', body: JSON.stringify(data) }),
    deleteLine: (invoiceId: number, lineId: number): Promise<void> =>
      request<void>(`/invoices/${invoiceId}/lines/${lineId}`, { method: 'DELETE' }),
    /** Stores the order the lines print in; `lineIds` is every line, first to last. */
    orderLines: (invoiceId: number, lineIds: number[]): Promise<Invoice> =>
      request<Invoice>(`/invoices/${invoiceId}/line-order`, { method: 'PUT', body: JSON.stringify({ line_ids: lineIds }) }),
    create: (data: Record<string, unknown>): Promise<Invoice> =>
      request<Invoice>('/invoices', { method: 'POST', body: JSON.stringify(data) }),
    /** Next number in a client's (or billed site's) own sequence; null before the first one is typed. */
    nextNumber: (params: { client_id?: number; site_id?: number; contractor_id?: string }): Promise<{ next_number: string | null; last_number: string | null; last_bank?: string | null }> => {
      const q = new URLSearchParams();
      if (params.client_id) q.set('client_id', String(params.client_id));
      if (params.site_id) q.set('site_id', String(params.site_id));
      if (params.contractor_id) q.set('contractor_id', params.contractor_id);
      // last_bank: "co:<id>" / "cl:<id>" — the account on this customer's latest invoice.
      return request<{ next_number: string | null; last_number: string | null; last_bank?: string | null }>(`/invoices/next-number?${q.toString()}`);
    },
    generate: (params: {
      period_start: string;
      period_end: string;
      force?: boolean;
      /** Client break billing: each shift's own setting, full span, or less the staff break. */
      break_mode?: 'shift' | 'without_break' | 'deduct';
      currency?: string;
      due_date?: string;
      invoice_number?: string;
      /** Bill this contractor for its sites (contractor_id only narrows the shifts). */
      bill_contractor_id?: string;
    } & WorkFilterParams): Promise<Invoice> => {
      const q = appendWorkFilters(
        new URLSearchParams({ period_start: params.period_start, period_end: params.period_end }),
        params
      );
      if (params.force) q.append('force', 'true');
      if (params.break_mode && params.break_mode !== 'shift') q.append('break_mode', params.break_mode);
      if (params.currency) q.append('currency', params.currency);
      if (params.due_date) q.append('due_date', params.due_date);
      if (params.invoice_number?.trim()) q.append('invoice_number', params.invoice_number.trim());
      if (params.bill_contractor_id) q.append('bill_contractor_id', params.bill_contractor_id);
      return request<Invoice>(`/invoices/generate?${q.toString()}`, { method: 'POST' });
    },
    /** Rebuild a rota-generated invoice's rota lines for a new period; hand-added lines stay. */
    regenerate: (id: number, body: { period_start: string; period_end: string }): Promise<Invoice> =>
      request<Invoice>(`/invoices/${id}/regenerate`, { method: 'POST', body: JSON.stringify(body) }),
    revertPayments: (id: number): Promise<Invoice> =>
      request<Invoice>(`/invoices/${id}/revert-payments`, { method: 'POST' }),
    /** `notify: false` changes the status without the automatic email / SMS to the client. */
    updateStatus: (id: number, status: string, notify = true): Promise<Invoice> =>
      request<Invoice>(`/invoices/${id}/status?status=${encodeURIComponent(status)}${notify ? '' : '&notify=false'}`, {
        method: 'PATCH',
      }),
    /** Emails the invoice PDF (plus any extra files) to `to` and marks a draft as sent. */
    send: (
      id: number,
      to: string,
      cc: string[] = [],
      message?: string,
      files: File[] = [],
      subject?: string
    ): Promise<{ message: string; recipient: string }> => {
      const data = JSON.stringify({
        to: to || null,
        cc,
        message: message?.trim() || null,
        subject: subject?.trim() || null,
      });
      if (!files.length) return request(`/invoices/${id}/send`, { method: 'POST', body: data });
      const form = new FormData();
      form.append('data', data);
      files.forEach((f) => form.append('files', f));
      return request(`/invoices/${id}/send-with-files`, { method: 'POST', body: form });
    },
    /** The invoice email as it would be sent; sends nothing. */
    emailPreview: (
      id: number,
      message: string,
      attachmentNames: string[]
    ): Promise<{ subject: string; body: string }> =>
      request(`/invoices/${id}/email-preview`, {
        method: 'POST',
        body: JSON.stringify({ message: message.trim() || null, attachment_names: attachmentNames }),
      }),
    receiptPdf: (id: number): Promise<Blob> => requestBlob(`/invoices/${id}/receipt/pdf`),
    sendReceipt: (id: number, to: string, cc: string[] = []): Promise<{ message: string; recipient: string }> =>
      request<{ message: string; recipient: string }>(`/invoices/${id}/send-receipt`, {
        method: 'POST',
        body: JSON.stringify({ to: to || null, cc }),
      }),
    reminderPreview: (
      id: number
    ): Promise<{ recipient: string | null; subject: string; body: string; balance: number; currency: string }> =>
      request(`/invoices/${id}/reminder-preview`),
    sendReminder: (id: number, to?: string): Promise<{ message: string; recipient: string }> =>
      request<{ message: string; recipient: string }>(`/invoices/${id}/send-reminder`, {
        method: 'POST',
        body: JSON.stringify(to ? { to } : {}),
      }),
    addLine: (
      invoiceId: number,
      data: {
        site_id?: number;
        guard_id?: number;
        shift_date?: string | null;
        shift_start?: string | null;
        shift_end?: string | null;
        description?: string | null;
        service_detail?: string | null;
        quantity?: number | null;
        hours: number;
        rate: number;
        allowance_amount?: number;
        amount?: number;
      }
    ): Promise<import('./types').InvoiceLine> =>
      request<import('./types').InvoiceLine>(`/invoices/${invoiceId}/lines`, { method: 'POST', body: JSON.stringify(data) }),
    delete: (id: number): Promise<void> => request<void>(`/invoices/${id}`, { method: 'DELETE' }),
    duplicate: (id: number): Promise<Invoice> =>
      request<Invoice>(`/invoices/${id}/duplicate`, { method: 'POST' }),
  },
  teams: {
    list: (): Promise<Team[]> => request<Team[]>('/teams'),
    get: (id: number): Promise<Team> => request<Team>(`/teams/${id}`),
    create: (data: { name: string; description?: string }): Promise<Team> =>
      request<Team>('/teams', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: number, data: { name?: string; description?: string }): Promise<Team> =>
      request<Team>(`/teams/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    /** Replaces the whole membership in one call — what Manage teams sends on save. */
    setMembers: (id: number, guard_ids: number[]): Promise<Team> =>
      request<Team>(`/teams/${id}/members`, { method: 'PUT', body: JSON.stringify({ guard_ids }) }),
    delete: (id: number): Promise<void> => request<void>(`/teams/${id}`, { method: 'DELETE' }),
  },
  absence: {
    list: (params?: {
      guard_id?: number;
      kind?: AbsenceKind;
      start_date?: string;
      end_date?: string;
      status?: string;
    }): Promise<AbsenceRecord[]> => {
      const q = new URLSearchParams();
      if (params?.guard_id) q.append('guard_id', String(params.guard_id));
      if (params?.kind) q.append('kind', params.kind);
      if (params?.start_date) q.append('start_date', params.start_date);
      if (params?.end_date) q.append('end_date', params.end_date);
      if (params?.status) q.append('status_filter', params.status);
      const qs = q.toString();
      return request<AbsenceRecord[]>(`/absence${qs ? `?${qs}` : ''}`);
    },
    /** The four cards on the Absence tab. Defaults to the employee's own leave year. */
    summary: (guard_id: number, start_date?: string, end_date?: string): Promise<AbsenceSummary> => {
      const q = new URLSearchParams({ guard_id: String(guard_id) });
      if (start_date) q.append('start_date', start_date);
      if (end_date) q.append('end_date', end_date);
      return request<AbsenceSummary>(`/absence/summary?${q.toString()}`);
    },
    create: (data: {
      guard_id: number;
      kind: AbsenceKind;
      start_date: string;
      end_date?: string;
      start_time?: string;
      end_time?: string;
      hours?: number;
      status?: string;
      reason?: string;
      notes?: string;
    }): Promise<AbsenceRecord> =>
      request<AbsenceRecord>('/absence', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: number, data: Partial<AbsenceRecord>): Promise<AbsenceRecord> =>
      request<AbsenceRecord>(`/absence/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    delete: (id: number): Promise<void> => request<void>(`/absence/${id}`, { method: 'DELETE' }),
  },
  holidays: {
    overview: (on?: string): Promise<import('./types').HolidayOverview> =>
      request(`/holidays/overview${on ? `?on=${on}` : ''}`),
    calendar: (start_date: string, end_date: string): Promise<import('./types').HolidayCalendar> =>
      request(`/holidays/calendar?start_date=${start_date}&end_date=${end_date}`),
    settings: (): Promise<{ accrual_enabled: boolean }> => request('/holidays/settings'),
    saveSettings: (data: { accrual_enabled: boolean }): Promise<{ accrual_enabled: boolean }> =>
      request('/holidays/settings', { method: 'PUT', body: JSON.stringify(data) }),
    check: (guard_id: number, start_date: string, end_date?: string): Promise<import('./types').LeaveConflict[]> =>
      request(`/holidays/check?guard_id=${guard_id}&start_date=${start_date}${end_date ? `&end_date=${end_date}` : ''}`),
    /** Rejects with 409 (detail.conflicts) when an embargo is broken and override is not set. */
    book: (data: import('./types').HolidayBookInput): Promise<{ id: number; warnings: import('./types').LeaveConflict[] }> =>
      request('/holidays/book', { method: 'POST', body: JSON.stringify(data) }),
    decide: (id: number, status: 'approved' | 'declined', override = false): Promise<{ id: number; status: string }> =>
      request(`/holidays/requests/${id}/decision`, { method: 'POST', body: JSON.stringify({ status, override }) }),
    embargoes: (): Promise<import('./types').LeaveEmbargo[]> => request('/holidays/embargoes'),
    createEmbargo: (data: import('./types').LeaveEmbargoInput): Promise<import('./types').LeaveEmbargo> =>
      request('/holidays/embargoes', { method: 'POST', body: JSON.stringify(data) }),
    updateEmbargo: (id: number, data: import('./types').LeaveEmbargoInput): Promise<import('./types').LeaveEmbargo> =>
      request(`/holidays/embargoes/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    deleteEmbargo: (id: number): Promise<void> => request<void>(`/holidays/embargoes/${id}`, { method: 'DELETE' }),
    toil: (guard_id?: number): Promise<import('./types').ToilEntry[]> =>
      request(`/holidays/toil${guard_id ? `?guard_id=${guard_id}` : ''}`),
    addToil: (data: { guard_id: number; hours: number; earned_on?: string; reason?: string }): Promise<import('./types').ToilEntry> =>
      request('/holidays/toil', { method: 'POST', body: JSON.stringify(data) }),
    deleteToil: (id: number): Promise<void> => request<void>(`/holidays/toil/${id}`, { method: 'DELETE' }),
  },
  expenses: {
    meta: (): Promise<ExpenseMeta> => request<ExpenseMeta>('/expenses/meta'),
    remittancePdf: (id: number): Promise<Blob> => requestBlob(`/expenses/${id}/remittance/pdf`),
    sendRemittance: (id: number, to: string): Promise<{ message: string; recipient: string }> =>
      request<{ message: string; recipient: string }>(`/expenses/${id}/send-remittance`, {
        method: 'POST',
        body: JSON.stringify({ to: to || null }),
      }),
    list: (params?: {
      start_date?: string;
      end_date?: string;
      category?: string;
      payment_status?: string;
    }): Promise<Expense[]> => {
      const q = new URLSearchParams();
      if (params?.start_date) q.append('start_date', params.start_date);
      if (params?.end_date) q.append('end_date', params.end_date);
      if (params?.category) q.append('category', params.category);
      if (params?.payment_status) q.append('payment_status', params.payment_status);
      const qs = q.toString();
      return request<Expense[]>(`/expenses${qs ? `?${qs}` : ''}`);
    },
    get: (id: number): Promise<Expense> => request<Expense>(`/expenses/${id}`),
    create: (data: {
      expense_date: string;
      category: string;
      vendor_id?: number;
      vendor_name?: string;
      contractor_id?: string | null;
      client_id?: number | null;
      reference_number?: string;
      description?: string;
      amount_ex_vat: number;
      vat_exempt?: boolean;
      payment_method?: string;
      payment_status?: string;
    }): Promise<Expense> => request<Expense>('/expenses', { method: 'POST', body: JSON.stringify(data) }),
    update: (
      id: number,
      data: Partial<{
        expense_date: string;
        category: string;
        vendor_id: number | null;
        vendor_name: string;
        contractor_id: string | null;
        client_id: number | null;
        reference_number: string;
        description: string;
        amount_ex_vat: number;
        vat_exempt: boolean;
        payment_method: string;
        payment_status: string;
      }>
    ): Promise<Expense> => request<Expense>(`/expenses/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: number): Promise<void> => request<void>(`/expenses/${id}`, { method: 'DELETE' }),
    dashboard: (start_date: string, end_date: string): Promise<ExpenseDashboard> =>
      request<ExpenseDashboard>(`/expenses/dashboard?start_date=${start_date}&end_date=${end_date}`),
    expenseReport: (start_date: string, end_date: string, group_by: string): Promise<ExpenseReport> =>
      request<ExpenseReport>(`/expenses/reports/expenses?start_date=${start_date}&end_date=${end_date}&group_by=${group_by}`),
    vatReport: (start_date: string, end_date: string): Promise<VatReport> =>
      request<VatReport>(`/expenses/reports/vat?start_date=${start_date}&end_date=${end_date}`),
    uploadDocument: async (id: number, file: File): Promise<Expense> => {
      const token = typeof window !== 'undefined' ? storageGet('token')?.trim() : null;
      const form = new FormData();
      form.append('file', file);
      const response = await fetch(`${API_URL}/expenses/${id}/document`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({ detail: 'Upload failed' }));
        const d = error.detail;
        const msg = typeof d === 'string' ? d : 'Upload failed';
        throw new ApiError(response.status, msg);
      }
      return response.json();
    },
    documentUrl: (id: number) => `${API_URL}/expenses/${id}/document`,
    deleteDocument: (id: number): Promise<Expense> =>
      request<Expense>(`/expenses/${id}/document`, { method: 'DELETE' }),
  },
  customerReceipts: {
    list: (): Promise<{ invoice_receipts: import('./types').InvoiceReceiptRow[]; custom_receipts: import('./types').CustomReceipt[] }> =>
      request('/client-receipts'),
    get: (id: number): Promise<import('./types').CustomReceipt> => request(`/client-receipts/custom/${id}`),
    create: (data: import('./types').CustomReceiptInput): Promise<import('./types').CustomReceipt> =>
      request('/client-receipts/custom', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: number, data: import('./types').CustomReceiptInput): Promise<import('./types').CustomReceipt> =>
      request(`/client-receipts/custom/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: number): Promise<void> => request<void>(`/client-receipts/custom/${id}`, { method: 'DELETE' }),
    pdf: (id: number): Promise<Blob> => requestBlob(`/client-receipts/custom/${id}/pdf`),
    send: (id: number, to: string, cc: string[] = []): Promise<{ message: string; recipient: string }> =>
      request(`/client-receipts/custom/${id}/send`, { method: 'POST', body: JSON.stringify({ to: to || null, cc }) }),
    nextNumber: (clientId?: number | null): Promise<{ next_number: string; last_number: string | null }> =>
      request(`/client-receipts/next-number${clientId ? `?client_id=${clientId}` : ''}`),
    remind: (id: number, to: string, cc: string[] = []): Promise<{ message: string; recipient: string }> =>
      request(`/client-receipts/custom/${id}/remind`, { method: 'POST', body: JSON.stringify({ to: to || null, cc }) }),
    setStatus: (
      id: number,
      status: import('./types').CustomReceiptStatus,
      amount_paid: number | null = null
    ): Promise<import('./types').CustomReceipt> =>
      request(`/client-receipts/custom/${id}/status`, { method: 'POST', body: JSON.stringify({ status, amount_paid }) }),
  },
  vendors: {
    list: (): Promise<import('./types').Vendor[]> => request<import('./types').Vendor[]>('/vendors'),
    create: (data: Partial<import('./types').Vendor>): Promise<import('./types').Vendor> =>
      request<import('./types').Vendor>('/vendors', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: number, data: Partial<import('./types').Vendor>): Promise<import('./types').Vendor> =>
      request<import('./types').Vendor>(`/vendors/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    delete: (id: number): Promise<void> => request<void>(`/vendors/${id}`, { method: 'DELETE' }),
  },
  fixedExpenses: {
    list: (): Promise<import('./types').FixedExpense[]> =>
      request<import('./types').FixedExpense[]>('/fixed-expenses'),
    create: (data: Partial<import('./types').FixedExpense>): Promise<{ id: number }> =>
      request<{ id: number }>('/fixed-expenses', { method: 'POST', body: JSON.stringify(data) }),
    setStatus: (id: number, status: string): Promise<{ id: number; status: string }> =>
      request<{ id: number; status: string }>(`/fixed-expenses/${id}/status?status=${encodeURIComponent(status)}`, {
        method: 'PATCH',
      }),
    delete: (id: number): Promise<void> => request<void>(`/fixed-expenses/${id}`, { method: 'DELETE' }),
  },
  recurringInvoices: {
    list: (): Promise<import('./types').RecurringInvoice[]> =>
      request<import('./types').RecurringInvoice[]>('/recurring-invoices'),
    create: (data: Partial<import('./types').RecurringInvoice> & { template_json?: string }): Promise<{ id: number }> =>
      request<{ id: number }>('/recurring-invoices', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: number, data: Partial<import('./types').RecurringInvoice> & { template_json?: string }): Promise<{ id: number }> =>
      request<{ id: number }>(`/recurring-invoices/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    setStatus: (id: number, status: string): Promise<{ id: number; status: string }> =>
      request<{ id: number; status: string }>(
        `/recurring-invoices/${id}/status?status=${encodeURIComponent(status)}`,
        { method: 'PATCH' }
      ),
    delete: (id: number): Promise<void> => request<void>(`/recurring-invoices/${id}`, { method: 'DELETE' }),
  },
  accounts: {
    list: (): Promise<import('./types').Account[]> => request<import('./types').Account[]>('/accounts'),
    create: (data: {
      code: string;
      name: string;
      account_type: string;
      parent_id?: number | null;
      status?: string;
    }): Promise<import('./types').Account> =>
      request<import('./types').Account>('/accounts', { method: 'POST', body: JSON.stringify(data) }),
    update: (
      id: number,
      data: Partial<{ code: string; name: string; account_type: string; status: string }>
    ): Promise<import('./types').Account> =>
      request<import('./types').Account>(`/accounts/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    delete: (id: number): Promise<void> => request<void>(`/accounts/${id}`, { method: 'DELETE' }),
    trialBalance: (params?: { date_from?: string; date_to?: string }): Promise<import('./types').TrialBalanceRow[]> => {
      const q = new URLSearchParams();
      if (params?.date_from) q.set('date_from', params.date_from);
      if (params?.date_to) q.set('date_to', params.date_to);
      const s = q.toString();
      return request<import('./types').TrialBalanceRow[]>(`/accounts/reports/trial-balance${s ? `?${s}` : ''}`);
    },
    profitLoss: (params?: { date_from?: string; date_to?: string }): Promise<import('./types').ProfitLossReport> => {
      const q = new URLSearchParams();
      if (params?.date_from) q.set('date_from', params.date_from);
      if (params?.date_to) q.set('date_to', params.date_to);
      const s = q.toString();
      return request<import('./types').ProfitLossReport>(`/accounts/reports/profit-loss${s ? `?${s}` : ''}`);
    },
    balanceSheet: (params?: { as_of?: string }): Promise<import('./types').BalanceSheetReport> => {
      const q = new URLSearchParams();
      if (params?.as_of) q.set('as_of', params.as_of);
      const s = q.toString();
      return request<import('./types').BalanceSheetReport>(`/accounts/reports/balance-sheet${s ? `?${s}` : ''}`);
    },
    cashFlow: (params?: { date_from?: string; date_to?: string }): Promise<import('./types').CashFlowReport> => {
      const q = new URLSearchParams();
      if (params?.date_from) q.set('date_from', params.date_from);
      if (params?.date_to) q.set('date_to', params.date_to);
      const s = q.toString();
      return request<import('./types').CashFlowReport>(`/accounts/reports/cash-flow${s ? `?${s}` : ''}`);
    },
    generalLedger: (params?: {
      account_id?: number;
      date_from?: string;
      date_to?: string;
    }): Promise<import('./types').GeneralLedgerRow[]> => {
      const q = new URLSearchParams();
      if (params?.account_id) q.set('account_id', String(params.account_id));
      if (params?.date_from) q.set('date_from', params.date_from);
      if (params?.date_to) q.set('date_to', params.date_to);
      const s = q.toString();
      return request<import('./types').GeneralLedgerRow[]>(`/accounts/reports/general-ledger${s ? `?${s}` : ''}`);
    },
    arAging: (params?: { as_of?: string }): Promise<import('./types').AgingReport> => {
      const q = new URLSearchParams();
      if (params?.as_of) q.set('as_of', params.as_of);
      const s = q.toString();
      return request<import('./types').AgingReport>(`/accounts/reports/ar-aging${s ? `?${s}` : ''}`);
    },
    apAging: (params?: { as_of?: string }): Promise<import('./types').AgingReport> => {
      const q = new URLSearchParams();
      if (params?.as_of) q.set('as_of', params.as_of);
      const s = q.toString();
      return request<import('./types').AgingReport>(`/accounts/reports/ap-aging${s ? `?${s}` : ''}`);
    },
  },
  company: {
    profile: (): Promise<import('./types').CompanyProfile> => request<import('./types').CompanyProfile>('/company/profile'),
    updateProfile: (data: Partial<import('./types').CompanyProfile>): Promise<import('./types').CompanyProfile> =>
      request<import('./types').CompanyProfile>('/company/profile', { method: 'PATCH', body: JSON.stringify(data) }),
    bankAccounts: (): Promise<import('./types').CompanyBankAccount[]> =>
      request<import('./types').CompanyBankAccount[]>('/company/bank-accounts'),
    createBankAccount: (data: Partial<import('./types').CompanyBankAccount>): Promise<import('./types').CompanyBankAccount> =>
      request<import('./types').CompanyBankAccount>('/company/bank-accounts', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    updateBankAccount: (
      accountId: number,
      data: Partial<import('./types').CompanyBankAccount>
    ): Promise<import('./types').CompanyBankAccount> =>
      request<import('./types').CompanyBankAccount>(`/company/bank-accounts/${accountId}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    setDefaultBankAccount: (accountId: number): Promise<import('./types').CompanyBankAccount> =>
      request<import('./types').CompanyBankAccount>(`/company/bank-accounts/${accountId}/default`, {
        method: 'POST',
      }),
    deleteBankAccount: (accountId: number): Promise<void> =>
      request<void>(`/company/bank-accounts/${accountId}`, { method: 'DELETE' }),
    uploadLogo: async (file: File): Promise<import('./types').CompanyProfile> => {
      const token = typeof window !== 'undefined' ? storageGet('token')?.trim() : null;
      const form = new FormData();
      form.append('file', file);
      const response = await fetch(`${API_URL}/company/logo`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({ detail: 'Upload failed' }));
        const d = error.detail;
        const msg = typeof d === 'string' ? d : 'Upload failed';
        throw new ApiError(response.status, msg);
      }
      return response.json();
    },
  },
  allowances: {
    list: (): Promise<Allowance[]> => request<Allowance[]>('/allowances'),
    get: (id: number): Promise<Allowance> => request<Allowance>(`/allowances/${id}`),
    create: (data: Omit<Allowance, 'id' | 'company_id' | 'created_at'>): Promise<Allowance> =>
      request<Allowance>('/allowances', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: number, data: Partial<Omit<Allowance, 'id' | 'company_id' | 'created_at'>>): Promise<Allowance> =>
      request<Allowance>(`/allowances/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: number): Promise<void> => request<void>(`/allowances/${id}`, { method: 'DELETE' }),
  },
  specialDays: {
    list: (params?: { start_date?: string; end_date?: string }): Promise<SpecialDay[]> => {
      const q = new URLSearchParams();
      if (params?.start_date) q.append('start_date', params.start_date);
      if (params?.end_date) q.append('end_date', params.end_date);
      const qs = q.toString();
      return request<SpecialDay[]>(`/special-days${qs ? `?${qs}` : ''}`);
    },
    create: (data: { date: string; label: string }): Promise<SpecialDay> =>
      request<SpecialDay>('/special-days', { method: 'POST', body: JSON.stringify(data) }),
    delete: (id: number): Promise<void> => request<void>(`/special-days/${id}`, { method: 'DELETE' }),
    seedUk: (year: number): Promise<{ added: number; year: number }> =>
      request<{ added: number; year: number }>('/special-days/seed-uk', { method: 'POST', body: JSON.stringify({ year }) }),
  },
  receipts: {
    public: (refId: string): Promise<ReceiptPublic> =>
      request<ReceiptPublic>(`/receipts/public/${encodeURIComponent(refId)}`),
  },
  packages: {
    list: (): Promise<PlanTier[]> => request<PlanTier[]>('/subscriptions/packages'),
    features: (): Promise<import('./types').PackageFeature[]> =>
      request<import('./types').PackageFeature[]>('/subscriptions/packages/features'),
    trialConfig: (): Promise<import('./types').PublicTrialConfig> =>
      request<import('./types').PublicTrialConfig>('/subscriptions/trial-config'),
  },
  subscriptions: {
    get: (): Promise<{
      subscription_tier?: string;
      billing_cycle?: string;
      subscription_status?: string;
      subscription_end?: string;
    }> => request('/subscriptions'),
    trialStatus: (): Promise<import('./types').TrialStatus> =>
      request<import('./types').TrialStatus>('/subscriptions/trial-status'),
  },
  admin: {
    dashboard: (): Promise<import('./types').AdminDashboard> => request<import('./types').AdminDashboard>('/admin/dashboard'),
    companies: (): Promise<import('./types').Company[]> => request<import('./types').Company[]>('/admin/companies'),
    company: (id: number): Promise<import('./types').Company> => request<import('./types').Company>(`/admin/companies/${id}`),
    patchCompany: (
      id: number,
      data: {
        name?: string;
        subscription_tier?: string;
        subscription_status?: string;
        subscription_end?: string;
        billing_cycle?: string;
        max_users?: number | null;
        enabled_modules?: Record<string, boolean>;
      }
    ): Promise<import('./types').Company> =>
      request<import('./types').Company>(`/admin/companies/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    patchCompanyModules: (id: number, enabled_modules: Record<string, boolean>): Promise<import('./types').Company> =>
      request<import('./types').Company>(`/admin/companies/${id}/modules`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled_modules }),
      }),
    users: (): Promise<AdminUserListItem[]> => request<AdminUserListItem[]>('/admin/users'),
    patchUserActive: (id: number, is_active: boolean): Promise<AdminUserListItem> =>
      request<AdminUserListItem>(`/admin/users/${id}/active`, { method: 'PATCH', body: JSON.stringify({ is_active }) }),
    archiveUser: (id: number): Promise<AdminUserListItem> =>
      request<AdminUserListItem>(`/admin/users/${id}`, { method: 'DELETE' }),
    invoices: (params?: { company_id?: number; status?: string }): Promise<import('./types').SubscriptionInvoice[]> => {
      const q = new URLSearchParams();
      if (params?.company_id) q.append('company_id', params.company_id.toString());
      if (params?.status) q.append('status', params.status);
      const qs = q.toString();
      return request<import('./types').SubscriptionInvoice[]>(`/admin/invoices${qs ? `?${qs}` : ''}`);
    },
    invoice: (id: number): Promise<import('./types').SubscriptionInvoice> =>
      request<import('./types').SubscriptionInvoice>(`/admin/invoices/${id}`),
    patchInvoiceStatus: (id: number, status: string): Promise<import('./types').SubscriptionInvoice> =>
      request<import('./types').SubscriptionInvoice>(`/admin/invoices/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      }),
    recordInvoicePayment: (id: number, amount: number): Promise<import('./types').SubscriptionInvoice> =>
      request<import('./types').SubscriptionInvoice>(`/admin/invoices/${id}/payment`, {
        method: 'POST',
        body: JSON.stringify({ amount }),
      }),
    sendInvoiceEmail: (id: number): Promise<import('./types').SubscriptionInvoice> =>
      request<import('./types').SubscriptionInvoice>(`/admin/invoices/${id}/send-email`, { method: 'POST' }),
    generateInvoices: (): Promise<{ created: number }> => request<{ created: number }>('/admin/invoices/generate', { method: 'POST' }),
    loginLogs: (company_id?: number): Promise<import('./types').LoginLog[]> => {
      const q = company_id ? `?company_id=${company_id}` : '';
      return request<import('./types').LoginLog[]>(`/admin/login-logs${q}`);
    },
    auditLogs: (params?: {
      company_id?: number;
      actor_user_id?: number;
      action?: string;
      target_type?: string;
      limit?: number;
      offset?: number;
    }): Promise<import('./types').PlatformAuditLog[]> => {
      const q = new URLSearchParams();
      if (params?.company_id) q.append('company_id', String(params.company_id));
      if (params?.actor_user_id) q.append('actor_user_id', String(params.actor_user_id));
      if (params?.action) q.append('action', params.action);
      if (params?.target_type) q.append('target_type', params.target_type);
      if (params?.limit) q.append('limit', String(params.limit));
      if (params?.offset) q.append('offset', String(params.offset));
      const qs = q.toString();
      return request<import('./types').PlatformAuditLog[]>(`/admin/audit-logs${qs ? `?${qs}` : ''}`);
    },
    payments: (company_id?: number): Promise<AdminPayment[]> => {
      const q = company_id ? `?company_id=${company_id}` : '';
      return request<AdminPayment[]>(`/admin/payments${q}`);
    },
    packages: (): Promise<PlanTier[]> => request<PlanTier[]>('/admin/packages'),
    packageFeatures: (): Promise<import('./types').PackageFeature[]> =>
      request<import('./types').PackageFeature[]>('/admin/packages/features'),
    addPackageFeature: (data: {
      key: string;
      label: string;
      description?: string;
      group?: string;
    }): Promise<import('./types').PackageFeature> =>
      request<import('./types').PackageFeature>('/admin/packages/features', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    deletePackageFeature: (key: string): Promise<void> =>
      request<void>(`/admin/packages/features/${key}`, { method: 'DELETE' }),
    createPackage: (data: {
      tier: string;
      name: string;
      description?: string;
      price_gbp: number;
      max_guards?: number | null;
      max_sites?: number | null;
      max_users?: number | null;
      features?: Record<string, boolean>;
      trial_days?: number;
    }): Promise<PlanTier> => request<PlanTier>('/admin/packages', { method: 'POST', body: JSON.stringify(data) }),
    deletePackage: (tier: string): Promise<void> =>
      request<void>(`/admin/packages/${tier}`, { method: 'DELETE' }),
    patchPackage: (
      tier: string,
      data: {
        name?: string;
        description?: string;
        price_gbp?: number;
        max_guards?: number | null;
        max_sites?: number | null;
        max_users?: number | null;
        features?: Record<string, boolean>;
        remove_features?: string[];
        trial_days?: number;
      }
    ): Promise<PlanTier> =>
      request<PlanTier>(`/admin/packages/${tier}`, { method: 'PATCH', body: JSON.stringify(data) }),
    smtp: (): Promise<import('./types').SmtpConfig> => request<import('./types').SmtpConfig>('/admin/smtp'),
    patchSmtp: (data: {
      mail_server?: string;
      mail_port?: number;
      mail_username?: string;
      mail_password?: string;
      mail_from?: string;
      mail_from_name?: string;
      mail_use_tls?: boolean;
    }) => request<import('./types').SmtpConfig>('/admin/smtp', { method: 'PATCH', body: JSON.stringify(data) }),
    testSmtp: (to_email: string) =>
      request<{ ok: boolean; code: string; message: string; mail_server?: string; mail_port?: number }>(
        '/admin/smtp/test',
        { method: 'POST', body: JSON.stringify({ to_email }) }
      ),
    receipts: (): Promise<SubscriptionReceipt[]> => request<SubscriptionReceipt[]>('/admin/receipts'),
    markReceiptPaid: (id: number): Promise<SubscriptionReceipt> =>
      request<SubscriptionReceipt>(`/admin/receipts/${id}/mark-paid`, { method: 'POST' }),
    voidReceipt: (id: number): Promise<SubscriptionReceipt> =>
      request<SubscriptionReceipt>(`/admin/receipts/${id}/void`, { method: 'POST' }),
    admins: (): Promise<AdminUserDetail[]> => request<AdminUserDetail[]>('/admin/admins'),
    admin: (id: number): Promise<AdminUserDetail> => request<AdminUserDetail>(`/admin/admins/${id}`),
    patchSidebar: (id: number, sidebar_modules: string[]): Promise<AdminUserDetail> =>
      request<AdminUserDetail>(`/admin/admins/${id}/sidebar`, {
        method: 'PATCH',
        body: JSON.stringify({ sidebar_modules }),
      }),
    resetPassword: (id: number, new_password: string): Promise<AdminUserDetail> =>
      request<AdminUserDetail>(`/admin/admins/${id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ new_password }),
      }),
    dashboardExtended: (): Promise<import('./types').AdminDashboard> =>
      request<import('./types').AdminDashboard>('/admin/dashboard/extended'),
    hq: (): Promise<import('./types').AdminHqSnapshot> =>
      request<import('./types').AdminHqSnapshot>('/admin/hq'),
    opsHealth: (): Promise<import('./types').OpsHealth> =>
      request<import('./types').OpsHealth>('/admin/ops/health'),
    myPermissions: (): Promise<{ permissions: string[]; user_id: number }> =>
      request<{ permissions: string[]; user_id: number }>('/admin/me/permissions'),
    search: (q: string, limit?: number): Promise<import('./types').GlobalSearchResult> => {
      const params = new URLSearchParams({ q });
      if (limit != null) params.append('limit', String(limit));
      return request<import('./types').GlobalSearchResult>(`/admin/search?${params}`);
    },
    companySupportView: (id: number): Promise<import('./types').TenantSupportView> =>
      request<import('./types').TenantSupportView>(`/admin/companies/${id}/support-view`),
    setAccountStatus: (id: number, data: { status: string; reason?: string }) =>
      request<{ id: number; account_status?: string; subscription_status?: string }>(
        `/admin/companies/${id}/account-status`,
        { method: 'POST', body: JSON.stringify(data) }
      ),
    grantTempAccess: (id: number, reason: string) =>
      request<Record<string, unknown>>(`/admin/companies/${id}/temp-access`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }),
    subscriptionAction: (
      id: number,
      data: { action: string; tier?: string; billing_cycle?: string; note?: string }
    ): Promise<import('./types').Company> =>
      request<import('./types').Company>(`/admin/companies/${id}/subscription-action`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    trialsConfig: (): Promise<import('./types').TrialConfig> =>
      request<import('./types').TrialConfig>('/admin/trials/config'),
    putTrialsConfig: (data: Partial<import('./types').TrialConfig>): Promise<import('./types').TrialConfig> =>
      request<import('./types').TrialConfig>('/admin/trials/config', {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    trials: (params?: { status?: string; company_id?: number }): Promise<import('./types').TrialPeriod[]> => {
      const q = new URLSearchParams();
      if (params?.status) q.append('status', params.status);
      if (params?.company_id != null) q.append('company_id', String(params.company_id));
      const qs = q.toString();
      return request<import('./types').TrialPeriod[]>(`/admin/trials${qs ? `?${qs}` : ''}`);
    },
    trial: (id: number): Promise<import('./types').TrialPeriod> =>
      request<import('./types').TrialPeriod>(`/admin/trials/${id}`),
    startCompanyTrial: (
      companyId: number,
      data?: { duration_days?: number; notes?: string; force?: boolean }
    ): Promise<import('./types').TrialPeriod> =>
      request<import('./types').TrialPeriod>(`/admin/companies/${companyId}/trials`, {
        method: 'POST',
        body: JSON.stringify(data || {}),
      }),
    extendTrial: (
      id: number,
      data: { extension_days: number; reason: string }
    ): Promise<import('./types').TrialPeriod> =>
      request<import('./types').TrialPeriod>(`/admin/trials/${id}/extend`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    companyTrials: (companyId: number): Promise<import('./types').CompanyTrialsResponse> =>
      request<import('./types').CompanyTrialsResponse>(`/admin/companies/${companyId}/trials`),
    expireDueTrials: (): Promise<{ expired_trials: number; orphan_companies?: number }> =>
      request<{ expired_trials: number; orphan_companies?: number }>('/admin/trials/expire-due', {
        method: 'POST',
      }),
    tickets: (params?: {
      company_id?: number;
      status?: string;
      priority?: string;
      assigned_to_user_id?: number;
    }): Promise<import('./types').SupportTicket[]> => {
      const q = new URLSearchParams();
      if (params?.company_id != null) q.append('company_id', String(params.company_id));
      if (params?.status) q.append('status', params.status);
      if (params?.priority) q.append('priority', params.priority);
      if (params?.assigned_to_user_id != null) q.append('assigned_to_user_id', String(params.assigned_to_user_id));
      const qs = q.toString();
      return request<import('./types').SupportTicket[]>(`/admin/tickets${qs ? `?${qs}` : ''}`);
    },
    liveSupportAvailability: () => request<Record<string, unknown>>('/admin/live-support/availability'),
    patchLiveSupportAvailability: (data: Record<string, unknown>) =>
      request<Record<string, unknown>>('/admin/live-support/availability', {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    liveSupportAgents: () => request<Record<string, unknown>[]>('/admin/live-support/agents'),
    upsertLiveSupportAgent: (data: { user_id: number; display_name: string; is_available?: boolean }) =>
      request<Record<string, unknown>>('/admin/live-support/agents', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    patchLiveSupportAgent: (id: number, is_available: boolean) =>
      request<Record<string, unknown>>(`/admin/live-support/agents/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_available }),
      }),
    liveSupportConversations: (params?: { status?: string; q?: string; limit?: number; offset?: number }) => {
      const q = new URLSearchParams();
      if (params?.status) q.set('status', params.status);
      if (params?.q) q.set('q', params.q);
      if (params?.limit != null) q.set('limit', String(params.limit));
      if (params?.offset != null) q.set('offset', String(params.offset));
      const qs = q.toString();
      return request<{ total: number | null; items: Record<string, unknown>[] }>(
        `/admin/live-support/conversations${qs ? `?${qs}` : ''}`
      );
    },
    liveSupportConversation: (id: number) => request<Record<string, unknown>>(`/admin/live-support/conversations/${id}`),
    liveSupportReply: (id: number, body: string) =>
      request<Record<string, unknown>>(`/admin/live-support/conversations/${id}/messages`, {
        method: 'POST',
        body: JSON.stringify({ body }),
      }),
    liveSupportClose: (id: number) =>
      request<Record<string, unknown>>(`/admin/live-support/conversations/${id}/close`, { method: 'POST' }),
    liveSupportReopen: (id: number) =>
      request<Record<string, unknown>>(`/admin/live-support/conversations/${id}/reopen`, { method: 'POST' }),
    liveSupportReassign: (id: number) =>
      request<Record<string, unknown>>(`/admin/live-support/conversations/${id}/reassign`, { method: 'POST' }),
    liveSupportReport: () => request<Record<string, unknown>>('/admin/live-support/reports'),
    feedbackList: (params?: { status?: string; category?: string; company_id?: number; q?: string }) => {
      const q = new URLSearchParams();
      if (params?.status) q.append('status', params.status);
      if (params?.category) q.append('category', params.category);
      if (params?.company_id != null) q.append('company_id', String(params.company_id));
      if (params?.q) q.append('q', params.q);
      const qs = q.toString();
      return request<import('./types').FeedbackSubmission[]>(`/admin/feedback${qs ? `?${qs}` : ''}`);
    },
    feedbackGet: (id: number) => request<import('./types').FeedbackSubmission>(`/admin/feedback/${id}`),
    feedbackReply: (id: number, body: string) =>
      request<import('./types').FeedbackSubmission>(`/admin/feedback/${id}/messages`, {
        method: 'POST',
        body: JSON.stringify({ body }),
      }),
    feedbackStatus: (id: number, status: string) =>
      request<import('./types').FeedbackSubmission>(`/admin/feedback/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      }),
    feedbackDelete: (id: number) =>
      request<{ id: number; deleted: boolean }>(`/admin/feedback/${id}`, { method: 'DELETE' }),
    feedbackAttachmentUrl: (attachmentId: number) => `${API_URL}/admin/feedback/attachments/${attachmentId}/file`,
    createTicket: (data: {
      subject: string;
      body?: string;
      company_id?: number;
      category?: string;
      priority?: string;
      assigned_to_user_id?: number;
    }): Promise<import('./types').SupportTicket> =>
      request<import('./types').SupportTicket>('/admin/tickets', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    ticket: (id: number): Promise<import('./types').SupportTicket> =>
      request<import('./types').SupportTicket>(`/admin/tickets/${id}`),
    patchTicket: (
      id: number,
      data: {
        subject?: string;
        category?: string;
        priority?: string;
        status?: string;
        assigned_to_user_id?: number | null;
        company_id?: number | null;
      }
    ): Promise<import('./types').SupportTicket> =>
      request<import('./types').SupportTicket>(`/admin/tickets/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    addTicketMessage: (id: number, data: { body: string; is_internal?: boolean }): Promise<import('./types').SupportTicket> =>
      request<import('./types').SupportTicket>(`/admin/tickets/${id}/messages`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    errors: (params?: {
      company_id?: number;
      severity?: string;
      status?: string;
      source?: string;
    }): Promise<import('./types').ErrorLogItem[]> => {
      const q = new URLSearchParams();
      if (params?.company_id != null) q.append('company_id', String(params.company_id));
      if (params?.severity) q.append('severity', params.severity);
      if (params?.status) q.append('status', params.status);
      if (params?.source) q.append('source', params.source);
      const qs = q.toString();
      return request<import('./types').ErrorLogItem[]>(`/admin/errors${qs ? `?${qs}` : ''}`);
    },
    resolveError: (id: number) =>
      request<{ id: number; status: string }>(`/admin/errors/${id}/resolve`, { method: 'POST' }),
    securityEvents: (company_id?: number) => {
      const q = company_id != null ? `?company_id=${company_id}` : '';
      return request<Record<string, unknown>[]>(`/admin/security-events${q}`);
    },
    sessions: (company_id?: number): Promise<import('./types').AdminSession[]> => {
      const q = company_id != null ? `?company_id=${company_id}` : '';
      return request<import('./types').AdminSession[]>(`/admin/sessions${q}`);
    },
    revokeSession: (id: number) =>
      request<{ id: number; revoked: boolean }>(`/admin/sessions/${id}/revoke`, { method: 'POST' }),
    impersonate: (data: { user_id: number; reason: string; mode?: string }) =>
      request<{
        access_token: string;
        token_type: string;
        expires_at: string;
        target_user_id: number;
        target_email: string;
        target_name?: string;
        company_id?: number;
        mode: string;
      }>('/admin/impersonate', { method: 'POST', body: JSON.stringify(data) }),
    endImpersonate: () => request<{ ended: boolean }>('/admin/impersonate/end', { method: 'POST' }),
    featureFlags: (): Promise<import('./types').FeatureFlag[]> =>
      request<import('./types').FeatureFlag[]>('/admin/feature-flags'),
    putFeatureFlag: (
      key: string,
      data: { name?: string; description?: string; enabled?: boolean }
    ): Promise<import('./types').FeatureFlag> =>
      request<import('./types').FeatureFlag>(`/admin/feature-flags/${encodeURIComponent(key)}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    jobs: (status?: string): Promise<import('./types').BackgroundJobItem[]> => {
      const q = status ? `?status=${encodeURIComponent(status)}` : '';
      return request<import('./types').BackgroundJobItem[]>(`/admin/jobs${q}`);
    },
    retryJob: (id: number) =>
      request<{ id: number; status: string; attempts?: number }>(`/admin/jobs/${id}/retry`, { method: 'POST' }),
    cancelJob: (id: number) =>
      request<{ id: number; status: string }>(`/admin/jobs/${id}/cancel`, { method: 'POST' }),
    webhooks: (company_id?: number) => {
      const q = company_id != null ? `?company_id=${company_id}` : '';
      return request<import('./types').WebhookLogItem[]>(`/admin/webhooks${q}`);
    },
    platformRoles: () => request<import('./types').PlatformRole[]>('/admin/platform-roles'),
    config: () => request<Record<string, unknown>[]>('/admin/config'),
    putConfig: (key: string, data: { value: unknown; category?: string; is_sensitive?: boolean }) =>
      request<Record<string, unknown>>(`/admin/config/${encodeURIComponent(key)}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    notify: (data: {
      company_id?: number;
      user_id?: number;
      subject: string;
      body: string;
      channel?: string;
    }) =>
      request<{ id: number; status: string; recipient?: string | null }>('/admin/notify', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    sendResetEmail: (user_id: number) =>
      request<{ sent: boolean; email: string }>('/admin/users/send-reset-email', {
        method: 'POST',
        body: JSON.stringify({ user_id }),
      }),
    setTenantPassword: (user_id: number, new_password: string) =>
      request<{ id: number; email: string; reset: boolean }>(`/admin/users/${user_id}/set-password`, {
        method: 'POST',
        body: JSON.stringify({ new_password }),
      }),
    reportsSummary: (days?: number): Promise<import('./types').AdminReportsSummary> => {
      const q = days != null ? `?days=${days}` : '';
      return request<import('./types').AdminReportsSummary>(`/admin/reports/summary${q}`);
    },
    reportsTimeseries: (days?: number): Promise<AdminReportsTimeseries> => {
      const q = days != null ? `?days=${days}` : '';
      return request<AdminReportsTimeseries>(`/admin/reports/timeseries${q}`);
    },
    reportsExport: (days?: number): Promise<Blob> => {
      const q = days != null ? `?days=${days}` : '';
      return requestBlob(`/admin/reports/export${q}`);
    },
    tempAccess: (company_id?: number) => {
      const q = company_id != null ? `?company_id=${company_id}` : '';
      return request<Record<string, unknown>[]>(`/admin/temp-access${q}`);
    },
    apiUsage: (params?: { days?: number; company_id?: number }): Promise<ApiUsageSummary> => {
      const q = new URLSearchParams();
      if (params?.days != null) q.append('days', String(params.days));
      if (params?.company_id != null) q.append('company_id', String(params.company_id));
      const qs = q.toString();
      return request<ApiUsageSummary>(`/admin/api-usage${qs ? `?${qs}` : ''}`);
    },
    serverMonitorReport: (params?: {
      hours?: number;
      company_id?: number;
      tier?: string;
    }): Promise<import('./types').ServerMonitorReport> => {
      const q = new URLSearchParams();
      if (params?.hours != null) q.append('hours', String(params.hours));
      if (params?.company_id != null) q.append('company_id', String(params.company_id));
      if (params?.tier) q.append('tier', params.tier);
      const qs = q.toString();
      return request<import('./types').ServerMonitorReport>(
        `/admin/server-monitor/report${qs ? `?${qs}` : ''}`,
      );
    },
    serverMonitorSnapshot: (): Promise<{ id: number; captured_at?: string | null }> =>
      request<{ id: number; captured_at?: string | null }>('/admin/server-monitor/snapshot', {
        method: 'POST',
      }),
    serverMonitorThresholds: (): Promise<Record<string, number>> =>
      request<Record<string, number>>('/admin/server-monitor/thresholds'),
    putServerMonitorThresholds: (data: Record<string, number>): Promise<Record<string, number>> =>
      request<Record<string, number>>('/admin/server-monitor/thresholds', {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    serverMonitorExportCsvUrl: (params?: {
      hours?: number;
      company_id?: number;
      tier?: string;
    }): string => {
      const q = new URLSearchParams();
      if (params?.hours != null) q.append('hours', String(params.hours));
      if (params?.company_id != null) q.append('company_id', String(params.company_id));
      if (params?.tier) q.append('tier', params.tier);
      const qs = q.toString();
      return `/admin/server-monitor/export.csv${qs ? `?${qs}` : ''}`;
    },
    refunds: (params?: { company_id?: number; status?: string }): Promise<PaymentRefund[]> => {
      const q = new URLSearchParams();
      if (params?.company_id != null) q.append('company_id', String(params.company_id));
      if (params?.status) q.append('status', params.status);
      const qs = q.toString();
      return request<PaymentRefund[]>(`/admin/refunds${qs ? `?${qs}` : ''}`);
    },
    getRefund: (id: number): Promise<PaymentRefund> => request<PaymentRefund>(`/admin/refunds/${id}`),
    previewRefund: (data: {
      company_id: number;
      policy_id?: number;
      scenario_type?: string;
      invoice_id?: number;
      billing_receipt_id?: number;
      subscription_receipt_id?: number;
      requested_amount?: number;
      refund_method?: string;
      override?: boolean;
    }): Promise<RefundPreview> =>
      request<RefundPreview>('/admin/refunds/preview', { method: 'POST', body: JSON.stringify(data) }),
    createRefund: (data: {
      company_id: number;
      amount?: number;
      invoice_id?: number;
      billing_receipt_id?: number;
      subscription_receipt_id?: number;
      policy_id?: number;
      scenario_type?: string;
      reason?: string;
      notes?: string;
      refund_method?: string;
      override?: boolean;
      override_reason?: string;
      skip_approval?: boolean;
      auto_process?: boolean;
      idempotency_key?: string;
    }): Promise<PaymentRefund> =>
      request<PaymentRefund>('/admin/refunds', { method: 'POST', body: JSON.stringify(data) }),
    approveRefund: (id: number, data?: { approved_amount?: number; note?: string }) =>
      request<PaymentRefund>(`/admin/refunds/${id}/approve`, {
        method: 'POST',
        body: JSON.stringify(data || {}),
      }),
    rejectRefund: (id: number, reason: string) =>
      request<PaymentRefund>(`/admin/refunds/${id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }),
    processRefund: (id: number) =>
      request<PaymentRefund>(`/admin/refunds/${id}/process`, { method: 'POST', body: '{}' }),
    cancelRefund: (id: number, reason?: string) =>
      request<PaymentRefund>(`/admin/refunds/${id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }),
    refundPolicies: (activeOnly?: boolean): Promise<RefundPolicy[]> => {
      const q = activeOnly ? '?active_only=true' : '';
      return request<RefundPolicy[]>(`/admin/refund-policies${q}`);
    },
    createRefundPolicy: (data: Partial<RefundPolicy> & { code: string; name: string; scenario_type: string }) =>
      request<RefundPolicy>('/admin/refund-policies', { method: 'POST', body: JSON.stringify(data) }),
    updateRefundPolicy: (id: number, data: Partial<RefundPolicy>) =>
      request<RefundPolicy>(`/admin/refund-policies/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    disputeInvoice: (id: number, note?: string) =>
      request<{ id: number; status: string; invoice_number?: string }>(`/admin/invoices/${id}/dispute`, {
        method: 'POST',
        body: JSON.stringify({ note }),
      }),
    notificationTemplates: (): Promise<NotificationTemplate[]> =>
      request<NotificationTemplate[]>('/admin/notification-templates'),
    putNotificationTemplate: (
      key: string,
      data: { name?: string; channel?: string; subject?: string; body?: string; is_active?: boolean }
    ): Promise<NotificationTemplate> =>
      request<NotificationTemplate>(`/admin/notification-templates/${encodeURIComponent(key)}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    notificationLogs: (): Promise<NotificationLogItem[]> =>
      request<NotificationLogItem[]>('/admin/notification-logs'),
    uploadTicketAttachment: async (id: number, file: File) => {
      const token = typeof window !== 'undefined' ? storageGet('token')?.trim() : null;
      const form = new FormData();
      form.append('file', file);
      const response = await fetch(`${API_URL}/admin/tickets/${id}/attachments`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({ detail: 'Upload failed' }));
        const d = error.detail;
        throw new ApiError(response.status, typeof d === 'string' ? d : 'Upload failed');
      }
      return response.json();
    },
    exportCompany: (id: number, format: 'json' | 'csv' = 'json'): Promise<Blob | Record<string, unknown>> => {
      if (format === 'csv') return requestBlob(`/admin/companies/${id}/export?format=csv`);
      return request<Record<string, unknown>>(`/admin/companies/${id}/export?format=json`);
    },
    retention: (): Promise<RetentionPolicy> => request<RetentionPolicy>('/admin/compliance/retention'),
    putRetention: async (data: Partial<RetentionPolicy>): Promise<RetentionPolicy> => {
      const res = await request<RetentionPolicy | { value: RetentionPolicy }>('/admin/compliance/retention', {
        method: 'PUT',
        body: JSON.stringify(data),
      });
      return 'value' in res && res.value ? res.value : (res as RetentionPolicy);
    },
    purgeLogs: (): Promise<Record<string, unknown>> =>
      request<Record<string, unknown>>('/admin/compliance/purge', { method: 'POST' }),
    gdprDelete: (id: number, data: { confirm_name: string; hard_delete?: boolean }) =>
      request<Record<string, unknown>>(`/admin/companies/${id}/gdpr-delete`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    suspicious: (): Promise<SuspiciousEvent[]> => request<SuspiciousEvent[]>('/admin/suspicious'),
    scanSuspicious: (): Promise<{ findings: SuspiciousEvent[] }> =>
      request<{ findings: SuspiciousEvent[] }>('/admin/suspicious/scan', { method: 'POST' }),
    passwordPolicy: (): Promise<PasswordPolicy> => request<PasswordPolicy>('/admin/password-policy'),
    putPasswordPolicy: async (data: Partial<PasswordPolicy>): Promise<PasswordPolicy> => {
      const res = await request<PasswordPolicy | { value: PasswordPolicy }>('/admin/password-policy', {
        method: 'PUT',
        body: JSON.stringify(data),
      });
      return 'value' in res && res.value ? res.value : (res as PasswordPolicy);
    },
    maintenance: (): Promise<MaintenanceConfig> => request<MaintenanceConfig>('/admin/maintenance'),
    putMaintenance: async (data: { enabled: boolean; message?: string | null }): Promise<MaintenanceConfig> => {
      const res = await request<MaintenanceConfig | { value: MaintenanceConfig }>('/admin/maintenance', {
        method: 'PUT',
        body: JSON.stringify(data),
      });
      return 'value' in res && res.value ? res.value : (res as MaintenanceConfig);
    },
    platformRoleAssignments: (): Promise<PlatformRoleAssignment[]> =>
      request<PlatformRoleAssignment[]>('/admin/platform-role-assignments'),
    assignPlatformRole: (data: { user_id: number; role_slug: string }) =>
      request<{ user_id: number; role: string }>('/admin/platform-role-assignments', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    platformAdmins: (): Promise<import('./types').PlatformAdmin[]> =>
      request<import('./types').PlatformAdmin[]>('/admin/platform-admins'),
    createPlatformAdmin: (data: { email: string; full_name: string; password: string; role_slug: string }) =>
      request<{ id: number; email: string; full_name: string; role: string }>('/admin/platform-admins', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    setPlatformAdminRole: (userId: number, role_slug: string) =>
      request<{ user_id: number; role: string }>(`/admin/platform-admins/${userId}/role`, {
        method: 'PUT',
        body: JSON.stringify({ role_slug }),
      }),
    updatePlatformAdmin: (userId: number, data: { full_name?: string; password?: string }) =>
      request<{ id: number; email: string; full_name: string }>(`/admin/platform-admins/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    platformPermissions: () => request<import('./types').PlatformPermissionDef[]>('/admin/platform-permissions'),
    createPlatformRole: (data: { name: string; description?: string; permissions: string[] }) =>
      request<import('./types').PlatformRole>('/admin/platform-roles', { method: 'POST', body: JSON.stringify(data) }),
    updatePlatformRole: (slug: string, data: { name?: string; description?: string; permissions?: string[] }) =>
      request<import('./types').PlatformRole>(`/admin/platform-roles/${slug}`, { method: 'PUT', body: JSON.stringify(data) }),
    deletePlatformRole: (slug: string) => request<void>(`/admin/platform-roles/${slug}`, { method: 'DELETE' }),
    setPlatformAdminActive: (userId: number, is_active: boolean) =>
      request<{ id: number; is_active: boolean }>(`/admin/platform-admins/${userId}/active`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active }),
      }),
    syncWorkers: (): Promise<{ created: number; jobs: { job_name: string; queue: string }[] }> =>
      request<{ created: number; jobs: { job_name: string; queue: string }[] }>('/admin/jobs/sync-workers', {
        method: 'POST',
      }),
  },
  roles: {
    list: (): Promise<Role[]> => request<Role[]>('/roles'),
    create: (data: { name: string; matrix: PermissionMatrix }): Promise<Role> =>
      request<Role>('/roles', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: number, data: { name?: string; matrix?: PermissionMatrix }): Promise<Role> =>
      request<Role>(`/roles/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: number): Promise<void> => request<void>(`/roles/${id}`, { method: 'DELETE' }),
  },
  modules: {
    list: (opts?: { all_modules?: boolean }): Promise<import('./types').AppModule[]> =>
      request(`/modules${opts?.all_modules ? '?all_modules=true' : ''}`),
    create: (data: Partial<import('./types').AppModule>): Promise<import('./types').AppModule> =>
      request('/modules', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: number, data: Partial<import('./types').AppModule>): Promise<import('./types').AppModule> =>
      request(`/modules/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  },
  users: {
    list: (): Promise<CompanyUser[]> => request<CompanyUser[]>('/users'),
    get: (id: number): Promise<CompanyUser> => request<CompanyUser>(`/users/${id}`),
    create: (data: {
      email: string;
      password: string;
      full_name: string;
      role_id: number;
      client_id?: number | null;
      guard_id?: number | null;
      site_ids?: number[];
    }): Promise<CompanyUser> =>
      request<CompanyUser>('/users', {
        method: 'POST',
        body: JSON.stringify({
          email: sanitizeInput(data.email),
          password: data.password,
          full_name: sanitizeInput(data.full_name),
          role_id: data.role_id,
          // The Client and Staff roles are rejected server-side without these, and site
          // pins are how a Client login is narrowed to specific sites.
          ...(data.client_id != null ? { client_id: data.client_id } : {}),
          ...(data.guard_id != null ? { guard_id: data.guard_id } : {}),
          ...(data.site_ids !== undefined ? { site_ids: data.site_ids } : {}),
        }),
      }),
    update: (
      id: number,
      data: {
        email?: string;
        full_name?: string;
        password?: string;
        role_id?: number;
        client_id?: number | null;
        guard_id?: number | null;
        site_ids?: number[];
      }
    ): Promise<CompanyUser> =>
      request<CompanyUser>(`/users/${id}`, {
        method: 'PUT',
        body: JSON.stringify({
          ...(data.email !== undefined ? { email: sanitizeInput(data.email) } : {}),
          ...(data.full_name !== undefined ? { full_name: sanitizeInput(data.full_name) } : {}),
          ...(data.password ? { password: data.password } : {}),
          ...(data.role_id !== undefined ? { role_id: data.role_id } : {}),
          ...(data.client_id !== undefined ? { client_id: data.client_id } : {}),
          ...(data.guard_id !== undefined ? { guard_id: data.guard_id } : {}),
          // [] clears the pins back to client-wide; omitting leaves them untouched.
          ...(data.site_ids !== undefined ? { site_ids: data.site_ids } : {}),
        }),
      }),
    resetPassword: (id: number, new_password: string): Promise<CompanyUser> =>
      request<CompanyUser>(`/users/${id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ new_password }),
      }),
    delete: (id: number): Promise<void> => request<void>(`/users/${id}`, { method: 'DELETE' }),
    patchRole: (userId: number, role_id: number): Promise<CompanyUser> =>
      request<CompanyUser>(`/users/${userId}/role`, { method: 'PATCH', body: JSON.stringify({ role_id }) }),
  },
  documents: {
    list: (guard_id?: number): Promise<GuardDocument[]> => {
      const q = new URLSearchParams();
      if (guard_id) q.append('guard_id', guard_id.toString());
      return request<GuardDocument[]>(`/documents?${q.toString()}`);
    },
    create: (data: { guard_id: number; document_type: string; file_path?: string; file_name?: string; expiry_date?: string }): Promise<GuardDocument> =>
      request<GuardDocument>('/documents', { method: 'POST', body: JSON.stringify(data) }),
    upload: async (
      guard_id: number,
      document_type: string,
      files: File[],
      expiry_date?: string,
      opts?: { folder?: string; follow_up_date?: string }
    ): Promise<GuardDocument[]> => {
      const token = typeof window !== 'undefined' ? storageGet('token')?.trim() : null;
      const form = new FormData();
      form.append('guard_id', String(guard_id));
      form.append('document_type', document_type);
      if (expiry_date) form.append('expiry_date', expiry_date);
      if (opts?.folder) form.append('folder', opts.folder);
      if (opts?.follow_up_date) form.append('follow_up_date', opts.follow_up_date);
      files.forEach((f) => form.append('files', f));
      const response = await fetch(`${API_URL}/documents/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      if (response.status === 401) {
        if (typeof window !== 'undefined') {
          storageRemove('token');
          window.location.href = loginPathForSession();
        }
        throw new ApiError(401, 'Unauthorized');
      }
      if (!response.ok) {
        const error = await response.json().catch(() => ({ detail: 'Upload failed' }));
        const d = error.detail;
        const msg = typeof d === 'string' ? d : 'Upload failed';
        throw new ApiError(response.status, msg);
      }
      return response.json();
    },
    downloadUrl: (id: number) => `${API_URL}/documents/${id}/file`,
    /** Everything the Details tab shows, including whether it previews in page. */
    detail: (id: number): Promise<DocumentDetail> => request<DocumentDetail>(`/documents/${id}/detail`),
    updateSettings: (
      id: number,
      data: {
        document_type?: string;
        folder?: string | null;
        expiry_date?: string | null;
        follow_up_date?: string | null;
        visible_to_employee?: boolean;
        requires_acceptance?: boolean;
      }
    ): Promise<DocumentDetail> =>
      request<DocumentDetail>(`/documents/${id}/settings`, { method: 'PATCH', body: JSON.stringify(data) }),
    receipts: (id: number): Promise<DocumentReceipt[]> =>
      request<DocumentReceipt[]>(`/documents/${id}/receipts`),
    recordReceipt: (id: number, accept = false): Promise<DocumentReceipt> =>
      request<DocumentReceipt>(`/documents/${id}/receipts${accept ? '?accept=true' : ''}`, { method: 'POST' }),
    /** The file inline rather than as an attachment, for the in-page preview. */
    file: (id: number): Promise<Blob> => requestBlob(`/documents/${id}/preview`),
    download: (id: number): Promise<Blob> => requestBlob(`/documents/${id}/file`),
    delete: (id: number): Promise<void> => request<void>(`/documents/${id}`, { method: 'DELETE' }),
  },
  attendance: {
    list: (params?: {
      guard_id?: number;
      site_id?: number;
      start_date?: string;
      end_date?: string;
    }): Promise<Attendance[]> => {
      const q = new URLSearchParams();
      if (params?.guard_id) q.append('guard_id', params.guard_id.toString());
      if (params?.site_id) q.append('site_id', params.site_id.toString());
      if (params?.start_date) q.append('start_date', params.start_date);
      if (params?.end_date) q.append('end_date', params.end_date);
      const qs = q.toString();
      return request<Attendance[]>(`/attendance${qs ? `?${qs}` : ''}`);
    },
    whosIn: (): Promise<{ as_of: string; rows: import('./types').WhosInRow[] }> => request('/attendance/whos-in'),
    clockRules: (): Promise<{ geofence_mode: import('./types').GeofenceMode }> => request('/attendance/clock-rules'),
    setClockRules: (data: { geofence_mode: import('./types').GeofenceMode }): Promise<{ geofence_mode: import('./types').GeofenceMode }> =>
      request('/attendance/clock-rules', { method: 'PUT', body: JSON.stringify(data) }),
    siteQr: (token: string): Promise<{ site_id: number; site_name: string; shifts: import('./types').ClockQrShift[] }> =>
      request(`/attendance/site-qr/${encodeURIComponent(token)}`),
    bookWithQr: (data: {
      assignment_id: number;
      book_off: boolean;
      site_qr_token: string;
      note?: string;
      latitude?: number;
      longitude?: number;
      accuracy_m?: number;
      captured_at?: string;
    }): Promise<Attendance> => request<Attendance>('/attendance/book', { method: 'POST', body: JSON.stringify(data) }),
    // at_shift_time records the rota'd start / end (on time) instead of the current time.
    bookOn: (assignment_id: number, opts?: { at_shift_time?: boolean }): Promise<Attendance> =>
      request<Attendance>('/attendance/book', {
        method: 'POST',
        body: JSON.stringify({ assignment_id, book_off: false, at_shift_time: !!opts?.at_shift_time }),
      }),
    bookOff: (assignment_id: number, opts?: { at_shift_time?: boolean }): Promise<Attendance> =>
      request<Attendance>('/attendance/book', {
        method: 'POST',
        body: JSON.stringify({ assignment_id, book_off: true, at_shift_time: !!opts?.at_shift_time }),
      }),
    missedClocks: (params?: { start_date?: string; end_date?: string; limit?: number }) => {
      const q = new URLSearchParams();
      if (params?.start_date) q.append('start_date', params.start_date);
      if (params?.end_date) q.append('end_date', params.end_date);
      if (params?.limit) q.append('limit', String(params.limit));
      const qs = q.toString();
      return request<{
        missed_clock_in_count: number;
        missed_clock_out_count: number;
        missed_clock_ins: Array<Record<string, unknown>>;
        missed_clock_outs: Array<Record<string, unknown>>;
      }>(`/reports/missed-attendance${qs ? `?${qs}` : ''}`);
    },
    update: (
      id: number,
      data: {
        booked_at?: string | null;
        booked_off_at?: string | null;
        status?: string;
        note?: string | null;
        paid_hours?: number | null;
        client_hours?: number | null;
        cancel_reason?: string | null;
      }
    ): Promise<Attendance> =>
      request<Attendance>(`/attendance/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    upsertByShift: (data: {
      guard_id: number;
      date: string;
      shift_start: string;
      site_name: string;
      status: string;
      note?: string;
      hours?: string | number;
      /** Agreed paid hours; required when status is 'cancelled_paid' or 'last_min_cover'. */
      paid_hours?: string | number;
      /** Client billable hours; required when status is 'cancelled_paid' or 'last_min_cover'. */
      client_hours?: string | number;
      /** What happened, when status is 'cancelled' or 'cancelled_paid'. */
      cancel_reason?: string;
      /** Last-minute booking: HH:MM they got to site; recorded as the book-on time. */
      arrived_at?: string;
      /** HH:MM they clocked out (book-off). */
      clock_out?: string;
      /** Remove the recorded clock out. */
      clear_clock_out?: boolean;
    }): Promise<Attendance> =>
      request<Attendance>('/attendance/by-shift', { method: 'POST', body: JSON.stringify(data) }),
    clearByShift: (data: {
      guard_id: number;
      date: string;
      shift_start: string;
      site_name?: string;
    }): Promise<void> =>
      request<void>('/attendance/by-shift/clear', { method: 'POST', body: JSON.stringify(data) }),
    delete: (id: number): Promise<void> => request<void>(`/attendance/${id}`, { method: 'DELETE' }),
    late: (params?: { start_date?: string; end_date?: string }): Promise<Attendance[]> => {
      const q = new URLSearchParams();
      if (params?.start_date) q.append('start_date', params.start_date);
      if (params?.end_date) q.append('end_date', params.end_date);
      return request<Attendance[]>(`/attendance/late?${q.toString()}`);
    },
  },
  payments: {
    list: (params?: { invoice_id?: number }): Promise<Payment[]> => {
      const q = new URLSearchParams();
      if (params?.invoice_id) q.append('invoice_id', params.invoice_id.toString());
      return request<Payment[]>(`/payments?${q.toString()}`);
    },
    create: (data: {
      invoice_id?: number;
      amount: number;
      method: string;
      paid_at: string;
      account_id?: number;
      memo?: string;
    }): Promise<Payment> => request<Payment>('/payments', { method: 'POST', body: JSON.stringify(data) }),
    depositAccounts: (): Promise<{ id: number; code: string; name: string }[]> =>
      request<{ id: number; code: string; name: string }[]>('/payments/deposit-accounts'),
    update: (
      id: number,
      data: { invoice_id?: number | null; amount?: number; method?: string; paid_at?: string }
    ): Promise<Payment> =>
      request<Payment>(`/payments/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: number): Promise<void> => request<void>(`/payments/${id}`, { method: 'DELETE' }),
    setReviewed: (id: number, reviewed: boolean): Promise<Payment> =>
      request<Payment>(`/payments/${id}/review`, { method: 'PUT', body: JSON.stringify({ reviewed }) }),
  },
  creditNotes: {
    list: (params?: {
      invoice_id?: number;
      client_id?: number;
      status?: string;
    }): Promise<import('./types').CreditNote[]> => {
      const q = new URLSearchParams();
      if (params?.invoice_id) q.append('invoice_id', String(params.invoice_id));
      if (params?.client_id) q.append('client_id', String(params.client_id));
      if (params?.status) q.append('status', params.status);
      const qs = q.toString();
      return request<import('./types').CreditNote[]>(`/credit-notes${qs ? `?${qs}` : ''}`);
    },
    get: (id: number): Promise<import('./types').CreditNote> =>
      request<import('./types').CreditNote>(`/credit-notes/${id}`),
    create: (data: {
      invoice_id: number;
      client_id?: number | null;
      site_id?: number | null;
      credit_date?: string;
      reason?: string;
      description?: string;
      subtotal: number;
      tax_rate?: number;
      status?: string;
    }): Promise<import('./types').CreditNote> =>
      request<import('./types').CreditNote>('/credit-notes', { method: 'POST', body: JSON.stringify(data) }),
    update: (
      id: number,
      data: {
        site_id?: number | null;
        credit_date?: string;
        reason?: string;
        description?: string;
        subtotal?: number;
        tax_rate?: number;
        status?: string;
      }
    ): Promise<import('./types').CreditNote> =>
      request<import('./types').CreditNote>(`/credit-notes/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    issue: (id: number): Promise<import('./types').CreditNote> =>
      request<import('./types').CreditNote>(`/credit-notes/${id}/issue`, { method: 'POST' }),
    cancel: (id: number): Promise<import('./types').CreditNote> =>
      request<import('./types').CreditNote>(`/credit-notes/${id}/cancel`, { method: 'POST' }),
    delete: (id: number): Promise<void> => request<void>(`/credit-notes/${id}`, { method: 'DELETE' }),
  },
  rates: {
    guardRates: (guard_id: number): Promise<GuardRate[]> => request<GuardRate[]>(`/rates/guards/${guard_id}`),
    createGuardRate: (guard_id: number, data: { hourly_rate: number; effective_from: string }): Promise<GuardRate> =>
      request<GuardRate>(`/rates/guards/${guard_id}`, { method: 'POST', body: JSON.stringify(data) }),
    deleteGuardRate: (rate_id: number): Promise<void> =>
      request<void>(`/rates/guards/${rate_id}`, { method: 'DELETE' }),
    siteRates: (site_id: number): Promise<SiteRate[]> => request<SiteRate[]>(`/rates/sites/${site_id}`),
    createSiteRate: (site_id: number, data: { shift_type: string; hourly_rate: number }): Promise<SiteRate> =>
      request<SiteRate>(`/rates/sites/${site_id}`, { method: 'POST', body: JSON.stringify(data) }),
    deleteSiteRate: (rate_id: number): Promise<void> =>
      request<void>(`/rates/sites/${rate_id}`, { method: 'DELETE' }),
  },
  directoryContractors: {
    getContractors: (params?: { type?: 'main' | 'sub'; is_active?: boolean }): Promise<DirectoryContractorList[]> => {
      const q = new URLSearchParams();
      if (params?.type) q.append('type', params.type);
      if (params?.is_active !== undefined) q.append('is_active', String(params.is_active));
      const qs = q.toString();
      return request<DirectoryContractorList[]>(`/contractors${qs ? `?${qs}` : ''}`);
    },
    createContractor: (data: {
      name: string;
      type: 'main' | 'sub';
      contact_email?: string;
      contact_phone?: string;
      address?: string;
      address_line_2?: string;
      town_city?: string;
      county?: string;
      postcode?: string;
      country?: string;
    } & Partial<import('./types').ContractorExtraFields>): Promise<DirectoryContractor> => {
      const sanitized = {
        ...data,
        name: sanitizeInput(data.name),
        contact_phone: data.contact_phone ? sanitizeInput(data.contact_phone) : undefined,
        address: data.address ? sanitizeInput(data.address) : undefined,
        town_city: data.town_city ? sanitizeInput(data.town_city) : undefined,
        postcode: data.postcode ? sanitizeInput(data.postcode) : undefined,
        address_line_2: data.address_line_2 ? sanitizeInput(data.address_line_2) : undefined,
        county: data.county ? sanitizeInput(data.county) : undefined,
      };
      return request<DirectoryContractor>('/contractors', { method: 'POST', body: JSON.stringify(sanitized) });
    },
    updateContractor: (
      id: string,
      data: Partial<{
        name: string;
        type: 'main' | 'sub';
        contact_email?: string;
        contact_phone?: string;
        address?: string | null;
        address_line_2?: string | null;
        town_city?: string | null;
        county?: string | null;
        postcode?: string | null;
        country?: string | null;
        is_active?: boolean;
      } & import('./types').ContractorExtraFields>
    ): Promise<DirectoryContractor> => {
      const sanitized = Object.fromEntries(
        Object.entries(data).map(([k, v]) => [k, typeof v === 'string' ? sanitizeInput(v) : v])
      );
      return request<DirectoryContractor>(`/contractors/${id}`, { method: 'PATCH', body: JSON.stringify(sanitized) });
    },
    deactivateContractor: (id: string): Promise<DirectoryContractor> =>
      request<DirectoryContractor>(`/contractors/${id}/deactivate`, { method: 'DELETE' }),
    deleteContractor: (id: string): Promise<void> =>
      request<void>(`/contractors/${id}`, { method: 'DELETE' }),
    getContractor: (id: string): Promise<DirectoryContractor> => request<DirectoryContractor>(`/contractors/${id}`),
    getAssignments: (params?: {
      main_contractor_id?: string;
      sub_contractor_id?: string;
      site_id?: number;
    }): Promise<DirectoryContractorAssignment[]> => {
      const q = new URLSearchParams();
      if (params?.main_contractor_id) q.append('main_contractor_id', params.main_contractor_id);
      if (params?.sub_contractor_id) q.append('sub_contractor_id', params.sub_contractor_id);
      if (params?.site_id != null) q.append('site_id', params.site_id.toString());
      const qs = q.toString();
      return request<DirectoryContractorAssignment[]>(`/contractors/assignments${qs ? `?${qs}` : ''}`);
    },
    createAssignment: (data: {
      main_contractor_id: string;
      sub_contractor_id: string;
      site_id?: number;
      start_date?: string;
      end_date?: string;
      notes?: string;
    }): Promise<DirectoryContractorAssignment> =>
      request<DirectoryContractorAssignment>('/contractors/assignments', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    deleteAssignment: (id: string): Promise<void> =>
      request<void>(`/contractors/assignments/${id}`, { method: 'DELETE' }),
  },
  marketing: {
    requestDemo: (data: {
      full_name: string;
      email: string;
      company_name: string;
      industry: string;
      workforce_size: string;
      challenge: string;
      phone?: string;
      current_system?: string;
      preferred_time?: string;
    }): Promise<{ ok: boolean }> =>
      request<{ ok: boolean }>('/marketing/demo', { method: 'POST', body: JSON.stringify(data) }),
  },
  liveSupport: {
    status: () =>
      request<{
        available: boolean;
        can_queue?: boolean;
        within_hours: boolean;
        agents_online: number;
        reason?: string;
        timezone?: string;
        offline_message?: string;
        contact_email?: string | null;
        next_open_at?: string | null;
        days?: { weekday: number; label: string; enabled: boolean; start: string; end: string }[];
      }>('/live-support/status'),
    start: (data: {
      full_name: string;
      email: string;
      company_name: string;
      city: string;
      initial_message?: string;
    }) => request<Record<string, unknown>>('/live-support/conversations', { method: 'POST', body: JSON.stringify(data) }),
    get: (publicId: string, token?: string) => {
      const qs = token ? `?token=${encodeURIComponent(token)}` : '';
      return request<Record<string, unknown>>(`/live-support/conversations/${publicId}${qs}`);
    },
    send: (publicId: string, body: string, visitorToken?: string) =>
      request<Record<string, unknown>>(`/live-support/conversations/${publicId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ body, visitor_token: visitorToken || undefined }),
      }),
  },
  feedback: {
    list: (status?: string) => {
      const qs = status ? `?status=${encodeURIComponent(status)}` : '';
      return request<import('./types').FeedbackSubmission[]>(`/feedback${qs}`);
    },
    get: (id: number) => request<import('./types').FeedbackSubmission>(`/feedback/${id}`),
    reply: (id: number, body: string) =>
      request<import('./types').FeedbackSubmission>(`/feedback/${id}/messages`, {
        method: 'POST',
        body: JSON.stringify({ body }),
      }),
    create: async (data: {
      category: string;
      subject: string;
      description: string;
      diagnostic?: Record<string, unknown> | null;
      files?: File[];
    }) => {
      const token = typeof window !== 'undefined' ? storageGet('token')?.trim() : null;
      const form = new FormData();
      form.append('category', data.category);
      form.append('subject', data.subject);
      form.append('description', data.description);
      if (data.diagnostic) form.append('diagnostic_json', JSON.stringify(data.diagnostic));
      for (const f of data.files || []) {
        if (f instanceof File && f.size > 0) form.append('files', f, f.name);
      }
      const response = await fetch(`${API_URL}/feedback`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({ detail: 'Request failed' }));
        const d = error.detail;
        throw new ApiError(response.status, typeof d === 'string' ? d : detailMessage(d));
      }
      return response.json() as Promise<import('./types').FeedbackSubmission>;
    },
    attachmentUrl: (attachmentId: number) => `${API_URL}/feedback/attachments/${attachmentId}/file`,
  },
};

export { ApiError };
/** Shared plumbing for feature clients that live in their own file (e.g. lib/document-centre.ts). */
export { request as apiRequest, requestBlob as apiRequestBlob, API_URL as API_BASE_URL };
