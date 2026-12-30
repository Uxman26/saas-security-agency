'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  AlertTriangle,
  Building2,
  CalendarDays,
  CalendarRange,
  CircleCheck,
  ClipboardList,
  Clock,
  Copy,
  Download,
  ExternalLink,
  GanttChart,
  Kanban,
  Layers,
  Moon,
  Pencil,
  PlayCircle,
  Plus,
  RefreshCw,
  Sun,
  Sunset,
  Table2,
  Trash2,
  UserX,
} from 'lucide-react';
import { AppShell } from '@/components/app-shell';
import { AssignmentForm, type AssignmentShiftType } from '@/components/assignments/assignment-form';
import { WorkCards, type WorkCard } from '@/components/assignments/work-cards';
import { WorkSidePanel } from '@/components/assignments/work-side-panel';
import { WorkStatusPill, WorkTypeBadge } from '@/components/assignments/work-status-pill';
import { BoardView, CalendarView, TimelineView } from '@/components/assignments/work-views';
import { BulkActionBar, BulkDeleteButton, RowCheckbox, SelectAllCheckbox, useBulkSelection } from '@/components/bulk-select';
import { DashboardHeader, FilterBar, FilterField, RecordAvatar, ResultsCard } from '@/components/module-dashboard';
import { ModuleTabs } from '@/components/module-layout';
import { ProtectedRoute } from '@/components/protected-route';
import { InlineTableSkeleton } from '@/components/skeletons';
import { SortableHead, TablePaginationBar } from '@/components/table-controls';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/contexts/auth-context';
import {
  useAssignments,
  useCreateAssignment,
  useDeleteAssignment,
  useOpenShifts,
  useUpdateAssignment,
} from '@/hooks/use-assignments';
import { useClients } from '@/hooks/use-clients';
import { useGuards } from '@/hooks/use-guards';
import { useSites } from '@/hooks/use-sites';
import { api } from '@/lib/api';
import {
  WORK_STATUSES,
  buildWorkRows,
  previousPeriod,
  upcomingShortages,
  type WorkRow,
  type WorkStatus,
} from '@/lib/assignment-rows';
import { downloadCsv } from '@/lib/csv';
import { localDateKey } from '@/lib/date-format';
import { canModule } from '@/lib/permissions';
import { classifyShiftType } from '@/lib/rota-shifts-types';
import { fmtShortDate } from '@/lib/rota-shifts-utils';
import { toast } from '@/lib/toast';
import type { Assignment } from '@/lib/types';
import { DEFAULT_TABLE_PAGE_SIZE, useTableList, useTableSort } from '@/lib/use-table-list';
import { assignmentSchema, type AssignmentFormData } from '@/lib/validation';
import { cn } from '@/lib/utils';

const ALL = 'all';
const NO_FILTERS = { search: '', client: ALL, site: ALL, staff: ALL, type: ALL, status: ALL, from: '', to: '' };
type Filters = typeof NO_FILTERS;
type View = 'table' | 'calendar' | 'timeline' | 'board';

const VIEWS = [
  { id: 'table', label: 'Table', icon: Table2 },
  { id: 'calendar', label: 'Calendar', icon: CalendarDays },
  { id: 'timeline', label: 'Timeline', icon: GanttChart },
  { id: 'board', label: 'Board', icon: Kanban },
] as const;

const SHIFT_TYPES = ['morning', 'afternoon', 'evening', 'night', 'weekend'];

/** A form filled from an existing shift, to change it or to copy it. */
function formFrom(a: Assignment): AssignmentFormData {
  const start = a.shift_start ?? '';
  const end = a.shift_end ?? '';
  // Types from before the current list.
  const stored = a.shift_type === 'holiday' ? 'weekend' : a.shift_type === 'day' ? 'morning' : a.shift_type;
  return {
    guard_id: a.guard_id,
    site_id: a.site_id,
    date: a.date,
    shift_start: start,
    shift_end: end,
    break_minutes: a.break_minutes ?? undefined,
    // Fall back to the start time so the form never opens with a blank type.
    shift_type: (stored || classifyShiftType(start, end) || 'morning') as AssignmentShiftType,
  };
}

const searchText = (r: WorkRow) =>
  [r.staff || 'Unassigned', r.role, r.client, r.site, r.date, fmtShortDate(r.date), r.shiftType, r.start, r.end, r.clash]
    .filter(Boolean)
    .join(' ');

function sortValue(r: WorkRow, key: string): string | number {
  switch (key) {
    case 'staff':
      return r.staff;
    case 'site':
      return `${r.site} ${r.client}`;
    case 'type':
      return r.shiftType;
    case 'time':
      return `${r.start}${r.end}`;
    case 'status':
      return WORK_STATUSES.findIndex((s) => s.value === r.status);
    default:
      // Date then start time, so shifts on the same day are in order too.
      return `${r.date} ${r.start}`;
  }
}

export default function AssignmentsPage() {
  const router = useRouter();
  // The API is the real boundary; these stop the UI offering actions it
  // already knows the role will be refused.
  const { user } = useAuth();
  const canCreate = canModule(user, 'assignments', 'create');
  const canEdit = canModule(user, 'assignments', 'edit');
  const canDelete = canModule(user, 'assignments', 'delete');
  const canOpenRota = canModule(user, 'rota', 'view');
  const showActivity = canModule(user, 'reports', 'shift_history_reports');

  const [view, setView] = useState<View>('table');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const { sortKey, sortDir, toggleSort } = useTableSort('date', 'desc');
  const [pageSize, setPageSize] = useState(DEFAULT_TABLE_PAGE_SIZE);
  // A page number only means something for the filters it was chosen under.
  const filterKey = Object.values(filters).join('|');
  const [paging, setPaging] = useState({ key: '', page: 1 });
  const page = paging.key === filterKey ? paging.page : 1;
  const setPage = (n: number) => setPaging({ key: filterKey, page: n });

  /** Shifts start and finish while the page is open, so the clock moves on. */
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const today = localDateKey(new Date(now));

  const { data: assignments = [], isLoading, isError, isFetching, refetch, dataUpdatedAt } = useAssignments();
  const { data: openShifts = [], refetch: refetchOpen } = useOpenShifts(today);
  // Archived people and places still have past shifts to name.
  const { data: guards = [] } = useGuards({ view: 'all' });
  const { data: sites = [] } = useSites('all');
  const { data: clients = [] } = useClients('all');
  const refresh = () => {
    void refetch();
    void refetchOpen();
  };

  const rows = useMemo(
    () => buildWorkRows(assignments, openShifts, guards, sites, clients, now),
    [assignments, openShifts, guards, sites, clients, now]
  );

  /* ---- filtering ---- */

  const set = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));
  const toggle = (key: 'type' | 'status', value: string) =>
    setFilters((f) => ({ ...f, type: ALL, status: ALL, [key]: f[key] === value ? ALL : value }));

  const inPeople = useCallback(
    (r: WorkRow) =>
      (filters.client === ALL || String(r.clientId) === filters.client) &&
      (filters.site === ALL || r.site === filters.site) &&
      (filters.staff === ALL || String(r.guardId) === filters.staff),
    [filters.client, filters.site, filters.staff]
  );
  /** Everything but shift type and status, which the cards themselves choose. */
  const scope = useMemo(
    () => rows.filter((r) => inPeople(r) && (!filters.from || r.date >= filters.from) && (!filters.to || r.date <= filters.to)),
    [rows, inPeople, filters.from, filters.to]
  );
  const before = useMemo(() => {
    if (!filters.from || !filters.to || filters.to < filters.from) return null;
    const p = previousPeriod(filters.from, filters.to);
    return rows.filter((r) => r.assignment && inPeople(r) && r.date >= p.from && r.date <= p.to);
  }, [rows, inPeople, filters.from, filters.to]);
  const shown = useMemo(
    () =>
      scope.filter(
        (r) => (filters.type === ALL || r.shiftType === filters.type) && (filters.status === ALL || r.status === filters.status)
      ),
    [scope, filters.type, filters.status]
  );

  const { pageRows, filteredRows, total, pageCount, safePage, rangeStart, rangeEnd } = useTableList(
    shown, filters.search, sortKey, sortDir, page, pageSize, searchText, sortValue
  );

  const clientOptions = useMemo(
    () => clients.filter((c) => !c.deleted_at).map((c) => ({ value: String(c.id), label: c.name })),
    [clients]
  );
  const siteOptions = useMemo(
    () =>
      [...new Set(rows.filter((r) => filters.client === ALL || String(r.clientId) === filters.client).map((r) => r.site))]
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b))
        .map((s) => ({ value: s, label: s })),
    [rows, filters.client]
  );
  const staffOptions = useMemo(
    () =>
      [...new Map(rows.filter((r) => r.guardId != null && r.staff).map((r) => [String(r.guardId), r.staff]))]
        .map(([value, label]) => ({ value, label }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [rows]
  );

  /* ---- figures ---- */

  const booked = scope.filter((r) => r.assignment);
  const countStatus = (s: WorkStatus) => scope.filter((r) => r.status === s).length;
  const open = countStatus('unassigned');
  const conflicts = countStatus('conflict');
  const onNow = countStatus('active');
  const filled = conflicts + onNow + countStatus('upcoming');
  const coverage = filled + open ? (filled / (filled + open)) * 100 : null;

  const typeCard = (type: string, label: string, icon: WorkCard['icon'], tint: string): WorkCard => ({
    key: type,
    label,
    icon,
    tint,
    value: booked.filter((r) => r.shiftType === type).length,
    previous: before?.filter((r) => r.shiftType === type).length,
    active: filters.type === type,
    onClick: () => toggle('type', type),
  });
  const cards: WorkCard[] = [
    {
      key: 'total',
      label: 'Total assignments',
      icon: ClipboardList,
      tint: 'bg-primary/10 text-primary',
      value: booked.length,
      previous: before?.length,
      active: filters.type === ALL && filters.status === ALL,
      onClick: () => set({ type: ALL, status: ALL }),
    },
    typeCard('morning', 'Morning', Sun, 'bg-warning-soft text-warning'),
    typeCard('afternoon', 'Afternoon', Sun, 'bg-success-soft text-success'),
    typeCard('evening', 'Evening', Sunset, 'bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300'),
    typeCard('night', 'Night', Moon, 'bg-info-soft text-info'),
    {
      key: 'sites',
      label: 'Sites covered',
      icon: Building2,
      tint: 'bg-muted text-muted-foreground',
      value: new Set(booked.map((r) => r.siteId)).size,
    },
    {
      key: 'open',
      label: 'Unassigned shifts',
      icon: UserX,
      tint: 'bg-danger-soft text-danger',
      alert: true,
      value: open,
      active: filters.status === 'unassigned',
      onClick: () => toggle('status', 'unassigned'),
    },
    {
      key: 'conflicts',
      label: 'Conflict alerts',
      icon: AlertTriangle,
      tint: 'bg-danger-soft text-danger',
      alert: true,
      value: conflicts,
      active: filters.status === 'conflict',
      onClick: () => toggle('status', 'conflict'),
    },
  ];

  /* ---- adding and changing ---- */

  const linked = (x: { contractor_id?: string | null; main_contractor_id?: number | null; sub_contractor_id?: number | null }) =>
    Boolean(x.contractor_id || x.main_contractor_id || x.sub_contractor_id);
  const assignableGuards = useMemo(() => guards.filter((g) => !g.deleted_at && linked(g)), [guards]);
  const assignableSites = useMemo(() => sites.filter((s) => !s.deleted_at && linked(s)), [sites]);
  const canAssign = assignableGuards.length > 0 && assignableSites.length > 0;

  const [dialog, setDialog] = useState<{ editing: Assignment | null; title: string; n: number } | null>(null);
  const form = useForm<AssignmentFormData>({ resolver: zodResolver(assignmentSchema) });
  const createAssignment = useCreateAssignment();
  const updateAssignment = useUpdateAssignment();
  const deleteAssignment = useDeleteAssignment();

  const openDialog = (title: string, editing: Assignment | null, values: Partial<AssignmentFormData>) => {
    form.reset(values);
    setDialog((d) => ({ editing, title, n: (d?.n ?? 0) + 1 }));
  };
  const addNew = () =>
    openDialog('Add assignment', null, {
      guard_id: undefined, site_id: undefined, date: '', shift_start: '', shift_end: '', break_minutes: undefined, shift_type: undefined,
    });
  // The date is left blank: the same person, place and times on the same day would clash.
  const duplicate = (a: Assignment) => openDialog('Duplicate assignment', null, { ...formFrom(a), date: '' });
  const edit = (a: Assignment) => openDialog('Edit assignment', a, formFrom(a));
  const openRow = (r: WorkRow) => {
    if (r.open) {
      if (canOpenRota) router.push(`/rota/calendar?id=${r.open.rota_plan_id}`);
    } else if (r.assignment && canEdit) edit(r.assignment);
  };

  // Someone or somewhere no longer offered for new work stays listed on the shift that has it.
  const withCurrent = <T extends { id: number }>(list: T[], all: T[], id?: number) => {
    const current = id != null ? all.find((x) => x.id === id) : undefined;
    return current && !list.some((x) => x.id === id) ? [...list, current] : list;
  };

  const save = async (data: AssignmentFormData) => {
    try {
      if (dialog?.editing) await updateAssignment.mutateAsync({ id: dialog.editing.id, data });
      else await createAssignment.mutateAsync(data);
      setDialog(null);
    } catch {
      // The reason is already on screen; what was typed stays in the form.
    }
  };

  const remove = (a: Assignment) =>
    toast.confirm('Delete this assignment?', async () => { await deleteAssignment.mutateAsync(a.id); }, {
      label: 'Delete',
      description: 'This cannot be undone.',
    });

  const bulkAllIds = useMemo(() => filteredRows.flatMap((r) => (r.assignment ? [r.assignment.id] : [])), [filteredRows]);
  const bulkPageIds = useMemo(() => pageRows.flatMap((r) => (r.assignment ? [r.assignment.id] : [])), [pageRows]);
  const selection = useBulkSelection(bulkAllIds);

  const exportRows = (list: WorkRow[]) =>
    downloadCsv(
      `assignments-${today}.csv`,
      ['Staff', 'Role', 'Client', 'Site', 'Date', 'Shift type', 'Start', 'End', 'Break (min)', 'Hours', 'Status', 'Notes'],
      list.map((r) => [
        r.staff || 'Unassigned', r.role, r.client, r.site, r.date, r.shiftType, r.start, r.end, r.breakMinutes,
        r.hours.toFixed(2), WORK_STATUSES.find((s) => s.value === r.status)?.label, r.clash || (r.open ? `Open on ${r.open.rota_name}` : ''),
      ])
    );

  const head = { sortKey, sortDir, onSort: toggleSort };
  const iconBtn = 'size-8 text-muted-foreground hover:text-foreground';

  return (
    <ProtectedRoute>
      <AppShell>
        <div className="mx-auto w-full space-y-5 px-4 py-8 sm:px-6 lg:px-8 xl:px-10">
          <DashboardHeader
            icon={CalendarRange}
            title="Assignments"
            hint="An assignment is one shift for one person at one site. Both the staff member and the site need a contractor linked before one can be created."
            description="Individual shift assignments and daily workforce planning."
            actions={
              <>
                <Button variant="outline" disabled={!filteredRows.length} onClick={() => exportRows(filteredRows)}>
                  <Download />
                  Export
                </Button>
                <Button variant="outline" onClick={refresh} disabled={isFetching}>
                  <RefreshCw className={cn(isFetching && 'animate-spin')} />
                  Refresh
                </Button>
                {canCreate ? (
                  <Button
                    onClick={addNew}
                    disabled={!canAssign}
                    title={canAssign ? undefined : 'Link contractors to staff and sites first'}
                  >
                    <Plus />
                    Add Assignment
                  </Button>
                ) : null}
              </>
            }
          />

          <WorkCards cards={cards} />

          {canCreate && !isLoading && !canAssign ? (
            <div className="rounded-md border border-amber-500/50 bg-amber-50/50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950/20 dark:text-amber-200">
              Assignments need at least one staff member and one site that each have a main or sub contractor linked. Add
              contractors, then link them on the staff and site records.
            </div>
          ) : null}

          <ModuleTabs tabs={VIEWS} value={view} onChange={setView} />

          <FilterBar onClear={() => setFilters(NO_FILTERS)}>
            <FilterField label="Search" className="min-w-[150px] flex-1">
              <Input placeholder="Search assignments…" value={filters.search} onChange={(e) => set({ search: e.target.value })} />
            </FilterField>
            <FilterField label="Client" className="min-w-0 w-36">
              <SearchableSelect
                value={filters.client}
                onChange={(client) => set({ client, site: ALL })}
                options={clientOptions}
                noneOption={{ value: ALL, label: 'All clients' }}
                searchPlaceholder="Search clients…"
              />
            </FilterField>
            <FilterField label="Site" className="min-w-0 w-36">
              <SearchableSelect
                value={filters.site}
                onChange={(site) => set({ site })}
                options={siteOptions}
                noneOption={{ value: ALL, label: 'All sites' }}
                searchPlaceholder="Search sites…"
              />
            </FilterField>
            <FilterField label="Staff" className="min-w-0 w-36">
              <SearchableSelect
                value={filters.staff}
                onChange={(staff) => set({ staff })}
                options={staffOptions}
                noneOption={{ value: ALL, label: 'All staff' }}
                searchPlaceholder="Search staff…"
              />
            </FilterField>
            <FilterField label="Shift type" className="min-w-0 w-[120px]">
              <Select value={filters.type} onValueChange={(type) => set({ type })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All types</SelectItem>
                  {SHIFT_TYPES.map((t) => (
                    <SelectItem key={t} value={t} className="capitalize">{t[0].toUpperCase() + t.slice(1)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FilterField>
            <FilterField label="Status" className="min-w-0 w-[130px]">
              <Select value={filters.status} onValueChange={(status) => set({ status })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All statuses</SelectItem>
                  {WORK_STATUSES.map((s) => (
                    <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FilterField>
            <FilterField label="From" className="min-w-0 w-[140px]">
              <Input type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => set({ from: e.target.value })} />
            </FilterField>
            <FilterField label="To" className="min-w-0 w-[140px]">
              <Input type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => set({ to: e.target.value })} />
            </FilterField>
          </FilterBar>

          <div className="dash-card flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-3 text-sm">
            <span className="flex items-center gap-2 font-semibold">
              <Layers className="size-4 text-primary" />
              Planning summary
            </span>
            {(
              [
                [UserX, 'Open shifts', open, 'text-warning'],
                [CircleCheck, 'Filled', coverage == null ? filled : `${filled} (${coverage.toFixed(coverage % 1 ? 1 : 0)}%)`, 'text-success'],
                [PlayCircle, 'On now', onNow, 'text-info'],
                [AlertTriangle, 'Conflicts', conflicts, 'text-danger'],
              ] as const
            ).map(([Icon, label, value, color]) => (
              <span key={label} className="flex items-center gap-1.5">
                <Icon className={cn('size-4', color)} />
                <span className="text-muted-foreground">{label}:</span>
                <span className="font-semibold tabular-nums">{value}</span>
              </span>
            ))}
            {dataUpdatedAt ? (
              <span className="flex items-center gap-1.5 text-muted-foreground sm:ml-auto">
                <Clock className="size-4" />
                Updated {new Date(dataUpdatedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
              </span>
            ) : null}
          </div>

          <div className="grid gap-5 min-[106rem]:grid-cols-[minmax(0,1fr)_18rem]">
            <ResultsCard
              title="Assignments"
              count={total}
              pageSize={view === 'table' ? pageSize : undefined}
              onPageSizeChange={view === 'table' ? (n) => { setPageSize(n); setPage(1); } : undefined}
            >
              <div className="p-4">
                {isLoading ? (
                  <InlineTableSkeleton />
                ) : isError ? (
                  <div className="space-y-3 py-12 text-center text-sm text-muted-foreground">
                    <p>The assignments could not be loaded.</p>
                    <Button variant="outline" onClick={refresh}>Try again</Button>
                  </div>
                ) : view === 'calendar' ? (
                  <CalendarView
                    rows={filteredRows}
                    today={today}
                    onOpen={canEdit ? openRow : undefined}
                    onPickDay={(day) => {
                      set({ from: day, to: day });
                      setView('table');
                    }}
                  />
                ) : view === 'timeline' ? (
                  <TimelineView rows={filteredRows} today={today} now={now} onOpen={canEdit ? openRow : undefined} />
                ) : view === 'board' ? (
                  <BoardView rows={filteredRows} today={today} onOpen={canEdit ? openRow : undefined} />
                ) : total === 0 ? (
                  <p className="py-12 text-center text-sm text-muted-foreground">
                    {rows.length ? 'No assignments match your filters.' : 'No assignments yet. Publish a rota or add one here.'}
                  </p>
                ) : (
                  <>
                    <BulkActionBar selection={selection} noun="assignment" allIds={bulkAllIds}>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => exportRows(filteredRows.filter((r) => r.assignment && selection.isSelected(r.assignment.id)))}
                      >
                        <Download />
                        Export selected
                      </Button>
                      {canDelete ? (
                        <BulkDeleteButton
                          selection={selection}
                          noun="assignment"
                          deleteOne={(id) => api.assignments.delete(id)}
                          onDone={refresh}
                          description="Any the server won’t allow are skipped and listed afterwards. This cannot be undone."
                        />
                      ) : null}
                    </BulkActionBar>
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="w-8">
                              <SelectAllCheckbox selection={selection} ids={bulkPageIds} />
                            </TableHead>
                            <SortableHead label="Staff" colKey="staff" {...head} />
                            <SortableHead label="Site / client" colKey="site" {...head} />
                            <SortableHead label="Date" colKey="date" {...head} />
                            <SortableHead label="Shift type" colKey="type" {...head} />
                            <SortableHead label="Start – end" colKey="time" {...head} />
                            <SortableHead label="Status" colKey="status" {...head} />
                            <TableHead className="text-right">Actions</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {pageRows.map((r) => {
                            const a = r.assignment;
                            const name = r.staff || 'Unassigned';
                            return (
                              <TableRow
                                key={r.key}
                                className={cn(
                                  r.status === 'conflict' && 'bg-danger-soft/60 hover:bg-danger-soft',
                                  r.status === 'unassigned' && 'bg-warning-soft/60 hover:bg-warning-soft'
                                )}
                                onRowClick={(a ? canEdit : canOpenRota) ? () => openRow(r) : undefined}
                              >
                                <TableCell className="w-8">
                                  {a ? <RowCheckbox selection={selection} id={a.id} label={`Select ${name}, ${fmtShortDate(r.date)}`} /> : null}
                                </TableCell>
                                <TableCell>
                                  <span className="flex items-center gap-2.5">
                                    <RecordAvatar name={r.staff} className="size-8 text-[11px]" />
                                    <span className="min-w-0">
                                      <span className="block font-medium">{name}</span>
                                      {r.role ? <span className="block text-xs text-muted-foreground">{r.role}</span> : null}
                                    </span>
                                  </span>
                                </TableCell>
                                <TableCell>
                                  <span className="block font-medium">{r.site || '—'}</span>
                                  {r.client ? <span className="block text-xs text-muted-foreground">{r.client}</span> : null}
                                </TableCell>
                                <TableCell className="whitespace-nowrap">{fmtShortDate(r.date)}</TableCell>
                                <TableCell><WorkTypeBadge type={r.shiftType} /></TableCell>
                                <TableCell className="whitespace-nowrap tabular-nums">
                                  {r.start && r.end ? `${r.start} – ${r.end}` : '—'}
                                  <span className="block text-xs text-muted-foreground">
                                    {r.hours ? `${r.hours.toFixed(2).replace(/\.?0+$/, '')} hrs, ` : ''}
                                    {r.breakMinutes ? `${r.breakMinutes} min break` : 'no break'}
                                  </span>
                                </TableCell>
                                <TableCell>
                                  <WorkStatusPill status={r.status} />
                                  {r.clash ? <span className="mt-1 block max-w-40 text-xs whitespace-normal text-danger">{r.clash}</span> : null}
                                  {r.open ? <span className="mt-1 block max-w-40 text-xs whitespace-normal text-muted-foreground">On rota “{r.open.rota_name}”</span> : null}
                                </TableCell>
                                <TableCell>
                                  <span className="flex items-center justify-end">
                                    {r.open && canOpenRota ? (
                                      <Button variant="outline" size="sm" onClick={() => openRow(r)}>
                                        Fill on rota
                                        <ExternalLink className="size-3.5" />
                                      </Button>
                                    ) : null}
                                    {a && canEdit ? (
                                      <Button variant="ghost" size="icon" className={iconBtn} onClick={() => edit(a)} aria-label={`Edit ${name}`} title="Edit">
                                        <Pencil className="size-4" />
                                      </Button>
                                    ) : null}
                                    {a && canCreate ? (
                                      <Button variant="ghost" size="icon" className={iconBtn} onClick={() => duplicate(a)} aria-label={`Duplicate ${name}`} title="Duplicate">
                                        <Copy className="size-4" />
                                      </Button>
                                    ) : null}
                                    {a && canDelete ? (
                                      <Button
                                        variant="ghost"
                                        size="icon"
                                        className="size-8 text-destructive hover:bg-destructive/10 hover:text-destructive"
                                        onClick={() => remove(a)}
                                        disabled={deleteAssignment.isPending}
                                        aria-label={`Delete ${name}`}
                                        title="Delete"
                                      >
                                        <Trash2 className="size-4" />
                                      </Button>
                                    ) : null}
                                  </span>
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
            <WorkSidePanel
              filled={filled}
              open={open}
              shortages={upcomingShortages(rows, today)}
              showActivity={showActivity}
              now={now}
              onPickSite={(site) => {
                setFilters({ ...NO_FILTERS, site: siteOptions.some((o) => o.value === site) ? site : ALL, status: 'unassigned' });
                setView('table');
              }}
            />
          </div>
        </div>

        <Dialog open={!!dialog} onOpenChange={(o) => !o && setDialog(null)}>
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>{dialog?.title}</DialogTitle>
            </DialogHeader>
            {dialog ? (
              <AssignmentForm
                key={dialog.n}
                form={form}
                guards={withCurrent(assignableGuards, guards, dialog.editing?.guard_id)}
                sites={withCurrent(assignableSites, sites, dialog.editing?.site_id)}
                onSubmit={save}
                isPending={createAssignment.isPending || updateAssignment.isPending}
                submitLabel={dialog.editing ? 'Save changes' : 'Create assignment'}
              />
            ) : null}
          </DialogContent>
        </Dialog>
      </AppShell>
    </ProtectedRoute>
  );
}
