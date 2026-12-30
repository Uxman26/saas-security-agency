import { addDays, format, parseISO } from 'date-fns';
import type { AttStatus, PayType, ShiftRec } from './rota-shifts-types';
import { OPEN_EMP_ID, cancelReasonLabel, hasAgreedHours } from './rota-shifts-types';

export function dateKey(d: Date) {
  return format(d, 'yyyy-MM-dd');
}

export function parseDateKey(dk: string) {
  return parseISO(dk + 'T12:00:00');
}

export function buildDayRange(startStr: string, count: number) {
  const start = parseDateKey(startStr);
  return Array.from({ length: count }, (_, i) => dateKey(addDays(start, i)));
}

/**
 * Today first, then remaining days: future ascending, then past descending
 * (most recent past first). Presentation-only — do not mutate `state.days`.
 */
export function orderDaysTodayFirst(days: string[], today: string = dateKey(new Date())): string[] {
  const unique = Array.from(new Set(days)).sort();
  if (!unique.length || !unique.includes(today)) return unique;
  const futureOrToday = unique.filter((d) => d >= today);
  const past = unique.filter((d) => d < today).reverse();
  return [...futureOrToday, ...past];
}

export function calcHours(s: ShiftRec, inclBreaks = false) {
  const [sh, sm] = s.start.split(':').map(Number);
  const [eh, em] = s.end.split(':').map(Number);
  let startM = sh * 60 + (sm || 0);
  let endM = eh * 60 + (em || 0);
  let span = endM - startM;
  if (span <= 0) span += 24 * 60;
  const breakMin = (s.breakH || 0) * 60 + (s.breakM || 0);
  const deduct = inclBreaks ? 0 : breakMin;
  return Math.max(0, span - deduct) / 60;
}

/** Compact single-line label for lists/dialogs (e.g. Tue 13/10/2026). */
export function fmtShortDate(dk: string) {
  try {
    return format(parseDateKey(dk), 'EEE dd/MM/yyyy');
  } catch {
    return dk;
  }
}

/** Two-line rota column heading: full weekday + DD/MM/YYYY. */
export function fmtRotaDayParts(dk: string): { weekday: string; date: string } {
  try {
    const d = parseDateKey(dk);
    return {
      weekday: format(d, 'EEEE'),
      date: format(d, 'dd/MM/yyyy'),
    };
  } catch {
    return { weekday: dk, date: '' };
  }
}

export function fmtRotaDeleteDate(dk: string) {
  try {
    return format(parseDateKey(dk), 'dd/MM/yyyy');
  } catch {
    return dk;
  }
}

export function attKey(empId: string, dk: string, si: number) {
  return `${empId}:${dk}:${si}`;
}

export function initials(name: string) {
  const p = name.trim().split(/\s+/);
  if (p.length >= 2) return (p[0][0] + p[p.length - 1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

export function formatHoursDecimal(h: number) {
  const hrs = Math.floor(h);
  const m = Math.round((h - hrs) * 60);
  if (m <= 0) return `${hrs} hrs`;
  return `${hrs} hrs ${m} mins`;
}

export function shiftSiteLine(sh: ShiftRec) {
  return (sh.site || sh.label || '').trim() || 'One-off';
}

/**
 * Same-day shifts ordered by start time, each paired with its ORIGINAL array
 * index. Attendance records and menu actions are keyed by that index, so the
 * stored array must never be reordered — only the display order changes.
 */
export function shiftsInTimeOrder<T extends { start: string }>(list: readonly T[]): { shift: T; idx: number }[] {
  return list
    .map((shift, idx) => ({ shift, idx }))
    .sort((a, b) => timeMins(a.shift.start) - timeMins(b.shift.start) || a.idx - b.idx);
}

/** Address + town/city + postcode for display / WhatsApp. Empty when none set. */
export function formatSiteAddress(
  site:
    | {
        address?: string | null;
        address_line_2?: string | null;
        town_city?: string | null;
        county?: string | null;
        postcode?: string | null;
      }
    | null
    | undefined
): string {
  if (!site) return '';
  const parts = [
    (site.address || '').trim(),
    (site.address_line_2 || '').trim(),
    (site.town_city || '').trim(),
    (site.county || '').trim(),
    (site.postcode || '').trim(),
  ].filter(Boolean);
  return parts.join(', ');
}

/**
 * Shifts store their site as free text (`ShiftRec.site`), not a site id, so the
 * only join back to a Site record is by name. Normalise case and collapse inner
 * whitespace so drift like "The  Hive" / "the hive" still resolves an address.
 */
export function normalizeSiteKey(name: string | null | undefined): string {
  return (name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Build a name-keyed site index for address lookups. */
export function buildSiteIndex<T extends { name: string }>(sites: readonly T[]): Map<string, T> {
  const map = new Map<string, T>();
  for (const s of sites) {
    const key = normalizeSiteKey(s.name);
    if (key && !map.has(key)) map.set(key, s);
  }
  return map;
}

export function timeMins(t: string) {
  const parts = t.split(':');
  return (parseInt(parts[0], 10) || 0) * 60 + (parseInt(parts[1], 10) || 0);
}

export function minutesBetweenTimes(from: string, to: string): number {
  let d = timeMins(to) - timeMins(from);
  if (d < 0) d += 24 * 60;
  return Math.max(0, d);
}

/**
 * Minutes from a shift's start to `t`, unwrapping across midnight.
 *
 * Overnight shifts wrap the clock, so comparing raw HH:MM calls 17:30 "after" an 01:15
 * end. Measuring from the start puts both on one timeline. `fullDayOnZero` is for a
 * scheduled end equal to the start, which means a 24-hour shift, not a zero-length one.
 */
export function elapsedFromStart(start: string, t: string, fullDayOnZero = false): number {
  const d = minutesBetweenTimes(start, t);
  return d === 0 && fullDayOnZero ? 24 * 60 : d;
}

/** e.g. 150 → "2 hours 30 minutes", 60 → "1 hour", 30 → "30 minutes" */
export function formatDurationMins(mins: number): string {
  return minsLabel(mins) || '0 minutes';
}

export function latestShiftAdjustment<
  A extends { type: string; scheduledEnd: string; actualEnd: string; reason: string; at: string },
>(sh: { adjustments?: A[] }, type: 'overtime' | 'early_finish') {
  const list = (sh.adjustments || []).filter((a) => a.type === type);
  if (!list.length) return null;
  return list[list.length - 1];
}

export function minsToTime(m: number) {
  const total = Math.max(0, Math.round(m)) % (24 * 60);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export function addMinutesToTime(t: string, mins: number) {
  return minsToTime(timeMins(t) + mins);
}

const ATT_STATUSES: readonly AttStatus[] = [
  'on_time',
  'late',
  'absent',
  'no_show',
  'cancelled',
  'cancelled_paid',
  'last_min_cover',
];

export function normalizeAttStatus(s: string | undefined | null): AttStatus | null {
  if (!s) return null;
  if (s === 'present') return 'on_time';
  if (s === 'cancelled_unpaid') return 'cancelled';
  return (ATT_STATUSES as readonly string[]).includes(s) ? (s as AttStatus) : null;
}

/** Hours agreed for payment on a paid cancellation / Last-Minute Booking; 0 for every other status. */
export function agreedPaidHours(att: { status?: string; paidHours?: string } | null | undefined): number {
  if (!hasAgreedHours(normalizeAttStatus(att?.status ?? null))) return 0;
  const n = Number(String(att?.paidHours ?? '').trim());
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Hours billed to the client on a paid cancellation / Last-Minute Booking; 0 otherwise. */
export function agreedClientHours(
  att: { status?: string; clientHours?: string } | null | undefined
): number {
  if (!hasAgreedHours(normalizeAttStatus(att?.status ?? null))) return 0;
  const n = Number(String(att?.clientHours ?? '').trim());
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Whether anyone has recorded an outcome for this shift.
 *
 * Deliberately wider than `normalizeAttStatus`: that maps a status onto the four the rota
 * screen can draw and returns null for anything else, so statuses recorded elsewhere (an
 * early leave logged on the Attendance page, say) read as "never marked" and the rota goes
 * on asking for them. A shift is marked if it carries any status at all.
 */
export function isAttendanceMarked(s: string | undefined | null): boolean {
  return !!(s || '').trim();
}

/** Human duration from a minute count, e.g. `2 hours 30 minutes`. */
export function minsLabel(mins?: number | null): string {
  const m = Math.max(0, Math.round(Number(mins) || 0));
  if (m <= 0) return '';
  const hours = Math.floor(m / 60);
  const rem = m % 60;
  if (hours === 0) return rem === 1 ? '1 minute' : `${rem} minutes`;
  if (rem === 0) return hours === 1 ? '1 hour' : `${hours} hours`;
  const hPart = hours === 1 ? '1 hour' : `${hours} hours`;
  const mPart = rem === 1 ? '1 minute' : `${rem} minutes`;
  return `${hPart} ${mPart}`;
}

export function lateMinutesLabel(mins?: number | null): string {
  const label = minsLabel(mins);
  return label ? `${label} late` : '';
}

export function attendanceStatusLine(opts: {
  status?: string | null;
  cancelReason?: string | null;
  lateMinutes?: number | null;
  overtimeMinutes?: number | null;
  earlyMinutes?: number | null;
}): string {
  const status = normalizeAttStatus(opts.status ?? null) || (opts.status || '').trim().toLowerCase();
  const late = Math.max(0, Math.round(Number(opts.lateMinutes) || 0));
  const overtime = Math.max(0, Math.round(Number(opts.overtimeMinutes) || 0));
  const early = Math.max(0, Math.round(Number(opts.earlyMinutes) || 0));
  if (status === 'late' && late > 0) return `Attendance: Late ${minsLabel(late)}`;
  if (early > 0 && (status === 'early_leave' || status === 'early_finish')) {
    return `Attendance: Finished Early ${minsLabel(early)}`;
  }
  if (overtime > 0) return `Attendance: Overtime ${minsLabel(overtime)}`;
  if (early > 0) return `Attendance: Finished Early ${minsLabel(early)}`;
  const label = attStatusLabel(opts.status, opts.cancelReason);
  return label && label !== '—' ? `Attendance: ${label}` : '';
}

const ISO_TS =
  /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?/g;

export function formatDisplayDateTime(iso: string, timeZone?: string): string {
  const raw = (iso || '').trim();
  if (!raw) return iso;
  const hasZone = /Z$/i.test(raw) || /[+-]\d{2}:\d{2}$/.test(raw);
  const parsed = new Date(hasZone ? raw : `${raw}Z`);
  if (Number.isNaN(parsed.getTime())) return iso;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: timeZone || undefined,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    })
      .formatToParts(parsed)
      .map((p) => [p.type, p.value])
  );
  return `${parts.day}-${parts.month}-${parts.year} ${parts.hour}:${parts.minute}:${parts.second}`;
}

export function formatNoteTimestamps(note: string, timeZone?: string): string {
  return (note || '').replace(ISO_TS, (m) => formatDisplayDateTime(m, timeZone));
}

/** `reason` names what happened on a cancelled shift, e.g. "Fell asleep - Not Paid". */
export function attStatusLabel(s: AttStatus | string | null | undefined, reason?: string | null): string {
  const raw = (s ?? '').trim().toLowerCase();
  if (raw === 'early_leave' || raw === 'early_finish') return 'Finished early';
  if (raw === 'booked_off' || raw === 'completed') return 'Clocked out';
  const n = normalizeAttStatus(s ?? null);
  switch (n) {
    case 'on_time':
      return 'On time';
    case 'late':
      return 'Late';
    case 'absent':
      return 'Absent';
    case 'no_show':
      return 'No show';
    case 'cancelled':
      return `${cancelReasonLabel(reason)} - Not Paid`;
    case 'cancelled_paid':
      return `${cancelReasonLabel(reason)} - Paid`;
    case 'last_min_cover':
      return 'Last-Minute Booking';
    default:
      return '—';
  }
}

export function attStatusBarColor(s: AttStatus | string | null | undefined): string {
  const n = normalizeAttStatus(s ?? null);
  switch (n) {
    case 'on_time':
      return '#22c55e';
    case 'late':
      return '#eab308';
    case 'absent':
      return '#f97316';
    case 'no_show':
      return '#ef4444';
    case 'cancelled':
      return '#94a3b8';
    case 'cancelled_paid':
      return '#8b5cf6';
    case 'last_min_cover':
      return '#0ea5e9';
    default:
      return '#64748b';
  }
}

/**
 * Pay for one shift from its payable hours. Hourly jobs pay per hour; a per-job shift
 * pays its rate once whatever the length, and nothing when there are no payable hours.
 * Mirrors backend rate_service.shift_pay_amount.
 */
export function shiftPayAmount(hours: number, rate: number, payType: PayType | null | undefined): number {
  const h = Math.max(0, Number(hours) || 0);
  const r = Number(rate) || 0;
  if (r <= 0 || h <= 0) return 0;
  return payType === 'per_job' ? r : h * r;
}

/** "/hr" or "/job" after a shift's rate. */
export function payTypeRateSuffix(payType: PayType | null | undefined): string {
  return payType === 'per_job' ? '/job' : '/hr';
}

/**
 * Hours the client is charged for. Independent of staff pay: unless the shift says
 * otherwise the client pays the full span, even though staff go unpaid for the break.
 */
export function clientChargeableHours(s: ShiftRec): number {
  if (s.invoiceWithoutBreak === false) return calcHours(s);
  return calcHours({ ...s, breakH: 0, breakM: 0 });
}

/**
 * Payable / Chargeable Hours entered when this shift finished early, each null when none
 * were entered. A recorded outcome that says the shift was not worked outranks them.
 */
export function agreedEarlyFinishHours(
  sh: ShiftRec,
  att: { status?: string } | null | undefined
): { payable: number | null; chargeable: number | null } {
  const status = normalizeAttStatus(att?.status ?? null);
  const early = latestShiftAdjustment(sh, 'early_finish');
  if (!early || status === 'absent' || status === 'no_show' || status === 'cancelled' || hasAgreedHours(status)) {
    return { payable: null, chargeable: null };
  }
  const read = (v: string | undefined): number | null => {
    const raw = String(v ?? '').trim();
    const n = Number(raw);
    return raw !== '' && Number.isFinite(n) && n >= 0 ? n : null;
  };
  return { payable: read(early.payableHours), chargeable: read(early.chargeableHours) };
}

/**
 * Hours the client is invoiced for, by the same rules as the invoice run: scheduled span
 * unless the shift was cancelled unpaid, a no show or absent (none: nobody worked it),
 * cancelled paid (the agreed client hours) or finished early with Chargeable Hours entered.
 */
export function chargeableHoursForAttendance(
  sh: ShiftRec,
  att: { status?: string; paidHours?: string; clientHours?: string } | null | undefined
): number {
  const status = normalizeAttStatus(att?.status ?? null);
  if (status === 'cancelled' || status === 'no_show' || status === 'absent') return 0;
  if (status === 'cancelled_paid') {
    // Older paid cancellations only stored staff hours.
    const agreed = [att?.clientHours, att?.paidHours].map((v) => String(v ?? '').trim()).find(Boolean);
    if (agreed !== undefined) {
      const n = Number(agreed);
      return Number.isFinite(n) && n > 0 ? n : 0;
    }
  }
  if (status === 'last_min_cover') {
    // The client pays the full shift, whatever time the cover arrived.
    const n = Number(String(att?.clientHours ?? '').trim());
    return String(att?.clientHours ?? '').trim() && Number.isFinite(n) && n >= 0 ? n : clientChargeableHours(sh);
  }
  return agreedEarlyFinishHours(sh, att).chargeable ?? clientChargeableHours(sh);
}

/**
 * Chargeable hours for the rota's Chargeable column: nothing is charged until attendance
 * is marked (or agreed hours were entered on an early finish), then the invoice rules.
 */
export function chargeableHoursForRota(
  sh: ShiftRec,
  att: { status?: string; paidHours?: string; clientHours?: string } | null | undefined
): number {
  if (!isAttendanceMarked(att?.status) && agreedEarlyFinishHours(sh, att).chargeable == null) return 0;
  return chargeableHoursForAttendance(sh, att);
}

export function shiftPayable(
  sh: ShiftRec,
  inclBreaks = false,
  rateOverride?: number | null,
  payType?: PayType | null
): number {
  const rate = rateOverride != null && !Number.isNaN(Number(rateOverride))
    ? Number(rateOverride)
    : Number(sh.shiftRate) || 0;
  return shiftPayAmount(calcHours(sh, inclBreaks), rate, sh.payType ?? payType);
}

/**
 * Hours that count toward totals: unmarked = scheduled; On time/Late = worked; Absent,
 * No show and an unpaid cancellation = 0. A paid cancellation counts the hours that were
 * agreed when it was called off — nobody worked the shift's span, so the span would
 * overstate it — and the Incl./Excl. breaks toggle has nothing to act on there.
 */
export function countedHoursForAttendance(
  sh: ShiftRec,
  att: { status?: string; hours?: string; paidHours?: string } | null | undefined,
  inclBreaks = false
): number {
  const status = normalizeAttStatus(att?.status ?? null);
  if (status === 'absent' || status === 'no_show' || status === 'cancelled') return 0;
  if (hasAgreedHours(status)) return agreedPaidHours(att);
  const agreedEarly = agreedEarlyFinishHours(sh, att).payable;
  if (agreedEarly != null) return agreedEarly;
  // Always derive from the shift + inclBreaks so the Incl./Excl. breaks toggle works.
  // (Stored att.hours often ignored the toggle and froze totals.)
  return calcHours(sh, inclBreaks);
}

/**
 * Payable hours for a shift: Payable Hours entered on an early finish are paid as entered.
 * Otherwise On time / Late pay the shift, a paid cancellation pays its
 * agreed hours, and Absent / No show / unpaid cancellation / unmarked pay nothing.
 */
export function payableHoursForAttendance(
  sh: ShiftRec,
  att: { status?: string; hours?: string; paidHours?: string } | null | undefined,
  inclBreaks = false
): number {
  const status = normalizeAttStatus(att?.status ?? null);
  if (hasAgreedHours(status)) return agreedPaidHours(att);
  const agreedEarly = agreedEarlyFinishHours(sh, att).payable;
  if (agreedEarly != null) return agreedEarly;
  if (status !== 'on_time' && status !== 'late') return 0;
  return calcHours(sh, inclBreaks);
}

export function formatMoney(n: number): string {
  return `£${n.toFixed(2)}`;
}

export type ShiftConflictHit = {
  empId: string;
  dk: string;
  idx: number;
  label: string;
};

function padTime(t: string): string {
  const parts = String(t || '').trim().split(':');
  const h = Math.min(23, Math.max(0, parseInt(parts[0] || '0', 10) || 0));
  const m = Math.min(59, Math.max(0, parseInt(parts[1] || '0', 10) || 0));
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** True when end is at/before start (overnight into the next calendar day). */
export function isOvernightShift(sh: { start: string; end: string }): boolean {
  return timeMins(padTime(sh.end)) <= timeMins(padTime(sh.start));
}

/** Absolute [start, end] ms for a shift on `dk` (overnight spans into the next day). */
export function shiftAbsoluteRange(
  dk: string,
  sh: { start: string; end: string }
): { start: number; end: number } | null {
  const startT = padTime(sh.start);
  const endT = padTime(sh.end);
  // Placeholder / unset times (identical start & end) are not conflicts yet
  if (startT === endT) return null;
  const start = Date.parse(`${dk}T${startT}:00`);
  let end = Date.parse(`${dk}T${endT}:00`);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  if (end <= start) end += 24 * 60 * 60 * 1000;
  return { start, end };
}

/** Abutting times count as a conflict (e.g. ends 09:00 / starts 09:00). */
export function intervalsTouchOrOverlap(
  a: { start: number; end: number },
  b: { start: number; end: number }
): boolean {
  return a.start <= b.end && b.start <= a.end;
}

export function formatShiftConflictLabel(dk: string, sh: { start: string; end: string }): string {
  const startT = padTime(sh.start);
  const endT = padTime(sh.end);
  const overnight = isOvernightShift({ start: startT, end: endT });
  const endDk = overnight ? dateKey(addDays(parseDateKey(dk), 1)) : dk;
  return `${fmtShortDate(dk)} ${startT} - ${fmtShortDate(endDk)} ${endT}`;
}

export function shiftConflictKey(empId: string, dk: string, idx: number): string {
  return `${empId}:${dk}:${idx}`;
}

/** Per-shift conflict targets for every employee in the planner. */
export function buildShiftConflictMap(
  shifts: Record<string, Record<string, ShiftRec[] | undefined> | undefined>
): Map<string, ShiftConflictHit[]> {
  const map = new Map<string, ShiftConflictHit[]>();
  for (const empId of Object.keys(shifts || {})) {
    // Vacant shifts side by side are several people's work, not one person's clash.
    if (empId === OPEN_EMP_ID) continue;
    const entries: {
      key: string;
      empId: string;
      dk: string;
      idx: number;
      range: { start: number; end: number };
      sh: ShiftRec;
    }[] = [];
    const byD = shifts[empId] || {};
    for (const dk of Object.keys(byD)) {
      (byD[dk] || []).forEach((sh, idx) => {
        const range = shiftAbsoluteRange(dk, sh);
        if (!range) return;
        entries.push({
          key: shiftConflictKey(empId, dk, idx),
          empId,
          dk,
          idx,
          range,
          sh,
        });
      });
    }
    for (let i = 0; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        if (!intervalsTouchOrOverlap(entries[i].range, entries[j].range)) continue;
        const a = entries[i];
        const b = entries[j];
        const add = (
          from: (typeof entries)[number],
          to: (typeof entries)[number]
        ) => {
          const list = map.get(from.key) || [];
          list.push({
            empId: to.empId,
            dk: to.dk,
            idx: to.idx,
            label: formatShiftConflictLabel(to.dk, to.sh),
          });
          map.set(from.key, list);
        };
        add(a, b);
        add(b, a);
      }
    }
  }
  return map;
}

/** Live conflicts for a draft shift (e.g. while editing in the dialog). */
export function findConflictsForDraft(
  shifts: Record<string, Record<string, ShiftRec[] | undefined> | undefined>,
  empId: string,
  dk: string,
  draft: { start: string; end: string },
  excludeIdx?: number | null
): ShiftConflictHit[] {
  const range = shiftAbsoluteRange(dk, draft);
  if (!range || !empId) return [];
  const hits: ShiftConflictHit[] = [];
  const byD = shifts[empId] || {};
  for (const otherDk of Object.keys(byD)) {
    (byD[otherDk] || []).forEach((sh, idx) => {
      if (otherDk === dk && excludeIdx != null && idx === excludeIdx) return;
      const other = shiftAbsoluteRange(otherDk, sh);
      if (!other) return;
      if (!intervalsTouchOrOverlap(range, other)) return;
      hits.push({
        empId,
        dk: otherDk,
        idx,
        label: formatShiftConflictLabel(otherDk, sh),
      });
    });
  }
  return hits;
}
