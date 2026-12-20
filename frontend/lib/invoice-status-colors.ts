/**
 * The invoice list's colour per status: a pastel tint for the whole row (or card), the
 * status badge (background + text, with a dot in the text colour) and the Amount due.
 * Light mode uses the agreed palette; dark mode gets a matching low tint.
 */
export type InvoiceStatusColors = {
  /** Row / card background. */
  row: string;
  /** Badge background and text. */
  badge: string;
  /** Amount due and the note under it. */
  amount: string;
  /** The badge's dot. */
  dot: string;
};

const PALETTE: Record<string, InvoiceStatusColors> = {
  paid: {
    row: 'bg-[#F3FBF5] dark:bg-emerald-950/25',
    badge: 'bg-[#DCFCE7] text-[#14532D] dark:bg-emerald-900/50 dark:text-emerald-200',
    amount: 'text-[#14532D] dark:text-emerald-300',
    dot: 'bg-[#14532D] dark:bg-emerald-300',
  },
  // A receipt that has been emailed: a fuller green than paid, so sent rows stand out.
  receipt_sent: {
    row: 'bg-[#D1FADF] dark:bg-emerald-900/45',
    badge: 'bg-[#15803D] text-white dark:bg-emerald-600 dark:text-white',
    amount: 'text-[#14532D] dark:text-emerald-300',
    dot: 'bg-white',
  },
  overdue: {
    row: 'bg-[#FFF5F5] dark:bg-red-950/25',
    badge: 'bg-[#FEE2E2] text-[#991B1B] dark:bg-red-900/50 dark:text-red-200',
    amount: 'text-[#991B1B] dark:text-red-300',
    dot: 'bg-[#991B1B] dark:bg-red-300',
  },
  sent: {
    row: 'bg-[#F4F8FF] dark:bg-blue-950/25',
    badge: 'bg-[#DBEAFE] text-[#1E3A8A] dark:bg-blue-900/50 dark:text-blue-200',
    amount: 'text-[#1E3A8A] dark:text-blue-300',
    dot: 'bg-[#1E3A8A] dark:bg-blue-300',
  },
  partial: {
    row: 'bg-[#FFFBF2] dark:bg-amber-950/25',
    badge: 'bg-[#FEF3C7] text-[#92400E] dark:bg-amber-900/50 dark:text-amber-200',
    amount: 'text-[#92400E] dark:text-amber-300',
    dot: 'bg-[#92400E] dark:bg-amber-300',
  },
  draft: {
    row: 'bg-[#F8F9FB] dark:bg-slate-900/40',
    badge: 'bg-[#E2E8F0] text-[#334155] dark:bg-slate-800 dark:text-slate-200',
    amount: 'text-[#334155] dark:text-slate-300',
    dot: 'bg-[#334155] dark:bg-slate-300',
  },
  cancelled: {
    row: 'bg-[#FBF7FF] dark:bg-purple-950/25',
    badge: 'bg-[#F3E8FF] text-[#6B21A8] dark:bg-purple-900/50 dark:text-purple-200',
    amount: 'text-[#6B21A8] dark:text-purple-300',
    dot: 'bg-[#6B21A8] dark:bg-purple-300',
  },
};

/** "Unpaid" (issued, nothing taken yet) reads as Sent. */
export function invoiceStatusColors(status: string): InvoiceStatusColors {
  return PALETTE[status === 'unpaid' ? 'sent' : status] ?? PALETTE.draft;
}

/** What the Invoices list shows: a paid invoice whose receipt has gone out reads "Receipt sent", as on Receipts. */
export function invoiceDisplayStatus(inv: { status: string; receipt_sent_at?: string | null }): string {
  return inv.status === 'paid' && inv.receipt_sent_at ? 'receipt_sent' : inv.status;
}
