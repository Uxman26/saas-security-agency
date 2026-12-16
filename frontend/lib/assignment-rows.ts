import { addDays, format } from 'date-fns';
import { parseDateKey, shiftAbsoluteRange } from '@/lib/rota-shifts-utils';
import type { Assignment, Client, Guard, OpenShift, Site } from '@/lib/types';

export type WorkStatus = 'unassigned' | 'conflict' | 'active' | 'upcoming' | 'completed';

export const WORK_STATUSES: { value: WorkStatus; label: string }[] = [
  { value: 'unassigned', label: 'Unassigned' },
  { value: 'conflict', label: 'Conflict' },
  { value: 'active', label: 'On now' },
  { value: 'upcoming', label: 'Upcoming' },
  { value: 'completed', label: 'Completed' },
];

/** One line of work on the Assignments page: an assignment, or a vacant shift on a rota. */
export type WorkRow = {
  key: string;
  /** The assignment; null on a vacant shift. */
  assignment: Assignment | null;
  open: OpenShift | null;
  guardId: number | null;
  staff: string;
  role: string;
  clientId: number | null;
  client: string;
  siteId: number | null;
  site: string;
  date: string;
  start: string;
  end: string;
  breakMinutes: number;
  hours: number;
  shiftType: string;
  status: WorkStatus;
  /** What it overlaps, when the same person is booked twice. */
  clash: string;
  /** Milliseconds, local time. Null when the shift has no usable times. */
  range: { start: number; end: number } | null;
};

function paidHours(range: WorkRow['range'], breakMinutes: number): number {
  return range ? Math.max(0, (range.end - range.start) / 60_000 - breakMinutes) / 60 : 0;
}

/** Two shifts for one person that overlap. Back-to-back shifts do not count. */
function findClashes(rows: WorkRow[]): Map<string, WorkRow> {
  const byGuard = new Map<number, WorkRow[]>();
  for (const r of rows) {
    if (r.guardId == null || !r.range) continue;
    const list = byGuard.get(r.guardId);
    if (list) list.push(r);
    else byGuard.set(r.guardId, [r]);
  }
  const hits = new Map<string, WorkRow>();
  for (const list of byGuard.values()) {
    list.sort((a, b) => a.range!.start - b.range!.start);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length && list[j].range!.start < list[i].range!.end; j++) {
        if (!hits.has(list[i].key)) hits.set(list[i].key, list[j]);
        if (!hits.has(list[j].key)) hits.set(list[j].key, list[i]);
      }
    }
  }
  return hits;
}

export function buildWorkRows(
  assignments: Assignment[],
  openShifts: OpenShift[],
  guards: Guard[],
  sites: Site[],
  clients: Client[],
  now: number
): WorkRow[] {
  const guardById = new Map(guards.map((g) => [g.id, g]));
  const siteById = new Map(sites.map((s) => [s.id, s]));
  const clientById = new Map(clients.map((c) => [c.id, c.name]));

  const place = (siteId: number | null, fallback = '') => {
    const site = siteId != null ? siteById.get(siteId) : undefined;
    const clientId = site?.client_id ?? null;
    return {
      siteId,
      site: site?.name ?? fallback,
      clientId,
      client: clientId != null ? (clientById.get(clientId) ?? '') : '',
    };
  };

  const rows: WorkRow[] = assignments.map((a) => {
    const guard = guardById.get(a.guard_id);
    const start = a.shift_start ?? '';
    const end = a.shift_end ?? '';
    const breakMinutes = a.break_minutes ?? 0;
    const range = start && end ? shiftAbsoluteRange(a.date, { start, end }) : null;
    let status: WorkStatus = 'upcoming';
    if (range) {
      if (range.end <= now) status = 'completed';
      else if (range.start <= now) status = 'active';
    } else if (a.date < format(now, 'yyyy-MM-dd')) {
      status = 'completed';
    }
    return {
      key: `a${a.id}`,
      assignment: a,
      open: null,
      guardId: a.guard_id,
      staff: guard?.full_name ?? '',
      role: guard?.job_title ?? '',
      ...place(a.site_id),
      date: a.date,
      start,
      end,
      breakMinutes,
      hours: paidHours(range, breakMinutes),
      shiftType: a.shift_type ?? '',
      status,
      clash: '',
      range,
    };
  });

  const clashes = findClashes(rows);
  for (const row of rows) {
    const other = clashes.get(row.key);
    // Work already finished is history: nothing is left to fix on it.
    if (!other || row.status === 'completed') continue;
    row.status = 'conflict';
    row.clash = `Overlaps ${other.site || 'another shift'} ${other.start}–${other.end}`;
  }

  for (const o of openShifts) {
    const range = shiftAbsoluteRange(o.date, { start: o.shift_start, end: o.shift_end });
    if (range && range.end <= now) continue;
    rows.push({
      key: `o${o.key}`,
      assignment: null,
      open: o,
      guardId: null,
      staff: '',
      role: '',
      ...place(o.site_id ?? null, o.site_name),
      date: o.date,
      start: o.shift_start,
      end: o.shift_end,
      breakMinutes: o.break_minutes,
      hours: paidHours(range, o.break_minutes),
      shiftType: o.shift_type ?? '',
      status: 'unassigned',
      clash: '',
      range,
    });
  }
  return rows;
}

/** The same number of days immediately before a range, for "compared with". */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  const a = parseDateKey(from);
  const days = Math.round((parseDateKey(to).getTime() - a.getTime()) / 86_400_000) + 1;
  return { from: format(addDays(a, -days), 'yyyy-MM-dd'), to: format(addDays(a, -1), 'yyyy-MM-dd') };
}

/** Vacant shifts by site over the next week, the shortest-staffed first. */
export function upcomingShortages(rows: WorkRow[], today: string) {
  const until = format(addDays(parseDateKey(today), 6), 'yyyy-MM-dd');
  const bySite = new Map<string, { site: string; count: number; first: string; last: string }>();
  for (const r of rows) {
    if (r.status !== 'unassigned' || r.date < today || r.date > until) continue;
    const site = r.site || 'No site set';
    const hit = bySite.get(site);
    if (!hit) bySite.set(site, { site, count: 1, first: r.date, last: r.date });
    else {
      hit.count += 1;
      if (r.date < hit.first) hit.first = r.date;
      if (r.date > hit.last) hit.last = r.date;
    }
  }
  return [...bySite.values()].sort((a, b) => b.count - a.count || a.first.localeCompare(b.first));
}
