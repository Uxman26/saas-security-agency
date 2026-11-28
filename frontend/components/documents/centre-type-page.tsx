'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { DashboardHeader, Pill, StatCards, type StatCardSpec } from '@/components/module-dashboard';
import { CentreNav } from '@/components/documents/centre-nav';
import { DocumentDetailPanel } from '@/components/documents/document-detail-panel';
import { DocumentEditorDialog } from '@/components/documents/document-editor-dialog';
import { api } from '@/lib/api';
import {
  CATEGORY_META,
  DOC_STATUS_META,
  DOC_TYPE_META,
  documentCentre,
  errMsg,
  type CentreCategory,
  type CentreDocType,
  type CentreDocument,
} from '@/lib/document-centre';
import { formatDateUK } from '@/lib/date-format';
import { toast } from '@/lib/toast';
import { useAuth } from '@/contexts/auth-context';
import { canModule } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { AlertTriangle, CheckCircle2, Clock, FileText, Plus, RefreshCw, Search } from 'lucide-react';

type Option = { value: string; label: string };

/** One page per document type: filters, the list, and the selected document's panel. */
export function CentreTypePage({ docType }: { docType: CentreDocType }) {
  const meta = DOC_TYPE_META[docType];
  const params = useSearchParams();
  const { user } = useAuth();
  const canCreate = canModule(user, 'documents', 'create');

  const [docs, setDocs] = useState<CentreDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState<CentreCategory | 'all'>('all');
  const [status, setStatus] = useState<string>('');
  const [siteId, setSiteId] = useState('');
  const [clientId, setClientId] = useState('');
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<number | null>(params?.get('open') ? Number(params.get('open')) : null);
  const [editorOpen, setEditorOpen] = useState(params?.get('new') === '1');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [sites, setSites] = useState<Option[]>([]);
  const [clients, setClients] = useState<Option[]>([]);

  useEffect(() => {
    api.sites.list().then((s) => setSites(s.map((x) => ({ value: String(x.id), label: x.name })))).catch(() => undefined);
    api.clients.list().then((c) => setClients(c.map((x) => ({ value: String(x.id), label: x.name })))).catch(() => undefined);
  }, []);

  const fetchDocs = useCallback(
    () =>
      documentCentre
        .list({
          doc_type: docType,
          category: category === 'all' ? undefined : category,
          status: status || undefined,
          site_id: siteId ? Number(siteId) : undefined,
          client_id: clientId ? Number(clientId) : undefined,
        })
        .then(setDocs)
        .catch((e) => toast.error(errMsg(e, 'Could not load documents')))
        .finally(() => setLoading(false)),
    [docType, category, status, siteId, clientId]
  );
  const load = useCallback(() => {
    setLoading(true);
    void fetchDocs();
  }, [fetchDocs]);

  useEffect(() => {
    void fetchDocs();
  }, [fetchDocs]);

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (!term) return docs;
    return docs.filter((d) => `${d.title} ${d.description || ''} ${d.entity_name || ''}`.toLowerCase().includes(term));
  }, [docs, q]);

  const [today, soon] = useMemo(() => {
    const d = new Date();
    const t = d.toISOString().slice(0, 10);
    d.setDate(d.getDate() + 30);
    return [t, d.toISOString().slice(0, 10)];
  }, []);
  const signing = docType === 'read_sign' || docType === 'fill_sign';
  const published = docs.filter((d) => d.status === 'published');
  const awaiting = docs.reduce((n, d) => n + (d.stats?.awaiting_approval || 0), 0);
  const outstanding = published.reduce((n, d) => n + Math.max(0, (d.stats?.audience || 0) - (d.stats?.completed || 0) - (d.stats?.awaiting_approval || 0)), 0);
  const completed = docs.reduce((n, d) => n + (d.stats?.completed || 0), 0);
  const audience = published.reduce((n, d) => n + (d.stats?.audience || 0), 0);

  const cards: StatCardSpec[] = [
    { key: 'total', label: meta.plural, value: docs.length, icon: FileText, tone: 'neutral', caption: `${published.length} published` },
    {
      key: 'outstanding',
      label: signing ? 'Awaiting signature' : docType === 'readable' ? 'Not yet acknowledged' : 'Awaiting completion',
      value: outstanding,
      icon: Clock,
      tone: outstanding ? 'warning' : 'positive',
    },
    {
      key: 'done',
      label: signing ? 'Signed' : docType === 'readable' ? 'Acknowledged' : 'Submissions',
      value: completed,
      icon: CheckCircle2,
      tone: 'positive',
      progress: audience ? { value: Math.round((completed / audience) * 100) } : undefined,
      caption: audience ? `${Math.round((completed / audience) * 100)}% completion` : undefined,
    },
    docType === 'readable'
      ? {
          key: 'expiring',
          label: 'Review due soon',
          value: docs.filter((d) => d.expiry_date && d.expiry_date >= today && d.expiry_date <= soon).length,
          icon: AlertTriangle,
          tone: 'warning',
          caption: 'next 30 days',
        }
      : { key: 'approval', label: 'Pending approval', value: awaiting, icon: AlertTriangle, tone: awaiting ? 'warning' : 'muted' },
  ];

  const openEditor = (id: number | null) => {
    setEditingId(id);
    setEditorOpen(true);
  };

  return (
    <ProtectedRoute>
      <AppShell>
        <div className="mx-auto w-full space-y-6 px-4 py-8 sm:px-6 lg:px-8 xl:px-10">
          <DashboardHeader
            title={meta.plural}
            description={meta.description}
            actions={
              <>
                <Button variant="outline" onClick={load} disabled={loading}>
                  <RefreshCw className={cn('mr-1.5 size-4', loading && 'animate-spin')} /> Refresh
                </Button>
                {canCreate ? (
                  <Button onClick={() => openEditor(null)}>
                    <Plus className="mr-1.5 size-4" /> Create {meta.label}
                  </Button>
                ) : null}
              </>
            }
          />
          <CentreNav />
          <StatCards cards={cards} />

          <div className="space-y-3 rounded-xl border bg-card p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-muted-foreground">Category:</span>
              {(['all', ...Object.keys(CATEGORY_META)] as (CentreCategory | 'all')[]).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCategory(c)}
                  className={cn(
                    'rounded-full border px-3 py-1 text-sm',
                    category === c ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted'
                  )}
                >
                  {c === 'all' ? 'All' : CATEGORY_META[c].label}
                </button>
              ))}
            </div>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
                <Input className="pl-8" placeholder="Search documents…" value={q} onChange={(e) => setQ(e.target.value)} />
              </div>
              <SearchableSelect value={siteId} onChange={setSiteId} options={sites} placeholder="All sites" noneOption={{ value: '', label: 'All sites' }} />
              <SearchableSelect value={clientId} onChange={setClientId} options={clients} placeholder="All clients" noneOption={{ value: '', label: 'All clients' }} />
              <Select value={status || 'active'} onValueChange={(v) => setStatus(v === 'active' ? '' : v)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Published & drafts</SelectItem>
                  <SelectItem value="published">Published</SelectItem>
                  <SelectItem value="draft">Drafts</SelectItem>
                  <SelectItem value="archived">Archived</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className={cn('grid gap-4', selected && 'xl:grid-cols-[minmax(0,1fr)_420px]')}>
            <div className="overflow-hidden rounded-xl border bg-card">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Document</TableHead>
                    <TableHead>Category</TableHead>
                    <TableHead className="hidden md:table-cell">Assigned to</TableHead>
                    <TableHead className="hidden lg:table-cell">Progress</TableHead>
                    <TableHead className="hidden md:table-cell">{docType === 'readable' ? 'Review date' : 'Due'}</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {loading && !docs.length ? (
                    <TableRow>
                      <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                        Loading…
                      </TableCell>
                    </TableRow>
                  ) : filtered.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                        No {meta.plural.toLowerCase()} yet.
                        {canCreate ? (
                          <Button variant="link" onClick={() => openEditor(null)}>
                            Create one
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ) : (
                    filtered.map((d) => {
                      const st = DOC_STATUS_META[d.status];
                      const s = d.stats;
                      const pct = s && s.audience ? Math.round((s.completed / s.audience) * 100) : 0;
                      const dateVal = docType === 'readable' ? d.expiry_date : d.due_date;
                      const overdue = dateVal && dateVal < today;
                      return (
                        <TableRow
                          key={d.id}
                          className={cn('cursor-pointer', selected === d.id && 'bg-primary/5')}
                          onClick={() => setSelected(d.id)}
                        >
                          <TableCell>
                            <p className="font-medium">{d.title}</p>
                            <p className="text-xs text-muted-foreground">
                              v{d.version}
                              {d.file_name ? ` · ${d.file_name}` : d.form_schema.length ? ` · ${d.form_schema.length} fields` : ''}
                            </p>
                          </TableCell>
                          <TableCell>
                            <Pill tone="muted">{d.category_label}</Pill>
                            {d.entity_name ? <p className="mt-1 text-xs text-muted-foreground">{d.entity_name}</p> : null}
                          </TableCell>
                          <TableCell className="hidden max-w-[200px] truncate text-sm md:table-cell">{d.assigned_label}</TableCell>
                          <TableCell className="hidden lg:table-cell">
                            {d.status === 'published' && s?.audience ? (
                              <div className="w-32">
                                <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                                  <div className="h-full bg-success" style={{ width: `${pct}%` }} />
                                </div>
                                <p className="mt-1 text-xs text-muted-foreground">
                                  {s.completed} of {s.audience}
                                  {s.awaiting_approval ? ` · ${s.awaiting_approval} to approve` : ''}
                                </p>
                              </div>
                            ) : (
                              <span className="text-xs text-muted-foreground">—</span>
                            )}
                          </TableCell>
                          <TableCell className={cn('hidden text-sm md:table-cell', overdue && 'text-destructive')}>
                            {dateVal ? formatDateUK(dateVal) : '—'}
                          </TableCell>
                          <TableCell>
                            <Pill tone={st.tone}>{st.label}</Pill>
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
              <p className="border-t px-4 py-2 text-xs text-muted-foreground">
                Showing {filtered.length} of {docs.length}
              </p>
            </div>
            {selected ? (
              <DocumentDetailPanel
                key={selected}
                documentId={selected}
                onClose={() => setSelected(null)}
                onEdit={(id) => openEditor(id)}
                onChanged={load}
                className="xl:sticky xl:top-4 xl:self-start"
              />
            ) : null}
          </div>
        </div>

        <DocumentEditorDialog
          open={editorOpen}
          onOpenChange={setEditorOpen}
          documentId={editingId}
          defaults={{ doc_type: docType }}
          onSaved={(d) => {
            load();
            setSelected(d.id);
          }}
        />
      </AppShell>
    </ProtectedRoute>
  );
}
