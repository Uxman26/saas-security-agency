'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, CheckCircle2, Clock, Hourglass, RefreshCw, Search, ShieldAlert, XCircle } from 'lucide-react';
import { AppShell } from '@/components/app-shell';
import { FilterField, ResultsCard, SURFACE } from '@/components/module-dashboard';
import { OvertimeReviewDialog, OvertimeStatusPill, otHours, otMins } from '@/components/overtime/overtime-parts';
import { ProtectedRoute } from '@/components/protected-route';
import { InlineTableSkeleton } from '@/components/skeletons';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/contexts/auth-context';
import { api } from '@/lib/api';
import { formatDateUK } from '@/lib/date-format';
import { canModule } from '@/lib/permissions';
import { toast, toastMutationError } from '@/lib/toast';
import type { OvertimeRequest, OvertimeRequestCounts } from '@/lib/types';
import { cn } from '@/lib/utils';

type Filter = 'pending' | 'approved' | 'rejected' | 'all' | 'payroll';

const FILTERS: { id: Filter; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'pending', label: 'Pending', icon: Hourglass },
  { id: 'approved', label: 'Approved', icon: CheckCircle2 },
  { id: 'rejected', label: 'Rejected', icon: XCircle },
  { id: 'all', label: 'All', icon: Clock },
  { id: 'payroll', label: 'Payroll review', icon: ShieldAlert },
];

function OvertimeRequestsInner() {
  const { user } = useAuth();
  const canDecide = canModule(user, 'rota', 'edit');
  const params = useSearchParams();
  const [filter, setFilter] = useState<Filter>('pending');
  const [rows, setRows] = useState<OvertimeRequest[]>([]);
  const [counts, setCounts] = useState<OvertimeRequestCounts | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [open, setOpen] = useState<OvertimeRequest | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [list, c] = await Promise.all([
        api.overtimeRequests.list({
          status: filter === 'payroll' ? undefined : filter,
          payroll_review: filter === 'payroll' ? true : undefined,
          start_date: from || undefined,
          end_date: to || undefined,
        }),
        canDecide ? api.overtimeRequests.counts() : Promise.resolve(null),
      ]);
      setRows(list);
      setCounts(c);
    } catch (e) {
      toastMutationError(e);
    } finally {
      setLoading(false);
    }
  }, [filter, from, to, canDecide]);

  useEffect(() => {
    void load();
  }, [load]);

  // Opened from a notification: /rota/overtime-requests?id=12
  const linkedId = Number(params.get('id')) || null;
  useEffect(() => {
    if (!linkedId) return;
    if (rows.some((r) => r.id === linkedId)) {
      setOpen(rows.find((r) => r.id === linkedId) ?? null);
    } else if (!loading && filter !== 'all') {
      setFilter('all');
    }
    // Only when the list for a linked id arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedId, rows]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => [r.guard_name, r.site_name, r.reason, r.shift_date].join(' ').toLowerCase().includes(q));
  }, [rows, search]);

  const decided = (r: OvertimeRequest) => {
    setOpen(null);
    setRows((list) => list.map((x) => (x.id === r.id ? r : x)));
    void load();
  };

  const markReviewed = async (r: OvertimeRequest) => {
    try {
      await api.overtimeRequests.payrollReviewed(r.id);
      toast.success('Marked as reviewed by payroll');
      void load();
    } catch (e) {
      toastMutationError(e);
    }
  };

  const countFor = (f: Filter) =>
    !counts ? null : f === 'payroll' ? counts.payroll_review : f === 'all' ? null : counts[f];

  return (
    <ProtectedRoute>
      <AppShell>
        <div className="mx-auto w-full space-y-3 px-4 py-5 sm:space-y-4 sm:px-6 lg:px-8 xl:px-10">
          <header className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <Button variant="ghost" size="sm" className="-ml-2 mb-1" asChild>
                <Link href="/rota">
                  <ArrowLeft className="size-4" /> Rotas &amp; Shifts
                </Link>
              </Button>
              <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
                <Clock aria-hidden className="size-6 shrink-0 text-primary" />
                Overtime Requests
              </h1>
              <p className="mt-0.5 text-sm text-muted-foreground">
                Extra time staff have worked, waiting for approval. Approved overtime updates the rota and payable hours.
              </p>
            </div>
            <Button variant="outline" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={loading ? 'animate-spin' : undefined} />
              Refresh
            </Button>
          </header>

          <div role="tablist" aria-label="Status" className="flex flex-wrap gap-2">
            {FILTERS.map((f) => {
              const n = countFor(f.id);
              const Icon = f.icon;
              return (
                <button
                  key={f.id}
                  role="tab"
                  type="button"
                  aria-selected={filter === f.id}
                  onClick={() => setFilter(f.id)}
                  className={cn(
                    'inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors',
                    filter === f.id
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-background hover:bg-muted'
                  )}
                >
                  <Icon className="size-4" />
                  {f.label}
                  {n ? (
                    <span
                      className={cn(
                        'rounded-full px-1.5 text-xs tabular-nums',
                        filter === f.id ? 'bg-white/25' : f.id === 'pending' ? 'bg-warning-soft text-warning' : 'bg-muted'
                      )}
                    >
                      {n}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          <Card className={SURFACE}>
            <CardContent className="flex flex-wrap items-end gap-3 p-4 sm:p-5">
              <FilterField label="Search" className="min-w-[220px] flex-1">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Staff, site, reason…"
                    className="pl-8"
                  />
                </div>
              </FilterField>
              <FilterField label="Shift from">
                <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </FilterField>
              <FilterField label="Shift to">
                <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              </FilterField>
            </CardContent>
          </Card>

          <ResultsCard title="Overtime requests" count={shown.length}>
            {loading && !rows.length ? (
              <InlineTableSkeleton />
            ) : !shown.length ? (
              <p className="px-5 py-10 text-center text-sm text-muted-foreground">
                {filter === 'pending' ? 'No overtime waiting for approval.' : 'No overtime requests here.'}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Staff</TableHead>
                      <TableHead>Site / shift date</TableHead>
                      <TableHead>Scheduled</TableHead>
                      <TableHead>Finished</TableHead>
                      <TableHead>Overtime</TableHead>
                      <TableHead>Hours</TableHead>
                      <TableHead>Reason</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {shown.map((r) => {
                      const approved = r.status === 'approved';
                      const minutes = approved ? r.approved_minutes ?? 0 : r.requested_minutes;
                      return (
                        <TableRow key={r.id} className="cursor-pointer" onClick={() => setOpen(r)}>
                          <TableCell className="font-medium">{r.guard_name}</TableCell>
                          <TableCell>
                            <span className="block font-medium uppercase">{r.site_name || '—'}</span>
                            <span className="text-xs text-muted-foreground">{formatDateUK(r.shift_date)}</span>
                          </TableCell>
                          <TableCell className="whitespace-nowrap tabular-nums">
                            {r.shift_start} – {r.scheduled_end}
                          </TableCell>
                          <TableCell className="whitespace-nowrap tabular-nums">
                            {approved && r.approved_end !== r.requested_end ? (
                              <>
                                <span className="text-muted-foreground line-through">{r.requested_end}</span>{' '}
                                {r.approved_end}
                              </>
                            ) : (
                              r.requested_end
                            )}
                            {r.clock_out ? (
                              <span className="block text-xs text-muted-foreground">Clock out {r.clock_out}</span>
                            ) : null}
                          </TableCell>
                          <TableCell
                            className={cn(
                              'whitespace-nowrap font-semibold tabular-nums',
                              approved ? 'text-success' : r.status === 'pending' ? 'text-primary' : 'text-muted-foreground'
                            )}
                          >
                            +{otMins(minutes)}
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-xs tabular-nums">
                            {otHours(r.original_hours)} → <span className="font-semibold">{otHours(r.revised_hours)}</span>
                          </TableCell>
                          <TableCell className="max-w-[260px]">
                            <span className="line-clamp-2 text-sm" title={r.reason}>
                              {r.reason}
                            </span>
                          </TableCell>
                          <TableCell>
                            <OvertimeStatusPill r={r} />
                          </TableCell>
                          <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                            {r.status === 'pending' && canDecide ? (
                              <Button size="sm" onClick={() => setOpen(r)}>
                                Review
                              </Button>
                            ) : r.payroll_review && canDecide ? (
                              <Button size="sm" variant="outline" onClick={() => void markReviewed(r)}>
                                Mark reviewed
                              </Button>
                            ) : (
                              <Button size="sm" variant="ghost" onClick={() => setOpen(r)}>
                                View
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </ResultsCard>
          <p className="text-xs text-muted-foreground">
            Approving moves the shift&apos;s end on the rota and pays the approved time. Scheduled times and clock records are
            kept. Client billing is approved separately on each request. Rejected time goes to payroll review, since rejection
            cannot override legal wage obligations.
          </p>
        </div>
        <OvertimeReviewDialog
          request={open}
          open={!!open}
          onOpenChange={(v) => !v && setOpen(null)}
          canDecide={canDecide}
          onDone={decided}
        />
      </AppShell>
    </ProtectedRoute>
  );
}

export default function OvertimeRequestsPage() {
  return (
    <Suspense fallback={null}>
      <OvertimeRequestsInner />
    </Suspense>
  );
}
