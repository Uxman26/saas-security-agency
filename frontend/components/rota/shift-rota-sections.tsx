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
const ATT_PREFIX = 'Attendance: ';

export function ShiftRotaSections({ shift, attendance, compact, className }: Props) {
  const rawStatus = (attendance?.status || '').trim();
  const attStatus = attendance ? normalizeAttStatus(attendance.status) : null;
  const lateMins = Math.max(0, Number(attendance?.lateMinutes) || 0);
  const attNote = formatNoteTimestamps((attendance?.note || '').trim());
  const overtime = latestShiftAdjustment(shift, 'overtime');
  const early = latestShiftAdjustment(shift, 'early_finish');
  const otMins = overtime ? minutesBetweenTimes(overtime.scheduledEnd, overtime.actualEnd) : 0;
  const earlyMins = early ? minutesBetweenTimes(early.actualEnd, early.scheduledEnd) : 0;
  const attLine = attendanceStatusLine({
    status: attStatus || rawStatus,
    lateMinutes: attStatus === 'late' || rawStatus.toLowerCase() === 'late' ? lateMins : 0,
  });
  const otLine = otMins > 0 ? attendanceStatusLine({ overtimeMinutes: otMins }) : '';
  const earlyLine = earlyMins > 0 ? attendanceStatusLine({ earlyMinutes: earlyMins, status: 'early_leave' }) : '';
  const site = shiftSiteLine(shift);
  const notes = (shift.notes || '').trim();
  const label = (shift.label || '').trim();
  const description = notes || label;
  const showAtt = !!attStatus || lateMins > 0 || ['early_leave', 'early_finish', 'booked_off', 'completed'].includes(rawStatus);
  const showOt = !!overtime && otMins > 0;
  const showEarly = !!early && earlyMins > 0;
  const hasExtras = showAtt || showOt || showEarly;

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
                {compact && attLine.startsWith(ATT_PREFIX) ? (
                  <>
                    <span className="sr-only @min-[130px]:not-sr-only">{ATT_PREFIX}</span>
                    {attLine.slice(ATT_PREFIX.length)}
                  </>
                ) : (
                  attLine
                )}
              </div>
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
