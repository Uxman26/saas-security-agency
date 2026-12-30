'use client';

import { useMemo, useState } from 'react';
import { addMonths, eachDayOfInterval, endOfMonth, endOfWeek, format, startOfMonth, startOfWeek } from 'date-fns';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { WorkStatusPill, WorkTypeBadge } from '@/components/assignments/work-status-pill';
import { RecordAvatar } from '@/components/module-dashboard';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { WORK_STATUSES, type WorkRow } from '@/lib/assignment-rows';
import { localDateOffset } from '@/lib/date-format';
import { fmtShortDate, parseDateKey } from '@/lib/rota-shifts-utils';
import { cn } from '@/lib/utils';

type ViewProps = {
  rows: WorkRow[];
  today: string;
  /** Opens the shift: the edit form, or the rota for a vacant one. */
  onOpen?: (row: WorkRow) => void;
};

const TINT: Record<WorkRow['status'], string> = {
  unassigned: 'border-warning/40 bg-warning-soft',
  conflict: 'border-danger/40 bg-danger-soft',
  active: 'border-success/40 bg-success-soft',
  upcoming: 'border-info/30 bg-info-soft',
  completed: 'border-hairline bg-muted/60',
};

const who = (r: WorkRow) => r.staff || 'Unassigned';
const describe = (r: WorkRow) => [who(r), r.site, `${r.start}–${r.end}`, r.clash].filter(Boolean).join(' · ');

function StepButton({ dir, label, onClick }: { dir: 'prev' | 'next'; label: string; onClick: () => void }) {
  const Icon = dir === 'prev' ? ChevronLeft : ChevronRight;
  return (
    <Button type="button" variant="outline" size="icon-sm" aria-label={label} title={label} onClick={onClick}>
      <Icon className="rtl:rotate-180" />
    </Button>
  );
}

/* ---------------------------------------------------------------- calendar ---- */

const CHIPS_PER_DAY = 3;

export function CalendarView({ rows, today, onOpen, onPickDay }: ViewProps & { onPickDay: (day: string) => void }) {
  const [month, setMonth] = useState(() => startOfMonth(parseDateKey(today)));
  const byDay = useMemo(() => {
    const map = new Map<string, WorkRow[]>();
    for (const r of rows) {
      const list = map.get(r.date);
      if (list) list.push(r);
      else map.set(r.date, [r]);
    }
    // What needs someone's attention is never the part hidden behind "more".
    const urgent = (r: WorkRow) => (r.status === 'conflict' || r.status === 'unassigned' ? 0 : 1);
    for (const list of map.values()) list.sort((a, b) => urgent(a) - urgent(b) || a.start.localeCompare(b.start));
    return map;
  }, [rows]);
  const days = eachDayOfInterval({
    start: startOfWeek(month, { weekStartsOn: 1 }),
    end: endOfWeek(endOfMonth(month), { weekStartsOn: 1 }),
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <StepButton dir="prev" label="Previous month" onClick={() => setMonth((m) => addMonths(m, -1))} />
        <StepButton dir="next" label="Next month" onClick={() => setMonth((m) => addMonths(m, 1))} />
        <p className="text-sm font-semibold">{format(month, 'MMMM yyyy')}</p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="ml-auto"
          onClick={() => setMonth(startOfMonth(parseDateKey(today)))}
        >
          This month
        </Button>
      </div>
      <div className="overflow-x-auto">
        <div className="grid min-w-[760px] grid-cols-7 overflow-hidden rounded-lg border-t border-l">
          {['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((d) => (
            <div key={d} className="border-r border-b bg-muted/50 px-2 py-1.5 text-xs font-semibold">
              {d}
            </div>
          ))}
          {days.map((d) => {
            const dk = format(d, 'yyyy-MM-dd');
            const list = byDay.get(dk) ?? [];
            const outside = d.getMonth() !== month.getMonth();
            return (
              <div key={dk} className={cn('min-h-28 space-y-1 border-r border-b p-1.5', outside && 'bg-muted/30 opacity-70')}>
                <div className="flex items-center justify-between">
                  <span
                    className={cn(
                      'flex size-6 items-center justify-center rounded-full text-xs font-medium tabular-nums',
                      dk === today && 'bg-primary text-primary-foreground'
                    )}
                  >
                    {d.getDate()}
                  </span>
                  {list.length ? (
                    <button
                      type="button"
                      className="rounded px-1 text-[11px] font-medium text-primary hover:underline"
                      onClick={() => onPickDay(dk)}
                      aria-label={`Show the ${list.length} shifts on ${fmtShortDate(dk)} in the table`}
                    >
                      {list.length} shift{list.length === 1 ? '' : 's'}
                    </button>
                  ) : null}
                </div>
                {list.slice(0, CHIPS_PER_DAY).map((r) => (
                  <button
                    key={r.key}
                    type="button"
                    disabled={!onOpen}
                    onClick={() => onOpen?.(r)}
                    title={describe(r)}
                    className={cn('block w-full rounded border px-1.5 py-1 text-left text-[11px] leading-tight', TINT[r.status])}
                  >
                    <span className="block truncate font-semibold">{who(r)}</span>
                    <span className="block truncate text-muted-foreground tabular-nums">
                      {r.start} {r.site}
                    </span>
                  </button>
                ))}
                {list.length > CHIPS_PER_DAY ? (
                  <p className="px-1 text-[11px] text-muted-foreground">+{list.length - CHIPS_PER_DAY} more</p>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- timeline ---- */

const DAY_MS = 86_400_000;
const TRACK_PX = 46;

/** Puts shifts that overlap on separate lines, so a clash can be read. */
function stackTracks(list: WorkRow[]): WorkRow[][] {
  const tracks: WorkRow[][] = [];
  for (const r of [...list].sort((a, b) => a.range!.start - b.range!.start)) {
    const free = tracks.find((t) => t[t.length - 1].range!.end <= r.range!.start);
    if (free) free.push(r);
    else tracks.push([r]);
  }
  return tracks;
}

export function TimelineView({ rows, today, now, onOpen }: ViewProps & { now: number }) {
  const [day, setDay] = useState(today);
  const dayStart = new Date(`${day}T00:00:00`).getTime();
  const lanes = useMemo(() => {
    // Includes the tail of a night shift that began the evening before.
    const map = new Map<string, WorkRow[]>();
    for (const r of rows) {
      if (!r.range || r.range.end <= dayStart || r.range.start >= dayStart + DAY_MS) continue;
      const lane = r.guardId != null ? `g${r.guardId}` : r.key;
      const list = map.get(lane);
      if (list) list.push(r);
      else map.set(lane, [r]);
    }
    return [...map.entries()]
      .sort(([, a], [, b]) => Number(!!a[0].staff) - Number(!!b[0].staff) || a[0].staff.localeCompare(b[0].staff))
      .map(([lane, list]) => ({ lane, first: list[0], tracks: stackTracks(list) }));
  }, [rows, dayStart]);
  const pct = (ms: number) => (Math.min(Math.max(ms - dayStart, 0), DAY_MS) / DAY_MS) * 100;
  const showNow = now >= dayStart && now < dayStart + DAY_MS;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <StepButton dir="prev" label="Previous day" onClick={() => setDay(localDateOffset(-1, parseDateKey(day)))} />
        <StepButton dir="next" label="Next day" onClick={() => setDay(localDateOffset(1, parseDateKey(day)))} />
        <Input
          type="date"
          aria-label="Day shown"
          className="w-40"
          value={day}
          onChange={(e) => e.target.value && setDay(e.target.value)}
        />
        <p className="text-sm font-semibold">{fmtShortDate(day)}</p>
        <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={() => setDay(today)}>
          Today
        </Button>
      </div>
      {lanes.length === 0 ? (
        <p className="py-12 text-center text-sm text-muted-foreground">No shifts on this day.</p>
      ) : (
        <div className="overflow-x-auto">
          <div className="relative min-w-[820px]">
            <div className="flex border-b pb-1 text-[11px] text-muted-foreground">
              <div className="w-44 shrink-0" />
              <div className="relative h-4 flex-1">
                {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => (
                  <span key={h} className="absolute tabular-nums" style={{ left: `${(h / 24) * 100}%` }}>
                    {String(h).padStart(2, '0')}:00
                  </span>
                ))}
              </div>
            </div>
            {lanes.map(({ lane, first, tracks }) => (
              <div key={lane} className="flex items-center border-b">
                <div className="flex w-44 shrink-0 items-center gap-2 py-2 pr-2">
                  <RecordAvatar name={first.staff} className="size-7 text-[10px]" />
                  <span className="truncate text-sm font-medium" title={who(first)}>
                    {who(first)}
                  </span>
                </div>
                <div
                  style={{ height: tracks.length * TRACK_PX + 4 }}
                  className="relative flex-1 bg-[repeating-linear-gradient(90deg,var(--border)_0_1px,transparent_1px_12.5%)]"
                >
                  {tracks.flatMap((track, line) => track.map((r) => {
                    const left = pct(r.range!.start);
                    return (
                      <button
                        key={r.key}
                        type="button"
                        disabled={!onOpen}
                        onClick={() => onOpen?.(r)}
                        title={describe(r)}
                        className={cn(
                          'absolute overflow-hidden rounded-md border px-2 text-left text-[11px] leading-tight',
                          TINT[r.status]
                        )}
                        style={{
                          left: `${left}%`,
                          width: `${pct(r.range!.end) - left}%`,
                          top: line * TRACK_PX + 4,
                          height: TRACK_PX - 4,
                        }}
                      >
                        <span className="block truncate font-semibold">{r.site || 'No site'}</span>
                        <span className="block truncate text-muted-foreground tabular-nums">
                          {r.start}–{r.end}
                        </span>
                      </button>
                    );
                  }))}
                  {showNow ? (
                    <span aria-hidden className="pointer-events-none absolute inset-y-0 w-0.5 bg-primary" style={{ left: `${pct(now)}%` }} />
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------- board ---- */

const CARDS_PER_COLUMN = 25;

export function BoardView({ rows, onOpen }: ViewProps) {
  return (
    <div className="overflow-x-auto">
      <div className="grid min-w-[1050px] grid-cols-5 gap-3">
        {WORK_STATUSES.map(({ value, label }) => {
          const list = rows
            .filter((r) => r.status === value)
            // Finished work reads newest first, everything else soonest first.
            .sort((a, b) => `${a.date}${a.start}`.localeCompare(`${b.date}${b.start}`) * (value === 'completed' ? -1 : 1));
          return (
            <section key={value} className="rounded-xl bg-muted/50 p-2" aria-label={label}>
              <h3 className="flex items-center justify-between px-1 pb-2">
                <WorkStatusPill status={value} />
                <span className="text-xs font-semibold text-muted-foreground tabular-nums">{list.length}</span>
              </h3>
              <div className="max-h-[60vh] space-y-2 overflow-y-auto">
                {list.slice(0, CARDS_PER_COLUMN).map((r) => (
                  <button
                    key={r.key}
                    type="button"
                    disabled={!onOpen}
                    onClick={() => onOpen?.(r)}
                    className="block w-full rounded-lg border bg-surface p-2.5 text-left text-xs shadow-sm enabled:hover:border-primary/50"
                  >
                    <span className="flex items-start justify-between gap-2">
                      <span className="text-sm font-semibold">{who(r)}</span>
                      <WorkTypeBadge type={r.shiftType} compact />
                    </span>
                    <span className="mt-1 block text-muted-foreground">{r.site || 'No site'}</span>
                    <span className="mt-1 block tabular-nums">
                      {fmtShortDate(r.date)} · {r.start}–{r.end}
                    </span>
                    {r.clash ? <span className="mt-1 block font-medium text-danger">{r.clash}</span> : null}
                  </button>
                ))}
                {list.length === 0 ? <p className="px-1 py-4 text-center text-xs text-muted-foreground">None</p> : null}
                {list.length > CARDS_PER_COLUMN ? (
                  <p className="px-1 text-center text-xs text-muted-foreground">
                    +{list.length - CARDS_PER_COLUMN} more. Narrow the filters to see them.
                  </p>
                ) : null}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
