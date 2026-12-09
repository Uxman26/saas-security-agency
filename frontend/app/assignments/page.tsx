'use client';
import { InlineTableSkeleton } from '@/components/skeletons';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { useAssignments, useCreateAssignment, useUpdateAssignment, useDeleteAssignment } from '@/hooks/use-assignments';
import { useGuards } from '@/hooks/use-guards';
import { useSites } from '@/hooks/use-sites';
import { assignmentSchema, type AssignmentFormData } from '@/lib/validation';
import type { Assignment } from '@/lib/types';
import { SortableHead, TablePaginationBar } from '@/components/table-controls';
import {
  DashboardHeader,
  FilterBar,
  FilterField,
  QuickLinks,
  ResultsCard,
  ShowingCount,
  StatCards,
  type StatCardSpec,
} from '@/components/module-dashboard';
import { DEFAULT_TABLE_PAGE_SIZE, useTableList, useTableSort } from '@/lib/use-table-list';
import { Calendar, ClipboardList, Clock, Pencil, Trash2, Users } from 'lucide-react';
import { toast } from '@/lib/toast';
import { TimeHmField } from '@/components/ui/time-hm-field';
import { useAuth } from '@/contexts/auth-context';
import { canModule } from '@/lib/permissions';
import { ShiftTypeBadge } from '@/components/rota/shift-rota-sections';
import { classifyShiftType, type ShiftType } from '@/lib/rota-shifts-types';
import { BulkActionBar, BulkDeleteButton, RowCheckbox, SelectAllCheckbox, useBulkSelection } from '@/components/bulk-select';
import { api } from '@/lib/api';

type AssignmentShiftType = 'morning' | 'afternoon' | 'evening' | 'night' | 'weekend';

function AssignmentForm({
  form,
  guards,
  sites,
  onSubmit,
  isPending,
  submitLabel,
}: {
  form: ReturnType<typeof useForm<AssignmentFormData>>;
  guards: { id: number; full_name: string }[];
  sites: { id: number; name: string }[];
  onSubmit: (data: AssignmentFormData) => void;
  isPending: boolean;
  submitLabel: string;
}) {
  const { register, handleSubmit, setValue, watch, formState: { errors } } = form;
  const guardId = watch('guard_id');
  const siteId = watch('site_id');
  const shiftType = watch('shift_type');
  const shiftStart = watch('shift_start') || '';
  const shiftEnd = watch('shift_end') || '';
  // Manual type picks (e.g. weekend) stick until times move away from the last auto value.
  const [shiftTypeTouched, setShiftTypeTouched] = useState(() => {
    const auto = classifyShiftType(shiftStart, shiftEnd);
    return Boolean(shiftType && shiftType !== auto);
  });

  const applyTimes = (patch: { shift_start?: string; shift_end?: string }) => {
    const nextStart = patch.shift_start ?? shiftStart;
    const nextEnd = patch.shift_end ?? shiftEnd;
    const prevAuto = classifyShiftType(shiftStart, shiftEnd);
    const auto = classifyShiftType(nextStart, nextEnd);
    if (patch.shift_start !== undefined) {
      setValue('shift_start', patch.shift_start, { shouldValidate: true });
    }
    if (patch.shift_end !== undefined) {
      setValue('shift_end', patch.shift_end, { shouldValidate: true });
    }
    if (!auto) return;
    const followAuto = !shiftTypeTouched || !shiftType || shiftType === prevAuto;
    if (followAuto) {
      setValue('shift_type', auto, { shouldValidate: true });
    }
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1">
          <Label>Staff <span className="text-destructive">*</span></Label>
          <SearchableSelect
            value={guardId?.toString() || ''}
            onChange={(v) => setValue('guard_id', parseInt(v))}
            options={guards.map((g) => ({ value: String(g.id), label: g.full_name }))}
            placeholder="Select staff"
            searchPlaceholder="Search staff…"
            emptyText="No matching staff"
          />
          {errors.guard_id && <p className="text-xs text-destructive">{errors.guard_id.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Site <span className="text-destructive">*</span></Label>
          <SearchableSelect
            value={siteId?.toString() || ''}
            onChange={(v) => setValue('site_id', parseInt(v))}
            options={sites.map((s) => ({ value: String(s.id), label: s.name }))}
            placeholder="Select site"
            searchPlaceholder="Search sites…"
            emptyText="No matching sites"
          />
          {errors.site_id && <p className="text-xs text-destructive">{errors.site_id.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Date <span className="text-destructive">*</span></Label>
          <Input type="date" {...register('date')} />
          {errors.date && <p className="text-xs text-destructive">{errors.date.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Shift Type</Label>
          <Select
            value={shiftType || ''}
            onValueChange={(v) => {
              setShiftTypeTouched(true);
              setValue('shift_type', v as AssignmentShiftType);
            }}
          >
            <SelectTrigger>
              <SelectValue placeholder="Select type" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="morning">Morning</SelectItem>
              <SelectItem value="afternoon">Afternoon</SelectItem>
              <SelectItem value="evening">Evening</SelectItem>
              <SelectItem value="night">Night</SelectItem>
              <SelectItem value="weekend">Weekend</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label>Shift Start</Label>
          <TimeHmField
            aria-label="Shift start"
            value={shiftStart || '00:00'}
            onChange={(v) => applyTimes({ shift_start: v })}
          />
          {errors.shift_start && <p className="text-xs text-destructive">{errors.shift_start.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Shift End</Label>
          <TimeHmField
            aria-label="Shift end"
            value={shiftEnd || '00:00'}
            onChange={(v) => applyTimes({ shift_end: v })}
          />
          {errors.shift_end && <p className="text-xs text-destructive">{errors.shift_end.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Break (minutes)</Label>
          <Input type="number" min="0" step="5" {...register('break_minutes', { valueAsNumber: true })} placeholder="30" />
        </div>
      </div>
      <Button type="submit" className="w-full" disabled={isPending}>
        {isPending ? 'Saving...' : submitLabel}
      </Button>
    </form>
  );
}

export default function AssignmentsPage() {
  // The API is the real boundary; these stop the UI offering actions it
  // already knows the role will be refused.
  const { user: permUser } = useAuth();
  const canCreateMod = canModule(permUser, 'assignments', 'create');
  const canEditMod = canModule(permUser, 'assignments', 'edit');
  const canDeleteMod = canModule(permUser, 'assignments', 'delete');
  const [addOpen, setAddOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [shiftFilter, setShiftFilter] = useState<string>('all');
  // Latest shifts first; click a column header to sort another way.
  const { sortKey, sortDir, toggleSort } = useTableSort('date', 'desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_TABLE_PAGE_SIZE);

  const { data: assignments = [], isLoading, refetch, isRefetching } = useAssignments();
  const { data: guards = [] } = useGuards();
  const { data: sites = [] } = useSites();
  const assignableGuards = useMemo(
    () => guards.filter((g) => Boolean(g.contractor_id || g.main_contractor_id || g.sub_contractor_id)),
    [guards],
  );
  const assignableSites = useMemo(
    () => sites.filter((s) => Boolean(s.contractor_id || s.main_contractor_id || s.sub_contractor_id)),
    [sites],
  );
  const canAssign = assignableGuards.length > 0 && assignableSites.length > 0;
  const [editingAssignment, setEditingAssignment] = useState<Assignment | null>(null);
  const guardsForEdit = useMemo(() => {
    if (!editingAssignment) return assignableGuards;
    const g = guards.find((x) => x.id === editingAssignment.guard_id);
    if (!g || assignableGuards.some((x) => x.id === g.id)) return assignableGuards;
    return [...assignableGuards, g];
  }, [editingAssignment, assignableGuards, guards]);
  const sitesForEdit = useMemo(() => {
    if (!editingAssignment) return assignableSites;
    const s = sites.find((x) => x.id === editingAssignment.site_id);
    if (!s || assignableSites.some((x) => x.id === s.id)) return assignableSites;
    return [...assignableSites, s];
  }, [editingAssignment, assignableSites, sites]);
  const createAssignment = useCreateAssignment();
  const updateAssignment = useUpdateAssignment();
  const deleteAssignment = useDeleteAssignment();

  const addForm = useForm<AssignmentFormData>({ resolver: zodResolver(assignmentSchema) });
  const editForm = useForm<AssignmentFormData>({ resolver: zodResolver(assignmentSchema) });

  const guardMap = useMemo(() => new Map(guards.map((g) => [g.id, g.full_name])), [guards]);
  const siteMap = useMemo(() => new Map(sites.map((s) => [s.id, s.name])), [sites]);

  const handleCreate = async (data: AssignmentFormData) => {
    try {
      await createAssignment.mutateAsync(data);
      setAddOpen(false);
      addForm.reset();
    } catch (err) { console.error(err); }
  };

  const openEdit = (a: Assignment) => {
    setEditingAssignment(a);
    const start = a.shift_start ?? '';
    const end = a.shift_end ?? '';
    const stored = (a.shift_type === 'holiday'
      ? 'weekend'
      : a.shift_type === 'day'
        ? 'morning'
        : a.shift_type) as AssignmentShiftType | undefined;
    const auto = classifyShiftType(start, end);
    editForm.reset({
      guard_id: a.guard_id,
      site_id: a.site_id,
      date: a.date,
      shift_start: start,
      shift_end: end,
      break_minutes: a.break_minutes ?? undefined,
      // Prefer stored type; fall back to start-time classification so edit forms
      // never open with a blank type when times are known.
      shift_type: (stored || auto || 'morning') as AssignmentShiftType,
    });
    setEditOpen(true);
  };

  const handleUpdate = async (data: AssignmentFormData) => {
    if (!editingAssignment) return;
    try {
      await updateAssignment.mutateAsync({ id: editingAssignment.id, data });
      setEditOpen(false);
      setEditingAssignment(null);
    } catch (err) { console.error(err); }
  };

  const handleDelete = (id: number) => {
    toast.confirm('Delete this assignment?', async () => { await deleteAssignment.mutateAsync(id); }, {
      label: 'Delete',
      description: 'This cannot be undone.',
    });
  };

  const byShift = useMemo(() => {
    if (shiftFilter === 'all') return assignments;
    return assignments.filter((a) => (a.shift_type || 'morning') === shiftFilter);
  }, [assignments, shiftFilter]);

  const getSearchText = useCallback(
    (a: Assignment) =>
      [
        guardMap.get(a.guard_id),
        siteMap.get(a.site_id),
        a.date,
        a.shift_type,
        a.shift_start,
        a.shift_end,
        String(a.break_minutes ?? ''),
      ]
        .filter(Boolean)
        .join(' '),
    [guardMap, siteMap]
  );

  const getSortValue = useCallback(
    (a: Assignment, key: string) => {
      switch (key) {
        case 'guard':
          return guardMap.get(a.guard_id) ?? '';
        case 'site':
          return siteMap.get(a.site_id) ?? '';
        case 'date':
          // Date then start time, so shifts on the same day are in order too.
          return `${a.date ?? ''} ${a.shift_start ?? ''}`;
        case 'shift_type':
          return a.shift_type || '';
        case 'shift_hours':
          return `${a.shift_start ?? ''}${a.shift_end ?? ''}`;
        case 'break':
          return a.break_minutes ?? 0;
        default:
          return '';
      }
    },
    [guardMap, siteMap]
  );

  const { pageRows, filteredRows, total, pageCount, safePage, rangeStart, rangeEnd } = useTableList(
    byShift,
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
  }, [search, shiftFilter]);

  useEffect(() => {
    setPage((p) => Math.min(p, pageCount));
  }, [pageCount]);

  const byType = (t: string) => assignments.filter((a) => a.shift_type === t).length;

  /** The cards along the top, in the shape every module dashboard uses. */
  const statCards: StatCardSpec[] = [
    { key: 'total', label: 'Assignments', value: assignments.length, icon: ClipboardList, tone: 'neutral' },
    { key: 'morning', label: 'Morning', value: byType('morning'), icon: Clock, tone: 'positive' },
    { key: 'afternoon', label: 'Afternoon', value: byType('afternoon'), icon: Clock, tone: 'info' },
    { key: 'evening', label: 'Evening', value: byType('evening'), icon: Clock, tone: 'warning' },
    { key: 'night', label: 'Night', value: byType('night'), icon: Clock, tone: 'info' },
    {
      key: 'sites',
      label: 'Sites covered',
      value: new Set(assignments.map((a) => a.site_id)).size,
      icon: Users,
      tone: 'muted',
    },
  ];

  const canBulk = canDeleteMod;
  const bulkAllIds = useMemo(() => filteredRows.map((a) => a.id), [filteredRows]);
  const bulkPageIds = useMemo(() => pageRows.map((a) => a.id), [pageRows]);
  const selection = useBulkSelection(bulkAllIds);

  return (
    <ProtectedRoute>
      <AppShell>
      <div>
        <div className="mx-auto w-full space-y-6 px-4 sm:px-6 lg:px-8 xl:px-10 py-8">
          <DashboardHeader
            title="Assignments"
            hint="An assignment is one shift for one person at one site. Both the staff member and the site need a contractor linked before one can be created."
            description="Individual shift assignments. For planning a week at a time, use Rotas & shifts."
            actions={
              <>

              <Button variant="outline" onClick={() => refetch()} disabled={isRefetching}>
                {isRefetching ? 'Refreshing...' : 'Refresh'}
              </Button>
              <Dialog open={addOpen} onOpenChange={setAddOpen}>
                {canCreateMod ? (
                  <DialogTrigger asChild>
                    <Button disabled={!canAssign} title={!canAssign ? 'Link contractors to guards and sites first' : undefined}>Add Assignment</Button>
                  </DialogTrigger>
                ) : null}
                <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
                  <DialogHeader>
                    <DialogTitle>Add New Assignment</DialogTitle>
                  </DialogHeader>
                  <AssignmentForm
                    key={addOpen ? 'add-open' : 'add-closed'}
                    form={addForm}
                    guards={assignableGuards}
                    sites={assignableSites}
                    onSubmit={handleCreate}
                    isPending={createAssignment.isPending}
                    submitLabel="Create Assignment"
                  />
                </DialogContent>
              </Dialog>
              </>
            }
          />

          <div className="mb-6 mt-6">
            <StatCards cards={statCards} />
          </div>

          <div className="mb-4">
            <FilterBar
              onClear={() => {
                setSearch('');
                setShiftFilter('all');
              }}
            >
              <FilterField label="Search" className="min-w-[240px] flex-1">
                <Input
                  placeholder="Staff name, site or date…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </FilterField>
              <FilterField label="Shift type">
                <Select value={shiftFilter} onValueChange={setShiftFilter}>
                  <SelectTrigger>
                    <SelectValue placeholder="Shift type" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All shift types</SelectItem>
                    <SelectItem value="morning">Morning</SelectItem>
                    <SelectItem value="afternoon">Afternoon</SelectItem>
                    <SelectItem value="evening">Evening</SelectItem>
                    <SelectItem value="night">Night</SelectItem>
                    <SelectItem value="weekend">Weekend</SelectItem>
                  </SelectContent>
                </Select>
              </FilterField>
            </FilterBar>
          </div>

          {!canAssign && (
            <div className="mb-4 rounded-md border border-amber-500/50 bg-amber-50/50 dark:bg-amber-950/20 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
              Assignments need at least one guard and one site that each have a main or sub contractor linked. Add contractors, then link them on guard and site records.
            </div>
          )}

          <ResultsCard
            title="Assignments"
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
              ) : total === 0 ? (
                <div className="text-center py-12 text-muted-foreground">
                  {search || shiftFilter !== 'all'
                    ? 'No assignments match your filters.'
                    : 'No assignments yet. Click "Add Assignment" to get started.'}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  {canBulk ? (
                    <BulkActionBar selection={selection} noun="assignment" allIds={bulkAllIds}>
                      <BulkDeleteButton
                        selection={selection}
                        noun="assignment"
                        deleteOne={(id) => api.assignments.delete(id)}
                        onDone={() => { void refetch(); }}
                        description="Any the server won’t allow are skipped and listed afterwards. This cannot be undone."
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
                        <SortableHead label="Staff" colKey="guard" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Site" colKey="site" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Date" colKey="date" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Shift Type" colKey="shift_type" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Shift Hours" colKey="shift_hours" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Break" colKey="break" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <TableHead>Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {pageRows.map((a) => (
                        <TableRow key={a.id} onRowClick={canEditMod ? () => openEdit(a) : undefined}>
                          {canBulk ? (
                            <TableCell className="w-8">
                              <RowCheckbox selection={selection} id={a.id} label={`Select assignment ${a.id}`} />
                            </TableCell>
                          ) : null}
                          <TableCell className="font-medium whitespace-nowrap">{guardMap.get(a.guard_id) || '-'}</TableCell>
                          <TableCell className="whitespace-nowrap">{siteMap.get(a.site_id) || '-'}</TableCell>
                          <TableCell className="whitespace-nowrap">{a.date}</TableCell>
                          <TableCell>
                            {a.shift_type ? (
                              ['morning', 'afternoon', 'evening', 'night'].includes(a.shift_type) ? (
                                <ShiftTypeBadge shiftType={a.shift_type as ShiftType} />
                              ) : (
                                <span className="capitalize">{a.shift_type}</span>
                              )
                            ) : '-'}
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            {a.shift_start && a.shift_end ? `${a.shift_start} – ${a.shift_end}` : '-'}
                          </TableCell>
                          <TableCell>{a.break_minutes != null ? `${a.break_minutes} min` : '-'}</TableCell>
                          <TableCell>
                            <div className="flex items-center gap-1">
                              {canEditMod ? (
                                <Button variant="ghost" size="sm" onClick={() => openEdit(a)} title="Edit assignment">
                                  <Pencil className="size-4" />
                                </Button>
                              ) : null}
                              {canDeleteMod ? (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="text-destructive hover:text-destructive hover:bg-destructive/10"
                                  onClick={() => handleDelete(a.id)}
                                  disabled={deleteAssignment.isPending}
                                  title="Delete assignment"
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
                  <ShowingCount rangeStart={rangeStart} rangeEnd={rangeEnd} total={total} noun="assignments" />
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
                  key: 'rota',
                  title: 'Rotas & shifts',
                  description: 'Plan a whole week at once, then publish it as assignments.',
                  icon: Calendar,
                  tone: 'neutral',
                  action: { label: 'Open rotas', href: '/rota' },
                },
                {
                  key: 'attendance',
                  title: 'Attendance',
                  description: 'Who booked on and off against each assignment.',
                  icon: Clock,
                  tone: 'info',
                  action: { label: 'View attendance', href: '/attendance' },
                },
                {
                  key: 'staff',
                  title: 'Employee hub',
                  description: 'Staff records, contractors and compliance dates.',
                  icon: Users,
                  tone: 'positive',
                  action: { label: 'Open employees', href: '/guards' },
                },
              ]}
            />
          </div>
        </div>

        {/* Edit Dialog */}
        <Dialog open={editOpen} onOpenChange={setEditOpen}>
          <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Edit Assignment</DialogTitle>
            </DialogHeader>
            <AssignmentForm
              key={editingAssignment ? `edit-${editingAssignment.id}` : 'edit'}
              form={editForm}
              guards={guardsForEdit}
              sites={sitesForEdit}
              onSubmit={handleUpdate}
              isPending={updateAssignment.isPending}
              submitLabel="Save Changes"
            />
          </DialogContent>
        </Dialog>
      </div>
    </AppShell>
    </ProtectedRoute>
  );
}
