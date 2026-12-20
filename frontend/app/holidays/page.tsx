'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Ban,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Hourglass,
  Loader2,
  Plane,
  Plus,
  Search,
  TrendingUp,
  X,
} from 'lucide-react';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { stackTable } from '@/lib/stacked-table';
import { DashboardHeader, RecordAvatar } from '@/components/module-dashboard';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { BookLeaveDialog } from '@/components/holidays/book-leave-dialog';
import { LeaveCalendar } from '@/components/holidays/leave-calendar';
import { EmbargoesPanel } from '@/components/holidays/embargoes-panel';
import { ToilPanel } from '@/components/holidays/toil-panel';
import { amount, amountText, withEmbargoOverride } from '@/components/holidays/holiday-utils';
import { api } from '@/lib/api';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { formatDateUK, localDateKey } from '@/lib/date-format';
import { useAuth } from '@/contexts/auth-context';
import { canModule } from '@/lib/permissions';
import type { HolidayOverview, HolidayRequest, HolidayStaffRow, HolidayUnit } from '@/lib/types';

type Tab = 'allowances' | 'calendar' | 'embargoes' | 'toil';

const TABS: { key: Tab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { key: 'allowances', label: 'Allowances', icon: TrendingUp },
  { key: 'calendar', label: 'Leave calendar', icon: CalendarDays },
  { key: 'embargoes', label: 'Embargoes & rules', icon: Ban },
  { key: 'toil', label: 'TOIL tracking', icon: Hourglass },
];

function Figure({ hours, unit, perDay, danger }: { hours: number; unit: HolidayUnit; perDay: number; danger?: boolean }) {
  const a = amount(hours, unit, perDay);
  return (
    <div className={cn('leading-tight', danger && 'text-red-600')}>
      <div className="text-base font-semibold tabular-nums">{a.value}</div>
      <div className="text-[10px] font-medium tracking-wide text-muted-foreground">{a.unit}</div>
    </div>
  );
}

function shiftYear(iso: string, by: number) {
  const [y, m, d] = iso.split('-').map(Number);
  return `${y + by}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export default function HolidaysPage() {
  const { user } = useAuth();
  const canCreate = canModule(user, 'holidays', 'create');
  const canEdit = canModule(user, 'holidays', 'edit');
  const canDelete = canModule(user, 'holidays', 'delete');

  const [tab, setTab] = useState<Tab>('allowances');
  const [on, setOn] = useState(localDateKey());
  const [data, setData] = useState<HolidayOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [bookOpen, setBookOpen] = useState(false);
  const [bookKind, setBookKind] = useState<'annual_leave' | 'toil'>('annual_leave');
  const [refreshKey, setRefreshKey] = useState(0);
  const [tick, setTick] = useState(0);

  const load = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let live = true;
    api.holidays
      .overview(on)
      .then((d) => live && setData(d))
      .catch(() => live && toast.error('Could not load holidays'))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [on, tick]);

  const refresh = () => {
    load();
    setRefreshKey((k) => k + 1);
  };

  const staff = useMemo(() => data?.staff ?? [], [data]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return staff;
    return staff.filter((s) => `${s.name} ${s.job_title ?? ''}`.toLowerCase().includes(q));
  }, [staff, search]);

  const openBook = (kind: 'annual_leave' | 'toil') => {
    setBookKind(kind);
    setBookOpen(true);
  };

  const decide = async (r: HolidayRequest, status: 'approved' | 'declined') => {
    setBusyId(r.id);
    await withEmbargoOverride(async (override) => {
      await api.holidays.decide(r.id, status, override);
      toast.success(status === 'approved' ? 'Leave approved' : 'Leave declined');
      refresh();
    }, 'Could not update this request');
    setBusyId(null);
  };

  const toggleAccrual = async (next: boolean) => {
    try {
      await api.holidays.saveSettings({ accrual_enabled: next });
      toast.success(next ? 'Holiday now accrues through the year' : 'Full allowance available from day one');
      load();
    } catch {
      toast.error('Could not save the setting');
    }
  };

  const personFor = (guardId: number) => staff.find((s) => s.guard_id === guardId);
  const pending = data?.pending ?? [];
  const accrual = !!data?.accrual_enabled;

  return (
    <ProtectedRoute>
      <AppShell>
        <div className="mx-auto w-full space-y-6 px-4 py-8 sm:px-6 lg:px-8 xl:px-10">
          <DashboardHeader
            title="Holidays"
            description="Allowances, requests, embargoes and TOIL for the whole team in one place."
            hint="Each employee's allowance runs over their own leave year and is shown in days or hours, as set on their profile. Leave booked here also appears on their Absence tab."
            actions={
              canCreate ? (
                <Button onClick={() => openBook('annual_leave')}>
                  <Plus className="mr-1.5 size-4" />
                  Book leave
                </Button>
              ) : null
            }
          />

          {/* Pending requests sit above everything, so nothing waits unseen. */}
          {pending.length ? (
            <div className="space-y-2">
              {pending.map((r) => {
                const p = personFor(r.guard_id);
                const span =
                  r.end_date === r.start_date
                    ? formatDateUK(r.start_date)
                    : `${formatDateUK(r.start_date)} → ${formatDateUK(r.end_date)}`;
                return (
                  <div
                    key={r.id}
                    className="flex flex-wrap items-center gap-3 rounded-xl border border-sky-200 bg-sky-50/70 px-4 py-3 dark:border-sky-900 dark:bg-sky-950/40"
                  >
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-sky-100 text-sky-600 dark:bg-sky-900 dark:text-sky-300">
                      <Plane className="size-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold">
                        {r.guard_name ?? 'An employee'} has requested {r.kind === 'toil' ? 'TOIL' : 'leave'}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {span} · {r.kind === 'toil' ? 'TOIL' : 'Holiday'} ·{' '}
                        {p ? amountText(r.hours, p.unit, p.hours_per_day) : `${r.hours} hrs`}
                        {p ? ` · ${amountText(p.remaining_hours, p.unit, p.hours_per_day)} left` : ''}
                        {r.notes ? ` · “${r.notes}”` : ''}
                      </p>
                      {r.conflicts.length ? (
                        <p className="mt-0.5 text-xs font-medium text-red-600">
                          {r.conflicts.map((c) => c.message).join(' · ')}
                        </p>
                      ) : null}
                    </div>
                    {canEdit ? (
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busyId === r.id}
                          onClick={() => decide(r, 'declined')}
                        >
                          <X className="mr-1 size-4" />
                          Decline
                        </Button>
                        <Button size="sm" disabled={busyId === r.id} onClick={() => decide(r, 'approved')}>
                          {busyId === r.id ? (
                            <Loader2 className="mr-1 size-4 animate-spin" />
                          ) : (
                            <Check className="mr-1 size-4" />
                          )}
                          Approve
                        </Button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}

          <div className="dash-scroll-x flex gap-2 overflow-x-auto border-b [&>button]:shrink-0">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setTab(t.key)}
                className={cn(
                  '-mb-px flex items-center gap-2 border-b-2 px-3 py-2 text-sm font-medium transition-colors',
                  tab === t.key
                    ? 'border-primary text-primary'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                )}
              >
                <span
                  className={cn(
                    'flex size-7 items-center justify-center rounded-md',
                    tab === t.key ? 'bg-primary/10' : 'bg-muted'
                  )}
                >
                  <t.icon className="size-4" />
                </span>
                {t.label}
              </button>
            ))}
          </div>

          {tab === 'allowances' ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative min-w-56 flex-1 sm:max-w-xs">
                  <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    className="pl-8"
                    placeholder="Search staff…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    variant="outline"
                    size="icon"
                    className="size-8"
                    aria-label="Previous leave year"
                    onClick={() => setOn(shiftYear(on, -1))}
                  >
                    <ChevronLeft className="size-4" />
                  </Button>
                  <Input type="date" className="h-8 w-40" value={on} onChange={(e) => e.target.value && setOn(e.target.value)} />
                  <Button
                    variant="outline"
                    size="icon"
                    className="size-8"
                    aria-label="Next leave year"
                    onClick={() => setOn(shiftYear(on, 1))}
                  >
                    <ChevronRight className="size-4" />
                  </Button>
                  {on !== localDateKey() ? (
                    <Button variant="ghost" size="sm" onClick={() => setOn(localDateKey())}>
                      Today
                    </Button>
                  ) : null}
                </div>
                {canEdit ? (
                  <label
                    className="ml-auto flex items-center gap-2 text-sm"
                    title="When on, allowance builds up evenly through each leave year instead of all being available on day one."
                  >
                    <Switch checked={accrual} onCheckedChange={toggleAccrual} aria-label="Holiday accrual" />
                    Holiday accrual
                  </label>
                ) : null}
              </div>

              <div className="overflow-x-auto rounded-xl border bg-card">
                <table ref={stackTable} className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-muted/40 text-xs text-muted-foreground">
                      <th className="px-4 py-2.5 text-left font-medium">Employee</th>
                      <th className="px-3 py-2.5 text-center font-medium">Leave year</th>
                      <th className="px-3 py-2.5 text-center font-medium">Holiday allowance</th>
                      {accrual ? <th className="px-3 py-2.5 text-center font-medium">Accrued so far</th> : null}
                      <th className="px-3 py-2.5 text-center font-medium">Holiday used</th>
                      <th className="px-3 py-2.5 text-center font-medium">Pending</th>
                      <th className="px-3 py-2.5 text-center font-medium">Holiday remaining</th>
                      <th className="px-3 py-2.5 text-center font-medium">TOIL balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loading && !data ? (
                      <tr>
                        <td colSpan={8} className="py-10 text-center">
                          <Loader2 className="mx-auto size-5 animate-spin text-muted-foreground" />
                        </td>
                      </tr>
                    ) : filtered.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-10 text-center text-muted-foreground">
                          {search ? 'No staff match that search.' : 'No staff yet.'}
                        </td>
                      </tr>
                    ) : (
                      filtered.map((s: HolidayStaffRow) => (
                        <tr key={s.guard_id} className="border-b last:border-0 hover:bg-muted/30">
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-2.5">
                              <RecordAvatar name={s.name} className="size-8 text-[11px]" />
                              <div className="min-w-0">
                                <div className="truncate font-medium">{s.name}</div>
                                {s.job_title ? (
                                  <div className="truncate text-xs text-muted-foreground">{s.job_title}</div>
                                ) : null}
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-center text-xs text-muted-foreground">
                            {formatDateUK(s.year_start)}
                            <br />– {formatDateUK(s.year_end)}
                          </td>
                          <td className="px-3 py-2.5 text-center">
                            {s.entitlement_hours ? (
                              <Figure hours={s.entitlement_hours} unit={s.unit} perDay={s.hours_per_day} />
                            ) : (
                              <span className="text-xs text-muted-foreground" title="Set the entitlement on the employee's profile">
                                Not set
                              </span>
                            )}
                          </td>
                          {accrual ? (
                            <td className="px-3 py-2.5 text-center">
                              <Figure hours={s.accrued_hours} unit={s.unit} perDay={s.hours_per_day} />
                            </td>
                          ) : null}
                          <td
                            className="px-3 py-2.5 text-center"
                            title={`Taken ${amountText(s.taken_hours, s.unit, s.hours_per_day)}, booked ahead ${amountText(s.booked_hours, s.unit, s.hours_per_day)}`}
                          >
                            <Figure hours={s.used_hours} unit={s.unit} perDay={s.hours_per_day} />
                          </td>
                          <td className="px-3 py-2.5 text-center text-muted-foreground">
                            {s.pending_hours ? (
                              <Figure hours={s.pending_hours} unit={s.unit} perDay={s.hours_per_day} />
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-center">
                            <Figure
                              hours={s.remaining_hours}
                              unit={s.unit}
                              perDay={s.hours_per_day}
                              danger={s.remaining_hours < 0}
                            />
                          </td>
                          <td className="px-3 py-2.5 text-center text-xs">
                            {s.toil_earned_hours || s.toil_taken_hours ? (
                              <span className={cn('font-semibold', s.toil_balance_hours < 0 && 'text-red-600')}>
                                {Math.round(s.toil_balance_hours * 100) / 100} hrs
                              </span>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {tab === 'calendar' ? <LeaveCalendar staff={staff} refreshKey={refreshKey} /> : null}

          {tab === 'embargoes' ? (
            <EmbargoesPanel canEdit={canEdit} canDelete={canDelete} onChanged={refresh} />
          ) : null}

          {tab === 'toil' ? (
            <ToilPanel
              staff={staff}
              canCreate={canCreate}
              canDelete={canDelete}
              onBookToil={() => openBook('toil')}
              onChanged={load}
            />
          ) : null}

          <BookLeaveDialog
            key={bookOpen ? `open-${bookKind}` : 'closed'}
            open={bookOpen}
            onOpenChange={setBookOpen}
            staff={staff}
            defaultKind={bookKind}
            onSaved={refresh}
          />
        </div>
      </AppShell>
    </ProtectedRoute>
  );
}
