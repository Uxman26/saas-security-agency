'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { DashboardHeader, Pill, StatCards, type StatCardSpec } from '@/components/module-dashboard';
import { CentreNav } from '@/components/documents/centre-nav';
import { DocumentEditorDialog } from '@/components/documents/document-editor-dialog';
import { MyDocumentsList } from '@/components/documents/my-documents-list';
import {
  DOC_STATUS_META,
  DOC_TYPE_META,
  documentCentre,
  type CentreDocType,
  type CentreDocument,
  type CentreStats,
} from '@/lib/document-centre';
import { formatDateTimeUK } from '@/lib/date-format';
import { useAuth } from '@/contexts/auth-context';
import { canModule } from '@/lib/permissions';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  ClipboardList,
  FileSignature,
  FileText,
  FolderOpen,
  PenLine,
  Pencil,
  Plus,
  ShieldCheck,
} from 'lucide-react';

const TYPE_ICONS: Record<CentreDocType, React.ComponentType<{ className?: string }>> = {
  readable: BookOpen,
  fillable: ClipboardList,
  read_sign: PenLine,
  fill_sign: FileSignature,
};

export default function DocumentCentrePage() {
  const { user } = useAuth();
  const router = useRouter();
  const isManager = canModule(user, 'documents', 'view');
  const canCreate = canModule(user, 'documents', 'create');
  const [stats, setStats] = useState<CentreStats | null>(null);
  const [recent, setRecent] = useState<CentreDocument[]>([]);
  const [editorOpen, setEditorOpen] = useState(false);

  const load = useCallback(() => {
    if (!isManager) return;
    documentCentre.stats().then(setStats).catch(() => undefined);
    documentCentre
      .list()
      .then((d) => setRecent(d.slice(0, 8)))
      .catch(() => undefined);
  }, [isManager]);
  useEffect(() => {
    load();
  }, [load]);

  const cards: StatCardSpec[] = [
    {
      key: 'total',
      label: 'Total documents',
      value: stats?.total ?? '—',
      icon: FileText,
      tone: 'neutral',
      caption: stats ? `${stats.published} published · ${stats.staff_files} staff files` : undefined,
    },
    {
      key: 'sig',
      label: 'Pending signatures',
      value: stats?.pending_signatures ?? '—',
      icon: PenLine,
      tone: stats?.overdue_signatures ? 'danger' : 'warning',
      caption: stats?.overdue_signatures ? `${stats.overdue_signatures} overdue` : undefined,
      action: { label: 'Read & Sign', onClick: () => router.push('/documents/read-sign') },
    },
    {
      key: 'expiring',
      label: 'Expiring soon',
      value: stats?.expiring_soon ?? '—',
      icon: AlertTriangle,
      tone: stats?.expiring_soon ? 'warning' : 'positive',
      caption: 'next 30 days',
    },
    {
      key: 'approvals',
      label: 'Pending approvals',
      value: stats?.pending_approvals ?? '—',
      icon: ShieldCheck,
      tone: stats?.pending_approvals ? 'warning' : 'positive',
      action: { label: 'Review', onClick: () => router.push('/documents/approvals') },
    },
    {
      key: 'drafts',
      label: 'Drafts',
      value: stats?.drafts ?? '—',
      icon: Pencil,
      tone: 'muted',
      caption: 'not yet published',
    },
  ];

  return (
    <ProtectedRoute>
      <AppShell>
        <div className="mx-auto w-full space-y-6 px-4 py-8 sm:px-6 lg:px-8 xl:px-10">
          <DashboardHeader
            title="Documents & Forms"
            description="Create, share and track policies, forms, agreements and signatures — filed by site, employee, client or company."
            actions={
              canCreate ? (
                <Button onClick={() => setEditorOpen(true)}>
                  <Plus className="mr-1.5 size-4" /> Create new document
                </Button>
              ) : undefined
            }
          />
          <CentreNav />

          {isManager ? (
            <>
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                {(Object.keys(DOC_TYPE_META) as CentreDocType[]).map((t) => {
                  const Icon = TYPE_ICONS[t];
                  const bt = stats?.by_type?.[t];
                  return (
                    <Link
                      key={t}
                      href={DOC_TYPE_META[t].href}
                      className="group flex flex-col gap-3 rounded-xl border bg-card p-5 transition-shadow hover:shadow-md"
                    >
                      <span className="flex size-11 items-center justify-center rounded-xl bg-primary/10 text-primary">
                        <Icon className="size-5" />
                      </span>
                      <div>
                        <h3 className="font-semibold">{DOC_TYPE_META[t].plural}</h3>
                        <p className="mt-1 text-sm text-muted-foreground">{DOC_TYPE_META[t].description}</p>
                      </div>
                      <div className="mt-auto flex items-center justify-between text-sm">
                        <span className="text-muted-foreground">
                          {bt ? `${bt.published} published${bt.drafts ? ` · ${bt.drafts} draft` : ''}` : ' '}
                        </span>
                        <ArrowRight className="size-4 text-primary transition-transform group-hover:translate-x-0.5" />
                      </div>
                    </Link>
                  );
                })}
              </div>

              <StatCards cards={cards} />

              <div className="rounded-xl border bg-card">
                <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
                  <div className="flex items-center gap-2">
                    <FolderOpen className="size-4 text-primary" />
                    <h2 className="font-semibold">Recent documents</h2>
                  </div>
                </div>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Document</TableHead>
                      <TableHead>Category</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead className="hidden md:table-cell">Assigned to</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="hidden md:table-cell">Updated</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {recent.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                          No documents yet. Create one, or open a site, client or the Company page to add documents there.
                        </TableCell>
                      </TableRow>
                    ) : (
                      recent.map((d) => {
                        const st = DOC_STATUS_META[d.status];
                        return (
                          <TableRow
                            key={d.id}
                            className="cursor-pointer"
                            onClick={() => router.push(`${DOC_TYPE_META[d.doc_type].href}?open=${d.id}`)}
                          >
                            <TableCell className="font-medium">
                              {d.title}
                              <span className="ml-1 text-xs text-muted-foreground">v{d.version}</span>
                            </TableCell>
                            <TableCell>
                              {d.category_label}
                              {d.entity_name ? <span className="block text-xs text-muted-foreground">{d.entity_name}</span> : null}
                            </TableCell>
                            <TableCell>
                              <Pill tone="info">{DOC_TYPE_META[d.doc_type].short}</Pill>
                            </TableCell>
                            <TableCell className="hidden max-w-[220px] truncate md:table-cell">{d.assigned_label}</TableCell>
                            <TableCell>
                              <Pill tone={st.tone}>{st.label}</Pill>
                            </TableCell>
                            <TableCell className="hidden text-sm text-muted-foreground md:table-cell">{formatDateTimeUK(d.updated_at)}</TableCell>
                          </TableRow>
                        );
                      })
                    )}
                  </TableBody>
                </Table>
              </div>
            </>
          ) : null}

          <MyDocumentsList compact={isManager} />
        </div>
        <DocumentEditorDialog
          open={editorOpen}
          onOpenChange={setEditorOpen}
          onSaved={(d) => {
            load();
            router.push(`${DOC_TYPE_META[d.doc_type].href}?open=${d.id}`);
          }}
        />
      </AppShell>
    </ProtectedRoute>
  );
}
