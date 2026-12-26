import { buildDayRange } from './rota-shifts-utils';
import type { RotaJsState } from './rota-shifts-types';

export const MAX_ROTA_DAYS = 90;

/**
 * Give a rota a new start date and length. Shifts normally stay on their own dates, and any
 * left outside the new period are dropped with their attendance. With `moveShifts` the
 * pattern moves with the rota instead: day 1 stays day 1.
 */
export function applyRotaPeriod(
  s: RotaJsState,
  startDate: string,
  dayCount: number,
  moveShifts: boolean
): RotaJsState {
  const days = buildDayRange(startDate, Math.max(1, Math.min(MAX_ROTA_DAYS, Math.floor(dayCount))));
  const target = new Map<string, string>(
    moveShifts
      ? s.days.slice(0, days.length).map((d, i): [string, string] => [d, days[i]])
      : days.map((d): [string, string] => [d, d])
  );
  const shifts: RotaJsState['shifts'] = {};
  for (const [empId, byDay] of Object.entries(s.shifts)) {
    const next: RotaJsState['shifts'][string] = {};
    for (const [dk, list] of Object.entries(byDay || {})) {
      const to = target.get(dk);
      if (to && list?.length) next[to] = list;
    }
    shifts[empId] = next;
  }
  const attendance: RotaJsState['attendance'] = {};
  for (const [key, rec] of Object.entries(s.attendance)) {
    const [empId, dk, si] = key.split(':');
    const to = target.get(dk);
    if (to) attendance[`${empId}:${to}:${si}`] = to === dk ? rec : { ...rec, dk: to };
  }
  return { ...s, days, shifts, attendance };
}

export function countRotaShifts(shifts: RotaJsState['shifts']): number {
  let n = 0;
  for (const byDay of Object.values(shifts)) for (const list of Object.values(byDay || {})) n += list?.length || 0;
  return n;
}
