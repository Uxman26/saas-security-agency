'use client';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { ReportResultView } from '@/components/reports/report-result-view';
import { INVOICE_DATE_BASES, type ReportView } from '@/lib/report-views';
import type { Guard, ReportClient, Site } from '@/lib/types';
import { Download, FileSpreadsheet, FileText } from 'lucide-react';
import { cn } from '@/lib/utils';

const STAFF_FILTER_REPORTS = new Set([
  'shifts',
  'attendance',
  'shift-overtime',
  'shift-early-finish',
  'shift-lateness',
  'shift-history',
]);
/** Reports that total hours across every site linked to a client. */
const CLIENT_FILTER_REPORTS = new Set(['shifts', 'shift-history']);
const SITE_FILTER_REPORTS = new Set(['shifts', 'shift-history']);
const GROUP_BY_REPORTS = new Set(['staff-monthly']);
const DATE_BASIS_REPORTS = new Set(['invoices']);
const ACTION_FILTER_REPORTS = new Set(['shift-history']);

type ReportMeta = {
  id: string;
  title: string;
  desc: string;
  noExport?: boolean;
  exportType: string;
};

type Props = {
  open: boolean;
  report: ReportMeta | null;
  startDate: string;
  endDate: string;
  guardId: string;
  clientId: string;
  siteId: string;
  groupBy: string;
  /** Shift History only: the audit action to filter on ('' = every action). */
  /** Invoice report only: which invoice date the period applies to. */
  dateBy: string;
  /** What the report covers, shown under its title. */
  facts: [string, string][];
  action?: string;
  actionOptions?: { value: string; label: string }[];
  /** False when the role lacks reports.export — the buttons would only 403. */
  exportAllowed?: boolean;
  guards: Guard[];
  clients: ReportClient[];
  sites: Site[];
  loading: boolean;
  result: ReportView | null;
  onClose: () => void;
  onStartDate: (v: string) => void;
  onEndDate: (v: string) => void;
  onGuardId: (v: string) => void;
  onClientId: (v: string) => void;
  onSiteId: (v: string) => void;
  onGroupBy: (v: string) => void;
  onAction?: (v: string) => void;
  onDateBy: (v: string) => void;
  onGenerate: () => void;
  onExport: (format: string) => void;
};

export function ReportGenerateDialog({
  open,
  report,
  startDate,
  endDate,
  guardId,
  clientId,
  siteId,
  groupBy,
  dateBy,
  facts,
  action = '',
  actionOptions = [],
  exportAllowed = true,
  guards,
  clients,
  sites,
  loading,
  result,
  onClose,
  onStartDate,
  onEndDate,
  onGuardId,
  onClientId,
  onSiteId,
  onGroupBy,
  onAction,
  onDateBy,
  onGenerate,
  onExport,
}: Props) {
  const showStaff = report ? STAFF_FILTER_REPORTS.has(report.id) : false;
  const showClient = report ? CLIENT_FILTER_REPORTS.has(report.id) : false;
  const showSite = report ? SITE_FILTER_REPORTS.has(report.id) : false;
  const showGroupBy = report ? GROUP_BY_REPORTS.has(report.id) : false;
  const showDateBasis = report ? DATE_BASIS_REPORTS.has(report.id) : false;
  const showAction = report ? ACTION_FILTER_REPORTS.has(report.id) && !!onAction : false;
  const canExport = exportAllowed && report && !report.noExport;
  const opensElsewhere = report?.id === 'expenses';

  const staffOptions = guards.map((g) => ({ value: String(g.id), label: g.full_name }));
  const clientOptions = clients.map((c) => ({
    value: String(c.id),
    label: `${c.name} (${c.site_count} ${c.site_count === 1 ? 'site' : 'sites'})`,
  }));
  const pickedClient = clients.find((c) => String(c.id) === clientId);
  const siteOptions = sites
    .filter((s) => !clientId || String(s.client_id) === clientId)
    .map((s) => ({ value: String(s.id), label: s.name }));

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className={cn(
          'overflow-hidden max-h-[92vh] p-0 gap-0',
          opensElsewhere ? 'sm:max-w-xl' : 'sm:max-w-3xl lg:max-w-6xl xl:max-w-[1320px]'
        )}
      >
        {report && (
          <div className="flex flex-col min-h-0 max-h-[92vh]">
            <div className="shrink-0 px-6 pt-6 pb-4 border-b">
              <DialogHeader>
                <DialogTitle className="text-xl pr-8">{report.title}</DialogTitle>
              </DialogHeader>
              <p className="text-sm text-muted-foreground mt-2">{report.desc}</p>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-4">
              {!opensElsewhere && (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <div className="min-w-0 space-y-1.5">
                  <Label className="text-xs" htmlFor="report-from">From</Label>
                  <Input id="report-from" type="date" value={startDate} max={endDate || undefined} onChange={(e) => onStartDate(e.target.value)} className="w-full" />
                </div>
                <div className="min-w-0 space-y-1.5">
                  <Label className="text-xs" htmlFor="report-to">To</Label>
                  <Input id="report-to" type="date" value={endDate} min={startDate || undefined} onChange={(e) => onEndDate(e.target.value)} className="w-full" />
                </div>
                {showClient && (
                  <div className="min-w-0 space-y-1.5">
                    <Label className="text-xs">Client</Label>
                    <SearchableSelect
                      value={clientId || 'all'}
                      options={clientOptions}
                      noneOption={{ value: 'all', label: 'All clients' }}
                      placeholder="All clients"
                      searchPlaceholder="Search clients…"
                      onChange={(v) => onClientId(v === 'all' ? '' : v)}
                    />
                    {pickedClient?.site_count === 0 && (
                      <p className="text-xs text-muted-foreground">
                        No sites are linked to this client. Set the client on each site under Sites.
                      </p>
                    )}
                  </div>
                )}
                {showSite && (
                  <div className="min-w-0 space-y-1.5">
                    <Label className="text-xs">Site</Label>
                    <SearchableSelect
                      value={siteId || 'all'}
                      options={siteOptions}
                      noneOption={{ value: 'all', label: 'All sites' }}
                      placeholder="All sites"
                      searchPlaceholder="Search sites…"
                      onChange={(v) => onSiteId(v === 'all' ? '' : v)}
                    />
                  </div>
                )}
                {showStaff && (
                  <div className="min-w-0 space-y-1.5">
                    <Label className="text-xs">Staff</Label>
                    <SearchableSelect
                      value={guardId || 'all'}
                      options={staffOptions}
                      noneOption={{ value: 'all', label: 'All staff' }}
                      placeholder="All staff"
                      searchPlaceholder="Search staff…"
                      onChange={(v) => onGuardId(v === 'all' ? '' : v)}
                    />
                  </div>
                )}
                {showAction && (
                  <div className="min-w-0 space-y-1.5">
                    <Label className="text-xs">Action</Label>
                    <SearchableSelect
                      value={action || 'all'}
                      options={actionOptions}
                      noneOption={{ value: 'all', label: 'All actions' }}
                      placeholder="All actions"
                      searchPlaceholder="Search actions…"
                      onChange={(v) => onAction?.(v === 'all' ? '' : v)}
                    />
                  </div>
                )}
                {showDateBasis && (
                  <div className="min-w-0 space-y-1.5">
                    <Label className="text-xs" htmlFor="report-date-by">Include invoices by</Label>
                    <Select value={dateBy} onValueChange={onDateBy}>
                      <SelectTrigger id="report-date-by" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.entries(INVOICE_DATE_BASES).map(([value, label]) => (
                          <SelectItem key={value} value={value}>
                            {label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">Due date matches the Invoices page.</p>
                  </div>
                )}
                {showGroupBy && (
                  <div className="min-w-0 space-y-1.5">
                    <Label className="text-xs">Group by</Label>
                    <Select value={groupBy || 'guard'} onValueChange={onGroupBy}>
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="guard">Employee</SelectItem>
                        <SelectItem value="site">Site</SelectItem>
                        <SelectItem value="client">Client</SelectItem>
                        <SelectItem value="site_client">Site and client</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  onClick={onGenerate}
                  disabled={loading}
                  className="min-w-[100px] bg-[#FD6203] hover:bg-[#DF3C01] text-white"
                >
                  {opensElsewhere ? 'Open expenses' : loading ? 'Generating…' : 'Generate'}
                </Button>
                {canExport && (
                  <>
                    <Button type="button" variant="outline" size="sm" onClick={() => onExport('pdf')} disabled={loading}>
                      <Download className="size-3.5 me-1" />
                      Download PDF
                    </Button>
                    <Button type="button" variant="outline" size="sm" onClick={() => onExport('csv')} disabled={loading}>
                      <FileText className="size-3.5 me-1" />
                      CSV
                    </Button>
                    <Button type="button" variant="outline" size="sm" onClick={() => onExport('xlsx')} disabled={loading}>
                      <FileSpreadsheet className="size-3.5 me-1" />
                      Excel
                    </Button>
                  </>
                )}
              </div>

              {result && (
                <div className="border-t pt-4">
                  <ReportResultView key={report.id} title={report.title} facts={facts} view={result} />
                </div>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
