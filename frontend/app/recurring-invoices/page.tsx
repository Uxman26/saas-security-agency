'use client';

import { useRef, useCallback, useEffect, useMemo, useState } from 'react';
import { RecordNavButtons, recordNeighbours } from '@/components/record-nav';
import Link from 'next/link';
import {
  Ban,
  CalendarClock,
  CalendarDays,
  Coins,
  FileText,
  Pause,
  Pencil,
  Play,
  Plus,
  Repeat,
  StickyNote,
  Trash2,
  Users,
} from 'lucide-react';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ModulePage } from '@/components/module-layout';
import {
  DashboardHeader,
  FilterBar,
  FilterField,
  ResultsCard,
  RowActionsMenu,
  StatCards,
  type ResultsView,
  type RowAction,
  type StatCardSpec,
} from '@/components/module-dashboard';
import {
  CurrencySelect,
  INVOICE_DIALOG_BODY_CLASS,
  INVOICE_DIALOG_CONTENT_CLASS,
  InvoiceDialogHeader,
  InvoiceFieldLabel,
  InvoiceFormCard,
  InvoiceTotals,
  LineItemsEditor,
  emptyLine,
  invoiceTotals,
  isBlankLine,
  lineAmount,
  type FormLine,
} from '@/components/invoices/invoice-form-dialog';
import { BulkActionBar, BulkDeleteButton, RowCheckbox, SelectAllCheckbox, useBulkSelection } from '@/components/bulk-select';
import { api } from '@/lib/api';
import { formatInvoiceMoney } from '@/lib/invoice-currency';
import { invoiceStatusColors } from '@/lib/invoice-status-colors';
import { formatDateUK, localDateKey } from '@/lib/date-format';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { useAuth } from '@/contexts/auth-context';
import { canModule } from '@/lib/permissions';
import type { Client, RecurringInvoice, Site } from '@/lib/types';

type Status = 'active' | 'paused' | 'cancelled' | 'ended';
type Frequency = 'weekly' | 'monthly' | 'quarterly';

/** A line as stored in template_json and read by the server when it raises each invoice. */
type TemplateLine = {
  site_id?: number;
  description?: string;
  service_detail?: string;
  shift_start?: string;
  shift_end?: string;
  break_minutes?: number;
  quantity?: number;
  hours?: number;
  rate?: number;
  amount?: number;
};

type FormState = {
  client_id: string;
  site_id: string;
  frequency: Frequency;
  day_of_month: string;
  start_date: string;
  end_date: string;
  tax_rate: string;
  currency: string;
  notes: string;
  /** '0' = invoices are for the month they are raised in, '-1' = the month before. */
  billing_month_offset: string;
  lines: FormLine[];
};

const emptyForm = (): FormState => ({
  client_id: '',
  site_id: '',
  frequency: 'monthly',
  day_of_month: '1',
  start_date: localDateKey(),
  end_date: '',
  tax_rate: '20',
  currency: 'GBP',
  notes: '',
  // Work is usually billed once its month is over.
  billing_month_offset: '-1',
  lines: [{ ...emptyLine(), description: 'Recurring service' }],
});

/** Badge colours borrowed from the invoice list so both pages read alike. */
const STATUS_META: Record<Status, { label: string; palette: string }> = {
  active: { label: 'Active', palette: 'paid' },
  paused: { label: 'Paused', palette: 'partial' },
  cancelled: { label: 'Cancelled', palette: 'cancelled' },
  ended: { label: 'Ended', palette: 'draft' },
};

const FREQUENCY_LABEL: Record<Frequency, string> = { weekly: 'Weekly', monthly: 'Monthly', quarterly: 'Quarterly' };

/** How many runs a frequency makes in an average month, for the monthly value card. */
const PER_MONTH: Record<Frequency, number> = { weekly: 52 / 12, monthly: 1, quarterly: 1 / 3 };

const statusOf = (r: RecurringInvoice): Status =>
  (['active', 'paused', 'cancelled', 'ended'] as const).includes(r.status as Status) ? (r.status as Status) : 'active';

const frequencyOf = (r: RecurringInvoice): Frequency =>
  r.frequency === 'weekly' || r.frequency === 'quarterly' ? r.frequency : 'monthly';

function parseTemplate(raw?: string | null): TemplateLine[] {
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [];
  } catch {
    return [];
  }
}

/** The line amount the server will charge: typed amount, else hours × rate. */
const templateLineAmount = (l: TemplateLine) => Number(l.amount) || (Number(l.hours) || 0) * (Number(l.rate) || 0);

/** Subtotal, tax and total of one run, worked out as the invoice will be. */
function scheduleTotals(r: RecurringInvoice) {
  const subtotal = Math.round(parseTemplate(r.template_json).reduce((n, l) => n + templateLineAmount(l), 0) * 100) / 100;
  const tax = Math.round(subtotal * (Number(r.tax_rate) || 0)) / 100;
  return { subtotal, tax, total: Math.round((subtotal + tax) * 100) / 100 };
}

const lineFromTemplate = (l: TemplateLine): FormLine => ({
  ...emptyLine(),
  site_id: l.site_id ? String(l.site_id) : '',
  description: l.description ?? '',
  service_detail: l.service_detail ?? '',
  shift_start: l.shift_start ?? '',
  shift_end: l.shift_end ?? '',
  break_minutes: l.break_minutes ? String(l.break_minutes) : '',
  quantity: l.quantity ? String(l.quantity) : '',
  hours: l.hours ? String(l.hours) : '',
  rate: l.rate ? String(l.rate) : '',
  amount: l.rate ? '' : l.amount != null ? String(l.amount) : '',
});

const templateFromLine = (l: FormLine): TemplateLine => {
  const pos = (v: string) => (parseFloat(v) > 0 ? parseFloat(v) : undefined);
  return {
    ...(l.site_id ? { site_id: Number(l.site_id) } : {}),
    description: l.description.trim() || 'Service',
    ...(l.service_detail.trim() ? { service_detail: l.service_detail.trim() } : {}),
    ...(l.shift_start ? { shift_start: l.shift_start } : {}),
    ...(l.shift_end ? { shift_end: l.shift_end } : {}),
    ...(parseInt(l.break_minutes, 10) ? { break_minutes: parseInt(l.break_minutes, 10) } : {}),
    quantity: pos(l.quantity) ?? 1,
    hours: pos(l.hours) ?? 0,
    rate: pos(l.rate) ?? 0,
    amount: lineAmount(l),
  };
};

export default function RecurringInvoicesPage() {
  const { user } = useAuth();
  const canWrite = canModule(user, 'recurring_invoices', 'create');
  const canEdit = canModule(user, 'recurring_invoices', 'edit');
  const canDelete = canModule(user, 'recurring_invoices', 'delete');

  const [rows, setRows] = useState<RecurringInvoice[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [loading, setLoading] = useState(true);
  const [formOpen, setFormOpen] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [listTab, setListTab] = useState<'all' | Status>('all');
  const [search, setSearch] = useState('');
  const [frequencyFilter, setFrequencyFilter] = useState<'all' | Frequency>('all');
  const [resultsView, setResultsView] = useState<ResultsView>('list');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [ri, c, s] = await Promise.all([
        api.recurringInvoices.list(),
        api.clients.list().catch(() => []),
        api.sites.list().catch(() => []),
      ]);
      setRows(ri);
      setClients(c);
      setSites(s);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const clientName = useCallback((id?: number | null) => clients.find((c) => c.id === id)?.name || '—', [clients]);
  const siteName = useCallback((id?: number | null) => (id ? sites.find((s) => s.id === id)?.name ?? null : null), [sites]);

  const counts = useMemo(() => {
    const by = (s: Status) => rows.filter((r) => statusOf(r) === s).length;
    return { all: rows.length, active: by('active'), paused: by('paused'), cancelled: by('cancelled'), ended: by('ended') };
  }, [rows]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows
      .filter((r) => listTab === 'all' || statusOf(r) === listTab)
      .filter((r) => frequencyFilter === 'all' || frequencyOf(r) === frequencyFilter)
      .filter((r) => {
        if (!q) return true;
        const lines = parseTemplate(r.template_json)
          .map((l) => `${l.description ?? ''} ${l.service_detail ?? ''}`)
          .join(' ');
        return `${clientName(r.client_id)} ${siteName(r.site_id) ?? ''} ${r.notes ?? ''} ${lines} ${STATUS_META[statusOf(r)].label}`
          .toLowerCase()
          .includes(q);
      });
  }, [rows, listTab, frequencyFilter, search, clientName, siteName]);

  const active = rows.filter((r) => statusOf(r) === 'active');
  const monthlyValue = Math.round(active.reduce((n, r) => n + scheduleTotals(r).total * PER_MONTH[frequencyOf(r)], 0) * 100) / 100;
  const nextRun = active
    .map((r) => r.next_run)
    .filter((d): d is string => !!d)
    .sort()[0];
  const gbp = (n: number) => formatInvoiceMoney(n, 'GBP');

  /** Same five-card row as the invoice dashboard. */
  const statCards: StatCardSpec[] = [
    {
      key: 'active',
      label: 'Active schedules',
      value: counts.active,
      icon: Repeat,
      tone: 'positive',
      action: counts.active ? { label: 'View', onClick: () => setListTab('active') } : undefined,
    },
    {
      key: 'value',
      label: 'Monthly value',
      value: gbp(monthlyValue),
      icon: Coins,
      tone: 'neutral',
      caption: 'Active schedules, inc tax',
    },
    {
      key: 'next',
      label: 'Next run',
      value: nextRun ? formatDateUK(nextRun) : '—',
      icon: CalendarClock,
      tone: 'info',
    },
    {
      key: 'paused',
      label: 'Paused',
      value: counts.paused,
      icon: Pause,
      tone: 'warning',
      action: counts.paused ? { label: 'View', onClick: () => setListTab('paused') } : undefined,
    },
    {
      key: 'cancelled',
      label: 'Cancelled',
      value: counts.cancelled + counts.ended,
      icon: Ban,
      tone: 'muted',
      action: counts.cancelled ? { label: 'View', onClick: () => setListTab('cancelled') } : undefined,
    },
  ];

  const selection = useBulkSelection(useMemo(() => visible.map((r) => r.id), [visible]));
  const visibleIds = useMemo(() => visible.map((r) => r.id), [visible]);

  const openCreate = () => {
    setEditId(null);
    setForm(emptyForm());
    setFormOpen(true);
  };

  // What the form held when a schedule was opened, so Previous / Next can warn before
  // dropping unsaved changes.
  const openedForm = useRef('');
  const openEdit = (r: RecurringInvoice) => {
    const lines = parseTemplate(r.template_json).map(lineFromTemplate);
    setEditId(r.id);
    const next = {
      client_id: r.client_id ? String(r.client_id) : '',
      site_id: r.site_id ? String(r.site_id) : '',
      frequency: frequencyOf(r),
      day_of_month: String(r.day_of_month || 1),
      start_date: r.start_date ?? localDateKey(),
      end_date: r.end_date ?? '',
      tax_rate: String(r.tax_rate ?? 0),
      currency: r.currency || 'GBP',
      notes: r.notes ?? '',
      billing_month_offset: String(r.billing_month_offset ?? 0),
      lines: lines.length ? lines : [emptyLine()],
    };
    openedForm.current = JSON.stringify(next);
    setForm(next);
    setFormOpen(true);
  };
  const editNav = (() => {
    if (!editId) return null;
    const { prev, next, index, total } = recordNeighbours(visibleIds, editId);
    const go = (id: number | null) => {
      const r = id != null ? visible.find((x) => x.id === id) : undefined;
      if (!r) return null;
      return () => {
        if (JSON.stringify(form) !== openedForm.current && !window.confirm('Discard your unsaved changes to this schedule?')) return;
        openEdit(r);
      };
    };
    return <RecordNavButtons noun="schedule" index={index} total={total} onPrev={go(prev)} onNext={go(next)} />;
  })();

  const setStatus = async (r: RecurringInvoice, status: Status) => {
    try {
      await api.recurringInvoices.setStatus(r.id, status);
      toast.success(`Schedule for ${clientName(r.client_id)} ${STATUS_META[status].label.toLowerCase()}`);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not update the schedule');
    }
  };

  const remove = async (r: RecurringInvoice) => {
    if (!window.confirm(`Delete the schedule for ${clientName(r.client_id)}? Invoices it already raised are kept.`)) return;
    try {
      await api.recurringInvoices.delete(r.id);
      toast.success('Recurring invoice deleted');
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not delete the schedule');
    }
  };

  const formTotals = invoiceTotals(form.lines, form.tax_rate);
  const money = (n: number) => formatInvoiceMoney(n, form.currency);

  const submit = async () => {
    if (!form.client_id) return toast.error('Select a client');
    const lines = form.lines.filter((l) => !isBlankLine(l));
    if (lines.length === 0) return toast.error('Add at least one line');
    if (lines.some((l) => !(lineAmount(l) > 0))) return toast.error('Every line needs an amount (or hours and a rate)');
    if (form.end_date && form.end_date < form.start_date) return toast.error('The end date is before the start date');
    const tax = form.tax_rate.trim() === '' ? 0 : Number(form.tax_rate);
    if (!Number.isFinite(tax) || tax < 0 || tax > 100) return toast.error('Tax must be between 0% and 100%');
    const siteId = form.site_id ? Number(form.site_id) : null;
    const body = {
      client_id: Number(form.client_id),
      site_id: siteId,
      frequency: form.frequency,
      day_of_month: Math.min(28, Math.max(1, Number(form.day_of_month) || 1)),
      start_date: form.start_date,
      end_date: form.end_date || null,
      tax_rate: tax,
      notes: form.notes.trim() || null,
      template_json: JSON.stringify(lines.map(templateFromLine)),
      currency: form.currency,
      billing_month_offset: Number(form.billing_month_offset),
    };
    setSaving(true);
    try {
      if (editId) {
        await api.recurringInvoices.update(editId, body);
        toast.success('Schedule updated');
      } else {
        await api.recurringInvoices.create({ ...body, status: 'active' });
        toast.success('Recurring invoice created');
      }
      setFormOpen(false);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const clientOptions = useMemo(
    () => clients.map((c) => ({ value: String(c.id), label: c.name })).sort((a, b) => a.label.localeCompare(b.label)),
    [clients]
  );
  const siteOptions = useMemo(
    () =>
      sites
        .filter((s) => !form.client_id || String(s.client_id) === form.client_id)
        .map((s) => ({ value: String(s.id), label: s.name }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [sites, form.client_id]
  );

  const rowActions = (r: RecurringInvoice): RowAction[] => {
    const st = statusOf(r);
    const live = st === 'active' || st === 'paused';
    return [
      { label: 'Edit schedule', icon: Pencil, onSelect: () => openEdit(r), disabled: !canEdit },
      st === 'active'
        ? { label: 'Pause', icon: Pause, onSelect: () => void setStatus(r, 'paused'), disabled: !canEdit }
        : { label: 'Resume', icon: Play, onSelect: () => void setStatus(r, 'active'), disabled: !canEdit || st !== 'paused' },
      { label: 'Cancel schedule', icon: Ban, onSelect: () => void setStatus(r, 'cancelled'), disabled: !canEdit || !live },
      { label: 'Delete', icon: Trash2, onSelect: () => void remove(r), destructive: true, disabled: !canDelete },
    ];
  };

  const statusBadge = (r: RecurringInvoice) => {
    const meta = STATUS_META[statusOf(r)];
    const c = invoiceStatusColors(meta.palette);
    return (
      <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium', c.badge)}>
        <span className={cn('size-1.5 rounded-full', c.dot)} />
        {meta.label}
      </span>
    );
  };

  const scheduleText = (r: RecurringInvoice) => {
    const f = frequencyOf(r);
    return f === 'weekly' ? 'Weekly' : `${FREQUENCY_LABEL[f]} on day ${r.day_of_month || 1}`;
  };

  const lastInvoiceLink = (r: RecurringInvoice) =>
    r.last_invoice_id ? (
      <Link href={`/invoices/${r.last_invoice_id}/view`} className="text-xs text-primary hover:underline" onClick={(e) => e.stopPropagation()}>
        Last invoice
      </Link>
    ) : null;

  return (
    <ProtectedRoute>
      <AppShell>
        <ModulePage>
          <DashboardHeader
            title="Recurring Invoices"
            description="Schedule automatic invoice generation for clients and sites. Creating a schedule does not change an invoice that was already raised."
            actions={
              canWrite ? (
                <Button onClick={openCreate}>
                  <Plus className="size-4 me-1" /> New schedule
                </Button>
              ) : null
            }
          />

          <StatCards cards={statCards} />

          <div className="dash-scroll-x flex gap-2 overflow-x-auto border-b pb-3 [&>*]:shrink-0">
            {(
              [
                ['all', `All schedules (${counts.all})`],
                ['active', `Active (${counts.active})`],
                ['paused', `Paused (${counts.paused})`],
                ['cancelled', `Cancelled (${counts.cancelled})`],
                ...(counts.ended ? ([['ended', `Ended (${counts.ended})`]] as const) : []),
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setListTab(id)}
                className={cn(
                  'rounded-full px-4 py-1.5 text-sm font-medium transition-colors',
                  listTab === id ? 'bg-primary text-primary-foreground shadow-sm' : 'bg-muted text-muted-foreground hover:bg-muted/80'
                )}
              >
                {label}
              </button>
            ))}
          </div>

          <FilterBar
            showClear={Boolean(search) || frequencyFilter !== 'all'}
            onClear={() => {
              setSearch('');
              setFrequencyFilter('all');
            }}
          >
            <FilterField label="Search" className="min-w-[220px] flex-1">
              <Input placeholder="Client, site, line or note…" value={search} onChange={(e) => setSearch(e.target.value)} />
            </FilterField>
            <FilterField label="Frequency">
              <Select value={frequencyFilter} onValueChange={(v) => setFrequencyFilter(v as typeof frequencyFilter)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All frequencies</SelectItem>
                  {(Object.keys(FREQUENCY_LABEL) as Frequency[]).map((f) => (
                    <SelectItem key={f} value={f}>
                      {FREQUENCY_LABEL[f]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FilterField>
          </FilterBar>

          <ResultsCard title="Schedules" count={visible.length} view={resultsView} onViewChange={setResultsView}>
            <div className="p-4">
              {loading ? (
                <div className="py-12 text-center text-muted-foreground">Loading…</div>
              ) : visible.length === 0 ? (
                <div className="py-12 text-center text-muted-foreground">
                  {rows.length ? 'No schedules match.' : 'No recurring invoices yet. Use "New schedule" to create one.'}
                </div>
              ) : null}
              {!loading && visible.length > 0 && canDelete ? (
                <BulkActionBar selection={selection} noun="recurring invoice" allIds={visibleIds}>
                  <BulkDeleteButton
                    selection={selection}
                    noun="recurring invoice"
                    deleteOne={(id) => api.recurringInvoices.delete(id)}
                    onDone={() => void load()}
                    description="Invoices already raised are kept. Any the server won't allow are skipped and listed afterwards. This cannot be undone."
                  />
                </BulkActionBar>
              ) : null}
              {loading || visible.length === 0 ? null : resultsView === 'cards' ? (
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {visible.map((r) => {
                    const t = scheduleTotals(r);
                    return (
                      <div
                        key={r.id}
                        className={cn('rounded-lg border p-4', canEdit && 'cursor-pointer hover:border-primary/40')}
                        onClick={() => canEdit && openEdit(r)}
                      >
                        <div className="flex items-start justify-between gap-2">
                          {canDelete ? (
                            <span onClick={(e) => e.stopPropagation()}>
                              <RowCheckbox selection={selection} id={r.id} label={`Select recurring invoice ${r.id}`} />
                            </span>
                          ) : null}
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-medium">{clientName(r.client_id)}</p>
                            <p className="truncate text-sm text-muted-foreground">{siteName(r.site_id) ?? scheduleText(r)}</p>
                          </div>
                          {statusBadge(r)}
                        </div>
                        <p className="mt-3 text-xl font-bold tabular-nums">{formatInvoiceMoney(t.total, r.currency || 'GBP')}</p>
                        <p className="text-xs text-muted-foreground">
                          {scheduleText(r)} · next {r.next_run ? formatDateUK(r.next_run) : '—'}
                        </p>
                        <div className="mt-3 flex items-center justify-between gap-1" onClick={(e) => e.stopPropagation()}>
                          {lastInvoiceLink(r) ?? <span />}
                          <RowActionsMenu actions={rowActions(r)} label={`Schedule ${r.id} actions`} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        {canDelete ? (
                          <TableHead className="w-8">
                            <SelectAllCheckbox selection={selection} ids={visibleIds} />
                          </TableHead>
                        ) : null}
                        <TableHead>Client</TableHead>
                        <TableHead>Schedule</TableHead>
                        <TableHead>Next run</TableHead>
                        <TableHead className="text-end">Amount</TableHead>
                        <TableHead>Tax</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-end">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {visible.map((r) => {
                        const t = scheduleTotals(r);
                        return (
                          <TableRow
                            key={r.id}
                            className={cn(canEdit && 'cursor-pointer')}
                            title={canEdit ? 'Click to edit the schedule' : undefined}
                            onClick={() => canEdit && openEdit(r)}
                          >
                            {canDelete ? (
                              <TableCell className="w-8" onClick={(e) => e.stopPropagation()}>
                                <RowCheckbox selection={selection} id={r.id} label={`Select recurring invoice ${r.id}`} />
                              </TableCell>
                            ) : null}
                            <TableCell>
                              <div className="font-medium">{clientName(r.client_id)}</div>
                              {siteName(r.site_id) ? <div className="text-xs text-muted-foreground">{siteName(r.site_id)}</div> : null}
                            </TableCell>
                            <TableCell className="whitespace-nowrap">
                              <div>{scheduleText(r)}</div>
                              {r.end_date ? <div className="text-xs text-muted-foreground">Until {formatDateUK(r.end_date)}</div> : null}
                            </TableCell>
                            <TableCell className="whitespace-nowrap">
                              {statusOf(r) === 'active' && r.next_run ? formatDateUK(r.next_run) : '—'}
                              <div>{lastInvoiceLink(r)}</div>
                            </TableCell>
                            <TableCell className="text-end whitespace-nowrap font-medium tabular-nums">
                              {formatInvoiceMoney(t.total, r.currency || 'GBP')}
                              <div className="text-xs font-normal text-muted-foreground">
                                {formatInvoiceMoney(t.subtotal, r.currency || 'GBP')} + tax
                              </div>
                            </TableCell>
                            <TableCell className="whitespace-nowrap">{Number(r.tax_rate) || 0}%</TableCell>
                            <TableCell>{statusBadge(r)}</TableCell>
                            <TableCell className="text-end" onClick={(e) => e.stopPropagation()}>
                              <div className="flex items-center justify-end gap-1">
                                {canEdit && statusOf(r) === 'active' ? (
                                  <Button size="sm" variant="outline" onClick={() => void setStatus(r, 'paused')}>
                                    <Pause className="size-3.5" /> Pause
                                  </Button>
                                ) : canEdit && statusOf(r) === 'paused' ? (
                                  <Button size="sm" variant="outline" onClick={() => void setStatus(r, 'active')}>
                                    <Play className="size-3.5" /> Resume
                                  </Button>
                                ) : null}
                                <RowActionsMenu actions={rowActions(r)} label={`Schedule ${r.id} actions`} />
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>
          </ResultsCard>

          <Dialog open={formOpen} onOpenChange={(o) => !saving && setFormOpen(o)}>
            <DialogContent className={INVOICE_DIALOG_CONTENT_CLASS}>
              <InvoiceDialogHeader
                icon={Repeat}
                title={editId ? 'Edit recurring invoice' : 'New recurring invoice'}
                description="Each run raises an invoice from these lines. Changing a schedule never alters invoices already raised."
              />
              <div className={INVOICE_DIALOG_BODY_CLASS}>
                {editNav ? <div className="flex justify-end">{editNav}</div> : null}
                <InvoiceFormCard title="Bill to" icon={Users} bodyClassName="grid gap-3 p-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <InvoiceFieldLabel icon={Users} required>
                      Client
                    </InvoiceFieldLabel>
                    <SearchableSelect
                      value={form.client_id}
                      onChange={(v) => setForm((f) => ({ ...f, client_id: v, site_id: '' }))}
                      options={clientOptions}
                      placeholder="Select client"
                      searchPlaceholder="Search clients…"
                    />
                  </div>
                  <div className="space-y-2">
                    <InvoiceFieldLabel icon={FileText}>Site (optional)</InvoiceFieldLabel>
                    <SearchableSelect
                      value={form.site_id}
                      onChange={(v) => setForm((f) => ({ ...f, site_id: v }))}
                      options={siteOptions}
                      noneOption={{ value: '', label: 'No site' }}
                      placeholder="No site"
                      searchPlaceholder="Search sites…"
                    />
                  </div>
                </InvoiceFormCard>

                <InvoiceFormCard title="Schedule" icon={CalendarClock} bodyClassName="grid grid-cols-2 gap-3 p-4 sm:grid-cols-4">
                  <div className="space-y-2">
                    <InvoiceFieldLabel icon={Repeat}>Frequency</InvoiceFieldLabel>
                    <Select value={form.frequency} onValueChange={(v) => setForm((f) => ({ ...f, frequency: v as Frequency }))}>
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(Object.keys(FREQUENCY_LABEL) as Frequency[]).map((f) => (
                          <SelectItem key={f} value={f}>
                            {FREQUENCY_LABEL[f]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <InvoiceFieldLabel icon={CalendarDays}>Day of month</InvoiceFieldLabel>
                    <Input
                      type="number"
                      min={1}
                      max={28}
                      disabled={form.frequency === 'weekly'}
                      title={form.frequency === 'weekly' ? 'Weekly runs repeat every 7 days from the start date' : undefined}
                      value={form.day_of_month}
                      onChange={(e) => setForm((f) => ({ ...f, day_of_month: e.target.value }))}
                    />
                  </div>
                  <div className="space-y-2">
                    <InvoiceFieldLabel icon={CalendarDays} required>
                      First run
                    </InvoiceFieldLabel>
                    <Input type="date" value={form.start_date} onChange={(e) => setForm((f) => ({ ...f, start_date: e.target.value }))} />
                  </div>
                  <div className="space-y-2">
                    <InvoiceFieldLabel icon={CalendarDays}>End date (optional)</InvoiceFieldLabel>
                    <Input type="date" value={form.end_date} onChange={(e) => setForm((f) => ({ ...f, end_date: e.target.value }))} />
                  </div>
                </InvoiceFormCard>

                <InvoiceFormCard title="Invoice month, tax & currency" icon={Coins} bodyClassName="grid gap-3 p-4 sm:grid-cols-3">
                  <div className="space-y-2">
                    <InvoiceFieldLabel icon={CalendarDays}>Invoice month</InvoiceFieldLabel>
                    <Select
                      value={form.billing_month_offset}
                      onValueChange={(v) => setForm((f) => ({ ...f, billing_month_offset: v }))}
                    >
                      <SelectTrigger className="w-full" aria-label="Invoice month">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="-1">Month before the run</SelectItem>
                        <SelectItem value="0">Month of the run</SelectItem>
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">
                      The month each invoice is for. It can be changed on any invoice afterwards.
                    </p>
                  </div>
                  <div className="space-y-2">
                    <InvoiceFieldLabel icon={Coins}>Tax %</InvoiceFieldLabel>
                    <Input
                      type="number"
                      min={0}
                      max={100}
                      step="0.01"
                      value={form.tax_rate}
                      onChange={(e) => setForm((f) => ({ ...f, tax_rate: e.target.value }))}
                    />
                  </div>
                  <div className="space-y-2">
                    <InvoiceFieldLabel icon={Coins}>Currency</InvoiceFieldLabel>
                    <CurrencySelect value={form.currency} onChange={(v) => setForm((f) => ({ ...f, currency: v }))} />
                  </div>
                </InvoiceFormCard>

                <LineItemsEditor
                  lines={form.lines}
                  onChange={(updater) => setForm((f) => ({ ...f, lines: updater(f.lines) }))}
                  showSite
                  showStaff={false}
                  showDate={false}
                  siteOptions={siteOptions}
                  guardOptions={[]}
                  money={money}
                  hint="Each run's invoice gets these lines, dated for that run."
                />

                <InvoiceTotals subtotal={formTotals.subtotal} tax={formTotals.tax} money={money} label="Each invoice" />

                <InvoiceFormCard title="Notes" icon={StickyNote} bodyClassName="p-4">
                  <Textarea
                    rows={2}
                    placeholder="Printed on each invoice (optional)"
                    value={form.notes}
                    onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                  />
                </InvoiceFormCard>

                <div className="flex justify-end gap-2">
                  <Button variant="outline" onClick={() => setFormOpen(false)} disabled={saving}>
                    Cancel
                  </Button>
                  <Button onClick={() => void submit()} disabled={saving}>
                    {saving ? 'Saving…' : editId ? 'Save schedule' : 'Create schedule'}
                  </Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>
        </ModulePage>
      </AppShell>
    </ProtectedRoute>
  );
}
