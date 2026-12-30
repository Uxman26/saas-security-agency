'use client';
import { InlineTableSkeleton } from '@/components/skeletons';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useForm, type Resolver } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ContactNumberInput } from '@/components/ui/contact-number-input';
import { sanitizeContactNumber } from '@/lib/phone';
import { Label } from '@/components/ui/label';
import {
  useClients,
  useCreateClient,
  useUpdateClient,
  useDeleteClient,
  useRestoreClient,
  useClientRenewals,
  useRenewClientContract,
} from '@/hooks/use-clients';
import { PasswordInput } from '@/components/ui/password-input';
import { PortalLoginPanel } from '@/components/portal-login-panel';
import { ClientBankAccountsPanel } from '@/components/client-bank-accounts-panel';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { clientCreateSchema, clientSchema, clientRenewSchema, PASSWORD_REQUIREMENTS_MSG } from '@/lib/validation';
import type { Client, RecordView } from '@/lib/types';
import { DeleteRecordDialog, type DeleteRecordTarget } from '@/components/delete-record-dialog';
import { BulkActionBar, BulkDeleteButton, RowCheckbox, SelectAllCheckbox, useBulkSelection } from '@/components/bulk-select';
import { useQueryClient } from '@tanstack/react-query';
import type { z } from 'zod';
import { EmailDialog } from '@/components/email-dialog';
import { SortableHead, TablePaginationBar } from '@/components/table-controls';
import {
  DashboardHeader,
  FilterBar,
  FilterField,
  Pill,
  QuickLinks,
  RecordAvatar,
  ResultsCard,
  RowActionsMenu,
  ShowingCount,
  StatCards,
  type ResultsView,
  type StatCardSpec,
} from '@/components/module-dashboard';
import { DEFAULT_TABLE_PAGE_SIZE, useTableList, useTableSort } from '@/lib/use-table-list';
import { Building2, Eye, Pencil, Trash2, CalendarClock, History, ArchiveRestore, CheckCircle2, AlertTriangle, MapPin, FileText, Users, FolderOpen } from 'lucide-react';
import { EntityDocumentsPanel } from '@/components/documents/entity-documents-panel';
import { toast } from '@/lib/toast';
import { assertEmailAvailable, DUPLICATE_EMAIL_MESSAGE, isDuplicateEmailError } from '@/lib/email-availability';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { DEFAULT_SITE_COLOR, SiteColorPicker } from '@/components/site-color-picker';
import { useAuth } from '@/contexts/auth-context';
import { canModule } from '@/lib/permissions';
import { CLIENT_BILLING_KEYS, STD_ADDRESS_KEYS, formatAddress, readAddress } from '@/lib/address';
import { FormAddressFields } from '@/components/address-fields';
import { DEFAULT_COUNTRY } from '@/lib/countries';
import { BulkExportButton, BulkImportButton } from '@/components/bulk-io-dialog';
type ClientFormData = z.output<typeof clientSchema>;
type RenewFormData = z.output<typeof clientRenewSchema>;

function stripEmptyDates<T extends ClientFormData>(data: T): T {
  return {
    ...data,
    contract_start_date: data.contract_start_date?.trim() || undefined,
    contract_end_date: data.contract_end_date?.trim() || undefined,
  };
}

function contractTone(end?: string): { label: string; tone: 'none' | 'ok' | 'soon' | 'expired' } {
  if (!end) return { label: '—', tone: 'none' };
  const endMs = new Date(`${end}T12:00:00`).getTime();
  const t = new Date();
  t.setHours(12, 0, 0, 0);
  const days = Math.round((endMs - t.getTime()) / 86400000);
  if (days < 0) return { label: 'Expired', tone: 'expired' };
  if (days <= 30) return { label: `${days}d left`, tone: 'soon' };
  return { label: 'Valid', tone: 'ok' };
}

function statusClass(tone: 'none' | 'ok' | 'soon' | 'expired') {
  if (tone === 'expired') return 'text-red-600 dark:text-red-400 font-medium';
  if (tone === 'soon') return 'text-amber-600 dark:text-amber-500 font-medium';
  if (tone === 'ok') return 'text-green-600 dark:text-green-500 font-medium';
  return 'text-muted-foreground';
}

/** The client's own status, set on its form. Contract dates are shown apart from it. */
const clientStatus = (c: Client): 'active' | 'inactive' => (c.status === 'inactive' ? 'inactive' : 'active');

function ClientStatusPill({ client }: { client: Client }) {
  const active = clientStatus(client) === 'active';
  return (
    <Pill dot tone={active ? 'positive' : 'muted'}>
      {active ? 'Active' : 'Inactive'}
    </Pill>
  );
}

function ClientForm({
  form,
  onSubmit,
  isPending,
  submitLabel,
  allowLogin = false,
}: {
  form: ReturnType<typeof useForm<ClientFormData>>;
  onSubmit: (data: ClientFormData) => void;
  isPending: boolean;
  submitLabel: string;
  /** Only the Add dialog provisions logins; editing a client must not silently make one. */
  allowLogin?: boolean;
}) {
  const { register, handleSubmit, watch, setValue, formState: { errors } } = form;
  const createLogin = watch('create_login');
  const individual = watch('customer_type') === 'individual';
  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1 sm:col-span-2">
          <Label>{individual ? 'Full name' : 'Company / customer name'} <span className="text-destructive">*</span></Label>
          <Input {...register('name')} placeholder={individual ? 'Jane Smith' : 'Acme Ltd'} />
          {errors.name && <p className="text-xs text-destructive">{errors.name.message}</p>}
        </div>
        <div className="space-y-1">
          <Label htmlFor="client-type">Customer type</Label>
          <select id="client-type" className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" {...register('customer_type')}>
            <option value="business">Business</option>
            <option value="individual">Individual</option>
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="client-status">Status</Label>
          <select id="client-status" className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" {...register('status')}>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
        </div>
        <div className="space-y-1">
          <Label>Email <span className="text-destructive">*</span></Label>
          <Input type="email" {...register('email')} placeholder="contact@client.com" />
          {errors.email && <p className="text-xs text-destructive">{errors.email.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Phone</Label>
          <ContactNumberInput {...register('phone')} placeholder="+442000000000" />
          {errors.phone && <p className="text-xs text-destructive">{errors.phone.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Contact Person</Label>
          <Input {...register('contact_person')} placeholder="Jane Doe" />
        </div>
        <div className="space-y-1">
          <Label>Mobile</Label>
          <ContactNumberInput {...register('mobile')} placeholder="+447000000000" />
          {errors.mobile && <p className="text-xs text-destructive">{errors.mobile.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Website</Label>
          <Input {...register('website')} placeholder="www.example.com" />
          {errors.website && <p className="text-xs text-destructive">{errors.website.message}</p>}
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>Reference <span className="text-muted-foreground font-normal">(optional)</span></Label>
          <Input {...register('reference')} placeholder="Who referred this customer?" />
          {errors.reference && <p className="text-xs text-destructive">{errors.reference.message}</p>}
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>Client colour</Label>
          <SiteColorPicker
            value={watch('color') || DEFAULT_SITE_COLOR}
            onChange={(c) => setValue('color', c, { shouldDirty: true })}
          />
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>CC emails for invoices</Label>
          <Input {...register('invoice_cc_emails')} placeholder="e.g. manager@example.com, finance@example.com" />
          {errors.invoice_cc_emails ? (
            <p className="text-xs text-destructive">{errors.invoice_cc_emails.message}</p>
          ) : (
            <p className="text-xs text-muted-foreground">
              Copied in automatically when an invoice for this client is emailed. Separate with commas, up to 10.
            </p>
          )}
        </div>
        <div className="sm:col-span-2">
          <FormAddressFields form={form} keys={STD_ADDRESS_KEYS} idPrefix="client" />
        </div>
        <div className="sm:col-span-2 border-t pt-3">
          <p className="text-sm font-semibold">Registered company / billing details</p>
          <p className="text-xs text-muted-foreground">
            Used on invoices and statements only. The rota keeps the name and address above. Leave blank to use them.
          </p>
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>Registered company name</Label>
          <Input {...register('billing_name')} placeholder="e.g. ABC Holdings Limited" />
          {errors.billing_name && <p className="text-xs text-destructive">{errors.billing_name.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>VAT number</Label>
          <Input {...register('vat_number')} placeholder="GB123456789" />
          {errors.vat_number && <p className="text-xs text-destructive">{errors.vat_number.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Company registration no.</Label>
          <Input {...register('company_number')} placeholder="12345678" />
          {errors.company_number && <p className="text-xs text-destructive">{errors.company_number.message}</p>}
        </div>
        <div className="sm:col-span-2 space-y-2">
          <Label className="text-sm font-medium">Registered / billing address</Label>
          <FormAddressFields form={form} keys={CLIENT_BILLING_KEYS} idPrefix="client-billing" />
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>Payment terms (days)</Label>
          <Input type="number" min={0} max={365} step={1} className="sm:max-w-[200px]" {...register('payment_terms_days')} placeholder="e.g. 30" />
          {errors.payment_terms_days ? (
            <p className="text-xs text-destructive">{errors.payment_terms_days.message}</p>
          ) : (
            <p className="text-xs text-muted-foreground">How many days this customer has to pay. Leave blank if there are no agreed terms.</p>
          )}
        </div>
        <div className="space-y-1">
          <Label>Contract start</Label>
          <Input type="date" {...register('contract_start_date')} />
        </div>
        <div className="space-y-1">
          <Label>Contract end</Label>
          <Input type="date" {...register('contract_end_date')} />
        </div>
        <div className="space-y-1 sm:col-span-2 flex items-center gap-2 pt-1">
          <input type="checkbox" id="drsd" className="size-4 accent-primary" {...register('double_rate_special_days')} />
          <Label htmlFor="drsd" className="font-normal cursor-pointer">
            Double billing rate on bank holidays & special days (when defined in Settings)
          </Label>
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>Notes</Label>
          <Textarea rows={3} {...register('notes')} placeholder="Anything worth knowing about this customer" />
          {errors.notes && <p className="text-xs text-destructive">{errors.notes.message}</p>}
        </div>
      </div>

      {allowLogin && (
        <div className="rounded-md border p-3 space-y-3">
          <div className="flex items-start gap-2">
            <input
              type="checkbox"
              id="create_login"
              className="size-4 mt-0.5 accent-primary"
              {...register('create_login')}
            />
            <div className="space-y-0.5">
              <Label htmlFor="create_login" className="font-normal cursor-pointer">
                Create a portal login for this client
              </Label>
              <p className="text-xs text-muted-foreground">
                Signs in with the Email above and gets the Client role. Manage what that role
                can see in Settings → Roles &amp; Permissions.
              </p>
            </div>
          </div>

          {createLogin && (
            <div className="space-y-1">
              <Label>
                Login password <span className="text-destructive">*</span>
              </Label>
              <PasswordInput autoComplete="new-password" {...register('login_password')} />
              {errors.login_password ? (
                <p className="text-xs text-destructive">{errors.login_password.message}</p>
              ) : (
                <p className="text-xs text-muted-foreground">{PASSWORD_REQUIREMENTS_MSG}</p>
              )}
            </div>
          )}
        </div>
      )}

      <Button type="submit" className="w-full" disabled={isPending}>
        {isPending ? 'Saving...' : submitLabel}
      </Button>
    </form>
  );
}

function RenewalHistoryDialog({ clientId, clientName }: { clientId: number; clientName: string }) {
  const { data: rows = [], isLoading } = useClientRenewals(clientId);
  return (
    <DialogContent className="sm:max-w-lg max-h-[85vh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Renewal history — {clientName}</DialogTitle>
      </DialogHeader>
      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No renewals recorded yet.</p>
      ) : (
        <ul className="space-y-3 text-sm">
          {rows.map((r) => (
            <li key={r.id} className="border border-border rounded-md p-3">
              <div className="font-medium">
                {r.previous_end_date ?? '—'} → {r.new_end_date}
              </div>
              {r.note ? <p className="text-muted-foreground mt-1">{r.note}</p> : null}
              <p className="text-xs text-muted-foreground mt-1">{new Date(r.created_at).toLocaleString()}</p>
            </li>
          ))}
        </ul>
      )}
    </DialogContent>
  );
}

/** Read-only client details, for roles that hold clients.view without clients.edit. */
function ClientDetailsDialog({ client, canEdit = false }: { client: Client; canEdit?: boolean }) {
  const { label, tone } = contractTone(client.contract_end_date);
  const rows: Array<[string, string]> = [
    ['Name', client.name],
    ['Status', clientStatus(client) === 'active' ? 'Active' : 'Inactive'],
    ['Customer type', client.customer_type === 'individual' ? 'Individual' : 'Business'],
    ['Contact person', client.contact_person || '—'],
    ['Email', client.email || '—'],
    ['Phone', client.phone || '—'],
    ['Mobile', client.mobile || '—'],
    ['Website', client.website || '—'],
    ['VAT number', client.vat_number || '—'],
    ['Company registration no.', client.company_number || '—'],
    ['Payment terms', client.payment_terms_days != null ? `${client.payment_terms_days} days` : '—'],
    ['Reference', client.reference || '—'],
    ['Address', formatAddress(readAddress(client, STD_ADDRESS_KEYS)) || '—'],
    ['Registered company name', client.billing_name || '—'],
    [
      'Billing address',
      formatAddress(readAddress(client, CLIENT_BILLING_KEYS)) || '—',
    ],
    ['Contract start', client.contract_start_date || '—'],
    ['Contract end', client.contract_end_date || '—'],
    ['Double rate on special days', client.double_rate_special_days ? 'Yes' : 'No'],
    ['Notes', client.notes || '—'],
    ['Added', new Date(client.created_at).toLocaleString()],
  ];
  return (
    <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Client — {client.name}</DialogTitle>
      </DialogHeader>
      <dl className="grid grid-cols-1 sm:grid-cols-[minmax(0,10rem)_1fr] gap-x-4 gap-y-2 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="break-words whitespace-pre-line font-medium">{v}</dd>
          </div>
        ))}
        <dt className="text-muted-foreground">Contract</dt>
        <dd className={statusClass(tone)}>{label}</dd>
      </dl>
      <ClientBankAccountsPanel clientId={client.id} canEdit={canEdit} />
    </DialogContent>
  );
}

export default function ClientsPage() {
  // The API is the real boundary; these stop the UI offering actions it
  // already knows the role will be refused.
  const { user: permUser } = useAuth();
  const canCreateMod = canModule(permUser, 'clients', 'create');
  const canEditMod = canModule(permUser, 'clients', 'edit');
  // Each mirrors the exact right the API checks, so nobody is offered an action it will refuse.
  const canArchiveMod = canModule(permUser, 'clients', 'archive');
  const canRestoreMod = canModule(permUser, 'clients', 'restore');
  const canPurgeMod = canModule(permUser, 'clients', 'delete_permanent');
  const canViewMod = canModule(permUser, 'clients', 'view');
  const [viewClient, setViewClient] = useState<Client | null>(null);
  const [docsClient, setDocsClient] = useState<Client | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editingClient, setEditingClient] = useState<Client | null>(null);
  const [renewClient, setRenewClient] = useState<Client | null>(null);
  const [historyClient, setHistoryClient] = useState<Client | null>(null);
  const [search, setSearch] = useState('');
  const [activeFilter, setActiveFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'valid' | 'soon' | 'expired' | 'none'>('all');
  const { sortKey, sortDir, toggleSort } = useTableSort();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_TABLE_PAGE_SIZE);
  const [resultsView, setResultsView] = useState<ResultsView>('list');

  // Archived clients live behind their own tab: out of every list and picker, still
  // there to restore or delete outright.
  const [listView, setListView] = useState<RecordView>('active');
  const { data: clients = [], isLoading, refetch, isRefetching } = useClients(listView);
  const { data: archivedClients = [] } = useClients('archived');
  const [deleteTarget, setDeleteTarget] = useState<DeleteRecordTarget | null>(null);
  const createClient = useCreateClient();
  const updateClient = useUpdateClient();
  const deleteClient = useDeleteClient();
  const restoreClient = useRestoreClient();
  const renewContract = useRenewClientContract();

  const clientDefaults: ClientFormData = {
    name: '',
    email: '',
    invoice_cc_emails: '',
    phone: '',
    address: '',
    town_city: '',
    county: '',
    postcode: '',
    address_line_2: '',
    country: DEFAULT_COUNTRY,
    billing_address_line_2: '',
    billing_country: '',
    billing_name: '',
    billing_address: '',
    billing_town_city: '',
    billing_county: '',
    billing_postcode: '',
    contact_person: '',
    status: 'active',
    customer_type: 'business',
    mobile: '',
    website: '',
    vat_number: '',
    company_number: '',
    payment_terms_days: null,
    notes: '',
    reference: '',
    color: '',
    double_rate_special_days: false,
    contract_start_date: '',
    contract_end_date: '',
    create_login: false,
    login_password: '',
  };
  const addForm = useForm<ClientFormData>({
    resolver: zodResolver(clientCreateSchema) as Resolver<ClientFormData>,
    defaultValues: clientDefaults,
  });
  // Email is mandatory, but legacy clients saved without one can still be edited;
  // once an email is on file it cannot be cleared (mirrors the API rule).
  const editHadEmail = useRef(false);
  const editForm = useForm<ClientFormData>({
    resolver: ((values, ctx, opts) =>
      (zodResolver(editHadEmail.current ? clientCreateSchema : clientSchema) as Resolver<ClientFormData>)(
        values,
        ctx,
        opts
      )) as Resolver<ClientFormData>,
    defaultValues: clientDefaults,
  });
  const renewForm = useForm<RenewFormData>({
    resolver: zodResolver(clientRenewSchema) as Resolver<RenewFormData>,
    defaultValues: { new_end_date: '', note: '' },
  });

  const handleCreate = async (data: ClientFormData) => {
    try {
      if (data.create_login) {
        const dup = await assertEmailAvailable(data.email || '');
        if (dup) {
          toast.error(dup);
          return;
        }
      }
      await createClient.mutateAsync(stripEmptyDates(data));
      setAddOpen(false);
      addForm.reset();
    } catch (err) {
      if (isDuplicateEmailError(err)) toast.error(DUPLICATE_EMAIL_MESSAGE);
      else console.error(err);
    }
  };

  const openEdit = (client: Client) => {
    setEditingClient(client);
    editHadEmail.current = Boolean(client.email?.trim());
    editForm.reset({
      name: client.name,
      email: client.email ?? '',
      invoice_cc_emails: client.invoice_cc_emails ?? '',
      // Older records may hold spaces or dashes; the field is numbers only now.
      phone: sanitizeContactNumber(client.phone ?? ''),
      address: client.address ?? '',
      town_city: client.town_city ?? '',
      county: client.county ?? '',
      postcode: client.postcode ?? '',
      address_line_2: client.address_line_2 ?? '',
      country: client.country ?? '',
      billing_address_line_2: client.billing_address_line_2 ?? '',
      billing_country: client.billing_country ?? '',
      billing_name: client.billing_name ?? '',
      billing_address: client.billing_address ?? '',
      billing_town_city: client.billing_town_city ?? '',
      billing_county: client.billing_county ?? '',
      billing_postcode: client.billing_postcode ?? '',
      contact_person: client.contact_person ?? '',
      status: clientStatus(client),
      customer_type: client.customer_type ?? 'business',
      mobile: sanitizeContactNumber(client.mobile ?? ''),
      website: client.website ?? '',
      vat_number: client.vat_number ?? '',
      company_number: client.company_number ?? '',
      payment_terms_days: client.payment_terms_days ?? null,
      notes: client.notes ?? '',
      reference: client.reference ?? '',
      color: client.color ?? '',
      double_rate_special_days: client.double_rate_special_days ?? false,
      contract_start_date: client.contract_start_date ?? '',
      contract_end_date: client.contract_end_date ?? '',
      // Edit never provisions a login; keep these clear so the PUT stays a plain update.
      create_login: false,
      login_password: '',
    });
    setEditOpen(true);
  };

  // `/clients?edit=<id>` (e.g. "Edit client" on an invoice) opens that client's edit form.
  const deepLinkDone = useRef(false);
  useEffect(() => {
    if (deepLinkDone.current || isLoading) return;
    const id = new URLSearchParams(window.location.search).get('edit');
    if (!id) {
      deepLinkDone.current = true;
      return;
    }
    const client = clients.find((x) => String(x.id) === id);
    if (!client) return;
    deepLinkDone.current = true;
    openEdit(client);
    window.history.replaceState(null, '', window.location.pathname);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, clients]);

  const handleUpdate = async (data: ClientFormData) => {
    if (!editingClient) return;
    try {
      await updateClient.mutateAsync({ id: editingClient.id, data: stripEmptyDates(data) });
      setEditOpen(false);
      setEditingClient(null);
    } catch (err) {
      console.error(err);
    }
  };

  const handleDelete = (client: Client) => {
    setDeleteTarget({ id: client.id, name: client.name, archived: client.deleted_at != null });
  };

  const openRenew = (c: Client) => {
    setRenewClient(c);
    renewForm.reset({ new_end_date: '', note: '' });
  };

  const handleRenew = async (data: RenewFormData) => {
    if (!renewClient) return;
    try {
      await renewContract.mutateAsync({
        id: renewClient.id,
        data: { new_end_date: data.new_end_date, note: data.note?.trim() || undefined },
      });
      setRenewClient(null);
    } catch (err) {
      console.error(err);
    }
  };

  const byStatus = useMemo(() => {
    if (statusFilter === 'all' && activeFilter === 'all') return clients;
    return clients.filter((c) => {
      if (activeFilter !== 'all' && clientStatus(c) !== activeFilter) return false;
      const t = contractTone(c.contract_end_date).tone;
      if (statusFilter === 'none') return t === 'none';
      if (statusFilter === 'valid') return t === 'ok';
      if (statusFilter === 'soon') return t === 'soon';
      if (statusFilter === 'expired') return t === 'expired';
      return true;
    });
  }, [clients, statusFilter, activeFilter]);

  const getSearchText = useCallback(
    (c: Client) =>
      [c.name, c.email, c.phone, c.contact_person, c.address, c.town_city, c.contract_end_date, c.contract_start_date]
        .filter(Boolean)
        .join(' '),
    []
  );

  const getSortValue = useCallback((c: Client, key: string) => {
    switch (key) {
      case 'name':
        return c.name;
      case 'contract_end':
        return c.contract_end_date || '';
      case 'status':
        return clientStatus(c);
      case 'email':
        return c.email || '';
      case 'phone':
        return c.phone || '';
      case 'contact_person':
        return c.contact_person || '';
      case 'address':
        return c.address || '';
      default:
        return '';
    }
  }, []);

  const { pageRows, filteredRows, total, pageCount, safePage, rangeStart, rangeEnd } = useTableList(
    byStatus,
    search,
    sortKey,
    sortDir,
    page,
    pageSize,
    getSearchText,
    getSortValue
  );

  const queryClient = useQueryClient();
  const canBulkArchive = canArchiveMod && listView !== 'archived';
  const canBulkPurge = canPurgeMod;
  const canBulk = canBulkArchive || canBulkPurge;
  const filteredIds = useMemo(() => filteredRows.map((c) => c.id), [filteredRows]);
  const pageIds = useMemo(() => pageRows.map((c) => c.id), [pageRows]);
  const selection = useBulkSelection(filteredIds);
  const afterBulk = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ['clients'] });
  }, [queryClient]);

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter, activeFilter, listView]);

  useEffect(() => {
    setPage((p) => Math.min(p, pageCount));
  }, [pageCount]);

  /**
   * What one client can have done to it. Defined once so the table and the card grid
   * offer the same menu and each permission is checked in a single place.
   */
  const clientActions = (client: Client) => [
    { label: 'View details', icon: Eye, onSelect: () => setViewClient(client), disabled: !canViewMod },
    {
      label: 'Documents & forms',
      icon: FolderOpen,
      onSelect: () => setDocsClient(client),
      disabled: !canModule(permUser, 'documents', 'view'),
    },
    {
      label: 'Edit client',
      icon: Pencil,
      onSelect: () => openEdit(client),
      disabled: !canEditMod || client.deleted_at != null,
    },
    { label: 'Renew contract', icon: CalendarClock, onSelect: () => openRenew(client), disabled: !canEditMod },
    { label: 'Renewal history', icon: History, onSelect: () => setHistoryClient(client) },
    {
      label: 'Restore client',
      icon: ArchiveRestore,
      onSelect: () => void restoreClient.mutateAsync(client.id),
      disabled: !canRestoreMod || client.deleted_at == null,
    },
    {
      label: client.deleted_at != null ? 'Delete permanently' : 'Archive or delete',
      icon: Trash2,
      onSelect: () => handleDelete(client),
      destructive: true,
      disabled: client.deleted_at != null ? !canPurgeMod : !canArchiveMod && !canPurgeMod,
    },
  ];

  /** The five cards along the top, in the same shape every module dashboard uses. */
  const contractCounts = clients.reduce(
    (acc, c) => {
      const t = contractTone(c.contract_end_date).tone;
      acc[t] = (acc[t] ?? 0) + 1;
      return acc;
    },
    {} as Record<string, number>
  );
  const statCards: StatCardSpec[] = [
    {
      key: 'total',
      label: 'Total clients',
      value: clients.length,
      icon: Building2,
      tone: 'neutral',
      caption:
        listView === 'archived' ? 'archived' : `${clients.filter((c) => clientStatus(c) === 'active').length} active`,
    },
    {
      key: 'valid',
      label: 'Contracts valid',
      value: contractCounts.ok ?? 0,
      icon: CheckCircle2,
      tone: 'positive',
    },
    {
      key: 'soon',
      label: 'Expiring soon',
      value: contractCounts.soon ?? 0,
      icon: CalendarClock,
      tone: 'warning',
      caption: 'within 30 days',
      action: contractCounts.soon ? { label: 'View', onClick: () => setStatusFilter('soon') } : undefined,
    },
    {
      key: 'expired',
      label: 'Expired',
      value: contractCounts.expired ?? 0,
      icon: AlertTriangle,
      tone: 'danger',
      action: contractCounts.expired
        ? { label: 'View', onClick: () => setStatusFilter('expired') }
        : undefined,
    },
    {
      key: 'archived',
      label: 'Archived',
      value: archivedClients.length,
      icon: Trash2,
      tone: 'muted',
      action: archivedClients.length ? { label: 'View', onClick: () => setListView('archived') } : undefined,
    },
  ];

  return (
    <ProtectedRoute>
      <AppShell>
      <div>
        <div className="mx-auto w-full space-y-6 px-4 sm:px-6 lg:px-8 xl:px-10 py-8">
          <DashboardHeader
            title="Clients / Customers"
            hint="A client can own many sites. Anything filtered by client — invoices, payroll, rota — covers every site assigned to it."
            description="Client records, contracts and portal access. Track renewals and the sites each client is billed for."
            actions={
              <>
              <BulkExportButton
                module="clients"
                label="Clients"
                filteredIds={filteredIds}
                canExport={canModule(permUser, 'clients', 'export') || canViewMod}
              />
              <BulkImportButton
                module="clients"
                label="Clients"
                canImport={canModule(permUser, 'clients', 'import') || canCreateMod}
                canUpdate={canEditMod}
                onDone={() => void refetch()}
              />
              <Button variant="outline" onClick={() => refetch()} disabled={isRefetching}>
                {isRefetching ? 'Refreshing...' : 'Refresh'}
              </Button>
              <Dialog open={addOpen} onOpenChange={setAddOpen}>
                {canCreateMod ? (
                  <DialogTrigger asChild>
                    <Button>Add Client</Button>
                  </DialogTrigger>
                ) : null}
                <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
                  <DialogHeader>
                    <DialogTitle>Add client / customer</DialogTitle>
                  </DialogHeader>
                  <ClientForm form={addForm} onSubmit={handleCreate} isPending={createClient.isPending} submitLabel="Create Client" allowLogin />
                </DialogContent>
              </Dialog>
              </>
            }
          />

          <StatCards cards={statCards} />

          <div className="dash-scroll-x mb-4 flex gap-2 overflow-x-auto border-b pb-3 [&>*]:shrink-0">
            {([
              ['active', 'Clients'],
              ['archived', `Archived (${archivedClients.length})`],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setListView(id)}
                className={cn(
                  'rounded-full px-4 py-1.5 text-sm font-medium transition-colors',
                  listView === id
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'bg-muted text-muted-foreground hover:bg-muted/80'
                )}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="mb-4">
            <FilterBar
              onClear={() => {
                setSearch('');
                setStatusFilter('all');
                setActiveFilter('all');
              }}
            >
              <FilterField label="Search" className="min-w-[240px] flex-1">
                <Input
                  placeholder="Name, email, phone, address or contract date…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </FilterField>
              <FilterField label="Status">
                <Select value={activeFilter} onValueChange={(v) => setActiveFilter(v as typeof activeFilter)}>
                  <SelectTrigger>
                    <SelectValue placeholder="Status" />
                  </SelectTrigger>
                  <SelectContent position="popper" className="w-[var(--radix-select-trigger-width)]">
                    <SelectItem value="all">All</SelectItem>
                    <SelectItem value="active">Active</SelectItem>
                    <SelectItem value="inactive">Inactive</SelectItem>
                  </SelectContent>
                </Select>
              </FilterField>
              <FilterField label="Contract">
                <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as typeof statusFilter)}>
                  <SelectTrigger>
                    <SelectValue placeholder="Contract" />
                  </SelectTrigger>
                  <SelectContent position="popper" className="w-[var(--radix-select-trigger-width)]">
                    <SelectItem value="all">All contracts</SelectItem>
                    <SelectItem value="valid">Valid (&gt;30d)</SelectItem>
                    <SelectItem value="soon">Expiring (≤30d)</SelectItem>
                    <SelectItem value="expired">Expired</SelectItem>
                    <SelectItem value="none">No end date</SelectItem>
                  </SelectContent>
                </Select>
              </FilterField>
            </FilterBar>
          </div>

          <ResultsCard
            title={listView === 'archived' ? 'Archived clients' : 'Clients'}
            count={total}
            view={resultsView}
            onViewChange={setResultsView}
            pageSize={pageSize}
            onPageSizeChange={(n) => {
              setPageSize(n);
              setPage(1);
            }}
          >
            <div className="min-h-[280px] p-4">
              {listView === 'archived' ? (
                <p className="mb-3 text-sm text-muted-foreground">
                  Out of every list and picker. Their invoices, renewals and sites are untouched —
                  restore a client to bring the whole relationship back.
                </p>
              ) : null}
              {isLoading ? (
                <InlineTableSkeleton />
              ) : total === 0 ? (
                <div className="text-center py-12 text-muted-foreground">
                  {search || statusFilter !== 'all' || activeFilter !== 'all'
                    ? 'No clients match your filters.'
                    : 'No clients yet. Click "Add Client" to get started.'}
                </div>
              ) : resultsView === 'cards' ? (
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {pageRows.map((client) => {
                    const { label, tone } = contractTone(client.contract_end_date);
                    return (
                      <div key={client.id} className="rounded-lg border p-4">
                        <div className="flex items-start gap-3">
                          <RecordAvatar name={client.name} />
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-medium">{client.name}</p>
                            <p className="truncate text-xs text-muted-foreground">
                              {client.contact_person || client.email || '—'}
                            </p>
                          </div>
                          <RowActionsMenu actions={clientActions(client)} label={`${client.name} actions`} />
                        </div>
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <ClientStatusPill client={client} />
                          {tone === 'expired' || tone === 'soon' ? (
                            <Pill dot tone={tone === 'expired' ? 'danger' : 'warning'}>
                              {tone === 'expired' ? 'Contract expired' : `Contract: ${label}`}
                            </Pill>
                          ) : null}
                          {client.deleted_at ? <Pill tone="muted">Archived</Pill> : null}
                        </div>
                        <p className="mt-2 truncate text-xs text-muted-foreground">
                          {formatAddress(readAddress(client, STD_ADDRESS_KEYS)).split('\n').join(', ') || 'No address'}
                        </p>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  {canBulk ? (
                    <BulkActionBar selection={selection} noun="client" allIds={filteredIds}>
                      {canBulkArchive ? (
                        <BulkDeleteButton
                          selection={selection}
                          noun="client"
                          label="Archive selected"
                          confirmLabel="Archive"
                          verb="archived"
                          deleteOne={(id) => api.clients.delete(id)}
                          onDone={afterBulk}
                          description="They leave the Clients list and every picker, while their sites, invoices and history stay readable. You can restore them from the Archived tab."
                        />
                      ) : null}
                      {canBulkPurge ? (
                        <BulkDeleteButton
                          selection={selection}
                          noun="client"
                          label="Delete permanently"
                          confirmLabel="Delete permanently"
                          requireAck
                          deleteOne={(id) => api.clients.delete(id, { permanent: true })}
                          onDone={afterBulk}
                          description="Each selected client and their records are destroyed. Any still in use elsewhere are skipped and listed afterwards — archive those instead. This cannot be undone."
                        />
                      ) : null}
                    </BulkActionBar>
                  ) : null}
                  <Table>
                    <TableHeader>
                      <TableRow>
                        {canBulk ? (
                          <TableHead className="w-8">
                            <SelectAllCheckbox selection={selection} ids={pageIds} />
                          </TableHead>
                        ) : null}
                        <SortableHead label="Name" colKey="name" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Contract end" colKey="contract_end" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Status" colKey="status" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Email" colKey="email" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Phone" colKey="phone" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Contact Person" colKey="contact_person" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Address" colKey="address" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {pageRows.map((client) => {
                        const { label, tone } = contractTone(client.contract_end_date);
                        const expiredRow = tone === 'expired';
                        return (
                          <TableRow
                            key={client.id}
                            onRowClick={canViewMod ? () => setViewClient(client) : undefined}
                            className={expiredRow ? 'bg-red-500/10 dark:bg-red-950/25 border-red-500/20' : selection.isSelected(client.id) ? 'bg-primary/5' : undefined}
                          >
                            {canBulk ? (
                              <TableCell className="w-8">
                                <RowCheckbox selection={selection} id={client.id} label={`Select ${client.name}`} />
                              </TableCell>
                            ) : null}
                            <TableCell className="font-medium whitespace-nowrap">
                              <span className="inline-flex items-center gap-2">
                                {client.color ? (
                                  <span className="inline-block size-3 rounded-full border border-border" style={{ backgroundColor: client.color }} />
                                ) : null}
                                {client.name}
                              </span>
                            </TableCell>
                            <TableCell className="whitespace-nowrap text-sm">
                              {client.contract_end_date || '—'}
                              {tone === 'expired' || tone === 'soon' ? (
                                <span className={`ml-2 text-xs ${statusClass(tone)}`}>{label}</span>
                              ) : null}
                            </TableCell>
                            <TableCell className="whitespace-nowrap">
                              <ClientStatusPill client={client} />
                            </TableCell>
                            <TableCell>{client.email || '-'}</TableCell>
                            <TableCell className="whitespace-nowrap">{client.phone || '-'}</TableCell>
                            <TableCell>{client.contact_person || '-'}</TableCell>
                            <TableCell className="max-w-[160px] truncate">{client.address || '-'}</TableCell>
                            <TableCell className="text-right">
                              <div className="flex items-center justify-end gap-0.5 flex-wrap">
                                {client.email ? (
                                  <EmailDialog defaultEmail={client.email} defaultName={client.name} />
                                ) : null}
                                <RowActionsMenu
                                  actions={clientActions(client)}
                                  label={`${client.name} actions`}
                                />
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
              {total > 0 ? (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t pt-3">
                  <ShowingCount rangeStart={rangeStart} rangeEnd={rangeEnd} total={total} noun="clients" />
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
                  key: 'sites',
                  title: 'Sites',
                  description: 'The places each client is billed for, and who covers them.',
                  icon: MapPin,
                  tone: 'neutral',
                  action: { label: 'Manage sites', href: '/sites' },
                },
                {
                  key: 'invoices',
                  title: 'Invoices',
                  description: 'Raise and chase invoices across every site a client owns.',
                  icon: FileText,
                  tone: 'positive',
                  action: { label: 'View invoices', href: '/invoices' },
                },
                {
                  key: 'requests',
                  title: 'Staff requests',
                  description: 'Cover requests raised by clients from their portal.',
                  icon: Users,
                  tone: 'info',
                  action: { label: 'View requests', href: '/requests' },
                },
              ]}
            />
          </div>
        </div>

        <Dialog open={editOpen} onOpenChange={setEditOpen}>
          <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Edit Client — {editingClient?.name}</DialogTitle>
            </DialogHeader>
            <ClientForm form={editForm} onSubmit={handleUpdate} isPending={updateClient.isPending} submitLabel="Save Changes" />
            {editingClient ? (
              <>
                <ClientBankAccountsPanel clientId={editingClient.id} canEdit={canEditMod} />
                <PortalLoginPanel
                  kind="client"
                  recordId={editingClient.id}
                  load={api.clients.portalLogins}
                  save={api.clients.setPortalLoginPassword}
                />
              </>
            ) : null}
          </DialogContent>
        </Dialog>

        <Dialog open={!!docsClient} onOpenChange={(o) => !o && setDocsClient(null)}>
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>{docsClient?.name} — documents & forms</DialogTitle>
            </DialogHeader>
            {docsClient ? (
              <EntityDocumentsPanel
                category="client"
                entityId={docsClient.id}
                entityName={docsClient.name}
                title="Client documents & forms"
                description="Contracts, assignment instructions, agreements and client sign-offs for this client."
              />
            ) : null}
          </DialogContent>
        </Dialog>

        <Dialog open={!!viewClient} onOpenChange={(o) => !o && setViewClient(null)}>
          {viewClient && <ClientDetailsDialog client={viewClient} canEdit={canEditMod} />}
        </Dialog>

        <Dialog open={!!historyClient} onOpenChange={(o) => !o && setHistoryClient(null)}>
          {historyClient && (
            <RenewalHistoryDialog clientId={historyClient.id} clientName={historyClient.name} />
          )}
        </Dialog>

        <Dialog open={!!renewClient} onOpenChange={(o) => !o && setRenewClient(null)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Renew contract — {renewClient?.name}</DialogTitle>
            </DialogHeader>
            <form
              className="space-y-4"
              onSubmit={renewForm.handleSubmit(handleRenew)}
            >
              {renewClient?.contract_end_date ? (
                <p className="text-sm text-muted-foreground">
                  Current end: <span className="font-medium text-foreground">{renewClient.contract_end_date}</span>. New date must be
                  after this.
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">Set the contract end date (first renewal).</p>
              )}
              <div className="space-y-1">
                <Label>New contract end date <span className="text-destructive">*</span></Label>
                <Input type="date" {...renewForm.register('new_end_date')} />
                {renewForm.formState.errors.new_end_date && (
                  <p className="text-xs text-destructive">{renewForm.formState.errors.new_end_date.message}</p>
                )}
              </div>
              <div className="space-y-1">
                <Label>Note (optional)</Label>
                <textarea
                  className="flex min-h-[72px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                  {...renewForm.register('note')}
                />
              </div>
              <Button type="submit" className="w-full" disabled={renewContract.isPending}>
                {renewContract.isPending ? 'Saving…' : 'Record renewal'}
              </Button>
            </form>
          </DialogContent>
        </Dialog>

        <DeleteRecordDialog
          target={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          noun="client"
          archiveHint="Its invoices, renewals and sites stay exactly as they are, and the sites keep pointing at it so a restore puts everything back."
          loadImpact={api.clients.deleteImpact}
          onArchive={(id) => deleteClient.mutateAsync({ id })}
          onDeletePermanently={(id) => deleteClient.mutateAsync({ id, permanent: true })}
          canArchive={canArchiveMod}
          canDeletePermanently={canPurgeMod}
        />
      </div>
    </AppShell>
    </ProtectedRoute>
  );
}
