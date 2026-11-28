'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Pill } from '@/components/module-dashboard';
import { FileViewer } from '@/components/documents/file-viewer';
import { FormRenderer } from '@/components/documents/form-renderer';
import { SubmissionReviewDialog } from '@/components/documents/submission-review-dialog';
import {
  DOC_STATUS_META,
  DOC_TYPE_META,
  SUBMISSION_STATUS_META,
  documentCentre,
  errMsg,
  fmtBytes,
  saveBlob,
  type CentreDocument,
  type CentreProgressRow,
} from '@/lib/document-centre';
import { formatDateTimeUK, formatDateUK } from '@/lib/date-format';
import { toast } from '@/lib/toast';
import { useAuth } from '@/contexts/auth-context';
import { canModule } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { Archive, Copy, Download, Eye, History, Pencil, Send, Trash2, Undo2, Users, X } from 'lucide-react';

type Tab = 'details' | 'preview' | 'people' | 'history';

/**
 * Manager side panel for one Centre document: details, preview, who has
 * read/signed/submitted it, and version history — plus the lifecycle actions.
 */
export function DocumentDetailPanel({
  documentId,
  onClose,
  onEdit,
  onChanged,
  className,
}: {
  documentId: number;
  onClose?: () => void;
  onEdit: (id: number) => void;
  onChanged?: () => void;
  className?: string;
}) {
  const { user } = useAuth();
  const canCreate = canModule(user, 'documents', 'create');
  const canDelete = canModule(user, 'documents', 'delete');
  const [doc, setDoc] = useState<CentreDocument | null>(null);
  const [tab, setTab] = useState<Tab>('details');
  const [people, setPeople] = useState<CentreProgressRow[] | null>(null);
  const [reviewId, setReviewId] = useState<number | null>(null);

  const load = useCallback(() => {
    documentCentre
      .get(documentId)
      .then(setDoc)
      .catch((e) => toast.error(errMsg(e, 'Could not load the document')));
    setPeople(null);
  }, [documentId]);

  useEffect(() => {
    documentCentre
      .get(documentId)
      .then(setDoc)
      .catch((e) => toast.error(errMsg(e, 'Could not load the document')));
  }, [documentId]);

  useEffect(() => {
    if (tab === 'people' && people === null) {
      documentCentre
        .progress(documentId)
        .then(setPeople)
        .catch(() => setPeople([]));
    }
  }, [tab, people, documentId]);

  const changed = () => {
    load();
    onChanged?.();
  };

  const setStatus = async (status: 'published' | 'archived' | 'draft') => {
    try {
      await documentCentre.setStatus(documentId, status);
      toast.success(status === 'published' ? 'Published' : status === 'archived' ? 'Archived' : 'Moved back to draft');
      changed();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  const duplicate = async () => {
    try {
      const d = await documentCentre.duplicate(documentId);
      toast.success('Duplicated as a draft');
      onChanged?.();
      onEdit(d.id);
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  const remove = async () => {
    if (!doc || !window.confirm(`Delete “${doc.title}”? Signed records stay in the audit log.`)) return;
    try {
      await documentCentre.remove(documentId);
      toast.success('Deleted');
      onChanged?.();
      onClose?.();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  const download = async () => {
    if (!doc) return;
    try {
      saveBlob(await documentCentre.download(doc.id), doc.file_name || `${doc.title}.pdf`);
    } catch (e) {
      toast.error(errMsg(e, 'Download failed'));
    }
  };

  if (!doc) {
    return <div className={cn('rounded-xl border bg-card p-6 text-sm text-muted-foreground', className)}>Loading…</div>;
  }
  const st = DOC_STATUS_META[doc.status];
  const s = doc.stats;

  return (
    <div className={cn('space-y-4 rounded-xl border bg-card p-4', className)}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate text-lg font-semibold">{doc.title}</h3>
          <p className="text-xs text-muted-foreground">
            {DOC_TYPE_META[doc.doc_type].label} · {doc.category_label}
            {doc.entity_name ? ` · ${doc.entity_name}` : ''} · v{doc.version}
          </p>
        </div>
        <div className="flex items-center gap-1">
          <Pill tone={st.tone}>{st.label}</Pill>
          {onClose ? (
            <Button size="icon" variant="ghost" onClick={onClose} aria-label="Close">
              <X className="size-4" />
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {doc.has_file ? (
          <Button size="sm" variant="outline" onClick={() => setTab('preview')}>
            <Eye className="mr-1.5 size-4" /> Open
          </Button>
        ) : doc.form_schema.length ? (
          <Button size="sm" variant="outline" onClick={() => setTab('preview')}>
            <Eye className="mr-1.5 size-4" /> Preview form
          </Button>
        ) : null}
        {doc.has_file ? (
          <Button size="sm" variant="outline" onClick={download}>
            <Download className="mr-1.5 size-4" /> Download
          </Button>
        ) : null}
        {canCreate ? (
          <>
            <Button size="sm" variant="outline" onClick={() => onEdit(doc.id)}>
              <Pencil className="mr-1.5 size-4" /> Edit
            </Button>
            {doc.status !== 'published' ? (
              <Button size="sm" onClick={() => setStatus('published')}>
                <Send className="mr-1.5 size-4" /> Publish
              </Button>
            ) : (
              <Button size="sm" variant="outline" onClick={() => setStatus('archived')}>
                <Archive className="mr-1.5 size-4" /> Archive
              </Button>
            )}
            {doc.status === 'archived' ? (
              <Button size="sm" variant="outline" onClick={() => setStatus('draft')}>
                <Undo2 className="mr-1.5 size-4" /> Restore to draft
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={duplicate}>
              <Copy className="mr-1.5 size-4" /> Duplicate
            </Button>
          </>
        ) : null}
        {canDelete ? (
          <Button size="sm" variant="ghost" onClick={remove}>
            <Trash2 className="mr-1.5 size-4 text-destructive" /> Delete
          </Button>
        ) : null}
      </div>

      <div className="flex gap-1 border-b text-sm">
        {(
          [
            ['details', 'Details'],
            ['preview', 'Preview'],
            ['people', `People${s?.audience ? ` (${s.audience})` : ''}`],
            ['history', 'History'],
          ] as [Tab, string][]
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={cn(
              '-mb-px border-b-2 px-3 py-1.5',
              tab === k ? 'border-primary font-medium text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'details' ? (
        <div className="space-y-4 text-sm">
          {s && doc.status === 'published' ? (
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg bg-muted/40 p-2">
                <p className="text-lg font-semibold">{s.audience}</p>
                <p className="text-xs text-muted-foreground">Assigned</p>
              </div>
              <div className="rounded-lg bg-muted/40 p-2">
                <p className="text-lg font-semibold">{s.completed}</p>
                <p className="text-xs text-muted-foreground">Completed</p>
              </div>
              <div className="rounded-lg bg-muted/40 p-2">
                <p className="text-lg font-semibold">{s.awaiting_approval}</p>
                <p className="text-xs text-muted-foreground">To approve</p>
              </div>
            </div>
          ) : null}
          <dl className="grid grid-cols-[130px_1fr] gap-x-3 gap-y-2">
            <dt className="text-muted-foreground">Category</dt>
            <dd>{doc.category_label}{doc.entity_name ? ` — ${doc.entity_name}` : ''}</dd>
            <dt className="text-muted-foreground">Assigned to</dt>
            <dd>{doc.assigned_label}</dd>
            <dt className="text-muted-foreground">Version</dt>
            <dd>v{doc.version}</dd>
            {doc.file_name ? (
              <>
                <dt className="text-muted-foreground">File</dt>
                <dd className="break-all">{doc.file_name} · {fmtBytes(doc.file_size)}</dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">Signature</dt>
            <dd>
              {doc.requires_signature ? 'Required' : 'Not required'}
              {doc.requires_countersign ? ' · countersign' : ''}
              {doc.requires_approval ? ' · manager approval' : ''}
            </dd>
            <dt className="text-muted-foreground">Effective</dt>
            <dd>{formatDateUK(doc.effective_date) || '—'}</dd>
            <dt className="text-muted-foreground">Due</dt>
            <dd>{formatDateUK(doc.due_date) || '—'}</dd>
            <dt className="text-muted-foreground">Review / expiry</dt>
            <dd>{formatDateUK(doc.expiry_date) || '—'}</dd>
            <dt className="text-muted-foreground">Last updated</dt>
            <dd>{formatDateTimeUK(doc.updated_at)}</dd>
            <dt className="text-muted-foreground">Created by</dt>
            <dd>{doc.created_by || '—'}</dd>
            <dt className="text-muted-foreground">Settings</dt>
            <dd>
              {[doc.mandatory && 'Mandatory', doc.allow_download && 'PDF download', doc.notify_users && 'Notify', doc.reminders_enabled && 'Reminders']
                .filter(Boolean)
                .join(' · ') || '—'}
            </dd>
          </dl>
          {doc.description ? <p className="whitespace-pre-line text-muted-foreground">{doc.description}</p> : null}
        </div>
      ) : null}

      {tab === 'preview' ? (
        <div className="space-y-4">
          {doc.has_file ? (
            <FileViewer
              load={() => documentCentre.preview(doc.id)}
              fileName={doc.file_name}
              mimeType={doc.mime_type}
              previewable={doc.previewable}
              onDownload={download}
              height={460}
            />
          ) : null}
          {doc.form_schema.length ? (
            <div className="rounded-xl border bg-muted/10 p-4">
              <FormRenderer fields={doc.form_schema} answers={{}} onChange={() => undefined} />
            </div>
          ) : null}
          {doc.declaration_text ? <p className="rounded-lg bg-muted/40 p-3 text-sm">☐ {doc.declaration_text}</p> : null}
          {!doc.has_file && !doc.form_schema.length ? <p className="text-sm text-muted-foreground">Nothing to preview yet.</p> : null}
        </div>
      ) : null}

      {tab === 'people' ? (
        <div className="space-y-2">
          {people === null ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : people.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Users className="size-4" />
              {doc.status === 'published' ? 'Nobody is assigned yet.' : 'Publish the document to start tracking who has completed it.'}
            </p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {people.map((p) => {
                const m = SUBMISSION_STATUS_META[p.status];
                return (
                  <li key={p.user_id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{p.user_name}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {p.submitted_at ? `Submitted ${formatDateTimeUK(p.submitted_at)}` : p.viewed_at ? `Viewed ${formatDateTimeUK(p.viewed_at)}` : p.user_email}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Pill tone={m.tone}>{m.label}</Pill>
                      {p.submission_id && !['viewed', 'not_started'].includes(p.status) ? (
                        <Button size="sm" variant="ghost" onClick={() => setReviewId(p.submission_id)}>
                          Open
                        </Button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}

      {tab === 'history' ? (
        <ul className="space-y-2 text-sm">
          <li className="flex items-center gap-2">
            <History className="size-4 text-primary" /> v{doc.version} (current) · {formatDateTimeUK(doc.updated_at)}
          </li>
          {(doc.versions || []).map((v) => (
            <li key={v.version} className="flex items-start gap-2 text-muted-foreground">
              <History className="mt-0.5 size-4" />
              <span>
                v{v.version} · {formatDateTimeUK(v.created_at)}
                {v.file_name ? ` · ${v.file_name}` : ''}
                {v.note ? <span className="block text-xs">{v.note}</span> : null}
              </span>
            </li>
          ))}
          {doc.published_at ? <li className="text-xs text-muted-foreground">First published {formatDateTimeUK(doc.published_at)}</li> : null}
        </ul>
      ) : null}

      <SubmissionReviewDialog
        submissionId={reviewId}
        open={reviewId !== null}
        onOpenChange={(o) => !o && setReviewId(null)}
        onChanged={() => {
          setPeople(null);
          changed();
        }}
      />
    </div>
  );
}
