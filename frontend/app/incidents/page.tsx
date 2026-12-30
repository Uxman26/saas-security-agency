'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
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
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api';
import { incidentLocationName } from '@/lib/incident-location';
import type { IncidentCatalogue, Incident, Site } from '@/lib/types';
import { toast } from '@/lib/toast';
import { SignaturePad } from '@/components/signature-pad';
import { openAuthFile } from '@/lib/use-auth-blob-url';
import { AlertTriangle, BarChart3, ClipboardCheck, Download, FileText, Pencil, Plus, Trash2 } from 'lucide-react';
import { useAuth } from '@/contexts/auth-context';
import { canModule } from '@/lib/permissions';

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Draft → submitted for the manager (still editable) → reviewed by the manager (locked) → closed. */
const STATUS_OPTIONS = [
  { value: 'open', label: 'Draft' },
  { value: 'reported', label: 'Pending (Awaiting)' },
  { value: 'reviewed', label: 'Reviewed' },
  { value: 'closed', label: 'Closed' },
] as const;

/** Legacy `reviewing` and `submitted` rows are the same stage as `reported`. */
const isPending = (status: string) => ['reported', 'reviewing', 'submitted', 'under_review'].includes((status || '').toLowerCase());

function statusLabel(status: string) {
  const key = (status || '').toLowerCase();
  if (key === 'open') return 'Draft';
  if (key === 'reported' || key === 'submitted' || key === 'reviewing' || key === 'under_review') {
    return 'Pending (Awaiting)';
  }
  if (key === 'reviewed') return 'Reviewed';
  const hit = STATUS_OPTIONS.find((s) => s.value === status);
  return hit?.label || (status ? status.charAt(0).toUpperCase() + status.slice(1) : '—');
}

function nowHm(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const EMPTY_INCIDENT_FORM = {
  notes: '',
  site_id: '',
  latitude: '',
  longitude: '',
  category: 'other',
  police_called: false,
  ambulance_called: false,
  fire_brigade_called: false,
  police_time_informed: '',
  ambulance_time_informed: '',
  fire_brigade_time_informed: '',
  action_taken: '',
  signature_data: '',
};

function statusTone(status: string): 'danger' | 'warning' | 'info' | 'positive' | 'muted' {
  if (status === 'closed' || status === 'reviewed') return 'positive';
  if (isPending(status)) return 'warning';
  return 'muted';
}

/** Attachments are served from an authenticated endpoint, so a plain link cannot load them. */
async function openAttachment(url: string) {
  if (!(await openAuthFile(url))) toast.error('Could not open attachment');
}

export default function IncidentsPage() {
  // The API is the real boundary; these stop the UI offering actions it
  // already knows the role will be refused.
  const { user: permUser } = useAuth();
  const canCreateMod = canModule(permUser, 'incidents', 'create');
  const canEditMod = canModule(permUser, 'incidents', 'edit');
  const canDeleteMod = canModule(permUser, 'incidents', 'delete');
  const canPdf = canModule(permUser, 'incidents', 'view');
  const canStatusMod = canModule(permUser, 'incidents', 'status_change') || canEditMod;
  const [items, setItems] = useState<Incident[]>([]);
  const [allItems, setAllItems] = useState<Incident[]>([]);
  const [locations, setLocations] = useState<Record<number, string>>({});
  const [sites, setSites] = useState<Site[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>(() => {
    const q = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('status');
    return q && ['open', 'reviewing', 'reported', 'reviewed', 'closed'].includes(q) ? q : 'all';
  });
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<Incident | null>(null);
  /** The incident being edited in the form dialog (null = raising a new one). */
  const [editing, setEditing] = useState<Incident | null>(null);
  const [saving, setSaving] = useState(false);
  /** Stage two: the manager's Checked By + signature, entered from the detail dialog. */
  const [review, setReview] = useState({ checked_by: '', reviewer_signature_data: '' });
  const [form, setForm] = useState({ ...EMPTY_INCIDENT_FORM });
  /** New-report photo attachments (create only — edits keep existing files). */
  const [photoFiles, setPhotoFiles] = useState<File[]>([]);
  const [catalogue, setCatalogue] = useState<IncidentCatalogue | null>(null);
  useEffect(() => {
    api.incidents.catalogue().then(setCatalogue).catch(() => {});
  }, []);

  const load = useCallback(async () => {
    try {
      const [list, all, s] = await Promise.all([
        api.incidents.list(statusFilter === 'all' ? undefined : { status: statusFilter }),
        api.incidents.list(),
        api.sites.list(),
      ]);
      setItems(list);
      setAllItems(all);
      setSites(s);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to load incidents');
    }
  }, [statusFilter]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const next: Record<number, string> = {};
      for (const inc of items) {
        const name = await incidentLocationName(inc.latitude, inc.longitude);
        next[inc.id] = name || '';
        if (cancelled) return;
      }
      if (!cancelled) setLocations(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [items]);

  /** The author — or someone with edit access — may change a report until it is reviewed. */
  const canEditRow = (inc: Incident) =>
    inc.status !== 'reviewed' &&
    inc.status !== 'closed' &&
    (canEditMod || (canCreateMod && inc.reported_by_user_id === permUser?.id));
  const canReviewRow = (inc: Incident) => isPending(inc.status) && canEditMod;

  const openCreate = () => {
    setEditing(null);
    setForm({ ...EMPTY_INCIDENT_FORM });
    setPhotoFiles([]);
    setOpen(true);
  };

  const openEdit = (inc: Incident) => {
    setEditing(inc);
    setPhotoFiles([]);
    setForm({
      notes: inc.notes || '',
      site_id: inc.site_id ? String(inc.site_id) : '',
      latitude: inc.latitude != null ? String(inc.latitude) : '',
      longitude: inc.longitude != null ? String(inc.longitude) : '',
      category: inc.category || 'other',
      police_called: !!inc.police_called,
      ambulance_called: !!inc.ambulance_called,
      fire_brigade_called: !!inc.fire_brigade_called,
      police_time_informed: inc.police_time_informed || '',
      ambulance_time_informed: inc.ambulance_time_informed || '',
      fire_brigade_time_informed: inc.fire_brigade_time_informed || '',
      action_taken: inc.action_taken || '',
      signature_data: inc.signature_data || '',
    });
    setDetail(null);
    setOpen(true);
  };

  /**
   * Stage one. Save as a draft (`submit` false: site + details only) or submit it for the
   * manager (`submit` true: also the action taken, informed times and the staff signature).
   * Checked By and the reviewer's signature are never sent from here — the review step owns them.
   */
  const persist = async (submit: boolean) => {
    if (saving) return;
    // A report already with the manager must stay complete when it is edited.
    const strict = submit || (editing ? isPending(editing.status) : false);
    const timeMsg = 'A time is required for every emergency service marked as informed.';
    const missing = [
      !form.site_id && 'Site is required.',
      !form.notes.trim() && 'Details of Incident are required.',
      ...(strict
        ? [
            !form.action_taken.trim() && 'Action taken is required.',
            ((form.police_called && !form.police_time_informed.trim()) ||
              (form.ambulance_called && !form.ambulance_time_informed.trim()) ||
              (form.fire_brigade_called && !form.fire_brigade_time_informed.trim())) &&
              timeMsg,
            !form.signature_data && 'Staff digital signature is required.',
          ]
        : []),
    ].filter(Boolean) as string[];
    if (missing.length) {
      toast.warning([...new Set(missing)].join(' '));
      return;
    }
    const payload: Record<string, unknown> = {
      notes: form.notes.trim(),
      category: form.category,
      police_called: form.police_called,
      ambulance_called: form.ambulance_called,
      fire_brigade_called: form.fire_brigade_called,
      police_time_informed: form.police_called ? form.police_time_informed.trim() || null : null,
      ambulance_time_informed: form.ambulance_called ? form.ambulance_time_informed.trim() || null : null,
      fire_brigade_time_informed: form.fire_brigade_called
        ? form.fire_brigade_time_informed.trim() || null
        : null,
      action_taken: form.action_taken.trim() || null,
      signature_data: form.signature_data || null,
      site_id: Number(form.site_id),
      latitude: form.latitude ? Number(form.latitude) : undefined,
      longitude: form.longitude ? Number(form.longitude) : undefined,
    };
    setSaving(true);
    try {
      if (editing) {
        const submitting = submit && editing.status === 'open';
        await api.incidents.update(editing.id, { ...payload, ...(submitting ? { submit: true } : {}) });
        toast.success(submitting ? 'Submitted for the manager' : 'Changes saved');
      } else if (photoFiles.length > 0) {
        const fd = new FormData();
        fd.append('notes', String(payload.notes));
        fd.append('category', String(payload.category));
        fd.append('police_called', String(!!payload.police_called));
        fd.append('ambulance_called', String(!!payload.ambulance_called));
        fd.append('fire_brigade_called', String(!!payload.fire_brigade_called));
        if (payload.police_time_informed) fd.append('police_time_informed', String(payload.police_time_informed));
        if (payload.ambulance_time_informed) fd.append('ambulance_time_informed', String(payload.ambulance_time_informed));
        if (payload.fire_brigade_time_informed) {
          fd.append('fire_brigade_time_informed', String(payload.fire_brigade_time_informed));
        }
        if (payload.action_taken) fd.append('action_taken', String(payload.action_taken));
        if (payload.signature_data) fd.append('signature_data', String(payload.signature_data));
        if (payload.site_id != null) fd.append('site_id', String(payload.site_id));
        if (payload.latitude != null) fd.append('latitude', String(payload.latitude));
        if (payload.longitude != null) fd.append('longitude', String(payload.longitude));
        fd.append('submit', String(submit));
        for (const file of photoFiles) fd.append('images', file);
        await api.incidents.createWithImages(fd);
        toast.success(
          submit
            ? 'Submitted for the manager. You can still edit it until the manager signs it off.'
            : 'Draft saved',
        );
      } else {
        await api.incidents.create({ ...payload, submit });
        toast.success(
          submit
            ? 'Submitted for the manager. You can still edit it until the manager signs it off.'
            : 'Draft saved',
        );
      }
      setOpen(false);
      setEditing(null);
      setForm({ ...EMPTY_INCIDENT_FORM });
      setPhotoFiles([]);
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  /** Stage two: the manager's Checked By + signature, then lock the report. */
  const submitReview = () => {
    if (!detail || saving) return;
    const problems = [
      !review.checked_by.trim() && 'Checked By (name & designation) is required.',
      !review.reviewer_signature_data && "Reviewer's digital signature is required.",
    ].filter(Boolean) as string[];
    if (problems.length) {
      toast.warning(problems.join(' '));
      return;
    }
    const id = detail.id;
    toast.confirm(
      'Submit the final report?',
      async () => {
        setSaving(true);
        try {
          const done = await api.incidents.review(id, {
            checked_by: review.checked_by.trim(),
            reviewer_signature_data: review.reviewer_signature_data,
          });
          toast.success('Final report submitted');
          setDetail(done);
          setReview({ checked_by: '', reviewer_signature_data: '' });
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

  const setStatus = async (id: number, status: string) => {
    try {
      const updated = await api.incidents.update(id, { status });
      toast.success('Status updated');
      setDetail(updated);
      setItems((prev) => prev.map((row) => (row.id === id ? { ...row, status: updated.status } : row)));
      setAllItems((prev) => prev.map((row) => (row.id === id ? { ...row, status: updated.status } : row)));
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Update failed');
    }
  };

  /** The complete report (details, action, Checked By and both signatures) as a PDF. */
  const viewPdf = async (id: number) => {
    try {
      const blob = await api.incidents.pdf(id);
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      toast.error('Could not open the PDF');
    }
  };

  const downloadPdf = async (id: number) => {
    try {
      saveBlob(await api.incidents.pdf(id), `incident-${id}.pdf`);
    } catch {
      toast.error('Could not download the PDF');
    }
  };

  const remove = (inc: Incident) => {
    toast.confirm(`Delete this incident report?`, async () => {
      try {
        await api.incidents.remove(inc.id);
        toast.snack('Incident deleted');
        if (detail?.id === inc.id) setDetail(null);
        load();
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Could not delete');
      }
    }, { label: 'Delete', description: 'This cannot be undone.' });
  };

  const countBy = (status: string) =>
    allItems.filter((i) => (status === 'reported' ? isPending(i.status) : i.status === status)).length;

  /** The cards along the top, in the shape every module dashboard uses. */
  const statCards: StatCardSpec[] = [
    { key: 'total', label: 'Incidents', value: allItems.length, icon: AlertTriangle, tone: 'neutral' },
    {
      key: 'open',
      label: 'Drafts',
      value: countBy('open'),
      icon: AlertTriangle,
      tone: 'neutral',
      action: countBy('open') ? { label: 'View', onClick: () => setStatusFilter('open') } : undefined,
    },
    {
      key: 'reported',
      label: 'Pending (Awaiting)',
      value: countBy('reported'),
      icon: BarChart3,
      tone: 'warning',
      action: countBy('reported') ? { label: 'View', onClick: () => setStatusFilter('reported') } : undefined,
    },
    {
      key: 'reviewed',
      label: 'Reviewed',
      value: countBy('reviewed'),
      icon: BarChart3,
      tone: 'positive',
      action: countBy('reviewed') ? { label: 'View', onClick: () => setStatusFilter('reviewed') } : undefined,
    },
    {
      key: 'closed',
      label: 'Closed',
      value: countBy('closed'),
      icon: BarChart3,
      tone: 'positive',
      action: countBy('closed') ? { label: 'View', onClick: () => setStatusFilter('closed') } : undefined,
    },
  ];

  return (
    <ProtectedRoute>
      <AppShell>
        <ModuleGuard moduleKey="incidents">
        <ModulePage>
          <DashboardHeader
            title="Incidents"
            hint="An incident stays open until someone reviews and closes it, so the open count is the queue rather than a total."
            description="Raise, review and close incident reports from across your sites."
            actions={
              <div className="flex gap-2">
                <Button variant="outline" asChild>
                  <Link href="/incidents/reports">
                    <BarChart3 className="size-4 mr-1" />
                    Summary
                  </Link>
                </Button>
                {canCreateMod ? (
                  <Button onClick={openCreate}>
                    <Plus className="size-4 mr-1" />
                    Raise incident
                  </Button>
                ) : null}
              </div>
            }
          />

          <StatCards cards={statCards} />

          <FilterBar onClear={() => setStatusFilter('all')}>
            <FilterField label="Status">
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All statuses</SelectItem>
                  {STATUS_OPTIONS.map((s) => (
                    <SelectItem key={s.value} value={s.value}>
                      {s.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FilterField>
          </FilterBar>

          <ResultsCard title="Incidents" count={items.length}>
            <div className="p-4">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>Site</TableHead>
                    <TableHead>Location</TableHead>
                    <TableHead>Category</TableHead>
                    <TableHead>Reporter</TableHead>
                    <TableHead>Details of Incident</TableHead>
                    <TableHead>Called</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((inc) => (
                    <TableRow
                      key={inc.id}
                      onRowClick={async () => {
                        try {
                          setDetail(await api.incidents.get(inc.id));
                        } catch (e) {
                          toast.error(e instanceof Error ? e.message : 'Load failed');
                        }
                      }}
                    >
                      <TableCell className="text-xs tabular-nums whitespace-nowrap">
                        {new Date(inc.occurred_at).toLocaleString()}
                      </TableCell>
                      <TableCell>{inc.site_name || '—'}</TableCell>
                      <TableCell
                        className="max-w-[16rem] truncate text-xs"
                        title={locations[inc.id] || undefined}
                      >
                        {inc.latitude != null && inc.longitude != null
                          ? (locations[inc.id] === undefined
                            ? 'Looking up address…'
                            : locations[inc.id] || 'Address unavailable')
                          : '—'}
                      </TableCell>
                      <TableCell className="text-xs">{inc.category_label || '—'}</TableCell>
                      <TableCell>{inc.reported_by_name || inc.reported_by_user_id}</TableCell>
                      <TableCell className="max-w-xs truncate">{inc.notes}</TableCell>
                      <TableCell className="text-xs whitespace-nowrap">
                        {[
                          inc.police_called &&
                            (inc.police_time_informed
                              ? `Police ${inc.police_time_informed}`
                              : 'Police'),
                          inc.ambulance_called &&
                            (inc.ambulance_time_informed
                              ? `Ambulance ${inc.ambulance_time_informed}`
                              : 'Ambulance'),
                          inc.fire_brigade_called &&
                            (inc.fire_brigade_time_informed
                              ? `Fire ${inc.fire_brigade_time_informed}`
                              : 'Fire'),
                        ]
                          .filter(Boolean)
                          .join(', ') || <span className="text-muted-foreground">—</span>}
                      </TableCell>
                      <TableCell>
                        <Pill dot tone={statusTone(inc.status)}>
                          {statusLabel(inc.status)}
                        </Pill>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                          {canPdf ? (
                            <>
                              <Button variant="ghost" size="sm" onClick={() => void viewPdf(inc.id)} title="View report">
                                <FileText className="size-4" />
                              </Button>
                              <Button variant="ghost" size="sm" onClick={() => void downloadPdf(inc.id)} title="Download PDF">
                                <Download className="size-4" />
                              </Button>
                            </>
                          ) : null}
                          {canReviewRow(inc) ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              title="Review and sign off"
                              onClick={async () => {
                                try {
                                  setDetail(await api.incidents.get(inc.id));
                                } catch (e) {
                                  toast.error(e instanceof Error ? e.message : 'Load failed');
                                }
                              }}
                            >
                              <ClipboardCheck className="size-4" />
                            </Button>
                          ) : canEditRow(inc) ? (
                            <Button variant="ghost" size="sm" onClick={() => openEdit(inc)} title="Edit report">
                              <Pencil className="size-4" />
                            </Button>
                          ) : null}
                          {canDeleteMod ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-destructive hover:text-destructive hover:bg-destructive/10"
                              onClick={() => remove(inc)}
                              title="Delete report"
                            >
                              <Trash2 className="size-4" />
                            </Button>
                          ) : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                  {items.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={9} className="text-center text-muted-foreground py-8">
                        No incidents found.
                      </TableCell>
                    </TableRow>
                  ) : null}
                </TableBody>
              </Table>
              {items.length > 0 ? (
                <div className="mt-3 border-t pt-3">
                  <ShowingCount rangeStart={1} rangeEnd={items.length} total={items.length} noun="incidents" />
                </div>
              ) : null}
            </div>
          </ResultsCard>

          <QuickLinks
            links={[
              {
                key: 'accidents',
                title: 'Accident reports',
                description: 'RIDDOR-style records for injuries and near misses.',
                icon: AlertTriangle,
                tone: 'warning',
                action: { label: 'View accident reports', href: '/accident-reports' },
              },
              {
                key: 'occurrence',
                title: 'Daily Occurrence',
                description: 'The shift-by-shift log each site keeps.',
                icon: BarChart3,
                tone: 'neutral',
                action: { label: 'View daily occurrence', href: '/occurrence-sheets' },
              },
              {
                key: 'summary',
                title: 'Incident summary',
                description: 'Trends by site, category and outcome.',
                icon: BarChart3,
                tone: 'info',
                action: { label: 'Open summary', href: '/incidents/reports' },
              },
            ]}
          />

          <Dialog
            open={open}
            onOpenChange={(o) => {
              setOpen(o);
              if (!o) setEditing(null);
            }}
          >
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{editing ? `Edit incident #${editing.id}` : 'Raise incident'}</DialogTitle>
              </DialogHeader>
              <div className="grid gap-3">
                <div className="space-y-1">
                  <Label>Category</Label>
                  <Select value={form.category} onValueChange={(v) => setForm((f) => ({ ...f, category: v }))}>
                    <SelectTrigger>
                      <SelectValue placeholder="Select category" />
                    </SelectTrigger>
                    <SelectContent>
                      {(catalogue?.categories ?? []).map((c) => (
                        <SelectItem key={c.key} value={c.key}>{c.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">Drives the monthly Incident Reports Summary.</p>
                </div>
                <div className="space-y-2">
                  <Label>Emergency services informed</Label>
                  <div className="rounded-md border divide-y bg-muted/20">
                    {(
                      [
                        {
                          flag: 'police_called' as const,
                          time: 'police_time_informed' as const,
                          label: 'Police informed',
                        },
                        {
                          flag: 'fire_brigade_called' as const,
                          time: 'fire_brigade_time_informed' as const,
                          label: 'Fire services informed',
                        },
                        {
                          flag: 'ambulance_called' as const,
                          time: 'ambulance_time_informed' as const,
                          label: 'Ambulance informed',
                        },
                      ] as const
                    ).map((svc) => {
                      const on = Boolean(form[svc.flag]);
                      return (
                        <div key={svc.flag} className="p-3 flex flex-wrap items-end gap-3">
                          <label className="flex items-center gap-2 min-w-44 pb-2">
                            <input
                              type="checkbox"
                              className="rounded border"
                              checked={on}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setForm((f) => ({
                                  ...f,
                                  [svc.flag]: checked,
                                  [svc.time]: checked
                                    ? f[svc.time] || nowHm()
                                    : '',
                                }));
                              }}
                            />
                            <span className="text-sm font-medium">{svc.label}</span>
                          </label>
                          <div className="space-y-1">
                            <Label className="text-xs">Time informed *</Label>
                            <Input
                              type="time"
                              className="w-32"
                              disabled={!on}
                              value={form[svc.time]}
                              onChange={(e) =>
                                setForm((f) => ({ ...f, [svc.time]: e.target.value }))
                              }
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
                <div className="space-y-1">
                  <Label>Details of Incident</Label>
                  <Textarea rows={4} value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} />
                </div>
                <div className="space-y-1">
                  <Label>Action taken <span className="text-destructive">*</span></Label>
                  <Textarea
                    rows={3}
                    value={form.action_taken}
                    maxLength={5000}
                    onChange={(e) => setForm((f) => ({ ...f, action_taken: e.target.value }))}
                  />
                </div>
                <SignaturePad
                  label="Staff digital signature *"
                  value={form.signature_data}
                  onChange={(v) => setForm((f) => ({ ...f, signature_data: v || '' }))}
                />
                <p className="text-xs text-muted-foreground">
                  Checked By and the reviewer&apos;s signature are added by the manager when they review the submitted report.
                </p>
                <div className="space-y-1">
                  <Label>Site <span className="text-destructive">*</span></Label>
                  <SearchableSelect
                    value={form.site_id}
                    onChange={(v) => setForm((f) => ({ ...f, site_id: v }))}
                    options={sites.map((s) => ({ value: String(s.id), label: s.name }))}
                    placeholder="Select site"
                    searchPlaceholder="Search sites…"
                    emptyText="No matching sites"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <Label>Latitude</Label>
                    <Input value={form.latitude} onChange={(e) => setForm((f) => ({ ...f, latitude: e.target.value }))} />
                  </div>
                  <div className="space-y-1">
                    <Label>Longitude</Label>
                    <Input value={form.longitude} onChange={(e) => setForm((f) => ({ ...f, longitude: e.target.value }))} />
                  </div>
                </div>
                {!editing ? (
                  <div className="space-y-1">
                    <Label>Photos</Label>
                    <Input
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={(e) => setPhotoFiles(Array.from(e.target.files ?? []))}
                    />
                    {photoFiles.length > 0 ? (
                      <p className="text-xs text-muted-foreground">{photoFiles.length} file(s) selected</p>
                    ) : null}
                  </div>
                ) : null}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setOpen(false)} disabled={saving}>
                  Cancel
                </Button>
                {!editing || editing.status === 'open' ? (
                  <>
                    <Button variant="outline" onClick={() => void persist(false)} disabled={saving}>
                      Save draft
                    </Button>
                    <Button onClick={() => void persist(true)} disabled={saving}>
                      Submit for Manager
                    </Button>
                  </>
                ) : (
                  <Button onClick={() => void persist(false)} disabled={saving}>
                    Save changes
                  </Button>
                )}
              </DialogFooter>
            </DialogContent>
          </Dialog>

          <Dialog
            open={!!detail}
            onOpenChange={(o) => {
              if (!o) {
                setDetail(null);
                setReview({ checked_by: '', reviewer_signature_data: '' });
              }
            }}
          >
            <DialogContent className="max-w-lg">
              <DialogHeader>
                <DialogTitle>Incident #{detail?.id}</DialogTitle>
              </DialogHeader>
              {detail ? (
                <div className="space-y-3 text-sm">
                  <p>
                    <span className="text-muted-foreground">Status:</span>{' '}
                    <span className="font-medium">{statusLabel(detail.status)}</span>
                  </p>
                  <p>
                    <span className="text-muted-foreground">Occurred:</span>{' '}
                    {new Date(detail.occurred_at).toLocaleString()}
                  </p>
                  <p>
                    <span className="text-muted-foreground">Site:</span> {detail.site_name || '—'}
                  </p>
                  <p>
                    <span className="text-muted-foreground">Location:</span>{' '}
                    {detail.latitude != null && detail.longitude != null
                      ? (locations[detail.id] === undefined
                        ? 'Looking up address…'
                        : locations[detail.id] || 'Address unavailable')
                      : '—'}
                  </p>
                  <p className="whitespace-pre-wrap border rounded-md p-3 bg-muted/30">{detail.notes}</p>
                  <div className="space-y-1">
                    <p className="text-muted-foreground">Emergency services informed</p>
                    <ul className="text-sm space-y-1 border rounded-md p-3 bg-muted/30">
                      {(
                        [
                          {
                            on: detail.police_called,
                            label: 'Police',
                            time: detail.police_time_informed,
                          },
                          {
                            on: detail.fire_brigade_called,
                            label: 'Fire services',
                            time: detail.fire_brigade_time_informed,
                          },
                          {
                            on: detail.ambulance_called,
                            label: 'Ambulance',
                            time: detail.ambulance_time_informed,
                          },
                        ] as const
                      )
                        .filter((s) => s.on)
                        .map((s) => (
                          <li key={s.label}>
                            {s.label}
                            {s.time ? ` · informed at ${s.time}` : ''}
                          </li>
                        ))}
                      {!detail.police_called &&
                      !detail.fire_brigade_called &&
                      !detail.ambulance_called ? (
                        <li className="text-muted-foreground">None</li>
                      ) : null}
                    </ul>
                  </div>
                  {detail.action_taken ? (
                    <div className="space-y-1">
                      <p className="text-muted-foreground">Action taken</p>
                      <p className="whitespace-pre-wrap border rounded-md p-3 bg-muted/30">{detail.action_taken}</p>
                    </div>
                  ) : null}
                  {detail.checked_by ? (
                    <p className="text-sm"><span className="text-muted-foreground">Checked By:</span> {detail.checked_by}</p>
                  ) : null}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {[
                      { label: "Reviewer's digital signature", data: detail.reviewer_signature_data },
                      { label: 'Staff digital signature', data: detail.signature_data },
                    ].map((sig) =>
                      sig.data?.startsWith('data:image') ? (
                        <div key={sig.label} className="space-y-1">
                          <p className="text-sm text-muted-foreground">{sig.label}</p>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={sig.data} alt={sig.label} className="max-h-32 rounded-md border bg-white object-contain" />
                        </div>
                      ) : null,
                    )}
                  </div>
                  {(detail.attachments || []).length > 0 ? (
                    <div className="space-y-1">
                      <p className="text-muted-foreground">Attachments</p>
                      <ul className="list-disc pl-5">
                        {detail.attachments!.map((a) => (
                          <li key={a.id}>
                            {a.url ? (
                              <button
                                type="button"
                                onClick={() => void openAttachment(a.url!)}
                                className="text-primary underline"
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
                  {canReviewRow(detail) ? (
                    <div className="space-y-3 rounded-md border p-3">
                      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Manager review &amp; approval
                      </p>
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
                      <Button onClick={submitReview} disabled={saving}>
                        Submit final report
                      </Button>
                    </div>
                  ) : isPending(detail.status) ? (
                    <p className="text-xs text-muted-foreground">Awaiting the manager&apos;s review and signature.</p>
                  ) : detail.reviewed_at ? (
                    <p className="text-xs text-muted-foreground">
                      Reviewed {new Date(detail.reviewed_at).toLocaleString()}
                      {detail.reviewed_by_name ? ` by ${detail.reviewed_by_name}` : ''}. This report is locked.
                    </p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2 pt-2">
                    {canEditRow(detail) ? (
                      <Button variant="outline" size="sm" onClick={() => openEdit(detail)}>
                        Edit
                      </Button>
                    ) : null}
                    {canStatusMod ? (
                      <div className="flex items-center gap-2">
                        <Label className="text-muted-foreground whitespace-nowrap">Change status</Label>
                        <Select
                          value={detail.status}
                          onValueChange={(v) => {
                            if (v !== detail.status) void setStatus(detail.id, v);
                          }}
                        >
                          <SelectTrigger className="w-40">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {STATUS_OPTIONS.map((s) => (
                              // "Reviewed" is only reachable through the manager's review step.
                              <SelectItem
                                key={s.value}
                                value={s.value}
                                disabled={s.value === 'reviewed' && !['reviewed'].includes(detail.status)}
                              >
                                {s.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    ) : null}
                    <Pill dot tone={statusTone(detail.status)}>
                      {statusLabel(detail.status)}
                    </Pill>
                    <Button variant="outline" size="sm" className="ml-auto" onClick={() => void viewPdf(detail.id)}>
                      <FileText className="size-4 mr-1" />
                      View PDF
                    </Button>
                  </div>
                </div>
              ) : null}
            </DialogContent>
          </Dialog>
        </ModulePage>
        </ModuleGuard>
      </AppShell>
    </ProtectedRoute>
  );
}
