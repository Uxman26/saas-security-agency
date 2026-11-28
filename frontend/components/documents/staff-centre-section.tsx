'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Pill } from '@/components/module-dashboard';
import { EntityDocumentsPanel } from '@/components/documents/entity-documents-panel';
import { SubmissionReviewDialog } from '@/components/documents/submission-review-dialog';
import { DOC_TYPE_META, SUBMISSION_STATUS_META, documentCentre, type CentreSubmission } from '@/lib/document-centre';
import { formatDateTimeUK } from '@/lib/date-format';
import { useAuth } from '@/contexts/auth-context';
import { canModule } from '@/lib/permissions';
import { PenLine } from 'lucide-react';

/** On the staff profile: Centre documents filed for this employee, and what they have signed. */
export function StaffCentreSection({ guardId, guardName }: { guardId: number; guardName?: string }) {
  const { user } = useAuth();
  const canView = canModule(user, 'documents', 'view');
  const [subs, setSubs] = useState<CentreSubmission[] | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);

  const load = useCallback(() => {
    if (!canView) return;
    documentCentre
      .submissions({ guard_id: guardId })
      .then(setSubs)
      .catch(() => setSubs([]));
  }, [guardId, canView]);
  useEffect(() => {
    load();
  }, [load]);

  if (!canView) return null;

  return (
    <div className="space-y-6 border-t pt-6">
      <EntityDocumentsPanel
        category="employee"
        entityId={guardId}
        entityName={guardName}
        title="Documents & forms for this employee"
        description="Contracts to sign, induction forms and other Document Centre items filed for this employee."
      />
      <div className="space-y-2">
        <h3 className="flex items-center gap-2 font-semibold">
          <PenLine className="size-4 text-primary" /> Signatures & submissions
        </h3>
        {subs === null ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : subs.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing signed or submitted yet.</p>
        ) : (
          <ul className="divide-y rounded-xl border">
            {subs.map((s) => {
              const m = SUBMISSION_STATUS_META[s.status];
              return (
                <li key={s.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{s.document_title}</p>
                    <p className="text-xs text-muted-foreground">
                      {s.doc_type ? DOC_TYPE_META[s.doc_type].short : ''} · {formatDateTimeUK(s.signed_at || s.submitted_at || s.updated_at)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Pill tone={m.tone}>{m.label}</Pill>
                    <Button size="sm" variant="ghost" onClick={() => setOpenId(s.id)}>
                      Open
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <SubmissionReviewDialog submissionId={openId} open={openId !== null} onOpenChange={(o) => !o && setOpenId(null)} onChanged={load} />
    </div>
  );
}
