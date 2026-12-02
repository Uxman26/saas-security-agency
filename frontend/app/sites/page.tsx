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
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import Link from 'next/link';
import { useSites, useCreateSite, useUpdateSite, useDeleteSite, useRestoreSite } from '@/hooks/use-sites';
import { useDirectoryContractorsList } from '@/hooks/use-directory-contractors';
import { useMainContractors } from '@/hooks/use-main-contractors';
import { useSubContractors } from '@/hooks/use-sub-contractors';
import { TEXT_LIMITS } from '@/lib/text-limits';
import { PASSWORD_REQUIREMENTS_MSG, siteCreateSchema, siteSchema, type SiteFormData } from '@/lib/validation';
import { PasswordInput } from '@/components/ui/password-input';
import { PortalLoginPanel } from '@/components/portal-login-panel';
import type { Client, RecordView, Site } from '@/lib/types';
import { DeleteRecordDialog, type DeleteRecordTarget } from '@/components/delete-record-dialog';
import { BulkActionBar, BulkDeleteButton, RowCheckbox, SelectAllCheckbox, useBulkSelection } from '@/components/bulk-select';
import { useQueryClient } from '@tanstack/react-query';
import { cn } from '@/lib/utils';
import { api } from '@/lib/api';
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
import { DEFAULT_TABLE_PAGE_SIZE, NEW_ROW_HIGHLIGHT_CLASS, useScrollToNewRow, useTableList, useTableSort } from '@/lib/use-table-list';
import { MapPin, Pencil, Trash2, ArchiveRestore, Building2, PoundSterling, Users, FolderOpen } from 'lucide-react';
import { EntityDocumentsPanel } from '@/components/documents/entity-documents-panel';
import { toast } from '@/lib/toast';
import { assertEmailAvailable, DUPLICATE_EMAIL_MESSAGE, isDuplicateEmailError } from '@/lib/email-availability';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DEFAULT_SITE_COLOR, SiteColorPicker } from '@/components/site-color-picker';
import { useAuth } from '@/contexts/auth-context';
import { canModule, isPortalRole } from '@/lib/permissions';
import { BulkExportButton, BulkImportButton } from '@/components/bulk-io-dialog';

function SiteForm({
  form,
  clients,
  mains,
  subs,
  onSubmit,
  isPending,
  submitLabel,
  allowLogin = false,
}: {
  form: ReturnType<typeof useForm<SiteFormData>>;
  clients: Client[];
  mains: { id: string; name: string }[];
  subs: { id: string; name: string }[];
  onSubmit: (data: SiteFormData) => void;
  isPending: boolean;
  submitLabel: string;
  allowLogin?: boolean;
}) {
  const { register, handleSubmit, setValue, watch, formState: { errors } } = form;
  const cid = watch('contractor_id');
  const color = watch('color') || DEFAULT_SITE_COLOR;
  const createLogin = watch('create_login');
  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1 sm:col-span-2 rounded-md border border-border p-3 bg-muted/30">
          <p className="text-sm font-medium">Contractor <span className="text-destructive">*</span></p>
          <p className="text-xs text-muted-foreground mb-2">Choose a main contractor or a sub contractor from your directory.</p>
          <div className="grid sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>Main contractor</Label>
              <Select
                value={cid && mains.some((m) => m.id === cid) ? cid : '__none__'}
                onValueChange={(v) => {
                  if (v === '__none__') {
                    if (mains.some((m) => m.id === cid)) {
                      setValue('contractor_id', undefined);
                    }
                    return;
                  }
                  setValue('contractor_id', v);
                  setValue('main_contractor_id', undefined);
                  setValue('sub_contractor_id', undefined);
                }}
              >
                <SelectTrigger><SelectValue placeholder="Main" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">— None —</SelectItem>
                  {mains.map((m) => (
                    <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Sub contractor</Label>
              <Select
                value={cid && subs.some((s) => s.id === cid) ? cid : '__none__'}
                onValueChange={(v) => {
                  if (v === '__none__') {
                    if (subs.some((s) => s.id === cid)) {
                      setValue('contractor_id', undefined);
                    }
                    return;
                  }
                  setValue('contractor_id', v);
                  setValue('main_contractor_id', undefined);
                  setValue('sub_contractor_id', undefined);
                }}
              >
                <SelectTrigger><SelectValue placeholder="Sub" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">— None —</SelectItem>
                  {subs.map((s) => (
                    <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          {errors.main_contractor_id && <p className="text-xs text-destructive">{errors.main_contractor_id.message}</p>}
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>Site Name <span className="text-destructive">*</span></Label>
          <Input {...register('name')} maxLength={TEXT_LIMITS.siteName} placeholder="City Centre Office" />
          {errors.name ? (
            <p className="text-xs text-destructive">{errors.name.message}</p>
          ) : (
            <p className="text-xs text-muted-foreground">Up to {TEXT_LIMITS.siteName} characters.</p>
          )}
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>Client <span className="text-muted-foreground font-normal">(optional)</span></Label>
          <Select
            value={watch('client_id') ? String(watch('client_id')) : '__none__'}
            onValueChange={(v) => setValue('client_id', v === '__none__' ? null : parseInt(v, 10))}
          >
            <SelectTrigger><SelectValue placeholder="— None —" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">— None —</SelectItem>
              {clients.map((c) => (
                <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>Site type <span className="text-destructive">*</span></Label>
          <Select
            value={String(watch('site_type') ?? 1)}
            onValueChange={(v) => setValue('site_type', parseInt(v, 10) as 1 | 2, { shouldValidate: true })}
          >
            <SelectTrigger><SelectValue placeholder="Select type" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="1">Regular</SelectItem>
              <SelectItem value="2">Ad-hoc</SelectItem>
            </SelectContent>
          </Select>
          {errors.site_type && <p className="text-xs text-destructive">{errors.site_type.message}</p>}
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>Reference <span className="text-muted-foreground font-normal">(optional)</span></Label>
          <Input {...register('reference')} placeholder="Who referred this site?" />
          {errors.reference && <p className="text-xs text-destructive">{errors.reference.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Site Rate <span className="text-muted-foreground font-normal">(per hour)</span></Label>
          <Input type="number" step="0.01" min="0" {...register('default_hourly_rate', { valueAsNumber: true })} placeholder="e.g. 15.00" />
          {errors.default_hourly_rate && <p className="text-xs text-destructive">{errors.default_hourly_rate.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Contract start</Label>
          <Input type="date" {...register('contract_start_date')} />
        </div>
        <div className="space-y-1">
          <Label>Contract expiry</Label>
          <Input type="date" {...register('contract_end_date')} />
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>Site colour</Label>
          <SiteColorPicker value={color} onChange={(c) => setValue('color', c)} />
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>Address</Label>
          <Input {...register('address')} placeholder="123 High Street" />
          {errors.address && <p className="text-xs text-destructive">{errors.address.message}</p>}
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>Site Assignment Instructions</Label>
          <Textarea
            rows={6}
            {...register('assignment_instructions')}
            placeholder={"• Report to reception on arrival\n  – Collect radios and keys\n• Check fire exits each hour\n• Record all visitors in the log"}
          />
          <p className="text-xs text-muted-foreground">Use bullets and sub-points. Staff see these on mobile and must confirm they have read them.</p>
          {errors.assignment_instructions && <p className="text-xs text-destructive">{errors.assignment_instructions.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Town/City</Label>
          <Input {...register('town_city')} maxLength={200} placeholder="e.g. London" />
          {errors.town_city && <p className="text-xs text-destructive">{errors.town_city.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>County</Label>
          <Input {...register('county')} maxLength={100} placeholder="e.g. Middlesex" />
        </div>
        <div className="space-y-1">
          <Label>Postcode <span className="text-destructive">*</span></Label>
          <Input {...register('postcode')} placeholder="e.g. E15 2AB" />
          {errors.postcode && <p className="text-xs text-destructive">{errors.postcode.message}</p>}
        </div>
        <div className="sm:col-span-2 border-t pt-3">
          <p className="text-sm font-semibold">Registered company / billing details</p>
          <p className="text-xs text-muted-foreground">
            Used on invoices only. The rota keeps the site name and address above. Leave blank to use the client&rsquo;s billing
            details, or failing those the site&rsquo;s own.
          </p>
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>Registered company name</Label>
          <Input {...register('billing_name')} placeholder="e.g. ABC Holdings Limited" />
          {errors.billing_name && <p className="text-xs text-destructive">{errors.billing_name.message}</p>}
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>Registered / billing address</Label>
          <textarea
            {...register('invoice_address')}
            rows={2}
            placeholder={'e.g. Beldham House\nParr Road'}
            className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          {errors.invoice_address && <p className="text-xs text-destructive">{errors.invoice_address.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Billing town/city</Label>
          <Input {...register('billing_town_city')} maxLength={200} placeholder="e.g. Stanmore" />
        </div>
        <div className="space-y-1">
          <Label>Billing county</Label>
          <Input {...register('billing_county')} maxLength={100} placeholder="e.g. Middlesex" />
        </div>
        <div className="space-y-1">
          <Label>Billing postcode</Label>
          <Input {...register('billing_postcode')} maxLength={20} placeholder="e.g. HA7 1NP" />
          {errors.billing_postcode && <p className="text-xs text-destructive">{errors.billing_postcode.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Latitude</Label>
          <Input
            type="number"
            step="any"
            {...register('latitude', { setValueAs: (v) => (v === '' || v == null ? undefined : Number(v)) })}
            placeholder="e.g. 51.5074"
          />
          {errors.latitude && <p className="text-xs text-destructive">{errors.latitude.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Longitude</Label>
          <Input
            type="number"
            step="any"
            {...register('longitude', { setValueAs: (v) => (v === '' || v == null ? undefined : Number(v)) })}
            placeholder="e.g. -0.1278"
          />
          {errors.longitude && <p className="text-xs text-destructive">{errors.longitude.message}</p>}
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>Geofence radius (metres)</Label>
          <Input
            type="number"
            step="1"
            min={20}
            max={5000}
            {...register('geofence_radius_m', { setValueAs: (v) => (v === '' || v == null ? undefined : Number(v)) })}
            placeholder="150"
          />
          {errors.geofence_radius_m && (
            <p className="text-xs text-destructive">{errors.geofence_radius_m.message}</p>
          )}
          <p className="text-xs text-muted-foreground">Used for mobile Clock In range checks. Leave blank to use the default 150 m.</p>
        </div>
        <div className="space-y-1">
          <Label>Contact Person</Label>
          <Input {...register('contact_person')} placeholder="John Smith" />
        </div>
        <div className="space-y-1">
          <Label>Contact Email</Label>
          <Input type="email" {...register('contact_email')} placeholder="john@example.com" />
          {errors.contact_email && <p className="text-xs text-destructive">{errors.contact_email.message}</p>}
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>CC emails for invoices</Label>
          <Input {...register('invoice_cc_emails')} placeholder="e.g. manager@example.com, finance@example.com" />
          {errors.invoice_cc_emails ? (
            <p className="text-xs text-destructive">{errors.invoice_cc_emails.message}</p>
          ) : (
            <p className="text-xs text-muted-foreground">
              Copied in automatically when an invoice for this site is emailed. Separate with commas, up to 10.
            </p>
          )}
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label>Contact Phone</Label>
          <Input {...register('contact_phone')} placeholder="+44 20 0000 0000" />
          {errors.contact_phone && <p className="text-xs text-destructive">{errors.contact_phone.message}</p>}
        </div>
      </div>

      {allowLogin && (
        <div className="rounded-md border p-3 space-y-3">
          <div className="flex items-start gap-2">
            <input
              type="checkbox"
              id="site_create_login"
              className="size-4 mt-0.5 accent-primary"
              {...register('create_login')}
            />
            <div className="space-y-0.5">
              <Label htmlFor="site_create_login" className="font-normal cursor-pointer">
                Create a portal login for this site
              </Label>
              <p className="text-xs text-muted-foreground">
                Gets the Client role, restricted to this site only. Works with or without a
                client selected above. Widen it to more sites later in Settings → Roles &amp;
                Permissions.
              </p>
            </div>
          </div>

          {createLogin && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>
                  Login email <span className="text-destructive">*</span>
                </Label>
                <Input type="email" autoComplete="off" {...register('login_email')} placeholder="manager@client.com" />
                {errors.login_email ? (
                  <p className="text-xs text-destructive">{errors.login_email.message}</p>
                ) : (
                  <p className="text-xs text-muted-foreground">Defaults to the contact email above.</p>
                )}
              </div>
              <div className="space-y-1">
                <Label>Login name</Label>
                <Input {...register('login_full_name')} placeholder="Dave Smith" />
                {errors.login_full_name && <p className="text-xs text-destructive">{errors.login_full_name.message}</p>}
              </div>
              <div className="space-y-1 sm:col-span-2">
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

export default function SitesPage() {
  const [addOpen, setAddOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editingSite, setEditingSite] = useState<Site | null>(null);
  // Site documents & forms (site instructions, inductions, risk assessments…).
  const [docsSite, setDocsSite] = useState<Site | null>(null);
  const [clients, setClients] = useState<Client[]>([]);
  const [search, setSearch] = useState('');
  const { sortKey, sortDir, toggleSort } = useTableSort('name');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_TABLE_PAGE_SIZE);

  // Archived sites live behind their own tab: hidden from the normal list and from every
  // picker, but a click away for restoring or deleting outright.
  const [listView, setListView] = useState<RecordView>('active');
  const { data: sites = [], isLoading, refetch, isRefetching } = useSites(listView);
  const { data: archivedSites = [] } = useSites('archived');
  const [deleteTarget, setDeleteTarget] = useState<DeleteRecordTarget | null>(null);
  const [resultsView, setResultsView] = useState<ResultsView>('list');
  const { data: dirRows = [] } = useDirectoryContractorsList({ is_active: true });
  const { data: legMains = [] } = useMainContractors();
  const { data: legSubs = [] } = useSubContractors();
  const mains = useMemo(
    () => dirRows.filter((c) => c.type === 'main').map((c) => ({ id: c.id, name: c.name })),
    [dirRows],
  );
  const subs = useMemo(
    () => dirRows.filter((c) => c.type === 'sub').map((c) => ({ id: c.id, name: c.name })),
    [dirRows],
  );
  const createSite = useCreateSite();
  const updateSite = useUpdateSite();
  const deleteSite = useDeleteSite();
  const restoreSite = useRestoreSite();

  // The API is the real boundary — these only stop the UI offering actions it knows
  // will be refused, which is what a view-only role was seeing before.
  const { user } = useAuth();
  const canCreateSites = canModule(user, 'sites', 'create');
  const canExportSites = canModule(user, 'sites', 'export') || canModule(user, 'sites', 'view');
  const canImportSites = canModule(user, 'sites', 'import') || canCreateSites;
  const canEditSites = canModule(user, 'sites', 'edit');
  // Each mirrors the exact right the API checks, so nobody is offered an action it will refuse.
  const canArchiveSites = canModule(user, 'sites', 'archive');
  const canRestoreSites = canModule(user, 'sites', 'restore');
  const canPurgeSites = canModule(user, 'sites', 'delete_permanent');
  // Staff pay rate is the company's own cost base and is redacted for portal logins,
  // so the column would only ever render "-" for them.
  const showStaffRate = !isPortalRole(user);

  useEffect(() => { api.clients.list().then(setClients).catch(() => {}); }, []);

  const clientMap = useMemo(() => new Map(clients.map((c) => [c.id, c.name])), [clients]);

  const contractorLabel = useMemo(() => {
    const dirNames = new Map(dirRows.map((c) => [c.id, c.name]));
    const mm = new Map(legMains.map((m) => [m.id, m.name]));
    const sm = new Map(legSubs.map((s) => [s.id, s.name]));
    return (site: Site) => {
      if (site.contractor_id) return dirNames.get(site.contractor_id) ?? 'Contractor';
      if (site.sub_contractor_id) return sm.get(site.sub_contractor_id) ?? `Sub #${site.sub_contractor_id}`;
      if (site.main_contractor_id) return mm.get(site.main_contractor_id) ?? `Main #${site.main_contractor_id}`;
      return '—';
    };
  }, [dirRows, legMains, legSubs]);

  const addForm = useForm<SiteFormData>({
    resolver: zodResolver(siteCreateSchema) as Resolver<SiteFormData>,
    defaultValues: {
      client_id: null,
      site_type: 1,
      default_hourly_rate: undefined,
      contractor_id: undefined,
      color: DEFAULT_SITE_COLOR,
      create_login: false,
      login_email: '',
      login_full_name: '',
      login_password: '',
    },
  });

  // Postcode is mandatory, but legacy sites saved without one can still be edited;
  // once a postcode is on file it cannot be cleared (mirrors the API rule).
  const editHadPostcode = useRef(false);
  const editForm = useForm<SiteFormData>({
    resolver: ((values, ctx, opts) =>
      (zodResolver(editHadPostcode.current ? siteCreateSchema : siteSchema) as Resolver<SiteFormData>)(
        values,
        ctx,
        opts
      )) as Resolver<SiteFormData>,
  });

  const sanitize = (data: SiteFormData): Omit<Site, 'id' | 'company_id' | 'created_at'> => {
    const o: Omit<Site, 'id' | 'company_id' | 'created_at'> = {
      name: data.name,
      color: data.color || DEFAULT_SITE_COLOR,
      client_id: data.client_id ?? null,
      address: data.address || undefined,
      assignment_instructions: data.assignment_instructions?.trim() || undefined,
      town_city: data.town_city?.trim() || null,
      county: data.county?.trim() || null,
      postcode: data.postcode || undefined,
      billing_name: data.billing_name?.trim() || null,
      invoice_address: data.invoice_address?.trim() || null,
      billing_town_city: data.billing_town_city?.trim() || null,
      billing_county: data.billing_county?.trim() || null,
      billing_postcode: data.billing_postcode?.trim().toUpperCase() || null,
      contact_person: data.contact_person || undefined,
      contact_email: data.contact_email || undefined,
      invoice_cc_emails: data.invoice_cc_emails?.trim() || null,
      contact_phone: data.contact_phone || undefined,
      contract_start_date: data.contract_start_date?.trim() || undefined,
      contract_end_date: data.contract_end_date?.trim() || undefined,
      site_type: data.site_type,
      reference: data.reference?.trim() || undefined,
    };
    const rate = data.default_hourly_rate;
    if (rate != null && !Number.isNaN(Number(rate))) o.default_hourly_rate = rate;
    if (data.latitude != null && !Number.isNaN(Number(data.latitude))) o.latitude = data.latitude;
    if (data.longitude != null && !Number.isNaN(Number(data.longitude))) o.longitude = data.longitude;
    if (data.geofence_radius_m != null && !Number.isNaN(Number(data.geofence_radius_m))) {
      o.geofence_radius_m = data.geofence_radius_m;
    }
    if (data.contractor_id) {
      o.contractor_id = data.contractor_id;
      o.main_contractor_id = null;
      o.sub_contractor_id = null;
    } else if (data.main_contractor_id) {
      o.main_contractor_id = data.main_contractor_id;
      o.sub_contractor_id = null;
      o.contractor_id = null;
    } else if (data.sub_contractor_id) {
      o.sub_contractor_id = data.sub_contractor_id;
      o.main_contractor_id = null;
      o.contractor_id = null;
    }
    return o;
  };

  const handleCreate = async (data: SiteFormData) => {
    try {
      const payload = sanitize(data);
      // Login fields ride along on POST only; the API rejects them on PUT.
      if (data.create_login) {
        const loginEmail = data.login_email || data.contact_email || '';
        const dup = await assertEmailAvailable(loginEmail);
        if (dup) {
          toast.error(dup);
          return;
        }
        payload.create_login = true;
        payload.login_email = loginEmail || undefined;
        payload.login_full_name = data.login_full_name || undefined;
        payload.login_password = data.login_password;
      }
      const created = await createSite.mutateAsync(payload);
      setAddOpen(false);
      addForm.reset();
      // A new site is active, so it is only ever found on the active list.
      setListView('active');
      if (created?.id) focusRows(created.id);
    } catch (err) {
      if (isDuplicateEmailError(err)) toast.error(DUPLICATE_EMAIL_MESSAGE);
      else console.error(err);
    }
  };

  const openEdit = (site: Site) => {
    setEditingSite(site);
    editHadPostcode.current = Boolean(site.postcode?.trim());
    editForm.reset({
      name: site.name,
      color: site.color || DEFAULT_SITE_COLOR,
      client_id: site.client_id ?? null,
      default_hourly_rate: site.default_hourly_rate ?? undefined,
      address: site.address ?? '',
      assignment_instructions: site.assignment_instructions ?? '',
      town_city: site.town_city ?? '',
      county: site.county ?? '',
      postcode: site.postcode ?? '',
      billing_name: site.billing_name ?? '',
      invoice_address: site.invoice_address ?? '',
      billing_town_city: site.billing_town_city ?? '',
      billing_county: site.billing_county ?? '',
      billing_postcode: site.billing_postcode ?? '',
      contact_person: site.contact_person ?? '',
      contact_email: site.contact_email ?? '',
      invoice_cc_emails: site.invoice_cc_emails ?? '',
      contact_phone: site.contact_phone ?? '',
      contract_start_date: site.contract_start_date ?? '',
      contract_end_date: site.contract_end_date ?? '',
      site_type: site.site_type === 2 ? 2 : 1,
      reference: site.reference ?? '',
      main_contractor_id: site.main_contractor_id ?? undefined,
      sub_contractor_id: site.sub_contractor_id ?? undefined,
      contractor_id: site.contractor_id ?? undefined,
      latitude: site.latitude ?? undefined,
      longitude: site.longitude ?? undefined,
      geofence_radius_m: site.geofence_radius_m ?? undefined,
      // Never carried into an edit: the API rejects create_login on PUT, and leaving a
      // stale password in the form would make the edit look like it provisioned access.
      create_login: false,
      login_email: '',
      login_full_name: '',
      login_password: '',
    });
    setEditOpen(true);
  };

  const handleUpdate = async (data: SiteFormData) => {
    if (!editingSite) return;
    try {
      await updateSite.mutateAsync({ id: editingSite.id, data: sanitize(data) });
      setEditOpen(false);
      setEditingSite(null);
    } catch (err) { console.error(err); }
  };

  // `/sites?edit=<id>` (e.g. "Edit site" on an invoice) opens that site's edit form.
  const deepLinkDone = useRef(false);
  useEffect(() => {
    if (deepLinkDone.current || isLoading) return;
    const id = new URLSearchParams(window.location.search).get('edit');
    if (!id) {
      deepLinkDone.current = true;
      return;
    }
    const site = sites.find((x) => String(x.id) === id);
    if (!site) return;
    deepLinkDone.current = true;
    openEdit(site);
    window.history.replaceState(null, '', window.location.pathname);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, sites]);

  const handleDelete = (site: Site) => {
    setDeleteTarget({ id: site.id, name: site.name, archived: site.deleted_at != null });
  };

  const getSearchText = useCallback(
    (s: Site) =>
      [s.name, s.address, s.town_city, s.postcode, clientMap.get(s.client_id ?? 0), contractorLabel(s), s.contact_person, s.contact_email, s.contact_phone, String(s.default_hourly_rate ?? ''), String(s.staff_hourly_rate ?? ''), s.site_type === 2 ? 'Ad-hoc' : 'Regular', s.reference ?? '']
        .filter(Boolean)
        .join(' '),
    [clientMap, contractorLabel]
  );

  const getSortValue = useCallback(
    (s: Site, key: string) => {
      switch (key) {
        case 'name':
          return s.name;
        case 'contractor':
          return contractorLabel(s);
        case 'client':
          return clientMap.get(s.client_id ?? 0) ?? '';
        case 'staff_rate':
          return s.staff_hourly_rate ?? 0;
        case 'rate':
          return s.default_hourly_rate ?? 0;
        case 'address':
          return s.address || '';
        case 'postcode':
          return s.postcode || '';
        case 'contact_person':
          return s.contact_person || '';
        case 'contact_email':
          return s.contact_email || '';
        case 'contact_phone':
          return s.contact_phone || '';
        default:
          return '';
      }
    },
    [clientMap, contractorLabel]
  );

  const { pageRows, filteredRows, total, pageCount, safePage, rangeStart, rangeEnd } = useTableList(
    sites,
    search,
    sortKey,
    sortDir,
    page,
    pageSize,
    getSearchText,
    getSortValue
  );

  const getSiteId = useCallback((s: Site) => s.id, []);
  const { focusRows, isHighlighted } = useScrollToNewRow(filteredRows, getSiteId, pageSize, setPage);

  const queryClient = useQueryClient();
  const canBulkArchive = canArchiveSites && listView !== 'archived';
  const canBulkPurge = canPurgeSites;
  const canBulk = canBulkArchive || canBulkPurge;
  const filteredIds = useMemo(() => filteredRows.map((s) => s.id), [filteredRows]);
  const pageIds = useMemo(() => pageRows.map((s) => s.id), [pageRows]);
  const selection = useBulkSelection(filteredIds);
  const afterBulk = useCallback(async () => {
    // Rotas, shifts and payroll show site names, so refresh them too.
    for (const key of ['sites', 'assignments', 'rota', 'rotaDetail', 'rotaSummary', 'rota-plans', 'rotaPlans']) {
      await queryClient.invalidateQueries({ queryKey: [key] });
    }
  }, [queryClient]);

  useEffect(() => {
    setPage(1);
  }, [search, listView]);

  useEffect(() => {
    setPage((p) => Math.min(p, pageCount));
  }, [pageCount]);

  /** What one site can have done to it, defined once for both views. */
  const siteActions = (site: Site) => [
    {
      label: 'Edit site',
      icon: Pencil,
      onSelect: () => openEdit(site),
      disabled: !canEditSites || site.deleted_at != null,
    },
    {
      label: 'Documents & forms',
      icon: FolderOpen,
      onSelect: () => setDocsSite(site),
      disabled: !canModule(user, 'documents', 'view'),
    },
    {
      label: 'Restore site',
      icon: ArchiveRestore,
      onSelect: () => void restoreSite.mutateAsync(site.id),
      disabled: !canRestoreSites || site.deleted_at == null,
    },
    {
      label: site.deleted_at != null ? 'Delete permanently' : 'Archive or delete',
      icon: Trash2,
      onSelect: () => handleDelete(site),
      destructive: true,
      disabled: site.deleted_at != null ? !canPurgeSites : !canArchiveSites && !canPurgeSites,
    },
  ];

  const withClient = sites.filter((s) => s.client_id != null).length;
  const withRate = sites.filter((s) => s.default_hourly_rate != null).length;

  /** The cards along the top, in the shape every module dashboard uses. */
  const statCards: StatCardSpec[] = [
    {
      key: 'total',
      label: listView === 'archived' ? 'Archived sites' : 'Total sites',
      value: sites.length,
      icon: MapPin,
      tone: 'neutral',
    },
    {
      key: 'client',
      label: 'Linked to a client',
      value: withClient,
      icon: Building2,
      tone: 'positive',
      caption: sites.length ? `${sites.length - withClient} unlinked` : undefined,
    },
    {
      key: 'rate',
      label: 'With a billing rate',
      value: withRate,
      icon: PoundSterling,
      tone: 'info',
      caption: sites.length ? `${sites.length - withRate} without` : undefined,
    },
    {
      key: 'adhoc',
      label: 'Ad-hoc sites',
      value: sites.filter((s) => s.site_type === 2).length,
      icon: Users,
      tone: 'warning',
    },
    {
      key: 'archived',
      label: 'Archived',
      value: archivedSites.length,
      icon: Trash2,
      tone: 'muted',
      action: archivedSites.length ? { label: 'View', onClick: () => setListView('archived') } : undefined,
    },
  ];

  return (
    <ProtectedRoute>
      <AppShell>
      <div>
        <div className="mx-auto w-full space-y-6 px-4 sm:px-6 lg:px-8 xl:px-10 py-8">
          <DashboardHeader
            title="Sites"
            hint="A site belongs to one client and is covered by one contractor. Archiving a site hides it everywhere while its shifts, invoices and patrol history stay readable."
            description="The places your staff work. Manage site details, rates, contractors and portal access."
            actions={
              <>
              <BulkExportButton
                module="sites"
                label="Sites"
                filteredIds={filteredIds}
                canExport={canExportSites}
              />
              <BulkImportButton
                module="sites"
                label="Sites"
                canImport={canImportSites}
                canUpdate={canEditSites}
                onDone={() => void refetch()}
              />
              <Button variant="outline" onClick={() => refetch()} disabled={isRefetching}>
                {isRefetching ? 'Refreshing...' : 'Refresh'}
              </Button>
              <Dialog open={addOpen} onOpenChange={setAddOpen}>
                {canCreateSites ? (
                  <DialogTrigger asChild>
                    <Button>Add Site</Button>
                  </DialogTrigger>
                ) : null}
                <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
                  <DialogHeader>
                    <DialogTitle>Add New Site</DialogTitle>
                  </DialogHeader>
                  <SiteForm form={addForm} clients={clients} mains={mains} subs={subs} onSubmit={handleCreate} isPending={createSite.isPending} submitLabel="Create Site" allowLogin />
                </DialogContent>
              </Dialog>
              </>
            }
          />

          <div className="mb-6 mt-6">
            <StatCards cards={statCards} />
          </div>

          <div className="mb-4 flex flex-wrap gap-2 border-b pb-3">
            {([
              ['active', 'Active sites'],
              ['archived', `Archived (${archivedSites.length})`],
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
            <FilterBar onClear={() => setSearch('')}>
              <FilterField label="Search" className="min-w-[260px] flex-1">
                <Input
                  placeholder="Site name, client or address…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </FilterField>
            </FilterBar>
          </div>

          {(mains.length === 0 && subs.length === 0) && (
            <div className="mb-4 rounded-md border border-amber-500/50 bg-amber-50/50 dark:bg-amber-950/20 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
              Add at least one main or sub contractor on the{' '}
              <Link href="/contractors" className="font-medium underline">Contractors</Link> page before you can link sites.
            </div>
          )}

          <ResultsCard
            title={listView === 'archived' ? 'Archived sites' : 'Sites'}
            count={total}
            view={resultsView}
            onViewChange={setResultsView}
            pageSize={pageSize}
            onPageSizeChange={(n) => {
              setPageSize(n);
              setPage(1);
            }}
          >
            <div className="p-4">
              {listView === 'archived' ? (
                <p className="mb-3 text-sm text-muted-foreground">
                  Hidden from every list and picker. Their shifts, invoices and patrol history are
                  untouched — restore a site to bring it back into use.
                </p>
              ) : null}
              {isLoading ? (
                <InlineTableSkeleton />
              ) : total === 0 ? (
                <div className="text-center py-12 text-muted-foreground">
                  {search ? 'No sites match your search.' : 'No sites yet. Click "Add Site" to get started.'}
                </div>
              ) : resultsView === 'cards' ? (
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {pageRows.map((site) => (
                    <div key={site.id} data-row-id={site.id} className={cn('rounded-lg border p-4', isHighlighted(site.id) && NEW_ROW_HIGHLIGHT_CLASS)}>
                      <div className="flex items-start gap-3">
                        <RecordAvatar name={site.name} />
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium">{site.name}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {site.client_id ? clientMap.get(site.client_id) ?? 'Unknown client' : 'No client'}
                          </p>
                        </div>
                        <RowActionsMenu actions={siteActions(site)} label={`${site.name} actions`} />
                      </div>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Pill tone={site.site_type === 2 ? 'warning' : 'neutral'}>
                          {site.site_type === 2 ? 'Ad-hoc' : 'Regular'}
                        </Pill>
                        {site.deleted_at ? <Pill tone="muted">Archived</Pill> : null}
                        {site.default_hourly_rate != null ? (
                          <Pill tone="positive">£{Number(site.default_hourly_rate).toFixed(2)}/hr</Pill>
                        ) : null}
                      </div>
                      <p className="mt-2 truncate text-xs text-muted-foreground">
                        {[site.address, site.town_city, site.county, site.postcode].filter(Boolean).join(', ') || 'No address'}
                      </p>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  {canBulk ? (
                    <BulkActionBar selection={selection} noun="site" allIds={filteredIds}>
                      {canBulkArchive ? (
                        <BulkDeleteButton
                          selection={selection}
                          noun="site"
                          label="Archive selected"
                          confirmLabel="Archive"
                          verb="archived"
                          deleteOne={(id) => api.sites.delete(id)}
                          onDone={afterBulk}
                          description="They leave the Sites list and every rota and picker, while shifts, invoices and history stay readable. You can restore them from the Archived tab."
                        />
                      ) : null}
                      {canBulkPurge ? (
                        <BulkDeleteButton
                          selection={selection}
                          noun="site"
                          label="Delete permanently"
                          confirmLabel="Delete permanently"
                          requireAck
                          deleteOne={(id) => api.sites.delete(id, { permanent: true })}
                          onDone={afterBulk}
                          description="Each selected site and its records are destroyed. Any still in use elsewhere are skipped and listed afterwards — archive those instead. This cannot be undone."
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
                        <SortableHead label="Site Name" colKey="name" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <TableHead>Colour</TableHead>
                        <SortableHead label="Contractor" colKey="contractor" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Client" colKey="client" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        {showStaffRate ? (
                          <SortableHead label="Staff Rate" colKey="staff_rate" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        ) : null}
                        <SortableHead label="Site Rate" colKey="rate" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Address" colKey="address" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Postcode" colKey="postcode" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Contact Person" colKey="contact_person" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Contact Email" colKey="contact_email" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <SortableHead label="Contact Phone" colKey="contact_phone" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                        <TableHead>Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {pageRows.map((site) => (
                        <TableRow
                          key={site.id}
                          onRowClick={canEditSites && site.deleted_at == null ? () => openEdit(site) : undefined}
                          data-row-id={site.id}
                          className={cn(selection.isSelected(site.id) && 'bg-primary/5', isHighlighted(site.id) && NEW_ROW_HIGHLIGHT_CLASS)}
                        >
                          {canBulk ? (
                            <TableCell className="w-8">
                              <RowCheckbox selection={selection} id={site.id} label={`Select ${site.name}`} />
                            </TableCell>
                          ) : null}
                          <TableCell className="font-medium whitespace-nowrap">{site.name}</TableCell>
                          <TableCell>
                            <span
                              className="inline-block size-4 rounded-full border border-border"
                              style={{ backgroundColor: site.color || DEFAULT_SITE_COLOR }}
                              title={site.color || DEFAULT_SITE_COLOR}
                            />
                          </TableCell>
                          <TableCell className="text-sm max-w-[160px] truncate" title={contractorLabel(site)}>{contractorLabel(site)}</TableCell>
                          <TableCell className="whitespace-nowrap">
                            {site.client_id ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-primary/10 text-primary">
                                {clientMap.get(site.client_id) ?? `Client #${site.client_id}`}
                              </span>
                            ) : '-'}
                          </TableCell>
                          {showStaffRate ? (
                            <TableCell className="whitespace-nowrap font-medium">
                              {site.staff_hourly_rate != null ? `£${Number(site.staff_hourly_rate).toFixed(2)}/hr` : '-'}
                            </TableCell>
                          ) : null}
                          <TableCell className="whitespace-nowrap font-medium">
                            {site.default_hourly_rate != null ? `£${Number(site.default_hourly_rate).toFixed(2)}/hr` : '-'}
                          </TableCell>
                          <TableCell className="max-w-[200px] truncate">{[site.address, site.town_city].filter(Boolean).join(', ') || '-'}</TableCell>
                          <TableCell>{site.postcode || '-'}</TableCell>
                          <TableCell>{site.contact_person || '-'}</TableCell>
                          <TableCell>{site.contact_email || '-'}</TableCell>
                          <TableCell>{site.contact_phone || '-'}</TableCell>
                          <TableCell>
                            <div className="flex items-center gap-1">
                              {canEditSites && site.deleted_at == null ? (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="size-8"
                                  onClick={() => openEdit(site)}
                                  title="Edit site"
                                >
                                  <Pencil className="size-4" />
                                </Button>
                              ) : null}
                              <RowActionsMenu actions={siteActions(site)} label={`${site.name} actions`} />
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
              {total > 0 ? (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t pt-3">
                  <ShowingCount rangeStart={rangeStart} rangeEnd={rangeEnd} total={total} noun="sites" />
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
                  key: 'clients',
                  title: 'Clients',
                  description: 'Who each site is billed to, and their contract dates.',
                  icon: Building2,
                  tone: 'info',
                  action: { label: 'Manage clients', href: '/clients' },
                },
                {
                  key: 'rota',
                  title: 'Rotas & shifts',
                  description: 'Schedule cover for these sites and publish the rota.',
                  icon: Users,
                  tone: 'neutral',
                  action: { label: 'Open rotas', href: '/rota' },
                },
                {
                  key: 'rates',
                  title: 'Invoices',
                  description: 'Bill a client for every site it owns in one document.',
                  icon: PoundSterling,
                  tone: 'positive',
                  action: { label: 'View invoices', href: '/invoices' },
                },
              ]}
            />
          </div>
        </div>

        {/* Edit Dialog */}
        <Dialog open={editOpen} onOpenChange={setEditOpen}>
          <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Edit Site — {editingSite?.name}</DialogTitle>
            </DialogHeader>
            <SiteForm form={editForm} clients={clients} mains={mains} subs={subs} onSubmit={handleUpdate} isPending={updateSite.isPending} submitLabel="Save Changes" />
            {editingSite ? (
              // Its own control, saved separately from the site fields: a password change
              // takes effect immediately and must not ride along with an unsaved edit.
              <PortalLoginPanel
                kind="site"
                recordId={editingSite.id}
                load={api.sites.portalLogins}
                save={api.sites.setPortalLoginPassword}
              />
            ) : null}
          </DialogContent>
        </Dialog>

        <DeleteRecordDialog
          target={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          noun="site"
          archiveHint="Its shifts, invoice lines and patrol records stay exactly as they are, and rotas already published keep working."
          loadImpact={api.sites.deleteImpact}
          onArchive={(id) => deleteSite.mutateAsync({ id })}
          onDeletePermanently={(id) => deleteSite.mutateAsync({ id, permanent: true })}
          canArchive={canArchiveSites}
          canDeletePermanently={canPurgeSites}
        />
      </div>
      <Dialog open={docsSite !== null} onOpenChange={(o) => !o && setDocsSite(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{docsSite?.name} — documents & forms</DialogTitle>
          </DialogHeader>
          {docsSite ? (
            <EntityDocumentsPanel
              category="site"
              entityId={docsSite.id}
              entityName={docsSite.name}
              title="Site documents & forms"
              description="Site instructions, floor plans, inductions and risk assessments for this site. Assign them to staff working here and track who has read or signed them."
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </AppShell>
    </ProtectedRoute>
  );
}
