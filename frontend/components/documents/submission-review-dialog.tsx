'use client';

import { useEffect, useMemo, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Pill } from '@/components/module-dashboard';
import { FormRenderer } from '@/components/documents/form-renderer';
import { EMPTY_SIGN, SignPanel, type SignState } from '@/components/documents/sign-panel';
import {
  SUBMISSION_STATUS_META,
  documentCentre,
  errMsg,
  saveBlob,
  type CentreSubmission,
} from '@/lib/document-centre';
import { formatDateTimeUK } from '@/lib/date-format';
import { toast } from '@/lib/toast';
import { useAuth } from '@/contexts/auth-context';
import { canModule } from '@/lib/permissions';
import { CheckCircle2, FileDown, Loader2, Paperclip, Undo2 } from 'lucide-react';

/** A manager's view of one person's submission, with approve / return / countersign. */
export function SubmissionReviewDialog({
  submissionId,
  open,
  onOpenChange,
  onChanged,
}: {
  submissionId: number | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onChanged?: () => void;
}) {
  const { user } = useAuth();
  const canApprove = canModule(user, 'documents', 'approve');
  const [sub, setSub] = useState<CentreSubmission | null>(null);
  const [loading, setLoading] = useState(false);
  const [note, setNote] = useState('');
  const [counter, setCounter] = useState<SignState>(EMPTY_SIGN);
  const [busy, setBusy] = useState<'approve' | 'return' | null>(null);

  useEffect(() => {
    if (!open || !submissionId) return;
    setLoading(true);
    setNote('');
    setCounter({ ...EMPTY_SIGN, name: user?.full_name || '' });
    documentCentre
      .submission(submissionId)
      .then(setSub)
      .catch((e) => toast.error(errMsg(e, 'Could not load the submission')))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, submissionId]);

  const doc = sub?.document;
  const existingFiles = useMemo(() => {
    const out: Record<string, string> = {};
    (sub?.attachments || []).forEach((a) => {
      if (a.field) out[a.field] = a.name;
    });
    return out;
  }, [sub]);

  const act = async (action: 'approve' | 'return') => {
    if (!sub) return;
    if (action === 'return' && !note.trim()) return toast.error('Add a note saying what needs correcting');
    if (action === 'approve' && doc?.requires_countersign && (!counter.name.trim() || !counter.signature)) {
      return toast.error('Countersign (name and signature) before approving');
    }
    setBusy(action);
    try {
      const r = await documentCentre.review(sub.id, {
        action,
        note: note.trim() || undefined,
        signature_name: doc?.requires_countersign ? counter.name.trim() : undefined,
        signature_data: doc?.requires_countersign ? counter.signature : undefined,
      });
      setSub({ ...sub, ...r });
      toast.success(action === 'approve' ? 'Approved — record locked' : 'Returned for correction');
      onChanged?.();
    } catch (e) {
      toast.error(errMsg(e, 'Could not update the submission'));
    } finally {
      setBusy(null);
    }
  };

  const pdf = async () => {
    if (!sub) return;
    try {
      saveBlob(await documentCentre.submissionPdf(sub.id), `${sub.document_title || 'record'} - ${sub.user_name || sub.user_id}.pdf`);
    } catch (e) {
      toast.error(errMsg(e, 'Download failed'));
    }
  };
  const attachment = async (index: number, name: string) => {
    if (!sub) return;
    try {
      saveBlob(await documentCentre.submissionAttachment(sub.id, index), name);
    } catch (e) {
      toast.error(errMsg(e, 'Download failed'));
    }
  };

  const meta = sub ? SUBMISSION_STATUS_META[sub.status] : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            {sub?.document_title || 'Submission'}
            {meta ? <Pill tone={meta.tone}>{meta.label}</Pill> : null}
          </DialogTitle>
          {sub ? (
            <DialogDescription>
              {sub.user_name} · {sub.user_email} · version {sub.document_version}
            </DialogDescription>
          ) : null}
        </DialogHeader>
        {loading || !sub || !doc ? (
          <div className="flex h-48 items-center justify-center">
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="space-y-5">
            <dl className="grid grid-cols-2 gap-3 rounded-xl border p-4 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-xs text-muted-foreground">Viewed</dt>
                <dd>{formatDateTimeUK(sub.viewed_at) || '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Submitted</dt>
                <dd>{formatDateTimeUK(sub.submitted_at) || '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Signed</dt>
                <dd>{formatDateTimeUK(sub.signed_at) || '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Reviewed</dt>
                <dd>{sub.reviewed_at ? `${formatDateTimeUK(sub.reviewed_at)} by ${sub.reviewed_by}` : '—'}</dd>
              </div>
            </dl>

            {doc.form_schema.length ? (
              <div className="rounded-xl border p-4">
                <h3 className="mb-3 font-semibold">Form responses</h3>
                <FormRenderer fields={doc.form_schema} answers={sub.answers || {}} existingFiles={existingFiles} readOnly />
              </div>
            ) : null}

            {sub.attachments?.length ? (
              <div className="space-y-1 rounded-xl border p-4">
                <h3 className="mb-1 font-semibold">Attachments</h3>
                {sub.attachments.map((a) => (
                  <button key={a.index} type="button" className="flex items-center gap-2 text-sm text-primary hover:underline" onClick={() => attachment(a.index, a.name)}>
                    <Paperclip className="size-4" /> {a.name}
                  </button>
                ))}
              </div>
            ) : null}

            {sub.signature_name ? (
              <div className="grid gap-4 rounded-xl border p-4 sm:grid-cols-2">
                <div>
                  <p className="text-xs text-muted-foreground">Signature</p>
                  {sub.signature_data ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={sub.signature_data} alt="Signature" className="mt-1 h-20 rounded border bg-white object-contain" />
                  ) : null}
                  <p className="mt-1 text-sm">{sub.signature_name}</p>
                  {doc.declaration_text ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      {sub.declaration_accepted ? '☑' : '☐'} {doc.declaration_text}
                    </p>
                  ) : null}
                </div>
                {sub.countersign_name ? (
                  <div>
                    <p className="text-xs text-muted-foreground">Countersignature</p>
                    {sub.countersign_data ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={sub.countersign_data} alt="Countersignature" className="mt-1 h-20 rounded border bg-white object-contain" />
                    ) : null}
                    <p className="mt-1 text-sm">
                      {sub.countersign_name} · {formatDateTimeUK(sub.countersigned_at)}
                    </p>
                  </div>
                ) : null}
              </div>
            ) : null}

            {sub.review_note ? (
              <p className="rounded-lg bg-muted/40 p-3 text-sm">
                <span className="font-medium">Review note:</span> {sub.review_note}
              </p>
            ) : null}

            {sub.status === 'submitted' && canApprove ? (
              <div className="space-y-3 rounded-xl border border-primary/30 p-4">
                <h3 className="font-semibold">Review</h3>
                {doc.requires_countersign ? (
                  <SignPanel title="Manager countersignature" value={counter} onChange={setCounter} />
                ) : null}
                <div className="space-y-1.5">
                  <Label htmlFor="review-note">Note (required when returning)</Label>
                  <Textarea id="review-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
                </div>
                <div className="flex flex-wrap justify-end gap-2">
                  <Button variant="outline" onClick={() => act('return')} disabled={busy !== null}>
                    {busy === 'return' ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : <Undo2 className="mr-1.5 size-4" />}
                    Return for correction
                  </Button>
                  <Button onClick={() => act('approve')} disabled={busy !== null}>
                    {busy === 'approve' ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : <CheckCircle2 className="mr-1.5 size-4" />}
                    {doc.requires_countersign ? 'Countersign & approve' : 'Approve'}
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="flex justify-end border-t pt-3">
              <Button variant="outline" onClick={pdf}>
                <FileDown className="mr-1.5 size-4" /> Download record (PDF)
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
