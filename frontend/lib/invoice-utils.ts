import { formatDateUK, localDateKey, localDateOffset } from './date-format';
import type { Invoice } from './types';

/** Past its due date and still awaiting payment. Drafts were never sent, so they never are. */
export function isInvoicePastDue(inv: Invoice): boolean {
  if (!inv.due_date || ['draft', 'paid', 'cancelled'].includes(inv.status)) return false;
  return inv.due_date.slice(0, 10) < localDateKey();
}

/** Red highlighting is for Overdue invoices only (sent, unpaid and past the due date). */
export function isInvoiceOverdue(inv: Invoice): boolean {
  return inv.status === 'overdue';
}

/** Issued to the client and still awaiting payment. */
export function isInvoiceOpen(inv: Invoice): boolean {
  return ['sent', 'unpaid', 'overdue', 'partial'].includes(inv.status);
}

export function canSendInvoiceReminder(inv: Invoice): boolean {
  return inv.status === 'overdue' || (isInvoiceOpen(inv) && isInvoicePastDue(inv));
}

export type InvoiceNextAction = 'send' | 'record_payment' | 'send_reminder' | 'paid' | 'view';

/** The step an invoice is waiting on, which the Actions column offers as its main button. */
export function nextInvoiceAction(inv: Invoice): InvoiceNextAction {
  if (inv.status === 'draft') return 'send';
  if (inv.status === 'paid') return 'paid';
  if (canSendInvoiceReminder(inv)) return 'send_reminder';
  if (isInvoiceOpen(inv)) return 'record_payment';
  return 'view';
}

/** "Due in 10 Days" / "2 Days Overdue" for open invoices; other statuses keep the date. */
export function formatDueCountdown(inv: Invoice): string {
  if (!inv.due_date) return '—';
  if (!isInvoiceOpen(inv)) return formatDueDate(inv.due_date);
  const due = new Date(`${inv.due_date.slice(0, 10)}T12:00:00`);
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const days = Math.round((due.getTime() - today.getTime()) / 86400000);
  if (days === 0) return isDueOnReceipt(inv) ? 'Due on Receipt' : 'Due Today';
  const count = `${Math.abs(days)} ${Math.abs(days) === 1 ? 'Day' : 'Days'}`;
  if (days >= 0) return `Due in ${count}`;
  return inv.status === 'overdue' ? `${count} Overdue` : `${count} Past Due`;
}

/** The date `days` after an invoice date, as YYYY-MM-DD. */
export function paymentTermDate(invoiceDate: string, days: number): string {
  return localDateOffset(days, new Date(`${invoiceDate.slice(0, 10)}T12:00:00`));
}

/** Keeps the generated "due within N days" sentence in the notes true to the chosen due date. */
export function syncPaymentTermsNote(notes: string, invoiceDate: string, dueDate: string): string {
  if (!invoiceDate || !dueDate) return notes;
  const days = Math.round(
    (new Date(`${dueDate.slice(0, 10)}T12:00:00`).getTime() - new Date(`${invoiceDate.slice(0, 10)}T12:00:00`).getTime()) /
      86400000
  );
  if (days < 0) return notes;
  const sentence =
    days === 0 ? 'Payment is due on receipt.' : `Payment is due within ${days} day${days === 1 ? '' : 's'} of the invoice date.`;
  return notes.replace(/Payment is due (within \d+ days? of the invoice date|on receipt)\./, sentence);
}

/** Due the same day it is dated: shown as "On Receipt" rather than a date. */
export function isDueOnReceipt(inv: { due_date?: string | null; invoice_date?: string | null }): boolean {
  return !!inv.due_date && !!inv.invoice_date && inv.due_date.slice(0, 10) === inv.invoice_date.slice(0, 10);
}

export function formatDueDate(due?: string | null): string {
  if (!due) return '—';
  return formatDateUK(due) || '—';
}

/** Download name for an invoice PDF: "Invoice-XSBH001.pdf" (the id only when it has no number). */
export function invoiceFilename(inv: Pick<Invoice, 'id' | 'invoice_number'>, prefix = 'Invoice'): string {
  const n = (inv.invoice_number ?? '').trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return `${prefix}-${n || inv.id}.pdf`;
}

/** The number to show for an invoice: the one typed in, else "#<id>". */
export function invoiceLabel(inv: Pick<Invoice, 'id' | 'invoice_number'>): string {
  const n = (inv.invoice_number ?? '').trim();
  return n || `#${inv.id}`;
}
