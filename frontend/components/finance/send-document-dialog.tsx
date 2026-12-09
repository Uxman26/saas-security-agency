'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Download, Loader2, Plus, Printer, Send, X } from 'lucide-react';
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
  /** `cc` is only filled when `allowCc` is set; `message` only when `allowMessage` is. */
  send: (to: string, cc: string[], message?: string) => Promise<{ message: string }>;
  /** Show CC rows for extra addresses to copy in. */
  allowCc?: boolean;
  /** CC addresses filled in when the dialog opens (e.g. saved on the client or site). */
  cc?: string[];
  /** Show a box for a personal message added to the email. */
  allowMessage?: boolean;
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
    }
  }, [request]);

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

  const submit = async () => {
    if (!request || sending) return;
    if (badCc.length) {
      toast.error(`Check the CC address${badCc.length > 1 ? 'es' : ''}: ${badCc.join(', ')}`);
      return;
    }
    setSending(true);
    try {
      const { message } = await request.send(email.trim(), ccList, request.allowMessage ? note.trim() : undefined);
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

  return (
    <Dialog open={!!request} onOpenChange={(open) => !open && !sending && onClose()}>
      <DialogContent className={cn(hasPdf ? 'sm:max-w-3xl' : 'sm:max-w-md')}>
        <DialogHeader>
          <DialogTitle>{request?.title}</DialogTitle>
          <DialogDescription>{request?.description}</DialogDescription>
          {nav ? <div className="pt-1">{nav}</div> : null}
        </DialogHeader>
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
        {hasPdf ? (
          <div className="h-[60vh] overflow-hidden rounded-md border bg-muted/30">
            {pdfUrl ? (
              <iframe ref={frameRef} src={pdfUrl} title={request?.title} className="size-full" />
            ) : (
              <div className="flex size-full items-center justify-center text-sm text-muted-foreground">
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
        ) : null}
        <div className="space-y-1.5">
          <Label htmlFor="send-document-email">Send by email to</Label>
          <Input
            id="send-document-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void submit()}
            placeholder="name@example.com"
          />
          {request?.documentLabel ? (
            <p className="rounded-md border border-primary/25 bg-primary/5 px-3 py-2 text-sm">
              {email.trim() ? (
                <>
                  <span className="font-semibold">{request.documentLabel}</span> will be emailed to{' '}
                  <span className="font-semibold break-all">{email.trim()}</span>. Check both before sending.
                </>
              ) : (
                <>
                  Enter the email address to send <span className="font-semibold">{request.documentLabel}</span> to.
                </>
              )}
            </p>
          ) : null}
        </div>
        {request?.allowCc ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="send-document-cc-0">
                CC <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={addCcRow}
                disabled={ccRows.length >= MAX_CC}
              >
                <Plus className="size-3.5" /> Add CC
              </Button>
            </div>
            {ccRows.map((row, i) => {
              const bad = parseCc(row).some((a) => !EMAIL_RE.test(a));
              return (
                <div key={i} className="flex items-center gap-1.5">
                  <Input
                    id={`send-document-cc-${i}`}
                    value={row}
                    onChange={(e) => setCcRow(i, e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && void submit()}
                    placeholder="e.g. manager@example.com"
                    aria-label={`CC address ${i + 1}`}
                    aria-invalid={bad}
                    className={cn(bad && 'border-destructive focus-visible:ring-destructive')}
                  />
                  {ccRows.length > 1 || row ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-8 shrink-0"
                      onClick={() => removeCcRow(i)}
                      aria-label={`Remove CC address ${i + 1}`}
                    >
                      <X className="size-4" />
                    </Button>
                  ) : null}
                </div>
              );
            })}
            <p className={cn('text-xs', badCc.length ? 'text-destructive' : 'text-muted-foreground')}>
              {badCc.length
                ? `Not a valid email: ${badCc.join(', ')}`
                : ccList.length
                  ? `A copy also goes to ${ccList.length} address${ccList.length > 1 ? 'es' : ''}.`
                  : `Use Add CC for more addresses. Up to ${MAX_CC}.`}
            </p>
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
              placeholder="Add a note for the client. It appears in the email above the standard text."
            />
          </div>
        ) : null}
        <DialogFooter className="gap-2 sm:justify-between">
          {hasPdf ? (
            <div className="flex gap-2">
              <Button variant="outline" onClick={download} disabled={!pdfBlob}>
                <Download className="size-4" /> Download
              </Button>
              <Button variant="outline" onClick={print} disabled={!pdfUrl}>
                <Printer className="size-4" /> Print
              </Button>
            </div>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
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
