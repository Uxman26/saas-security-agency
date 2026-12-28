import type { InvoiceLine } from './types';
import { formatDateUK } from './date-format';

/**
 * One row of the client-facing invoice table: one kind of shift on one day, e.g.
 * "27/10 · Night shift · 16:00 - 00:15 · 2 operatives". Identical shifts are merged.
 */
export type InvoiceDayRow = {
  key: string;
  /** Null on an allowance or any other charge that is not tied to a day. */
  shiftDate: string | null;
  label: string;
  /** What was supplied, e.g. "Night shift". */
  description: string;
  /** Distinct sites in this day's work, so a multi-site bill still says where. */
  siteNames: string[];
  /** Distinct shift timings that day ("07:00 - 19:00"), earliest start first. */
  timings: string[];
  /** Distinct people on that day. Null where the line names nobody. */
  operatives: number | null;
  hours: number;
  /** The agreed rate when every line that day shares one, otherwise amount ÷ hours. */
  rate: number | null;
  rateIsBlended: boolean;
  amount: number;
  /** The "Service detail" typed on the line, if any. */
  serviceDetail: string;
  /** Staff named on the row; left empty past a handful (the operatives count says how many). */
  staffNames: string[];
};

/** Staff are named on a row when there are only a few of them; a busy day shows the count. */
const MAX_STAFF_NAMES = 3;

function staffNames(group: InvoiceLine[]): string[] {
  // Only staff picked by hand are named; rota lines keep names off the invoice.
  const names = [
    ...new Set(group.filter((l) => l.show_staff).map((l) => (l.guard_name || '').trim()).filter(Boolean)),
  ].sort();
  return names.length > 0 && names.length <= MAX_STAFF_NAMES ? names : [];
}

function lineTiming(ln: InvoiceLine): string | null {
  if (ln.shift_timing) return ln.shift_timing;
  const s = (ln.shift_start || '').trim();
  const e = (ln.shift_end || '').trim();
  if (s && e) return `${s} - ${e}`;
  return s || e || null;
}

function fmtDayLabel(iso: string) {
  return formatDateUK(iso) || iso;
}

function dayRow(key: string, group: InvoiceLine[]): InvoiceDayRow {
  const first = group[0];
  const iso = first.shift_date!;
  const timing = lineTiming(first);
  // Operatives is the Qty typed in: left blank (or 0), none are shown, even with staff picked.
  const qty = group.reduce((n, l) => n + (Number(l.quantity) || 0), 0);
  return {
    key: `d:${key}`,
    shiftDate: iso,
    label: fmtDayLabel(iso),
    description: (first.description || '').trim() || 'Security services',
    siteNames: [...new Set(group.map((l) => l.site_name).filter((s): s is string => !!s))],
    timings: timing ? [timing] : [],
    operatives: qty || null,
    hours: group.reduce((n, l) => n + (l.hours || 0), 0),
    rate: Number(first.rate || 0),
    rateIsBlended: false,
    amount: group.reduce((n, l) => n + (l.amount || 0), 0),
    serviceDetail: (first.service_detail || '').trim(),
    staffNames: staffNames(group),
  };
}

function undatedRow(ln: InvoiceLine): InvoiceDayRow {
  // No description typed: the Date cell stays blank ("—") rather than saying "Charge".
  const label = ln.description || ((ln.allowance_amount ?? 0) > 0 ? 'Allowance' : '');
  return {
    key: `u:${ln.id}`,
    shiftDate: null,
    label,
    description: label,
    siteNames: ln.site_name ? [ln.site_name] : [],
    timings: [lineTiming(ln)].filter((t): t is string => !!t),
    // A hand-entered line's Qty is the number of staff; a bare allowance has none.
    operatives: ln.hours || ln.rate ? Number(ln.quantity) || null : null,
    hours: ln.hours || 0,
    rate: ln.rate ? Number(ln.rate) : null,
    rateIsBlended: false,
    amount: ln.amount || 0,
    serviceDetail: (ln.service_detail || '').trim(),
    staffNames: staffNames([ln]),
  };
}

/**
 * The rows an invoice prints. Mirrored for the PDF and email by _group_lines_by_day() in
 * backend/app/services/invoice_pdf.py.
 */
export function groupInvoiceLines(lines: InvoiceLine[]): InvoiceDayRow[] {
  // Lines arranged by hand: one row each, in that order, never merged.
  if (lines.some((l) => l.position != null)) {
    return [...lines]
      .sort((a, b) => (a.position ?? Infinity) === (b.position ?? Infinity) ? a.id - b.id : (a.position ?? Infinity) - (b.position ?? Infinity))
      .map((l) => (l.shift_date ? dayRow(String(l.id), [l]) : undatedRow(l)));
  }

  // One row per kind of shift on a day: same date, description, timing, rate and site.
  // Several operatives on the same shift share a row; a night shift and an afternoon
  // shift on the same day stay separate, so the bill shows what was actually worked.
  const groups = new Map<string, InvoiceLine[]>();
  const undated: InvoiceLine[] = [];

  for (const ln of lines) {
    if (ln.shift_date) {
      const key = [
        ln.shift_date,
        (ln.description || '').trim().toLowerCase(),
        lineTiming(ln) || '',
        Number(ln.rate || 0).toFixed(4),
        ln.site_id ?? '',
        (ln.service_detail || '').trim().toLowerCase(),
      ].join('|');
      const bucket = groups.get(key);
      if (bucket) bucket.push(ln);
      else groups.set(key, [ln]);
    } else {
      undated.push(ln);
    }
  }

  const ordered = [...groups.entries()].sort(([, a], [, b]) => {
    const d = a[0].shift_date!.localeCompare(b[0].shift_date!);
    if (d) return d;
    return (a[0].shift_start || '').localeCompare(b[0].shift_start || '');
  });

  // Allowances and hand-entered charges keep their own row, after the work.
  return [...ordered.map(([key, group]) => dayRow(key, group)), ...undated.map(undatedRow)];
}
