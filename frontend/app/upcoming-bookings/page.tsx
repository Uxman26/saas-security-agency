'use client';

import { useCallback, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { endOfMonth, startOfMonth } from 'date-fns';
import {
  Ban,
  Calendar,
  CalendarDays,
  CalendarPlus,
  ClipboardList,
  List,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  UserX,
  Users,
  X,
} from 'lucide-react';
import { AppShell } from '@/components/app-shell';
import { AddToRotaDialog } from '@/components/bookings/add-to-rota-dialog';
import { BookingFormDialog } from '@/components/bookings/booking-form-dialog';
import { ALLOCATION, BookingButtons, RotaLinks, TRANSFER, type BookingHandlers } from '@/components/bookings/booking-parts';
import { BookingsByDate } from '@/components/bookings/bookings-by-date';
import { BookingsBySite } from '@/components/bookings/bookings-by-site';
import { BookingsCalendar } from '@/components/bookings/bookings-calendar';
import { FilterField, PerPageSelect, Pill, type RowAction } from '@/components/module-dashboard';
import { ProtectedRoute } from '@/components/protected-route';
import { InlineTableSkeleton } from '@/components/skeletons';
import { SortableHead, TablePaginationBar } from '@/components/table-controls';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/contexts/auth-context';
import { bookingName, isWaitingForRota, useRefreshUpcomingBookings, useUpcomingBookings } from '@/hooks/use-upcoming-bookings';
import { api } from '@/lib/api';
import { localDateKey } from '@/lib/date-format';
import { canModule } from '@/lib/permissions';
import { fmtShortDate } from '@/lib/rota-shifts-utils';
import { toast, toastMutationError } from '@/lib/toast';
import type { UpcomingBooking } from '@/lib/types';
import { DEFAULT_TABLE_PAGE_SIZE, useTableList, useTableSort } from '@/lib/use-table-list';
import { cn } from '@/lib/utils';

const ALL = 'all';

const VIEWS = [
  { id: 'list', label: 'List', icon: List },
  { id: 'site', label: 'By site', icon: MapPin },
  { id: 'date', label: 'By date', icon: CalendarDays },
  { id: 'calendar', label: 'Calendar', icon: Calendar },
] as const;
type View = (typeof VIEWS)[number]['id'];
const VIEW_KEY = 'upcoming-bookings-view';

/** By date and By site draw whole groups, this many bookings at a time. */
const GROUP_STEP = 60;

function savedView(): View {
  const v = typeof window === 'undefined' ? null : localStorage.getItem(VIEW_KEY);
  return VIEWS.find((o) => o.id === v)?.id ?? 'date';
}

export default function UpcomingBookingsPage() {
  const { user } = useAuth();
  const router = useRouter();
  const canCreate = canModule(user, 'upcoming_bookings', 'create');
  const canEdit = canModule(user, 'upcoming_bookings', 'edit');
  const canDelete = canModule(user, 'upcoming_bookings', 'delete');
  const canOpenRota = canModule(user, 'rota', 'view');
  const canAddToRota = canModule(user, 'rota', 'edit');

  const [view, setViewState] = useState<View>(savedView);
  const setView = (v: View) => {
    localStorage.setItem(VIEW_KEY, v);
    setViewState(v);
  };
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  const [search, setSearch] = useState('');
  const [client, setClient] = useState(ALL);
  const [site, setSite] = useState(ALL);
  const [from, setFrom] = useState(() => localDateKey());
  const [to, setTo] = useState('');
  const [status, setStatus] = useState(ALL);
  const [form, setForm] = useState<{ booking: UpcomingBooking | null } | null>(null);
  const [adding, setAdding] = useState<UpcomingBooking | null>(null);
  const { sortKey, sortDir, toggleSort } = useTableSort('date', 'asc');
  const [pageSize, setPageSize] = useState(DEFAULT_TABLE_PAGE_SIZE);

  // A page number only means something for the filters it was chosen under.
  const filterKey = [view, search, client, site, status, from, to].join('|');
  const [paging, setPaging] = useState({ key: '', page: 1 });
  const page = paging.key === filterKey ? paging.page : 1;
  const setPage = (n: number) => setPaging({ key: filterKey, page: n });
  const groupLimit = page * GROUP_STEP;

  const { data: bookings = [], isLoading, isError, isFetching, refetch } = useUpcomingBookings({
    start_date: view === 'calendar' ? localDateKey(month) : from || undefined,
    end_date: view === 'calendar' ? localDateKey(endOfMonth(month)) : to || undefined,
  });
  const refresh = useRefreshUpcomingBookings();

  const clientOptions = useMemo(() => {
    const names = new Map(bookings.map((b) => [String(b.client_id ?? 'none'), b.client_name || 'No client yet']));
    return [...names].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [bookings]);

  const siteOptions = useMemo(() => {
    const names = new Map(
      bookings
        .filter((b) => client === ALL || String(b.client_id ?? 'none') === client)
        .map((b) => [String(b.site_id ?? 'none'), b.site_name || 'No site yet'])
    );
    return [...names].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [bookings, client]);

  const inScope = useMemo(
    () =>
      bookings.filter(
        (b) =>
          (client === ALL || String(b.client_id ?? 'none') === client) &&
          (site === ALL || String(b.site_id ?? 'none') === site)
      ),
    [bookings, client, site]
  );
  const rows = useMemo(
    () =>
      inScope.filter((b) => {
        if (status === ALL) return true;
        if (status === 'needs_guards') return b.status !== 'cancelled' && b.allocation !== 'allocated';
        if (status === 'waiting') return isWaitingForRota(b);
        return b.status === status;
      }),
    [inScope, status]
  );

  const live = inScope.filter((b) => b.status !== 'cancelled');
  const required = live.reduce((n, b) => n + b.officers_required, 0);
  const unallocated = live.reduce((n, b) => n + b.officers_required - b.guards.length, 0);
  const waiting = live.filter(isWaitingForRota).length;

  const stats = [
    { label: 'Total bookings', value: live.length, icon: ClipboardList, tone: 'bg-primary/10 text-primary', filter: ALL },
    { label: 'Officers required', value: required, icon: Users, tone: 'bg-info-soft text-info', filter: ALL },
    { label: 'Unallocated places', value: unallocated, icon: UserX, tone: 'bg-danger-soft text-danger', filter: 'needs_guards' },
    { label: 'Waiting for a rota', value: waiting, icon: Calendar, tone: 'bg-warning-soft text-warning', filter: 'waiting' },
  ];

  const searchText = useCallback(
    (b: UpcomingBooking) =>
      [b.client_name, b.site_name, b.title, b.role, b.client_reference, b.date, fmtShortDate(b.date), ...b.guards.map((g) => g.name)]
        .filter(Boolean)
        .join(' '),
    []
  );
  const sortValue = useCallback((b: UpcomingBooking, key: string) => {
    switch (key) {
      case 'client':
        return `${b.client_name} ${b.site_name}`;
      case 'shift':
        return `${b.shift_start}${b.shift_end}`;
      case 'guards':
        return b.guards.length / b.officers_required;
      case 'status':
        return ALLOCATION[b.allocation].label;
      case 'rota':
        return TRANSFER[b.status].label;
      default:
        return `${b.date} ${b.shift_start}`;
    }
  }, []);
  const { pageRows, total, pageCount, safePage, rangeStart, rangeEnd } = useTableList(
    rows, search, sortKey, sortDir, page, pageSize, searchText, sortValue
  );

  // Every booking the filters leave, in order for the grouped views, which stop at a whole group.
  const { groups, groupTotal } = useMemo(() => {
    const q = search.trim().toLowerCase();
    const found = rows
      .filter((b) => !q || searchText(b).toLowerCase().includes(q))
      .sort((a, b) => `${a.date} ${a.shift_start}`.localeCompare(`${b.date} ${b.shift_start}`));
    if (view === 'site') {
      found.sort((a, b) => Number(!a.site_id) - Number(!b.site_id) || a.site_name.localeCompare(b.site_name) || (a.site_id ?? 0) - (b.site_id ?? 0));
    }
    if (view === 'calendar') return { groups: found, groupTotal: found.length };
    const keyOf = (b: UpcomingBooking) => (view === 'site' ? b.site_id : b.date);
    let end = Math.min(groupLimit, found.length);
    while (end > 0 && end < found.length && keyOf(found[end]) === keyOf(found[end - 1])) end++;
    return { groups: found.slice(0, end), groupTotal: found.length };
  }, [rows, search, searchText, view, groupLimit]);
  const shownTotal = view === 'list' ? total : groupTotal;

  const run = async (work: () => Promise<unknown>, done: string) => {
    try {
      await work();
      toast.success(done);
    } catch (err) {
      toastMutationError(err);
    }
    void refresh();
  };

  const actionsFor = (b: UpcomingBooking): RowAction[] => {
    // Once any of it is on a rota, changes are made there.
    const offRota = b.officers_on_rota === 0;
    const out: RowAction[] = [];
    if (canEdit && offRota && b.status === 'pending') {
      out.push({ label: 'Edit', icon: Pencil, onSelect: () => setForm({ booking: b }) });
      out.push({
        label: 'Cancel booking',
        icon: Ban,
        onSelect: () =>
          toast.confirm(`Cancel “${bookingName(b)}” on ${fmtShortDate(b.date)}?`, () => run(() => api.upcomingBookings.cancel(b.id), 'Booking cancelled'), {
            label: 'Cancel booking',
            description: 'It stays in the register as cancelled and is no longer offered to the rota.',
          }),
      });
    }
    if (canEdit && b.status === 'cancelled') {
      out.push({
        label: 'Reopen',
        icon: RotateCcw,
        onSelect: () => void run(() => api.upcomingBookings.reopen(b.id), 'Booking reopened'),
      });
    }
    if (canDelete) {
      const rotaNames = b.rotas.map((r) => `“${r.name}”`).join(', ');
      out.push({
        label: 'Delete',
        icon: Trash2,
        destructive: true,
        onSelect: () =>
          toast.confirm(`Delete “${bookingName(b)}” on ${fmtShortDate(b.date)}?`, () => run(() => api.upcomingBookings.delete(b.id), 'Booking deleted'), {
            label: 'Delete',
            description: offRota
              ? 'This cannot be undone.'
              : `Its shifts stay on ${rotaNames || 'the rota'}; remove them there if they are no longer needed. This cannot be undone.`,
          }),
      });
    }
    return out;
  };

  const handlers: BookingHandlers = {
    canOpenRota,
    actionsFor,
    allocate: (b) => {
      if (b.status === 'pending' && b.officers_on_rota === 0) return canEdit ? () => setForm({ booking: b }) : null;
      const rota = b.rotas[0];
      return rota && canOpenRota ? () => router.push(`/rota/calendar?id=${rota.id}`) : null;
    },
    addToRota: (b) => {
      if (!canAddToRota) return null;
      if (b.site_id) return () => setAdding(b);
      if (!canEdit) return null;
      return () => {
        toast.info('Pick a site for this booking first, then add it to the rota.', { duration: 4000 });
        setForm({ booking: b });
      };
    },
  };

  const clearFilters = () => {
    setSearch('');
    setClient(ALL);
    setSite(ALL);
    setStatus(ALL);
    setFrom(localDateKey());
    setTo('');
  };

  const filtered = !!search || client !== ALL || site !== ALL || status !== ALL || !!to || from !== localDateKey();

  return (
    <ProtectedRoute>
      <AppShell>
        <div className="mx-auto w-full space-y-3 px-4 py-5 sm:space-y-4 sm:px-6 lg:px-8 xl:px-10">
          <header className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
                <CalendarPlus aria-hidden className="size-6 shrink-0 text-primary" />
                Upcoming Bookings
              </h1>
              <p className="mt-0.5 text-sm text-muted-foreground">Work clients have booked ahead, ready to add to the rota.</p>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="outline" onClick={() => void refetch()} disabled={isFetching}>
                <RefreshCw className={isFetching ? 'animate-spin' : undefined} />
                Refresh
              </Button>
              {canCreate ? (
                <Button onClick={() => setForm({ booking: null })}>
                  <Plus />
                  New Booking
                </Button>
              ) : null}
            </div>
          </header>

          <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
            {stats.map(({ label, value, icon: Icon, tone, filter }) => (
              <button
                key={label}
                type="button"
                onClick={() => setStatus(filter)}
                className="flex items-center gap-3 rounded-lg border bg-card px-3 py-2.5 text-left transition-colors hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-md max-sm:hidden', tone)}>
                  <Icon aria-hidden className="size-4.5" />
                </span>
                <span className="min-w-0">
                  <span className="block text-xl leading-tight font-semibold tabular-nums">{value}</span>
                  <span className="block text-xs text-muted-foreground">{label}</span>
                </span>
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-end gap-2 rounded-lg border bg-card p-3">
            <FilterField label="Search" className="min-w-[12rem] flex-[2]">
              <Input placeholder="Client, site, guard…" aria-label="Search bookings" value={search} onChange={(e) => setSearch(e.target.value)} />
            </FilterField>
            <FilterField label="Client" className="min-w-[8.5rem] flex-1">
              <SearchableSelect
                value={client}
                onChange={(v) => {
                  setClient(v);
                  setSite(ALL);
                }}
                options={clientOptions}
                noneOption={{ value: ALL, label: 'All clients' }}
                searchPlaceholder="Search clients…"
              />
            </FilterField>
            <FilterField label="Site" className="min-w-[8.5rem] flex-1">
              <SearchableSelect
                value={site}
                onChange={setSite}
                options={siteOptions}
                noneOption={{ value: ALL, label: 'All sites' }}
                searchPlaceholder="Search sites…"
              />
            </FilterField>
            <FilterField label="Status" className="min-w-[8.5rem] flex-1">
              <Select value={status} onValueChange={setStatus}>
                <SelectTrigger aria-label="Status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All statuses</SelectItem>
                  <SelectItem value="needs_guards">Needs guards</SelectItem>
                  <SelectItem value="waiting">Waiting for a rota</SelectItem>
                  {Object.entries(TRANSFER).map(([k, v]) => (
                    <SelectItem key={k} value={k}>
                      {v.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FilterField>
            {view === 'calendar' ? null : (
              <>
                <FilterField label="From" className="min-w-[8.5rem] flex-1 sm:flex-none">
                  <Input type="date" aria-label="From" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
                </FilterField>
                <FilterField label="To" className="min-w-[8.5rem] flex-1 sm:flex-none">
                  <Input type="date" aria-label="To" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
                </FilterField>
              </>
            )}
            <Button variant="outline" onClick={clearFilters} disabled={!filtered}>
              <X />
              Clear
            </Button>
          </div>

          <section className="min-w-0 rounded-lg border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2.5 sm:px-4">
              <h2 className="text-[15px] font-semibold">
                Bookings <span className="font-normal text-muted-foreground tabular-nums">({shownTotal})</span>
              </h2>
              <div className="flex flex-wrap items-center gap-3">
                {view === 'list' ? (
                  <PerPageSelect
                    value={pageSize}
                    onChange={(n) => {
                      setPageSize(n);
                      setPage(1);
                    }}
                  />
                ) : null}
                <div role="radiogroup" aria-label="View" className="inline-flex rounded-md border p-0.5">
                  {VIEWS.map(({ id, label, icon: Icon }) => (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={view === id}
                      onClick={() => setView(id)}
                      className={cn(
                        'flex h-8 items-center gap-1.5 rounded px-2.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        view === id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
                      )}
                    >
                      <Icon aria-hidden className="size-3.5 max-sm:hidden" />
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="p-3 sm:p-4">
              {isLoading ? (
                <InlineTableSkeleton />
              ) : isError ? (
                <div className="space-y-3 py-12 text-center text-sm text-muted-foreground">
                  <p>The bookings could not be loaded.</p>
                  <Button variant="outline" onClick={() => void refetch()}>
                    Try again
                  </Button>
                </div>
              ) : view === 'calendar' ? (
                <BookingsCalendar
                  month={month}
                  onMonthChange={setMonth}
                  rows={groups}
                  onOpenDay={(day) => {
                    setFrom(day);
                    setTo(day);
                    setView('date');
                  }}
                />
              ) : shownTotal === 0 ? (
                <div className="space-y-3 py-12 text-center text-sm text-muted-foreground">
                  <p>{filtered ? 'No bookings match your filters.' : 'No upcoming bookings yet.'}</p>
                  {canCreate && !filtered ? (
                    <Button onClick={() => setForm({ booking: null })}>
                      <Plus />
                      New Booking
                    </Button>
                  ) : null}
                </div>
              ) : view !== 'list' ? (
                <>
                  {view === 'site' ? (
                    <BookingsBySite rows={groups} handlers={handlers} />
                  ) : (
                    <BookingsByDate rows={groups} handlers={handlers} />
                  )}
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
                    <span>
                      Showing {groups.length} of {groupTotal} booking{groupTotal === 1 ? '' : 's'}
                    </span>
                    {groups.length < groupTotal ? (
                      <Button variant="outline" size="sm" onClick={() => setPage(page + 1)}>
                        Show more
                      </Button>
                    ) : null}
                  </div>
                </>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <SortableHead label="Client / site" colKey="client" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                          <SortableHead label="Date" colKey="date" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                          <SortableHead label="Shift" colKey="shift" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                          <SortableHead label="Guards" colKey="guards" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                          <SortableHead label="Status" colKey="status" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                          <SortableHead label="Rota" colKey="rota" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                          <TableHead className="w-12">
                            <span className="sr-only">Actions</span>
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {pageRows.map((b) => {
                          const editable = canEdit && b.status === 'pending';
                          return (
                            <TableRow
                              key={b.id}
                              className={b.status === 'cancelled' ? 'opacity-60' : undefined}
                              onRowClick={editable ? () => setForm({ booking: b }) : undefined}
                            >
                              <TableCell>
                                <div className="font-semibold">{b.client_name || 'No client yet'}</div>
                                <div className="max-w-44 truncate text-xs text-muted-foreground" title={[b.site_name, b.title].filter(Boolean).join(' · ') || undefined}>
                                  {b.site_name || 'No site yet'}
                                  {b.title ? ` · ${b.title}` : ''}
                                  {b.client_reference ? ` · Ref ${b.client_reference}` : ''}
                                </div>
                              </TableCell>
                              <TableCell className="whitespace-nowrap">{fmtShortDate(b.date)}</TableCell>
                              <TableCell className="whitespace-nowrap tabular-nums">
                                {b.shift_start} – {b.shift_end}
                                {b.role ? <div className="text-xs text-muted-foreground">{b.role}</div> : null}
                              </TableCell>
                              <TableCell>
                                <div className="font-medium whitespace-nowrap tabular-nums">
                                  {b.guards.length} / {b.officers_required}
                                </div>
                                {b.guards.length ? (
                                  <div className="max-w-28 truncate text-xs text-muted-foreground" title={b.guards.map((g) => g.name).join(', ')}>
                                    {b.guards.map((g) => g.name).join(', ')}
                                  </div>
                                ) : null}
                              </TableCell>
                              <TableCell>
                                <Pill tone={ALLOCATION[b.allocation].tone}>{ALLOCATION[b.allocation].label}</Pill>
                              </TableCell>
                              <TableCell>
                                <Pill tone={TRANSFER[b.status].tone}>{TRANSFER[b.status].label}</Pill>
                                <RotaLinks booking={b} canOpen={canOpenRota} className="mt-1" />
                              </TableCell>
                              <TableCell onClick={(e) => e.stopPropagation()}>
                                <BookingButtons booking={b} handlers={handlers} className="justify-end" />
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                  <div className="mt-3">
                    <TablePaginationBar
                      safePage={safePage}
                      pageCount={pageCount}
                      total={total}
                      pageSize={pageSize}
                      rangeStart={rangeStart}
                      rangeEnd={rangeEnd}
                      onPageChange={setPage}
                    />
                  </div>
                </>
              )}
            </div>
          </section>
        </div>
        {adding ? <AddToRotaDialog key={adding.id} booking={adding} onClose={() => setAdding(null)} /> : null}
        {form ? (
          <BookingFormDialog key={form.booking?.id ?? 'new'} booking={form.booking} onClose={() => setForm(null)} />
        ) : null}
      </AppShell>
    </ProtectedRoute>
  );
}
