import { api } from '@/lib/api';
import { formatDateUK } from '@/lib/date-format';
import type { ReportHoursTotals } from '@/lib/types';

export type ReportColumnKind = 'text' | 'date' | 'datetime' | 'money' | 'hours' | 'int' | 'status';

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
  group_by?: string;
  action?: string;
  date_by?: string;
};

/** Which date puts an invoice in the period. "due" matches the Invoices page. */
export const INVOICE_DATE_BASES: Record<string, string> = {
  due: 'Due date',
  invoiced: 'Invoice date',
  service: 'Service period end',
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

export async function loadReport(
  id: string,
  start: string,
  end: string,
  f: ReportFilters,
  opts: { invoiceLinks: boolean }
): Promise<ReportView> {
  switch (id) {
    case 'attendance': {
      const rows = await api.reports.attendance(start, end, f.guard_id);
      const scheduled = sum(rows, 'hours');
      const worked = sum(rows, 'actual_hours');
      return {
        stats: [
          { label: 'Shifts', value: rows.length, kind: 'int' },
          { label: 'Scheduled hours', value: scheduled, kind: 'hours' },
          { label: 'Hours worked', value: worked, kind: 'hours' },
          { label: 'Late', value: count(rows, 'late'), kind: 'int' },
          { label: 'Absent / no show', value: count(rows, 'absent', 'no_show'), kind: 'int' },
        ],
        notes: [],
        sections: [
          {
            title: 'Shifts',
            columns: [
              { key: 'date', label: 'Date', kind: 'date' },
              { key: 'guard', label: 'Employee', wrap: true },
              { key: 'site', label: 'Site', wrap: true },
              { key: 'shift_start', label: 'Start' },
              { key: 'shift_end', label: 'End' },
              { key: 'hours', label: 'Scheduled hours', kind: 'hours' },
              { key: 'actual_hours', label: 'Hours worked', kind: 'hours' },
              { key: 'late_minutes', label: 'Late mins', kind: 'int' },
              { key: 'outcome', label: 'Status', kind: 'status' },
            ],
            rows,
            totals: { date: 'Total', hours: scheduled, actual_hours: worked },
          },
        ],
      };
    }
    case 'shifts': {
      const d = await api.reports.shiftHours(start, end, f);
      return {
        stats: hoursStats(d),
        notes: [],
        sections: [
          siteSection(d),
          {
            title: 'Shift detail',
            columns: [
              { key: 'date', label: 'Date', kind: 'date' },
              { key: 'guard', label: 'Employee', wrap: true },
              { key: 'client', label: 'Client', wrap: true },
              { key: 'site', label: 'Site', wrap: true },
              { key: 'shift_start', label: 'Start' },
              { key: 'shift_end', label: 'End' },
              { key: 'break_minutes', label: 'Break mins', kind: 'int' },
              { key: 'hours', label: 'Scheduled hours', kind: 'hours' },
              { key: 'actual_hours', label: 'Hours worked', kind: 'hours' },
              { key: 'outcome', label: 'Status', kind: 'status' },
            ],
            rows: d.shifts,
            totals: { date: 'Total', hours: d.total_scheduled_hours, actual_hours: d.total_actual_hours },
          },
        ],
      };
    }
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
    case 'overtime':
    case 'staff-monthly': {
      const overtime = id === 'overtime';
      const groupBy = (!overtime && f.group_by) || 'guard';
      const d = await api.reports.staffMonthly(start, end, groupBy);
      if (groupBy !== 'guard') {
        const rows = (d.grouped_summary ?? []) as unknown as ReportRow[];
        const label = groupBy === 'site' ? 'Site' : groupBy === 'client' ? 'Client' : 'Client and site';
        const shifts = sum(rows, 'total_shifts');
        const hours = sum(rows, 'total_hours');
        return {
          stats: [
            { label: groupBy === 'site' ? 'Sites' : groupBy === 'client' ? 'Clients' : 'Groups', value: rows.length, kind: 'int' },
            { label: 'Shifts', value: shifts, kind: 'int' },
            { label: 'Scheduled hours', value: hours, kind: 'hours' },
          ],
          notes: [],
          sections: [
            {
              title: 'Monthly summary',
              columns: [
                { key: 'key', label, wrap: true },
                { key: 'total_shifts', label: 'Shifts', kind: 'int' },
                { key: 'guard_count', label: 'Staff', kind: 'int' },
                { key: 'total_hours', label: 'Scheduled hours', kind: 'hours' },
              ],
              rows,
              totals: { key: 'Total', total_shifts: shifts, total_hours: hours },
            },
          ],
        };
      }
      const all = (d.by_employee ?? []) as unknown as ReportRow[];
      const rows = overtime ? all.filter((r) => Number(r.overtime_hours || 0) > 0) : all;
      const totals = {
        guard_name: 'Total',
        committed_hours: sum(rows, 'committed_hours'),
        total_hours: sum(rows, 'total_hours'),
        overtime_hours: sum(rows, 'overtime_hours'),
        late_arrivals: sum(rows, 'late_arrivals'),
      };
      return {
        stats: [
          { label: 'Employees', value: rows.length, kind: 'int' },
          { label: 'Scheduled hours', value: totals.total_hours, kind: 'hours' },
          { label: 'Overtime hours', value: totals.overtime_hours, kind: 'hours' },
          { label: 'Late arrivals', value: totals.late_arrivals, kind: 'int' },
        ],
        notes: [],
        sections: [
          {
            title: overtime ? 'Contract overtime' : 'Monthly summary',
            columns: [
              { key: 'guard_name', label: 'Employee', wrap: true },
              { key: 'committed_hours', label: 'Contracted hours', kind: 'hours' },
              { key: 'total_hours', label: 'Scheduled hours', kind: 'hours' },
              { key: 'overtime_hours', label: 'Overtime hours', kind: 'hours' },
              { key: 'late_arrivals', label: 'Late arrivals', kind: 'int' },
            ],
            rows,
            totals,
          },
        ],
      };
    }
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
