/**
 * Options offered by the super-admin sidebar picker. Must stay in step with the API's
 * receipt_service.sidebar_default_paths(), which is derived from MODULE_SEED and
 * rejects anything not in it — a path listed here but missing there saves a 200 and is
 * silently dropped. Add the module's sidebar_path to both when you add a module.
 */
export const ALL_SIDEBAR_PATHS = [
  '/dashboard',
  '/guards',
  '/my-portal',
  '/sites',
  '/clients',
  '/leads',
  '/assignments',
  '/rota',
  '/upcoming-bookings',
  '/patrol',
  '/incidents',
  '/accident-reports',
  '/occurrence-sheets',
  '/tasks',
  '/lone-worker',
  '/attendance',
  '/holidays',
  '/documents',
  '/contractors',
  '/payroll',
  '/reports',
  '/invoices',
  '/recurring-invoices',
  '/custom-invoices',
  '/receipts',
  '/custom-receipts',
  '/payments',
  '/expenses',
  '/fixed-expenses',
  '/statements',
  '/allowances',
  '/vendors',
  '/accounts',
  '/settings/special-days',
  '/settings/roles',
  '/settings/company',
  '/settings/sms',
  '/settings/email',
  '/client-portal',
  '/client-portal/request-staff',
  '/requests',
  '/settings/billing',
  '/settings/recycle-bin',
  '/settings/feedback',
] as const;

export const SIDEBAR_LABELS: Record<string, string> = {
  '/dashboard': 'Dashboard',
  '/guards': 'Staff',
  '/sites': 'Sites',
  '/clients': 'Clients / Customers',
  '/leads': 'Leads',
  '/assignments': 'Assignments',
  '/rota': 'Rotas & Shifts',
  '/upcoming-bookings': 'Upcoming Bookings',
  '/patrol': 'Patrol',
  '/incidents': 'Incidents',
  '/accident-reports': 'Accident reports',
  '/occurrence-sheets': 'Occurrence sheets',
  '/tasks': 'Tasks',
  '/lone-worker': 'Lone worker',
  '/attendance': 'Attendance',
  '/holidays': 'Holidays',
  '/documents': 'Documents & Forms',
  '/contractors': 'Contractors',
  '/payroll': 'Payroll',
  '/reports': 'Reports',
  '/invoices': 'Invoices',
  '/statements': 'Statements',
  '/custom-invoices': 'Custom Invoice',
  '/receipts': 'Receipts',
  '/custom-receipts': 'Custom Receipts',
  '/expenses': 'Expenses',
  '/payments': 'Transactions',
  '/allowances': 'Allowances',
  '/vendors': 'Vendors',
  '/fixed-expenses': 'Fixed Expenses',
  '/recurring-invoices': 'Recurring Invoices',
  '/accounts': 'Chart of Accounts',
  '/settings/special-days': 'Special days',
  '/settings/roles': 'Roles & Permissions',
  '/settings/company': 'Company',
  '/settings/sms': 'SMS',
  '/settings/email': 'Email',
  '/client-portal': 'Portal',
  '/client-portal/request-staff': 'Request staff',
  '/requests': 'Staff requests',
  '/my-portal': 'My workspace',
  '/settings/billing': 'Billing',
  '/settings/recycle-bin': 'Recycle Bin',
  '/settings/feedback': 'Suggestions & Complaints',
};

export function sidebarPathAllowed(modules: string[] | null | undefined, href: string): boolean {
  if (href === '/dashboard') return true;
  if (!modules || modules.length === 0) return true;
  return modules.includes(href);
}

export function parsePaymentPending(err: unknown): import('./types').PaymentPendingDetail | null {
  if (!err || typeof err !== 'object') return null;
  const anyErr = err as { code?: string; detail?: unknown; message?: string };
  if (anyErr.code === 'payment_pending' && anyErr.detail && typeof anyErr.detail === 'object') {
    return anyErr.detail as import('./types').PaymentPendingDetail;
  }
  const detail =
    anyErr.detail && typeof anyErr.detail === 'object'
      ? (anyErr.detail as Record<string, unknown>)
      : (() => {
          try {
            return JSON.parse(String(anyErr.message || ''));
          } catch {
            return null;
          }
        })();
  if (!detail || detail.code !== 'payment_pending') return null;
  return detail as import('./types').PaymentPendingDetail;
}

export function parseSubscriptionRequired(err: unknown): import('./types').SubscriptionRequiredDetail | null {
  if (!err || typeof err !== 'object') return null;
  const anyErr = err as { code?: string; detail?: unknown; message?: string };
  if (anyErr.code === 'subscription_required' && anyErr.detail && typeof anyErr.detail === 'object') {
    return anyErr.detail as import('./types').SubscriptionRequiredDetail;
  }
  const detail =
    anyErr.detail && typeof anyErr.detail === 'object'
      ? (anyErr.detail as Record<string, unknown>)
      : (() => {
          try {
            return JSON.parse(String(anyErr.message || ''));
          } catch {
            return null;
          }
        })();
  if (!detail || detail.code !== 'subscription_required') return null;
  return detail as import('./types').SubscriptionRequiredDetail;
}

export function parseEmailVerificationRequired(err: unknown): { email?: string; receipt_ref?: string } | null {
  if (!err || typeof err !== 'object') return null;
  const anyErr = err as { code?: string; detail?: unknown; message?: string };
  const detail =
    anyErr.detail && typeof anyErr.detail === 'object'
      ? (anyErr.detail as Record<string, unknown>)
      : (() => {
          try {
            return JSON.parse(String(anyErr.message || ''));
          } catch {
            return null;
          }
        })();
  if (!detail || detail.code !== 'email_verification_required') return null;
  return {
    email: typeof detail.email === 'string' ? detail.email : undefined,
    receipt_ref: typeof detail.receipt_ref === 'string' ? detail.receipt_ref : undefined,
  };
}

export function parseAccountLocked(err: unknown): {
  message?: string;
  retry_after_seconds?: number;
  locked_until?: string;
  email?: string;
} | null {
  if (!err || typeof err !== 'object') return null;
  const anyErr = err as { code?: string; detail?: unknown; retryAfterSeconds?: number; message?: string };
  const detail =
    anyErr.detail && typeof anyErr.detail === 'object'
      ? (anyErr.detail as Record<string, unknown>)
      : (() => {
          try {
            return JSON.parse(String(anyErr.message || ''));
          } catch {
            return null;
          }
        })();
  if (!detail || detail.code !== 'account_locked') return null;
  return {
    message: typeof detail.message === 'string' ? detail.message : undefined,
    retry_after_seconds:
      typeof detail.retry_after_seconds === 'number'
        ? detail.retry_after_seconds
        : anyErr.retryAfterSeconds,
    locked_until: typeof detail.locked_until === 'string' ? detail.locked_until : undefined,
    email: typeof detail.email === 'string' ? detail.email : undefined,
  };
}

export function parsePasswordResetRequired(err: unknown): { message?: string; email?: string } | null {
  if (!err || typeof err !== 'object') return null;
  const anyErr = err as { code?: string; detail?: unknown; message?: string };
  const detail =
    anyErr.detail && typeof anyErr.detail === 'object'
      ? (anyErr.detail as Record<string, unknown>)
      : (() => {
          try {
            return JSON.parse(String(anyErr.message || ''));
          } catch {
            return null;
          }
        })();
  if (!detail || detail.code !== 'password_reset_required') return null;
  return {
    message: typeof detail.message === 'string' ? detail.message : undefined,
    email: typeof detail.email === 'string' ? detail.email : undefined,
  };
}
