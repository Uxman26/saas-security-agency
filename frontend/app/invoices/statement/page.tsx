'use client';

import { PoweredByControlOps } from '@/components/invoices/powered-by';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type StatementParams } from '@/lib/api';
import { SendDocumentDialog, type SendDocumentRequest } from '@/components/finance/send-document-dialog';
import { useAuth } from '@/contexts/auth-context';
import { canModule } from '@/lib/permissions';
import { downloadBlob } from '@/lib/download-blob';
import type { Client, InvoiceStatement, InvoiceStatementLine, Site } from '@/lib/types';
import { ArrowLeft, Download, Printer, Send } from 'lucide-react';
import { toast } from '@/lib/toast';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { formatMoney } from '@/lib/rota-shifts-utils';
import { formatDateUK, localDateKey } from '@/lib/date-format';
import { monthLabel } from '@/lib/invoice-month';
import { storageGet } from '@/lib/safe-storage';
import { stackTable } from '@/lib/stacked-table';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';
/** ControlOps brand orange — matches globals.css --primary (not invoice red). */
const BRAND_ORANGE = '#F45100';

function fmtDate(iso?: string | null) {
  if (!iso) return '—';
  return formatDateUK(iso) || '—';
}

function moneyParen(n: number) {
  if (n < 0) return `(${formatMoney(Math.abs(n))})`;
  return formatMoney(n);
}

/** One part per line, the way an address is printed (shown with whitespace-pre-line). */
function joinAddress(...parts: Array<string | null | undefined>) {
  return parts.map((p) => (p || '').trim()).filter(Boolean).join('\n');
}

/** 01 Dec 2026 — the statement period under the title. */
function fmtLong(iso?: string | null) {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return iso;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${String(d).padStart(2, '0')} ${months[m - 1]} ${y}`;
}

/** First line, then the rest of the address run together on a second line. */
function compactAddress(addr?: string | null) {
  const parts = (addr || '').split('\n').map((p) => p.trim()).filter(Boolean);
  return parts.length <= 2 ? parts.join('\n') : `${parts[0]}\n${parts.slice(1).join(', ')}`;
}

function joinWords(items: string[]) {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function Pill({ children, tone }: { children: React.ReactNode; tone: 'green' | 'amber' }) {
  const cls = tone === 'green' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-100 text-amber-800';
  return <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${cls}`}>{children}</span>;
}

function StatusCell({ ln }: { ln: InvoiceStatementLine }) {
  switch (ln.pay_status) {
    case 'paid':
      return <Pill tone="green">Paid</Pill>;
    case 'credited':
      return <Pill tone="green">Credited</Pill>;
    case 'part_paid':
      return (
        <div>
          <Pill tone="amber">Part paid</Pill>
          <p className="text-xs text-slate-500 mt-0.5">{formatMoney(ln.outstanding ?? 0)} due</p>
        </div>
      );
    case 'due':
      return <Pill tone="amber">Unpaid</Pill>;
    case 'overdue': {
      const days = ln.overdue_days ?? 0;
      return (
        <div className="text-xs text-red-700 leading-5">
          <p className="font-bold">OVERDUE</p>
          <p>
            {days} day{days === 1 ? '' : 's'}
          </p>
        </div>
      );
    }
    default:
      return <span className="text-slate-500">-</span>;
  }
}

export default function InvoiceStatementPage() {
  const { user } = useAuth();
  const canSend = !!user && canModule(user, 'invoices', 'send');
  const [sendRequest, setSendRequest] = useState<SendDocumentRequest | null>(null);
  const [clients, setClients] = useState<Client[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [clientId, setClientId] = useState('');
  const [siteId, setSiteId] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [statementType, setStatementType] = useState<'all' | 'outstanding'>('all');
  const [statement, setStatement] = useState<InvoiceStatement | null>(null);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [logoSrc, setLogoSrc] = useState<string | null>(null);

  useEffect(() => {
    api.clients.list().then(setClients).catch(() => setClients([]));
    api.sites.list().then(setSites).catch(() => setSites([]));
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    setDateFrom(localDateKey(start));
    setDateTo(localDateKey(now));
  }, []);

  useEffect(() => {
    const logoUrl = statement?.company?.logo_url;
    if (!logoUrl) {
      setLogoSrc(null);
      return;
    }
    let cancelled = false;
    let blobUrl: string | null = null;
    const token = typeof window !== 'undefined' ? storageGet('token')?.trim() : null;
    void fetch(`${API_URL}${logoUrl}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: 'no-store',
    })
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => {
        if (cancelled || !blob) return;
        blobUrl = URL.createObjectURL(blob);
        setLogoSrc(blobUrl);
      })
      .catch(() => setLogoSrc(null));
    return () => {
      cancelled = true;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [statement?.company?.logo_url]);

  const clientSites = useMemo(
    () => (clientId ? sites.filter((s) => String(s.client_id) === clientId) : sites),
    [sites, clientId]
  );

  const overdueTotal = statement?.summary.overdue_total ?? 0;
  const overdueCount = statement?.summary.overdue_count ?? 0;
  const unpaid = statement?.summary.unpaid_invoices ?? [];

  const generate = async () => {
    if ((!clientId && !siteId) || !dateFrom || !dateTo) {
      toast.error('Select a client or site, and a date range');
      return;
    }
    if (dateFrom > dateTo) {
      toast.error('From date cannot be after To date');
      return;
    }
    setLoading(true);
    try {
      const data = await api.invoices.statement({
        client_id: clientId ? parseInt(clientId, 10) : undefined,
        site_id: siteId ? parseInt(siteId, 10) : undefined,
        date_from: dateFrom,
        date_to: dateTo,
        statement_type: statementType,
      });
      setStatement(data);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to generate statement');
      setStatement(null);
    } finally {
      setLoading(false);
    }
  };

  /** The statement on screen, whatever the form has been changed to since. */
  const shownParams = (st: InvoiceStatement): StatementParams => ({
    client_id: st.client.id || undefined,
    site_id: st.site?.id,
    date_from: st.date_from,
    date_to: st.date_to,
    statement_type: st.statement_type === 'outstanding' ? 'outstanding' : 'all',
  });

  const downloadPdf = async () => {
    if (!statement) return;
    setDownloading(true);
    try {
      downloadBlob(await api.invoices.statementPdf(shownParams(statement)), statement.filename);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Download failed');
    } finally {
      setDownloading(false);
    }
  };

  /** "Save as PDF" in the print window takes its file name from the page title. */
  const printStatement = () => {
    if (!statement) return;
    const title = document.title;
    document.title = statement.filename.replace(/\.pdf$/, '');
    window.addEventListener('afterprint', () => { document.title = title; }, { once: true });
    window.print();
  };

  const openSend = () => {
    if (!statement) return;
    const params = shownParams(statement);
    const balance = formatMoney(statement.summary.closing_balance);
    const period = `${fmtLong(statement.date_from)} - ${fmtLong(statement.date_to)}`;
    setSendRequest({
      title: 'Send statement',
      description: [statement.client.name, statement.site?.name].filter(Boolean).join(' · '),
      verify: [
        ['', period],
        ['Outstanding balance', balance],
      ],
      email: statement.client.email,
      documentLabel: `the statement (${balance})`,
      sendLabel: 'Send statement',
      pdf: { load: () => api.invoices.statementPdf(params), filename: statement.filename },
      allowCc: true,
      cc: statement.client.default_cc ?? [],
      allowSubject: true,
      allowMessage: true,
      emailPreview: (message) => api.invoices.statementEmailPreview(params, message),
      send: (to, cc, message, _files, subject) => api.invoices.sendStatement(params, to, cc, message, subject),
    });
  };

  return (
    <ProtectedRoute>
      <AppShell>
        <style>{`
          @media print {
            body * { visibility: hidden !important; }
            #statement-print, #statement-print * { visibility: visible !important; }
            #statement-print {
              position: absolute;
              left: 0;
              top: 0;
              width: 100%;
            }
            .no-print { display: none !important; }
          }
        `}</style>
        <div className="min-h-screen bg-gradient-to-b from-background to-muted/30 print:bg-white">
          <div className="container mx-auto px-4 py-8 max-w-5xl print:py-0 print:px-0">
            <div className="no-print flex flex-wrap items-center justify-between gap-3 mb-6">
              <Button variant="ghost" size="sm" asChild>
                <Link href="/statements">
                  <ArrowLeft className="size-4 mr-1" /> Back
                </Link>
              </Button>
              {statement ? (
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={printStatement}>
                    <Printer className="size-4 mr-1" /> Print
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => void downloadPdf()} disabled={downloading}>
                    <Download className="size-4 mr-1" /> {downloading ? 'Downloading…' : 'Download PDF'}
                  </Button>
                  {canSend ? (
                    <Button size="sm" onClick={openSend}>
                      <Send className="size-4 mr-1" /> Send to client
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="no-print rounded-lg border bg-card p-4 mb-6 space-y-4">
              <h1 className="text-lg font-semibold">Statement of Account</h1>
              <p className="text-sm text-muted-foreground">Generate by client, by site, or both.</p>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="space-y-1">
                  <Label>Client (optional)</Label>
                  <SearchableSelect
                    value={clientId}
                    onChange={(v) => {
                      setClientId(v);
                      setStatement(null);
                    }}
                    options={clients.map((c) => ({ value: String(c.id), label: c.name }))}
                    placeholder="All clients"
                    searchPlaceholder="Search clients…"
                    noneOption={{ value: '', label: 'All clients' }}
                  />
                </div>
                <div className="space-y-1">
                  <Label>Site (optional)</Label>
                  <SearchableSelect
                    value={siteId}
                    onChange={(v) => {
                      setSiteId(v);
                      setStatement(null);
                    }}
                    options={clientSites.map((s) => ({ value: String(s.id), label: s.name }))}
                    placeholder="All sites"
                    searchPlaceholder="Search sites…"
                    noneOption={{ value: '', label: 'All sites' }}
                  />
                </div>
                <div className="space-y-1">
                  <Label>From</Label>
                  <Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label>To</Label>
                  <Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label>Type</Label>
                  <Select
                    value={statementType}
                    onValueChange={(v) => {
                      setStatementType(v as 'all' | 'outstanding');
                      setStatement(null);
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All</SelectItem>
                      <SelectItem value="outstanding">Outstanding</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <Button onClick={() => void generate()} disabled={loading || (!clientId && !siteId) || !dateFrom || !dateTo}>
                {loading ? 'Generating…' : 'Generate statement'}
              </Button>
            </div>

            {statement ? (
              <div
                id="statement-print"
                className="rounded-lg border bg-white text-slate-900 shadow-sm overflow-hidden [print-color-adjust:exact] [-webkit-print-color-adjust:exact]"
              >
                <div className="h-2 w-full shrink-0" style={{ backgroundColor: BRAND_ORANGE }} />
                <div className="p-6 sm:p-10 space-y-7">
                  {/* Header: company | title, period, site */}
                  <div className="flex flex-col gap-6 border-b border-slate-200 pb-6 sm:flex-row sm:justify-between sm:items-start">
                    <div className="flex min-w-0 max-w-md items-start gap-5">
                      {logoSrc ? (
                        <img src={logoSrc} alt="" className="h-16 w-20 shrink-0 object-contain object-left sm:h-20 sm:w-20" />
                      ) : null}
                      <div className="min-w-0 space-y-1.5 pt-1">
                        <p className="text-base font-bold uppercase tracking-wide text-slate-900">{statement.company.name}</p>
                        <p className="text-sm text-slate-500 whitespace-pre-line">
                          {compactAddress(statement.company.address) || '—'}
                        </p>
                      </div>
                    </div>
                    <div className="shrink-0 text-left sm:text-right">
                      <h2 className="text-3xl font-bold leading-tight text-slate-900">Statement of Account</h2>
                      <p className="mt-1.5 text-[15px] text-slate-500">
                        {fmtLong(statement.date_from)} - {fmtLong(statement.date_to)}
                      </p>
                      {statement.statement_type === 'outstanding' ? (
                        <p className="text-sm text-slate-500">Outstanding balances</p>
                      ) : null}
                      {statement.site ? (
                        <p className="text-sm text-slate-500">Site: {statement.site.name.toUpperCase()}</p>
                      ) : null}
                    </div>
                  </div>

                  {/* Bill to | Site | Account summary */}
                  <div className="grid gap-6 sm:grid-cols-[1fr_1fr_minmax(240px,300px)]">
                    <div className="space-y-1 min-w-0">
                      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Bill to</p>
                      <p className="text-lg font-bold uppercase text-slate-900 leading-snug">{statement.client.name}</p>
                      <p className="text-[15px] text-slate-500 whitespace-pre-line">
                        {joinAddress(statement.client.address, statement.client.town_city, statement.client.postcode)}
                      </p>
                      {statement.client.contact_name ? (
                        <p className="text-[15px] text-slate-500">Attn: {statement.client.contact_name}</p>
                      ) : null}
                    </div>
                    <div className="space-y-1 min-w-0">
                      {statement.site ? (
                        <>
                          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Site</p>
                          <p className="text-lg font-bold uppercase text-slate-900 leading-snug">{statement.site.name}</p>
                          <p className="text-[15px] text-slate-500 whitespace-pre-line">{statement.site.address || '—'}</p>
                        </>
                      ) : null}
                    </div>
                    <div className="text-[15px] space-y-1.5">
                      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 mb-2">
                        Account summary ({statement.currency || 'GBP'})
                      </p>
                      {(
                        [
                          ['Opening balance', statement.summary.opening_balance, false],
                          ['Invoiced', statement.summary.invoiced, false],
                          ['Payments received', statement.summary.paid, true],
                          ['Credit balance', statement.summary.credit_balance, false],
                          ['Refunded', statement.summary.refunded, false],
                        ] as const
                      ).map(([label, value, bold]) => (
                        <div key={label} className="flex justify-between gap-6">
                          <span className="text-slate-500">{label}</span>
                          <span className={bold ? 'font-bold text-slate-900' : 'text-slate-900'}>{formatMoney(value)}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Outstanding | Overdue cards */}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="rounded-lg border border-slate-200 bg-slate-100 px-5 py-4">
                      <p className="text-[15px] font-semibold text-slate-500">Outstanding balance</p>
                      <p className="text-4xl font-bold text-slate-900 mt-1">{formatMoney(statement.summary.closing_balance)}</p>
                      <p className="text-sm text-slate-500 mt-2">Closing balance on {fmtDate(statement.date_to)}</p>
                    </div>
                    {overdueTotal > 0 ? (
                      <div className="rounded-lg border border-red-200 bg-red-50 px-5 py-4 text-red-700">
                        <p className="text-[15px] font-semibold">Total overdue</p>
                        <p className="text-4xl font-bold mt-1">{formatMoney(overdueTotal)}</p>
                        <p className="text-sm mt-2">
                          {overdueCount} unpaid invoice{overdueCount === 1 ? '' : 's'}
                        </p>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-5 py-4 text-emerald-700">
                        <p className="text-[15px] font-semibold">Total overdue</p>
                        <p className="text-4xl font-bold mt-1">{formatMoney(0)}</p>
                        <p className="text-sm mt-2">Nothing overdue</p>
                      </div>
                    )}
                  </div>

                  {/* Activity */}
                  <div>
                    <div className="flex items-end justify-between gap-4 mb-3">
                      <h3 className="text-2xl font-bold text-slate-900">Account activity</h3>
                      <p className="text-sm text-slate-500">Payment status as at {fmtDate(statement.as_of || statement.date_to)}</p>
                    </div>
                    <div className="overflow-x-auto">
                      <table ref={stackTable} className="w-full text-sm">
                        <thead>
                          <tr className="text-left text-white" style={{ backgroundColor: BRAND_ORANGE }}>
                            <th className="px-3 py-3 font-semibold first:rounded-tl-md">Date</th>
                            <th className="px-3 py-3 font-semibold">Item / service period</th>
                            <th className="px-3 py-3 font-semibold">Due date</th>
                            <th className="px-3 py-3 font-semibold leading-tight">
                              Payment
                              <br />
                              made date
                            </th>
                            <th className="px-3 py-3 font-semibold">Status</th>
                            <th className="px-3 py-3 font-semibold text-right">Amount</th>
                            <th className="px-3 py-3 font-semibold text-right last:rounded-tr-md">Balance</th>
                          </tr>
                        </thead>
                        <tbody>
                          {statement.lines.map((ln, i) => {
                            const opening = ln.kind === 'opening';
                            const closing = ln.kind === 'closing';
                            const overdue = ln.kind === 'invoice' && ln.pay_status === 'overdue';
                            const money = ln.kind === 'payment' || ln.kind === 'credit';
                            const rowCls = closing
                              ? 'bg-[#FFF4ED] font-semibold border-t-2 border-[#F45100]'
                              : opening
                                ? 'bg-slate-100 font-semibold border-b border-slate-200'
                                : overdue
                                  ? 'bg-red-50 border-b border-red-100'
                                  : 'border-b border-slate-200';
                            return (
                              <tr key={`${ln.kind}-${ln.date}-${i}`} className={rowCls}>
                                <td
                                  className={`px-3 py-3.5 whitespace-nowrap ${opening || closing ? 'font-bold' : ''}`}
                                  style={overdue ? { boxShadow: 'inset 4px 0 0 #b91c1c' } : undefined}
                                >
                                  {fmtDate(ln.date)}
                                </td>
                                <td className="px-3 py-3.5">
                                  {ln.kind === 'invoice' ? (
                                    <>
                                      {ln.invoice_id ? (
                                        <Link
                                          href={`/invoices/${ln.invoice_id}/view`}
                                          className={`font-bold hover:underline ${overdue ? 'text-red-700' : 'text-slate-900'}`}
                                        >
                                          {ln.item}
                                        </Link>
                                      ) : (
                                        <span className={`font-bold ${overdue ? 'text-red-700' : ''}`}>{ln.item}</span>
                                      )}
                                      {ln.billing_month ? (
                                        <p className="text-xs text-slate-500 mt-0.5">For {monthLabel(ln.billing_month)}</p>
                                      ) : null}
                                      {ln.period_start && ln.period_end ? (
                                        <p className="text-xs text-slate-500 mt-0.5">
                                          {fmtDate(ln.period_start)} - {fmtDate(ln.period_end)}
                                        </p>
                                      ) : null}
                                    </>
                                  ) : (
                                    <span className={opening || closing ? 'font-bold' : ''}>{ln.item}</span>
                                  )}
                                </td>
                                <td
                                  className={`px-3 py-3.5 whitespace-nowrap ${overdue ? 'font-bold text-red-700' : 'text-slate-500'}`}
                                >
                                  {ln.kind === 'invoice' && ln.due_date ? fmtDate(ln.due_date) : '-'}
                                </td>
                                <td className="px-3 py-3.5 whitespace-nowrap">
                                  {ln.paid_date && !closing ? (
                                    <span className="font-bold text-emerald-700">{fmtDate(ln.paid_date)}</span>
                                  ) : (
                                    <span className="text-slate-500">-</span>
                                  )}
                                </td>
                                <td className="px-3 py-3.5 whitespace-nowrap">{closing ? null : <StatusCell ln={ln} />}</td>
                                <td
                                  className={`px-3 py-3.5 text-right whitespace-nowrap ${
                                    money
                                      ? 'text-emerald-700'
                                      : overdue
                                        ? 'font-bold text-red-700'
                                        : 'font-bold'
                                  }`}
                                >
                                  {money ? `(${formatMoney(Math.abs(ln.amount))})` : moneyParen(ln.amount)}
                                </td>
                                <td className={`px-3 py-3.5 text-right whitespace-nowrap ${opening || closing ? 'font-bold' : ''}`}>
                                  {formatMoney(ln.balance)}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {unpaid.length ? (
                    <div className="flex items-center justify-between gap-6 rounded-lg border border-red-200 bg-[#fff6f4] px-5 py-4 text-red-700">
                      <div>
                        <p className="font-semibold">Outstanding invoices</p>
                        <p className="text-sm mt-1">
                          {joinWords(unpaid.map((u) => u.number))} {unpaid.length === 1 ? 'remains' : 'remain'} unpaid on
                          the statement date.
                        </p>
                      </div>
                      <p className="text-3xl font-bold whitespace-nowrap">
                        {formatMoney(statement.summary.unpaid_total ?? 0)}
                      </p>
                    </div>
                  ) : null}

                  <div className="flex flex-wrap justify-between gap-2 border-t border-slate-200 pt-4 text-sm text-slate-500">
                    <span>{statement.company.name}</span>
                    <span>Statement date: {fmtDate(statement.date_to)}</span>
                  </div>
                </div>
                <PoweredByControlOps />
              </div>
            ) : null}
          </div>
        </div>
        <SendDocumentDialog request={sendRequest} onClose={() => setSendRequest(null)} />
      </AppShell>
    </ProtectedRoute>
  );
}
