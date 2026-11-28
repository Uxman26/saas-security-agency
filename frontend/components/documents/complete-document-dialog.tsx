'use client';

import { useEffect, useMemo, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Pill } from '@/components/module-dashboard';
import { FileViewer } from '@/components/documents/file-viewer';
import { FormRenderer, groupSteps, type FormAnswers } from '@/components/documents/form-renderer';
import { EMPTY_SIGN, SignPanel, type SignState } from '@/components/documents/sign-panel';
import {
  DOC_TYPE_META,
  SUBMISSION_STATUS_META,
  documentCentre,
  errMsg,
  fieldVisible,
  hasForm,
  needsSignature,
  saveBlob,
  type CentreDocument,
  type CentreSubmission,
} from '@/lib/document-centre';
import { formatDateTimeUK, formatDateUK } from '@/lib/date-format';
import { toast } from '@/lib/toast';
import { AlertTriangle, CheckCircle2, Download, FileDown, Loader2, Lock } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * The signer's view of one assigned document: read it, fill it, sign it, submit it.
 * Works for all four types; what it shows depends on the document.
 */
export function CompleteDocumentDialog({
  documentId,
  open,
  onOpenChange,
  onDone,
}: {
  documentId: number | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onDone?: () => void;
}) {
  const [doc, setDoc] = useState<CentreDocument | null>(null);
  const [sub, setSub] = useState<CentreSubmission | null>(null);
  const [loading, setLoading] = useState(false);
  const [answers, setAnswers] = useState<FormAnswers>({});
  const [files, setFiles] = useState<Record<string, File | null>>({});
  const [sign, setSign] = useState<SignState>(EMPTY_SIGN);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState<'draft' | 'submit' | null>(null);

  useEffect(() => {
    if (!open || !documentId) return;
    let cancelled = false;
    setLoading(true);
    setDoc(null);
    setSub(null);
    setStep(0);
    setFiles({});
    setSign(EMPTY_SIGN);
    documentCentre.my
      .get(documentId)
      .then(async (r) => {
        if (cancelled) return;
        setDoc(r.document);
        setSub(r.submission);
        setAnswers((r.submission?.answers as FormAnswers) || {});
        if (!r.submission?.viewed_at) {
          const viewed = await documentCentre.my.view(documentId).catch(() => null);
          if (viewed && !cancelled) setSub(viewed);
        }
      })
      .catch((e) => {
        toast.error(errMsg(e, 'Could not open the document'));
        onOpenChange(false);
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, documentId]);

  const form = doc ? hasForm(doc.doc_type) : false;
  const signing = doc ? needsSignature(doc) : false;
  const locked = Boolean(sub?.locked);
  const steps = useMemo(() => (doc && form ? groupSteps(doc.form_schema) : []), [doc, form]);
  // Steps: form steps…, then a final "Declaration & sign" step when signing.
  const totalSteps = form ? steps.length + (signing ? 1 : 0) : 1;
  const onSignStep = !form || step >= steps.length;

  const existingFiles = useMemo(() => {
    const out: Record<string, string> = {};
    (sub?.attachments || []).forEach((a) => {
      if (a.field) out[a.field] = a.name;
    });
    return out;
  }, [sub]);

  const missingOnStep = (i: number) => {
    if (!doc) return [];
    const fields = steps[i]?.fields || [];
    return fields
      .filter((f) => f.required && f.type !== 'heading' && fieldVisible(f, answers))
      .filter((f) => {
        if (f.type === 'file') return !files[f.key] && !existingFiles[f.key];
        const v = answers[f.key];
        return v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || (f.type === 'checkbox' && !v);
      })
      .map((f) => f.label);
  };

  const next = () => {
    const missing = missingOnStep(step);
    if (missing.length) {
      toast.error(`Please complete: ${missing.join(', ')}`);
      return;
    }
    setStep((s) => Math.min(s + 1, totalSteps - 1));
  };

  const saveDraft = async () => {
    if (!doc) return;
    setBusy('draft');
    try {
      const s = await documentCentre.my.saveDraft(doc.id, answers, files);
      setSub(s);
      setFiles({});
      toast.success('Draft saved');
      onDone?.();
    } catch (e) {
      toast.error(errMsg(e, 'Could not save the draft'));
    } finally {
      setBusy(null);
    }
  };

  const submit = async () => {
    if (!doc) return;
    if (form) {
      for (let i = 0; i < steps.length; i++) {
        const missing = missingOnStep(i);
        if (missing.length) {
          setStep(i);
          toast.error(`Please complete: ${missing.join(', ')}`);
          return;
        }
      }
    }
    if (signing) {
      if (doc.declaration_text && !sign.declaration) return toast.error('Please tick the declaration');
      if (!sign.name.trim()) return toast.error('Type your full name to sign');
      if (!sign.signature) return toast.error('Draw your signature and press Confirm');
    }
    setBusy('submit');
    try {
      const s = await documentCentre.my.submit(
        doc.id,
        {
          answers: form ? answers : undefined,
          declaration_accepted: signing ? sign.declaration : true,
          signature_name: signing ? sign.name.trim() : undefined,
          signature_data: signing ? sign.signature : undefined,
        },
        files
      );
      setSub(s);
      setFiles({});
      toast.success(
        s.status === 'submitted'
          ? 'Submitted for approval'
          : doc.doc_type === 'readable'
            ? 'Acknowledged'
            : signing
              ? 'Signed'
              : 'Submitted'
      );
      onDone?.();
    } catch (e) {
      toast.error(errMsg(e, 'Could not submit'));
    } finally {
      setBusy(null);
    }
  };

  const downloadOriginal = async () => {
    if (!doc) return;
    try {
      saveBlob(await documentCentre.my.download(doc.id), doc.file_name || `${doc.title}.pdf`);
    } catch (e) {
      toast.error(errMsg(e, 'Download failed'));
    }
  };
  const downloadRecord = async () => {
    if (!sub) return;
    try {
      saveBlob(await documentCentre.my.submissionPdf(sub.id), `${doc?.title || 'record'} - signed.pdf`);
    } catch (e) {
      toast.error(errMsg(e, 'Download failed'));
    }
  };

  const primaryLabel = !doc
    ? ''
    : doc.doc_type === 'readable'
      ? 'Acknowledge'
      : doc.doc_type === 'read_sign'
        ? 'Sign document'
        : doc.doc_type === 'fill_sign'
          ? 'Sign & submit'
          : 'Submit form';

  const statusMeta = sub ? SUBMISSION_STATUS_META[sub.status] : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            {doc?.title || 'Document'}
            {statusMeta ? <Pill tone={statusMeta.tone}>{statusMeta.label}</Pill> : null}
          </DialogTitle>
          {doc ? (
            <DialogDescription>
              {DOC_TYPE_META[doc.doc_type].label} · {doc.category_label}
              {doc.entity_name ? ` · ${doc.entity_name}` : ''} · Version {doc.version}
              {doc.due_date ? ` · Due ${formatDateUK(doc.due_date)}` : ''}
            </DialogDescription>
          ) : null}
        </DialogHeader>

        {loading || !doc ? (
          <div className="flex h-64 items-center justify-center">
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="space-y-5">
            {doc.description ? <p className="text-sm text-muted-foreground">{doc.description}</p> : null}

            {sub?.status === 'returned' && sub.review_note ? (
              <div className="flex gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" />
                <div>
                  <p className="font-medium text-destructive">Returned for correction</p>
                  <p>{sub.review_note}</p>
                </div>
              </div>
            ) : null}

            {locked ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-success/30 bg-success-soft/40 p-3 text-sm">
                <div className="flex items-center gap-2">
                  {sub?.status === 'submitted' ? (
                    <Lock className="size-4 text-warning" />
                  ) : (
                    <CheckCircle2 className="size-4 text-success" />
                  )}
                  <span>
                    {sub?.status === 'submitted'
                      ? `Submitted ${formatDateTimeUK(sub.submitted_at)} — awaiting approval.`
                      : `${statusMeta?.label} ${formatDateTimeUK(sub?.signed_at || sub?.submitted_at || sub?.reviewed_at)}.`}
                  </span>
                </div>
                {sub && sub.status !== 'viewed' ? (
                  <Button size="sm" variant="outline" onClick={downloadRecord}>
                    <FileDown className="mr-1.5 size-4" /> Download record (PDF)
                  </Button>
                ) : null}
              </div>
            ) : null}

            {doc.has_file ? (
              <div className="space-y-2">
                <FileViewer
                  load={() => documentCentre.my.preview(doc.id)}
                  fileName={doc.file_name}
                  mimeType={doc.mime_type}
                  previewable={doc.previewable}
                  onDownload={doc.allow_download ? downloadOriginal : undefined}
                  height={form ? 360 : 480}
                />
                {doc.allow_download ? (
                  <Button size="sm" variant="ghost" onClick={downloadOriginal}>
                    <Download className="mr-1.5 size-4" /> Download {doc.file_name}
                  </Button>
                ) : null}
              </div>
            ) : null}

            {form ? (
              <div className="space-y-4">
                {totalSteps > 1 && !locked ? (
                  <ol className="flex flex-wrap gap-2 text-xs">
                    {[...steps.map((s) => s.title), ...(signing ? ['Declaration & sign'] : [])].map((t, i) => (
                      <li
                        key={`${t}-${i}`}
                        className={cn(
                          'flex items-center gap-1.5 rounded-full border px-2.5 py-1',
                          i === step ? 'border-primary bg-primary/10 text-primary' : i < step ? 'text-success' : 'text-muted-foreground'
                        )}
                      >
                        <span className="font-semibold">{i + 1}</span> {t}
                      </li>
                    ))}
                  </ol>
                ) : null}
                {locked ? (
                  <FormRenderer fields={doc.form_schema} answers={answers} existingFiles={existingFiles} readOnly />
                ) : !onSignStep ? (
                  <FormRenderer
                    fields={steps[step]?.fields || []}
                    answers={answers}
                    onChange={setAnswers}
                    files={files}
                    onFileChange={(k, f) => setFiles((prev) => ({ ...prev, [k]: f }))}
                    existingFiles={existingFiles}
                  />
                ) : null}
              </div>
            ) : null}

            {signing && !locked && onSignStep ? (
              <SignPanel declarationText={doc.declaration_text} value={sign} onChange={setSign} />
            ) : null}
            {signing && locked && sub?.signature_name ? (
              <div className="rounded-xl border p-4 text-sm">
                <p className="mb-2 font-medium">Signed by {sub.signature_name}</p>
                {sub.signature_data ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={sub.signature_data} alt="Signature" className="h-20 rounded border bg-white object-contain" />
                ) : null}
              </div>
            ) : null}

            {!locked ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
                <div className="flex items-center gap-2">
                  {form && totalSteps > 1 ? (
                    <span className="text-xs text-muted-foreground">
                      Step {step + 1} of {totalSteps}
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  {form ? (
                    <Button variant="outline" onClick={saveDraft} disabled={busy !== null}>
                      {busy === 'draft' ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : null}
                      Save as draft
                    </Button>
                  ) : null}
                  {form && step > 0 ? (
                    <Button variant="outline" onClick={() => setStep((s) => s - 1)} disabled={busy !== null}>
                      Back
                    </Button>
                  ) : null}
                  {form && step < totalSteps - 1 ? (
                    <Button onClick={next}>Next: {step + 1 < steps.length ? steps[step + 1].title : 'Declaration & sign'}</Button>
                  ) : (
                    <Button onClick={submit} disabled={busy !== null}>
                      {busy === 'submit' ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : null}
                      {primaryLabel}
                    </Button>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
