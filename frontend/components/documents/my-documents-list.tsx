'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Pill } from '@/components/module-dashboard';
import { CompleteDocumentDialog } from '@/components/documents/complete-document-dialog';
import {
  DOC_TYPE_META,
  DONE_STATUSES,
  SUBMISSION_STATUS_META,
  documentCentre,
  type CentreDocument,
} from '@/lib/document-centre';
import { formatDateUK } from '@/lib/date-format';
import { cn } from '@/lib/utils';
import { BookOpen, ClipboardList, FileSignature, FolderOpen, PenLine } from 'lucide-react';

const ICONS = { readable: BookOpen, fillable: ClipboardList, read_sign: PenLine, fill_sign: FileSignature };

function actionLabel(d: CentreDocument) {
  const st = d.my_status;
  if (st && (DONE_STATUSES.includes(st) || st === 'submitted')) return 'View';
  if (st === 'returned') return 'Correct & resubmit';
  if (st === 'draft') return 'Continue';
  return d.doc_type === 'readable' ? 'Read' : d.doc_type === 'read_sign' ? 'Read & sign' : d.doc_type === 'fill_sign' ? 'Complete & sign' : 'Complete';
}

/** Documents assigned to the signed-in person — used on /documents/my and the staff portal. */
export function MyDocumentsList({ compact = false }: { compact?: boolean }) {
  const [docs, setDocs] = useState<CentreDocument[] | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [filter, setFilter] = useState<'todo' | 'done' | 'all'>('todo');

  const load = useCallback(() => {
    documentCentre.my
      .list()
      .then(setDocs)
      .catch(() => setDocs([]));
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const isDone = (d: CentreDocument) => Boolean(d.my_status && (DONE_STATUSES.includes(d.my_status) || d.my_status === 'submitted'));
  const todo = useMemo(() => (docs || []).filter((d) => !isDone(d)), [docs]);
  const shown = useMemo(() => {
    const list = docs || [];
    const base = filter === 'todo' ? todo : filter === 'done' ? list.filter(isDone) : list;
    return compact ? base.slice(0, 5) : base;
  }, [docs, filter, todo, compact]);

  const today = new Date().toISOString().slice(0, 10);

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
        <CardTitle className="flex items-center gap-2 text-base">
          <FolderOpen className="size-4 text-primary" /> My documents & forms
          {todo.length ? <Pill tone="warning">{todo.length} to do</Pill> : null}
        </CardTitle>
        {compact ? (
          <Button asChild size="sm" variant="ghost">
            <Link href="/documents/my">View all</Link>
          </Button>
        ) : (
          <div className="flex gap-1 text-sm">
            {(['todo', 'done', 'all'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                className={cn('whitespace-nowrap rounded-full border px-3 py-1', filter === f ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted')}
              >
                {f === 'todo' ? 'To do' : f === 'done' ? 'Completed' : 'All'}
              </button>
            ))}
          </div>
        )}
      </CardHeader>
      <CardContent>
        {docs === null ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {filter === 'todo' ? 'Nothing waiting for you — all caught up.' : 'No documents yet.'}
          </p>
        ) : (
          <ul className="divide-y">
            {shown.map((d) => {
              const Icon = ICONS[d.doc_type];
              const st = d.my_status ? SUBMISSION_STATUS_META[d.my_status] : null;
              const overdue = !isDone(d) && d.due_date && d.due_date < today;
              return (
                <li key={d.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                      <Icon className="size-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate font-medium">{d.title}</p>
                      <p className={cn('truncate text-xs text-muted-foreground', overdue && 'text-destructive')}>
                        {DOC_TYPE_META[d.doc_type].short}
                        {d.entity_name ? ` · ${d.entity_name}` : ` · ${d.category_label}`}
                        {d.due_date ? ` · ${overdue ? 'Overdue' : 'Due'} ${formatDateUK(d.due_date)}` : ''}
                        {d.mandatory ? ' · Mandatory' : ''}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {st ? <Pill tone={st.tone}>{st.label}</Pill> : <Pill tone="muted">New</Pill>}
                    <Button size="sm" variant={isDone(d) ? 'outline' : 'default'} onClick={() => setOpenId(d.id)}>
                      {actionLabel(d)}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
      <CompleteDocumentDialog documentId={openId} open={openId !== null} onOpenChange={(o) => !o && setOpenId(null)} onDone={load} />
    </Card>
  );
}
