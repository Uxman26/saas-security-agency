'use client';

import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Ban,
  Calendar,
  CalendarPlus,
  ClipboardList,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  UserX,
  Users,
} from 'lucide-react';
import { AppShell } from '@/components/app-shell';
import { BookingFormDialog } from '@/components/bookings/booking-form-dialog';
import {
  DashboardHeader,
  FilterBar,
  FilterField,
  Pill,
  QuickLinks,
  ResultsCard,
  RowActionsMenu,
  StatCards,
  type BadgeTone,
  type RowAction,
} from '@/components/module-dashboard';
import { ProtectedRoute } from '@/components/protected-route';
import { InlineTableSkeleton } from '@/components/skeletons';
import { SortableHead, TablePaginationBar } from '@/components/table-controls';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/contexts/auth-context';
import { isWaitingForRota, useRefreshUpcomingBookings, useUpcomingBookings } from '@/hooks/use-upcoming-bookings';
import { api } from '@/lib/api';
import { localDateKey } from '@/lib/date-format';
import { canModule } from '@/lib/permissions';
import { fmtShortDate } from '@/lib/rota-shifts-utils';
import { toast, toastMutationError } from '@/lib/toast';
import type { UpcomingBooking } from '@/lib/types';
import { DEFAULT_TABLE_PAGE_SIZE, useTableList, useTableSort } from '@/lib/use-table-list';

const ALLOCATION: Record<UpcomingBooking['allocation'], { label: string; tone: BadgeTone }> = {
  allocated: { label: 'Allocated', tone: 'positive' },
  partial: { label: 'Partial', tone: 'warning' },
  unallocated: { label: 'Unallocated', tone: 'danger' },
};

const TRANSFER: Record<UpcomingBooking['status'], { label: string; tone: BadgeTone }> = {
  pending: { label: 'Pending', tone: 'neutral' },
  partial: { label: 'Partially transferred', tone: 'warning' },
  added: { label: 'Added to rota', tone: 'positive' },
  cancelled: { label: 'Cancelled', tone: 'muted' },
};

const ALL = 'all';

export default function UpcomingBookingsPage() {
  const { user } = useAuth();
  const canCreate = canModule(user, 'upcoming_bookings', 'create');
  const canEdit = canModule(user, 'upcoming_bookings', 'edit');
  const canDelete = canModule(user, 'upcoming_bookings', 'delete');
  const canOpenRota = canModule(user, 'rota', 'view');

  const [search, setSearch] = useState('');
  const [client, setClient] = useState(ALL);
  const [from, setFrom] = useState(() => localDateKey());
  const [to, setTo] = useState('');
  const [status, setStatus] = useState(ALL);
  const [form, setForm] = useState<{ booking: UpcomingBooking | null } | null>(null);
  const { sortKey, sortDir, toggleSort } = useTableSort('date', 'asc');
  const [pageSize, setPageSize] = useState(DEFAULT_TABLE_PAGE_SIZE);

  // A page number only means something for the filters it was chosen under.
  const filterKey = [search, client, status, from, to].join('|');
  const [paging, setPaging] = useState({ key: '', page: 1 });
  const page = paging.key === filterKey ? paging.page : 1;
  const setPage = (n: number) => setPaging({ key: filterKey, page: n });

  const { data: bookings = [], isLoading, isError, isFetching, refetch } = useUpcomingBookings({
    start_date: from || undefined,
    end_date: to || undefined,
  });
  const refresh = useRefreshUpcomingBookings();

  const clientOptions = useMemo(() => {
    const names = new Map(bookings.map((b) => [String(b.client_id ?? 'none'), b.client_name || 'No client yet']));
    return [...names].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [bookings]);

  const inScope = useMemo(
    () => bookings.filter((b) => client === ALL || String(b.client_id ?? 'none') === client),
    [bookings, client]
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
          toast.confirm(`Cancel “${b.title}” on ${fmtShortDate(b.date)}?`, () => run(() => api.upcomingBookings.cancel(b.id), 'Booking cancelled'), {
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
    if (canDelete && offRota) {
      out.push({
        label: 'Delete',
        icon: Trash2,
        destructive: true,
        onSelect: () =>
          toast.confirm(`Delete “${b.title}” on ${fmtShortDate(b.date)}?`, () => run(() => api.upcomingBookings.delete(b.id), 'Booking deleted'), {
            label: 'Delete',
            description: 'This cannot be undone.',
          }),
      });
    }
    return out;
  };

  const filtered = !!search || client !== ALL || status !== ALL || !!to || from !== localDateKey();

  return (
    <ProtectedRoute>
      <AppShell>
        <div className="mx-auto w-full space-y-6 px-4 py-8 sm:px-6 lg:px-8 xl:px-10">
          <DashboardHeader
            icon={CalendarPlus}
            title="Upcoming Bookings"
            description="Work clients have booked ahead, with or without guards, ready to add to the rota."
            hint="Open a rota and press Upcoming Bookings to add the ones that fall in its dates. Bookings already on a rota are changed from the rota."
            actions={
              <>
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
              </>
            }
          />

          <StatCards
            cards={[
              {
                key: 'total',
                label: 'Total bookings',
                value: live.length,
                icon: ClipboardList,
                action: { label: 'View', onClick: () => setStatus(ALL) },
              },
              { key: 'officers', label: 'Officers required', value: required, icon: Users, tone: 'info' },
              {
                key: 'unallocated',
                label: 'Unallocated',
                value: unallocated,
                icon: UserX,
                tone: 'warning',
                caption: 'places with nobody on them',
                action: { label: 'View', onClick: () => setStatus('needs_guards') },
              },
              {
                key: 'waiting',
                label: 'Waiting for a rota',
                value: waiting,
                icon: Calendar,
                tone: 'neutral',
                action: { label: 'View', onClick: () => setStatus('waiting') },
              },
            ]}
          />

          <FilterBar
            onClear={() => {
              setSearch('');
              setClient(ALL);
              setStatus(ALL);
              setFrom(localDateKey());
              setTo('');
            }}
          >
            <FilterField label="Search" className="min-w-[220px] flex-1">
              <Input placeholder="Client, site, title, guard…" value={search} onChange={(e) => setSearch(e.target.value)} />
            </FilterField>
            <FilterField label="Client" className="min-w-[200px]">
              <SearchableSelect
                value={client}
                onChange={setClient}
                options={clientOptions}
                noneOption={{ value: ALL, label: 'All clients' }}
                searchPlaceholder="Search clients…"
              />
            </FilterField>
            <FilterField label="Status">
              <Select value={status} onValueChange={setStatus}>
                <SelectTrigger>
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
            <FilterField label="From">
              <Input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
            </FilterField>
            <FilterField label="To">
              <Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
            </FilterField>
          </FilterBar>

          <ResultsCard
            title="Bookings"
            count={total}
            pageSize={pageSize}
            onPageSizeChange={(n) => {
              setPageSize(n);
              setPage(1);
            }}
          >
            <div className="p-4">
              {isLoading ? (
                <InlineTableSkeleton />
              ) : isError ? (
                <div className="space-y-3 py-12 text-center text-sm text-muted-foreground">
                  <p>The bookings could not be loaded.</p>
                  <Button variant="outline" onClick={() => void refetch()}>
                    Try again
                  </Button>
                </div>
              ) : total === 0 ? (
                <div className="space-y-3 py-12 text-center text-sm text-muted-foreground">
                  <p>{filtered ? 'No bookings match your filters.' : 'No upcoming bookings yet.'}</p>
                  {canCreate && !filtered ? (
                    <Button onClick={() => setForm({ booking: null })}>
                      <Plus />
                      New Booking
                    </Button>
                  ) : null}
                </div>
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
                                <div className="text-xs text-muted-foreground">
                                  {b.site_name || 'No site yet'} · {b.title}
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
                                  <div className="max-w-56 truncate text-xs text-muted-foreground" title={b.guards.map((g) => g.name).join(', ')}>
                                    {b.guards.map((g) => g.name).join(', ')}
                                  </div>
                                ) : null}
                              </TableCell>
                              <TableCell>
                                <Pill tone={ALLOCATION[b.allocation].tone}>{ALLOCATION[b.allocation].label}</Pill>
                              </TableCell>
                              <TableCell>
                                <Pill tone={TRANSFER[b.status].tone}>{TRANSFER[b.status].label}</Pill>
                                {b.rotas.map((r) => (
                                  <div key={r.id} className="mt-1 text-xs">
                                    {canOpenRota ? (
                                      <Link
                                        href={`/rota/calendar?id=${r.id}`}
                                        className="text-primary hover:underline"
                                        onClick={(e) => e.stopPropagation()}
                                      >
                                        {r.name}
                                      </Link>
                                    ) : (
                                      <span className="text-muted-foreground">{r.name}</span>
                                    )}
                                  </div>
                                ))}
                              </TableCell>
                              <TableCell onClick={(e) => e.stopPropagation()}>
                                <RowActionsMenu actions={actionsFor(b)} label={`Actions for ${b.title}`} />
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
          </ResultsCard>

          {canOpenRota ? (
            <QuickLinks
              links={[
                {
                  key: 'rota',
                  title: 'Rotas & Shifts',
                  description: 'Open the rota for those dates and press Upcoming Bookings to add them.',
                  icon: Calendar,
                  action: { label: 'Open rotas', href: '/rota' },
                },
              ]}
            />
          ) : null}
        </div>
        {form ? (
          <BookingFormDialog key={form.booking?.id ?? 'new'} booking={form.booking} onClose={() => setForm(null)} />
        ) : null}
      </AppShell>
    </ProtectedRoute>
  );
}
