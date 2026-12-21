import type { Invoice } from '@/lib/types';
import { formatDateUK, localDateKey } from '@/lib/date-format';
import { formatInvoiceMoney, invoiceCurrencyCode } from '@/lib/invoice-currency';
import { invoiceLabel, isInvoiceOpen } from '@/lib/invoice-utils';

/** One client's unpaid (sent, part-paid or overdue) invoices, as drawn in the image. */
export interface ClientInvoiceGroup {
  key: string;
  name: string;
  invoices: Invoice[];
}

export function invoiceBalance(inv: Invoice): number {
  const raw = inv.balance_due ?? Math.max(0, inv.total - (inv.amount_paid ?? 0) - (inv.credit_applied ?? 0));
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

/** Days past the due date (negative while not yet due), counted in local days. */
function daysPastDue(inv: Invoice): number | null {
  if (!inv.due_date) return null;
  const due = new Date(`${inv.due_date.slice(0, 10)}T12:00:00`);
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  return Math.round((today.getTime() - due.getTime()) / 86400000);
}

/** The open invoices in `rows`, grouped by customer, oldest invoice first in each group. */
export function groupOpenInvoicesByClient(
  rows: Invoice[],
  customerLabel: (inv: Invoice) => string | undefined | null
): ClientInvoiceGroup[] {
  const map = new Map<string, ClientInvoiceGroup>();
  for (const inv of rows) {
    if (!isInvoiceOpen(inv) || invoiceBalance(inv) <= 0) continue;
    const name = (customerLabel(inv) || '').trim() || 'Unknown customer';
    const key = inv.client_id != null ? `c${inv.client_id}` : `n${name.toLowerCase()}`;
    const g = map.get(key) ?? { key, name, invoices: [] };
    g.invoices.push(inv);
    map.set(key, g);
  }
  const day = (inv: Invoice) => (inv.invoice_date || inv.created_at || '').slice(0, 10);
  const groups = [...map.values()];
  for (const g of groups) g.invoices.sort((a, b) => day(a).localeCompare(day(b)) || a.id - b.id);
  return groups.sort((a, b) => a.name.localeCompare(b.name));
}

/** "£1,200.00" or "£1,200.00 + €300.00" when a client is billed in several currencies. */
export function sumByCurrency(invoices: Invoice[], value: (inv: Invoice) => number): string {
  const totals = new Map<string, number>();
  for (const inv of invoices) {
    const code = invoiceCurrencyCode(inv.currency);
    totals.set(code, (totals.get(code) ?? 0) + value(inv));
  }
  if (totals.size === 0) return formatInvoiceMoney(0, 'GBP');
  return [...totals.entries()].map(([code, n]) => formatInvoiceMoney(n, code)).join(' + ');
}

const INK = '#0F172A';
const MUTED = '#64748B';
const LINE = '#E2E8F0';
const PANEL = '#F8FAFC';
const BRAND = '#F45100';
const DANGER = '#DC2626';
const ROW_RED = '#FEF2F2';
const FONT = "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function fit(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
}

/** Draw one client's open invoices as a PNG. logoSrc must already be loadable (blob: or data: URL). */
export async function renderClientInvoicesImage(
  group: ClientInvoiceGroup,
  opts: { companyName?: string | null; logoSrc?: string | null }
): Promise<Blob> {
  const W = 1000;
  const PAD = 40;
  const ROW_H = 46;
  const logo = opts.logoSrc ? await loadImage(opts.logoSrc) : null;
  const allOverdue = group.invoices.every((i) => (daysPastDue(i) ?? 0) > 0);
  const overdue = group.invoices.filter((i) => (daysPastDue(i) ?? 0) > 0);

  const headerH = 135 + (logo ? 70 : 0);
  const tableTop = headerH + 15;
  const tableH = 40 + ROW_H * group.invoices.length;
  const summaryH = overdue.length && !allOverdue ? 110 : 80;
  const H = tableTop + tableH + 24 + summaryH + 56;

  const scale = 2;
  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Your browser cannot create images.');
  ctx.scale(scale, scale);
  ctx.textBaseline = 'middle';

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = BRAND;
  ctx.fillRect(0, 0, W, 6);

  // ── Header: logo, sender, title, client ──
  let y = 30;
  if (logo) {
    const ratio = logo.width / logo.height || 1;
    const w = Math.min(220, ratio * 56);
    ctx.drawImage(logo, PAD, y, w, w / ratio);
    y += 70;
  }
  ctx.textAlign = 'left';
  ctx.fillStyle = MUTED;
  ctx.font = `600 15px ${FONT}`;
  ctx.fillText(fit(ctx, (opts.companyName || '').trim(), W / 2), PAD, y + 10);
  ctx.fillStyle = INK;
  ctx.font = `800 28px ${FONT}`;
  ctx.fillText(allOverdue ? 'Overdue invoices' : 'Outstanding invoices', PAD, y + 48);
  ctx.font = `700 20px ${FONT}`;
  ctx.fillStyle = BRAND;
  ctx.fillText(fit(ctx, group.name, W - PAD * 2 - 260), PAD, y + 88);

  ctx.textAlign = 'right';
  ctx.fillStyle = MUTED;
  ctx.font = `500 14px ${FONT}`;
  ctx.fillText(`As of ${formatDateUK(localDateKey())}`, W - PAD, y + 10);
  ctx.fillText(
    `${group.invoices.length} invoice${group.invoices.length === 1 ? '' : 's'}`,
    W - PAD,
    y + 32
  );

  // ── Table ──
  const cols: { label: string; x: number; align: CanvasTextAlign; w: number }[] = [
    { label: 'INVOICE', x: PAD + 12, align: 'left', w: 170 },
    { label: 'DATE', x: PAD + 200, align: 'left', w: 110 },
    { label: 'DUE DATE', x: PAD + 320, align: 'left', w: 110 },
    { label: 'STATUS', x: PAD + 440, align: 'left', w: 170 },
    { label: 'TOTAL', x: W - PAD - 170, align: 'right', w: 130 },
    { label: 'AMOUNT DUE', x: W - PAD - 12, align: 'right', w: 150 },
  ];
  y = tableTop;
  ctx.fillStyle = PANEL;
  ctx.fillRect(PAD, y, W - PAD * 2, 40);
  ctx.fillStyle = INK;
  ctx.font = `700 12px ${FONT}`;
  for (const c of cols) {
    ctx.textAlign = c.align;
    ctx.fillText(c.label, c.x, y + 20);
  }
  ctx.fillRect(PAD, y + 39, W - PAD * 2, 2);
  y += 40;

  for (const inv of group.invoices) {
    const days = daysPastDue(inv);
    const late = days != null && days > 0;
    if (late) {
      ctx.fillStyle = ROW_RED;
      ctx.fillRect(PAD, y, W - PAD * 2, ROW_H);
    }
    ctx.fillStyle = LINE;
    ctx.fillRect(PAD, y + ROW_H - 1, W - PAD * 2, 1);
    const mid = y + ROW_H / 2;
    const status =
      days == null
        ? 'Unpaid'
        : days > 0
          ? `${days} day${days === 1 ? '' : 's'} overdue`
          : days === 0
            ? 'Due today'
            : `Due in ${-days} day${days === -1 ? '' : 's'}`;
    const cells = [
      invoiceLabel(inv),
      formatDateUK((inv.invoice_date || inv.created_at || '').slice(0, 10)),
      inv.due_date ? formatDateUK(inv.due_date.slice(0, 10)) : '—',
      status,
      formatInvoiceMoney(inv.total, inv.currency),
      formatInvoiceMoney(invoiceBalance(inv), inv.currency),
    ];
    cells.forEach((text, i) => {
      const c = cols[i];
      ctx.textAlign = c.align;
      ctx.font = `${i === 0 || i === 5 ? 700 : 500} 15px ${FONT}`;
      ctx.fillStyle = (i === 3 || i === 5) && late ? DANGER : INK;
      ctx.fillText(fit(ctx, text, c.w), c.x, mid);
    });
    y += ROW_H;
  }

  // ── Summary ──
  y += 24;
  const boxW = 380;
  const boxX = W - PAD - boxW;
  ctx.fillStyle = PANEL;
  ctx.strokeStyle = LINE;
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(boxX, y, boxW, summaryH, 10);
  else ctx.rect(boxX, y, boxW, summaryH);
  ctx.fill();
  ctx.stroke();
  const line = (label: string, value: string, yy: number, color: string, size: number) => {
    ctx.font = `600 14px ${FONT}`;
    ctx.fillStyle = MUTED;
    ctx.textAlign = 'left';
    ctx.fillText(label, boxX + 18, yy);
    ctx.font = `800 ${size}px ${FONT}`;
    ctx.fillStyle = color;
    ctx.textAlign = 'right';
    ctx.fillText(fit(ctx, value, boxW - 170), boxX + boxW - 18, yy);
  };
  const totalDue = sumByCurrency(group.invoices, invoiceBalance);
  if (overdue.length && !allOverdue) {
    line('Total outstanding', totalDue, y + 34, INK, 20);
    line('Of which overdue', sumByCurrency(overdue, invoiceBalance), y + 76, DANGER, 20);
  } else {
    line(allOverdue ? 'Total overdue' : 'Total outstanding', totalDue, y + summaryH / 2, allOverdue ? DANGER : INK, 24);
  }

  // ── Footer ──
  ctx.textAlign = 'center';
  ctx.fillStyle = MUTED;
  ctx.font = `500 12px ${FONT}`;
  ctx.fillText('Generated by ControlOps', W / 2, H - 24);

  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not create the image.'))), 'image/png')
  );
}

export function clientImageFilename(group: ClientInvoiceGroup): string {
  const safe = group.name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'client';
  return `Invoices-${safe}-${localDateKey()}.png`;
}
