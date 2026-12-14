'use client';
import { InlineTableSkeleton } from '@/components/skeletons';

import { Fragment, useCallback, useEffect, useState } from 'react';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/contexts/auth-context';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api';
import type { ErrorLogItem } from '@/lib/types';
import { SortableHead, TablePaginationBar } from '@/components/table-controls';
import { DEFAULT_TABLE_PAGE_SIZE, useTableList, useTableSort } from '@/lib/use-table-list';
import { downloadCsv } from '@/lib/csv';
import { toast } from '@/lib/toast';

const SEVERITIES = ['error', 'critical', 'low', 'medium', 'high'];
const SOURCES = ['api', 'frontend'];
const STATUSES = ['open', 'resolved', 'ignored'];

export default function AdminErrorsPage() {
  const { user } = useAuth();
  const [rows, setRows] = useState<ErrorLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [severity, setSeverity] = useState('all');
  const [status, setStatus] = useState('open');
  const [source, setSource] = useState('all');
  const [expanded, setExpanded] = useState<number | null>(null);
  const { sortKey, sortDir, toggleSort } = useTableSort();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_TABLE_PAGE_SIZE);

  const load = useCallback(() => {
    setLoading(true);
    api.admin
      .errors({
        ...(severity !== 'all' ? { severity } : {}),
        ...(status !== 'all' ? { status } : {}),
        ...(source !== 'all' ? { source } : {}),
      })
      .then(setRows)
      .catch(() => toast.error('Failed to load errors'))
      .finally(() => setLoading(false));
  }, [severity, status, source]);

  useEffect(() => {
    if (!user) return;
    load();
  }, [user, load]);

  const resolve = async (id: number) => {
    try {
      await api.admin.resolveError(id);
      toast.success('Error resolved');
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Resolve failed');
    }
  };

  const getSearchText = useCallback(
    (e: ErrorLogItem) =>
      [
        e.message,
        e.source,
        e.module,
        e.severity,
        e.status,
        e.error_code,
        e.path,
        e.reference,
        String(e.company_id ?? ''),
        ...(e.companies ?? []).map((c) => `${c.id} ${c.name ?? ''}`),
        ...(e.meta?.references ?? []),
        e.meta?.last_user_email ?? '',
      ]
        .filter(Boolean)
        .join(' '),
    []
  );
  const getSortValue = useCallback((e: ErrorLogItem, key: string) => {
    switch (key) {
      case 'severity':
        return e.severity || '';
      case 'status':
        return e.status || '';
      case 'count':
        return e.occurrence_count ?? 0;
      case 'seen':
        return e.last_seen_at || '';
      default:
        return e.message || '';
    }
  }, []);

  const { pageRows, total, pageCount, safePage, rangeStart, rangeEnd } = useTableList(
    rows,
    search,
    sortKey,
    sortDir,
    page,
    pageSize,
    getSearchText,
    getSortValue
  );

  return (
    <ProtectedRoute>
      <AppShell>
        <div className="mx-auto w-full px-4 sm:px-6 lg:px-8 xl:px-10 py-8">
          <div className="flex flex-wrap justify-between items-start gap-3 mb-2">
            <div>
              <h1 className="text-3xl font-bold">Error logs</h1>
              <p className="text-sm text-muted-foreground mt-1">
                Every unexpected error tenants hit, grouped by cause. Users see a friendly message with a
                reference — search for it here to find the exact error, tenant and stack trace.
              </p>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={load}>Refresh</Button>
              <Button
                variant="outline"
                size="sm"
                disabled={rows.length === 0}
                onClick={() =>
                  downloadCsv(
                    'error-logs.csv',
                    ['Last seen', 'Severity', 'Status', 'Source', 'Tenants', 'Last user', 'Module', 'Message', 'Path', 'Count'],
                    rows.map((e) => [
                      e.last_seen_at,
                      e.severity,
                      e.status,
                      e.source,
                      (e.companies ?? []).map((c) => c.name || `#${c.id}`).join('; '),
                      e.meta?.last_user_email ?? '',
                      e.module,
                      e.message,
                      e.path,
                      e.occurrence_count,
                    ])
                  )
                }
              >
                Export CSV
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap gap-3 mb-4">
            <Input placeholder="Search message, tenant, user or reference..." value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-md" />
            <Select value={severity} onValueChange={setSeverity}>
              <SelectTrigger className="w-36 capitalize"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All severity</SelectItem>
                {SEVERITIES.map((s) => (
                  <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={source} onValueChange={setSource}>
              <SelectTrigger className="w-36 capitalize"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All sources</SelectItem>
                {SOURCES.map((s) => (
                  <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger className="w-36 capitalize"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All status</SelectItem>
                {STATUSES.map((s) => (
                  <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Card>
            <CardHeader><CardTitle>Errors</CardTitle></CardHeader>
            <CardContent>
              {loading ? (
                <InlineTableSkeleton />
              ) : total === 0 ? (
                <div className="text-center py-8 text-muted-foreground">No errors.</div>
              ) : (
                <>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <SortableHead label="Severity" colKey="severity" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Message" colKey="message" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Status" colKey="status" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Count" colKey="count" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Last seen" colKey="seen" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <TableCell />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {pageRows.map((e) => (
                        <Fragment key={e.id}>
                        <TableRow>
                          <TableCell className="capitalize font-medium">{e.severity ?? '—'}</TableCell>
                          <TableCell>
                            <p className="font-medium line-clamp-2 max-w-md">{e.message}</p>
                            <p className="text-xs text-muted-foreground">
                              {[e.source, e.method, e.path].filter(Boolean).join(' · ') || '—'}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              Tenant{(e.companies?.length ?? 0) > 1 ? 's' : ''}:{' '}
                              {e.companies && e.companies.length > 0
                                ? e.companies.map((c) => c.name || `#${c.id}`).join(', ')
                                : e.company_id != null
                                  ? e.company_name || `#${e.company_id}`
                                  : 'unknown / not signed in'}
                              {e.meta?.last_user_email ? ` · last user: ${e.meta.last_user_email}` : ''}
                              {e.reference ? ` · ref ${e.reference}` : ''}
                            </p>
                          </TableCell>
                          <TableCell className="capitalize">{e.status ?? '—'}</TableCell>
                          <TableCell>{e.occurrence_count ?? 1}</TableCell>
                          <TableCell>{e.last_seen_at ? new Date(e.last_seen_at).toLocaleString() : '—'}</TableCell>
                          <TableCell className="whitespace-nowrap space-x-2">
                            <Button size="sm" variant="ghost" onClick={() => setExpanded(expanded === e.id ? null : e.id)}>
                              {expanded === e.id ? 'Hide' : 'Details'}
                            </Button>
                            {e.status === 'open' && (
                              <Button size="sm" variant="outline" onClick={() => resolve(e.id)}>Resolve</Button>
                            )}
                          </TableCell>
                        </TableRow>
                        {expanded === e.id && (
                          <TableRow>
                            <TableCell colSpan={6} className="bg-muted/40">
                              <div className="space-y-2 text-xs">
                                <p className="whitespace-pre-wrap break-words font-medium">{e.message}</p>
                                <p className="text-muted-foreground">
                                  First seen {e.first_seen_at ? new Date(e.first_seen_at).toLocaleString() : '—'}
                                  {e.error_code ? ` · code ${e.error_code}` : ''}
                                  {e.meta?.exception ? ` · ${e.meta.exception}` : ''}
                                  {e.meta?.status_code ? ` · HTTP ${e.meta.status_code}` : ''}
                                  {e.meta?.query ? ` · ?${e.meta.query}` : ''}
                                </p>
                                {(e.meta?.references?.length ?? 0) > 0 && (
                                  <p className="text-muted-foreground">References: {e.meta?.references?.join(', ')}</p>
                                )}
                                {e.meta?.user_agent && <p className="text-muted-foreground">Browser: {e.meta.user_agent}</p>}
                                {e.stack_trace && (
                                  <pre className="max-h-96 overflow-auto rounded bg-background p-3 font-mono text-[11px] leading-snug whitespace-pre-wrap break-all">
                                    {e.stack_trace}
                                  </pre>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        )}
                        </Fragment>
                      ))}
                    </TableBody>
                  </Table>
                  <TablePaginationBar safePage={safePage} pageCount={pageCount} total={total} pageSize={pageSize} rangeStart={rangeStart} rangeEnd={rangeEnd} onPageChange={setPage} onPageSizeChange={(n) => { setPageSize(n); setPage(1); }} />
                </>
              )}
            </CardContent>
          </Card>
        </div>
      </AppShell>
    </ProtectedRoute>
  );
}
