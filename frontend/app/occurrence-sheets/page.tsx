'use client';

import { useCallback, useEffect, useState, useMemo } from 'react';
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
import type { OccurrenceEntry, OccurrenceSheet, Site } from '@/lib/types';
import { NotebookPen, Plus, Printer, Download, Trash2, Pencil, Search, FileText, ClipboardCheck } from 'lucide-react';
import { toast } from '@/lib/toast';
import { SignaturePad } from '@/components/signature-pad';
import { useAuth } from '@/contexts/auth-context';
import { canModule } from '@/lib/permissions';
import { localDateKey, formatDateTimeUK } from '@/lib/date-format';
import { deviceTimeZone } from '@/lib/timezone';

/** Draft → submitted for the manager (still editable) → reviewed by the manager (locked) → closed. */
const STATUS_OPTIONS = [
  { value: 'open', label: 'Draft' },
  { value: 'reported', label: 'Awaiting manager' },
  { value: 'reviewed', label: 'Reviewed' },
  { value: 'closed', label: 'Closed' },
] as const;
const STATUS_LABELS: Record<string, string> = Object.fromEntries(STATUS_OPTIONS.map((s) => [s.value, s.label]));
STATUS_LABELS.submitted = 'Awaiting manager';

const BLANK_ROW: OccurrenceEntry = {
  start_time: '', finish_time: '', occurrence: '', action_taken: '',
  informed_manager: false, informed_company: false, informed_client: false,
  informed_manager_time: '', informed_company_time: '', informed_client_time: '',
};
const STARTING_ROWS = 6;

type Party = 'manager' | 'company' | 'client';
const PARTIES: { key: Party; label: string }[] = [
  { key: 'manager', label: 'Manager' },
  { key: 'company', label: 'Company' },
  { key: 'client', label: 'Client' },
];
const partyTimeKey = (p: Party) => `informed_${p}_time` as 'informed_manager_time' | 'informed_company_time' | 'informed_client_time';
const partyFlagKey = (p: Party) => `informed_${p}` as 'informed_manager' | 'informed_company' | 'informed_client';

/** "HH:MM" on the viewer's own clock (their configured/device timezone, never a fixed zone). */
function nowHm(): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: deviceTimeZone(),
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return `${get('hour')}:${get('minute')}`;
}

function statusTone(status: string): 'muted' | 'info' | 'warning' | 'positive' {
  const s = status === 'submitted' ? 'reported' : status;
  if (s === 'closed' || s === 'reviewed') return 'positive';
  if (s === 'reported') return 'warning';
  return 'muted';
}

/** Lines that carry any content; an untouched spare row is ignored, as on the server. */
function filledLines(rows: OccurrenceEntry[]): OccurrenceEntry[] {
  return rows.filter(
    (r) =>
      !!(r.start_time || '').trim() ||
      !!(r.finish_time || '').trim() ||
      !!(r.occurrence || '').trim() ||
      !!(r.action_taken || '').trim() ||
      !!r.informed_manager ||
      !!r.informed_company ||
      !!r.informed_client,
  );
}

/** A line as the API wants it: an unticked party never carries a time. */
function apiLine(r: OccurrenceEntry, serial: number): OccurrenceEntry {
  const out: OccurrenceEntry = { ...r, serial_no: serial };
  for (const p of PARTIES) {
    const flag = partyFlagKey(p.key);
    const tk = partyTimeKey(p.key);
    out[tk] = r[flag] ? (r[tk] || '').trim() || null : null;
  }
  return out;
}

/** The lines reduced to what the sheet says, so two sets can be compared for changes. */
function lineKey(rows: OccurrenceEntry[]): string {
  return JSON.stringify(
    filledLines(rows).map((r) => [
      (r.start_time || '').trim(),
      (r.finish_time || '').trim(),
      (r.occurrence || '').trim(),
      (r.action_taken || '').trim(),
      !!r.informed_manager,
      !!r.informed_company,
      !!r.informed_client,
      r.informed_manager ? (r.informed_manager_time || '').trim() : '',
      r.informed_company ? (r.informed_company_time || '').trim() : '',
      r.informed_client ? (r.informed_client_time || '').trim() : '',
    ]),
  );
}

/** Mirrors `missing_occurrence_submission_fields` in the API. */
function submissionProblems(lines: OccurrenceEntry[], staffSignature: string): string[] {
  const out: string[] = [];
  if (lines.length === 0) out.push('Add at least one occurrence entry.');
  if (lines.some((l) => !(l.occurrence || '').trim())) out.push('Occurrence is required for every entry.');
  if (lines.some((l) => !(l.action_taken || '').trim())) out.push('Action taken is required for every occurrence entry.');
  if (lines.some((l) => PARTIES.some((p) => l[partyFlagKey(p.key)] && !(l[partyTimeKey(p.key)] || '').trim()))) {
    out.push('Enter the time for every party marked as informed.');
  }
  if (!staffSignature) out.push('Staff digital signature is required.');
  return out;
}

/** A saved signature, shown read-only. */
function SignatureImage({ src, label }: { src?: string | null; label: string }) {
  return (
    <div className="space-y-1">
      <Label>{label}</Label>
      <div className="flex h-28 items-center justify-center overflow-hidden rounded-md border bg-white">
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt={label} className="h-full w-full object-contain" />
        ) : (
          <span className="text-xs text-muted-foreground">No signature</span>
        )}
      </div>
    </div>
  );
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function OccurrenceSheetsPage() {
  const { user } = useAuth();
  const canCreate = canModule(user, 'occurrence_sheets', 'create');
  const canEdit = canModule(user, 'occurrence_sheets', 'edit');
  const canDelete = canModule(user, 'occurrence_sheets', 'delete');
  const canPdf = canModule(user, 'occurrence_sheets', 'pdf_download');
  const canBlank = canModule(user, 'occurrence_sheets', 'blank_form');
  const isStaffRole = /(^|_)(staff|guard|officer)(_|$)/.test((user?.role || '').toLowerCase());
  // There is no separate manager role: the manager's name and signature are added from a
  // Staff account, so reviewing needs the same access as editing (the API enforces the rest).
  const canReview = canEdit;

  const [rows, setRows] = useState<OccurrenceSheet[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [loading, setLoading] = useState(true);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<OccurrenceSheet | null>(null);
  const [header, setHeader] = useState({
    sheet_date: '', site_id: '', officer_names: '', shift_start: '', shift_end: '', signature_data: '',
  });
  const [review, setReview] = useState({ checked_by: '', reviewer_signature_data: '' });
  const [entries, setEntries] = useState<OccurrenceEntry[]>([]);
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [statusBusyId, setStatusBusyId] = useState<number | null>(null);
  /** How the dialog was opened: review = Awaiting Manager (content locked). */
  const [openIntent, setOpenIntent] = useState<'edit' | 'review'>('edit');

  const editingStatus = editing ? (editing.status === 'submitted' ? 'reported' : editing.status) : 'open';
  // Submitting for the manager does not lock a report: whoever filed it keeps editing until
  // the manager has signed it off. A Staff account cannot edit someone else's report.
  const isAuthor = !editing || !isStaffRole || editing.created_by_user_id === user?.id;
  // Awaiting Manager always opens read-only; All keeps author edits until the manager signs.
  const mode: 'edit' | 'view' =
    !editing
      ? 'edit'
      : openIntent === 'review' ||
          !((editingStatus === 'open' || editingStatus === 'reported') && canEdit && isAuthor)
        ? 'view'
        : 'edit';
  const readOnly = mode !== 'edit';
  /** The manager's name + signature section is live. */
  const reviewing = !!editing && editingStatus === 'reported' && canReview;

  const load = useCallback(() => {
    setLoading(true);
    api.occurrenceSheets
      .list({
        start_date: from || undefined,
        end_date: to || undefined,
        status: statusFilter === 'all' ? undefined : statusFilter,
      })
      .then(setRows)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [from, to, statusFilter]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { api.sites.list().then(setSites).catch(() => {}); }, []);

  const openNew = () => {
    setOpenIntent('edit');
    setEditing(null);
    setHeader({
      sheet_date: localDateKey(),
      site_id: '', officer_names: '', shift_start: '', shift_end: '', signature_data: '',
    });
    setReview({ checked_by: '', reviewer_signature_data: '' });
    setEntries(Array.from({ length: STARTING_ROWS }, () => ({ ...BLANK_ROW })));
    setShowErrors(false);
    setOpen(true);
  };

  /** Shows [full] (as the server now holds it) in the dialog. */
  const populate = (full: OccurrenceSheet, keepReview = false) => {
    setEditing(full);
    setHeader({
      sheet_date: full.sheet_date,
      site_id: full.site_id ? String(full.site_id) : '',
      officer_names: full.officer_names ?? '',
      shift_start: full.shift_start ?? '',
      shift_end: full.shift_end ?? '',
      signature_data: full.signature_data ?? '',
    });
    // What the manager has typed or drawn but not yet submitted survives a re-save.
    setReview((r) => ({
      checked_by: full.checked_by ?? (keepReview ? r.checked_by : ''),
      reviewer_signature_data: full.reviewer_signature_data ?? (keepReview ? r.reviewer_signature_data : ''),
    }));
    const existing = full.entries.map((e) => ({
      start_time: e.start_time ?? '', finish_time: e.finish_time ?? '',
      occurrence: e.occurrence ?? '', action_taken: e.action_taken ?? '',
      informed_manager: !!e.informed_manager, informed_company: !!e.informed_company, informed_client: !!e.informed_client,
      informed_manager_time: e.informed_manager_time ?? '',
      informed_company_time: e.informed_company_time ?? '',
      informed_client_time: e.informed_client_time ?? '',
    }));
    const st = full.status === 'submitted' ? 'reported' : full.status;
    setEntries(st === 'open' || st === 'reported' ? [...existing, ...Array.from({ length: 3 }, () => ({ ...BLANK_ROW }))] : existing);
    setShowErrors(false);
  };

  const openEdit = async (s: OccurrenceSheet, intent: 'edit' | 'review' = 'edit') => {
    try {
      setOpenIntent(intent);
      populate(await api.occurrenceSheets.get(s.id));
      setOpen(true);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not open the sheet');
    }
  };

  const patchEntry = (i: number, patch: Partial<OccurrenceEntry>) =>
    setEntries((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const setEntry = (i: number, key: keyof OccurrenceEntry, value: string | boolean) => patchEntry(i, { [key]: value });
  /** Ticking a party asks for its own time (prefilled with now); unticking removes it. */
  const toggleParty = (i: number, party: Party, on: boolean) =>
    patchEntry(i, {
      [partyFlagKey(party)]: on,
      [partyTimeKey(party)]: on ? entries[i][partyTimeKey(party)] || nowHm() : '',
    });

  /**
   * Saves the form. `submit` hands a draft to the manager (it stays editable); on an already
   * submitted report it just saves the changes, still validating everything so the report is
   * never left incomplete. Resolves to the saved sheet, `'unchanged'` when there was nothing to
   * save, or null when it failed.
   */
  const persist = async (submit: boolean, quiet = false): Promise<OccurrenceSheet | 'unchanged' | null> => {
    if (saving) return null;
    if (!header.sheet_date) {
      toast.error('A sheet needs a date');
      return null;
    }
    const ensured = entries.map((row) => {
      const next = { ...row };
      for (const p of PARTIES) {
        const flag = partyFlagKey(p.key);
        const tk = partyTimeKey(p.key);
        if (next[flag] && !(next[tk] || '').trim()) next[tk] = nowHm();
      }
      return next;
    });
    if (ensured.some((row, i) => PARTIES.some((p) => row[partyTimeKey(p.key)] !== entries[i][partyTimeKey(p.key)]))) {
      setEntries(ensured);
    }
    const lines = filledLines(ensured);
    const submitted = editingStatus === 'reported';
    if (submit || submitted) {
      const problems = submissionProblems(lines, header.signature_data);
      if (problems.length) {
        setShowErrors(true);
        toast.warning(problems.join(' '));
        return null;
      }
    }
    const values = {
      sheet_date: header.sheet_date,
      site_id: header.site_id ? parseInt(header.site_id, 10) : null,
      officer_names: header.officer_names.trim() || null,
      shift_start: header.shift_start || null,
      shift_end: header.shift_end || null,
      signature_data: header.signature_data,
    };
    let payload: Record<string, unknown>;
    if (editing) {
      // Edit sends only what changed. The lines are one document the server replaces
      // whole, so they go out only when they differ from what is saved: saved details
      // are never re-written, and a second save cannot add them again.
      const before: Record<string, unknown> = {
        sheet_date: editing.sheet_date,
        site_id: editing.site_id ?? null,
        officer_names: (editing.officer_names ?? '').trim() || null,
        shift_start: editing.shift_start || null,
        shift_end: editing.shift_end || null,
        signature_data: editing.signature_data ?? '',
      };
      payload = {};
      for (const [k, v] of Object.entries(values)) if (before[k] !== v) payload[k] = v;
      if (lineKey(editing.entries ?? []) !== lineKey(entries)) {
        payload.entries = lines.map((e, i) => apiLine(e, i + 1));
      }
      if (submit && !submitted) payload.status = 'reported';
      if (Object.keys(payload).length === 0) {
        if (!quiet) toast.snack('No changes to save.');
        return 'unchanged';
      }
    } else {
      payload = { ...values, entries: lines.map((e, i) => apiLine(e, i + 1)), ...(submit ? { submit: true } : {}) };
    }
    setSaving(true);
    try {
      const saved = editing
        ? await api.occurrenceSheets.update(editing.id, payload)
        : await api.occurrenceSheets.create(payload);
      if (!quiet) {
        toast.success(submit && !submitted ? 'Submitted for the manager. You can still edit it until the manager signs it off.' : submitted ? 'Changes saved' : 'Draft saved');
      }
      load();
      if (!submit && !submitted) {
        setOpen(false); // a saved draft closes; anything submitted stays open, editable
      } else {
        populate(saved, true);
      }
      return saved;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save the sheet');
      return null;
    } finally {
      setSaving(false);
    }
  };

  const save = (submit: boolean) => {
    if (saving) return;
    if (submit) {
      const problems = submissionProblems(filledLines(entries), header.signature_data);
      if (problems.length) {
        setShowErrors(true);
        toast.warning(problems.join(' '));
        return;
      }
      toast.confirm(
        'Submit this report for the manager?',
        () => void persist(true),
        { label: 'Submit for Manager', description: 'You can keep editing it until the manager has signed it off.' },
      );
      return;
    }
    void persist(false);
  };

  /** The manager's stage: Checked By + signature, then the final submit. */
  const submitReview = () => {
    if (saving || !editing) return;
    const problems = [
      !review.checked_by.trim() && 'Checked By (manager name) is required.',
      !review.reviewer_signature_data && "Manager's digital signature is required.",
    ].filter(Boolean) as string[];
    if (problems.length) {
      setShowErrors(true);
      toast.warning(problems.join(' '));
      return;
    }
    toast.confirm(
      'Submit the final report?',
      async () => {
        // Unsaved edits are saved first so the manager signs the latest version.
        let revision = editing.revision;
        if (mode === 'edit') {
          const saved = await persist(false, true);
          if (saved === null) return;
          if (saved !== 'unchanged') revision = saved.revision;
        }
        setSaving(true);
        try {
          const done = await api.occurrenceSheets.review(editing.id, {
            checked_by: review.checked_by.trim(),
            reviewer_signature_data: review.reviewer_signature_data,
            ...(revision ? { revision } : {}),
          });
          toast.success('Final report submitted');
          populate(done);
          load();
        } catch (e) {
          toast.error(e instanceof Error ? e.message : 'Could not submit the final report');
          // Changed meanwhile: show the latest version before the manager signs again.
          try { populate(await api.occurrenceSheets.get(editing.id), true); } catch { /* keep what is shown */ }
        } finally {
          setSaving(false);
        }
      },
      { label: 'Submit final report', description: 'It will be signed off with the manager’s name and signature, locked, and can no longer be edited.' },
    );
  };

  /** Only the moves the API allows from here: reopen to a draft, or close a reviewed report. */
  const changeStatus = async (s: OccurrenceSheet, next: string) => {
    const current = s.status === 'submitted' ? 'reported' : s.status;
    if (!canEdit || next === current) return;
    setStatusBusyId(s.id);
    try {
      await api.occurrenceSheets.update(s.id, { status: next });
      toast.snack(`Status set to ${STATUS_LABELS[next] ?? next}`);
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not update status');
    } finally {
      setStatusBusyId(null);
    }
  };

  const remove = (s: OccurrenceSheet) => {
    toast.confirm(`Delete ${s.reference ?? 'this sheet'}?`, async () => {
      try {
        await api.occurrenceSheets.remove(s.id);
        toast.snack('Sheet deleted');
        load();
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Could not delete');
      }
    }, { label: 'Delete', description: 'This cannot be undone.' });
  };

  const download = async (s: OccurrenceSheet) => {
    try {
      saveBlob(await api.occurrenceSheets.pdf(s.id), `${(s.reference ?? `occurrences-${s.id}`).toLowerCase()}.pdf`);
    } catch {
      toast.error('Could not download the PDF');
    }
  };

  /** The complete sheet (lines, Checked By and both signatures) opened for reading. */
  const viewPdf = async (s: OccurrenceSheet) => {
    try {
      const url = URL.createObjectURL(await api.occurrenceSheets.pdf(s.id));
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      toast.error('Could not open the PDF');
    }
  };

  const downloadBlank = async () => {
    try {
      saveBlob(await api.occurrenceSheets.blankPdf(), 'daily-occurrences-sheet-blank.pdf');
    } catch {
      toast.error('Could not download the blank form');
    }
  };

  const byStatus = (k: string) =>
    rows.filter((r) => (r.status === 'submitted' ? 'reported' : r.status) === k).length;
  const finalCount = byStatus('reviewed') + byStatus('closed');

  const statCards: StatCardSpec[] = [
    { key: 'total', label: 'Sheets', value: rows.length, icon: NotebookPen, tone: 'neutral' },
    {
      key: 'open',
      label: 'Drafts',
      value: byStatus('open'),
      icon: Search,
      tone: 'muted',
      action: byStatus('open') ? { label: 'View', onClick: () => setStatusFilter('open') } : undefined,
    },
    {
      key: 'reported',
      label: 'Awaiting review',
      value: byStatus('reported'),
      icon: ClipboardCheck,
      tone: 'warning',
      action: byStatus('reported') ? { label: 'View', onClick: () => setStatusFilter('reported') } : undefined,
    },
    {
      key: 'reviewed',
      label: 'Final reports',
      value: finalCount,
      icon: NotebookPen,
      tone: 'positive',
      action: finalCount ? { label: 'View', onClick: () => setStatusFilter('reviewed') } : undefined,
    },
  ];

  const canBulk = canDelete;
  const bulkAllIds = useMemo(() => rows.map((s) => s.id), [rows]);
  const bulkPageIds = useMemo(() => rows.map((s) => s.id), [rows]);
  const selection = useBulkSelection(bulkAllIds);

  return (
    <ProtectedRoute>
      <AppShell>
        <ModuleGuard moduleKey="occurrence_sheets">
          <ModulePage>
            <DashboardHeader
              title="Daily Occurrence"
              hint="One sheet per shift per site. Fill it in here, or print a blank and key it in afterwards."
              description="The daily occurrences log — what happened on shift and what was done about it."
              actions={
                <div className="flex flex-wrap gap-2">
                  {canBlank ? (
                    <Button variant="outline" onClick={() => void downloadBlank()}>
                      <Printer className="size-4 mr-1.5" />
                      Print blank sheet
                    </Button>
                  ) : null}
                  {canCreate ? (
                    <Button onClick={openNew}>
                      <Plus className="size-4 mr-1.5" />
                      New sheet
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
              }}
            >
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

            <ResultsCard title="Daily Occurrence" count={loading ? undefined : rows.length}>
              <div className="p-4">
                {canBulk ? (
                  <BulkActionBar selection={selection} noun="sheet" allIds={bulkAllIds}>
                    <BulkDeleteButton
                      selection={selection}
                      noun="sheet"
                      deleteOne={(id) => api.occurrenceSheets.remove(id)}
                      onDone={() => { load(); }}
                      description="Any the server won’t allow are skipped and listed afterwards. This cannot be undone."
                    />
                  </BulkActionBar>
                ) : null}
                <div className="overflow-x-auto rounded-md border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        {canBulk ? (
                          <TableHead className="w-8">
                            <SelectAllCheckbox selection={selection} ids={bulkPageIds} />
                          </TableHead>
                        ) : null}
                        <TableHead>Reference</TableHead>
                        <TableHead>Date</TableHead>
                        <TableHead>Site</TableHead>
                        <TableHead>Officers</TableHead>
                        <TableHead>Shift</TableHead>
                        <TableHead className="text-right">Lines</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.length === 0 && !loading ? (
                        <TableRow>
                          <TableCell colSpan={canBulk ? 9 : 8} className="text-center text-muted-foreground py-8">
                            No daily occurrence reports for these dates.
                          </TableCell>
                        </TableRow>
                      ) : null}
                      {rows.map((s) => {
                        const status = s.status === 'submitted' ? 'reported' : s.status;
                        return (
                          <TableRow key={s.id} onRowClick={() => void openEdit(s, statusFilter === 'reported' ? 'review' : 'edit')}>
                            {canBulk ? (
                              <TableCell className="w-8">
                                <RowCheckbox selection={selection} id={s.id} label={`Select ${s.reference ?? s.id}`} />
                              </TableCell>
                            ) : null}
                            <TableCell className="font-mono text-xs">{s.reference ?? '—'}</TableCell>
                            <TableCell className="whitespace-nowrap">{s.sheet_date}</TableCell>
                            <TableCell>{s.site_name ?? '—'}</TableCell>
                            <TableCell className="max-w-48 truncate">{s.officer_names ?? '—'}</TableCell>
                            <TableCell className="whitespace-nowrap tabular-nums text-xs">
                              {s.shift_start && s.shift_end ? `${s.shift_start}–${s.shift_end}` : '—'}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">{s.entry_count}</TableCell>
                            <TableCell>
                              {canEdit && !isStaffRole ? (
                                <Select
                                  value={status}
                                  onValueChange={(v) => void changeStatus(s, v)}
                                  disabled={statusBusyId === s.id}
                                >
                                  <SelectTrigger className="h-8 w-[130px]">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {STATUS_OPTIONS.map((opt) => (
                                      // 'Awaiting review' and 'Reviewed' are reached only through the
                                      // Submit / Review steps, so they cannot be picked here.
                                      <SelectItem
                                        key={opt.value}
                                        value={opt.value}
                                        disabled={(opt.value === 'reported' || opt.value === 'reviewed') && opt.value !== status}
                                      >
                                        {opt.label}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              ) : (
                                <Pill dot tone={statusTone(status)}>
                                  {STATUS_LABELS[status] ?? status}
                                </Pill>
                              )}
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center justify-end gap-1">
                                {canPdf ? (
                                  <>
                                    <Button variant="ghost" size="sm" onClick={() => void viewPdf(s)} title="View report">
                                      <FileText className="size-4" />
                                    </Button>
                                    <Button variant="ghost" size="sm" onClick={() => void download(s)} title="Download PDF">
                                      <Download className="size-4" />
                                    </Button>
                                  </>
                                ) : null}
                                {canReview && status === 'reported' && statusFilter === 'reported' ? (
                                  <Button variant="ghost" size="sm" onClick={() => void openEdit(s, 'review')} title="Review and sign off">
                                    <ClipboardCheck className="size-4" />
                                  </Button>
                                ) : canEdit && (status === 'open' || status === 'reported') ? (
                                  <Button variant="ghost" size="sm" onClick={() => void openEdit(s, 'edit')} title={status === 'open' ? 'Edit draft' : 'Edit report'}>
                                    <Pencil className="size-4" />
                                  </Button>
                                ) : null}
                                {canDelete ? (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="text-destructive hover:text-destructive hover:bg-destructive/10"
                                    onClick={() => remove(s)}
                                    title="Delete sheet"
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
                {rows.length > 0 ? (
                  <div className="mt-3 border-t pt-3">
                    <ShowingCount rangeStart={1} rangeEnd={rows.length} total={rows.length} noun="sheets" />
                  </div>
                ) : null}
              </div>
            </ResultsCard>

            <QuickLinks
              links={[
                {
                  key: 'incidents',
                  title: 'Incidents',
                  description: 'Anything on a sheet that became a formal incident.',
                  icon: NotebookPen,
                  tone: 'warning',
                  action: { label: 'View incidents', href: '/incidents' },
                },
                {
                  key: 'accidents',
                  title: 'Accident reports',
                  description: 'Injuries and near misses recorded on X-FORM-077.',
                  icon: Printer,
                  tone: 'danger',
                  action: { label: 'View accident reports', href: '/accident-reports' },
                },
                {
                  key: 'sites',
                  title: 'Sites',
                  description: 'The sites these sheets were kept at.',
                  icon: Search,
                  tone: 'neutral',
                  action: { label: 'View sites', href: '/sites' },
                },
              ]}
            />

            <Dialog open={open} onOpenChange={setOpen}>
              <DialogContent className="sm:max-w-5xl max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                  <DialogTitle className="flex flex-wrap items-center gap-2">
                    {editing
                        ? (editing.reference ?? 'Daily occurrences report')
                        : 'Daily occurrences report'}
                    {editing ? (
                      <Pill dot tone={statusTone(editingStatus)}>{STATUS_LABELS[editingStatus] ?? editingStatus}</Pill>
                    ) : null}
                  </DialogTitle>
                </DialogHeader>

                <fieldset disabled={readOnly} className="space-y-5 py-2 min-w-0">
                  <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-5 rounded-md border bg-muted/30 p-3">
                    <div className="space-y-1">
                      <Label>Date <span className="text-destructive">*</span></Label>
                      <Input type="date" value={header.sheet_date} onChange={(e) => setHeader((h) => ({ ...h, sheet_date: e.target.value }))} />
                    </div>
                    <div className="space-y-1 sm:col-span-2">
                      <Label>Site</Label>
                      <SearchableSelect
                        value={header.site_id}
                        onChange={(v) => setHeader((h) => ({ ...h, site_id: v }))}
                        options={sites.map((s) => ({ value: String(s.id), label: s.name }))}
                        noneOption={{ value: '', label: 'No site' }}
                        placeholder="Select site"
                        searchPlaceholder="Search sites…"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>Start shift time</Label>
                      <Input type="time" value={header.shift_start} onChange={(e) => setHeader((h) => ({ ...h, shift_start: e.target.value }))} />
                    </div>
                    <div className="space-y-1">
                      <Label>End shift time</Label>
                      <Input type="time" value={header.shift_end} onChange={(e) => setHeader((h) => ({ ...h, shift_end: e.target.value }))} />
                    </div>
                    <div className="space-y-1 sm:col-span-3 lg:col-span-5">
                      <Label>Security officer names</Label>
                      <Input value={header.officer_names} onChange={(e) => setHeader((h) => ({ ...h, officer_names: e.target.value }))} maxLength={300} />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold tracking-wide uppercase">
                        <span className="mr-2 inline-block h-4 w-1 rounded-sm bg-primary align-middle" />
                        01 / Occurrences &amp; patrols
                      </h3>
                      {mode === 'edit' ? (
                        <Button type="button" variant="outline" size="sm" onClick={() => setEntries((r) => [...r, { ...BLANK_ROW }])}>
                          <Plus className="size-3.5 mr-1" />
                          Add line
                        </Button>
                      ) : null}
                    </div>
                    <div className="overflow-x-auto rounded-md border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="w-14">No</TableHead>
                            <TableHead className="w-28">Start</TableHead>
                            <TableHead className="w-28">Finish</TableHead>
                            <TableHead>Occurrence <span className="text-destructive">*</span></TableHead>
                            <TableHead className="w-80">Action taken <span className="text-destructive">*</span></TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {entries.map((row, i) => {
                            const filled = filledLines([row]).length > 0;
                            const occMissing = showErrors && filled && !(row.occurrence ?? '').trim();
                            const actMissing = showErrors && filled && !(row.action_taken ?? '').trim();
                            const informed = PARTIES.some((p) => row[partyFlagKey(p.key)]);
                            return (
                              <TableRow key={i} className={informed ? 'border-l-4 border-l-primary' : undefined}>
                                <TableCell className="tabular-nums text-muted-foreground text-sm">{i + 1}</TableCell>
                                <TableCell>
                                  <Input type="time" className="w-24" value={row.start_time ?? ''} onChange={(e) => setEntry(i, 'start_time', e.target.value)} />
                                </TableCell>
                                <TableCell>
                                  <Input type="time" className="w-24" value={row.finish_time ?? ''} onChange={(e) => setEntry(i, 'finish_time', e.target.value)} />
                                </TableCell>
                                <TableCell>
                                  <Textarea
                                    rows={2}
                                    value={row.occurrence ?? ''}
                                    onChange={(e) => setEntry(i, 'occurrence', e.target.value)}
                                    maxLength={2000}
                                    aria-invalid={occMissing ? true : undefined}
                                    className={occMissing ? 'border-destructive' : undefined}
                                  />
                                  {occMissing ? <p className="mt-1 text-xs text-destructive">Occurrence is required.</p> : null}
                                </TableCell>
                                <TableCell>
                                  <Textarea
                                    rows={2}
                                    value={row.action_taken ?? ''}
                                    onChange={(e) => setEntry(i, 'action_taken', e.target.value)}
                                    maxLength={2000}
                                    aria-invalid={actMissing ? true : undefined}
                                    className={actMissing ? 'border-destructive' : undefined}
                                  />
                                  {actMissing ? <p className="mt-1 text-xs text-destructive">Action taken is required.</p> : null}
                                  <div className="mt-2 flex flex-col gap-1.5 text-xs">
                                    {PARTIES.map((p) => {
                                      const on = !!row[partyFlagKey(p.key)];
                                      const time = row[partyTimeKey(p.key)] ?? '';
                                      const timeMissing = showErrors && on && !time.trim();
                                      return (
                                        <div key={p.key} className="flex flex-wrap items-center gap-2">
                                          <label className="flex items-center gap-2">
                                            <input
                                              type="checkbox"
                                              className="rounded border"
                                              checked={on}
                                              onChange={(e) => toggleParty(i, p.key, e.target.checked)}
                                            />
                                            Informed to {p.label}
                                          </label>
                                          {on ? (
                                            <Input
                                              type="time"
                                              aria-label={`Time informed to ${p.label}`}
                                              className={`h-7 w-28 ${timeMissing ? 'border-destructive' : ''}`}
                                              value={time}
                                              onChange={(e) => setEntry(i, partyTimeKey(p.key), e.target.value)}
                                            />
                                          ) : null}
                                        </div>
                                      );
                                    })}
                                  </div>
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>
                    {mode === 'edit' ? (
                      <p className="text-xs text-muted-foreground">Blank lines are ignored — leave spare rows if you like.</p>
                    ) : null}
                  </div>
                </fieldset>

                <div className="space-y-3 border-t pt-4">
                  <h3 className="text-sm font-semibold tracking-wide uppercase">
                    <span className="mr-2 inline-block h-4 w-1 rounded-sm bg-primary align-middle" />
                    02 / Report authorisation
                  </h3>
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div className="space-y-2 rounded-md border p-3">
                      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Security officer</p>
                      {mode === 'edit' ? (
                        <div className="space-y-1">
                          <SignaturePad
                            label="Staff digital signature *"
                            liveUpdate
                            value={header.signature_data || null}
                            onChange={(v) => setHeader((h) => ({ ...h, signature_data: v || '' }))}
                          />
                          {showErrors && !header.signature_data ? (
                            <p className="text-xs text-destructive">Staff digital signature is required.</p>
                          ) : null}
                        </div>
                      ) : (
                        <>
                          <p className="text-sm font-medium">{editing?.signature_name || header.officer_names || '—'}</p>
                          <SignatureImage src={header.signature_data} label="Staff digital signature" />
                          {editing?.submitted_at ? (
                            <p className="text-xs text-muted-foreground">Signed {formatDateTimeUK(editing.submitted_at)}</p>
                          ) : null}
                        </>
                      )}
                    </div>

                    <div className="space-y-2 rounded-md border p-3">
                      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Manager review &amp; approval</p>
                      {reviewing ? (
                        <div className="space-y-3">
                          <div className="space-y-1">
                            <Label>Checked By (manager name) <span className="text-destructive">*</span></Label>
                            <Input
                              value={review.checked_by}
                              onChange={(e) => setReview((r) => ({ ...r, checked_by: e.target.value }))}
                              maxLength={100}
                              aria-invalid={showErrors && !review.checked_by.trim() ? true : undefined}
                              className={showErrors && !review.checked_by.trim() ? 'border-destructive' : undefined}
                            />
                            {showErrors && !review.checked_by.trim() ? (
                              <p className="text-xs text-destructive">Checked By (manager name) is required.</p>
                            ) : null}
                          </div>
                          <div className="space-y-1">
                            <SignaturePad
                              label="Manager's digital signature *"
                              liveUpdate
                              value={review.reviewer_signature_data || null}
                              onChange={(v) => setReview((r) => ({ ...r, reviewer_signature_data: v || '' }))}
                            />
                            {showErrors && !review.reviewer_signature_data ? (
                              <p className="text-xs text-destructive">Manager&apos;s digital signature is required.</p>
                            ) : null}
                          </div>
                        </div>
                      ) : editing && (editingStatus === 'reviewed' || editingStatus === 'closed') ? (
                        <>
                          <p className="text-sm font-medium">Checked by: {editing.checked_by || '—'}</p>
                          <SignatureImage src={review.reviewer_signature_data} label="Manager's digital signature" />
                          {editing.reviewed_at ? (
                            <p className="text-xs text-muted-foreground">Signed {formatDateTimeUK(editing.reviewed_at)}</p>
                          ) : null}
                        </>
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          After Submit for Manager, the manager enters their name and signs here, using this same account.
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                <DialogFooter>
                  <Button variant="outline" onClick={() => setOpen(false)}>
                    {readOnly && !reviewing ? 'Close' : 'Cancel'}
                  </Button>
                  {editing && canPdf ? (
                    <Button variant="outline" onClick={() => void viewPdf(editing)}>
                      <FileText className="size-4 mr-1.5" />
                      View Report (PDF)
                    </Button>
                  ) : null}
                  {mode === 'edit' && (!editing || editingStatus === 'open') ? (
                    <>
                      <Button variant="outline" onClick={() => save(false)} disabled={saving}>
                        {saving ? 'Saving…' : 'Save draft'}
                      </Button>
                      <Button onClick={() => save(true)} disabled={saving}>
                        Submit for Manager
                      </Button>
                    </>
                  ) : null}
                  {mode === 'edit' && editingStatus === 'reported' ? (
                    <Button variant="outline" onClick={() => void persist(false)} disabled={saving}>
                      {saving ? 'Saving…' : 'Save changes'}
                    </Button>
                  ) : null}
                  {reviewing ? (
                    <Button onClick={submitReview} disabled={saving}>
                      {saving ? 'Submitting…' : 'Submit final report'}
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
