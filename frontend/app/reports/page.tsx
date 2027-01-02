'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { Card, CardContent } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ModuleHeader, ModulePage, ModuleTabs } from '@/components/module-layout';
import { ReportsHubCharts } from '@/components/reports/hub-charts';
import { ReportCard } from '@/components/reports/report-card';
import { ReportGenerateDialog } from '@/components/reports/report-generate-dialog';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/contexts/auth-context';
import { canModule } from '@/lib/permissions';
import { INVOICE_DATE_BASES, loadReport, type ReportView } from '@/lib/report-views';
import type { Guard, ReportClient, ReportsHub, Site } from '@/lib/types';
import {
  BarChart3,
  Clock,
  Users,
  Calendar,
  Receipt,
  MessageSquare,
  CreditCard,
  LogIn,
  FileText,
  History,
} from 'lucide-react';
import { toast } from '@/lib/toast';
import { formatDateUK, localDateKey } from '@/lib/date-format';
import { addMonths, monthKey, monthRange } from '@/lib/invoice-month';

type ReportDef = {
  id: string;
  title: string;
  desc: string;
  category: string;
  icon: typeof Clock;
  exportType: string;
  noExport?: boolean;
  /**
   * The `reports.*` action this report's endpoint is guarded by. Cards the user cannot
   * generate are not offered — without this the library shows every report to anyone
   * holding reports.view and only fails at Generate with a 403.
   */
  perm: string;
};

const CATEGORIES = [
  { id: 'staff', label: 'Staff reports' },
  { id: 'audit', label: 'Audit & history' },
  { id: 'financial', label: 'Financial' },
  { id: 'subscription', label: 'Subscription' },
  { id: 'logs', label: 'Activity logs' },
] as const;

const REPORTS: ReportDef[] = [
  { id: 'month-overview', title: 'Month overview', desc: 'For any month: shifts, hours with and without breaks, invoices sent, payments received, staff pay and expenses. Invoices and payments count in the month the work was done.', category: 'financial', icon: Calendar, exportType: 'month-overview', perm: 'financial_reports' },
  { id: 'attendance', title: 'Attendance', desc: 'Shift attendance with on-time, late, and absent status, and hours with and without breaks.', category: 'staff', icon: Clock, exportType: 'attendance', perm: 'attendance_reports' },
  { id: 'shifts', title: 'Shift hours', desc: 'Monthly hours with and without breaks, by client, site, main contractor, subcontractor and employee.', category: 'staff', icon: Calendar, exportType: 'shift-hours', perm: 'staff_reports' },
  { id: 'shift-overtime', title: 'Overtime report', desc: 'Shift extensions with reasons recorded from the rota.', category: 'staff', icon: BarChart3, exportType: 'shift-overtime', perm: 'shift_variance_reports' },
  { id: 'shift-early-finish', title: 'Finished early report', desc: 'Shifts ended before schedule with recorded reasons.', category: 'staff', icon: Clock, exportType: 'shift-early-finish', perm: 'shift_variance_reports' },
  { id: 'shift-lateness', title: 'Lateness report', desc: 'Late arrivals with scheduled vs actual start times per employee.', category: 'staff', icon: Clock, exportType: 'shift-lateness', perm: 'shift_variance_reports' },
  { id: 'overtime', title: 'Contract overtime', desc: 'Overtime hours calculated against contracted weekly hours.', category: 'staff', icon: BarChart3, exportType: 'contract-overtime', perm: 'staff_reports' },
  { id: 'staff-monthly', title: 'Monthly summary', desc: 'Shifts and hours with and without breaks for each month, by employee, site, client, main contractor or subcontractor.', category: 'staff', icon: Users, exportType: 'staff-monthly', perm: 'staff_reports' },
  { id: 'shift-history', title: 'Shift History', desc: 'Audit trail of every shift created, assigned, reassigned, re-timed, or deleted — with the user who did it and when.', category: 'audit', icon: History, exportType: 'shift-history', perm: 'shift_history_reports' },
  { id: 'invoices', title: 'Invoice report', desc: 'Invoice numbers, dates, amounts paid, balances and status, with a link to each invoice.', category: 'financial', icon: FileText, exportType: 'invoices', perm: 'financial_reports' },
  { id: 'expenses', title: 'Expense & VAT', desc: 'Business expenses and VAT breakdown by category or period.', category: 'financial', icon: Receipt, exportType: 'expenses', noExport: true, perm: 'view' },
  { id: 'subscription', title: 'Subscription billing', desc: 'Your platform subscription status, invoices, and outstanding balance.', category: 'subscription', icon: CreditCard, exportType: 'subscription', perm: 'subscription_reports' },
  { id: 'subscription-active', title: 'Active subscription', desc: 'Current plan, billing cycle, and renewal date.', category: 'subscription', icon: CreditCard, exportType: 'subscription', noExport: true, perm: 'subscription_reports' },
  { id: 'login-logs', title: 'Login activity', desc: 'User login attempts with IP address and status.', category: 'logs', icon: LogIn, exportType: 'login-logs', perm: 'usage_reports' },
  { id: 'sms-logs', title: 'SMS logs', desc: 'Outbound SMS delivery records and status.', category: 'logs', icon: MessageSquare, exportType: 'sms', perm: 'usage_reports' },
];

function currentMonth() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  return { start: localDateKey(start), end: localDateKey(end) };
}

export default function ReportsPage() {
  const { user } = useAuth();
  const { start, end } = currentMonth();
  const [startDate, setStartDate] = useState(start);
  const [endDate, setEndDate] = useState(end);
  const [hub, setHub] = useState<ReportsHub | null>(null);
  const [guards, setGuards] = useState<Guard[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [clients, setClients] = useState<ReportClient[]>([]);
  const [selected, setSelected] = useState<ReportDef | null>(null);
  const [guardId, setGuardId] = useState('');
  const [clientId, setClientId] = useState('');
  const [siteId, setSiteId] = useState('');
  const [mainContractor, setMainContractor] = useState('');
  const [subContractor, setSubContractor] = useState('');
  const [contractors, setContractors] = useState<{ main: string[]; sub: string[] }>({ main: [], sub: [] });
  const [groupBy, setGroupBy] = useState('guard');
  const [action, setAction] = useState('');
  /** Invoice report: due date by default, so its totals agree with the Invoices page. */
  const [dateBy, setDateBy] = useState('due');
  const [actionOptions, setActionOptions] = useState<{ value: string; label: string }[]>([]);
  const [result, setResult] = useState<ReportView | null>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<'library' | 'custom'>('library');
  const [category, setCategory] = useState('all');
  /** The latest request, so a slow answer never lands on a report opened after it. */
  const requestRef = useRef(0);

  const loadHub = useCallback(() => {
    api.reports.hub(start, end).then(setHub).catch(() => {});
  }, [start, end]);

  useEffect(() => {
    loadHub();
    api.guards.list().then(setGuards).catch(() => {});
    api.sites.list().then(setSites).catch(() => {});
    api.reports.clients().then(setClients).catch(() => {});
    api.reports.contractors().then(setContractors).catch(() => {});
  }, [loadHub]);

  const allowed = useMemo(() => REPORTS.filter((r) => canModule(user, 'reports', r.perm)), [user]);

  const filtered = useMemo(() => {
    if (category === 'all') return allowed;
    return allowed.filter((r) => r.category === category);
  }, [allowed, category]);

  // Only offer a category filter for categories the user actually has a report in.
  const categories = useMemo(() => {
    const present = new Set(allowed.map((r) => r.category));
    return CATEGORIES.filter((c) => present.has(c.id));
  }, [allowed]);

  /** Drops what is on screen, so figures never sit under filters they were not made with. */
  const clearResult = () => {
    requestRef.current += 1;
    setResult(null);
    setLoading(false);
  };

  const withClear = (set: (v: string) => void) => (v: string) => {
    clearResult();
    set(v);
  };

  const chooseClient = (v: string) => {
    clearResult();
    setClientId(v);
    // A site belonging to another client would match nothing.
    if (v && siteId && !sites.some((s) => String(s.id) === siteId && String(s.client_id) === v)) setSiteId('');
  };

  const filters = {
    guard_id: guardId ? parseInt(guardId, 10) : undefined,
    client_id: clientId ? parseInt(clientId, 10) : undefined,
    site_id: siteId ? parseInt(siteId, 10) : undefined,
    main_contractor: mainContractor || undefined,
    sub_contractor: subContractor || undefined,
    group_by: selected?.id === 'staff-monthly' ? groupBy : undefined,
    action: selected?.id === 'shift-history' ? action || undefined : undefined,
    date_by: selected?.id === 'invoices' ? dateBy : undefined,
  };

  /** What the report covers, printed under its title. */
  const facts: [string, string][] = [
    ['Reporting period', `${formatDateUK(startDate)} to ${formatDateUK(endDate)}`],
  ];
  const addFact = (label: string, value?: string) => {
    if (value) facts.push([label, value]);
  };
  addFact('Client', clients.find((c) => String(c.id) === clientId)?.name);
  addFact('Site', sites.find((s) => String(s.id) === siteId)?.name);
  addFact('Staff', guards.find((g) => String(g.id) === guardId)?.full_name);
  addFact('Main contractor', mainContractor);
  addFact('Subcontractor', subContractor);
  if (filters.action) addFact('Action', actionOptions.find((o) => o.value === action)?.label);
  if (filters.date_by) addFact('Invoices by', INVOICE_DATE_BASES[dateBy]);

  const datesValid = () => {
    if (startDate && endDate && startDate <= endDate) return true;
    toast.error(startDate && endDate ? 'The From date must be on or before the To date' : 'Choose a From and To date');
    return false;
  };

  const openReport = (r: ReportDef) => {
    clearResult();
    setSelected(r);
    setGuardId('');
    setClientId('');
    setSiteId('');
    setMainContractor('');
    setSubContractor('');
    setGroupBy('guard');
    setAction('');
    setDateBy('due');
    // A month is usually reviewed once it is over, as its invoices go out the month after.
    const range = r.id === 'month-overview' ? monthRange(addMonths(monthKey(start), -1)) : { start, end };
    setStartDate(range.start);
    setEndDate(range.end);
    // Action labels come from the server so the filter cannot drift from what is logged.
    if (r.id === 'shift-history' && actionOptions.length === 0) {
      api.reports.shiftHistoryActions().then(setActionOptions).catch(() => {});
    }
  };

  const generate = async () => {
    if (!selected) return;
    if (selected.id === 'expenses') {
      window.location.href = '/expenses';
      return;
    }
    if (!datesValid()) return;
    clearResult();
    const request = requestRef.current;
    setLoading(true);
    try {
      const view = await loadReport(selected.id, startDate, endDate, filters, {
        invoiceLinks: canModule(user, 'invoices', 'view'),
      });
      if (requestRef.current === request) setResult(view);
    } catch (e) {
      if (requestRef.current === request) {
        toast.error(e instanceof ApiError ? e.message : 'Failed to generate report');
      }
    } finally {
      if (requestRef.current === request) setLoading(false);
    }
  };

  const exportFmt = async (format: string) => {
    if (!selected?.exportType || selected.noExport || !datesValid()) return;
    try {
      const blob = await api.reports.export(selected.exportType, startDate, endDate, format, filters);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${selected.exportType}-${startDate}-to-${endDate}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success('Export downloaded');
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : 'Export failed';
      toast.error(msg);
    }
  };

  const monthlyChart = useMemo(
    () => (hub?.monthly_trends ?? []).map((p) => ({ label: p.label, revenue: p.revenue, expenses: p.expenses, staff_hours: p.staff_hours })),
    [hub]
  );
  const subChart = useMemo(
    () => (hub?.subscription_trend ?? []).map((p) => ({ label: p.label, amount: p.amount, invoices: p.invoices })),
    [hub]
  );

  return (
    <ProtectedRoute>
      <AppShell>
        <ModulePage>
          <ModuleHeader title="Reports" />

          {hub && (
            <ReportsHubCharts monthly={monthlyChart} subscription={subChart} />
          )}

          <ModuleTabs
            tabs={[
              { id: 'library', label: 'Report library' },
              { id: 'custom', label: 'Custom reports' },
            ]}
            value={tab}
            onChange={setTab}
          />

          {tab === 'library' && (
            <div className="space-y-4">
              <Select value={category} onValueChange={setCategory}>
                <SelectTrigger className="w-48"><SelectValue placeholder="All reports" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All reports</SelectItem>
                  {categories.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {filtered.length === 0 ? (
                <Card>
                  <CardContent className="pt-6 text-sm text-muted-foreground">
                    No reports are available to your role. Ask an administrator to grant the reports
                    you need under Settings → Roles &amp; Permissions.
                  </CardContent>
                </Card>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2">
                  {filtered.map((r) => (
                    <ReportCard key={r.id} title={r.title} desc={r.desc} icon={r.icon} onGenerate={() => openReport(r)} />
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'custom' && (
            <Card>
              <CardContent className="pt-6 text-sm text-muted-foreground">
                Pick a report from the library, set your date range in the dialog, then generate or export to CSV, Excel, or PDF.
              </CardContent>
            </Card>
          )}
        </ModulePage>

        <ReportGenerateDialog
          open={!!selected}
          report={selected}
          startDate={startDate}
          endDate={endDate}
          guardId={guardId}
          clientId={clientId}
          siteId={siteId}
          mainContractor={mainContractor}
          subContractor={subContractor}
          groupBy={groupBy}
          action={action}
          dateBy={dateBy}
          facts={facts}
          actionOptions={actionOptions}
          exportAllowed={canModule(user, 'reports', 'export')}
          guards={guards}
          clients={clients}
          sites={sites}
          contractors={contractors}
          loading={loading}
          result={result}
          onClose={() => {
            clearResult();
            setSelected(null);
          }}
          onStartDate={withClear(setStartDate)}
          onEndDate={withClear(setEndDate)}
          onGuardId={withClear(setGuardId)}
          onClientId={chooseClient}
          onSiteId={withClear(setSiteId)}
          onMainContractor={withClear(setMainContractor)}
          onSubContractor={withClear(setSubContractor)}
          onGroupBy={withClear(setGroupBy)}
          onAction={withClear(setAction)}
          onDateBy={withClear(setDateBy)}
          onGenerate={generate}
          onExport={exportFmt}
        />
      </AppShell>
    </ProtectedRoute>
  );
}
