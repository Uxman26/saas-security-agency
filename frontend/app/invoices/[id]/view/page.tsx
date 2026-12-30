'use client';

import { downloadBlob } from '@/lib/download-blob';
import { SendDocumentDialog, type SendDocumentRequest } from '@/components/finance/send-document-dialog';
import { invoiceSendRequest, receiptSendRequest } from '@/lib/invoice-send';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { api } from '@/lib/api';
import type { CreditNote, Invoice, InvoiceAuditEntry } from '@/lib/types';
import { InvoiceDocument } from '@/components/invoices/invoice-document';
import { CreditNoteDialog } from '@/components/invoices/credit-note-dialog';
import { InvoiceFormDialog } from '@/components/invoices/invoice-form-dialog';
import { ArrowLeft, Download, FileMinus2, History, Pencil, Printer, ReceiptText, Send, Settings } from 'lucide-react';
import { canModule } from '@/lib/permissions';
import { useAuth } from '@/contexts/auth-context';
import { toast } from '@/lib/toast';
import { formatMoney } from '@/lib/rota-shifts-utils';
import { Pill } from '@/components/module-dashboard';
import { formatDateUK } from '@/lib/date-format';
import { invoiceFilename, invoiceLabel } from '@/lib/invoice-utils';
import { RecordNavButtons, readRecordNavOrder, recordNeighbours } from '@/components/record-nav';

export default function InvoiceViewPage() {
  const params = useParams();
  const { user } = useAuth();
  const rawId = params.id;
  const id = Number(Array.isArray(rawId) ? rawId[0] : rawId);
  const [inv, setInv] = useState<Invoice | null>(null);
  const [audit, setAudit] = useState<InvoiceAuditEntry[]>([]);
  const [err, setErr] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [cnOpen, setCnOpen] = useState(false);
  const [editingCn, setEditingCn] = useState<CreditNote | null>(null);
  const router = useRouter();
  const searchParams = useSearchParams();
  // `?edit=1` (from old /edit links) opens the edit form over the invoice.
  const [editOpen, setEditOpen] = useState(false);

  const [sendRequest, setSendRequest] = useState<SendDocumentRequest | null>(null);
  const canDownloadReceipt = !!user && canModule(user, 'invoices', 'pdf_download');
  const canSendReceipt = !!user && canModule(user, 'invoices', 'send');
  const canEdit = !!user && canModule(user, 'invoices', 'edit');
  // "Edit site" when the invoice is billed to a site, otherwise "Edit client".
  const editBillTo =
    inv && user
      ? inv.billed_contractor_id
        ? canModule(user, 'contractors', 'edit')
          ? { href: '/contractors', label: 'Edit contractor' }
          : null
        : inv.billed_site_id != null
        ? canModule(user, 'sites', 'edit')
          ? { href: `/sites?edit=${inv.billed_site_id}`, label: 'Edit site' }
          : null
        : inv.client_id != null && canModule(user, 'clients', 'edit')
          ? { href: `/clients?edit=${inv.client_id}`, label: 'Edit client' }
          : null
      : null;
  const canCreateCn = !!user && canModule(user, 'invoices', 'credit_note_create');
  const canEditCn = !!user && canModule(user, 'invoices', 'credit_note_edit');
  const canCancelCn = !!user && canModule(user, 'invoices', 'credit_note_cancel');
  const canViewCn = !!user && canModule(user, 'invoices', 'credit_note_view');

  const reload = useCallback(() => {
    if (!id || Number.isNaN(id)) return;
    api.invoices
      .get(id)
      .then(setInv)
      .catch(() => setErr('Failed to load invoice'));
    api.invoices
      .audit(id)
      .then(setAudit)
      .catch(() => {});
  }, [id]);

  useEffect(() => {
    reload();
  }, [reload]);

  // Previous / Next: the order the invoice list was showing; opened some other way
  // (a link, a search result), every invoice, newest first.
  const [navIds, setNavIds] = useState<number[]>([]);
  useEffect(() => {
    if (!id || Number.isNaN(id)) return;
    const saved = readRecordNavOrder('invoices')?.map(Number).filter((n) => Number.isFinite(n));
    if (saved && saved.includes(id)) {
      setNavIds(saved);
      return;
    }
    let cancelled = false;
    api.invoices
      .list()
      .then((rows) => {
        if (!cancelled) setNavIds(rows.map((r) => r.id).sort((a, b) => b - a));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [id]);
  const nav = recordNeighbours(navIds, id);

  useEffect(() => {
    if (searchParams.get('edit') === '1' && canEdit) setEditOpen(true);
  }, [searchParams, canEdit]);

  const downloadPdf = async () => {
    if (!id || Number.isNaN(id)) return;
    setDownloading(true);
    try {
      const blob = await api.invoices.pdf(id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = inv ? invoiceFilename(inv) : `Invoice-${id}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Download failed');
    } finally {
      setDownloading(false);
    }
  };

  const downloadReceipt = async () => {
    try {
      downloadBlob(await api.invoices.receiptPdf(id), inv ? invoiceFilename(inv, 'Receipt') : `Receipt-${id}.pdf`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not download the receipt');
    }
  };

  const cancelCn = (cn: CreditNote) => {
    toast.confirm(`Cancel credit note ${cn.number}?`, async () => {
      try {
        await api.creditNotes.cancel(cn.id);
        toast.success('Credit note cancelled');
        reload();
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Cancel failed');
      }
    }, { label: 'Cancel note' });
  };

  const issueCn = async (cn: CreditNote) => {
    try {
      await api.creditNotes.issue(cn.id);
      toast.success('Credit note issued');
      reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Issue failed');
    }
  };

  const notes = inv?.credit_notes || [];

  return (
    <ProtectedRoute>
      <AppShell>
        <style>{`
          @media print {
            body * { visibility: hidden !important; }
            #invoice-print, #invoice-print * { visibility: visible !important; }
            #invoice-print {
              position: absolute;
              left: 0;
              top: 0;
              width: 100%;
            }
          }
        `}</style>
        <div className="min-h-screen bg-gradient-to-b from-background to-muted/30 print:bg-white">
          <div className="container mx-auto px-4 py-8 max-w-5xl print:py-0 print:px-0">
            <div className="flex flex-wrap items-center gap-3 mb-6 print:hidden">
              <Button variant="ghost" size="sm" asChild>
                <Link href="/invoices">
                  <ArrowLeft className="size-4 mr-1" /> Back
                </Link>
              </Button>
              {inv && (
                <>
                  <h1 className="text-2xl font-bold">Invoice {invoiceLabel(inv)}</h1>
                  <RecordNavButtons
                    noun="invoice"
                    index={nav.index}
                    total={nav.total}
                    onPrev={nav.prev != null ? () => router.push(`/invoices/${nav.prev}/view`) : null}
                    onNext={nav.next != null ? () => router.push(`/invoices/${nav.next}/view`) : null}
                  />
                  <div className="flex flex-wrap gap-2 ml-auto">
                    <Button variant="outline" size="sm" onClick={() => window.print()}>
                      <Printer className="size-4 mr-1" /> Print
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => void downloadPdf()} disabled={downloading}>
                      <Download className="size-4 mr-1" /> {downloading ? 'Downloading…' : 'Download PDF'}
                    </Button>
                    {canSendReceipt && inv.status !== 'cancelled' ? (
                      <Button variant="outline" size="sm" onClick={() => setSendRequest(invoiceSendRequest(inv, reload))}>
                        <Send className="size-4 mr-1" /> {inv.status === 'draft' ? 'Send invoice' : 'Resend invoice'}
                      </Button>
                    ) : null}
                    {(inv.amount_paid ?? 0) > 0 && canDownloadReceipt ? (
                      <Button variant="outline" size="sm" onClick={() => void downloadReceipt()}>
                        <ReceiptText className="size-4 mr-1" /> Download receipt
                      </Button>
                    ) : null}
                    {(inv.amount_paid ?? 0) > 0 && canSendReceipt ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setSendRequest(receiptSendRequest(inv, inv.id, reload))
                        }
                      >
                        <Send className="size-4 mr-1" /> {inv.receipt_sent_at ? 'Resend receipt' : 'Send receipt'}
                      </Button>
                    ) : null}
                    {canCreateCn && inv.status !== 'draft' && inv.status !== 'cancelled' ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setEditingCn(null);
                          setCnOpen(true);
                        }}
                      >
                        <FileMinus2 className="size-4 mr-1" /> Credit note
                      </Button>
                    ) : null}
                    {canEdit && (
                      <>
                        <Button size="sm" variant="outline" asChild>
                          <Link href="/settings/company">
                            <Settings className="size-4 mr-1" /> Company details
                          </Link>
                        </Button>
                        <Button size="sm" onClick={() => setEditOpen(true)}>
                          <Pencil className="size-4 mr-1" /> Edit
                        </Button>
                        <InvoiceFormDialog
                          open={editOpen}
                          invoiceId={inv.id}
                          onOpenChange={(o) => {
                            setEditOpen(o);
                            if (!o && searchParams.get('edit')) router.replace(`/invoices/${inv.id}/view`);
                          }}
                          onSaved={() => {
                            if (searchParams.get('edit')) router.replace(`/invoices/${inv.id}/view`);
                            reload();
                          }}
                        />
                      </>
                    )}
                  </div>
                </>
              )}
            </div>

            {err && <p className="text-destructive mb-4 print:hidden">{err}</p>}
            <SendDocumentDialog request={sendRequest} onClose={() => setSendRequest(null)} />

            {inv && (
              <InvoiceDocument
                invoice={inv}
                printId="invoice-print"
                editBillTo={editBillTo}
                editableHeaders={canEdit}
                onHeadersChange={async (headers) => {
                  try {
                    const updated = await api.invoices.patch(inv.id, { column_headers: headers });
                    setInv(updated);
                  } catch (e) {
                    toast.error(e instanceof Error ? e.message : 'Failed to save column headers');
                    reload();
                  }
                }}
              />
            )}

            {inv && canViewCn ? (
              <Card className="border-border/60 mt-8 print:hidden">
                <CardHeader className="flex flex-row items-center justify-between gap-2">
                  <CardTitle className="text-base flex items-center gap-2">
                    <FileMinus2 className="size-4" /> Credit notes
                  </CardTitle>
                  {canCreateCn && inv.status !== 'draft' && inv.status !== 'cancelled' ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setEditingCn(null);
                        setCnOpen(true);
                      }}
                    >
                      Create
                    </Button>
                  ) : null}
                </CardHeader>
                <CardContent>
                  {notes.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No credit notes for this invoice.</p>
                  ) : (
                    <ul className="space-y-3">
                      {notes.map((cn) => (
                        <li key={cn.id} className="rounded-md border p-3 text-sm space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-medium">{cn.number}</span>
                              <Pill
                                tone={
                                  cn.status === 'issued'
                                    ? 'positive'
                                    : cn.status === 'cancelled'
                                      ? 'danger'
                                      : 'neutral'
                                }
                              >
                                {cn.status}
                              </Pill>
                            </div>
                            <span className="font-semibold tabular-nums">{formatMoney(cn.total)}</span>
                          </div>
                          <div className="text-xs text-muted-foreground space-y-0.5">
                            <p>Date: {formatDateUK(cn.credit_date)}</p>
                            {cn.reason ? <p>Reason: {cn.reason}</p> : null}
                            {cn.site_name ? <p>Site: {cn.site_name}</p> : null}
                            <p>
                              Net {formatMoney(cn.subtotal)} · VAT {cn.tax_rate}% ({formatMoney(cn.tax_amount)})
                            </p>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {canEditCn && cn.status !== 'cancelled' ? (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  setEditingCn(cn);
                                  setCnOpen(true);
                                }}
                              >
                                Edit
                              </Button>
                            ) : null}
                            {canEditCn && cn.status === 'draft' ? (
                              <Button size="sm" variant="outline" onClick={() => void issueCn(cn)}>
                                Issue
                              </Button>
                            ) : null}
                            {canCancelCn && cn.status === 'issued' ? (
                              <Button size="sm" variant="outline" className="text-destructive" onClick={() => cancelCn(cn)}>
                                Cancel
                              </Button>
                            ) : null}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            ) : null}

            <Card className="border-border/60 mt-8 print:hidden">
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  <History className="size-4" /> Audit trail
                </CardTitle>
              </CardHeader>
              <CardContent>
                {audit.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No changes recorded yet.</p>
                ) : (
                  <ul className="space-y-3 text-sm">
                    {audit.map((a) => (
                      <li key={a.id} className="border-b border-border/60 pb-3 last:border-0">
                        <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
                          <span>{new Date(a.created_at).toLocaleString()}</span>
                          {a.user_name && <span>{a.user_name}</span>}
                          <span className="text-foreground font-medium capitalize">{a.action.replace(/_/g, ' ')}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
        </div>

        {inv ? (
          <CreditNoteDialog
            open={cnOpen}
            onOpenChange={setCnOpen}
            invoice={inv}
            editing={editingCn}
            onSaved={reload}
          />
        ) : null}
      </AppShell>
    </ProtectedRoute>
  );
}
