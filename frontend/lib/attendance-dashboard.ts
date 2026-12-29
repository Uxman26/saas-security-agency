import type { Assignment, Attendance, Guard, Site } from '@/lib/types';
import { parseApiInstant } from '@/lib/date-format';
import { cancelReasonLabel, isCancelledStatus } from '@/lib/rota-shifts-types';
import { isAttendanceMarked, normalizeAttStatus } from '@/lib/rota-shifts-utils';

export type AttStatusFilter =
  | ''
  | 'on_time'
  | 'late'
  | 'no_show'
  | 'finished_early'
  | 'overtime'
  | 'late_book_off'
  | 'cancelled_paid'
  | 'last_min_cover'
  | 'cancelled'
  | 'not_booked_on'
  | 'not_booked_off';

export const ATT_STATUS_FILTERS: { value: AttStatusFilter; label: string }[] = [
  { value: '', label: 'All statuses' },
  { value: 'on_time', label: 'On Time' },
  { value: 'late', label: 'Late' },
  { value: 'no_show', label: 'No Show' },
  { value: 'finished_early', label: 'Finished Early' },
  { value: 'overtime', label: 'Overtime' },
  { value: 'late_book_off', label: 'Late Booked Off' },
  { value: 'cancelled_paid', label: 'Others - Paid' },
  { value: 'last_min_cover', label: 'Last-Minute Booking' },
  { value: 'cancelled', label: 'Others - Not Paid' },
];

export type AttFilters = {
  siteId: string;
  guardId: string;
  dateFrom: string;
  dateTo: string;
  status: AttStatusFilter;
  search: string;
};

export const EMPTY_ATT_FILTERS: AttFilters = {
  siteId: '',
  guardId: '',
  dateFrom: '',
  dateTo: '',
  status: '',
  search: '',
};

export function shiftDateOf(a: Attendance): string {
  return (a.shift_date || a.booked_at || a.created_at || '').slice(0, 10);
}

export function matchesAttStatus(a: Attendance, status: AttStatusFilter): boolean {
  if (!status) return true;
  const s = normalizeAttStatus(a.status);
  if (status === 'finished_early') return !!a.has_early_finish;
  if (status === 'overtime') return !!a.has_overtime;
  if (status === 'late_book_off') return !!a.late_book_off;
  return s === status;
}

export function filterAttendance(rows: Attendance[], f: AttFilters): Attendance[] {
  const q = f.search.trim().toLowerCase();
  return rows.filter((a) => {
    if (f.siteId && String(a.site_id ?? '') !== f.siteId) return false;
    if (f.guardId && String(a.guard_id) !== f.guardId) return false;
    const dk = shiftDateOf(a);
    if (f.dateFrom && dk && dk < f.dateFrom) return false;
    if (f.dateTo && dk && dk > f.dateTo) return false;
    if (!matchesAttStatus(a, f.status)) return false;
    if (q) {
      const hay = [
        a.guard_name,
        a.site_name,
        a.status,
        isCancelledStatus(a.status) ? cancelReasonLabel(a.cancel_reason) : '',
        a.note,
        a.updated_by_name,
        a.shift_start,
        a.shift_end,
        String(a.assignment_id),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export type AttMetrics = {
  totalStaff: number;
  totalShifts: number;
  onTime: number;
  late: number;
  /** Last-minute bookings: already on site, so they count as present. */
  lastMinute: number;
  noShow: number;
  finishedEarly: number;
  /** Recorded by hand; staying on past the end is lateBookOff. */
  overtime: number;
  lateBookOff: number;
  cancelledPaid: number;
  cancelledNotPaid: number;
  notBookedOn: number;
  notBookedOff: number;
};

export function computeAttMetrics(rows: Attendance[], notOn: number, notOff: number): AttMetrics {
  const staff = new Set(rows.map((r) => r.guard_id));
  let onTime = 0;
  let late = 0;
  let lastMinute = 0;
  let noShow = 0;
  let finishedEarly = 0;
  let overtime = 0;
  let lateBookOff = 0;
  let cancelledPaid = 0;
  let cancelledNotPaid = 0;
  for (const a of rows) {
    const s = normalizeAttStatus(a.status);
    if (s === 'on_time') onTime++;
    else if (s === 'late') late++;
    else if (s === 'last_min_cover') lastMinute++;
    else if (s === 'no_show') noShow++;
    else if (s === 'cancelled_paid') cancelledPaid++;
    else if (s === 'cancelled') cancelledNotPaid++;
    if (a.has_early_finish) finishedEarly++;
    if (a.has_overtime) overtime++;
    if (a.late_book_off) lateBookOff++;
  }
  return {
    totalStaff: staff.size,
    totalShifts: rows.length,
    onTime,
    late,
    lastMinute,
    noShow,
    finishedEarly,
    overtime,
    lateBookOff,
    cancelledPaid,
    cancelledNotPaid,
    notBookedOn: notOn,
    notBookedOff: notOff,
  };
}

/** Calendar-month late counts per guard from actual late attendance rows (deduped by id). */
export function lateCountsByGuardMonth(rows: Attendance[]): Map<string, number> {
  const map = new Map<string, number>();
  const seen = new Set<number>();
  for (const a of rows) {
    if (normalizeAttStatus(a.status) !== 'late') continue;
    if (seen.has(a.id)) continue;
    seen.add(a.id);
    const month = shiftDateOf(a).slice(0, 7);
    if (!month || month.length < 7) continue;
    const key = `${a.guard_id}:${month}`;
    map.set(key, (map.get(key) || 0) + 1);
  }
  return map;
}

export function lateCountFor(a: Attendance, counts: Map<string, number>): number {
  const month = shiftDateOf(a).slice(0, 7);
  if (!month) return 0;
  return counts.get(`${a.guard_id}:${month}`) || 0;
}

export function hasLateHighlight(a: Attendance, counts: Map<string, number>): boolean {
  return lateCountFor(a, counts) >= 3;
}

export type GroupRow = {
  key: string;
  label: string;
  total: number;
  staff: number;
  onTime: number;
  late: number;
  /** Last-minute bookings: already on site, so they count as present. */
  lastMinute: number;
  noShow: number;
  finishedEarly: number;
  /** Recorded by hand; staying on past the end is lateBookOff. */
  overtime: number;
  lateBookOff: number;
  cancelledPaid: number;
  cancelledNotPaid: number;
  bookedOn: number;
  bookedOff: number;
};

function emptyGroup(key: string, label: string): GroupRow {
  return {
    key,
    label,
    total: 0,
    staff: 0,
    onTime: 0,
    late: 0,
    lastMinute: 0,
    noShow: 0,
    finishedEarly: 0,
    overtime: 0,
    lateBookOff: 0,
    cancelledPaid: 0,
    cancelledNotPaid: 0,
    bookedOn: 0,
    bookedOff: 0,
  };
}

function bumpGroup(g: GroupRow, a: Attendance, staffSet: Set<number>) {
  g.total++;
  staffSet.add(a.guard_id);
  g.staff = staffSet.size;
  const s = normalizeAttStatus(a.status);
  if (s === 'on_time') g.onTime++;
  else if (s === 'late') g.late++;
  else if (s === 'last_min_cover') g.lastMinute++;
  else if (s === 'no_show') g.noShow++;
  else if (s === 'cancelled_paid') g.cancelledPaid++;
  else if (s === 'cancelled') g.cancelledNotPaid++;
  if (a.has_early_finish) g.finishedEarly++;
  if (a.has_overtime) g.overtime++;
  if (a.late_book_off) g.lateBookOff++;
  if (a.booked_at) g.bookedOn++;
  if (a.booked_off_at) g.bookedOff++;
}

export function groupBySite(rows: Attendance[]): GroupRow[] {
  const map = new Map<string, { g: GroupRow; staff: Set<number> }>();
  for (const a of rows) {
    const key = String(a.site_id ?? 'none');
    const label = a.site_name?.trim() || (a.site_id ? `Site #${a.site_id}` : 'Unknown site');
    let entry = map.get(key);
    if (!entry) {
      entry = { g: emptyGroup(key, label), staff: new Set() };
      map.set(key, entry);
    }
    bumpGroup(entry.g, a, entry.staff);
  }
  return [...map.values()].map((x) => x.g).sort((a, b) => b.total - a.total);
}

export function groupByStaff(rows: Attendance[], guardMap: Map<number, string>): GroupRow[] {
  const map = new Map<string, { g: GroupRow; staff: Set<number> }>();
  for (const a of rows) {
    const key = String(a.guard_id);
    const label = a.guard_name?.trim() || guardMap.get(a.guard_id) || `Staff #${a.guard_id}`;
    let entry = map.get(key);
    if (!entry) {
      entry = { g: emptyGroup(key, label), staff: new Set() };
      map.set(key, entry);
    }
    bumpGroup(entry.g, a, entry.staff);
  }
  return [...map.values()].map((x) => x.g).sort((a, b) => b.late - a.late || b.total - a.total);
}

export type BookingException = {
  assignment_id: number;
  guard_id: number;
  guard_name: string;
  site_id: number;
  site_name: string;
  date: string;
  shift_start?: string;
  shift_end?: string;
  kind: 'not_booked_on' | 'not_booked_off';
};

function assignmentEnded(a: Assignment, now = new Date()): boolean {
  const end = (a.shift_end || '23:59').slice(0, 5);
  const start = (a.shift_start || '00:00').slice(0, 5);
  const [eh, em] = end.split(':').map((n) => parseInt(n, 10) || 0);
  const [sh, sm] = start.split(':').map((n) => parseInt(n, 10) || 0);
  const endMins = eh * 60 + em;
  const startMins = sh * 60 + sm;
  const overnight = endMins <= startMins;
  const endDate = new Date(`${a.date}T00:00:00`);
  if (overnight) endDate.setDate(endDate.getDate() + 1);
  endDate.setHours(eh, em, 0, 0);
  return now.getTime() > endDate.getTime();
}

function assignmentStarted(a: Assignment, now = new Date()): boolean {
  const start = (a.shift_start || '00:00').slice(0, 5);
  const [sh, sm] = start.split(':').map((n) => parseInt(n, 10) || 0);
  const startDate = new Date(`${a.date}T00:00:00`);
  startDate.setHours(sh, sm, 0, 0);
  return now.getTime() >= startDate.getTime();
}

export function bookingExceptions(
  assignments: Assignment[],
  attendance: Attendance[],
  guards: Guard[],
  sites: Site[],
  filters: Pick<AttFilters, 'siteId' | 'guardId' | 'dateFrom' | 'dateTo'>
): { notBookedOn: BookingException[]; notBookedOff: BookingException[] } {
  const byAssignment = new Map(attendance.map((a) => [a.assignment_id, a]));
  const guardName = new Map(guards.map((g) => [g.id, g.full_name]));
  const siteName = new Map(sites.map((s) => [s.id, s.name]));
  const notBookedOn: BookingException[] = [];
  const notBookedOff: BookingException[] = [];
  const now = new Date();

  for (const asg of assignments) {
    if (filters.siteId && String(asg.site_id) !== filters.siteId) continue;
    if (filters.guardId && String(asg.guard_id) !== filters.guardId) continue;
    if (filters.dateFrom && asg.date < filters.dateFrom) continue;
    if (filters.dateTo && asg.date > filters.dateTo) continue;
    if (!assignmentStarted(asg, now)) continue;

    const att = byAssignment.get(asg.id);
    const base = {
      assignment_id: asg.id,
      guard_id: asg.guard_id,
      guard_name: guardName.get(asg.guard_id) || `Staff #${asg.guard_id}`,
      site_id: asg.site_id,
      site_name: siteName.get(asg.site_id) || `Site #${asg.site_id}`,
      date: asg.date,
      shift_start: asg.shift_start,
      shift_end: asg.shift_end,
    };

    if (!att?.booked_at) {
      notBookedOn.push({ ...base, kind: 'not_booked_on' });
      continue;
    }
    if (att.booked_at && !att.booked_off_at && assignmentEnded(asg, now)) {
      notBookedOff.push({ ...base, kind: 'not_booked_off' });
    }
  }

  notBookedOn.sort((a, b) => b.date.localeCompare(a.date));
  notBookedOff.sort((a, b) => b.date.localeCompare(a.date));
  return { notBookedOn, notBookedOff };
}

export type DueUpcomingItem = {
  assignment_id: number;
  guard_id: number;
  guard_name: string;
  site_id: number;
  site_name: string;
  date: string;
  shift_start?: string | null;
  shift_end?: string | null;
  kind: 'due' | 'upcoming';
  status: string;
  booked_on: boolean;
  booked_off: boolean;
};

function isoToday(d = new Date()) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function dueAndUpcoming(
  assignments: Assignment[],
  attendance: Attendance[],
  guards: Guard[],
  sites: Site[],
  filters: Pick<AttFilters, 'siteId' | 'guardId'> = { siteId: '', guardId: '' },
  horizonDays = 3
): { due: DueUpcomingItem[]; upcoming: DueUpcomingItem[] } {
  const byAssignment = new Map(attendance.map((a) => [a.assignment_id, a]));
  const guardName = new Map(guards.map((g) => [g.id, g.full_name]));
  const siteName = new Map(sites.map((s) => [s.id, s.name]));
  const now = new Date();
  const today = isoToday(now);
  const end = new Date(now);
  end.setDate(end.getDate() + horizonDays);
  const endIso = isoToday(end);
  const due: DueUpcomingItem[] = [];
  const upcoming: DueUpcomingItem[] = [];

  for (const asg of assignments) {
    if (filters.siteId && String(asg.site_id) !== filters.siteId) continue;
    if (filters.guardId && String(asg.guard_id) !== filters.guardId) continue;
    if (asg.date < today || asg.date > endIso) continue;
    const att = byAssignment.get(asg.id);
    const status = normalizeAttStatus(att?.status) || (asg.date > today ? 'scheduled' : 'pending');
    if (['cancelled', 'cancelled_paid', 'absent', 'no_show'].includes(status)) continue;
    if (att?.booked_at && att?.booked_off_at) continue;
    if (assignmentEnded(asg, now) && att?.booked_at && att?.booked_off_at) continue;
    if (assignmentEnded(asg, now) && !att?.booked_at) {
      // past unmarked today still due until marked/exception handled
    }
    const item: DueUpcomingItem = {
      assignment_id: asg.id,
      guard_id: asg.guard_id,
      guard_name: guardName.get(asg.guard_id) || `Staff #${asg.guard_id}`,
      site_id: asg.site_id,
      site_name: siteName.get(asg.site_id) || `Site #${asg.site_id}`,
      date: asg.date,
      shift_start: asg.shift_start,
      shift_end: asg.shift_end,
      kind: asg.date === today && (assignmentStarted(asg, now) || !att?.booked_at) ? 'due' : 'upcoming',
      status: att?.booked_at && !att.booked_off_at ? 'on_shift' : status || (assignmentStarted(asg, now) ? 'due' : 'upcoming'),
      booked_on: !!att?.booked_at,
      booked_off: !!att?.booked_off_at,
    };
    if (asg.date === today && !assignmentEnded(asg, now)) {
      if (!att?.booked_off_at) due.push({ ...item, kind: 'due' });
    } else if (asg.date > today) {
      upcoming.push({ ...item, kind: 'upcoming' });
    } else if (asg.date === today && assignmentEnded(asg, now) && !att?.booked_at) {
      due.push({ ...item, kind: 'due', status: 'not_booked_on' });
    }
  }

  due.sort((a, b) => (a.shift_start || '').localeCompare(b.shift_start || '') || a.guard_name.localeCompare(b.guard_name));
  upcoming.sort((a, b) => a.date.localeCompare(b.date) || (a.shift_start || '').localeCompare(b.shift_start || ''));
  return { due, upcoming };
}

/* ---------------------------------------------------------------- live board ---- */

export type LiveState =
  | 'due'
  | 'not_clocked_in'
  | 'missed'
  | 'clocked_in'
  | 'not_clocked_out'
  | 'clocked_out'
  | 'absent';

export type LiveRow = {
  assignment_id: number;
  rota_plan_id?: number | null;
  guard_id: number;
  guard_name: string;
  site_id: number;
  site_name: string;
  date: string;
  shift_start?: string | null;
  shift_end?: string | null;
  state: LiveState;
  late: boolean;
  /** Attendance has already been recorded, by a clock in or on the rota. */
  marked: boolean;
  started: boolean;
  /** When the state last changed: a real clock time, or the shift start if nobody clocked in. */
  eventAt: number;
};

/** Start and end of a shift; one that ends at or before its start finishes the next day. */
function shiftSpan(a: Assignment): { start: number; end: number } {
  const at = (hm: string) => {
    const [h, m] = hm.slice(0, 5).split(':').map((n) => parseInt(n, 10) || 0);
    const d = new Date(`${a.date}T00:00:00`);
    d.setHours(h, m, 0, 0);
    return d;
  };
  const start = at(a.shift_start || '00:00');
  const end = at(a.shift_end || '23:59');
  if (end.getTime() <= start.getTime()) end.setDate(end.getDate() + 1);
  return { start: start.getTime(), end: end.getTime() };
}

/** Today's shifts, plus last night's that are still running, and where each one stands. */
export function liveBoard(
  assignments: Assignment[],
  attendance: Attendance[],
  guards: Guard[],
  sites: Site[],
  now: Date
): LiveRow[] {
  const byAssignment = new Map(attendance.map((a) => [a.assignment_id, a]));
  const guardName = new Map(guards.map((g) => [g.id, g.full_name]));
  const siteName = new Map(sites.map((s) => [s.id, s.name]));
  const today = isoToday(now);
  const t = now.getTime();
  const rows: LiveRow[] = [];
  for (const asg of assignments) {
    const { start, end } = shiftSpan(asg);
    if (asg.date !== today && !(asg.date < today && end > t)) continue;
    const att = byAssignment.get(asg.id);
    const status = normalizeAttStatus(att?.status);
    if (status === 'cancelled' || status === 'cancelled_paid') continue;
    const on = parseApiInstant(att?.booked_at)?.getTime();
    const off = parseApiInstant(att?.booked_off_at)?.getTime();
    let state: LiveState;
    let eventAt = start;
    if (status === 'absent' || status === 'no_show') {
      state = 'absent';
      eventAt = parseApiInstant(att?.updated_at)?.getTime() ?? start;
    } else if (off) {
      state = 'clocked_out';
      eventAt = off;
    } else if (on) {
      state = end < t ? 'not_clocked_out' : 'clocked_in';
      eventAt = on;
    } else if (start > t) {
      state = 'due';
    } else {
      state = end < t ? 'missed' : 'not_clocked_in';
    }
    rows.push({
      assignment_id: asg.id,
      rota_plan_id: asg.rota_plan_id,
      guard_id: asg.guard_id,
      guard_name: att?.guard_name?.trim() || guardName.get(asg.guard_id) || `Staff #${asg.guard_id}`,
      site_id: asg.site_id,
      site_name: att?.site_name?.trim() || siteName.get(asg.site_id) || `Site #${asg.site_id}`,
      date: asg.date,
      shift_start: asg.shift_start,
      shift_end: asg.shift_end,
      state,
      late: status === 'late',
      marked: isAttendanceMarked(att?.status),
      started: start <= t,
      eventAt,
    });
  }
  return rows.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (a.shift_start || '').localeCompare(b.shift_start || '') ||
      a.guard_name.localeCompare(b.guard_name)
  );
}

/** Still needs a clock in or a clock out. */
export function isLiveOpen(r: LiveRow): boolean {
  return r.state !== 'clocked_out' && r.state !== 'absent';
}

export type LiveSite = { site_id: number; site_name: string; present: number; expected: number; firstStart: string };

/** Per site: how many of the people who should have started by now did clock in. */
export function liveBySite(rows: LiveRow[]): LiveSite[] {
  const map = new Map<number, LiveSite>();
  for (const r of rows) {
    let s = map.get(r.site_id);
    if (!s) {
      s = { site_id: r.site_id, site_name: r.site_name, present: 0, expected: 0, firstStart: r.shift_start || '' };
      map.set(r.site_id, s);
    }
    const present = r.state === 'clocked_in' || r.state === 'clocked_out' || r.state === 'not_clocked_out';
    if (present) s.present++;
    if (present || r.started || r.state === 'absent') s.expected++;
  }
  const missing = (s: LiveSite) => s.expected - s.present;
  return [...map.values()].sort(
    (a, b) => missing(b) - missing(a) || b.expected - a.expected || a.site_name.localeCompare(b.site_name)
  );
}

/** "2 min ago", "in 3 hr 10 min". */
export function relativeTime(at: number, now: number): string {
  const mins = Math.round(Math.abs(now - at) / 60000);
  if (mins < 1) return 'just now';
  const h = Math.floor(mins / 60);
  const span = h ? `${h} hr${mins % 60 && h < 6 ? ` ${mins % 60} min` : ''}` : `${mins} min`;
  return at > now ? `in ${span}` : `${span} ago`;
}
