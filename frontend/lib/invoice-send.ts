import type { SendDocumentRequest } from '@/components/finance/send-document-dialog';
import { api } from './api';
import { formatInvoiceMoney } from './invoice-currency';
import { invoiceFilename, invoiceLabel } from './invoice-utils';
import { formatDateUK } from './date-format';
import type { Invoice } from './types';

/**
 * The "send invoice" confirmation: the invoice PDF, the address it goes to and which
 * invoice it is, with Send / Cancel. `onDone` runs after it is sent (or marked sent).
 */
export function invoiceSendRequest(inv: Invoice, onDone: () => void): SendDocumentRequest {
  const label = `Invoice ${invoiceLabel(inv)}`;
  const isDraft = inv.status === 'draft';
  const money = formatInvoiceMoney(inv.total ?? 0, inv.currency || 'GBP');
  return {
    title: isDraft ? 'Send invoice' : 'Resend invoice',
    description: [label, money, inv.bill_to_name || inv.client_name].filter(Boolean).join(' · '),
    verify: [
      ['', label],
      ['Amount due', money],
      ...(inv.due_date ? ([['Due date', formatDateUK(inv.due_date)]] as [string, string][]) : []),
    ],
    email: inv.client_email,
    documentLabel: `${label} (${money})`,
    sendLabel: isDraft ? 'Send invoice' : 'Resend invoice',
    pdf: { load: () => api.invoices.pdf(inv.id), filename: invoiceFilename(inv) },
    allowCc: true,
    // CC addresses saved on the client / site, filled in ready to send.
    cc: inv.default_cc ?? [],
    allowSubject: true,
    allowMessage: true,
    allowFiles: true,
    emailPreview: (message, names) => api.invoices.emailPreview(inv.id, message, names),
    send: async (to, cc, message, files, subject) => {
      const res = await api.invoices.send(inv.id, to, cc, message, files, subject);
      onDone();
      return res;
    },
    // Sent by post or by hand: mark it sent without emailing anything.
    secondary: isDraft
      ? {
          label: 'Mark sent, no email',
          run: async () => {
            await api.invoices.updateStatus(inv.id, 'sent', false);
            onDone();
            return { message: `${label} marked as sent` };
          },
        }
      : undefined,
  };
}

/**
 * The "send receipt" dialog, addressed to whoever the invoice itself was last emailed to
 * (To and CC), falling back to the client's address and saved CCs if it never was.
 * `onDone` runs after it is sent.
 */
export function receiptSendRequest(
  inv: Invoice | undefined,
  invoiceId: number,
  onDone?: () => void
): SendDocumentRequest {
  const sentCc = inv?.last_sent_cc ?? [];
  return {
    title: `Receipt for invoice ${inv ? invoiceLabel(inv) : `#${invoiceId}`}`,
    description: 'Check the receipt, then email it to the customer as a PDF, download it or print it.',
    email: inv?.last_sent_to || inv?.client_email,
    allowCc: true,
    cc: inv?.last_sent_to ? sentCc : (inv?.default_cc ?? []),
    send: async (to, cc) => {
      const res = await api.invoices.sendReceipt(invoiceId, to, cc);
      onDone?.();
      return res;
    },
    pdf: {
      load: () => api.invoices.receiptPdf(invoiceId),
      filename: inv ? invoiceFilename(inv, 'Receipt') : `Receipt-${invoiceId}.pdf`,
    },
  };
}
