/**
 * The viewer's timezone. Always the browser/device's own IANA zone — never a hard-coded
 * region. It is sent on every API call (`X-Timezone`) so the server computes "today",
 * shift boundaries and notification times for this person, and it is saved on the account
 * (`PATCH /auth/me/timezone`) so background notifications use the same zone.
 */

let cached: string | null = null;

function resolve(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && typeof tz === 'string') return tz;
  } catch {
    /* fall through */
  }
  // The runtime could not tell us. UTC is a neutral, explicit zone — not a region.
  return 'UTC';
}

/** IANA name of the current device, e.g. `Asia/Karachi`. Re-read each call so a laptop that
 *  travels (or a changed OS setting) is picked up without a reload. */
export function deviceTimeZone(): string {
  const next = resolve();
  cached = next;
  return next;
}

export function lastKnownTimeZone(): string {
  return cached ?? deviceTimeZone();
}

/** Calendar date (YYYY-MM-DD) "today" in the device's timezone. */
export function todayInDeviceZone(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: deviceTimeZone() }).format(now);
}
