'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Pill } from '@/components/module-dashboard';
import { DocumentDetailPanel } from '@/components/documents/document-detail-panel';
import { DocumentEditorDialog } from '@/components/documents/document-editor-dialog';
import {
  CATEGORY_META,
  DOC_STATUS_META,
  DOC_TYPE_META,
  documentCentre,
  type CentreCategory,
  type CentreDocType,
  type CentreDocument,
} from '@/lib/document-centre';
import { formatDateUK } from '@/lib/date-format';
import { useAuth } from '@/contexts/auth-context';
import { canModule } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { BookOpen, ClipboardList, FileSignature, FolderOpen, PenLine, Plus } from 'lucide-react';

const ICONS: Record<CentreDocType, React.ComponentType<{ className?: string }>> = {
  readable: BookOpen,
  fillable: ClipboardList,
  read_sign: PenLine,
  fill_sign: FileSignature,
};

/**
 * The documents filed against one site, client, employee or the company. Shown inside
 * those pages; the same rows appear in the Document Centre.
 */
export function EntityDocumentsPanel({
  category,
  entityId,
  entityName,
  title,
  description,
  className,
}: {
  category: CentreCategory;
  entityId?: number | null;
  entityName?: string;
  title?: string;
  description?: string;
  className?: string;
}) {
  const { user } = useAuth();
  const canView = canModule(user, 'documents', 'view');
  const canCreate = canModule(user, 'documents', 'create');
  const [docs, setDocs] = useState<CentreDocument[] | null>(null);
  const [typeFilter, setTypeFilter] = useState<CentreDocType | 'all'>('all');
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);

  const load = useCallback(() => {
    if (!canView) return;
    documentCentre
      .list({
        category,
        site_id: category === 'site' ? entityId ?? undefined : undefined,
        client_id: category === 'client' ? entityId ?? undefined : undefined,
        guard_id: category === 'employee' ? entityId ?? undefined : undefined,
      })
      .then(setDocs)
      .catch(() => setDocs([]));
  }, [category, entityId, canView]);
  useEffect(() => {
    load();
  }, [load]);

  if (!canView) return null;

  const shown = (docs || []).filter((d) => typeFilter === 'all' || d.doc_type === typeFilter);
  const defaults = {
    category,
    site_id: category === 'site' ? entityId : null,
    client_id: category === 'client' ? entityId : null,
    guard_id: category === 'employee' ? entityId : null,
  };
  const heading = title || `${CATEGORY_META[category].singular} documents & forms`;

  return (
    <div className={cn('space-y-3', className)}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 font-semibold">
            <FolderOpen className="size-4 text-primary" /> {heading}
          </h3>
          <p className="text-xs text-muted-foreground">
            {description ||
              `Policies, instructions, forms and sign-offs for ${entityName || 'this ' + CATEGORY_META[category].singular.toLowerCase()}. They also appear in Documents & Forms.`}
          </p>
        </div>
        {canCreate ? (
          <Button
            size="sm"
            onClick={() => {
              setEditingId(null);
              setEditorOpen(true);
            }}
          >
            <Plus className="mr-1.5 size-4" /> Add document
          </Button>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-1.5 text-xs">
        {(['all', 'readable', 'fillable', 'read_sign', 'fill_sign'] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTypeFilter(t)}
            className={cn('rounded-full border px-2.5 py-1', typeFilter === t ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted')}
          >
            {t === 'all' ? 'All' : DOC_TYPE_META[t].short}
          </button>
        ))}
      </div>

      {docs === null ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : shown.length === 0 ? (
        <div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
          No documents here yet.
          {canCreate ? ' Use “Add document” to upload a readable document, a form, or something to sign.' : ''}
        </div>
      ) : (
        <ul className="divide-y rounded-xl border">
          {shown.map((d) => {
            const Icon = ICONS[d.doc_type];
            const st = DOC_STATUS_META[d.status];
            const s = d.stats;
            return (
              <li key={d.id}>
                <button type="button" onClick={() => setOpenId(d.id)} className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-muted/40">
                  <span className="flex min-w-0 items-center gap-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                      <Icon className="size-4" />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{d.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {DOC_TYPE_META[d.doc_type].short} · v{d.version}
                        {d.status === 'published' && s?.audience ? ` · ${s.completed}/${s.audience} done` : ''}
                        {d.expiry_date ? ` · review ${formatDateUK(d.expiry_date)}` : ''}
                      </span>
                    </span>
                  </span>
                  <Pill tone={st.tone}>{st.label}</Pill>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-xs">
        <Link href="/documents" className="text-primary hover:underline">
          Open Documents & Forms →
        </Link>
      </p>

      <DocumentEditorDialog
        open={editorOpen}
        onOpenChange={setEditorOpen}
        documentId={editingId}
        defaults={defaults}
        lockEntity={Boolean(entityId) || category === 'company'}
        onSaved={() => load()}
      />
      <Dialog open={openId !== null} onOpenChange={(o) => !o && setOpenId(null)}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="sr-only">Document</DialogTitle>
          </DialogHeader>
          {openId ? (
            <DocumentDetailPanel
              documentId={openId}
              className="border-0 p-0"
              onEdit={(id) => {
                setOpenId(null);
                setEditingId(id);
                setEditorOpen(true);
              }}
              onClose={() => setOpenId(null)}
              onChanged={load}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
