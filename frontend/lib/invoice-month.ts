import { localDateKey } from '@/lib/date-format';

/**
 * The month an invoice's work belongs to, as "YYYY-MM". It is kept apart from the invoice
 * date: work done in November is often invoiced in December and paid in January.
 */

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export const MONTH_OPTIONS = MONTH_NAMES.map((label, i) => ({ value: String(i + 1).padStart(2, '0'), label }));

/** "2026-11" from a date or month; '' when there is none. */
export const monthKey = (date?: string | null): string => (/^\d{4}-\d{2}/.test(date ?? '') ? date!.slice(0, 7) : '');

/** "November 2026" from a date or "2026-11"; '' when there is none. */
export function monthLabel(date?: string | null): string {
  const key = monthKey(date);
  return key ? `${MONTH_NAMES[Number(key.slice(5)) - 1]} ${key.slice(0, 4)}` : '';
}

/** "2026-11" moved by `n` months. */
export function addMonths(month: string, n: number): string {
  const i = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
}

/** First and last day of a month. */
export function monthRange(month: string): { start: string; end: string } {
  const last = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  return { start: `${month}-01`, end: `${month}-${last}` };
}

/**
 * The month offered until someone picks one: the month the typed period ends in, else the
 * month of the last dated line, else the month before the invoice is raised.
 */
export function suggestInvoiceMonth(opts: {
  periodEnd?: string;
  lineDates?: string[];
  invoiceDate?: string;
}): string {
  const lastLine = (opts.lineDates ?? []).filter(Boolean).sort().at(-1);
  return monthKey(opts.periodEnd) || monthKey(lastLine) || addMonths(monthKey(opts.invoiceDate) || monthKey(localDateKey()), -1);
}
