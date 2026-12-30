'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Check, CheckCircle2, Download, FileText, Info, Loader2, Mail, Paperclip, Plus, Printer, Send, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/lib/toast';
import { downloadBlob } from '@/lib/download-blob';
import { cn } from '@/lib/utils';

export type SendDocumentRequest = {
  title: string;
  description: string;
  /** Prefilled address. Left blank, the server uses whatever it has on record. */
  email?: string | null;
  /** `cc` is only filled when `allowCc` is set; `message` only when `allowMessage` is; `files` only when `allowFiles` is. */
  send: (to: string, cc: string[], message?: string, files?: File[], subject?: string) => Promise<{ message: string }>;
  /** Show an editable subject line, filled from the email preview. */
  allowSubject?: boolean;
  /** Facts to check before sending, as [label, value], shown in a strip under the title. */
  verify?: [label: string, value: string][];
  /** Show CC rows for extra addresses to copy in. */
  allowCc?: boolean;
  /** CC addresses filled in when the dialog opens (e.g. saved on the client or site). */
  cc?: string[];
  /** Show a box for a personal message added to the email. */
  allowMessage?: boolean;
  /** Let extra files be attached beside the document itself. */
  allowFiles?: boolean;
  /** When given, the email itself is previewed and follows the message and files as they change. */
  emailPreview?: (message: string, attachmentNames: string[]) => Promise<{ subject: string; body: string }>;
  /** When given, the document is previewed in the dialog and can be downloaded or printed too. */
  pdf?: { load: () => Promise<Blob>; filename: string };
  /** What is being sent, e.g. "Invoice XSBH-01 (£1,910.80)", repeated beside the address to confirm. */
  documentLabel?: string;
  /** Main button text; defaults to "Send email". */
  sendLabel?: string;
  /** An extra action beside Send, e.g. marking an invoice sent without emailing it. */
  secondary?: { label: string; run: () => Promise<{ message: string }> };
  /** A "Back to edit" link above the preview: closes this dialog and reopens the form. */
  onEdit?: () => void;
};

const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const MAX_CC = 10;
// The server enforces the same limits (payment_documents.py).
const MAX_FILES = 10;
const MAX_FILES_MB = 17;

function fileSize(bytes: number): string {
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** CC box text to a list: split on commas, semicolons or spaces, blanks and repeats dropped. */
function parseCc(text: string): string[] {
  const seen = new Set<string>();
  return text
    .split(/[,;\s]+/)
    .map((a) => a.trim())
    .filter((a) => a && !seen.has(a.toLowerCase()) && (seen.add(a.toLowerCase()), true))
    .slice(0, MAX_CC);
}

/** Shows a receipt or remittance, then emails, downloads or prints it. */
export function SendDocumentDialog({
  request,
  onClose,
  nav,
}: {
  request: SendDocumentRequest | null;
  onClose: () => void;
  /** Optional Previous / Next controls, shown under the title. */
  nav?: ReactNode;
}) {
  const [email, setEmail] = useState('');
  const [ccRows, setCcRows] = useState<string[]>(['']);
  const [note, setNote] = useState('');
  /** Null until edited; the usual subject is shown and sent meanwhile. */
  const [subjectEdit, setSubjectEdit] = useState<string | null>(null);
  const [tab, setTab] = useState<'email' | 'pdf'>('email');
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<{ subject: string; body: string } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewHeight, setPreviewHeight] = useState(480);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(false);
  const [pdfBlob, setPdfBlob] = useState<Blob | null>(null);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    if (request) {
      setEmail(request.email?.trim() || '');
      const saved = parseCc((request.cc ?? []).join(','));
      setCcRows(saved.length ? saved : ['']);
      setNote('');
      setFiles([]);
      setSubjectEdit(null);
      setTab(request.emailPreview ? 'email' : 'pdf');
    }
    setPreview(null);
    setPreviewError(null);
  }, [request]);

  // Rebuild the email preview shortly after typing stops; a newer change drops an older reply.
  useEffect(() => {
    const load = request?.emailPreview;
    if (!load) return;
    let cancelled = false;
    setPreviewLoading(true);
    const timer = setTimeout(() => {
      load(note, files.map((f) => f.name))
        .then((p) => {
          if (cancelled) return;
          setPreview(p);
          setPreviewError(null);
        })
        .catch((e) => {
          if (!cancelled) setPreviewError(e instanceof Error ? e.message : 'Could not load the email preview');
        })
        .finally(() => {
          if (!cancelled) setPreviewLoading(false);
        });
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [request, note, files]);

  useEffect(() => {
    setPdfBlob(null);
    setPdfUrl(null);
    setPdfError(null);
    if (!request?.pdf) return;
    let cancelled = false;
    let url: string | null = null;
    request.pdf
      .load()
      .then((raw) => {
        if (cancelled) return;
        const blob = raw.type === 'application/pdf' ? raw : new Blob([raw], { type: 'application/pdf' });
        url = URL.createObjectURL(blob);
        setPdfBlob(blob);
        setPdfUrl(url);
      })
      .catch((e) => {
        if (!cancelled) setPdfError(e instanceof Error ? e.message : 'Could not load the document');
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [request]);

  const ccList = request?.allowCc ? parseCc(ccRows.join(',')) : [];
  const setCcRow = (i: number, v: string) => setCcRows((rows) => rows.map((r, j) => (j === i ? v : r)));
  const removeCcRow = (i: number) => setCcRows((rows) => (rows.length > 1 ? rows.filter((_, j) => j !== i) : ['']));
  const addCcRow = () => setCcRows((rows) => (rows.length < MAX_CC ? [...rows, ''] : rows));
  const badCc = ccList.filter((a) => !EMAIL_RE.test(a));

  const filesBytes = files.reduce((sum, f) => sum + f.size, 0);
  const addFiles = (picked: File[]) => {
    const next = [...files];
    for (const f of picked) {
      if (next.some((x) => x.name === f.name && x.size === f.size && x.lastModified === f.lastModified)) continue;
      if (!f.size) {
        toast.error(`${f.name} is empty.`);
        continue;
      }
      if (next.length >= MAX_FILES) {
        toast.error(`Attach up to ${MAX_FILES} files.`);
        break;
      }
      if (next.reduce((sum, x) => sum + x.size, f.size) > MAX_FILES_MB * 1048576) {
        toast.error(`${f.name} (${fileSize(f.size)}) does not fit. Attachments can be up to ${MAX_FILES_MB} MB in total.`);
        continue;
      }
      next.push(f);
    }
    setFiles(next);
  };

  const submit = async () => {
    if (!request || sending) return;
    if (badCc.length) {
      toast.error(`Check the CC address${badCc.length > 1 ? 'es' : ''}: ${badCc.join(', ')}`);
      return;
    }
    setSending(true);
    try {
      const { message } = await request.send(
        email.trim(),
        ccList,
        request.allowMessage ? note.trim() : undefined,
        request.allowFiles ? files : undefined,
        request.allowSubject ? subjectEdit?.trim() || undefined : undefined
      );
      toast.success(message);
      onClose();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not send the email');
    } finally {
      setSending(false);
    }
  };

  const runSecondary = async () => {
    if (!request?.secondary || sending) return;
    setSending(true);
    try {
      const { message } = await request.secondary.run();
      toast.success(message);
      onClose();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setSending(false);
    }
  };

  const download = () => {
    if (pdfBlob && request?.pdf) downloadBlob(pdfBlob, request.pdf.filename);
  };

  const print = () => {
    if (!pdfUrl) return;
    if (!showPdf) {
      window.open(pdfUrl, '_blank', 'noopener');
      return;
    }
    try {
      const win = frameRef.current?.contentWindow;
      if (!win) throw new Error('no frame');
      win.focus();
      win.print();
    } catch {
      // Some browsers block printing an embedded PDF; open it in a tab to print from there.
      window.open(pdfUrl, '_blank', 'noopener');
    }
  };

  const hasPdf = !!request?.pdf;
  const hasTabs = hasPdf && !!request?.emailPreview;
  const showPdf = hasPdf && (!hasTabs || tab === 'pdf');
  const subject = subjectEdit ?? preview?.subject ?? '';

  const details = (
    <div className="min-w-0 space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="send-document-email">To</Label>
        <Input
          id="send-document-email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void submit()}
          placeholder="name@example.com"
        />
        {request?.documentLabel && !email.trim() ? (
          <p className="text-xs text-destructive">Enter the address to send {request.documentLabel} to.</p>
        ) : null}
      </div>
      {request?.allowCc ? (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="send-document-cc-0">
              CC <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded text-sm font-semibold text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
              onClick={addCcRow}
              disabled={ccRows.length >= MAX_CC}
            >
              <Plus className="size-3.5" /> Add CC
            </button>
          </div>
          {ccRows.map((row, i) => {
            const bad = parseCc(row).some((a) => !EMAIL_RE.test(a));
            return (
              <div key={i} className="relative">
                <Input
                  id={`send-document-cc-${i}`}
                  value={row}
                  onChange={(e) => setCcRow(i, e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void submit()}
                  placeholder="e.g. manager@example.com"
                  aria-label={`CC address ${i + 1}`}
                  aria-invalid={bad}
                  className={cn('pr-10', bad && 'border-destructive focus-visible:ring-destructive')}
                />
                {ccRows.length > 1 || row ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="absolute top-1/2 right-1 size-7 -translate-y-1/2"
                    onClick={() => removeCcRow(i)}
                    aria-label={`Remove CC address ${i + 1}`}
                  >
                    <X className="size-4" />
                  </Button>
                ) : null}
              </div>
            );
          })}
          {badCc.length ? <p className="text-xs text-destructive">Not a valid email: {badCc.join(', ')}</p> : null}
        </div>
      ) : null}
      {request?.allowSubject ? (
        <div className="space-y-1.5">
          <Label htmlFor="send-document-subject">Subject</Label>
          <Input
            id="send-document-subject"
            value={subject}
            maxLength={200}
            onChange={(e) => setSubjectEdit(e.target.value)}
            onBlur={() => subjectEdit !== null && !subjectEdit.trim() && setSubjectEdit(null)}
          />
        </div>
      ) : null}
      {request?.allowMessage ? (
        <div className="space-y-1.5">
          <Label htmlFor="send-document-message">
            Message <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <Textarea
            id="send-document-message"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={2000}
            rows={3}
            placeholder="Add a note for the client. It appears in dark blue within the email."
          />
        </div>
      ) : null}
      {request?.allowFiles || hasPdf ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">Attachments</span>
            {request?.allowFiles ? (
              <span className="text-xs text-muted-foreground tabular-nums">
                {files.length
                  ? `${fileSize(filesBytes)} of ${MAX_FILES_MB} MB used`
                  : `Up to ${MAX_FILES} files · ${MAX_FILES_MB} MB total`}
              </span>
            ) : null}
          </div>
          {request?.allowFiles ? (
            <>
              <input
                ref={fileInputRef}
                id="send-document-files"
                type="file"
                multiple
                tabIndex={-1}
                aria-label="Attach files"
                className="sr-only"
                onChange={(e) => {
                  addFiles(Array.from(e.target.files ?? []));
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                disabled={sending}
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  addFiles(Array.from(e.dataTransfer.files));
                }}
                className={cn(
                  'flex w-full items-center justify-center gap-2 rounded-md border-2 border-dashed px-4 py-3 text-sm transition-colors hover:border-primary/50 hover:bg-primary/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50',
                  dragging && 'border-primary bg-primary/5'
                )}
              >
                <Paperclip className="size-4 text-muted-foreground" />
                <span>
                  <span className="font-semibold">Choose files</span> or drop them here
                </span>
              </button>
            </>
          ) : null}
          <ul className="space-y-1.5">
            {request?.pdf ? (
              <li className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
                <FileText className="size-4 shrink-0 text-primary" />
                <span className="min-w-0 flex-1 truncate" title={request.pdf.filename}>
                  {request.pdf.filename}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                  <Check className="size-3" /> Included
                </span>
              </li>
            ) : null}
            {files.map((f, i) => (
              <li key={`${f.name}-${f.size}-${f.lastModified}`} className="flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm">
                <FileText className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate" title={f.name}>
                  {f.name}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{fileSize(f.size)}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7 shrink-0"
                  disabled={sending}
                  onClick={() => setFiles((rows) => rows.filter((_, j) => j !== i))}
                  aria-label={`Remove ${f.name}`}
                >
                  <X className="size-4" />
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );

  const previewPane = hasPdf ? (
    <div className="flex min-w-0 flex-col gap-3 md:border-l md:pl-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 font-semibold">
          {showPdf ? 'PDF preview' : 'Email preview'}
          {previewLoading && !showPdf ? <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-label="Updating" /> : null}
        </span>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" className="size-8" onClick={download} disabled={!pdfBlob} title="Download PDF" aria-label="Download PDF">
            <Download className="size-4" />
          </Button>
          <Button variant="ghost" size="icon" className="size-8" onClick={print} disabled={!pdfUrl} title="Print PDF" aria-label="Print PDF">
            <Printer className="size-4" />
          </Button>
          {hasTabs ? (
            <div className="ml-1 flex rounded-md border bg-muted/40 p-px">
              {(['email', 'pdf'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={tab === t}
                  onClick={() => setTab(t)}
                  className={cn(
                    'rounded-[5px] border border-transparent px-3 py-1 text-sm font-medium text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                    tab === t && 'border-primary bg-background text-primary'
                  )}
                >
                  {t === 'email' ? 'Email' : 'PDF'}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>
      {showPdf ? (
        <div className="h-[55vh] overflow-hidden rounded-md border bg-muted/30 md:h-auto md:min-h-[26rem] md:flex-1">
          {pdfUrl ? (
            <iframe key="pdf" ref={frameRef} src={pdfUrl} title={request?.title} className="size-full" />
          ) : (
            <div className="flex size-full items-center justify-center p-4 text-sm text-muted-foreground">
              {pdfError ? (
                pdfError
              ) : (
                <>
                  <Loader2 className="mr-2 size-4 animate-spin" /> Loading preview…
                </>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="relative h-[55vh] overflow-y-auto rounded-md border bg-muted/30 md:h-auto md:min-h-[26rem] md:flex-1">
          {previewError ? <p className="p-3 text-sm text-destructive">{previewError}</p> : null}
          {preview ? (
            // Scripts stay blocked; same-origin only lets the frame be sized to the whole email.
            <iframe
              key="email"
              title="Email preview"
              sandbox="allow-same-origin"
              srcDoc={preview.body}
              onLoad={(e) => {
                const h = e.currentTarget.contentDocument?.body?.scrollHeight;
                if (h) setPreviewHeight(h);
              }}
              style={{ height: previewHeight }}
              className="block w-full bg-white md:absolute md:inset-x-0 md:top-0"
            />
          ) : !previewError ? (
            <p className="p-6 text-center text-sm text-muted-foreground">Loading preview…</p>
          ) : null}
        </div>
      )}
    </div>
  ) : null;

  return (
    <Dialog open={!!request} onOpenChange={(open) => !open && !sending && onClose()}>
      <DialogContent
        className={cn('flex flex-col gap-0 overflow-hidden p-0', hasPdf ? 'sm:max-w-[min(64rem,calc(100%-2rem))]' : 'sm:max-w-md')}
      >
        <DialogHeader className="shrink-0 px-6 pt-5 pb-3 text-left">
          <div className="flex items-center gap-3 pr-8">
            <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground">
              <Mail className="size-5" />
            </span>
            <div className="min-w-0">
              <DialogTitle>{request?.title}</DialogTitle>
              <DialogDescription className="text-sm">{request?.description}</DialogDescription>
            </div>
          </div>
          {nav ? <div className="pt-1">{nav}</div> : null}
          {request?.onEdit ? (
            <button
              type="button"
              disabled={sending}
              onClick={() => {
                const edit = request.onEdit;
                onClose();
                edit?.();
              }}
              className="inline-flex w-fit items-center gap-1.5 text-sm font-medium text-primary hover:underline disabled:opacity-50"
            >
              <ArrowLeft className="size-4" />
              Back to edit
            </button>
          ) : null}
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5">
          {request?.verify?.length ? (
            <div className="mb-4 flex items-start gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
              <Info className="mt-0.5 size-4 shrink-0 text-primary" />
              <p>
                <span className="font-semibold">Verify before sending:</span>{' '}
                {request.verify.map(([label, value], i) => (
                  <span key={i}>
                    {i ? ' · ' : ''}
                    {label ? `${label} ` : ''}
                    <span className="font-semibold">{value}</span>
                  </span>
                ))}
              </p>
            </div>
          ) : null}
          {hasPdf ? (
            <div className="grid gap-6 md:grid-cols-2">
              {details}
              {previewPane}
            </div>
          ) : (
            details
          )}
        </div>
        <DialogFooter className="shrink-0 items-center gap-2 border-t px-6 py-3 sm:justify-between">
          {hasPdf ? (
            <span className="hidden items-center gap-1.5 text-sm text-muted-foreground sm:inline-flex">
              <CheckCircle2 className="size-4 text-emerald-600" /> PDF attached automatically
            </span>
          ) : (
            <span />
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={onClose} disabled={sending}>
              Cancel
            </Button>
            {request?.secondary ? (
              <Button variant="outline" onClick={() => void runSecondary()} disabled={sending}>
                {request.secondary.label}
              </Button>
            ) : null}
            <Button onClick={() => void submit()} disabled={sending || badCc.length > 0 || (!!request?.documentLabel && !email.trim())}>
              <Send className="size-4" />
              {sending ? 'Sending…' : request?.sendLabel || 'Send email'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
