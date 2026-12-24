'use client';

import type { AttendanceRec, ShiftRec } from '@/lib/rota-shifts-types';
import { hasAgreedHours, isCancelledStatus, shiftTypeOption } from '@/lib/rota-shifts-types';
import {
  agreedClientHours,
  agreedPaidHours,
  attendanceStatusLine,
  attStatusBarColor,
  formatNoteTimestamps,
  latestShiftAdjustment,
  minutesBetweenTimes,
  normalizeAttStatus,
  shiftSiteLine,
} from '@/lib/rota-shifts-utils';
import { cn } from '@/lib/utils';

type Props = {
  shift: ShiftRec;
  attendance?: AttendanceRec | null;
  /** Compact for grid cells; roomy for Description dialog */
  compact?: boolean;
  className?: string;
  /** Minutes of overtime a staff member has asked for and a manager has not decided yet. */
  pendingOvertimeMinutes?: number;
  /** Opens the pending request for review. */
  onPendingOvertimeClick?: () => void;
};

/** Coloured MORNING / AFTERNOON / EVENING / NIGHT badge for a shift. */
export function ShiftTypeBadge({
  shiftType,
  compact,
  short,
  className,
}: {
  shiftType: ShiftRec['shiftType'];
  compact?: boolean;
  /** Three letters while the surrounding container is narrow. */
  short?: boolean;
  className?: string;
}) {
  const opt = shiftTypeOption(shiftType);
  if (!opt) return null;
  return (
    <span
      className={cn(
        'shrink-0 rounded font-bold uppercase leading-none border border-border/60',
        compact ? 'px-1 py-0.5 text-[8px]' : 'px-1.5 py-1 text-[10px] tracking-wide',
        short && '@max-[130px]:border-0 @max-[130px]:px-0.5',
        className
      )}
      style={{ backgroundColor: opt.bg, color: opt.text }}
      title={`Shift type: ${opt.label}`}
    >
      {short ? (
        // In a narrow day column the full word would push the times out.
        <>
          <span className="@min-[130px]:hidden" aria-hidden>
            {opt.label === 'NIGHT' ? 'NGT' : opt.label.slice(0, 3)}
          </span>
          <span className="sr-only @min-[130px]:not-sr-only">{opt.label}</span>
        </>
      ) : (
        opt.label
      )}
    </span>
  );
}

/** Dropped from view in a narrow day column; the colour and tooltip still say what it is. */
const ATT_PREFIXES = ['Attendance: ', 'Clock In: '];

/** Minutes after the shift end that still count as clocking out on time. */
const CLOCK_OUT_GRACE = 5;

/**
 * How the clock out compares with the end of the shift (its overtime end if overtime was
 * recorded): "On time", "Late 25 mins", "Early 10 mins", or null when none is recorded.
 */
export function clockOutState(shift: ShiftRec, attendance?: AttendanceRec | null) {
  const out = (attendance?.clockOut || '').trim();
  if (!out) return null;
  const overtime = latestShiftAdjustment(shift, 'overtime');
  const end = (overtime?.actualEnd || shift.end || '').trim();
  if (!end) return { tone: 'ok' as const, label: `On time (${out})` };
  // Nearest way round the clock, so 00:10 after a 23:45 end is 25 mins late, not 23h early.
  let diff = minutesBetweenTimes(end, out);
  if (diff > 12 * 60) diff -= 24 * 60;
  const span = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m} mins`);
  if (diff > CLOCK_OUT_GRACE) return { tone: 'late' as const, label: `Late ${span(diff)} (${out})` };
  if (diff < -CLOCK_OUT_GRACE) return { tone: 'early' as const, label: `Early ${span(-diff)} (${out})` };
  return { tone: 'ok' as const, label: `On time (${out})` };
}

export function ShiftRotaSections({
  shift,
  attendance,
  compact,
  className,
  pendingOvertimeMinutes = 0,
  onPendingOvertimeClick,
}: Props) {
  const rawStatus = (attendance?.status || '').trim();
  const attStatus = attendance ? normalizeAttStatus(attendance.status) : null;
  const lateMins = Math.max(0, Number(attendance?.lateMinutes) || 0);
  const attNote = formatNoteTimestamps((attendance?.note || '').trim());
  const overtime = latestShiftAdjustment(shift, 'overtime');
  const early = latestShiftAdjustment(shift, 'early_finish');
  const otMins = overtime ? minutesBetweenTimes(overtime.scheduledEnd, overtime.actualEnd) : 0;
  const earlyMins = early ? minutesBetweenTimes(early.actualEnd, early.scheduledEnd) : 0;
  const worked = attStatus === 'on_time' || attStatus === 'late';
  const baseLine = attendanceStatusLine({
    status: attStatus || rawStatus,
    lateMinutes: attStatus === 'late' || rawStatus.toLowerCase() === 'late' ? lateMins : 0,
  });
  // A worked shift reads as its clock in and clock out.
  const attLine = worked ? baseLine.replace(/^Attendance: /, 'Clock In: ') : baseLine;
  const out = worked ? clockOutState(shift, attendance) : null;
  // Overtime from an approved staff request says so, as the pending one beside it does.
  const otLine =
    otMins > 0 ? `${attendanceStatusLine({ overtimeMinutes: otMins })}${overtime?.requestId ? ' approved' : ''}` : '';
  const pendingLine =
    pendingOvertimeMinutes > 0 ? `${attendanceStatusLine({ overtimeMinutes: pendingOvertimeMinutes })} pending` : '';
  const earlyLine = earlyMins > 0 ? attendanceStatusLine({ earlyMinutes: earlyMins, status: 'early_leave' }) : '';
  const site = shiftSiteLine(shift);
  const notes = (shift.notes || '').trim();
  const label = (shift.label || '').trim();
  const description = notes || label;
  const showAtt = !!attStatus || lateMins > 0 || ['early_leave', 'early_finish', 'booked_off', 'completed'].includes(rawStatus);
  const showOt = !!overtime && otMins > 0;
  const showEarly = !!early && earlyMins > 0;
  const hasExtras = showAtt || showOt || showEarly || !!pendingLine;

  const labelCls = compact
    ? 'text-[10px] font-semibold leading-tight normal-case'
    : 'text-xs font-semibold uppercase tracking-wide';
  const bodyCls = compact ? 'text-[11px] leading-tight' : 'text-sm leading-snug';
  const timeCls = compact
    ? 'text-[12px] font-semibold leading-tight tracking-tighter tabular-nums'
    : 'text-sm leading-snug font-medium tabular-nums';
  const noteCls = compact
    ? 'text-[9px] text-muted-foreground italic line-clamp-2 break-all'
    : 'text-xs text-muted-foreground italic break-words';

  return (
    <div className={cn('min-w-0', compact ? '@container space-y-0.5 tracking-tight [word-spacing:0.12em]' : 'space-y-1', className)}>
      <div className={cn('flex min-w-0 items-center justify-between', compact ? 'flex-wrap gap-x-0.5' : 'gap-x-1')}>
        <span className={cn(timeCls, 'truncate')}>
          {compact ? `${shift.start}–${shift.end}` : `Time: ${shift.start} – ${shift.end}`}
        </span>
        <ShiftTypeBadge shiftType={shift.shiftType} compact={compact} short={compact} />
      </div>
      <div
        className={cn(
          bodyCls,
          'font-bold text-foreground',
          // In a grid cell the site name breaks onto another line after roughly 20 characters
          // instead of being cut off.
          compact ? 'line-clamp-2 max-w-[20ch] break-words whitespace-normal @max-[130px]:text-[10px]' : 'truncate'
        )}
        title={site}
      >
        {compact ? site : `Site: ${site}`}
      </div>
      {description ? (
        <div className={cn(noteCls)} title={description}>
          {compact ? description : `Description: ${description}`}
        </div>
      ) : null}

      {hasExtras ? (
        <div className={cn(compact ? 'space-y-0.5 pt-0.5' : 'space-y-1.5 pt-2 border-t mt-2')}>
          {showAtt ? (
            <div className="min-w-0 space-y-0.5">
              <div
                className={cn(labelCls, 'whitespace-normal break-words normal-case')}
                style={{ color: attStatusBarColor(attStatus || rawStatus) || undefined }}
                title={attLine}
              >
                {(() => {
                  const prefix = compact ? ATT_PREFIXES.find((p) => attLine.startsWith(p)) : undefined;
                  return prefix ? (
                    <>
                      <span className="sr-only @min-[130px]:not-sr-only">{prefix}</span>
                      {attLine.slice(prefix.length)}
                    </>
                  ) : (
                    attLine
                  );
                })()}
              </div>
              {worked ? (
                <div
                  className={cn(
                    labelCls,
                    'whitespace-normal break-words normal-case',
                    !out && 'text-muted-foreground',
                    out?.tone === 'ok' && 'text-emerald-700 dark:text-emerald-400',
                    out?.tone === 'late' && 'text-orange-600 dark:text-orange-400',
                    out?.tone === 'early' && 'text-amber-700 dark:text-amber-300'
                  )}
                  title={`Clock Out: ${out ? out.label : 'Not marked'}`}
                >
                  <span className={compact ? 'sr-only @min-[130px]:not-sr-only' : undefined}>Clock Out: </span>
                  {out ? out.label : 'Not marked'}
                </div>
              ) : null}
              {hasAgreedHours(attStatus) ? (
                <div className={cn(bodyCls, 'text-muted-foreground')}>
                  Paid: {agreedPaidHours(attendance).toFixed(2)}h
                  {agreedClientHours(attendance) > 0 ||
                  (attendance?.clientHours != null && String(attendance.clientHours).trim() !== '')
                    ? ` · Client: ${Number(String(attendance?.clientHours ?? '0')).toFixed(2)}h`
                    : ''}
                </div>
              ) : null}
              {attNote ? (
                <div className={noteCls}>
                  {isCancelledStatus(attStatus) ? 'Cancellation note' : 'Note'}: {attNote}
                </div>
              ) : null}
            </div>
          ) : null}

          {showOt ? (
            <div className="min-w-0 space-y-0.5">
              <div className={cn(labelCls, 'text-sky-700 dark:text-sky-300 whitespace-normal break-words normal-case')} title={otLine}>
                {otLine}
              </div>
              {(overtime?.reason || '').trim() ? (
                <div className={noteCls}>Note: {(overtime?.reason || '').trim()}</div>
              ) : null}
            </div>
          ) : null}

          {pendingLine ? (
            onPendingOvertimeClick ? (
              <button
                type="button"
                className={cn(
                  labelCls,
                  'block text-left text-orange-600 underline-offset-2 hover:underline dark:text-orange-400 whitespace-normal break-words normal-case'
                )}
                title={`${pendingLine} — review`}
                onClick={(e) => {
                  e.stopPropagation();
                  onPendingOvertimeClick();
                }}
              >
                {pendingLine}
              </button>
            ) : (
              <div
                className={cn(labelCls, 'text-orange-600 dark:text-orange-400 whitespace-normal break-words normal-case')}
                title={pendingLine}
              >
                {pendingLine}
              </div>
            )
          ) : null}

          {showOt && showEarly ? (
            <div className={cn(bodyCls, 'text-muted-foreground text-center')}>or</div>
          ) : null}

          {showEarly ? (
            <div className="min-w-0 space-y-0.5">
              <div className={cn(labelCls, 'text-amber-700 dark:text-amber-300 whitespace-normal break-words normal-case')} title={earlyLine}>
                {earlyLine}
              </div>
              {early?.payableHours != null || early?.chargeableHours != null ? (
                <div className={cn(bodyCls, 'text-muted-foreground')}>
                  Payable: {Number(early?.payableHours ?? 0).toFixed(2)}h · Chargeable:{' '}
                  {Number(early?.chargeableHours ?? 0).toFixed(2)}h
                </div>
              ) : null}
              {(early?.reason || '').trim() ? (
                <div className={noteCls}>Note: {(early?.reason || '').trim()}</div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
