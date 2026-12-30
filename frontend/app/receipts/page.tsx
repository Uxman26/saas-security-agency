'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BellRing,
  CalendarDays,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  ExternalLink,
  FilePlus2,
  Mail,
  MoreHorizontal,
  Pencil,
  PieChart,
  ReceiptText,
  Search,
  Tag,
  Trash2,
  UserRound,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { ModulePage } from '@/components/module-layout';
import { AddressFields } from '@/components/address-fields';
import { SendDocumentDialog, type SendDocumentRequest } from '@/components/finance/send-document-dialog';
import { RecordNavButtons, recordNeighbours } from '@/components/record-nav';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { StatCards, type StatCardSpec } from '@/components/module-dashboard';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/contexts/auth-context';
import { api } from '@/lib/api';
import { canModule } from '@/lib/permissions';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { downloadBlob } from '@/lib/download-blob';
import { formatDateUK, localDateKey } from '@/lib/date-format';
import { CLIENT_BILLING_KEYS, EMPTY_ADDRESS, STD_ADDRESS_KEYS, readAddress, writeAddress, type AddressValue } from '@/lib/address';
import { DEFAULT_COUNTRY } from '@/lib/countries';
import { INVOICE_CURRENCIES, formatInvoiceMoney } from '@/lib/invoice-currency';
import { METHOD_LABELS, PAYMENT_METHODS } from '@/lib/payment-methods';
import { invoiceStatusColors } from '@/lib/invoice-status-colors';
import {
  InvoiceBankSelect,
  LineItemsEditor,
  emptyLine,
  invoiceTotals,
  isBlankLine,
  lineAmount,
  type FormLine,
} from '@/components/invoices/invoice-form-dialog';
import type { Client, CustomReceipt, CustomReceiptInput, CustomReceiptStatus, InvoiceReceiptRow } from '@/lib/types';

type RowStatus = 'paid' | 'part_paid' | 'pending' | 'overdue';

/** Fields both kinds of receipt share in the list. */
type RowBase = {
  key: string;
  reference: string;
  customer: string;
  email: string | null;
  paidOn: string | null;
  /** Total the receipt is for. */
  amount: number;
  /** Received so far. */
  received: number;
  /** Still to pay. */
  balance: number;
  dueDate: string | null;
  currency: string;
  status: RowStatus;
  /** When the receipt was last emailed to the customer. */
  sentAt: string | null;
  /** A custom receipt nobody has been sent yet: listed first. */
  draft: boolean;
};

/** Both kinds of receipt in one list. */
type Row = (RowBase & { kind: 'invoice'; data: InvoiceReceiptRow }) | (RowBase & { kind: 'custom'; data: CustomReceipt });

/** A saved receipt line, back in the invoice line editor's shape. */
const lineFromItem = (i: CustomReceipt['items'][number]): FormLine => ({
  ...emptyLine(),
  description: i.description ?? '',
  service_detail: i.service_detail ?? '',
  shift_date: i.date ?? '',
  shift_start: i.start ?? '',
  shift_end: i.end ?? '',
  break_minutes: i.break_minutes ? String(i.break_minutes) : '',
  quantity: i.quantity ? String(i.quantity) : '',
  hours: i.hours ? String(i.hours) : '',
  rate: i.rate ? String(i.rate) : '',
  amount: i.rate ? '' : String(i.amount ?? ''),
});

const numOrNull = (v: string) => (parseFloat(v) > 0 ? parseFloat(v) : null);

/** The line as the API takes it; the amount is worked out the way invoices work it out. */
const itemFromLine = (l: FormLine): CustomReceipt['items'][number] => ({
  description: l.description.trim(),
  service_detail: l.service_detail.trim() || null,
  date: l.shift_date || null,
  start: l.shift_start || null,
  end: l.shift_end || null,
  break_minutes: parseInt(l.break_minutes, 10) || null,
  quantity: numOrNull(l.quantity),
  hours: numOrNull(l.hours),
  rate: numOrNull(l.rate),
  amount: lineAmount(l),
});

type FormState = {
  /** Typed receipt number; blank uses the next RCPT-0001 style number. */
  receipt_number: string;
  client_id: string;
  customer_name: string;
  customer_email: string;
  address: AddressValue;
  paid_on: string;
  payment_method: string;
  currency: string;
  items: FormLine[];
  /** VAT percentage; '' or 0 means no VAT. */
  tax_rate: string;
  status: CustomReceiptStatus;
  /** Received so far; only for part paid. */
  amount_paid: string;
  due_date: string;
  /** "co:<id>", "cl:<id>" or "" for the company default. */
  bank_account: string;
  notes: string;
};

const NO_CLIENT = 'none';

const emptyForm = (): FormState => ({
  receipt_number: '',
  client_id: NO_CLIENT,
  customer_name: '',
  customer_email: '',
  address: { ...EMPTY_ADDRESS, country: DEFAULT_COUNTRY },
  paid_on: localDateKey(),
  payment_method: 'bank_transfer',
  currency: 'GBP',
  items: [emptyLine()],
  tax_rate: '',
  status: 'paid',
  amount_paid: '',
  due_date: '',
  bank_account: '',
  notes: '',
});

/** Label and the invoice palette entry each receipt status borrows, so both lists read alike. */
const STATUS_META: Record<RowStatus, { label: string; palette: string }> = {
  paid: { label: 'Paid', palette: 'paid' },
  part_paid: { label: 'Part paid', palette: 'partial' },
  pending: { label: 'Pending', palette: 'sent' },
  overdue: { label: 'Overdue', palette: 'overdue' },
};

const STATUS_FILTERS: RowStatus[] = ['paid', 'part_paid', 'pending', 'overdue'];
type StatusFilter = RowStatus | 'all' | 'sent' | 'draft';

const matchesStatus = (r: Row, f: StatusFilter) =>
  f === 'all' || (f === 'sent' ? Boolean(r.sentAt) : f === 'draft' ? r.draft : r.status === f);

const rowPalette = (r: Row) => invoiceStatusColors(r.sentAt ? 'receipt_sent' : STATUS_META[r.status].palette);

function StatusBadge({ label, palette }: { label: string; palette: string }) {
  const c = invoiceStatusColors(palette);
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium', c.badge)}>
      <span className={cn('size-1.5 rounded-full', c.dot)} />
      {label}
    </span>
  );
}

export default function ReceiptsPage() {
  const { user } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const canCreate = canModule(user, 'receipts', 'create');
  const canEdit = canModule(user, 'receipts', 'edit');
  const canDelete = canModule(user, 'receipts', 'delete');
  const canSend = canModule(user, 'receipts', 'send');
  const canDownload = canModule(user, 'receipts', 'pdf_download');

  const [invoiceRows, setInvoiceRows] = useState<InvoiceReceiptRow[]>([]);
  const [customRows, setCustomRows] = useState<CustomReceipt[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<'all' | 'invoice' | 'custom'>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [customerFilter, setCustomerFilter] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sort, setSort] = useState<{ key: 'date' | 'number'; dir: 'asc' | 'desc' } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** The row whose details card is showing, and where to show it. */
  const [hover, setHover] = useState<{ key: string; x: number; y: number; up: boolean } | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [sendRequest, setSendRequest] = useState<SendDocumentRequest | null>(null);
  // The list row open in the receipt preview, for its Previous / Next buttons.
  const [openKey, setOpenKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.customerReceipts.list();
      setInvoiceRows(res.invoice_receipts);
      setCustomRows(res.custom_receipts);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not load receipts');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    api.clients.list().then(setClients).catch(() => {});
  }, [load]);

  // /custom-receipts lands here with ?custom=1, the way Custom Invoices opens its form.
  useEffect(() => {
    if (searchParams.get('custom') === '1' && canCreate) {
      setEditId(null);
      setForm(emptyForm());
      setFormOpen(true);
    }
  }, [searchParams, canCreate]);

  // Suggest the next number when a new receipt is opened or its client changes, the way
  // the invoice form does. Only an empty box or our own earlier suggestion is replaced.
  const [lastNumber, setLastNumber] = useState<string | null>(null);
  const suggestedNumber = useRef('');
  const formClient = form.client_id;
  useEffect(() => {
    if (!formOpen || editId) return;
    let cancelled = false;
    api.customerReceipts
      .nextNumber(formClient === NO_CLIENT ? null : Number(formClient))
      .then(({ next_number, last_number }) => {
        if (cancelled) return;
        setLastNumber(last_number);
        setForm((f) => {
          const current = f.receipt_number.trim();
          if (current && current !== suggestedNumber.current) return f;
          suggestedNumber.current = next_number;
          return { ...f, receipt_number: next_number };
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [formOpen, editId, formClient]);

  const allRows = useMemo<Row[]>(
    () => [
      ...invoiceRows.map((r): Row => ({
        kind: 'invoice',
        key: `i${r.invoice_id}`,
        reference: r.reference,
        customer: r.customer_name ?? '—',
        email: r.customer_email,
        paidOn: r.paid_on,
        // An invoice receipt is for the money received; what is left is the invoice's balance.
        amount: r.amount + r.balance,
        received: r.amount,
        balance: r.balance,
        dueDate: null,
        currency: r.currency,
        status: r.status,
        sentAt: r.sent_at,
        draft: false,
        data: r,
      })),
      ...customRows.map((r): Row => ({
        kind: 'custom',
        key: `c${r.id}`,
        reference: r.reference,
        customer: r.customer_name,
        email: r.customer_email,
        paidOn: r.paid_on,
        amount: r.amount,
        received: r.amount_paid,
        balance: r.balance,
        dueDate: r.due_date,
        currency: r.currency,
        status: r.status,
        sentAt: r.sent_at,
        // A reminder carries the receipt too, so the customer already has a copy.
        draft: !r.sent_at && !r.reminder_sent_at,
        data: r,
      })),
    ],
    [invoiceRows, customRows]
  );

  const rows = useMemo<Row[]>(() => {
    const q = query.trim().toLowerCase();
    return allRows
      .filter((r) => kind === 'all' || r.kind === kind)
      .filter((r) => matchesStatus(r, statusFilter))
      .filter((r) => customerFilter === 'all' || r.customer === customerFilter)
      .filter((r) => !dateFrom || (r.paidOn ?? '') >= dateFrom)
      .filter((r) => !dateTo || (r.paidOn ?? '') <= dateTo)
      .filter(
        (r) =>
          !q ||
          `${r.reference} ${r.customer} ${r.email ?? ''} ${STATUS_META[r.status].label} ${r.sentAt ? 'receipt sent' : ''} ${r.draft ? 'draft' : ''}`
            .toLowerCase()
            .includes(q)
      )
      .sort((a, b) => {
        if (!sort) {
          // Drafts first, then newest.
          return Number(b.draft) - Number(a.draft) || (b.paidOn ?? '').localeCompare(a.paidOn ?? '');
        }
        const by =
          sort.key === 'date'
            ? (a.paidOn ?? '').localeCompare(b.paidOn ?? '')
            : a.reference.localeCompare(b.reference, undefined, { numeric: true });
        return sort.dir === 'asc' ? by : -by;
      });
  }, [allRows, query, kind, statusFilter, customerFilter, dateFrom, dateTo, sort]);

  const customerNames = useMemo(
    () => [...new Set(allRows.map((r) => r.customer).filter((c) => c && c !== '—'))].sort((a, b) => a.localeCompare(b)),
    [allRows]
  );
  const filtersOn =
    Boolean(query) || kind !== 'all' || statusFilter !== 'all' || customerFilter !== 'all' || Boolean(dateFrom || dateTo);
  const clearFilters = () => {
    setQuery('');
    setKind('all');
    setStatusFilter('all');
    setCustomerFilter('all');
    setDateFrom('');
    setDateTo('');
  };
  const toggleSort = (key: 'date' | 'number') =>
    setSort((s) => (s?.key !== key ? { key, dir: 'desc' } : s.dir === 'desc' ? { key, dir: 'asc' } : null));
  const visibleSelected = rows.filter((r) => selected.has(r.key));
  const allVisibleSelected = rows.length > 0 && visibleSelected.length === rows.length;

  /** Money in, and what is still owed by status: the cards along the top. */
  const stats = useMemo(() => {
    const sum = (list: Row[], f: (r: Row) => number) => Math.round(list.reduce((n, r) => n + f(r), 0) * 100) / 100;
    const by = (s: RowStatus) => allRows.filter((r) => r.status === s);
    return {
      received: sum(allRows, (r) => r.received),
      count: allRows.length,
      pending: by('pending'),
      partPaid: by('part_paid'),
      overdue: by('overdue'),
      owed: (list: Row[]) => sum(list, (r) => r.balance),
    };
  }, [allRows]);

  const money = (n: number) => formatInvoiceMoney(n, 'GBP');
  const viewStatus = (s: RowStatus) => () => {
    setStatusFilter(s);
    setKind('all');
  };
  const statCards: StatCardSpec[] = [
    {
      key: 'received',
      label: 'Payment received',
      value: money(stats.received),
      icon: CheckCircle2,
      tone: 'positive',
      caption: `${stats.count} receipt${stats.count === 1 ? '' : 's'}`,
      action: { label: 'View', onClick: viewStatus('paid') },
    },
    {
      key: 'pending',
      label: 'Pending',
      value: money(stats.owed(stats.pending)),
      icon: Clock,
      tone: 'neutral',
      caption: `${stats.pending.length} awaiting payment`,
      action: stats.pending.length ? { label: 'View', onClick: viewStatus('pending') } : undefined,
    },
    {
      key: 'part_paid',
      label: 'Part paid',
      value: money(stats.owed(stats.partPaid)),
      icon: PieChart,
      tone: 'warning',
      caption: `${stats.partPaid.length} with a balance left`,
      action: stats.partPaid.length ? { label: 'View', onClick: viewStatus('part_paid') } : undefined,
    },
    {
      key: 'overdue',
      label: 'Overdue',
      value: money(stats.owed(stats.overdue)),
      icon: AlertTriangle,
      tone: 'danger',
      caption: `${stats.overdue.length} past the due date`,
      action: stats.overdue.length ? { label: 'View', onClick: viewStatus('overdue') } : undefined,
    },
  ];

  const closeForm = () => {
    suggestedNumber.current = '';
    setLastNumber(null);
    setFormOpen(false);
    setEditId(null);
    setForm(emptyForm());
    if (searchParams.get('custom')) router.replace('/receipts');
  };

  const openEdit = (r: CustomReceipt) => {
    setEditId(r.id);
    setForm({
      receipt_number: r.reference,
      client_id: r.client_id ? String(r.client_id) : NO_CLIENT,
      customer_name: r.customer_name,
      customer_email: r.customer_email ?? '',
      address: readAddress(r, STD_ADDRESS_KEYS),
      paid_on: r.paid_on,
      payment_method: r.payment_method ?? '',
      currency: r.currency,
      items: r.items.length ? r.items.map(lineFromItem) : [emptyLine()],
      tax_rate: r.tax_rate ? String(r.tax_rate) : '',
      status: r.saved_status,
      amount_paid: r.saved_status === 'part_paid' ? String(r.amount_paid) : '',
      due_date: r.due_date ?? '',
      bank_account: r.bank_account ?? '',
      notes: r.notes ?? '',
    });
    setFormOpen(true);
  };

  /** Picking a client fills in their name, email and billing address. */
  const pickClient = (value: string) => {
    const c = clients.find((x) => String(x.id) === value);
    setForm((f) =>
      c
        ? {
            ...f,
            client_id: value,
            customer_name: c.billing_name || c.name,
            customer_email: c.email ?? '',
            address: readAddress(c, CLIENT_BILLING_KEYS),
          }
        : { ...f, client_id: NO_CLIENT }
    );
  };

  // Same rounding as the server and the invoice form: lines to the penny, then VAT on the subtotal.
  const taxRate = Number(form.tax_rate) || 0;
  const { subtotal, tax: taxAmount, total } = invoiceTotals(form.items, form.tax_rate);

  const customSendRequest = (r: CustomReceipt): SendDocumentRequest => ({
    title: `Receipt ${r.reference}`,
    description: 'Check the receipt, then email it to the customer as a PDF, download it or print it.',
    email: r.customer_email,
    allowCc: true,
    documentLabel: `Receipt ${r.reference} (${formatInvoiceMoney(r.amount, r.currency)})`,
    send: async (to, cc) => {
      const res = await api.customerReceipts.send(r.id, to, cc);
      void load();
      return res;
    },
    pdf: { load: () => api.customerReceipts.pdf(r.id), filename: `Receipt-${r.reference}.pdf` },
    onEdit: canEdit ? () => openEdit(r) : undefined,
  });

  const invoiceSendRequest = (r: InvoiceReceiptRow): SendDocumentRequest => ({
    title: `Receipt for ${r.reference.toLowerCase().startsWith('invoice') ? r.reference.charAt(0).toLowerCase() + r.reference.slice(1) : `invoice ${r.reference}`}`,
    description: 'Check the receipt, then email it to the customer as a PDF, download it or print it.',
    email: r.customer_email,
    allowCc: true,
    send: async (to, cc) => {
      const res = await api.invoices.sendReceipt(r.invoice_id, to, cc);
      void load();
      return res;
    },
    pdf: { load: () => api.invoices.receiptPdf(r.invoice_id), filename: `Receipt-${r.invoice_id}.pdf` },
  });

  const submit = async () => {
    const lines = form.items.filter((l) => !isBlankLine(l));
    const items = lines.map(itemFromLine);
    if (!form.customer_name.trim()) return toast.error('Enter who the receipt is for');
    if (!form.paid_on) return toast.error('Enter the date the payment was made');
    if (items.length === 0) return toast.error('Add at least one line');
    if (items.some((i) => !i.description && !i.service_detail && !i.date))
      return toast.error('Every line needs a description, a service detail or a date');
    if (items.some((i) => !Number.isFinite(i.amount) || i.amount < 0)) return toast.error('Every line needs an amount of 0 or more');
    if (taxRate < 0 || taxRate > 100) return toast.error('VAT must be between 0% and 100%');
    const amountPaid = Number(form.amount_paid) || 0;
    if (form.status === 'part_paid' && !(amountPaid > 0)) return toast.error('Enter how much has been paid so far');
    if (form.status === 'part_paid' && amountPaid >= total) return toast.error('That covers the total: mark the receipt as paid instead');
    const body: CustomReceiptInput = {
      receipt_number: form.receipt_number.trim() || null,
      client_id: form.client_id === NO_CLIENT ? null : Number(form.client_id),
      customer_name: form.customer_name.trim(),
      customer_email: form.customer_email.trim() || null,
      ...(writeAddress(form.address, STD_ADDRESS_KEYS) as Pick<CustomReceiptInput, 'address' | 'address_line_2' | 'town_city' | 'county' | 'postcode' | 'country'>),
      paid_on: form.paid_on,
      payment_method: form.payment_method || null,
      currency: form.currency,
      items,
      tax_rate: taxRate,
      status: form.status,
      amount_paid: form.status === 'part_paid' ? amountPaid : null,
      due_date: form.status !== 'paid' && form.due_date ? form.due_date : null,
      bank_account: form.bank_account,
      notes: form.notes.trim() || null,
    };
    setSaving(true);
    try {
      const saved = editId ? await api.customerReceipts.update(editId, body) : await api.customerReceipts.create(body);
      toast.success(editId ? `Receipt ${saved.reference} updated` : `Receipt ${saved.reference} created`);
      closeForm();
      await load();
      // Show the finished receipt so it can be checked and emailed straight away.
      setOpenKey(null);
      setSendRequest(customSendRequest(saved));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save the receipt');
    } finally {
      setSaving(false);
    }
  };

  /** Chase what is still owed on a pending, part-paid or overdue custom receipt. */
  const reminderRequest = (r: CustomReceipt): SendDocumentRequest => ({
    title: `Send reminder for ${r.reference}`,
    description: `${formatInvoiceMoney(r.balance, r.currency)} is still owed${r.due_date ? `, due ${formatDateUK(r.due_date)}` : ''}. The receipt is attached to the reminder.`,
    email: r.customer_email,
    allowCc: true,
    documentLabel: `Reminder for ${r.reference} (${formatInvoiceMoney(r.balance, r.currency)} outstanding)`,
    send: async (to, cc) => {
      const res = await api.customerReceipts.remind(r.id, to, cc);
      void load();
      return res;
    },
    pdf: { load: () => api.customerReceipts.pdf(r.id), filename: `Receipt-${r.reference}.pdf` },
  });

  const markPaid = async (r: CustomReceipt) => {
    try {
      await api.customerReceipts.setStatus(r.id, 'paid');
      toast.success(`${r.reference} marked as paid`);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not update the receipt');
    }
  };

  /** A click anywhere on a row opens the receipt to check, send, download or print. */
  const openRow = (row: Row) => {
    if (!(canSend || canDownload)) return;
    setOpenKey(row.key);
    setSendRequest(row.kind === 'custom' ? customSendRequest(row.data) : invoiceSendRequest(row.data));
  };
  const openNav = (() => {
    if (!openKey || !sendRequest) return null;
    const { prev, next, index, total } = recordNeighbours(rows.map((r) => r.key), openKey);
    const go = (key: string | null) => {
      const row = key ? rows.find((r) => r.key === key) : undefined;
      return row ? () => openRow(row) : null;
    };
    return <RecordNavButtons noun="receipt" index={index} total={total} onPrev={go(prev)} onNext={go(next)} />;
  })();

  const remove = async (r: CustomReceipt) => {
    if (!window.confirm(`Delete receipt ${r.reference}? This cannot be undone.`)) return;
    try {
      await api.customerReceipts.delete(r.id);
      toast.success(`Receipt ${r.reference} deleted`);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not delete the receipt');
    }
  };

  const download = async (row: Row) => {
    try {
      if (row.kind === 'custom') downloadBlob(await api.customerReceipts.pdf(row.data.id), `Receipt-${row.reference}.pdf`);
      else downloadBlob(await api.invoices.receiptPdf(row.data.invoice_id), `Receipt-${row.data.invoice_id}.pdf`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not download the receipt');
    }
  };

  const clientOptions = useMemo(
    () => clients.map((c) => ({ value: String(c.id), label: c.name })).sort((a, b) => a.label.localeCompare(b.label)),
    [clients]
  );

  return (
    <ProtectedRoute>
      <AppShell>
        <ModulePage>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 items-start gap-3">
              <span className="grid size-12 shrink-0 place-items-center rounded-xl border bg-orange-50 text-primary dark:bg-orange-950/40">
                <ReceiptText className="size-6" />
              </span>
              <div className="min-w-0">
                <h1 className="text-[1.625rem] font-semibold leading-tight tracking-[-0.02em] sm:text-[1.875rem]">Receipts</h1>
                <p className="mt-1 text-sm text-muted-foreground">
                  Track receipts, manage sending, and monitor payment records: invoice payments and custom receipts.
                </p>
              </div>
            </div>
          </div>

          <StatCards cards={statCards} />

          {/* One toolbar: search, customer, status, type, dates, and New Receipt. */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3 shadow-xs">
            <div className="relative min-w-[220px] flex-[2]">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-primary" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search receipt number, customer or reference…"
                className="pl-9"
                aria-label="Search receipts"
              />
            </div>
            <div className="min-w-[170px] flex-1">
              <SearchableSelect
                value={customerFilter === 'all' ? '' : customerFilter}
                onChange={(v) => setCustomerFilter(v || 'all')}
                options={customerNames.map((c) => ({ value: c, label: c }))}
                noneOption={{ value: '', label: 'All customers' }}
                placeholder="All customers"
                searchPlaceholder="Search customers…"
              />
            </div>
            <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as typeof statusFilter)}>
              <SelectTrigger className="w-[160px]" aria-label="Status">
                <Tag className="size-4 text-primary" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="draft">Draft (not sent)</SelectItem>
                <SelectItem value="sent">Receipt Sent</SelectItem>
                {STATUS_FILTERS.map((st) => (
                  <SelectItem key={st} value={st}>
                    {STATUS_META[st].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={kind} onValueChange={(v) => setKind(v as typeof kind)}>
              <SelectTrigger className="w-[160px]" aria-label="Type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All types</SelectItem>
                <SelectItem value="invoice">From invoices</SelectItem>
                <SelectItem value="custom">Custom receipts</SelectItem>
              </SelectContent>
            </Select>
            <div className="flex items-center gap-1.5 rounded-md border bg-background px-2">
              <CalendarDays className="size-4 shrink-0 text-primary" />
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                aria-label="Paid from"
                className="h-9 bg-transparent text-sm outline-none"
              />
              <span className="text-muted-foreground">–</span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                aria-label="Paid to"
                className="h-9 bg-transparent text-sm outline-none"
              />
            </div>
            {filtersOn ? (
              <Button variant="ghost" size="sm" onClick={clearFilters}>
                Clear
              </Button>
            ) : null}
            {canCreate ? (
              <Button
                className="ms-auto"
                onClick={() => {
                  setEditId(null);
                  setForm(emptyForm());
                  setFormOpen(true);
                }}
              >
                <FilePlus2 className="size-4" />
                New Receipt
              </Button>
            ) : null}
          </div>

          {visibleSelected.length ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
              <span className="font-medium">{visibleSelected.length} selected</span>
              {canDownload ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    for (const r of visibleSelected) await download(r);
                  }}
                >
                  <Download className="size-3.5" />
                  Download PDFs
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                Clear selection
              </Button>
            </div>
          ) : null}

          <div className="overflow-hidden rounded-xl border bg-card shadow-xs">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="border-0 bg-primary hover:bg-primary [&>th]:text-primary-foreground [&>th]:font-semibold">
                    <TableHead className="w-10">
                      <input
                        type="checkbox"
                        aria-label="Select every receipt shown"
                        className="size-4 accent-white"
                        checked={allVisibleSelected}
                        onChange={() =>
                          setSelected(allVisibleSelected ? new Set() : new Set(rows.map((r) => r.key)))
                        }
                      />
                    </TableHead>
                    <TableHead>Status</TableHead>
                    {(['date', 'number'] as const).map((k) => (
                      <TableHead key={k}>
                        <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleSort(k)}>
                          {k === 'date' ? 'Date' : 'Number'}
                          {sort?.key === k ? (
                            sort.dir === 'desc' ? <ArrowDown className="size-3.5" /> : <ArrowUp className="size-3.5" />
                          ) : (
                            <ArrowUpDown className="size-3.5 opacity-70" />
                          )}
                        </button>
                      </TableHead>
                    ))}
                    <TableHead>Customer</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead className="text-end">Amount</TableHead>
                    <TableHead className="text-end">Balance</TableHead>
                    <TableHead className="text-end">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {loading ? (
                    <TableRow>
                      <TableCell colSpan={9}>Loading…</TableCell>
                    </TableRow>
                  ) : rows.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={9} className="py-10 text-center text-muted-foreground">
                        {filtersOn
                          ? 'No receipts match.'
                          : 'No receipts yet. They appear here once a payment is recorded on an invoice, or when you create a custom receipt.'}
                      </TableCell>
                    </TableRow>
                  ) : (
                    rows.map((row) => {
                      const c = invoiceStatusColors(STATUS_META[row.status].palette);
                      const custom = row.kind === 'custom' ? row.data : null;
                      // The one thing this receipt needs next, in its status colour.
                      const primary =
                        row.status === 'overdue' && custom && canSend
                          ? {
                              label: 'Send reminder',
                              icon: BellRing,
                              cls: 'border-rose-300 text-rose-700 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-400',
                              run: () => {
                                setOpenKey(null);
                                setSendRequest(reminderRequest(custom));
                              },
                            }
                          : row.balance > 0 && (custom ? canEdit : true)
                            ? {
                                label: 'Record payment',
                                icon: CreditCard,
                                cls:
                                  row.status === 'part_paid'
                                    ? 'border-orange-300 text-orange-700 hover:bg-orange-50 dark:border-orange-900 dark:text-orange-400'
                                    : 'border-blue-300 text-blue-700 hover:bg-blue-50 dark:border-blue-900 dark:text-blue-400',
                                run: () =>
                                  row.kind === 'custom'
                                    ? openEdit(row.data)
                                    : router.push(`/invoices/${row.data.invoice_id}/view`),
                              }
                            : canSend
                              ? {
                                  label: 'View / Send',
                                  icon: Mail,
                                  cls: 'border-emerald-300 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-900 dark:text-emerald-400',
                                  run: () => openRow(row),
                                }
                              : null;
                      return (
                        <TableRow
                          key={row.key}
                          className={cn(rowPalette(row).row, (canSend || canDownload) && 'cursor-pointer')}
                          title={canSend || canDownload ? 'Click to open the receipt' : undefined}
                          onClick={() => openRow(row)}
                        >
                          <TableCell onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              className="size-4"
                              aria-label={`Select ${row.reference}`}
                              checked={selected.has(row.key)}
                              onChange={() =>
                                setSelected((s) => {
                                  const next = new Set(s);
                                  if (!next.delete(row.key)) next.add(row.key);
                                  return next;
                                })
                              }
                            />
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-wrap items-center gap-1">
                              {row.draft ? <StatusBadge label="Draft" palette="draft" /> : null}
                              {row.sentAt && row.status === 'paid' ? (
                                <StatusBadge label="Receipt sent" palette="receipt_sent" />
                              ) : (
                                <StatusBadge label={STATUS_META[row.status].label} palette={STATUS_META[row.status].palette} />
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="whitespace-nowrap tabular-nums">
                            {row.paidOn ? formatDateUK(row.paidOn) : '—'}
                          </TableCell>
                          <TableCell className="whitespace-nowrap font-medium">{row.reference}</TableCell>
                          <TableCell
                            className="max-w-[240px]"
                            onMouseEnter={(e) => {
                              const r = e.currentTarget.getBoundingClientRect();
                              const up = r.bottom + 260 > window.innerHeight;
                              setHover({ key: row.key, x: r.left, y: up ? r.top - 6 : r.bottom + 6, up });
                            }}
                            onMouseLeave={() => setHover((h) => (h?.key === row.key ? null : h))}
                          >
                            <div className="truncate font-semibold uppercase tracking-tight">{row.customer}</div>
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                            {row.kind === 'invoice' ? 'Invoice payment' : 'Receipt'}
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-end font-medium tabular-nums">
                            {formatInvoiceMoney(row.amount, row.currency)}
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-end tabular-nums">
                            {row.balance > 0 ? (
                              <>
                                <div className={cn('font-semibold', c.amount)}>{formatInvoiceMoney(row.balance, row.currency)}</div>
                                {row.dueDate ? (
                                  <div className="text-xs text-muted-foreground">Due {formatDateUK(row.dueDate)}</div>
                                ) : null}
                              </>
                            ) : row.status === 'paid' && !row.sentAt ? (
                              <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                                {formatInvoiceMoney(0, row.currency)}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </TableCell>
                          <TableCell>
                            {/* Buttons do their own thing; a click on them must not also open the row. */}
                            <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                              {primary ? (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className={cn('min-w-[132px] whitespace-nowrap bg-background', primary.cls)}
                                  onClick={primary.run}
                                >
                                  <primary.icon className="size-3.5" />
                                  {primary.label}
                                </Button>
                              ) : null}
                              {canDownload ? (
                                <Button variant="ghost" size="icon" className="size-8" title="Download PDF" onClick={() => void download(row)}>
                                  <Download className="size-4" />
                                </Button>
                              ) : null}
                              {custom && canEdit ? (
                                <Button variant="ghost" size="icon" className="size-8" title="Edit receipt" onClick={() => openEdit(custom)}>
                                  <Pencil className="size-4" />
                                </Button>
                              ) : null}
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button variant="ghost" size="icon" className="size-8" aria-label={`More actions for ${row.reference}`}>
                                    <MoreHorizontal className="size-4" />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                  {canSend || canDownload ? (
                                    <DropdownMenuItem onClick={() => openRow(row)}>
                                      <Mail className="size-4" /> View / send receipt
                                    </DropdownMenuItem>
                                  ) : null}
                                  {row.kind === 'invoice' ? (
                                    <DropdownMenuItem asChild>
                                      <Link href={`/invoices/${row.data.invoice_id}/view`}>
                                        <ExternalLink className="size-4" /> Open invoice
                                      </Link>
                                    </DropdownMenuItem>
                                  ) : null}
                                  {custom && canSend && row.balance > 0 ? (
                                    <DropdownMenuItem
                                      onClick={() => {
                                        setOpenKey(null);
                                        setSendRequest(reminderRequest(custom));
                                      }}
                                    >
                                      <BellRing className="size-4" /> Send reminder
                                    </DropdownMenuItem>
                                  ) : null}
                                  {custom && canEdit && row.balance > 0 ? (
                                    <DropdownMenuItem onClick={() => void markPaid(custom)}>
                                      <CheckCircle2 className="size-4" /> Mark as paid
                                    </DropdownMenuItem>
                                  ) : null}
                                  {custom && canDelete ? (
                                    <DropdownMenuItem className="text-destructive" onClick={() => void remove(custom)}>
                                      <Trash2 className="size-4" /> Delete receipt
                                    </DropdownMenuItem>
                                  ) : null}
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </div>
            {rows.length ? (
              <div className="border-t px-4 py-2 text-xs text-muted-foreground">
                {rows.length} receipt{rows.length === 1 ? '' : 's'}
                {filtersOn ? ` (filtered from ${allRows.length})` : ''}
              </div>
            ) : null}
          </div>

          {hover && typeof document !== 'undefined'
            ? (() => {
                const row = rows.find((r) => r.key === hover.key);
                if (!row) return null;
                const custom = row.kind === 'custom' ? row.data : null;
                const bank = custom?.bank;
                const summary = custom?.items?.length
                  ? custom.items
                      .map((i) => i.description)
                      .filter(Boolean)
                      .slice(0, 2)
                      .join('; ')
                  : row.kind === 'invoice'
                    ? `Payment against invoice ${row.reference}`
                    : '';
                return createPortal(
                  <div
                    role="tooltip"
                    className="pointer-events-none fixed z-[300] w-[22rem] rounded-xl border bg-popover p-4 text-xs text-popover-foreground shadow-2xl"
                    style={{ left: Math.min(hover.x, window.innerWidth - 370), top: hover.y, transform: hover.up ? 'translateY(-100%)' : undefined }}
                  >
                    <div className="mb-3 grid grid-cols-3 gap-2 rounded-lg bg-muted/60 p-2">
                      {(
                        [
                          ['Due', row.dueDate ? formatDateUK(row.dueDate) : '—'],
                          ['Last sent', row.sentAt ? formatDateUK(row.sentAt.slice(0, 10)) : custom?.reminder_sent_at ? formatDateUK(custom.reminder_sent_at.slice(0, 10)) : '—'],
                          ['Last paid', row.received > 0 && row.paidOn ? formatDateUK(row.paidOn) : '—'],
                        ] as const
                      ).map(([k, v]) => (
                        <div key={k}>
                          <div className="text-[10px] uppercase text-muted-foreground">{k}</div>
                          <div className="font-semibold tabular-nums">{v}</div>
                        </div>
                      ))}
                    </div>
                    <dl className="grid grid-cols-[88px_1fr] gap-x-2 gap-y-1.5">
                      <dt className="flex items-center gap-1 font-semibold text-muted-foreground">
                        <UserRound className="size-3" /> Customer
                      </dt>
                      <dd>
                        <div className="font-medium">{row.customer}</div>
                        {row.email ? <div className="text-muted-foreground">{row.email}</div> : null}
                      </dd>
                      {summary ? (
                        <>
                          <dt className="font-semibold text-muted-foreground">Summary</dt>
                          <dd className="line-clamp-2">{summary}</dd>
                        </>
                      ) : null}
                      <dt className="font-semibold text-muted-foreground">Reference</dt>
                      <dd>{row.reference}</dd>
                      {bank && (bank.bank_name || bank.account_name) ? (
                        <>
                          <dt className="font-semibold text-muted-foreground">Bank</dt>
                          <dd>
                            {[bank.bank_name, bank.account_name].filter(Boolean).join(' – ')}
                            {bank.sort_code || bank.account_number ? (
                              <div className="text-muted-foreground">
                                {bank.sort_code ? `Sort code ${bank.sort_code}` : ''}
                                {bank.sort_code && bank.account_number ? ' · ' : ''}
                                {bank.account_number ? `Account ${bank.account_number}` : ''}
                              </div>
                            ) : null}
                          </dd>
                        </>
                      ) : null}
                      {custom?.notes ? (
                        <>
                          <dt className="font-semibold text-muted-foreground">Notes / terms</dt>
                          <dd className="line-clamp-4 whitespace-pre-line">{custom.notes}</dd>
                        </>
                      ) : null}
                    </dl>
                  </div>,
                  document.body
                );
              })()
            : null}

          <Dialog open={formOpen} onOpenChange={(o) => (o ? setFormOpen(true) : closeForm())}>
            <DialogContent className="max-h-[90vh] overflow-y-auto overflow-x-hidden sm:max-w-4xl [&>*]:min-w-0">
              <DialogHeader>
                <DialogTitle>{editId ? 'Edit custom receipt' : 'New custom receipt'}</DialogTitle>
              </DialogHeader>
              <div className="min-w-0 space-y-4 [&_.grid>*]:min-w-0">
                <div className="grid gap-3 sm:grid-cols-[1fr_2fr]">
                  <div>
                    <Label htmlFor="rc-number">Receipt number</Label>
                    <Input
                      id="rc-number"
                      maxLength={50}
                      placeholder="e.g. RCPT-0001"
                      value={form.receipt_number}
                      onChange={(e) => setForm((f) => ({ ...f, receipt_number: e.target.value }))}
                    />
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {!editId && lastNumber ? `Last used: ${lastNumber}. ` : ''}Type your own or leave blank for the next one.
                    </p>
                  </div>
                  <div>
                    <Label>Client (optional)</Label>
                    <SearchableSelect
                      value={form.client_id}
                      onChange={pickClient}
                      options={clientOptions}
                      noneOption={{ value: NO_CLIENT, label: 'No client, type the details' }}
                      placeholder="Pick a client to fill in their details"
                    />
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="rc-name">Received from</Label>
                    <Input id="rc-name" value={form.customer_name} onChange={(e) => setForm((f) => ({ ...f, customer_name: e.target.value }))} />
                  </div>
                  <div>
                    <Label htmlFor="rc-email">Email</Label>
                    <Input id="rc-email" type="email" value={form.customer_email} onChange={(e) => setForm((f) => ({ ...f, customer_email: e.target.value }))} />
                  </div>
                </div>
                <AddressFields idPrefix="receipt" value={form.address} onChange={(a) => setForm((f) => ({ ...f, address: a }))} />
                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <Label htmlFor="rc-date">{form.status === 'paid' ? 'Paid on' : 'Receipt date'}</Label>
                    <Input id="rc-date" type="date" value={form.paid_on} onChange={(e) => setForm((f) => ({ ...f, paid_on: e.target.value }))} />
                  </div>
                  <div>
                    <Label>Payment method</Label>
                    <Select value={form.payment_method} onValueChange={(v) => setForm((f) => ({ ...f, payment_method: v }))}>
                      <SelectTrigger>
                        <SelectValue placeholder="Choose" />
                      </SelectTrigger>
                      <SelectContent>
                        {PAYMENT_METHODS.map((m) => (
                          <SelectItem key={m} value={m}>
                            {METHOD_LABELS[m]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>Currency</Label>
                    <Select value={form.currency} onValueChange={(v) => setForm((f) => ({ ...f, currency: v }))}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {INVOICE_CURRENCIES.map((c) => (
                          <SelectItem key={c.code} value={c.code}>
                            {c.code} · {c.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div>
                  <Label>Bank account</Label>
                  <InvoiceBankSelect
                    clientId={form.client_id === NO_CLIENT ? undefined : form.client_id}
                    value={form.bank_account}
                    onChange={(v) => setForm((f) => (f.bank_account === v ? f : { ...f, bank_account: v }))}
                  />
                  <p className="mt-1 text-[11px] text-muted-foreground">Its details are printed on the receipt, as on invoices.</p>
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <Label>Payment status</Label>
                    <Select value={form.status} onValueChange={(v) => setForm((f) => ({ ...f, status: v as CustomReceiptStatus }))}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="paid">Paid in full</SelectItem>
                        <SelectItem value="part_paid">Part paid</SelectItem>
                        <SelectItem value="pending">Pending (not paid yet)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {form.status === 'part_paid' ? (
                    <div>
                      <Label htmlFor="rc-paid">Amount paid so far</Label>
                      <Input
                        id="rc-paid"
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder="0.00"
                        value={form.amount_paid}
                        onChange={(e) => setForm((f) => ({ ...f, amount_paid: e.target.value }))}
                      />
                    </div>
                  ) : null}
                  {form.status !== 'paid' ? (
                    <div>
                      <Label htmlFor="rc-due">Due date</Label>
                      <Input
                        id="rc-due"
                        type="date"
                        value={form.due_date}
                        onChange={(e) => setForm((f) => ({ ...f, due_date: e.target.value }))}
                      />
                      <p className="mt-1 text-[11px] text-muted-foreground">Shows as overdue once this date has passed.</p>
                    </div>
                  ) : null}
                </div>

                <div className="space-y-3">
                  <LineItemsEditor
                    title="What the payment was for"
                    lines={form.items}
                    onChange={(updater) => setForm((f) => ({ ...f, items: updater(f.items) }))}
                    showSite={false}
                    showStaff={false}
                    siteOptions={[]}
                    guardOptions={[]}
                    money={(n) => formatInvoiceMoney(n, form.currency)}
                    hint="Add the date, times, hours and rate as on an invoice, or just a description and an amount."
                  />
                  <div className="flex justify-end">
                    <div className="space-y-1 text-sm">
                      <div className="flex items-center justify-end gap-2">
                        <Label htmlFor="rc-vat" className="text-muted-foreground">
                          VAT %
                        </Label>
                        <Input
                          id="rc-vat"
                          type="number"
                          min="0"
                          max="100"
                          step="0.01"
                          placeholder="0"
                          className="h-8 w-20 text-end"
                          value={form.tax_rate}
                          onChange={(e) => setForm((f) => ({ ...f, tax_rate: e.target.value }))}
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-8 px-2 text-xs"
                          title="Standard UK VAT rate"
                          onClick={() => setForm((f) => ({ ...f, tax_rate: '20' }))}
                        >
                          20%
                        </Button>
                      </div>
                      {taxRate ? (
                        <>
                          <div className="text-end text-muted-foreground">
                            Subtotal <span className="tabular-nums text-foreground">{formatInvoiceMoney(subtotal, form.currency)}</span>
                          </div>
                          <div className="text-end text-muted-foreground">
                            VAT ({taxRate}%) <span className="tabular-nums text-foreground">{formatInvoiceMoney(taxAmount, form.currency)}</span>
                          </div>
                        </>
                      ) : null}
                      <div className="text-end font-semibold">
                        Total{taxRate ? ' inc VAT' : ''} {formatInvoiceMoney(total, form.currency)}
                      </div>
                      {form.status === 'part_paid' && Number(form.amount_paid) > 0 ? (
                        <div className="text-end text-amber-700 dark:text-amber-400">
                          Balance {formatInvoiceMoney(Math.max(0, total - Number(form.amount_paid)), form.currency)}
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>

                <div>
                  <Label htmlFor="rc-notes">Note on the receipt (optional)</Label>
                  <Textarea id="rc-notes" rows={2} value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} />
                </div>

                <div className="flex justify-end gap-2">
                  <Button variant="outline" onClick={closeForm}>
                    Cancel
                  </Button>
                  <Button onClick={() => void submit()} disabled={saving}>
                    {saving ? 'Saving…' : editId ? 'Save receipt' : 'Create receipt'}
                  </Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>

          <SendDocumentDialog
            request={sendRequest}
            nav={openNav}
            onClose={() => {
              setSendRequest(null);
              setOpenKey(null);
            }}
          />
        </ModulePage>
      </AppShell>
    </ProtectedRoute>
  );
}
