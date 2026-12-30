export const TENANT_LOGIN_PATH = '/login';
export const SUPER_ADMIN_LOGIN_PATH = '/secret/admin/login';

const NEXT_KEY = 'controlops_login_next';

export function loginPathForSession(opts?: { role?: string | null; pathname?: string }): string {
  const role = (opts?.role || '').toLowerCase();
  const path =
    opts?.pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '');
  if (role === 'super_admin' || path.startsWith('/admin') || path.startsWith('/secret/admin')) {
    return SUPER_ADMIN_LOGIN_PATH;
  }
  // Somebody who scanned a site's QR code comes back to it after signing in.
  const next = safeNextPath(path);
  return next ? `${TENANT_LOGIN_PATH}?next=${encodeURIComponent(next)}` : TENANT_LOGIN_PATH;
}

/**
 * Where to go after signing in, or null for the usual home page. Only the clock-in page
 * is accepted, so a crafted login link cannot send anybody to another address.
 */
export function safeNextPath(raw: string | null | undefined): string | null {
  return raw && /^\/clock\/[\w-]{1,128}$/.test(raw) ? raw : null;
}

/** Social sign-in leaves the site and returns without the query string, so keep it here. */
export function rememberNextPath(next: string | null): void {
  try {
    if (next) sessionStorage.setItem(NEXT_KEY, next);
    else sessionStorage.removeItem(NEXT_KEY);
  } catch {
    // Storage is blocked: they land on the home page instead.
  }
}

export function takeNextPath(): string | null {
  try {
    const next = safeNextPath(sessionStorage.getItem(NEXT_KEY));
    sessionStorage.removeItem(NEXT_KEY);
    return next;
  } catch {
    return null;
  }
}
