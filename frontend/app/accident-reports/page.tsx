'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { ModuleGuard } from '@/components/module-guard';
import { ModulePage } from '@/components/module-layout';
import {
  DashboardHeader,
  FilterBar,
  FilterField,
  Pill,
  QuickLinks,
  ResultsCard,
  ShowingCount,
  StatCards,
  type StatCardSpec,
} from '@/components/module-dashboard';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { api } from '@/lib/api';
import { BulkActionBar, BulkDeleteButton, RowCheckbox, SelectAllCheckbox, useBulkSelection } from '@/components/bulk-select';
import type { AccidentReport, Site } from '@/lib/types';
import { ClipboardCheck, Download, Plus, Printer, Trash2, Pencil, Search, AlertTriangle, FileText } from 'lucide-react';
import { toast } from '@/lib/toast';
import { SignaturePad } from '@/components/signature-pad';
import { useAuth } from '@/contexts/auth-context';
import { canModule } from '@/lib/permissions';
import { localDateKey } from '@/lib/date-format';
import { openAuthFile } from '@/lib/use-auth-blob-url';

/** Draft → submitted for the manager (still editable) → reviewed by the manager (locked) → closed. */
const STATUS_OPTIONS = [
  { value: 'open', label: 'Draft' },
  { value: 'reported', label: 'Pending (Awaiting)' },
  { value: 'reviewed', label: 'Reviewed' },
  { value: 'closed', label: 'Closed' },
] as const;
const STATUS_LABELS: Record<string, string> = Object.fromEntries(STATUS_OPTIONS.map((s) => [s.value, s.label]));
STATUS_LABELS.under_review = 'Pending (Awaiting)';
STATUS_LABELS.submitted = 'Pending (Awaiting)';

/** Legacy `under_review` / `submitted` rows are the same stage as `reported`. */
const normStatus = (status: string) => {
  const s = (status || 'open').toLowerCase();
  return s === 'under_review' || s === 'submitted' ? 'reported' : s;
};

const SERVICES = [
  { key: 'police', label: 'Police' },
  { key: 'fire', label: 'Fire Service' },
  { key: 'ambulance', label: 'Ambulance' },
] as const;

type FormState = Record<string, string | boolean>;

const EMPTY: FormState = {
  report_date: '',
  supervisor_name: '',
  site_id: '',
  sia_number: '',
  accident_type: '',
  accident_time: '',
  accident_location: '',
  persons_involved: '',
  comments: '',
  police_informed: false,
  police_time_informed: '',
  police_time_attended: '',
  police_time_left: '',
  fire_informed: false,
  fire_time_informed: '',
  fire_time_attended: '',
  fire_time_left: '',
  ambulance_informed: false,
  action_taken: '',
  signature_data: '',
  ambulance_time_informed: '',
  ambulance_time_attended: '',
  ambulance_time_left: '',
};

function statusTone(status: string): 'muted' | 'warning' | 'positive' | 'info' {
  const s = normStatus(status);
  if (s === 'closed' || s === 'reviewed') return 'positive';
  if (s === 'reported') return 'warning';
  return 'muted';
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function AccidentReportsPage() {
  const { user } = useAuth();
  const canCreate = canModule(user, 'accident_reports', 'create');
  const canEdit = canModule(user, 'accident_reports', 'edit');
  const canDelete = canModule(user, 'accident_reports', 'delete');
  const canPdf = canModule(user, 'accident_reports', 'pdf_download');
  const canBlank = canModule(user, 'accident_reports', 'blank_form');
  /** The author — or someone with edit access — may change a report until it is reviewed. */
  const canEditRow = (r: AccidentReport) =>
    !['reviewed', 'closed'].includes(normStatus(r.status)) &&
    (canEdit || (canCreate && r.created_by_user_id === user?.id));
  const canReviewRow = (r: AccidentReport) => normStatus(r.status) === 'reported' && canEdit;

  const [rows, setRows] = useState<AccidentReport[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [loading, setLoading] = useState(true);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [q, setQ] = useState('');

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<AccidentReport | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [statusBusyId, setStatusBusyId] = useState<number | null>(null);
  /** Stage two: the manager's Checked By + signature (the rest of the report is read-only). */
  const [reviewing, setReviewing] = useState(false);
  const [review, setReview] = useState({ checked_by: '', reviewer_signature_data: '' });

  const load = useCallback(() => {
    setLoading(true);
    api.accidentReports
      .list({
        start_date: from || undefined,
        end_date: to || undefined,
        status: statusFilter === 'all' ? undefined : statusFilter,
      })
      .then(setRows)
      .catch((err: unknown) => {
        setRows([]);
        const msg = err instanceof Error ? err.message : 'Could not load accident reports';
        toast.error(msg);
      })
      .finally(() => setLoading(false));
  }, [from, to, statusFilter]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { api.sites.list().then(setSites).catch(() => {}); }, []);

  const set = (key: string, value: string | boolean) => setForm((f) => ({ ...f, [key]: value }));

  const openNew = () => {
    setEditing(null);
    setReviewing(false);
    setForm({ ...EMPTY, report_date: localDateKey() });
    setOpen(true);
  };

  /** edit = author editing a draft / pending report; review = manager's stage; view = locked. */
  const modeFor = (r: AccidentReport | null): 'edit' | 'review' | 'view' => {
    if (!r) return 'edit';
    if (reviewing && canReviewRow(r)) return 'review';
    return canEditRow(r) ? 'edit' : 'view';
  };

  const openEdit = (r: AccidentReport, intent: 'edit' | 'review' = 'edit') => {
    setEditing(r);
    setReviewing(intent === 'review' && canReviewRow(r));
    setReview({ checked_by: '', reviewer_signature_data: '' });
    const next: FormState = { ...EMPTY };
    Object.keys(EMPTY).forEach((k) => {
      const v = (r as unknown as Record<string, unknown>)[k];
      next[k] = typeof v === 'boolean' ? v : v == null ? '' : String(v);
    });
    next.site_id = r.site_id ? String(r.site_id) : '';
    setForm(next);
    setOpen(true);
  };

  /**
   * Stage one. Save as a draft (`submit` false: date, supervisor and site only) or submit it
   * for the manager (`submit` true: also the action taken, informed times and the staff
   * signature). Checked By and the reviewer's signature are never sent from here.
   */
  const save = async (submit: boolean) => {
    if (saving) return;
    if (!form.report_date || !String(form.supervisor_name).trim()) {
      toast.error('Date and supervisor name are required');
      return;
    }
    if (!form.site_id) {
      toast.error('Site is required.');
      return;
    }
    // A report already with the manager must stay complete when it is edited.
    const strict = submit || (editing ? normStatus(editing.status) === 'reported' : false);
    if (strict) {
      const informedTimeMissing = SERVICES.some((svc) => {
        const on = Boolean(form[`${svc.key}_informed`]);
        const t = String(form[`${svc.key}_time_informed`] || '').trim();
        return on && !t;
      });
      const missing = [
        !String(form.action_taken || '').trim() && 'Action taken is required.',
        informedTimeMissing &&
          'A time is required for every emergency service marked as informed.',
        !form.signature_data && 'Staff digital signature is required.',
      ].filter(Boolean) as string[];
      if (missing.length) {
        toast.error(missing.join(' '));
        return;
      }
    }
    setSaving(true);
    const payload: Record<string, unknown> = {};
    Object.entries(form).forEach(([k, v]) => {
      if (typeof v === 'boolean') payload[k] = v;
      else if (k === 'site_id') payload[k] = v ? parseInt(v, 10) : null;
      else payload[k] = v === '' ? null : v;
    });
    try {
      if (editing) {
        const submitting = submit && normStatus(editing.status) === 'open';
        await api.accidentReports.update(editing.id, { ...payload, ...(submitting ? { submit: true } : {}) });
        toast.success(submitting ? 'Submitted for the manager' : 'Report updated');
      } else {
        await api.accidentReports.create({ ...payload, submit });
        toast.success(
          submit
            ? 'Submitted for the manager. You can still edit it until the manager signs it off.'
            : 'Draft saved',
        );
      }
      setOpen(false);
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save the report');
    } finally {
      setSaving(false);
    }
  };

  /** Stage two: Checked By + reviewer signature, then lock the report. */
  const submitReview = () => {
    if (saving || !editing) return;
    const problems = [
      !review.checked_by.trim() && 'Checked By (name & designation) is required.',
      !review.reviewer_signature_data && "Reviewer's digital signature is required.",
    ].filter(Boolean) as string[];
    if (problems.length) {
      toast.warning(problems.join(' '));
      return;
    }
    const id = editing.id;
    toast.confirm(
      'Submit the final report?',
      async () => {
        setSaving(true);
        try {
          await api.accidentReports.review(id, {
            checked_by: review.checked_by.trim(),
            reviewer_signature_data: review.reviewer_signature_data,
          });
          toast.success('Final report submitted');
          setOpen(false);
          load();
        } catch (e) {
          toast.error(e instanceof Error ? e.message : 'Could not submit the final report');
        } finally {
          setSaving(false);
        }
      },
      {
        label: 'Submit final report',
        description: 'It will be signed off with your name and signature, locked, and can no longer be edited.',
      },
    );
  };

  const changeStatus = async (r: AccidentReport, next: string) => {
    if (!canEdit || next === normStatus(r.status)) return;
    setStatusBusyId(r.id);
    try {
      await api.accidentReports.update(r.id, { status: next });
      toast.snack(`Status set to ${STATUS_LABELS[next] ?? next}`);
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not update status');
    } finally {
      setStatusBusyId(null);
    }
  };

  const remove = (r: AccidentReport) => {
    toast.confirm(`Delete ${r.reference ?? 'this report'}?`, async () => {
      try {
        await api.accidentReports.remove(r.id);
        toast.snack('Report deleted');
        load();
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Could not delete');
      }
    }, { label: 'Delete', description: 'This cannot be undone.' });
  };

  const downloadPdf = async (r: AccidentReport) => {
    try {
      saveBlob(await api.accidentReports.pdf(r.id), `${(r.reference ?? `accident-${r.id}`).toLowerCase()}.pdf`);
    } catch {
      toast.error('Could not download the PDF');
    }
  };

  /** Open the complete branded report in a new tab for reading / printing. */
  const viewPdf = async (r: AccidentReport) => {
    try {
      const url = URL.createObjectURL(await api.accidentReports.pdf(r.id));
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      toast.error('Could not open the PDF');
    }
  };

  const downloadBlank = async () => {
    try {
      saveBlob(await api.accidentReports.blankPdf(), 'accident-report-log-blank.pdf');
    } catch {
      toast.error('Could not download the blank form');
    }
  };

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter((r) => {
      const hay = [
        r.reference,
        r.site_name,
        r.supervisor_name,
        r.accident_type,
        r.accident_location,
        r.status,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(needle);
    });
  }, [rows, q]);

  const byStatus = (k: string) => rows.filter((r) => normStatus(r.status) === k).length;

  const statCards: StatCardSpec[] = [
    { key: 'total', label: 'Reports', value: rows.length, icon: ClipboardCheck, tone: 'neutral' },
    {
      key: 'open',
      label: 'Drafts',
      value: byStatus('open'),
      icon: AlertTriangle,
      tone: 'muted',
      action: byStatus('open') ? { label: 'View', onClick: () => setStatusFilter('open') } : undefined,
    },
    {
      key: 'reported',
      label: 'Pending (Awaiting)',
      value: byStatus('reported'),
      icon: Search,
      tone: 'warning',
      action: byStatus('reported') ? { label: 'View', onClick: () => setStatusFilter('reported') } : undefined,
    },
    {
      key: 'reviewed',
      label: 'Reviewed',
      value: byStatus('reviewed'),
      icon: ClipboardCheck,
      tone: 'positive',
      action: byStatus('reviewed') ? { label: 'View', onClick: () => setStatusFilter('reviewed') } : undefined,
    },
    {
      key: 'closed',
      label: 'Closed',
      value: byStatus('closed'),
      icon: ClipboardCheck,
      tone: 'positive',
      action: byStatus('closed') ? { label: 'View', onClick: () => setStatusFilter('closed') } : undefined,
    },
    {
      key: 'services',
      label: 'Services called',
      value: rows.filter((r) => r.police_informed || r.ambulance_informed || r.fire_informed).length,
      icon: Printer,
      tone: 'danger',
      caption: 'police, ambulance or fire',
    },
  ];

  const mode = modeFor(open ? editing : null);

  const canBulk = canDelete;
  const bulkAllIds = useMemo(() => filtered.map((r) => r.id), [filtered]);
  const bulkPageIds = useMemo(() => filtered.map((r) => r.id), [filtered]);
  const selection = useBulkSelection(bulkAllIds);

  return (
    <ProtectedRoute>
      <AppShell>
        <ModuleGuard moduleKey="accident_reports">
          <ModulePage>
            <DashboardHeader
              title="Accident Report Log"
              hint="X-FORM-077. Complete digitally, or print a blank for paper sites and key it in afterwards."
              description="Corporate accident report log for injuries, near misses, and emergency services attendance — suitable for client submission and record-keeping."
              actions={
                <div className="flex flex-wrap gap-2">
                  {canBlank ? (
                    <Button variant="outline" onClick={() => void downloadBlank()}>
                      <Printer className="size-4 mr-1.5" />
                      Print blank form
                    </Button>
                  ) : null}
                  {canCreate ? (
                    <Button onClick={openNew}>
                      <Plus className="size-4 mr-1.5" />
                      New report
                    </Button>
                  ) : null}
                </div>
              }
            />

            <StatCards cards={statCards} />

            <FilterBar
              onSearch={load}
              searching={loading}
              onClear={() => {
                setFrom('');
                setTo('');
                setStatusFilter('all');
                setQ('');
              }}
            >
              <FilterField label="Search">
                <Input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Reference, site, supervisor…"
                />
              </FilterField>
              <FilterField label="From">
                <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </FilterField>
              <FilterField label="To">
                <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              </FilterField>
              <FilterField label="Status">
                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All statuses</SelectItem>
                    {STATUS_OPTIONS.map((s) => (
                      <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FilterField>
            </FilterBar>

            <ResultsCard title="Accident reports" count={loading ? undefined : filtered.length}>
              <div className="p-4">
                {canBulk ? (
                  <BulkActionBar selection={selection} noun="report" allIds={bulkAllIds}>
                    <BulkDeleteButton
                      selection={selection}
                      noun="report"
                      deleteOne={(id) => api.accidentReports.remove(id)}
                      onDone={() => { load(); }}
                      description="Any the server won’t allow are skipped and listed afterwards. This cannot be undone."
                    />
                  </BulkActionBar>
                ) : null}
                <div className="overflow-x-auto rounded-md border bg-card">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-muted/40">
                        {canBulk ? (
                          <TableHead className="w-8">
                            <SelectAllCheckbox selection={selection} ids={bulkPageIds} />
                          </TableHead>
                        ) : null}
                        <TableHead>Reference</TableHead>
                        <TableHead>Date</TableHead>
                        <TableHead>Site</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead>Supervisor</TableHead>
                        <TableHead>Services</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filtered.length === 0 && !loading ? (
                        <TableRow>
                          <TableCell colSpan={canBulk ? 9 : 8} className="text-center text-muted-foreground py-10">
                            No accident reports match these filters.
                          </TableCell>
                        </TableRow>
                      ) : null}
                      {filtered.map((r) => {
                        const called = [
                          r.police_informed
                            ? r.police_time_informed
                              ? `Police ${r.police_time_informed}`
                              : 'Police'
                            : null,
                          r.fire_informed
                            ? r.fire_time_informed
                              ? `Fire ${r.fire_time_informed}`
                              : 'Fire'
                            : null,
                          r.ambulance_informed
                            ? r.ambulance_time_informed
                              ? `Ambulance ${r.ambulance_time_informed}`
                              : 'Ambulance'
                            : null,
                        ].filter(Boolean);
                        return (
                          <TableRow key={r.id} className="align-middle" onRowClick={() => openEdit(r)}>
                            {canBulk ? (
                              <TableCell className="w-8">
                                <RowCheckbox selection={selection} id={r.id} label={`Select ${r.reference ?? r.id}`} />
                              </TableCell>
                            ) : null}
                            <TableCell className="font-mono text-xs font-medium">{r.reference ?? '—'}</TableCell>
                            <TableCell className="whitespace-nowrap tabular-nums text-sm">{r.report_date}</TableCell>
                            <TableCell className="max-w-[10rem] truncate">{r.site_name ?? '—'}</TableCell>
                            <TableCell className="max-w-[12rem] truncate">{r.accident_type ?? '—'}</TableCell>
                            <TableCell className="max-w-[10rem] truncate">{r.supervisor_name}</TableCell>
                            <TableCell>
                              {called.length ? (
                                <div className="flex flex-wrap gap-1">
                                  {called.map((c) => (
                                    <Pill key={String(c)} tone="danger">{c}</Pill>
                                  ))}
                                </div>
                              ) : (
                                <span className="text-xs text-muted-foreground">None</span>
                              )}
                            </TableCell>
                            <TableCell>
                              {canEdit ? (
                                <Select
                                  value={normStatus(r.status)}
                                  onValueChange={(v) => void changeStatus(r, v)}
                                  disabled={statusBusyId === r.id}
                                >
                                  <SelectTrigger className="h-8 w-[140px]">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {STATUS_OPTIONS.map((opt) => (
                                      // "Reviewed" is only reachable through the manager's review step.
                                      <SelectItem
                                        key={opt.value}
                                        value={opt.value}
                                        disabled={opt.value === 'reviewed' && normStatus(r.status) !== 'reviewed'}
                                      >
                                        {opt.label}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              ) : (
                                <Pill dot tone={statusTone(r.status)}>
                                  {STATUS_LABELS[r.status] ?? r.status}
                                </Pill>
                              )}
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center justify-end gap-1">
                                {canPdf ? (
                                  <>
                                    <Button variant="ghost" size="sm" onClick={() => void viewPdf(r)} title="View report">
                                      <FileText className="size-4" />
                                    </Button>
                                    <Button variant="ghost" size="sm" onClick={() => void downloadPdf(r)} title="Download PDF">
                                      <Download className="size-4" />
                                    </Button>
                                  </>
                                ) : null}
                                {canReviewRow(r) ? (
                                  <Button variant="ghost" size="sm" onClick={() => openEdit(r, 'review')} title="Review and sign off">
                                    <ClipboardCheck className="size-4" />
                                  </Button>
                                ) : null}
                                {canEditRow(r) ? (
                                  <Button variant="ghost" size="sm" onClick={() => openEdit(r)} title="Edit report">
                                    <Pencil className="size-4" />
                                  </Button>
                                ) : null}
                                {canDelete ? (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="text-destructive hover:text-destructive hover:bg-destructive/10"
                                    onClick={() => remove(r)}
                                    title="Delete report"
                                  >
                                    <Trash2 className="size-4" />
                                  </Button>
                                ) : null}
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
                {filtered.length > 0 ? (
                  <div className="mt-3 border-t pt-3">
                    <ShowingCount rangeStart={1} rangeEnd={filtered.length} total={filtered.length} noun="reports" />
                  </div>
                ) : null}
              </div>
            </ResultsCard>

            <QuickLinks
              links={[
                {
                  key: 'incidents',
                  title: 'Incidents',
                  description: 'The wider incident log this sits alongside.',
                  icon: ClipboardCheck,
                  tone: 'warning',
                  action: { label: 'View incidents', href: '/incidents' },
                },
                {
                  key: 'occurrence',
                  title: 'Daily Occurrence',
                  description: 'The shift-by-shift log kept at each site.',
                  icon: Search,
                  tone: 'neutral',
                  action: { label: 'View daily occurrence', href: '/occurrence-sheets' },
                },
                {
                  key: 'sites',
                  title: 'Sites',
                  description: 'Where these reports were raised.',
                  icon: Printer,
                  tone: 'info',
                  action: { label: 'View sites', href: '/sites' },
                },
              ]}
            />

            <Dialog open={open} onOpenChange={setOpen}>
              <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                  <DialogTitle>{editing ? `Edit ${editing.reference ?? 'report'}` : 'Accident report log'}</DialogTitle>
                </DialogHeader>

                <fieldset disabled={mode !== 'edit'} className="min-w-0 border-0 p-0 m-0 space-y-5">
                <div className="space-y-5 py-2">
                  <div className="grid gap-4 sm:grid-cols-3">
                    <div className="space-y-1">
                      <Label>Date <span className="text-destructive">*</span></Label>
                      <Input type="date" value={String(form.report_date)} onChange={(e) => set('report_date', e.target.value)} />
                    </div>
                    <div className="space-y-1 sm:col-span-2">
                      <Label>Name (supervisor completing report) <span className="text-destructive">*</span></Label>
                      <Input value={String(form.supervisor_name)} onChange={(e) => set('supervisor_name', e.target.value)} maxLength={100} />
                    </div>
                    <div className="space-y-1">
                      <Label>SIA no</Label>
                      <Input value={String(form.sia_number)} onChange={(e) => set('sia_number', e.target.value)} maxLength={40} />
                    </div>
                    <div className="space-y-1">
                      <Label>Accident time</Label>
                      <Input type="time" value={String(form.accident_time)} onChange={(e) => set('accident_time', e.target.value)} />
                    </div>
                    <div className="space-y-1">
                      <Label>Site <span className="text-destructive">*</span></Label>
                      <SearchableSelect
                        value={String(form.site_id || '')}
                        onChange={(v) => set('site_id', v)}
                        options={sites.map((s) => ({ value: String(s.id), label: s.name }))}
                        placeholder="Select site"
                        searchPlaceholder="Search sites…"
                      />
                    </div>
                    <div className="space-y-1 sm:col-span-1">
                      <Label>Type of accident</Label>
                      <Input value={String(form.accident_type)} onChange={(e) => set('accident_type', e.target.value)} maxLength={200} />
                    </div>
                    <div className="space-y-1 sm:col-span-2">
                      <Label>Accident location</Label>
                      <Input value={String(form.accident_location)} onChange={(e) => set('accident_location', e.target.value)} maxLength={300} />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <Label>Persons involved</Label>
                    <Textarea
                      rows={4}
                      value={String(form.persons_involved)}
                      onChange={(e) => set('persons_involved', e.target.value)}
                      maxLength={5000}
                      placeholder="Names, tel no, description of all persons involved including the person that informed you (race/build/age/clothing, injuries sustained and first aid given)"
                    />
                  </div>

                  <div className="space-y-2">
                    <Label>Emergency services</Label>
                    <div className="rounded-md border divide-y bg-muted/20">
                      {SERVICES.map((svc) => {
                        const on = Boolean(form[`${svc.key}_informed`]);
                        return (
                          <div key={svc.key} className="p-3 flex flex-wrap items-end gap-3">
                            <label className="flex items-center gap-2 min-w-40 pb-2">
                              <input
                                type="checkbox"
                                className="rounded border"
                                checked={on}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  setForm((f) => {
                                    const next: FormState = { ...f, [`${svc.key}_informed`]: checked };
                                    if (checked) {
                                      const current = String(f[`${svc.key}_time_informed`] || '');
                                      if (!current) {
                                        const d = new Date();
                                        next[`${svc.key}_time_informed`] =
                                          `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
                                      }
                                    } else {
                                      next[`${svc.key}_time_informed`] = '';
                                      next[`${svc.key}_time_attended`] = '';
                                      next[`${svc.key}_time_left`] = '';
                                    }
                                    return next;
                                  });
                                }}
                              />
                              <span className="text-sm font-medium">{svc.label} informed</span>
                            </label>
                            {(['informed', 'attended', 'left'] as const).map((slot) => (
                              <div className="space-y-1" key={slot}>
                                <Label className="text-xs capitalize">
                                  {slot === 'informed'
                                    ? 'Time informed *'
                                    : slot === 'attended'
                                      ? 'Time attended'
                                      : 'Time left'}
                                </Label>
                                <Input
                                  type="time"
                                  className="w-32"
                                  disabled={!on}
                                  value={String(form[`${svc.key}_time_${slot}`])}
                                  onChange={(e) => set(`${svc.key}_time_${slot}`, e.target.value)}
                                />
                              </div>
                            ))}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <Label>Comments</Label>
                    <Textarea rows={3} value={String(form.comments)} onChange={(e) => set('comments', e.target.value)} maxLength={5000} />
                  </div>
                </div>

                
                  <div className="space-y-1">
                    <Label>Action taken <span className="text-destructive">*</span></Label>
                    <Textarea rows={3} value={String(form.action_taken || '')} onChange={(e) => set('action_taken', e.target.value)} maxLength={5000} />
                  </div>
                </fieldset>
                {editing && (editing.attachments?.length ?? 0) > 0 ? (
                  <div className="space-y-1">
                    <Label>Attachments</Label>
                    <ul className="list-disc pl-5">
                      {editing.attachments!.map((a) => (
                        <li key={a.id}>
                          {a.url ? (
                            <button
                              type="button"
                              className="text-primary underline"
                              onClick={() => void openAuthFile(a.url!).then((ok) => !ok && toast.error('Could not open attachment'))}
                            >
                              View file
                            </button>
                          ) : (
                            a.file_path
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1">
                    {mode === 'edit' ? (
                      <SignaturePad
                        label="Staff digital signature *"
                        value={String(form.signature_data || '') || null}
                        onChange={(v) => set('signature_data', v || '')}
                      />
                    ) : (
                      <div className="space-y-1">
                        <Label>Staff digital signature</Label>
                        {String(form.signature_data || '').startsWith('data:image') ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={String(form.signature_data)} alt="Staff signature" className="max-h-32 rounded-md border bg-white object-contain" />
                        ) : (
                          <p className="text-sm text-muted-foreground">Not signed</p>
                        )}
                      </div>
                    )}
                  </div>
                  {editing ? (
                    <div className="space-y-3 rounded-md border p-3 sm:col-span-2">
                      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Manager review &amp; approval
                      </p>
                      {mode === 'review' ? (
                        <>
                          <div className="space-y-1">
                            <Label>Checked By (name &amp; designation) <span className="text-destructive">*</span></Label>
                            <Input
                              value={review.checked_by}
                              maxLength={100}
                              onChange={(e) => setReview((r) => ({ ...r, checked_by: e.target.value }))}
                            />
                          </div>
                          <SignaturePad
                            label="Reviewer's digital signature *"
                            value={review.reviewer_signature_data || null}
                            onChange={(v) => setReview((r) => ({ ...r, reviewer_signature_data: v || '' }))}
                          />
                        </>
                      ) : ['reviewed', 'closed'].includes(normStatus(editing.status)) ? (
                        <div className="space-y-2 text-sm">
                          <p><span className="text-muted-foreground">Checked By:</span> {editing.checked_by || '—'}</p>
                          {editing.reviewer_signature_data?.startsWith('data:image') ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={editing.reviewer_signature_data} alt="Reviewer signature" className="max-h-32 rounded-md border bg-white object-contain" />
                          ) : null}
                          {editing.reviewed_at ? (
                            <p className="text-xs text-muted-foreground">
                              Reviewed {new Date(editing.reviewed_at).toLocaleString()}
                              {editing.reviewed_by_name ? ` by ${editing.reviewed_by_name}` : ''}. This report is locked.
                            </p>
                          ) : null}
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          Added by the manager when they review the submitted report.
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground sm:col-span-2">
                      Checked By and the reviewer&apos;s signature are added by the manager when they review the submitted report.
                    </p>
                  )}
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setOpen(false)} disabled={saving}>
                    {mode === 'view' ? 'Close' : 'Cancel'}
                  </Button>
                  {mode === 'edit' && (!editing || normStatus(editing.status) === 'open') ? (
                    <>
                      <Button variant="outline" onClick={() => void save(false)} disabled={saving}>
                        {saving ? 'Saving…' : 'Save draft'}
                      </Button>
                      <Button onClick={() => void save(true)} disabled={saving}>
                        Submit for Manager
                      </Button>
                    </>
                  ) : mode === 'edit' ? (
                    <Button onClick={() => void save(false)} disabled={saving}>
                      {saving ? 'Saving…' : 'Save changes'}
                    </Button>
                  ) : mode === 'review' ? (
                    <Button onClick={submitReview} disabled={saving}>
                      Submit final report
                    </Button>
                  ) : null}
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </ModulePage>
        </ModuleGuard>
      </AppShell>
    </ProtectedRoute>
  );
}
