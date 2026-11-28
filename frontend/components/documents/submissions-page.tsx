'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DashboardHeader, Pill } from '@/components/module-dashboard';
import { CentreNav } from '@/components/documents/centre-nav';
import { SubmissionReviewDialog } from '@/components/documents/submission-review-dialog';
import {
  CATEGORY_META,
  DOC_TYPE_META,
  SUBMISSION_STATUS_META,
  documentCentre,
  errMsg,
  saveBlob,
  type CentreSubmission,
} from '@/lib/document-centre';
import { formatDateTimeUK } from '@/lib/date-format';
import { toast } from '@/lib/toast';
import { FileDown, RefreshCw, Search } from 'lucide-react';
import { cn } from '@/lib/utils';

/** All submissions, or (approvals=true) only those waiting for a manager. */
export function SubmissionsPage({ approvals = false }: { approvals?: boolean }) {
  const [rows, setRows] = useState<CentreSubmission[]>([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState(approvals ? 'submitted' : '');
  const [q, setQ] = useState('');
  const [openId, setOpenId] = useState<number | null>(null);

  const fetchRows = useCallback(
    () =>
      documentCentre
        .submissions({ status: status || undefined })
        .then(setRows)
        .catch((e) => toast.error(errMsg(e, 'Could not load submissions')))
        .finally(() => setLoading(false)),
    [status]
  );
  const load = () => {
    setLoading(true);
    void fetchRows();
  };
  useEffect(() => {
    void fetchRows();
  }, [fetchRows]);

  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return rows;
    return rows.filter((r) => `${r.document_title} ${r.user_name} ${r.user_email}`.toLowerCase().includes(t));
  }, [rows, q]);

  const pdf = async (r: CentreSubmission) => {
    try {
      saveBlob(await documentCentre.submissionPdf(r.id), `${r.document_title || 'record'} - ${r.user_name || r.user_id}.pdf`);
    } catch (e) {
      toast.error(errMsg(e, 'Download failed'));
    }
  };

  return (
    <ProtectedRoute>
      <AppShell>
        <div className="mx-auto w-full space-y-6 px-4 py-8 sm:px-6 lg:px-8 xl:px-10">
          <DashboardHeader
            title={approvals ? 'Pending approvals' : 'Submissions & signatures'}
            description={
              approvals
                ? 'Signed documents and completed forms waiting for a manager to approve, countersign or return.'
                : 'Every completed form, acknowledgement and signature, with the signed record as a PDF.'
            }
            actions={
              <Button variant="outline" onClick={load} disabled={loading}>
                <RefreshCw className={cn('mr-1.5 size-4', loading && 'animate-spin')} /> Refresh
              </Button>
            }
          />
          <CentreNav />
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
              <Input className="pl-8" placeholder="Search by document or person…" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            {!approvals ? (
              <Select value={status || 'all'} onValueChange={(v) => setStatus(v === 'all' ? '' : v)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All statuses</SelectItem>
                  {(['draft', 'submitted', 'returned', 'signed', 'completed', 'acknowledged', 'approved'] as const).map((s) => (
                    <SelectItem key={s} value={s}>
                      {SUBMISSION_STATUS_META[s].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
          </div>
          <div className="overflow-hidden rounded-xl border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Document</TableHead>
                  <TableHead>Person</TableHead>
                  <TableHead className="hidden md:table-cell">Type</TableHead>
                  <TableHead className="hidden md:table-cell">Submitted</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading && !rows.length ? (
                  <TableRow>
                    <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                      Loading…
                    </TableCell>
                  </TableRow>
                ) : filtered.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                      {approvals ? 'Nothing waiting for approval.' : 'No submissions yet.'}
                    </TableCell>
                  </TableRow>
                ) : (
                  filtered.map((r) => {
                    const st = SUBMISSION_STATUS_META[r.status];
                    return (
                      <TableRow key={r.id} className="cursor-pointer" onClick={() => setOpenId(r.id)}>
                        <TableCell>
                          <p className="font-medium">{r.document_title}</p>
                          <p className="text-xs text-muted-foreground">
                            {r.category ? CATEGORY_META[r.category].label : ''} · v{r.document_version}
                          </p>
                        </TableCell>
                        <TableCell>
                          <p>{r.user_name}</p>
                          <p className="text-xs text-muted-foreground">{r.user_email}</p>
                        </TableCell>
                        <TableCell className="hidden md:table-cell">{r.doc_type ? DOC_TYPE_META[r.doc_type].short : '—'}</TableCell>
                        <TableCell className="hidden text-sm md:table-cell">{formatDateTimeUK(r.submitted_at) || '—'}</TableCell>
                        <TableCell>
                          <Pill tone={st.tone}>{st.label}</Pill>
                        </TableCell>
                        <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                          <Button size="sm" variant={r.status === 'submitted' ? 'default' : 'outline'} onClick={() => setOpenId(r.id)}>
                            {r.status === 'submitted' ? 'Review' : 'Open'}
                          </Button>
                          {r.status !== 'draft' ? (
                            <Button size="icon" variant="ghost" onClick={() => pdf(r)} aria-label="Download PDF">
                              <FileDown className="size-4" />
                            </Button>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>
        </div>
        <SubmissionReviewDialog submissionId={openId} open={openId !== null} onOpenChange={(o) => !o && setOpenId(null)} onChanged={load} />
      </AppShell>
    </ProtectedRoute>
  );
}
