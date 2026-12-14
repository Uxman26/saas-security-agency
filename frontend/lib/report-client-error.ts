/**
 * Sends a browser crash to the backend so it shows up in Super Admin → Errors with the
 * tenant and user attached. Fire-and-forget: it never throws and never blocks the UI.
 */
import { storageGet } from '@/lib/safe-storage';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

// Noise that is not ours to fix: browser extensions, cross-origin scripts, benign layout loops.
const IGNORED = [
  /ResizeObserver loop/i,
  /^Script error\.?$/i,
  /chrome-extension:|moz-extension:|safari-extension:/i,
  /Loading chunk \d+ failed/i,
  /AbortError|The user aborted a request/i,
];

const sent = new Set<string>();

export function reportClientError(
  error: unknown,
  kind: 'render' | 'unhandled' | 'rejection' = 'render',
  digest?: string
): void {
  if (typeof window === 'undefined') return;
  try {
    const err = error instanceof Error ? error : new Error(String(error ?? 'Unknown error'));
    // API failures are already logged by the backend with full context.
    if (err.name === 'ApiError' || 'status' in (err as object)) return;
    const message = (err.message || err.name || 'Unknown error').slice(0, 2000);
    const stack = (err.stack || '').slice(0, 8000);
    if (IGNORED.some((re) => re.test(message) || re.test(stack))) return;
    const page = window.location.pathname;
    const key = `${page}|${message}`;
    if (sent.has(key)) return;
    sent.add(key);

    const token = storageGet('token')?.trim();
    void fetch(`${API_URL}/client-errors`, {
      method: 'POST',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        message,
        stack,
        page,
        digest,
        kind,
        user_agent: navigator.userAgent.slice(0, 500),
      }),
    }).catch(() => undefined);
  } catch {
    // Reporting must never cause a second failure.
  }
}

/** Catch errors React's error boundary never sees (event handlers, timers, promises). */
export function installGlobalErrorReporting(): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const onError = (e: ErrorEvent) => reportClientError(e.error ?? e.message, 'unhandled');
  const onRejection = (e: PromiseRejectionEvent) => reportClientError(e.reason, 'rejection');
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
  };
}
