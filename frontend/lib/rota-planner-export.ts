import { api } from '@/lib/api';
import { downloadBlob } from '@/lib/download-blob';
import {
  attKey,
  attStatusLabel,
  countedHoursForAttendance,
  normalizeAttStatus,
  payableHoursForAttendance,
  shiftPayAmount,
  shiftSiteLine,
} from '@/lib/rota-shifts-utils';
import type { RotaJsState, ShiftRec } from '@/lib/rota-shifts-types';
import { serializePlannerState } from '@/lib/rota-planner-persist';

function csvCell(value: string | number | null | undefined) {
  const s = value == null ? '' : String(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function rotaFilename(state: RotaJsState, ext: string, who?: string) {
  const from = state.days[0] || 'start';
  const to = state.days[state.days.length - 1] || 'end';
  const safe = (s: string) => s.replace(/[^\w.-]+/g, '_').slice(0, 40);
  const person = who ? `${safe(who)}_` : '';
  return `${person}${safe(state.rotaName || 'rota')}_${from}_${to}.${ext}`;
}


export function downloadPlannerRotaCsv(
  state: RotaJsState,
  resolveShiftRate: (shift: ShiftRec, empId: string) => number,
  /** Mirrors the rota's Payable column permission — omits the column entirely when false. */
  includePayable = true
) {
  if (!state.days.length) return false;

  const header = [
    'Employee',
    'Role',
    'Date',
    'Start',
    'End',
    'Site',
    'Hours',
    'Status',
    'Rate',
    ...(includePayable ? ['Payable'] : []),
    'Note',
  ];
  const lines = [header.map(csvCell).join(',')];

  for (const emp of state.employees) {
    let wrote = false;
    for (const dk of state.days) {
      const list = state.shifts[emp.id]?.[dk] || [];
      list.forEach((sh, idx) => {
        wrote = true;
        const a = state.attendance[attKey(emp.id, dk, idx)];
        const status = normalizeAttStatus(a?.status);
        const hours = countedHoursForAttendance(sh, a, state.inclBreaks);
        const payableHrs = payableHoursForAttendance(sh, a, state.inclBreaks);
        const rate = resolveShiftRate(sh, emp.id);
        const payable = shiftPayAmount(payableHrs, rate, sh.payType ?? emp.payType);
        lines.push(
          [
            emp.name,
            emp.role,
            dk,
            sh.start,
            sh.end,
            shiftSiteLine(sh) || sh.site || '',
            hours.toFixed(2),
            status ? attStatusLabel(status, a?.cancelReason) : '',
            rate.toFixed(2),
            ...(includePayable ? [payable.toFixed(2)] : []),
            a?.note || '',
          ]
            .map(csvCell)
            .join(',')
        );
      });
    }
    if (!wrote) {
      lines.push(
        [emp.name, emp.role, '', '', '', '', '0.00', '', '', ...(includePayable ? ['0.00'] : []), '']
          .map(csvCell)
          .join(',')
      );
    }
  }

  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  downloadBlob(blob, rotaFilename(state, 'csv'));
  return true;
}

export async function downloadPlannerRotaPdf(
  state: RotaJsState,
  who?: string,
  /** The company's sites, so each shift is coloured in the PDF as it is on the rota. */
  sites?: ReadonlyArray<{ name?: string | null; color?: string | null }>
) {
  if (!state.days.length) return false;
  const payload = JSON.parse(serializePlannerState(state)) as Record<string, unknown>;
  payload.rotaName = state.rotaName;
  const siteColors: Record<string, string> = {};
  for (const s of sites ?? []) {
    const key = (s.name || '').trim().toLowerCase();
    if (key && s.color && !siteColors[key]) siteColors[key] = s.color;
  }
  payload.siteColors = siteColors;
  const blob = await api.rotaPlans.exportPlanner(JSON.stringify(payload), 'pdf');
  downloadBlob(blob, rotaFilename(state, 'pdf', who));
  return true;
}

