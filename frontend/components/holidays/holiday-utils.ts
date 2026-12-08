import { ApiError } from '@/lib/api';
import { toast } from '@/lib/toast';
import type { HolidayUnit, LeaveConflict } from '@/lib/types';

function trim(n: number) {
  return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, '');
}

/** Hours shown in the employee's own unit: { value: "12.5", unit: "DAYS" }. */
export function amount(hours: number, unit: HolidayUnit, hoursPerDay: number) {
  if (unit === 'hours' || !hoursPerDay) {
    return { value: trim(Math.round(hours * 10) / 10), unit: 'HOURS' };
  }
  const days = Math.round((hours / hoursPerDay) * 10) / 10;
  return { value: trim(days), unit: Math.abs(days) === 1 ? 'DAY' : 'DAYS' };
}

export function amountText(hours: number, unit: HolidayUnit, hoursPerDay: number) {
  const a = amount(hours, unit, hoursPerDay);
  return `${a.value} ${a.unit.toLowerCase()}`;
}

/** Embargo clashes carried by a 409 from book/decide, or null for any other error. */
export function conflictsFrom(err: unknown): LeaveConflict[] | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const d = err.detail as { conflicts?: LeaveConflict[] } | undefined;
  return d?.conflicts?.length ? d.conflicts : null;
}

/**
 * Run an action that an embargo may refuse. On a clash, ask once and retry with
 * override; any other error is toasted.
 */
export async function withEmbargoOverride(
  run: (override: boolean) => Promise<void>,
  fallbackError: string,
): Promise<void> {
  try {
    await run(false);
  } catch (err) {
    const conflicts = conflictsFrom(err);
    if (!conflicts) {
      toast.error(err instanceof Error ? err.message : fallbackError);
      return;
    }
    toast.confirm(conflicts.map((c) => c.message).join(' · '), async () => {
      try {
        await run(true);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : fallbackError);
      }
    }, { label: 'Go ahead anyway', description: 'This breaks a holiday embargo.' });
  }
}

export const KIND_STYLE: Record<string, { label: string; block: string; dot: string; pending: string }> = {
  annual_leave: { label: 'Holiday', block: 'bg-sky-500 text-white', dot: 'bg-sky-500', pending: 'border-sky-500' },
  toil: { label: 'TOIL', block: 'bg-violet-500 text-white', dot: 'bg-violet-500', pending: 'border-violet-500' },
  sickness: { label: 'Sickness', block: 'bg-amber-500 text-white', dot: 'bg-amber-500', pending: 'border-amber-500' },
  other: { label: 'Other', block: 'bg-slate-500 text-white', dot: 'bg-slate-500', pending: 'border-slate-500' },
};
