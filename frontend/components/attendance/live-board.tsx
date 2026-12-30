'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  Building2,
  Calendar,
  CalendarCheck,
  CheckCircle2,
  ChevronsUpDown,
  Clock,
  ExternalLink,
  LogIn,
  LogOut,
  Radio,
  User,
  Users,
  XCircle,
} from 'lucide-react';
import { Pill, ProgressBar, SURFACE, type BadgeTone } from '@/components/module-dashboard';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { liveBySite, relativeTime, type DueUpcomingItem, type LiveRow, type LiveState } from '@/lib/attendance-dashboard';
import { formatDateUK } from '@/lib/date-format';
import { rotaFixHref } from '@/lib/rota-links';
import { cn } from '@/lib/utils';

type Icon = React.ComponentType<{ className?: string }>;

const STATE: Record<LiveState, { label: string; tone: BadgeTone; icon: Icon }> = {
  due: { label: 'Due', tone: 'warning', icon: Clock },
  not_clocked_in: { label: 'Not clocked in', tone: 'danger', icon: XCircle },
  missed: { label: 'Missed', tone: 'danger', icon: XCircle },
  clocked_in: { label: 'Clocked in', tone: 'positive', icon: CheckCircle2 },
  not_clocked_out: { label: 'Not clocked out', tone: 'warning', icon: LogOut },
  clocked_out: { label: 'Clocked out', tone: 'muted', icon: CheckCircle2 },
  absent: { label: 'Absent', tone: 'danger', icon: XCircle },
};

const ICON_TONE: Partial<Record<BadgeTone, string>> = {
  positive: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-danger-soft text-danger',
};

const needsAttention = (r: LiveRow) => r.state === 'not_clocked_in' || r.state === 'missed';
const hm = (v?: string | null) => (v ? v.slice(0, 5) : '—');

function StatePill({ row }: { row: LiveRow }) {
  const s = STATE[row.state];
  return (
    <Pill tone={s.tone} dot>
      {s.label}
      {row.late && row.state === 'clocked_in' ? ' (late)' : ''}
    </Pill>
  );
}

/** Something that happened reads "2 min ago"; a shift nobody has clocked into says so. */
function eventText(row: LiveRow, now: number): string {
  const rel = relativeTime(row.eventAt, now);
  if (row.state === 'due') return `Starts ${rel}`;
  if (row.state === 'not_clocked_in' || row.state === 'missed') return `Started ${rel}`;
  return rel;
}

function LiveBadge({ online }: { online: boolean }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-bold tracking-wide text-white uppercase',
        online ? 'bg-emerald-700' : 'bg-slate-600'
      )}
      title={online ? 'Updates by itself every 30 seconds' : 'Could not refresh. Trying again every 30 seconds.'}
      role="status"
    >
      <span className={cn('size-1.5 rounded-full bg-white', online && 'motion-safe:animate-pulse')} />
      {online ? 'Live' : 'Reconnecting'}
    </span>
  );
}

function Panel({
  icon: Icon,
  title,
  count,
  right,
  live,
  className,
  children,
}: {
  icon: Icon;
  title: string;
  count?: number;
  right?: React.ReactNode;
  /** The orange header used by the live panels. */
  live?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section className={cn(SURFACE, 'flex min-w-0 flex-col overflow-hidden border', className)}>
      <div
        className={cn(
          'flex items-center justify-between gap-3 px-5 py-3.5',
          live ? 'bg-gradient-to-r from-orange-700 to-orange-600 text-white' : 'border-b border-hairline'
        )}
      >
        <h2 className="flex min-w-0 items-center gap-2.5 text-base font-semibold tracking-tight">
          <Icon className={cn('size-5 shrink-0', !live && 'text-primary')} />
          <span className="truncate">{title}</span>
          {count != null ? (
            <span className="rounded-full bg-foreground/[0.06] px-2 py-0.5 text-xs font-semibold tabular-nums text-muted-foreground">
              {count}
            </span>
          ) : null}
        </h2>
        {right}
      </div>
      {children}
    </section>
  );
}

function Empty({ icon: Icon, children }: { icon: Icon; children: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-5 py-10 text-center text-sm text-muted-foreground">
      <Icon className="size-8 opacity-60" />
      <p>{children}</p>
    </div>
  );
}

function LinkButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex shrink-0 items-center gap-1 rounded text-sm font-semibold text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {children}
      <ArrowRight className="size-4" />
    </button>
  );
}

/* ------------------------------------------------------------------ figures ---- */

export type FigureCard = {
  key: string;
  label: string;
  value: number;
  caption: string;
  icon: Icon;
  tone: 'orange' | 'green' | 'red' | 'blue';
  onClick: () => void;
};

const CARD_TONE: Record<FigureCard['tone'], { card: string; icon: string; value: string }> = {
  orange: { card: 'from-warning-soft', icon: 'text-primary', value: 'text-foreground' },
  green: { card: 'from-success-soft', icon: 'text-success', value: 'text-foreground' },
  red: { card: 'from-danger-soft', icon: 'text-danger', value: 'text-danger' },
  blue: { card: 'from-info-soft', icon: 'text-info', value: 'text-foreground' },
};

/** The tinted figures across the top; each one opens the list behind it. */
export function FigureCards({ cards }: { cards: FigureCard[] }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      {cards.map(({ key, label, value, caption, icon: Icon, tone, onClick }) => {
        const t = CARD_TONE[tone];
        return (
          <button
            key={key}
            type="button"
            onClick={onClick}
            className={cn(
              'min-w-0 rounded-2xl border border-hairline bg-surface bg-gradient-to-br to-surface p-4 text-left shadow-card transition-shadow hover:shadow-card-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
              t.card
            )}
          >
            <span className="flex items-center gap-2 text-sm font-semibold">
              <Icon className={cn('size-5 shrink-0', t.icon)} />
              <span className="truncate">{label}</span>
            </span>
            <span className={cn('mt-2 block text-3xl leading-none font-bold tabular-nums', value ? t.value : 'text-foreground')}>
              {value.toLocaleString('en-GB')}
            </span>
            <span className="mt-1.5 block truncate text-xs text-muted-foreground">{caption}</span>
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------- tables ---- */

type BookProps = {
  canBook: boolean;
  /** Can edit rotas, so each shift links to its Mark attendance box on the rota. */
  canMark: boolean;
  onBookOn: (assignmentId: number, guardId: number) => void;
  onBookOff: (assignmentId: number, guardId: number) => void;
};

const canBookRow = (row: LiveRow) => row.state !== 'clocked_out' && row.state !== 'absent';

function BookButton({ row, onBookOn, onBookOff }: { row: LiveRow } & Pick<BookProps, 'onBookOn' | 'onBookOff'>) {
  const off = row.state === 'clocked_in' || row.state === 'not_clocked_out';
  const Icon = off ? LogOut : LogIn;
  return (
    <Button
      size="sm"
      variant={needsAttention(row) ? 'default' : 'outline'}
      onClick={() => (off ? onBookOff : onBookOn)(row.assignment_id, row.guard_id)}
      aria-label={`${off ? 'Clock out' : 'Clock in'} ${row.guard_name} at the shift ${off ? 'end' : 'start'} (on time)`}
      title={`Records the shift ${off ? 'end' : 'start'} time, on time. Use Edit / Mark to record a different time.`}
    >
      <Icon className="size-3.5" />
      {off ? 'Clock out' : 'Clock in'}
    </Button>
  );
}

/** Opens the rota in a new tab with this shift's attendance box already up. */
function MarkLink({ row }: { row: LiveRow }) {
  const label = `${row.marked ? 'Edit' : 'Mark'} attendance for ${row.guard_name} on the rota (opens in a new tab)`;
  return (
    <Button size="sm" variant="outline" asChild>
      <Link href={rotaFixHref(row, 'attendance')} target="_blank" rel="noopener" aria-label={label} title={label}>
        {row.marked ? 'Edit' : 'Mark'}
        <ExternalLink className="size-3.5" />
      </Link>
    </Button>
  );
}

function RowActions({ row, canBook, canMark, onBookOn, onBookOff }: { row: LiveRow } & BookProps) {
  const book = canBook && canBookRow(row);
  const mark = canMark && !!row.rota_plan_id;
  if (!book && !mark) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {book ? <BookButton row={row} onBookOn={onBookOn} onBookOff={onBookOff} /> : null}
      {mark ? <MarkLink row={row} /> : null}
    </span>
  );
}

type Column = 'status' | 'update' | 'action';

function LiveTable({ rows, now, columns, ...book }: { rows: LiveRow[]; now: number; columns: Column[] } & BookProps) {
  // Shift order until someone clicks the Staff heading, then A–Z, then Z–A.
  const [sort, setSort] = useState<'none' | 'ascending' | 'descending'>('none');
  const sorted = useMemo(() => {
    if (sort === 'none') return rows;
    const dir = sort === 'ascending' ? 1 : -1;
    return [...rows].sort((a, b) => dir * a.guard_name.localeCompare(b.guard_name));
  }, [rows, sort]);
  // Narrow panels fold the site, then the shift, under the name so the last column stays in view.
  const wide = columns.length > 1;
  const siteCol = wide ? 'hidden @min-[660px]:table-cell' : 'hidden @min-[500px]:table-cell';
  const siteLine = wide ? '@min-[660px]:hidden' : '@min-[500px]:hidden';
  return (
    <div className="@container px-3 pb-3">
      <Table className="text-[13px] [&_td]:px-2 [&_th]:px-2">
        <TableHeader>
          <TableRow>
            <TableHead aria-sort={sort}>
              <button
                type="button"
                className="inline-flex items-center gap-1 hover:text-foreground"
                onClick={() => setSort((s) => (s === 'none' ? 'ascending' : s === 'ascending' ? 'descending' : 'none'))}
              >
                Staff <ChevronsUpDown className="size-3.5" />
              </button>
            </TableHead>
            <TableHead className={siteCol}>Site</TableHead>
            <TableHead className="hidden @min-[440px]:table-cell">Shift</TableHead>
            {columns.includes('status') ? <TableHead className="hidden @min-[440px]:table-cell">Status</TableHead> : null}
            {columns.includes('update') ? <TableHead>Last update</TableHead> : null}
            {columns.includes('action') ? <TableHead>Action</TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((row) => (
            <TableRow key={row.assignment_id} className={cn(needsAttention(row) && 'bg-danger-soft/50')}>
              <TableCell className="whitespace-normal">
                <span className="flex items-center gap-2">
                  <User className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0">
                    <span className="block font-medium">{row.guard_name}</span>
                    <span className={cn('block text-xs text-muted-foreground', siteLine)}>{row.site_name}</span>
                    <span className="block text-xs text-muted-foreground tabular-nums @min-[440px]:hidden">
                      {hm(row.shift_start)} – {hm(row.shift_end)}
                    </span>
                    {columns.includes('status') ? (
                      <span className="mt-1 block @min-[440px]:hidden">
                        <StatePill row={row} />
                      </span>
                    ) : null}
                  </span>
                </span>
              </TableCell>
              <TableCell className={cn('whitespace-normal', siteCol)}>{row.site_name}</TableCell>
              <TableCell className="hidden whitespace-nowrap tabular-nums @min-[440px]:table-cell">
                {hm(row.shift_start)} – {hm(row.shift_end)}
              </TableCell>
              {columns.includes('status') ? (
                <TableCell className="hidden @min-[440px]:table-cell">
                  <StatePill row={row} />
                </TableCell>
              ) : null}
              {columns.includes('update') ? (
                <TableCell className="whitespace-normal text-muted-foreground">{eventText(row, now)}</TableCell>
              ) : null}
              {columns.includes('action') ? (
                <TableCell>
                  <RowActions row={row} {...book} />
                </TableCell>
              ) : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

const Loading = () => <p className="px-5 py-10 text-center text-sm text-muted-foreground">Loading today&apos;s shifts…</p>;

const NO_BOOK: BookProps = { canBook: false, canMark: false, onBookOn: () => {}, onBookOff: () => {} };
const OVERVIEW_ROWS = 8;

/** Most recent first; shifts still to start follow, soonest first. */
function byRecency(rows: LiveRow[], now: number): LiveRow[] {
  return [...rows].sort((a, b) => {
    const fa = a.eventAt > now;
    const fb = b.eventAt > now;
    if (fa !== fb) return fa ? 1 : -1;
    return fa ? a.eventAt - b.eventAt : b.eventAt - a.eventAt;
  });
}

type PanelProps = { rows: LiveRow[]; now: number; loading: boolean; className?: string };

export function LiveActivityTable({ rows, now, loading, online, onViewAll, className }: PanelProps & { online: boolean; onViewAll: () => void }) {
  const recent = useMemo(() => byRecency(rows, now).slice(0, OVERVIEW_ROWS), [rows, now]);
  return (
    <Panel live icon={Radio} title="Live Activity" right={<LiveBadge online={online} />} className={className}>
      {loading ? (
        <Loading />
      ) : rows.length ? (
        <>
          <LiveTable rows={recent} now={now} columns={['status', 'update']} {...NO_BOOK} />
          {rows.length > recent.length ? (
            <div className="mt-auto flex justify-end px-5 pb-4">
              <LinkButton onClick={onViewAll}>View all {rows.length} shifts</LinkButton>
            </div>
          ) : null}
        </>
      ) : (
        <Empty icon={Radio}>No shifts today.</Empty>
      )}
    </Panel>
  );
}

export function LiveActivityFeed({ rows, now, loading, online, onViewAll, className }: PanelProps & { online: boolean; onViewAll: () => void }) {
  const recent = useMemo(() => byRecency(rows, now), [rows, now]);
  return (
    <Panel live icon={Radio} title="Live Activity" right={<LiveBadge online={online} />} className={className}>
      {loading ? (
        <Loading />
      ) : recent.length ? (
        <ul className="max-h-[30rem] divide-y divide-hairline overflow-y-auto px-5">
          {recent.map((row) => {
            const s = STATE[row.state];
            return (
              <li key={row.assignment_id} className="flex items-center gap-3 py-3">
                <span
                  className={cn(
                    'flex size-9 shrink-0 items-center justify-center rounded-lg',
                    ICON_TONE[s.tone] ?? 'bg-muted text-muted-foreground'
                  )}
                >
                  <s.icon className="size-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold">
                    {row.guard_name}
                    <StatePill row={row} />
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {row.site_name} · {eventText(row, now)}
                  </p>
                </div>
                <span
                  className="shrink-0 rounded-md border border-hairline px-2 py-1 text-sm font-semibold tabular-nums"
                  title="Shift start"
                >
                  {hm(row.shift_start)}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <Empty icon={Radio}>No shifts today.</Empty>
      )}
      <div className="mt-auto flex justify-end border-t border-hairline px-5 py-3">
        <LinkButton onClick={onViewAll}>View all records</LinkButton>
      </div>
    </Panel>
  );
}

export function LiveSites({ rows, loading, onViewDetails, className }: Omit<PanelProps, 'now'> & { onViewDetails: () => void }) {
  const sites = useMemo(() => liveBySite(rows), [rows]);
  return (
    <Panel
      icon={Building2}
      title="Live by Site"
      right={<LinkButton onClick={onViewDetails}>View details</LinkButton>}
      className={className}
    >
      {loading ? (
        <Loading />
      ) : sites.length ? (
        <ul className="max-h-[26rem] space-y-4 overflow-y-auto px-5 py-4">
          {sites.map((s) => {
            const pct = s.expected ? Math.round((s.present / s.expected) * 100) : 0;
            return (
              <li key={s.site_id}>
                <div className="mb-1.5 flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate font-semibold" title={s.site_name}>
                    {s.site_name}
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {s.expected ? (
                      `${s.present} / ${s.expected} (${pct}%)`
                    ) : (
                      <span className="text-muted-foreground">Starts {hm(s.firstStart)}</span>
                    )}
                  </span>
                </div>
                <ProgressBar value={pct} tone={pct >= 100 ? 'positive' : pct >= 50 ? 'warning' : 'danger'} className="h-2.5" />
              </li>
            );
          })}
        </ul>
      ) : (
        <Empty icon={Building2}>No sites have shifts today.</Empty>
      )}
      <p className="mt-auto border-t border-hairline px-5 py-2.5 text-xs text-muted-foreground">
        Staff clocked in, out of those whose shift has started.
      </p>
    </Panel>
  );
}

export function DueNowPanel({ rows, now, loading, className, ...book }: PanelProps & BookProps) {
  return (
    <Panel icon={Clock} title="Due Now" count={rows.length} className={className}>
      {loading ? (
        <Loading />
      ) : rows.length ? (
        <LiveTable rows={rows} now={now} columns={['action']} {...book} />
      ) : (
        <Empty icon={CheckCircle2}>Nobody is waiting to clock in or out.</Empty>
      )}
    </Panel>
  );
}

export function TodayPanel({ rows, now, loading, className, ...book }: PanelProps & BookProps) {
  return (
    <Panel icon={Users} title="Today's Attendance" count={rows.length} className={className}>
      {loading ? (
        <Loading />
      ) : rows.length ? (
        <LiveTable rows={rows} now={now} columns={['status', 'action']} {...book} />
      ) : (
        <Empty icon={CalendarCheck}>No shifts today.</Empty>
      )}
    </Panel>
  );
}

export function UpcomingPanel({ rows, loading, className }: { rows: DueUpcomingItem[]; loading: boolean; className?: string }) {
  return (
    <Panel icon={Calendar} title="Upcoming (next 3 days)" count={rows.length} className={className}>
      {loading ? (
        <Loading />
      ) : rows.length ? (
        <div className="@container max-h-96 overflow-auto px-3 pb-3">
          <Table className="text-[13px] [&_td]:px-2 [&_th]:px-2">
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Staff</TableHead>
                <TableHead className="hidden @min-[440px]:table-cell">Site</TableHead>
                <TableHead>Shift</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.assignment_id}>
                  <TableCell className="whitespace-nowrap">{formatDateUK(row.date)}</TableCell>
                  <TableCell className="font-medium whitespace-normal">
                    {row.guard_name}
                    <span className="block text-xs font-normal text-muted-foreground @min-[440px]:hidden">{row.site_name}</span>
                  </TableCell>
                  <TableCell className="hidden whitespace-normal @min-[440px]:table-cell">{row.site_name}</TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">
                    {hm(row.shift_start)} – {hm(row.shift_end)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <Empty icon={Calendar}>No upcoming shifts in the next 3 days.</Empty>
      )}
    </Panel>
  );
}
