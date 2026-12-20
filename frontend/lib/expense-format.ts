import { format, parseISO } from 'date-fns';
import type { Expense } from '@/lib/types';

export const CAT_LABELS: Record<string, string> = {
  fuel: 'Fuel',
  electricity: 'Electricity',
  rent: 'Rent',
  internet: 'Internet',
  office_supplies: 'Office Supplies',
  maintenance: 'Maintenance',
  travel: 'Travel',
  other: 'Other',
};

export const categoryLabel = (c: string) => CAT_LABELS[c] || c;

/** £1,234.50, with the minus before the pound sign. */
export function gbp(n: number): string {
  const s = `£${Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return n < 0 ? `−${s}` : s;
}

/** "02 Oct 2026". */
export function expenseDay(iso: string): string {
  const d = parseISO(iso);
  return Number.isNaN(d.getTime()) ? iso : format(d, 'dd MMM yyyy');
}

export type ExpenseGroup = { key: string; count: number; ex: number; vat: number; total: number };

/** Cancelled expenses are listed, but never counted in a total. */
export const countedExpenses = (rows: Expense[]) => rows.filter((e) => e.payment_status !== 'cancelled');

export function sumExpenses(rows: Expense[]): Omit<ExpenseGroup, 'key'> {
  const pence = (pick: (e: Expense) => number) => rows.reduce((n, e) => n + Math.round(pick(e) * 100), 0) / 100;
  return {
    count: rows.length,
    ex: pence((e) => e.amount_ex_vat),
    vat: pence((e) => e.vat_amount),
    total: pence((e) => e.total_amount),
  };
}

/** Totals per category, vendor or month, the largest first. */
export function groupExpenses(rows: Expense[], keyOf: (e: Expense) => string): ExpenseGroup[] {
  const groups = new Map<string, Expense[]>();
  for (const e of rows) {
    const key = keyOf(e);
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  return [...groups].map(([key, list]) => ({ key, ...sumExpenses(list) })).sort((a, b) => b.total - a.total);
}

/** Every month from start to end as "YYYY-MM", including the ones with nothing in them. */
export function monthsBetween(start: string, end: string): string[] {
  const out: string[] = [];
  let [y, m] = start.split('-').map(Number);
  const last = end.slice(0, 7);
  while (out.length < 120) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    if (key > last) break;
    out.push(key);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}
