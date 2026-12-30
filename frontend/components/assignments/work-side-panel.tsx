'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Activity, CalendarX2, Target } from 'lucide-react';
import { SURFACE } from '@/components/module-dashboard';
import { Card } from '@/components/ui/card';
import { api } from '@/lib/api';
import type { upcomingShortages } from '@/lib/assignment-rows';
import { relativeTime } from '@/lib/attendance-dashboard';
import { localDateOffset, parseApiInstant } from '@/lib/date-format';
import { fmtShortDate } from '@/lib/rota-shifts-utils';
import { cn } from '@/lib/utils';

type Icon = React.ComponentType<{ className?: string }>;

function Panel({ title, icon: Icon, action, children }: { title: string; icon: Icon; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card className={cn(SURFACE, 'p-4')}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Icon className="size-4 text-primary" />
          {title}
        </h2>
        {action}
      </div>
      {children}
    </Card>
  );
}

/** How much of the work still to come has somebody on it. */
function CoverageRing({ filled, total }: { filled: number; total: number }) {
  const pct = total ? (filled / total) * 100 : 0;
  const r = 42;
  const length = 2 * Math.PI * r;
  return (
    <div className="relative size-24 shrink-0">
      <svg viewBox="0 0 100 100" className="size-full -rotate-90" role="img" aria-label={total ? `${pct.toFixed(1)}% of shifts filled` : 'No shifts to fill'}>
        <circle cx="50" cy="50" r={r} fill="none" strokeWidth="9" className="stroke-foreground/10" />
        {filled ? (
          <circle
            cx="50" cy="50" r={r} fill="none" strokeWidth="9" strokeLinecap={pct < 100 ? 'round' : 'butt'}
            className="stroke-primary" strokeDasharray={`${(pct / 100) * length} ${length}`}
          />
        ) : null}
      </svg>
      <span className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-lg font-bold tabular-nums">{total ? `${pct.toFixed(pct % 1 ? 1 : 0)}%` : '—'}</span>
        <span className="text-[11px] text-muted-foreground">Coverage</span>
      </span>
    </div>
  );
}

function RecentActivity({ now }: { now: number }) {
  const { data = [], isLoading, isError } = useQuery({
    queryKey: ['assignments', 'activity'],
    // Dates on the log are UTC, so tomorrow is included for companies ahead of it.
    queryFn: () => api.reports.shiftHistory(localDateOffset(-7), localDateOffset(1), { limit: 6 }),
  });
  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (isError) return <p className="text-sm text-muted-foreground">Activity could not be loaded.</p>;
  if (!data.length) return <p className="text-sm text-muted-foreground">No shift changes in the last 7 days.</p>;
  return (
    <ul className="space-y-3">
      {data.map((r) => {
        const at = parseApiInstant(r.created_at)?.getTime();
        return (
          <li key={r.id} className="flex gap-2.5 text-xs">
            <span aria-hidden className="mt-1 size-2 shrink-0 rounded-full bg-primary" />
            <span className="min-w-0 flex-1">
              <span className="flex justify-between gap-2">
                <span className="text-sm font-medium">{r.action_label}</span>
                {at ? <span className="shrink-0 text-muted-foreground">{relativeTime(at, Math.max(now, at))}</span> : null}
              </span>
              <span className="block truncate text-muted-foreground">
                {[r.guard, r.site, r.shift_date ? fmtShortDate(r.shift_date) : ''].filter(Boolean).join(' · ')}
              </span>
              {r.user ? <span className="block truncate text-muted-foreground">by {r.user}</span> : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function WorkSidePanel({
  filled,
  open,
  shortages,
  showActivity,
  now,
  onPickSite,
}: {
  filled: number;
  open: number;
  shortages: ReturnType<typeof upcomingShortages>;
  showActivity: boolean;
  now: number;
  onPickSite: (site: string) => void;
}) {
  const linkCls = 'text-xs font-semibold text-primary hover:underline';
  return (
    <aside className="grid content-start gap-4 md:grid-cols-2 xl:grid-cols-3 min-[106rem]:grid-cols-1" aria-label="Planning summary">
      <Panel title="Coverage" icon={Target} action={<Link href="/rota" className={linkCls}>Open rotas</Link>}>
        <div className="flex items-center gap-4">
          <CoverageRing filled={filled} total={filled + open} />
          <dl className="min-w-0 flex-1 space-y-1.5 text-sm">
            {(
              [
                ['Filled shifts', filled, 'bg-primary'],
                ['Open shifts', open, 'bg-warning'],
                ['Total shifts', filled + open, 'bg-foreground/20'],
              ] as const
            ).map(([label, n, dot]) => (
              <div key={label} className="flex items-center gap-2">
                <span aria-hidden className={cn('size-2 rounded-full', dot)} />
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="ml-auto font-semibold tabular-nums">{n.toLocaleString('en-GB')}</dd>
              </div>
            ))}
            <p className="pt-1 text-xs text-muted-foreground">Shifts still to finish</p>
          </dl>
        </div>
      </Panel>
      <Panel title="Upcoming shortages" icon={CalendarX2} action={<span className="shrink-0 text-xs text-muted-foreground">7 days</span>}>
        {shortages.length === 0 ? (
          <p className="text-sm text-muted-foreground">Every shift on your rotas has someone on it.</p>
        ) : (
          <ul className="max-h-64 space-y-1 overflow-y-auto">
            {shortages.map((s) => (
              <li key={s.site}>
                <button
                  type="button"
                  onClick={() => onPickSite(s.site)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-muted"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{s.site}</span>
                    <span className="block text-xs text-muted-foreground">
                      {fmtShortDate(s.first)}
                      {s.last !== s.first ? ` to ${fmtShortDate(s.last)}` : ''}
                    </span>
                  </span>
                  <span className="shrink-0 rounded-full bg-danger-soft px-2 py-0.5 text-xs font-semibold text-danger">
                    {s.count} shift{s.count === 1 ? '' : 's'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {showActivity ? (
        <Panel title="Recent activity" icon={Activity} action={<Link href="/reports" className={linkCls}>All reports</Link>}>
          <RecentActivity now={now} />
        </Panel>
      ) : null}
    </aside>
  );
}
