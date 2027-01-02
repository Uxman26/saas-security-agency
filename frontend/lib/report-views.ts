import { api } from '@/lib/api';
import { formatDateUK } from '@/lib/date-format';
import type { ReportHoursTotals } from '@/lib/types';

export type ReportColumnKind = 'text' | 'date' | 'month' | 'datetime' | 'money' | 'hours' | 'int' | 'status';

export type ReportColumn = {
  key: string;
  label: string;
  kind?: ReportColumnKind;
  /** Long text that should wrap rather than widen the table. */
  wrap?: boolean;
  /** Where a cell links to, if anywhere. */
  href?: (row: ReportRow) => string | null;
};

export type ReportRow = Record<string, unknown>;

export type ReportStat = { label: string; value: unknown; kind?: ReportColumnKind; currency?: string };

export type ReportSection = {
  title: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  /** Values for the totals row, by column key. */
  totals?: ReportRow;
};

/** Every report on screen: headline figures, then one or more tables. */
export type ReportView = { stats: ReportStat[]; notes: string[]; sections: ReportSection[] };

export type ReportFilters = {
  guard_id?: number;
  client_id?: number;
  site_id?: number;
  /** Contractors are matched by name. */
  main_contractor?: string;
  sub_contractor?: string;
  group_by?: string;
  action?: string;
  date_by?: string;
};

/** Which date puts an invoice in the period. "due" matches the Invoices page. */
export const INVOICE_DATE_BASES: Record<string, string> = {
  due: 'Due date',
  invoiced: 'Invoice date',
  service: 'Service period end',
  month: 'Invoice month',
};

const HISTORY_LIMIT = 5000;
/** Login and SMS logs come back capped at this many rows. */
const LOG_LIMIT = 500;

const sum = (rows: ReportRow[], key: string) =>
  Math.round(rows.reduce((t, r) => t + (Number(r[key]) || 0), 0) * 100) / 100;
const distinct = (rows: ReportRow[], key: string) => new Set(rows.map((r) => r[key]).filter(Boolean)).size;
const count = (rows: ReportRow[], ...statuses: string[]) => rows.filter((r) => statuses.includes(String(r.status))).length;
const cappedNote = (rows: ReportRow[], limit: number) =>
  rows.length >= limit ? [`Showing the latest ${limit} entries. Pick a shorter period to see earlier ones.`] : [];

function hoursStats(d: ReportHoursTotals): ReportStat[] {
  return [
    { label: 'Hours worked', value: d.total_actual_hours, kind: 'hours' },
    { label: 'Scheduled hours', value: d.total_scheduled_hours, kind: 'hours' },
    { label: 'Shifts', value: d.total_shifts, kind: 'int' },
    { label: 'Staff', value: d.total_staff, kind: 'int' },
    { label: 'Sites', value: d.total_sites, kind: 'int' },
  ];
}

function siteSection(d: ReportHoursTotals, withChanges = false): ReportSection {
  const rows = d.by_site as unknown as ReportRow[];
  return {
    title: 'Hours by site',
    columns: [
      { key: 'site', label: 'Site', wrap: true },
      { key: 'client', label: 'Client', wrap: true },
      { key: 'shifts', label: 'Shifts', kind: 'int' },
      { key: 'staff_count', label: 'Staff', kind: 'int' },
      { key: 'scheduled_hours', label: 'Scheduled hours', kind: 'hours' },
      { key: 'actual_hours', label: 'Hours worked', kind: 'hours' },
      ...(withChanges ? [{ key: 'changes', label: 'Changes logged', kind: 'int' } as ReportColumn] : []),
    ],
    rows,
    totals: {
      site: 'Total',
      shifts: d.total_shifts,
      staff_count: d.total_staff,
      scheduled_hours: d.total_scheduled_hours,
      actual_hours: d.total_actual_hours,
      ...(withChanges ? { changes: sum(rows, 'changes') } : {}),
    },
  };
}

/** Overtime, early finish and lateness: the same report over different columns. */
function adjustmentView(title: string, rows: ReportRow[], minsKey: string, minsLabel: string, times: ReportColumn[], reason: ReportColumn): ReportView {
  const total = sum(rows, minsKey);
  return {
    stats: [
      { label: 'Entries', value: rows.length, kind: 'int' },
      { label: 'Staff', value: distinct(rows, 'guard'), kind: 'int' },
      { label: `Total ${minsLabel.toLowerCase()}`, value: total, kind: 'int' },
      { label: 'Total hours', value: total / 60, kind: 'hours' },
    ],
    notes: [],
    sections: [
      {
        title,
        columns: [
          { key: 'date', label: 'Date', kind: 'date' },
          { key: 'guard', label: 'Employee', wrap: true },
          { key: 'site', label: 'Site', wrap: true },
          ...times,
          { key: minsKey, label: minsLabel, kind: 'int' },
          reason,
          { key: 'recorded_by', label: 'Recorded by', wrap: true },
        ],
        rows,
        totals: { date: 'Total', [minsKey]: total },
      },
    ],
  };
}

/** Reports laid out by the server, so the screen shows the tables the downloads hold. */
const SERVER_REPORTS: Record<string, string> = {
  attendance: 'attendance',
  shifts: 'shift-hours',
  overtime: 'contract-overtime',
  'staff-monthly': 'staff-monthly',
  'month-overview': 'month-overview',
};

function serverReport(view: ReportView, opts: { invoiceLinks: boolean }): ReportView {
  const invoiceHref = (r: ReportRow) => (opts.invoiceLinks && r.invoice_id ? `/invoices/${r.invoice_id}/view` : null);
  return {
    ...view,
    sections: view.sections.map((s) => ({
      ...s,
      columns: s.columns.map((c) => ({
        ...c,
        wrap: c.kind === 'text' && !/_(start|end|number)$/.test(c.key),
        href: c.key === 'invoice_number' ? invoiceHref : undefined,
      })),
    })),
  };
}

export async function loadReport(
  id: string,
  start: string,
  end: string,
  f: ReportFilters,
  opts: { invoiceLinks: boolean }
): Promise<ReportView> {
  const serverType = SERVER_REPORTS[id];
  if (serverType) return serverReport(await api.reports.view(serverType, start, end, f), opts);
  switch (id) {
    case 'shift-history': {
      const [history, summary] = await Promise.all([
        api.reports.shiftHistory(start, end, { ...f, limit: HISTORY_LIMIT }),
        api.reports.shiftHistorySummary(start, end, f),
      ]);
      const rows = history as unknown as ReportRow[];
      const notes: string[] = [];
      if (f.client_id) {
        notes.push(
          'Hours are for shifts dated in this period, as the rota stands now. Changes are counted by the day they were made.'
        );
      }
      if (summary.total_changes > rows.length) {
        notes.push(`Showing the latest ${rows.length} of ${summary.total_changes} changes. Pick a shorter period to see the rest.`);
      }
      return {
        stats: [
          { label: 'Changes logged', value: summary.total_changes, kind: 'int' },
          ...(f.client_id ? hoursStats(summary) : []),
        ],
        notes,
        sections: [
          ...(f.client_id ? [siteSection(summary, true)] : []),
          {
            title: 'Changes',
            columns: [
              { key: 'created_at', label: 'Changed at', kind: 'datetime' },
              { key: 'action_label', label: 'Action', wrap: true },
              { key: 'site', label: 'Site', wrap: true },
              { key: 'guard', label: 'Staff', wrap: true },
              { key: 'shift_date', label: 'Shift date', kind: 'date' },
              { key: 'previous_values', label: 'Before', wrap: true },
              { key: 'new_values', label: 'After', wrap: true },
              { key: 'user', label: 'Changed by', wrap: true },
              { key: 'user_role', label: 'Role', kind: 'status' },
              { key: 'rota_name', label: 'Rota', wrap: true },
              { key: 'shift_ref', label: 'Shift ref', wrap: true },
              { key: 'source', label: 'Source' },
            ],
            rows,
          },
        ],
      };
    }
    case 'shift-overtime':
      return adjustmentView(
        'Overtime',
        await api.reports.shiftOvertime(start, end, f.guard_id),
        'extra_minutes',
        'Extra mins',
        [
          { key: 'shift_start', label: 'Start' },
          { key: 'scheduled_end', label: 'Scheduled end' },
          { key: 'new_end', label: 'New end' },
        ],
        { key: 'reason', label: 'Reason', wrap: true }
      );
    case 'shift-early-finish':
      return adjustmentView(
        'Finished early',
        await api.reports.shiftEarlyFinish(start, end, f.guard_id),
        'early_minutes',
        'Early mins',
        [
          { key: 'shift_start', label: 'Start' },
          { key: 'scheduled_end', label: 'Scheduled end' },
          { key: 'actual_end', label: 'Actual end' },
        ],
        { key: 'reason', label: 'Reason', wrap: true }
      );
    case 'shift-lateness':
      return adjustmentView(
        'Lateness',
        await api.reports.shiftLateness(start, end, f.guard_id),
        'late_minutes',
        'Late mins',
        [
          { key: 'scheduled_start', label: 'Scheduled start' },
          { key: 'actual_start', label: 'Actual start' },
        ],
        { key: 'note', label: 'Note', wrap: true }
      );
    case 'invoices': {
      const rows: ReportRow[] = (await api.reports.financialInvoices(start, end, f.date_by)).map((r) => ({
        ...r,
        period: [r.period_start, r.period_end].filter(Boolean).map((d) => formatDateUK(String(d))).join(' to '),
      }));
      const issued = rows.filter((r) => r.issued);
      const currencies = new Set(rows.map((r) => String(r.currency || 'GBP')));
      const currency = [...currencies][0] ?? 'GBP';
      // Adding pounds to euros would show a figure that means nothing.
      const oneCurrency = currencies.size <= 1;
      const total = (key: string) => sum(issued, key);
      return {
        stats: [
          { label: 'Invoices', value: rows.length, kind: 'int' },
          ...(oneCurrency
            ? ([
                { label: 'Invoiced', value: total('total'), kind: 'money', currency },
                { label: 'Paid', value: total('amount_paid'), kind: 'money', currency },
                { label: 'Outstanding', value: total('balance'), kind: 'money', currency },
              ] as ReportStat[])
            : []),
        ],
        notes: [
          ...(oneCurrency ? [] : ['These invoices use more than one currency, so no combined total is shown.']),
          ...(issued.length < rows.length ? ['Totals leave out draft and cancelled invoices.'] : []),
          `Invoices are included when their ${INVOICE_DATE_BASES[f.date_by ?? 'service'].toLowerCase()} falls in this period.`,
        ],
        sections: [
          {
            title: 'Invoices',
            columns: [
              {
                key: 'invoice_number',
                label: 'Invoice no.',
                href: (r) => (opts.invoiceLinks && r.invoice_id ? `/invoices/${r.invoice_id}/view` : null),
              },
              { key: 'status', label: 'Status', kind: 'status' },
              { key: 'billed_to', label: 'Billed to', wrap: true },
              { key: 'site', label: 'Site', wrap: true },
              { key: 'invoice_month', label: 'Invoice month', kind: 'month' },
              { key: 'invoice_date', label: 'Invoice date', kind: 'date' },
              { key: 'period', label: 'Service period', wrap: true },
              { key: 'due_date', label: 'Due date', kind: 'date' },
              { key: 'total', label: 'Total', kind: 'money' },
              { key: 'amount_paid', label: 'Paid', kind: 'money' },
              ...(rows.some((r) => Number(r.credit_applied) > 0)
                ? [{ key: 'credit_applied', label: 'Credited', kind: 'money' } as ReportColumn]
                : []),
              { key: 'balance', label: 'Balance', kind: 'money' },
            ],
            rows,
            totals: oneCurrency
              ? {
                  invoice_number: 'Total',
                  currency,
                  total: total('total'),
                  amount_paid: total('amount_paid'),
                  credit_applied: total('credit_applied'),
                  balance: total('balance'),
                }
              : undefined,
          },
        ],
      };
    }
    case 'subscription':
    case 'subscription-active': {
      const full = id === 'subscription';
      const [s, rows] = await Promise.all([
        api.reports.subscriptionSummary(),
        full ? api.reports.subscriptionInvoices(start, end) : Promise.resolve([] as ReportRow[]),
      ]);
      return {
        stats: [
          { label: 'Plan', value: s.subscription_tier, kind: 'status' },
          { label: 'Status', value: s.subscription_status, kind: 'status' },
          { label: 'Billing cycle', value: s.billing_cycle, kind: 'status' },
          { label: 'Renews', value: s.subscription_end, kind: 'date' },
          { label: 'Outstanding', value: s.outstanding, kind: 'money' },
        ],
        notes: s.is_expiring ? [`This plan ends in ${s.days_until_expiry} days.`] : [],
        sections: full
          ? [
              {
                title: 'Subscription invoices',
                columns: [
                  { key: 'invoice_number', label: 'Invoice no.' },
                  { key: 'created_at', label: 'Date', kind: 'date' },
                  { key: 'tier', label: 'Plan', kind: 'status' },
                  { key: 'total', label: 'Total', kind: 'money' },
                  { key: 'amount_paid', label: 'Paid', kind: 'money' },
                  { key: 'due_date', label: 'Due date', kind: 'date' },
                  { key: 'status', label: 'Status', kind: 'status' },
                ],
                rows,
                totals: { invoice_number: 'Total', total: sum(rows, 'total'), amount_paid: sum(rows, 'amount_paid') },
              },
            ]
          : [],
      };
    }
    case 'login-logs': {
      const rows = await api.reports.usageLogins(start, end);
      const ok = count(rows, 'success');
      return {
        stats: [
          { label: 'Attempts', value: rows.length, kind: 'int' },
          { label: 'Successful', value: ok, kind: 'int' },
          { label: 'Unsuccessful', value: rows.length - ok, kind: 'int' },
        ],
        notes: cappedNote(rows, LOG_LIMIT),
        sections: [
          {
            title: 'Logins',
            columns: [
              { key: 'login_at', label: 'Login at', kind: 'datetime' },
              { key: 'full_name', label: 'Name', wrap: true },
              { key: 'email', label: 'Email' },
              { key: 'ip_address', label: 'IP address' },
              { key: 'status', label: 'Status', kind: 'status' },
            ],
            rows,
          },
        ],
      };
    }
    case 'sms-logs': {
      const rows = (await api.sms.logs({ start_date: start, end_date: end })) as unknown as ReportRow[];
      return {
        stats: [{ label: 'Messages', value: rows.length, kind: 'int' }],
        notes: cappedNote(rows, LOG_LIMIT),
        sections: [
          {
            title: 'Messages',
            columns: [
              { key: 'sent_at', label: 'Sent', kind: 'datetime' },
              { key: 'recipient', label: 'Recipient' },
              { key: 'body', label: 'Message', wrap: true },
              { key: 'status', label: 'Status', kind: 'status' },
            ],
            rows,
          },
        ],
      };
    }
    default:
      throw new Error(`Unknown report: ${id}`);
  }
}
