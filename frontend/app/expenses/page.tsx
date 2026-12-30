'use client';
import { InlineKpiTableSkeleton } from '@/components/skeletons';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { Card } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api';
import { BulkActionBar, BulkDeleteButton, RowCheckbox, SelectAllCheckbox, useBulkSelection } from '@/components/bulk-select';
import type { Client, DirectoryContractorList, Expense, ExpenseDashboard, ExpenseMeta, Vendor } from '@/lib/types';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { SortableHead } from '@/components/table-controls';
import { DEFAULT_TABLE_PAGE_SIZE, TABLE_PAGE_SIZES, useTableList, useTableSort } from '@/lib/use-table-list';
import { ModulePage, ModuleTabs } from '@/components/module-layout';
import { DashboardHeader, Pill, SURFACE } from '@/components/module-dashboard';
import { ExpenseStats, IconTile, Panel, type ExpenseStat } from '@/components/expenses/expense-parts';
import { ExpenseReportsTab } from '@/components/expenses/expense-reports-tab';
import { ExpenseVatTab } from '@/components/expenses/expense-vat-tab';
import { CAT_LABELS, expenseDay, gbp } from '@/lib/expense-format';
import { downloadCsv } from '@/lib/csv';
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Coins,
  Download,
  FileText,
  Pencil,
  Plus,
  ReceiptText,
  Search,
  Send,
  Trash2,
  TrendingDown,
  TrendingUp,
  Users,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { downloadBlob } from '@/lib/download-blob';
import { SendDocumentDialog, type SendDocumentRequest } from '@/components/finance/send-document-dialog';
import { toast } from '@/lib/toast';
import { useAuth } from '@/contexts/auth-context';
import { can } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { localDateKey, localDateOffset } from '@/lib/date-format';
import { storageGet } from '@/lib/safe-storage';

const VAT_RATE = 0.2;
const MAX_DOC_BYTES = 300 * 1024;

const METHOD_LABELS: Record<string, string> = {
  bank_transfer: 'Bank Transfer',
  card: 'Card',
  cash: 'Cash',
  direct_debit: 'Direct Debit',
  cheque: 'Cheque',
  other: 'Other',
};

const STATUS_LABELS: Record<string, string> = {
  pending: 'Pending',
  paid: 'Paid',
  overdue: 'Overdue',
  cancelled: 'Cancelled',
};

function calcVat(ex: number, exempt = false) {
  const amount = Math.max(0, ex);
  const exRounded = Math.round(amount * 100) / 100;
  if (exempt) return { ex: exRounded, vat: 0, total: exRounded };
  const vat = Math.round(amount * VAT_RATE * 100) / 100;
  return { ex: exRounded, vat, total: Math.round((amount + vat) * 100) / 100 };
}

function quarterRange(year: number, q: number) {
  const m0 = (q - 1) * 3 + 1;
  const m1 = m0 + 2;
  const start = `${year}-${String(m0).padStart(2, '0')}-01`;
  const endDay = new Date(year, m1, 0).getDate();
  const end = `${year}-${String(m1).padStart(2, '0')}-${String(endDay).padStart(2, '0')}`;
  return { start, end };
}

function currentQuarter() {
  const now = new Date();
  const q = Math.floor(now.getMonth() / 3) + 1;
  return quarterRange(now.getFullYear(), q);
}

type Tab = 'expenses' | 'reports' | 'vat';

const QUICK_LINKS = [
  { title: 'Vendors', description: 'Vendor contact details, and the payments made to each one.', href: '/vendors', icon: Users },
  { title: 'Invoices', description: 'The VAT you charged, which nets off against expense VAT.', href: '/invoices', icon: FileText },
  { title: 'Payments', description: 'Money received against those invoices.', href: '/payments', icon: Coins },
  { title: 'Reports', description: 'Cost and revenue reporting across any period.', href: '/reports', icon: TrendingUp },
];

const emptyForm = () => ({
  expense_date: localDateKey(),
  category: 'other',
  vendor_id: '',
  vendor_name: '',
  contractor_id: '',
  client_id: '',
  reference_number: '',
  description: '',
  amount_ex_vat: '',
  vat_exempt: false,
  payment_method: 'bank_transfer',
  payment_status: 'pending',
});

export default function ExpensesPage() {
  const { user } = useAuth();
  const canWrite = can(user, 'exp.write');
  const canDelete = can(user, 'exp.delete');
  const [tab, setTab] = useState<Tab>('expenses');
  const [meta, setMeta] = useState<ExpenseMeta | null>(null);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [dashboard, setDashboard] = useState<ExpenseDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [startDate, setStartDate] = useState(currentQuarter().start);
  const [endDate, setEndDate] = useState(currentQuarter().end);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const { sortKey, sortDir, toggleSort } = useTableSort();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_TABLE_PAGE_SIZE);
  const [addOpen, setAddOpen] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [form, setForm] = useState(emptyForm());
  const [formErrors, setFormErrors] = useState<{ expense_date?: string; category?: string; amount_ex_vat?: string }>({});
  const [docFile, setDocFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [contractors, setContractors] = useState<DirectoryContractorList[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [sendRequest, setSendRequest] = useState<SendDocumentRequest | null>(null);

  const downloadRemittance = async (e: Expense) => {
    try {
      downloadBlob(await api.expenses.remittancePdf(e.id), `remittance-${e.id}.pdf`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not download the remittance');
    }
  };

  // Arriving from a vendor's row: show that vendor's paid expenses from the past year.
  useEffect(() => {
    const vendor = new URLSearchParams(window.location.search).get('vendor');
    if (!vendor) return;
    setSearch(vendor);
    setStatusFilter('paid');
    setStartDate(localDateOffset(-365));
    setEndDate(localDateKey());
  }, []);

  const vatPreview = useMemo(() => {
    const n = parseFloat(form.amount_ex_vat);
    if (!Number.isFinite(n)) return { ex: 0, vat: 0, total: 0 };
    return calcVat(n, form.vat_exempt);
  }, [form.amount_ex_vat, form.vat_exempt]);

  // Changing the dates quickly overlaps two loads; only the newest one may fill the page.
  const loadSeq = useRef(0);
  const loadAll = useCallback(async () => {
    if (!startDate || !endDate) return;
    const seq = ++loadSeq.current;
    setLoading(true);
    try {
      const [list, dash, vend] = await Promise.all([
        api.expenses.list({ start_date: startDate, end_date: endDate }),
        api.expenses.dashboard(startDate, endDate),
        api.vendors.list().catch(() => [] as Vendor[]),
      ]);
      if (seq !== loadSeq.current) return;
      setExpenses(list);
      setDashboard(dash);
      setVendors(vend);
    } catch {
      if (seq === loadSeq.current) toast.error('Failed to load expenses');
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [startDate, endDate]);

  useEffect(() => {
    api.expenses.meta().then(setMeta).catch(() => {});
    api.directoryContractors.getContractors({ is_active: true }).then(setContractors).catch(() => {});
    api.clients.list().then(setClients).catch(() => {});
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const resetForm = () => {
    setForm(emptyForm());
    setFormErrors({});
    setDocFile(null);
    setEditId(null);
  };

  const openEdit = (e: Expense) => {
    setEditId(e.id);
    setForm({
      expense_date: e.expense_date,
      category: e.category,
      vendor_id: e.vendor_id ? String(e.vendor_id) : '',
      vendor_name: e.vendor_name || '',
      contractor_id: e.contractor_id || '',
      client_id: e.client_id ? String(e.client_id) : '',
      reference_number: e.reference_number || '',
      description: e.description || '',
      amount_ex_vat: String(e.amount_ex_vat),
      vat_exempt: e.vat_exempt ?? false,
      payment_method: e.payment_method || 'bank_transfer',
      payment_status: e.payment_status,
    });
    setDocFile(null);
    setAddOpen(true);
  };

  const validateDoc = (file: File) => {
    const ext = file.name.split('.').pop()?.toLowerCase();
    if (!ext || !['png', 'jpg', 'jpeg'].includes(ext)) {
      toast.error('Only PNG and JPEG files are allowed');
      return false;
    }
    if (file.size > MAX_DOC_BYTES) {
      toast.error('File must be 300 KB or smaller');
      return false;
    }
    return true;
  };

  const handleSubmit = async () => {
    const errors: { expense_date?: string; category?: string; amount_ex_vat?: string } = {};
    if (!form.expense_date) {
      errors.expense_date = 'Expense date is required';
    }
    if (!form.category) {
      errors.category = 'Category is required';
    }
    const amountRaw = form.amount_ex_vat.trim();
    const amount = parseFloat(amountRaw);
    if (!amountRaw) {
      errors.amount_ex_vat = 'Amount is required';
    } else if (!Number.isFinite(amount)) {
      errors.amount_ex_vat = 'Enter a valid number for amount';
    } else if (amount < 0) {
      errors.amount_ex_vat = 'Amount cannot be negative';
    } else if (amount > 99_999_999.99) {
      errors.amount_ex_vat = 'Amount is too large (max £99,999,999.99)';
    }

    if (Object.keys(errors).length) {
      setFormErrors(errors);
      const first = errors.expense_date || errors.category || errors.amount_ex_vat;
      if (first) toast.error(first);
      return;
    }
    setFormErrors({});
    setSubmitting(true);
    try {
      const payload = {
        expense_date: form.expense_date,
        category: form.category,
        vendor_id: form.vendor_id ? Number(form.vendor_id) : undefined,
        vendor_name: form.vendor_id
          ? vendors.find((v) => String(v.id) === form.vendor_id)?.name
          : form.vendor_name || undefined,
        contractor_id: form.contractor_id || null,
        client_id: form.client_id ? Number(form.client_id) : null,
        reference_number: form.reference_number || undefined,
        description: form.description || undefined,
        amount_ex_vat: amount,
        vat_exempt: form.vat_exempt,
        payment_method: form.payment_method || undefined,
        payment_status: form.payment_status,
      };
      let saved: Expense;
      if (editId) {
        saved = await api.expenses.update(editId, payload);
      } else {
        saved = await api.expenses.create(payload);
      }
      if (docFile) {
        await api.expenses.uploadDocument(saved.id, docFile);
      }
      setAddOpen(false);
      resetForm();
      loadAll();
      toast.success(editId ? 'Expense updated' : 'Expense added');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = (id: number) => {
    toast.confirm('Delete this expense?', async () => {
      try {
        await api.expenses.delete(id);
        loadAll();
        toast.success('Expense deleted');
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Delete failed');
      }
    }, { label: 'Delete', description: 'This cannot be undone.' });
  };

  const downloadDoc = async (id: number) => {
    try {
      const token = storageGet('token')?.trim();
      const res = await fetch(api.expenses.documentUrl(id), {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Download failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `expense-${id}-document`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Download failed');
    }
  };

  const filtered = useMemo(() => {
    let rows = expenses;
    if (categoryFilter !== 'all') rows = rows.filter((e) => e.category === categoryFilter);
    if (statusFilter !== 'all') rows = rows.filter((e) => e.payment_status === statusFilter);
    return rows;
  }, [expenses, categoryFilter, statusFilter]);

  const getSearchText = useCallback(
    (e: Expense) =>
      [e.expense_date, e.category, CAT_LABELS[e.category], e.vendor_name, e.contractor_name, e.client_name, e.reference_number, e.description, e.payment_status]
        .filter(Boolean)
        .join(' '),
    []
  );

  const getSortValue = useCallback((e: Expense, key: string) => {
    switch (key) {
      case 'date':
        return e.expense_date;
      case 'category':
        return CAT_LABELS[e.category] || e.category;
      case 'vendor':
        return e.vendor_name || '';
      case 'ex_vat':
        return e.amount_ex_vat;
      case 'vat':
        return e.vat_amount;
      case 'total':
        return e.total_amount;
      case 'status':
        return e.payment_status;
      default:
        return '';
    }
  }, []);

  const { pageRows, filteredRows, total, pageCount, safePage, rangeStart, rangeEnd } = useTableList(
    filtered,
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
  }, [search, categoryFilter, statusFilter]);

  useEffect(() => {
    setPage((p) => Math.min(p, pageCount));
  }, [pageCount]);

  const categories = meta?.categories || Object.keys(CAT_LABELS);

  // The saved contractor or client stays selectable even if it has since left the list.
  const editing = editId ? expenses.find((e) => e.id === editId) : undefined;
  const contractorOptions = contractors.map((c) => ({
    value: c.id,
    label: c.type === 'sub' ? `${c.name} (sub-contractor)` : c.name,
  }));
  if (editing?.contractor_id && !contractorOptions.some((o) => o.value === editing.contractor_id)) {
    contractorOptions.push({ value: editing.contractor_id, label: editing.contractor_name || 'Contractor' });
  }
  const expenseClientOptions = clients.map((c) => ({ value: String(c.id), label: c.name }));
  if (editing?.client_id && !expenseClientOptions.some((o) => o.value === String(editing.client_id))) {
    expenseClientOptions.push({ value: String(editing.client_id), label: editing.client_name || 'Client' });
  }

  const FormFields = (
    <div className="grid gap-4 sm:grid-cols-2">
      <div>
        <Label>Expense date</Label>
        <Input
          type="date"
          value={form.expense_date}
          onChange={(ev) => {
            setForm((f) => ({ ...f, expense_date: ev.target.value }));
            if (formErrors.expense_date) setFormErrors((e) => ({ ...e, expense_date: undefined }));
          }}
        />
        {formErrors.expense_date ? <p className="text-xs text-destructive mt-1">{formErrors.expense_date}</p> : null}
      </div>
      <div>
        <Label>Category</Label>
        <Select
          value={form.category}
          onValueChange={(v) => {
            setForm((f) => ({ ...f, category: v }));
            if (formErrors.category) setFormErrors((e) => ({ ...e, category: undefined }));
          }}
        >
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            {categories.map((c) => (
              <SelectItem key={c} value={c}>{CAT_LABELS[c] || c}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {formErrors.category ? <p className="text-xs text-destructive mt-1">{formErrors.category}</p> : null}
      </div>
      <div>
        <Label>Vendor / supplier</Label>
        <Select
          value={form.vendor_id || 'none'}
          onValueChange={(v) => {
            if (v === 'none') {
              setForm((f) => ({ ...f, vendor_id: '', vendor_name: '' }));
              return;
            }
            const vend = vendors.find((x) => String(x.id) === v);
            setForm((f) => ({ ...f, vendor_id: v, vendor_name: vend?.name || '' }));
          }}
        >
          <SelectTrigger>
            <SelectValue placeholder="Select vendor" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">None / free text</SelectItem>
            {vendors.map((v) => (
              <SelectItem key={v.id} value={String(v.id)}>
                {v.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {!form.vendor_id ? (
          <Input
            className="mt-2"
            placeholder="Or type a vendor name"
            value={form.vendor_name}
            onChange={(ev) => setForm((f) => ({ ...f, vendor_name: ev.target.value }))}
          />
        ) : null}
      </div>
      <div>
        <Label>Reference / invoice no.</Label>
        <Input value={form.reference_number} onChange={(ev) => setForm((f) => ({ ...f, reference_number: ev.target.value }))} />
      </div>
      <div>
        <Label>Contractor</Label>
        <SearchableSelect
          value={form.contractor_id}
          options={contractorOptions}
          noneOption={{ value: '', label: 'No contractor' }}
          searchPlaceholder="Search contractors…"
          onChange={(v) => setForm((f) => ({ ...f, contractor_id: v }))}
        />
      </div>
      <div>
        <Label>Client</Label>
        <SearchableSelect
          value={form.client_id}
          options={expenseClientOptions}
          noneOption={{ value: '', label: 'No client' }}
          searchPlaceholder="Search clients…"
          onChange={(v) => setForm((f) => ({ ...f, client_id: v }))}
        />
      </div>
      <div className="sm:col-span-2">
        <Label>Description / notes</Label>
        <textarea
          className="w-full min-h-[60px] rounded-md border border-input bg-background px-3 py-2 text-sm"
          value={form.description}
          onChange={(ev) => setForm((f) => ({ ...f, description: ev.target.value }))}
          rows={2}
          maxLength={2000}
        />
      </div>
      <div>
        <Label>Amount (ex VAT)</Label>
        <Input
          type="number"
          min="0"
          step="0.01"
          value={form.amount_ex_vat}
          onChange={(ev) => {
            setForm((f) => ({ ...f, amount_ex_vat: ev.target.value }));
            if (formErrors.amount_ex_vat) setFormErrors((e) => ({ ...e, amount_ex_vat: undefined }));
          }}
        />
        {formErrors.amount_ex_vat ? <p className="text-xs text-destructive mt-1">{formErrors.amount_ex_vat}</p> : null}
      </div>
      <div className="sm:col-span-2 flex items-center gap-2 pt-6">
        <input
          id="vat_exempt"
          type="checkbox"
          checked={form.vat_exempt}
          onChange={(ev) => setForm((f) => ({ ...f, vat_exempt: ev.target.checked }))}
          className="size-4 rounded border"
        />
        <Label htmlFor="vat_exempt" className="cursor-pointer">No VAT on this expense</Label>
      </div>
      <div>
        <Label>VAT (20%)</Label>
        <Input readOnly value={gbp(form.vat_exempt ? 0 : vatPreview.vat)} className="bg-muted" />
      </div>
      <div>
        <Label>Total (inc VAT)</Label>
        <Input readOnly value={gbp(vatPreview.total)} className="bg-muted" />
      </div>
      <div>
        <Label>Payment method</Label>
        <Select value={form.payment_method} onValueChange={(v) => setForm((f) => ({ ...f, payment_method: v }))}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            {(meta?.payment_methods || Object.keys(METHOD_LABELS)).map((m) => (
              <SelectItem key={m} value={m}>{METHOD_LABELS[m] || m}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div>
        <Label>Payment status</Label>
        <Select value={form.payment_status} onValueChange={(v) => setForm((f) => ({ ...f, payment_status: v }))}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            {(meta?.payment_statuses || Object.keys(STATUS_LABELS)).map((s) => (
              <SelectItem key={s} value={s}>{STATUS_LABELS[s] || s}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {canWrite && (
        <div className="sm:col-span-2">
          <Label>Supporting document (PNG/JPEG, max 300 KB)</Label>
          <Input
            type="file"
            accept="image/avif,image/*,.avif"
            onChange={(ev) => {
              const f = ev.target.files?.[0];
              if (f && validateDoc(f)) setDocFile(f);
              else if (f) ev.target.value = '';
            }}
          />
          {docFile && <p className="text-xs text-muted-foreground mt-1">{docFile.name} ({Math.round(docFile.size / 1024)} KB)</p>}
        </div>
      )}
    </div>
  );

  const netPayable = (dashboard?.net_vat_payable ?? 0) >= 0;
  const stats: ExpenseStat[] = dashboard
    ? [
        {
          label: 'Total expenses',
          value: gbp(dashboard.total_expenses_inc_vat),
          icon: FileText,
          tone: 'blue',
          caption: `Ex VAT ${gbp(dashboard.total_expenses_ex_vat)}`,
        },
        { label: 'Expense VAT', value: gbp(dashboard.total_expense_vat), icon: Activity, tone: 'amber', accent: 'text-warning' },
        {
          label: 'Invoice VAT',
          value: gbp(dashboard.total_invoice_vat),
          icon: TrendingUp,
          tone: 'indigo',
          caption: `${dashboard.issued_invoice_count ?? 0} invoice${dashboard.issued_invoice_count === 1 ? '' : 's'}`,
        },
        {
          label: netPayable ? 'Net VAT payable' : 'Net VAT reclaimable',
          value: gbp(Math.abs(dashboard.net_vat_payable)),
          icon: netPayable ? TrendingUp : TrendingDown,
          tone: netPayable ? 'red' : 'green',
          accent: netPayable ? 'text-primary' : 'text-success',
        },
      ]
    : [];

  const clearFilters = () => {
    setSearch('');
    setCategoryFilter('all');
    setStatusFilter('all');
  };

  const exportExpenses = () =>
    downloadCsv(
      `expenses-${startDate}-to-${endDate}.csv`,
      ['Date', 'Category', 'Vendor', 'Contractor', 'Client', 'Reference', 'Description', 'Ex VAT', 'VAT', 'Total', 'Payment method', 'Status'],
      filteredRows.map((e) => [
        e.expense_date,
        CAT_LABELS[e.category] || e.category,
        e.vendor_name,
        e.contractor_name,
        e.client_name,
        e.reference_number,
        e.description,
        e.amount_ex_vat.toFixed(2),
        e.vat_amount.toFixed(2),
        e.total_amount.toFixed(2),
        e.payment_method ? METHOD_LABELS[e.payment_method] || e.payment_method : '',
        STATUS_LABELS[e.payment_status] || e.payment_status,
      ])
    );

  const canBulk = canDelete;
  const bulkAllIds = useMemo(() => filteredRows.map((e) => e.id), [filteredRows]);
  const bulkPageIds = useMemo(() => pageRows.map((e) => e.id), [pageRows]);
  const selection = useBulkSelection(bulkAllIds);

  return (
    <ProtectedRoute>
      <AppShell>
        {user?.enabled_modules?.expenses === false ? (
          <div className="p-8 text-center text-muted-foreground">Expenses module is not enabled for your account.</div>
        ) : (
        <ModulePage>
          <DashboardHeader
            title="Expenses"
            hint="Net VAT is the VAT you charged on issued invoices less the VAT you paid on expenses, over the period selected below."
            description="Record business expenses, reclaim VAT and keep the supporting documents."
            actions={
              canWrite ? (
                <Dialog open={addOpen} onOpenChange={(o) => { setAddOpen(o); if (!o) resetForm(); }}>
                  <DialogTrigger asChild>
                    <Button onClick={() => { resetForm(); setAddOpen(true); }}>
                      <Plus className="size-4 mr-1" />
                      Add expense
                    </Button>
                  </DialogTrigger>
                  <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
                    <DialogHeader>
                      <DialogTitle>{editId ? 'Edit expense' : 'Add expense'}</DialogTitle>
                    </DialogHeader>
                    {FormFields}
                    <div className="flex justify-end gap-2 pt-2">
                      <Button variant="outline" onClick={() => { setAddOpen(false); resetForm(); }}>Cancel</Button>
                      <Button onClick={handleSubmit} disabled={submitting}>{submitting ? 'Saving…' : editId ? 'Update' : 'Save'}</Button>
                    </div>
                  </DialogContent>
                </Dialog>
              ) : undefined
            }
          />

          <Card className={cn(SURFACE, 'flex flex-row flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3')}>
            <div className="grid w-full grid-cols-2 gap-3 sm:flex sm:w-auto sm:items-center sm:gap-4">
              <div className="min-w-0 sm:flex sm:items-center sm:gap-2.5">
                <Label htmlFor="exp-from" className="text-sm max-sm:mb-1">From</Label>
                <Input id="exp-from" type="date" value={startDate} max={endDate || undefined} onChange={(e) => setStartDate(e.target.value)} className="w-full sm:w-40" />
              </div>
              <div className="min-w-0 sm:flex sm:items-center sm:gap-2.5">
                <Label htmlFor="exp-to" className="text-sm max-sm:mb-1">To</Label>
                <Input id="exp-to" type="date" value={endDate} min={startDate || undefined} onChange={(e) => setEndDate(e.target.value)} className="w-full sm:w-40" />
              </div>
            </div>
            <span aria-hidden className="h-7 w-px bg-border max-lg:hidden" />
            <div role="group" aria-label="Quarter" className="grid w-full grid-cols-4 gap-2 sm:flex sm:w-auto">
              {[1, 2, 3, 4].map((q) => {
                const yr = new Date().getFullYear();
                const { start, end } = quarterRange(yr, q);
                const active = start === startDate && end === endDate;
                return (
                  <Button
                    key={q}
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-pressed={active}
                    className={cn('max-sm:px-1', active && 'border-primary bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary dark:border-primary dark:bg-primary/15')}
                    onClick={() => { setStartDate(start); setEndDate(end); }}
                  >
                    Q{q} {yr}
                  </Button>
                );
              })}
            </div>
          </Card>

          {tab === 'expenses' && stats.length ? <ExpenseStats stats={stats} /> : null}

          <ModuleTabs
            tabs={[
              { id: 'expenses', label: 'Expenses' },
              { id: 'reports', label: 'Reports' },
              { id: 'vat', label: 'VAT' },
            ]}
            value={tab}
            onChange={setTab}
          />

          {tab === 'expenses' && (
            <>
              <Card className={cn(SURFACE, 'min-w-0 overflow-hidden')}>
                <div className="flex flex-wrap items-end gap-3 border-b border-hairline p-4">
                  <div className="flex min-w-0 flex-wrap items-center gap-2 self-center max-xl:w-full">
                    <h2 className="mr-1 text-[15px] font-semibold tracking-tight">Category summary</h2>
                    {dashboard?.category_summary.map((c) => {
                      const on = categoryFilter === c.category;
                      return (
                        <button
                          key={c.category}
                          type="button"
                          aria-pressed={on}
                          title={on ? 'Show every category' : `Show only ${CAT_LABELS[c.category] || c.category}`}
                          onClick={() => setCategoryFilter(on ? 'all' : c.category)}
                          className={cn(
                            'rounded-lg border px-2.5 py-1 text-sm transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                            on && 'border-primary bg-primary/10'
                          )}
                        >
                          <span className="font-medium">{CAT_LABELS[c.category] || c.category}</span>{' '}
                          <span className="tabular-nums text-muted-foreground">
                            {gbp(c.total_inc_vat)} ({c.count})
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="grid w-full min-w-0 grid-cols-2 items-end gap-3 sm:flex sm:flex-wrap xl:ml-auto xl:w-auto xl:flex-1 xl:flex-nowrap xl:justify-end">
                    <div className="relative min-w-0 max-sm:col-span-2 sm:basis-full xl:flex-1 xl:basis-0 xl:max-w-sm xl:min-w-56">
                      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                      <Input className="pl-9" aria-label="Search expenses" placeholder="Vendor, reference or description…" value={search} onChange={(e) => setSearch(e.target.value)} />
                    </div>
                    <div className="min-w-0 space-y-1 sm:w-40">
                      <Label className="text-xs text-muted-foreground">Category</Label>
                      <Select value={categoryFilter} onValueChange={setCategoryFilter}>
                        <SelectTrigger className="w-full" aria-label="Category"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">All categories</SelectItem>
                          {categories.map((c) => <SelectItem key={c} value={c}>{CAT_LABELS[c] || c}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="min-w-0 space-y-1 sm:w-36">
                      <Label className="text-xs text-muted-foreground">Status</Label>
                      <Select value={statusFilter} onValueChange={setStatusFilter}>
                        <SelectTrigger className="w-full" aria-label="Status"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">All statuses</SelectItem>
                          {(meta?.payment_statuses || Object.keys(STATUS_LABELS)).map((s) => (
                            <SelectItem key={s} value={s}>{STATUS_LABELS[s] || s}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <Button variant="outline" onClick={clearFilters}>
                      <X className="mr-1.5 size-4" />
                      Clear
                    </Button>
                    <Button variant="outline" onClick={exportExpenses} disabled={total === 0}>
                      <Download className="mr-1.5 size-4" />
                      Export
                    </Button>
                  </div>
                </div>
                <div className="px-4 pb-4 pt-1">
                  {loading ? (
                    <InlineKpiTableSkeleton />
                  ) : pageRows.length === 0 ? (
                    <div className="text-center py-8 text-muted-foreground">
                      {expenses.length ? 'No expenses match your search and filters.' : 'No expenses in this period.'}
                    </div>
                  ) : (
                    <>
                      {canBulk ? (
                        <BulkActionBar selection={selection} noun="expense" allIds={bulkAllIds}>
                          <BulkDeleteButton
                            selection={selection}
                            noun="expense"
                            deleteOne={(id) => api.expenses.delete(id)}
                            onDone={() => { void loadAll(); }}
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
                            <SortableHead label="Date" colKey="date" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                            <SortableHead label="Category" colKey="category" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                            <SortableHead label="Vendor" colKey="vendor" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                            <TableHead>Reference</TableHead>
                            <SortableHead label="Ex VAT" colKey="ex_vat" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right" />
                            <SortableHead label="VAT" colKey="vat" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right" />
                            <SortableHead label="Total" colKey="total" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right" />
                            <SortableHead label="Status" colKey="status" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                            <TableHead className="w-44 text-right">Actions</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {pageRows.map((e: Expense) => (
                            <TableRow key={e.id}>
                              {canBulk ? (
                                <TableCell className="w-8">
                                  <RowCheckbox selection={selection} id={e.id} label={`Select expense ${e.id}`} />
                                </TableCell>
                              ) : null}
                              <TableCell>{expenseDay(e.expense_date)}</TableCell>
                              <TableCell>{CAT_LABELS[e.category] || e.category}</TableCell>
                              <TableCell className="max-w-[12rem] truncate" title={e.vendor_name || undefined}>
                                {e.vendor_name || '—'}
                                {e.contractor_name ? (
                                  <span className="block truncate text-xs text-muted-foreground" title={e.contractor_name}>Contractor: {e.contractor_name}</span>
                                ) : null}
                                {e.client_name ? (
                                  <span className="block truncate text-xs text-muted-foreground" title={e.client_name}>Client: {e.client_name}</span>
                                ) : null}
                              </TableCell>
                              <TableCell className="max-w-[120px] truncate">{e.reference_number || '—'}</TableCell>
                              <TableCell className="text-right tabular-nums">{gbp(e.amount_ex_vat)}</TableCell>
                              <TableCell className="text-right tabular-nums">{gbp(e.vat_amount)}</TableCell>
                              <TableCell className="text-right font-semibold tabular-nums">{gbp(e.total_amount)}</TableCell>
                              <TableCell>
                                <Pill
                                  dot
                                  tone={
                                    e.payment_status === 'paid'
                                      ? 'positive'
                                      : e.payment_status === 'overdue'
                                        ? 'danger'
                                        : e.payment_status === 'pending'
                                          ? 'warning'
                                          : 'muted'
                                  }
                                >
                                  {STATUS_LABELS[e.payment_status] || e.payment_status}
                                </Pill>
                              </TableCell>
                              <TableCell>
                                <div className="flex justify-end gap-1">
                                  {e.payment_status === 'paid' && e.vendor_name ? (
                                    <Button type="button" variant="ghost" size="icon" onClick={() => void downloadRemittance(e)} title="Download remittance advice">
                                      <ReceiptText className="size-4" />
                                    </Button>
                                  ) : null}
                                  {e.payment_status === 'paid' && e.vendor_name && canWrite ? (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      title="Send remittance advice"
                                      onClick={() =>
                                        setSendRequest({
                                          title: `Send remittance to ${e.vendor_name}`,
                                          description: 'The remittance advice is emailed as a PDF attachment.',
                                          email: e.vendor_email,
                                          send: (to) => api.expenses.sendRemittance(e.id, to),
                                        })
                                      }
                                    >
                                      <Send className="size-4" />
                                    </Button>
                                  ) : null}
                                  {e.has_document && (
                                    <Button type="button" variant="ghost" size="icon" onClick={() => downloadDoc(e.id)} title="Download document">
                                      <Download className="size-4" />
                                    </Button>
                                  )}
                                  {canWrite && (
                                    <Button type="button" variant="ghost" size="icon" onClick={() => openEdit(e)} title="Edit">
                                      <Pencil className="size-4" />
                                    </Button>
                                  )}
                                  {canDelete && (
                                    <Button type="button" variant="ghost" size="icon" onClick={() => handleDelete(e.id)} title="Delete">
                                      <Trash2 className="size-4 text-destructive" />
                                    </Button>
                                  )}
                                </div>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-3 text-sm">
                        <p className="text-muted-foreground tabular-nums">
                          {pageCount > 1
                            ? `Showing ${rangeStart}–${rangeEnd} of ${total} expenses`
                            : `Showing ${total} expense${total === 1 ? '' : 's'}`}
                        </p>
                        <div className="flex items-center gap-2">
                          <span className="text-muted-foreground">Rows</span>
                          <Select value={String(pageSize)} onValueChange={(v) => { setPageSize(Number(v)); setPage(1); }}>
                            <SelectTrigger className="w-[76px]" aria-label="Rows per page"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              {TABLE_PAGE_SIZES.map((n) => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}
                            </SelectContent>
                          </Select>
                          <Button variant="outline" size="icon" className="ml-2" aria-label="Previous page" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}>
                            <ChevronLeft className="size-4" />
                          </Button>
                          <span className="min-w-10 text-center tabular-nums">{safePage} / {pageCount}</span>
                          <Button variant="outline" size="icon" aria-label="Next page" disabled={safePage >= pageCount} onClick={() => setPage(safePage + 1)}>
                            <ChevronRight className="size-4" />
                          </Button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </Card>

              <SendDocumentDialog request={sendRequest} onClose={() => setSendRequest(null)} />

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,4fr)]">
                <Panel title="Recent expenses">
                  {dashboard?.recent_expenses.length ? (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Date</TableHead>
                          <TableHead>Vendor</TableHead>
                          <TableHead>Category</TableHead>
                          <TableHead className="text-right">Total</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {dashboard.recent_expenses.slice(0, 6).map((e) => (
                          <TableRow key={e.id}>
                            <TableCell>{expenseDay(e.expense_date)}</TableCell>
                            <TableCell className="max-w-[12rem] truncate" title={e.vendor_name || undefined}>{e.vendor_name || '—'}</TableCell>
                            <TableCell>{CAT_LABELS[e.category] || e.category}</TableCell>
                            <TableCell className="text-right font-semibold tabular-nums">{gbp(e.total_amount)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  ) : (
                    <p className="py-6 text-center text-sm text-muted-foreground">{loading ? 'Loading…' : 'No expenses recorded yet.'}</p>
                  )}
                </Panel>
                <Panel title="Quick links">
                  <ul className="divide-y divide-hairline">
                    {QUICK_LINKS.map((l) => (
                      <li key={l.href}>
                        <Link href={l.href} className="group flex items-center gap-3.5 rounded-md py-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                          <IconTile icon={l.icon} tone="orange" />
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-semibold group-hover:text-primary">{l.title}</span>
                            <span className="block text-xs text-muted-foreground">{l.description}</span>
                          </span>
                          <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                </Panel>
              </div>
            </>
          )}

          {tab === 'reports' && dashboard ? (
            <ExpenseReportsTab expenses={expenses} startDate={startDate} endDate={endDate} />
          ) : null}

          {tab === 'vat' && dashboard ? (
            <ExpenseVatTab
              expenses={expenses}
              dashboard={dashboard}
              startDate={startDate}
              endDate={endDate}
              onReview={() => {
                clearFilters();
                setTab('expenses');
              }}
            />
          ) : null}
        </ModulePage>
        )}
      </AppShell>
    </ProtectedRoute>
  );
}
