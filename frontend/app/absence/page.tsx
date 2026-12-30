'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { InlineTableSkeleton } from '@/components/skeletons';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { SortableHead, TablePaginationBar } from '@/components/table-controls';
import {
  DashboardHeader,
  FilterBar,
  FilterField,
  Pill,
  QuickLinks,
  RecordAvatar,
  ResultsCard,
  ShowingCount,
  StatCards,
  type BadgeTone,
  type StatCardSpec,
} from '@/components/module-dashboard';
import { DEFAULT_TABLE_PAGE_SIZE, useTableList, useTableSort } from '@/lib/use-table-list';
import { api } from '@/lib/api';
import { BulkActionBar, BulkDeleteButton, RowCheckbox, SelectAllCheckbox, useBulkSelection } from '@/components/bulk-select';
import { formatDateUK, localDateKey } from '@/lib/date-format';
import type { AbsenceKind, AbsenceRecord, AbsenceStatus } from '@/lib/types';
import { toast } from '@/lib/toast';
import { useAuth } from '@/contexts/auth-context';
import { canModule } from '@/lib/permissions';
import { useGuards } from '@/hooks/use-guards';
import { CalendarOff, CheckCircle2, Clock, HeartPulse, Loader2, Plane, Plus, Trash2, Users, X } from 'lucide-react';

/** Kept in step with the Absence tab on the employee profile, so the two read alike. */
const KINDS: { key: AbsenceKind; label: string }[] = [
  { key: 'annual_leave', label: 'Annual leave' },
  { key: 'sickness', label: 'Sickness' },
  { key: 'lateness', label: 'Lateness' },
  { key: 'other', label: 'Other' },
  { key: 'toil', label: 'TOIL taken' },
];
const KIND_LABEL: Record<string, string> = Object.fromEntries(KINDS.map((k) => [k.key, k.label]));

const KIND_TONE: Record<AbsenceKind, BadgeTone> = {
  annual_leave: 'info',
  sickness: 'warning',
  lateness: 'danger',
  other: 'neutral',
  toil: 'info',
};

const STATUS_TONE: Record<AbsenceStatus, BadgeTone> = {
  approved: 'positive',
  pending: 'warning',
  declined: 'danger',
};

const STATUS_LABEL: Record<string, string> = {
  approved: 'Approved',
  pending: 'Pending',
  declined: 'Declined',
};

function fmtDate(d?: string | null) {
  if (!d) return '—';
  return formatDateUK(d) || '—';
}

/** "3 Feb" or "3 Feb – 7 Feb" — a single-day absence should not read as a range. */
function fmtRange(r: AbsenceRecord) {
  const from = fmtDate(r.start_date);
  if (!r.end_date || r.end_date === r.start_date) return from;
  return `${from} – ${fmtDate(r.end_date)}`;
}

function fmtHours(h: number) {
  if (!h) return '—';
  return Number.isInteger(h) ? `${h} hrs` : `${h.toFixed(2).replace(/\.?0+$/, '')} hrs`;
}

export default function AbsencePage() {
  // The API is the real boundary; these stop the UI offering actions it already knows
  // the role will be refused.
  const { user: permUser } = useAuth();
  const canCreate = canModule(permUser, 'absence', 'create');
  const canEdit = canModule(permUser, 'absence', 'edit');
  const canDelete = canModule(permUser, 'absence', 'delete');

  const [rows, setRows] = useState<AbsenceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [addOpen, setAddOpen] = useState(false);

  const [search, setSearch] = useState('');
  const [guardId, setGuardId] = useState('all');
  const [kind, setKind] = useState<'all' | AbsenceKind>('all');
  const [status, setStatus] = useState<'all' | AbsenceStatus>('all');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const { sortKey, sortDir, toggleSort } = useTableSort();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_TABLE_PAGE_SIZE);

  const { data: guards } = useGuards();
  const guardOptions = useMemo(
    () => (guards ?? []).map((g) => ({ value: String(g.id), label: g.full_name })),
    [guards]
  );

  // The date window, employee and kind are narrowed by the API; free-text search and
  // sorting stay client-side, as on every other module dashboard.
  const load = useCallback(() => {
    setLoading(true);
    api.absence
      .list({
        guard_id: guardId === 'all' ? undefined : parseInt(guardId, 10),
        kind: kind === 'all' ? undefined : kind,
        start_date: from || undefined,
        end_date: to || undefined,
        status: status === 'all' ? undefined : status,
      })
      .then(setRows)
      .catch(() => toast.error('Could not load absences'))
      .finally(() => setLoading(false));
  }, [guardId, kind, from, to, status]);

  useEffect(() => {
    load();
  }, [load]);

  const setStatusFor = async (row: AbsenceRecord, next: AbsenceStatus) => {
    setBusyId(row.id);
    try {
      const updated = await api.absence.update(row.id, { status: next });
      setRows((list) => list.map((r) => (r.id === row.id ? updated : r)));
      toast.success(`${KIND_LABEL[row.kind] ?? 'Absence'} ${STATUS_LABEL[next].toLowerCase()}`);
    } catch {
      toast.error('Could not update this absence');
    } finally {
      setBusyId(null);
    }
  };

  const remove = (row: AbsenceRecord) => {
    toast.confirm(
      `Delete this ${(KIND_LABEL[row.kind] ?? 'absence').toLowerCase()} for ${row.guard_name ?? 'this employee'}?`,
      async () => {
        setBusyId(row.id);
        try {
          await api.absence.delete(row.id);
          setRows((list) => list.filter((r) => r.id !== row.id));
          toast.success('Absence deleted');
        } catch {
          toast.error('Could not delete this absence');
        } finally {
          setBusyId(null);
        }
      },
      { label: 'Delete', description: 'The employee’s balance is recalculated straight away.' }
    );
  };

  const getSearchText = useCallback(
    (r: AbsenceRecord) =>
      [r.guard_name ?? '', KIND_LABEL[r.kind] ?? r.kind, r.status, r.reason ?? '', r.notes ?? '']
        .join(' ')
        .toLowerCase(),
    []
  );

  const getSortValue = useCallback((r: AbsenceRecord, key: string) => {
    switch (key) {
      case 'employee':
        return r.guard_name ?? '';
      case 'kind':
        return KIND_LABEL[r.kind] ?? r.kind;
      case 'from':
        return r.start_date;
      case 'to':
        return r.end_date || r.start_date;
      case 'hours':
        return r.hours ?? 0;
      case 'status':
        return r.status;
      default:
        return '';
    }
  }, []);

  const { pageRows, filteredRows, total, pageCount, safePage, rangeStart, rangeEnd } = useTableList(
    rows,
    search,
    sortKey,
    sortDir,
    page,
    pageSize,
    getSearchText,
    getSortValue
  );

  useEffect(() => {
    setPage(1);
  }, [search, guardId, kind, status, from, to]);
  useEffect(() => {
    setPage((x) => Math.min(x, pageCount));
  }, [pageCount]);

  const hoursFor = (k: AbsenceKind) =>
    rows.filter((r) => r.kind === k && r.status === 'approved').reduce((sum, r) => sum + (r.hours || 0), 0);
  const pendingCount = rows.filter((r) => r.status === 'pending').length;

  const statCards: StatCardSpec[] = [
    { key: 'total', label: 'Absences', value: rows.length, icon: CalendarOff, tone: 'neutral', caption: 'in this view' },
    {
      key: 'annual',
      label: 'Annual leave',
      value: fmtHours(hoursFor('annual_leave')),
      icon: Plane,
      tone: 'info',
    },
    { key: 'sickness', label: 'Sickness', value: fmtHours(hoursFor('sickness')), icon: HeartPulse, tone: 'warning' },
    { key: 'lateness', label: 'Lateness', value: fmtHours(hoursFor('lateness')), icon: Clock, tone: 'danger' },
    {
      key: 'pending',
      label: 'Awaiting approval',
      value: pendingCount,
      icon: CheckCircle2,
      tone: pendingCount > 0 ? 'warning' : 'positive',
    },
  ];

  const canBulk = canDelete;
  const bulkAllIds = useMemo(() => filteredRows.map((r) => r.id), [filteredRows]);
  const bulkPageIds = useMemo(() => pageRows.map((r) => r.id), [pageRows]);
  const selection = useBulkSelection(bulkAllIds);

  return (
    <ProtectedRoute>
      <AppShell>
        <div>
          <div className="mx-auto w-full space-y-6 px-4 sm:px-6 lg:px-8 xl:px-10 py-8">
            <DashboardHeader
              title="Absence"
              hint="Absences are recorded against an employee, where their entitlement and balance are shown. This register is every employee's absence in one place."
              description="Annual leave, sickness and lateness across the company. Review, approve and keep the record straight."
              actions={
                canCreate ? (
                  <Button onClick={() => setAddOpen(true)}>
                    <Plus className="mr-1.5 size-4" />
                    Record absence
                  </Button>
                ) : null
              }
            />

            <RecordAbsenceDialog
              open={addOpen}
              onOpenChange={setAddOpen}
              guardOptions={guardOptions}
              onSaved={load}
            />

            <div className="mb-6 mt-6">
              <StatCards cards={statCards} />
            </div>

            <div className="mb-4">
              <FilterBar
                onClear={() => {
                  setSearch('');
                  setGuardId('all');
                  setKind('all');
                  setStatus('all');
                  setFrom('');
                  setTo('');
                }}
              >
                <FilterField label="Search" className="min-w-[240px] flex-[2]">
                  <Input
                    placeholder="Employee, reason or notes…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </FilterField>
                <FilterField label="Employee" className="flex-1">
                  <SearchableSelect
                    value={guardId}
                    options={guardOptions}
                    noneOption={{ value: 'all', label: 'All employees' }}
                    placeholder="All employees"
                    searchPlaceholder="Search employees…"
                    emptyText="No matching employees"
                    onChange={setGuardId}
                  />
                </FilterField>
                <FilterField label="Type" className="flex-1">
                  <Select value={kind} onValueChange={(v) => setKind(v as typeof kind)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All types</SelectItem>
                      {KINDS.map((k) => (
                        <SelectItem key={k.key} value={k.key}>
                          {k.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FilterField>
                <FilterField label="Status" className="flex-1">
                  <Select value={status} onValueChange={(v) => setStatus(v as typeof status)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All statuses</SelectItem>
                      <SelectItem value="pending">Pending</SelectItem>
                      <SelectItem value="approved">Approved</SelectItem>
                      <SelectItem value="declined">Declined</SelectItem>
                    </SelectContent>
                  </Select>
                </FilterField>
                <FilterField label="From" className="flex-1">
                  <Input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
                </FilterField>
                <FilterField label="To" className="flex-1">
                  <Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
                </FilterField>
              </FilterBar>
            </div>

            <ResultsCard
              title="Absences"
              count={total}
              pageSize={pageSize}
              onPageSizeChange={(n) => {
                setPageSize(n);
                setPage(1);
              }}
            >
              <div className="p-4">
                {loading ? (
                  <InlineTableSkeleton />
                ) : rows.length === 0 ? (
                  <div className="text-center py-12 text-muted-foreground">
                    No absences recorded for these filters.
                    {canCreate ? ' Use Record absence to add one.' : ' Absences are added on an employee’s profile.'}
                  </div>
                ) : total === 0 ? (
                  <div className="text-center py-12 text-muted-foreground">No absences match your search.</div>
                ) : (
                  <div className="overflow-x-auto">
                    {canBulk ? (
                      <BulkActionBar selection={selection} noun="absence" allIds={bulkAllIds}>
                        <BulkDeleteButton
                          selection={selection}
                          noun="absence"
                          deleteOne={(id) => api.absence.delete(id)}
                          onDone={() => { load(); }}
                          description="Each employee’s balance is recalculated straight away. This cannot be undone."
                        />
                      </BulkActionBar>
                    ) : null}
                    <Table>
                      <TableHeader>
                        <TableRow>
                          {canBulk ? (
                            <TableHead className="w-8">
                              <SelectAllCheckbox selection={selection} ids={bulkPageIds} />
                            </TableHead>
                          ) : null}
                          <SortableHead label="Employee" colKey="employee" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                          <SortableHead label="Type" colKey="kind" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                          <SortableHead label="Dates" colKey="from" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                          <SortableHead label="Hours" colKey="hours" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                          <SortableHead label="Status" colKey="status" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                          <TableHead>Reason</TableHead>
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {pageRows.map((r) => (
                          <TableRow key={r.id} href={`/guards/${r.guard_id}?tab=absence`}>
                            {canBulk ? (
                              <TableCell className="w-8">
                                <RowCheckbox selection={selection} id={r.id} label={`Select absence for ${r.guard_name ?? r.id}`} />
                              </TableCell>
                            ) : null}
                            <TableCell className="font-medium">
                              <Link
                                href={`/guards/${r.guard_id}?tab=absence`}
                                className="flex items-center gap-2 hover:underline underline-offset-2"
                                title="Open this employee’s absence tab"
                              >
                                <RecordAvatar name={r.guard_name || '—'} />
                                <span className="truncate">{r.guard_name || `Employee #${r.guard_id}`}</span>
                              </Link>
                            </TableCell>
                            <TableCell>
                              <Pill tone={KIND_TONE[r.kind] ?? 'neutral'}>{KIND_LABEL[r.kind] ?? r.kind}</Pill>
                            </TableCell>
                            <TableCell className="whitespace-nowrap">{fmtRange(r)}</TableCell>
                            <TableCell className="tabular-nums">{fmtHours(r.hours)}</TableCell>
                            <TableCell>
                              <Pill tone={STATUS_TONE[r.status] ?? 'muted'} dot>
                                {STATUS_LABEL[r.status] ?? r.status}
                              </Pill>
                            </TableCell>
                            <TableCell className="max-w-[260px] truncate text-muted-foreground" title={r.reason || ''}>
                              {r.reason || '—'}
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center justify-end gap-1">
                                {canEdit && r.status !== 'approved' ? (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    disabled={busyId === r.id}
                                    onClick={() => setStatusFor(r, 'approved')}
                                    title="Approve"
                                  >
                                    <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" />
                                  </Button>
                                ) : null}
                                {canEdit && r.status !== 'declined' ? (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    disabled={busyId === r.id}
                                    onClick={() => setStatusFor(r, 'declined')}
                                    title="Decline"
                                  >
                                    <X className="size-4 text-amber-600 dark:text-amber-400" />
                                  </Button>
                                ) : null}
                                {canDelete ? (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="text-destructive hover:text-destructive hover:bg-destructive/10"
                                    disabled={busyId === r.id}
                                    onClick={() => remove(r)}
                                    title="Delete absence"
                                  >
                                    <Trash2 className="size-4" />
                                  </Button>
                                ) : null}
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
                {total > 0 ? (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t pt-3">
                    <ShowingCount rangeStart={rangeStart} rangeEnd={rangeEnd} total={total} noun="absences" />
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
                ) : null}
              </div>
            </ResultsCard>

            <div className="mt-6">
              <QuickLinks
                links={[
                  {
                    key: 'staff',
                    title: 'Staff',
                    description: 'Record an absence and see entitlement and balance on the employee’s Absence tab.',
                    icon: Users,
                    tone: 'neutral',
                    action: { label: 'Open staff', href: '/guards' },
                  },
                  {
                    key: 'attendance',
                    title: 'Attendance',
                    description: 'Who turned up, who was late and who did not show.',
                    icon: Clock,
                    tone: 'info',
                    action: { label: 'Open attendance', href: '/attendance' },
                  },
                  {
                    key: 'requests',
                    title: 'Staff requests',
                    description: 'Leave and shift requests waiting on a decision.',
                    icon: CheckCircle2,
                    tone: 'positive',
                    action: { label: 'Open requests', href: '/requests' },
                  },
                ]}
              />
            </div>
          </div>
        </div>
      </AppShell>
    </ProtectedRoute>
  );
}

function RecordAbsenceDialog({
  open,
  onOpenChange,
  guardOptions,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  guardOptions: { value: string; label: string }[];
  onSaved: () => void;
}) {
  const today = localDateKey();
  const [guardId, setGuardId] = useState('');
  const [kind, setKind] = useState<AbsenceKind>('annual_leave');
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(today);
  const [hours, setHours] = useState('');
  const [status, setStatus] = useState<AbsenceStatus>('approved');
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setGuardId('');
    setKind('annual_leave');
    setStart(today);
    setEnd(today);
    setHours('');
    setStatus('approved');
    setReason('');
    setNotes('');
  }, [open, today]);

  const save = async () => {
    const gid = parseInt(guardId, 10);
    if (!gid || !start) return;
    setBusy(true);
    try {
      await api.absence.create({
        guard_id: gid,
        kind,
        start_date: start,
        end_date: end || start,
        hours: hours.trim() ? parseFloat(hours) : undefined,
        status,
        reason: reason.trim() || undefined,
        notes: notes.trim() || undefined,
      });
      toast.success(`${KIND_LABEL[kind] ?? 'Absence'} recorded`);
      onOpenChange(false);
      onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not record that');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => (!busy ? onOpenChange(v) : undefined)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Record absence</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label>Employee</Label>
            <SearchableSelect
              value={guardId || 'none'}
              options={guardOptions}
              noneOption={{ value: 'none', label: 'Select employee…' }}
              placeholder="Select employee…"
              searchPlaceholder="Search employees…"
              emptyText="No matching employees"
              onChange={(v) => setGuardId(v === 'none' ? '' : v)}
            />
          </div>
          <div className="space-y-1">
            <Label>Type</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as AbsenceKind)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {KINDS.map((k) => (
                  <SelectItem key={k.key} value={k.key}>
                    {k.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>From</Label>
              <Input type="date" value={start} max={end || undefined} onChange={(e) => setStart(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>To</Label>
              <Input type="date" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1">
            <Label>Hours</Label>
            <Input
              type="number"
              step="0.25"
              min="0"
              placeholder="Blank = average working day × days"
              value={hours}
              onChange={(e) => setHours(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label>Status</Label>
            <Select value={status} onValueChange={(v) => setStatus(v as AbsenceStatus)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="approved">Approved</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="declined">Declined</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label>Reason</Label>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
          </div>
          <div className="space-y-1">
            <Label>Notes</Label>
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
          </div>
        </div>
        <div className="flex justify-end gap-2 border-t pt-4">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={busy || !guardId || !start}>
            {busy ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : null}
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
