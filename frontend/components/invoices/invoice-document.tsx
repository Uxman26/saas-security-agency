"use client";

import { Fragment, useEffect, useState } from "react";
import Link from "next/link";
import { Globe, Mail, MapPin, Pencil, Phone } from "lucide-react";
import type { Invoice } from "@/lib/types";
import { formatDateUK } from "@/lib/date-format";
import { hasInvoiceAccountDetails } from "@/lib/invoice-account";
import { groupInvoiceLines } from "@/lib/invoice-lines";
import { storageGet } from "@/lib/safe-storage";
import { monthLabel } from "@/lib/invoice-month";
import { invoiceLabel } from "@/lib/invoice-utils";
import {
  formatInvoiceMoney,
  invoiceCurrencyCode,
} from "@/lib/invoice-currency";
import { stackTable } from "@/lib/stacked-table";
import { PoweredByControlOps } from "@/components/invoices/powered-by";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const ACCENT = "#D7141A";
/** Brand orange: bar under INVOICE, line-table header, payment-details bar. */
const BRAND = "#F45100";
const DARK = "#1F1F1F";
const SOFT = "#FDECEC";
const PANEL = "#F4F4F5";

const DEFAULT_HEADERS = {
  date: "Date",
  description: "Description",
  shift_timing: "Timings",
  operatives: "Operatives",
  hours: "Hours",
  rate: "Rate",
  amount: "Amount",
};

/** "07 September 2026". Date-only values are read as calendar days, so no timezone shift. */
function fmtLongDate(value?: string | null) {
  if (!value) return "—";
  const iso = value.slice(0, 10);
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return formatDateUK(value) || "—";
  return d.toLocaleDateString("en-GB", {
    timeZone: "UTC",
    day: "2-digit",
    month: "long",
    year: "numeric",
  });
}

function fmtHours(n: number) {
  return Number(n.toFixed(2)).toString();
}

const DEFAULT_DESCRIPTION = "security services";

const STATUS_STYLES: Record<string, string> = {
  draft:
    "bg-muted text-muted-foreground print:bg-slate-200 print:text-slate-700",
  sent: "bg-blue-100 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300 print:bg-blue-100 print:text-blue-800",
  paid: "bg-green-100 text-green-800 dark:bg-green-950/40 dark:text-green-300 print:bg-green-100 print:text-green-800",
  partial:
    "bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 print:bg-amber-100 print:text-amber-800",
  unpaid:
    "bg-orange-100 text-orange-800 dark:bg-orange-950/40 dark:text-orange-300 print:bg-orange-100 print:text-orange-800",
  overdue:
    "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300 print:bg-red-100 print:text-red-800",
  cancelled:
    "bg-muted text-muted-foreground print:bg-gray-100 print:text-gray-600",
};

type Props = {
  invoice: Invoice;
  printId?: string;
  editableHeaders?: boolean;
  onHeadersChange?: (headers: typeof DEFAULT_HEADERS) => void;
  /** On-screen link under "Bill to" to edit the client or site billed (never printed). */
  editBillTo?: { href: string; label: string } | null;
};

export function InvoiceDocument({
  invoice,
  printId = "invoice-print",
  editableHeaders,
  onHeadersChange,
  editBillTo,
}: Props) {
  const [logoSrc, setLogoSrc] = useState<string | null>(null);
  const [headers, setHeaders] = useState({
    ...DEFAULT_HEADERS,
    ...(invoice.column_headers || {}),
  });
  // Registered company name / billing address when the server worked them out.
  const billAddress =
    invoice.bill_to_address != null
      ? invoice.bill_to_address.trim()
      : [invoice.client_address, invoice.client_town, invoice.client_postcode]
          .map((v) => (v ?? "").trim())
          .filter(Boolean)
          .join("\n");
  const billName =
    invoice.bill_to_name?.trim() ||
    invoice.client_name ||
    `Client #${invoice.client_id}`;

  useEffect(() => {
    setHeaders({ ...DEFAULT_HEADERS, ...(invoice.column_headers || {}) });
  }, [invoice.column_headers]);

  useEffect(() => {
    if (!invoice.company_logo_url) {
      setLogoSrc(null);
      return;
    }
    let cancelled = false;
    let blobUrl: string | null = null;
    const token =
      typeof window !== "undefined" ? storageGet("token")?.trim() : null;
    void fetch(`${API_URL}${invoice.company_logo_url}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: "no-store",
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
  }, [invoice.company_logo_url]);

  const currency = invoiceCurrencyCode(invoice.currency);
  const fmtMoney = (n: number) => formatInvoiceMoney(n, currency);
  const dayRows = groupInvoiceLines(invoice.lines ?? []);
  const showAccountFooter = hasInvoiceAccountDetails(invoice);
  const paid = invoice.amount_paid ?? 0;
  const credited = invoice.credit_applied ?? 0;
  const balance =
    invoice.balance_due ?? Math.max(0, invoice.total - paid - credited);
  const amountDue = paid > 0 || credited > 0 ? balance : invoice.total;
  const statusStyle =
    STATUS_STYLES[invoice.status] ||
    "bg-muted text-muted-foreground print:bg-slate-200 print:text-slate-700";
  // A date nobody entered (the API falls back to the created date) is not printed.
  const invoiceDate = invoice.invoice_date_blank
    ? null
    : invoice.invoice_date || null;
  // Site names only say something when the bill covers more than one site.
  const allSites = [...new Set(dayRows.flatMap((r) => r.siteNames))];
  const multiSite = allSites.length > 1;

  // Only fields that were filled in: a blank field leaves its label out too.
  const meta: { label: string; value: string }[] = [
    { label: "Invoice Number", value: invoiceLabel(invoice) },
  ];
  if (invoiceDate)
    meta.push({ label: "Invoice Date", value: fmtLongDate(invoiceDate) });
  if (invoice.billing_month_set)
    meta.push({
      label: "Invoice Month",
      value: monthLabel(invoice.billing_month),
    });
  // The billing period, short dates to fit the box; one day shows once. A period the
  // server filled in because none was typed stays off.
  if ((invoice.period_start || invoice.period_end) && !invoice.period_auto) {
    const ps = formatDateUK(invoice.period_start || invoice.period_end || "");
    const pe = formatDateUK(invoice.period_end || invoice.period_start || "");
    if (ps)
      meta.push({ label: "Period", value: ps === pe ? ps : `${ps} – ${pe}` });
  }
  if (invoice.due_date) {
    meta.push({
      label: "Payment Due",
      value:
        invoice.due_date.slice(0, 10) === (invoiceDate || "").slice(0, 10)
          ? "On Receipt"
          : fmtLongDate(invoice.due_date),
    });
  }
  if (invoice.po_number?.trim())
    meta.push({ label: "Purchase Order", value: invoice.po_number.trim() });
  // Every line on one site: name it once here, unless the bill is addressed to that site.
  if (
    allSites.length === 1 &&
    allSites[0].trim().toLowerCase() !== billName.trim().toLowerCase()
  ) {
    meta.push({ label: "Site", value: allSites[0] });
  }
  const showVat =
    (invoice.tax_amount ?? 0) !== 0 || (invoice.tax_rate ?? 0) !== 0;
  const iban = (invoice.iban ?? "").trim();
  const swift = (invoice.swift_code ?? "").trim();

  // A column no line fills in (no start/end times, no operatives given) is left out
  // instead of showing a column of dashes.
  const showTiming = dayRows.some((r) => r.timings.length > 0);
  const showOperatives = dayRows.some((r) => (r.operatives ?? 0) > 0);
  const showHours = dayRows.some((r) => r.hours > 0);
  const showRate = dayRows.some((r) => !!r.rate);
  // Date and Description are separate columns: each shows only when some line fills it in.
  const rowText = (row: (typeof dayRows)[number]) => {
    const desc =
      row.description &&
      row.description.trim().toLowerCase() !== DEFAULT_DESCRIPTION
        ? row.description.trim()
        : "";
    const service = row.serviceDetail.trim();
    const serviceShown =
      service &&
      ![desc, ...row.siteNames].some(
        (v) => v.trim().toLowerCase() === service.toLowerCase(),
      )
        ? service
        : "";
    const detail = [
      serviceShown,
      row.staffNames.join(", "),
      multiSite ? row.siteNames.join(", ") : "",
    ].filter(Boolean);
    return { desc, detail };
  };
  const showDate = dayRows.some((r) => !!r.shiftDate);
  // Descriptions are not a column: each row's description sits in a panel under its figures,
  // so long text has the full width and never pushes Amount off the side.
  const columns = (
    [
      ["date", headers.date, "text-left"],
      ["operatives", headers.operatives, "text-center"],
      ["shift_timing", headers.shift_timing, "text-center"],
      ["hours", headers.hours, "text-center"],
      ["rate", headers.rate, "text-center"],
      ["amount", headers.amount, "text-right"],
    ] as const
  ).filter(
    ([key]) =>
      (key !== "date" || showDate) &&
      (key !== "shift_timing" || showTiming) &&
      (key !== "operatives" || showOperatives) &&
      (key !== "hours" || showHours) &&
      (key !== "rate" || showRate),
  );

  const hasNotes = !!(invoice.notes?.trim() || invoice.rota_review?.trim());

  return (
    <div
      id={printId}
      className="mx-auto max-w-4xl overflow-hidden rounded-lg border bg-white text-slate-900 shadow-sm print:max-w-none print:rounded-none print:border-0 print:shadow-none [print-color-adjust:exact] [-webkit-print-color-adjust:exact]"
    >
      {/* Header: logo and company details, a divider, then the word INVOICE. */}
      <div className="flex flex-col gap-6 px-4 pb-6 pt-8 sm:flex-row sm:items-stretch sm:justify-between sm:px-10">
        <div className="flex min-w-0 items-start gap-5">
          {logoSrc ? (
            <img
              src={logoSrc}
              alt=""
              className="h-24 w-28 shrink-0 object-contain object-left"
            />
          ) : null}
          <div className="min-w-0 space-y-1.5">
            <h2
              className="text-xl font-extrabold uppercase tracking-tight"
              style={{ color: DARK }}
            >
              {invoice.company_name ?? "Company"}
            </h2>
            {invoice.company_address ? (
              <p className="flex items-start gap-2 text-sm text-slate-600">
                <MapPin
                  className="mt-0.5 size-3.5 shrink-0"
                  style={{ color: DARK }}
                />
                <span className="whitespace-pre-line">
                  {invoice.company_address}
                </span>
              </p>
            ) : null}
            {invoice.company_phone ? (
              <p className="flex items-center gap-2 text-sm text-slate-600">
                <Phone className="size-3.5 shrink-0" style={{ color: DARK }} />
                {invoice.company_phone}
              </p>
            ) : null}
            {invoice.company_email ? (
              <p className="flex items-center gap-2 text-sm text-slate-600">
                <Mail className="size-3.5 shrink-0" style={{ color: DARK }} />
                {invoice.company_email}
              </p>
            ) : null}
            {invoice.company_website ? (
              <p className="flex items-center gap-2 text-sm text-slate-600">
                <Globe className="size-3.5 shrink-0" style={{ color: DARK }} />
                {invoice.company_website}
              </p>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-start gap-6 sm:border-l sm:border-slate-200 sm:pl-8">
          <div>
            <p
              className="text-4xl font-black tracking-tight sm:text-5xl"
              style={{ color: DARK }}
            >
              INVOICE
            </p>
            <div
              className="mt-2 h-1.5 w-3/4 rounded-full"
              style={{ backgroundColor: BRAND }}
            />
            <span
              className={`mt-3 inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold uppercase tracking-wide print:hidden ${statusStyle}`}
            >
              {invoice.status}
            </span>
          </div>
        </div>
      </div>

      {/* Bill to and the invoice facts. */}
      <div className="grid grid-cols-1 gap-5 px-4 pb-8 sm:grid-cols-2 sm:px-10">
        <div className="min-w-0 rounded-xl p-4 sm:p-5" style={{ backgroundColor: PANEL }}>
          <p
            className="mb-2 text-xs font-bold uppercase tracking-wider"
            style={{ color: ACCENT }}
          >
            Bill to
          </p>
          <p
            className="text-base font-extrabold uppercase"
            style={{ color: DARK }}
          >
            {billName}
          </p>
          {billAddress ? (
            <p className="mt-1 whitespace-pre-line text-sm text-slate-600">
              {billAddress}
            </p>
          ) : null}
          {invoice.client_contact_person ? (
            <p className="mt-1 text-sm text-slate-600">
              {invoice.client_contact_person}
            </p>
          ) : null}
          {invoice.client_phone || invoice.client_email ? (
            <div className="mt-5 space-y-1.5">
              {invoice.client_phone ? (
                <p className="flex items-center gap-2.5 text-sm text-slate-700 [overflow-wrap:anywhere]">
                  <Phone
                    className="size-3.5 shrink-0"
                    style={{ color: DARK }}
                  />
                  {invoice.client_phone}
                </p>
              ) : null}
              {invoice.client_email ? (
                <p className="flex items-center gap-2.5 text-sm text-slate-700 [overflow-wrap:anywhere]">
                  <Mail className="size-3.5 shrink-0" style={{ color: DARK }} />
                  {invoice.client_email}
                </p>
              ) : null}
            </div>
          ) : null}
          {editBillTo ? (
            <Link
              href={editBillTo.href}
              className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline print:hidden"
            >
              <Pencil className="size-3.5" /> {editBillTo.label}
            </Link>
          ) : null}
        </div>

        <div className="min-w-0 rounded-xl border border-slate-200 p-4 sm:p-5">
          <dl>
            {meta.map((m) => (
              <div
                key={m.label}
                className="flex items-baseline justify-between gap-4 border-b border-slate-200 py-2"
              >
                <dt className="text-sm font-semibold text-slate-800">
                  {m.label}:
                </dt>
                <dd className="text-right text-sm text-slate-700">
                  {m.value || " "}
                </dd>
              </div>
            ))}
          </dl>
          <div
            className="mt-4 flex items-center justify-between gap-4 rounded-lg px-3 py-3"
            style={{ backgroundColor: SOFT }}
          >
            <span className="text-sm font-bold" style={{ color: ACCENT }}>
              {paid > 0 || credited > 0
                ? `Balance Due (${currency}):`
                : `Amount Due (${currency}):`}
            </span>
            <span
              className="text-2xl font-extrabold tabular-nums"
              style={{ color: DARK }}
            >
              {fmtMoney(amountDue)}
            </span>
          </div>
        </div>
      </div>

      {/* Lines: one row per kind of shift per day. */}
      <div className="px-4 sm:px-10">
        <div className="overflow-x-auto rounded-t-lg">
          <table ref={stackTable} className="w-full border-collapse text-sm">
            <thead>
              <tr style={{ backgroundColor: BRAND }}>
                {columns.map(([key, label, align]) => (
                  <th
                    key={key}
                    data-label={label?.trim() || DEFAULT_HEADERS[key]}
                    className={`px-4 py-3 text-xs font-bold uppercase tracking-wider text-white ${align}`}
                  >
                    {editableHeaders && onHeadersChange ? (
                      <input
                        className={`w-full bg-transparent uppercase outline-none placeholder:text-white/70 ${align}`}
                        // The table sizes columns from text, not inputs: reserve room for the
                        // title (uppercase + wide tracking) so "Operatives" is never cut off.
                        style={{
                          minWidth: `${Math.max((label?.trim() || DEFAULT_HEADERS[key]).length, 4) * 1.3 + 0.5}ch`,
                        }}
                        value={label}
                        placeholder={DEFAULT_HEADERS[key]}
                        onChange={(e) =>
                          setHeaders({ ...headers, [key]: e.target.value })
                        }
                        onBlur={(e) =>
                          onHeadersChange({ ...headers, [key]: e.target.value })
                        }
                      />
                    ) : (
                      // A title cleared to blank prints the standard one, as the PDF does.
                      label?.trim() || DEFAULT_HEADERS[key]
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {dayRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={columns.length}
                    className="border-b border-slate-200 p-6 text-center text-slate-500"
                  >
                    No line items
                  </td>
                </tr>
              ) : (
                dayRows.map((row) => {
                  const { desc, detail } = rowText(row);
                  const timingLabel = row.timings.join(", ");
                  const hasText = !!desc || detail.length > 0;
                  return (
                    <Fragment key={row.key}>
                      <tr
                        className={
                          hasText
                            ? "[&>td]:pb-1"
                            : "border-b border-slate-200"
                        }
                      >
                        {showDate ? (
                          <td className="whitespace-nowrap px-4 py-3.5 text-slate-800">
                            {row.shiftDate ? fmtLongDate(row.shiftDate) : ""}
                          </td>
                        ) : null}
                        {showOperatives ? (
                          <td className="px-4 py-3.5 text-center tabular-nums text-slate-800">
                            {row.operatives != null && row.operatives > 0
                              ? row.operatives
                              : ""}
                          </td>
                        ) : null}
                        {showTiming ? (
                          <td className="px-4 py-3.5 text-center tabular-nums whitespace-nowrap text-slate-800">
                            {timingLabel}
                          </td>
                        ) : null}
                        {showHours ? (
                          <td className="px-4 py-3.5 text-center tabular-nums text-slate-800">
                            {row.hours > 0 ? fmtHours(row.hours) : ""}
                          </td>
                        ) : null}
                        {showRate ? (
                          <td className="px-4 py-3.5 text-center tabular-nums text-slate-800">
                            {row.rate ? fmtMoney(row.rate) : ""}
                          </td>
                        ) : null}
                        <td className="px-4 py-3.5 text-right tabular-nums text-slate-800">
                          {fmtMoney(row.amount)}
                        </td>
                      </tr>
                      {hasText ? (
                        <tr className="border-b border-slate-200">
                          {/* A slim bar under the figures: "Description" in bold, a divider,
                              then the text in normal weight, details (service, staff, site) in
                              grey after it; it wraps only when long. */}
                          <td colSpan={columns.length} className="px-2 pb-3 pt-0">
                            <div
                              className="flex items-start gap-3 rounded-md px-3 py-1.5 text-[13px] leading-snug"
                              style={{ backgroundColor: PANEL }}
                            >
                              <span className="shrink-0 font-semibold" style={{ color: BRAND }}>
                                {headers.description?.trim() || DEFAULT_HEADERS.description}
                              </span>
                              <span className="w-px shrink-0 self-stretch bg-slate-300" aria-hidden />
                              <span className="min-w-0 flex-1 font-normal text-slate-700 [overflow-wrap:anywhere]">
                                {desc ? <span className="whitespace-pre-line">{desc}</span> : null}
                                {detail.length ? (
                                  <span className="text-xs text-slate-500">
                                    {desc ? " · " : ""}
                                    {detail.join(" · ")}
                                  </span>
                                ) : null}
                              </span>
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Notes (only when there are some) and the totals panel. */}
      <div className="grid grid-cols-1 gap-5 px-4 py-6 sm:grid-cols-2 sm:px-10">
        {hasNotes ? (
          <div className="rounded-xl p-4" style={{ backgroundColor: PANEL }}>
            {invoice.notes?.trim() ? (
              <>
                <p
                  className="mb-2 text-xs font-bold uppercase tracking-wider"
                  style={{ color: ACCENT }}
                >
                  Notes
                </p>
                <p className="whitespace-pre-line text-sm text-slate-700">
                  {invoice.notes}
                </p>
              </>
            ) : null}
            {invoice.rota_review?.trim() ? (
              <div
                className={
                  invoice.notes?.trim()
                    ? "mt-3 border-t border-slate-200 pt-3"
                    : ""
                }
              >
                <p className="mb-1 text-xs font-bold uppercase tracking-wider text-slate-500">
                  Rota Review
                </p>
                <p className="whitespace-pre-line text-sm text-slate-600">
                  {invoice.rota_review}
                </p>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="hidden sm:block" />
        )}

        <div
          className="w-full rounded-xl p-4 text-sm sm:justify-self-end sm:max-w-sm"
          style={{ backgroundColor: PANEL }}
        >
          <div className="flex justify-between py-1.5">
            <span className="text-slate-700">Subtotal:</span>
            <span className="font-bold tabular-nums">
              {fmtMoney(invoice.subtotal)}
            </span>
          </div>
          {showVat ? (
            <div className="flex justify-between py-1.5">
              <span className="text-slate-700">VAT {invoice.tax_rate}%:</span>
              <span className="font-bold tabular-nums">
                {fmtMoney(invoice.tax_amount)}
              </span>
            </div>
          ) : null}
          <div className="border-b border-slate-200 pb-1.5" />
          <div
            className="mt-3 flex items-center justify-between rounded-lg px-3 py-3"
            style={{ backgroundColor: SOFT }}
          >
            <span className="font-bold" style={{ color: ACCENT }}>
              TOTAL DUE ({currency}):
            </span>
            <span
              className="text-2xl font-extrabold tabular-nums"
              style={{ color: DARK }}
            >
              {fmtMoney(invoice.total)}
            </span>
          </div>
          {paid > 0 || credited > 0 ? (
            <div className="mt-2 space-y-1">
              {paid > 0 ? (
                <div className="flex justify-between text-green-700">
                  <span>Amount paid</span>
                  <span className="tabular-nums">{fmtMoney(paid)}</span>
                </div>
              ) : null}
              {credited > 0 ? (
                <div className="flex justify-between text-sky-700">
                  <span>Credits applied</span>
                  <span className="tabular-nums">{fmtMoney(credited)}</span>
                </div>
              ) : null}
              <div
                className="flex justify-between font-semibold"
                style={{ color: ACCENT }}
              >
                <span>Balance due</span>
                <span className="tabular-nums">{fmtMoney(balance)}</span>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {showAccountFooter ? (
        <div className="px-4 pb-6 sm:px-10">
          <div
            className="flex flex-col gap-4 rounded-xl p-5 text-white sm:flex-row sm:items-center sm:justify-between"
            style={{ backgroundColor: DARK }}
          >
            <div className="border-l-4 pl-4" style={{ borderColor: BRAND }}>
              <p className="text-sm font-bold uppercase tracking-wider">
                Payment details
              </p>
              {invoice.bank_name ? (
                <p className="mt-1.5 text-sm font-semibold">
                  {invoice.bank_name}
                </p>
              ) : null}
              {invoice.account_name ? (
                <p className="text-sm text-slate-300">
                  Account Name: {invoice.account_name}
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-3">
              {invoice.account_number ? (
                <div className="min-w-[150px] rounded-lg bg-white/10 px-4 py-2.5">
                  <p className="text-xs text-slate-300">Account No.</p>
                  <p className="text-lg font-bold tabular-nums">
                    {invoice.account_number}
                  </p>
                </div>
              ) : null}
              {invoice.sort_code ? (
                <div className="min-w-[130px] rounded-lg bg-white/10 px-4 py-2.5">
                  <p className="text-xs text-slate-300">Sort Code</p>
                  <p className="text-lg font-bold tabular-nums">
                    {invoice.sort_code}
                  </p>
                </div>
              ) : null}
            </div>
          </div>
          {iban || swift ? (
            <p className="mt-2 text-xs text-slate-500">
              {iban ? <>IBAN: {iban}</> : null}
              {iban && swift ? (
                <span className="mx-2 text-slate-300">|</span>
              ) : null}
              {swift ? <>SWIFT / BIC: {swift}</> : null}
            </p>
          ) : null}
        </div>
      ) : null}

      {(invoice.credit_notes?.filter((c) => c.status !== "cancelled").length ??
        0) > 0 ? (
        <div className="px-4 pb-8 sm:px-10">
          <p className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">
            Credit notes
          </p>
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="bg-slate-50">
                <th className="border border-slate-200 p-2 text-left">Date</th>
                <th className="border border-slate-200 p-2 text-left">
                  Number
                </th>
                <th className="border border-slate-200 p-2 text-left">
                  Reason
                </th>
                <th className="border border-slate-200 p-2 text-left">
                  Status
                </th>
                <th className="border border-slate-200 p-2 text-right">
                  Amount
                </th>
              </tr>
            </thead>
            <tbody>
              {invoice
                .credit_notes!.filter((c) => c.status !== "cancelled")
                .map((c) => (
                  <tr key={c.id}>
                    <td className="border border-slate-200 p-2">
                      {c.credit_date ? formatDateUK(c.credit_date) : ""}
                    </td>
                    <td className="border border-slate-200 p-2">{c.number}</td>
                    <td className="border border-slate-200 p-2">
                      {c.reason || ""}
                    </td>
                    <td className="border border-slate-200 p-2 capitalize">
                      {c.status}
                    </td>
                    <td className="border border-slate-200 p-2 text-right tabular-nums">
                      {fmtMoney(c.total)}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <div className="mx-4 flex flex-col gap-2 border-t border-slate-200 py-5 text-xs text-slate-600 sm:mx-10 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-0.5">
          {invoice.company_vat_number ? (
            <p>VAT Registration Number: {invoice.company_vat_number}</p>
          ) : null}
          {invoice.company_registration_number ? (
            <p>
              Company Registration Number: {invoice.company_registration_number}
            </p>
          ) : null}
        </div>
        <p className="border-slate-300 sm:border-l sm:pl-4">
          Invoice {invoiceLabel(invoice)}{" "}
          <span className="mx-1.5 text-slate-300">|</span> Page 1 of 1
        </p>
      </div>

      <PoweredByControlOps />
    </div>
  );
}
