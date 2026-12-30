'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ProtectedRoute } from '@/components/protected-route';
import { AppShell } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useRotaShifts } from '@/contexts/rota-shifts-context';
import { attKey, attStatusLabel, calcHours, fmtShortDate, initials, normalizeAttStatus } from '@/lib/rota-shifts-utils';
import { cancelReasonLabel, isCancelledStatus } from '@/lib/rota-shifts-types';
import { ArrowLeft } from 'lucide-react';
import { cn } from '@/lib/utils';
import { toast } from '@/lib/toast';
import { api } from '@/lib/api';
import { stackTable } from '@/lib/stacked-table';

export default function RotaAttendanceReportPage() {
  const { state } = useRotaShifts();
  const [from, setFrom] = useState(state.days[0] || '');
  const [to, setTo] = useState(state.days[state.days.length - 1] || '');
  const [empId, setEmpId] = useState<string>('__all');

  const [missedIn, setMissedIn] = useState(0);
  const [missedOut, setMissedOut] = useState(0);
  const [missedRows, setMissedRows] = useState<Array<Record<string, unknown>>>([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const summary = await api.attendance.missedClocks({
          start_date: from || undefined,
          end_date: to || undefined,
          limit: 500,
        });
        if (cancelled) return;
        setMissedIn(summary.missed_clock_in_count || 0);
        setMissedOut(summary.missed_clock_out_count || 0);
        setMissedRows([
          ...(summary.missed_clock_ins || []).map((r) => ({ ...r, _kind: 'Missed Clock-In' })),
          ...(summary.missed_clock_outs || []).map((r) => ({ ...r, _kind: 'Missed Clock-Out' })),
        ]);
      } catch {
        if (!cancelled) {
          setMissedIn(0);
          setMissedOut(0);
          setMissedRows([]);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [from, to]);


  const rows = useMemo(() => {
    const out: {
      dk: string;
      empId: string;
      idx: number;
      hours: number;
      site: string;
      start: string;
      end: string;
      scheduledStart?: string;
    }[] = [];
    const f = from || state.days[0];
    const t = to || state.days[state.days.length - 1];
    if (!f || !t) return out;
    for (const e of state.employees) {
      if (empId !== '__all' && e.id !== empId) continue;
      for (const dk of state.days) {
        if (dk < f || dk > t) continue;
        const list = state.shifts[e.id]?.[dk] || [];
        list.forEach((sh, idx) => {
          out.push({
            dk,
            empId: e.id,
            idx,
            hours: calcHours(sh),
            site: sh.site,
            start: sh.start,
            end: sh.end,
            scheduledStart: sh.scheduledStart,
          });
        });
      }
    }
    return out.sort((a, b) => (a.dk !== b.dk ? a.dk.localeCompare(b.dk) : a.empId.localeCompare(b.empId)));
  }, [state, from, to, empId]);

  const byEmp = useMemo(() => {
    const m = new Map<
      string,
      {
        emp: (typeof state.employees)[0];
        totalH: number;
        onTime: number;
        absent: number;
        cancelled: number;
        late: number;
        lastMin: number;
        noShow: number;
        lateMinutes: number;
      }
    >();
    for (const e of state.employees) {
      if (empId !== '__all' && e.id !== empId) continue;
      let totalH = 0;
      let onTime = 0;
      let absent = 0;
      // Paid and unpaid cancellations are tallied together: the count answers "how often
      // was this shift called off", and the paid/unpaid split belongs to payroll.
      let cancelled = 0;
      let late = 0;
      // Last-minute bookings were on site: present, counted on their own.
      let lastMin = 0;
      let noShow = 0;
      let lateMinutes = 0;
      const f = from || state.days[0];
      const t = to || state.days[state.days.length - 1];
      if (!f || !t) continue;
      for (const dk of state.days) {
        if (dk < f || dk > t) continue;
        const list = state.shifts[e.id]?.[dk] || [];
        list.forEach((sh, idx) => {
          totalH += calcHours(sh);
          const a = state.attendance[attKey(e.id, dk, idx)];
          const status = normalizeAttStatus(a?.status);
          if (status === 'on_time') onTime++;
          else if (status === 'absent') absent++;
          else if (status === 'late') {
            late++;
            lateMinutes += a?.lateMinutes || 0;
          } else if (status === 'last_min_cover') lastMin++;
          else if (status === 'no_show') noShow++;
          else if (isCancelledStatus(status)) cancelled++;
        });
      }
      m.set(e.id, { emp: e, totalH, onTime, absent, cancelled, late, lastMin, noShow, lateMinutes });
    }
    return m;
  }, [state, from, to, empId]);

  const exportCsv = () => {
    const lines = ['date,employee,role,scheduled_start,start,end,site,hours,attendance,late_minutes,note,reason'];
    const f = from || state.days[0];
    const t = to || state.days[state.days.length - 1];
    for (const e of state.employees) {
      if (empId !== '__all' && e.id !== empId) continue;
      for (const dk of state.days) {
        if (dk < f || dk > t) continue;
        const list = state.shifts[e.id]?.[dk] || [];
        list.forEach((sh, idx) => {
          const a = state.attendance[attKey(e.id, dk, idx)];
          const status = normalizeAttStatus(a?.status) ?? '';
          lines.push(
            [
              dk,
              e.name,
              e.role,
              sh.scheduledStart || sh.start,
              sh.start,
              sh.end,
              sh.site,
              calcHours(sh).toFixed(2),
              status,
              a?.lateMinutes ?? '',
              (a?.note || '').replace(/,/g, ';'),
              isCancelledStatus(status) ? cancelReasonLabel(a?.cancelReason) : '',
            ].join(',')
          );
        });
      }
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'rota-attendance.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportPdf = () => {
    const f = from || state.days[0] || '';
    const t = to || state.days[state.days.length - 1] || '';
    if (!f || !t) {
      toast.warning('Select a date range first');
      return;
    }
    const sections = [...byEmp.values()]
      .map(({ emp, totalH, onTime, absent, cancelled, late, lastMin, noShow, lateMinutes }) => {
        const empRows = rows
          .filter((r) => r.empId === emp.id)
          .map((r) => {
            const a = state.attendance[attKey(r.empId, r.dk, r.idx)];
            const status = normalizeAttStatus(a?.status);
            const time =
              r.scheduledStart && r.scheduledStart !== r.start
                ? `${r.scheduledStart}→${r.start}`
                : `${r.start}–${r.end}`;
            return `<tr>
              <td>${fmtShortDate(r.dk)}</td>
              <td>${time}</td>
              <td>${r.site || '—'}</td>
              <td>${r.hours.toFixed(2)}</td>
              <td>${status ? attStatusLabel(status, a?.cancelReason) : '—'}</td>
              <td>${a?.lateMinutes ?? '—'}</td>
            </tr>`;
          })
          .join('');
        return `
          <section style="margin-bottom:24px;page-break-inside:avoid">
            <h2 style="margin:0 0 6px;font-size:16px">${emp.name}</h2>
            <p style="margin:0 0 10px;color:#555;font-size:12px">
              ${emp.role || 'Staff'} · ${totalH.toFixed(1)}h total ·
              ${onTime} on time · ${lastMin} last-minute booking · ${absent} absent · ${late} late · ${noShow} no show · ${cancelled} others
              ${lateMinutes > 0 ? ` · ${lateMinutes} late mins` : ''}
            </p>
            <table>
              <thead>
                <tr>
                  <th>Date</th><th>Time</th><th>Site</th><th>Hours</th><th>Status</th><th>Late mins</th>
                </tr>
              </thead>
              <tbody>${empRows || '<tr><td colspan="6">No shifts in range</td></tr>'}</tbody>
            </table>
          </section>`;
      })
      .join('');

    const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8" />
<title>Attendance report — ${state.rotaName || 'Rota'}</title>
<style>
  body { font-family: Arial, Helvetica, sans-serif; color: #111; margin: 24px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .meta { color: #555; font-size: 12px; margin-bottom: 20px; }
  table { width: 100%; border-collapse: collapse; font-size: 11px; }
  th, td { border: 1px solid #ddd; padding: 6px 8px; text-align: left; }
  th { background: #f3f4f6; }
  @media print { body { margin: 12px; } }
</style></head><body>
  <h1>Attendance report</h1>
  <p class="meta">${state.rotaName || 'Rota'} · ${fmtShortDate(f)} – ${fmtShortDate(t)}</p>
  ${sections || '<p>No employees in this report.</p>'}
  <script>window.onload = function () { window.print(); };</script>
</body></html>`;

    const w = window.open('', '_blank');
    if (!w) {
      toast.error('Pop-up blocked — allow pop-ups to export PDF');
      return;
    }
    w.document.open();
    w.document.write(html);
    w.document.close();
    toast.success('Use Print → Save as PDF in the print dialog');
  };

  return (
    <ProtectedRoute>
      <AppShell>
        <div className="min-h-screen bg-gradient-to-b from-background to-muted/30">
          <div className="mx-auto w-full px-4 sm:px-6 lg:px-8 xl:px-10 py-8 space-y-6">
            <Button variant="ghost" size="sm" asChild>
              <Link href="/rota/calendar">
                <ArrowLeft className="size-4 mr-1" />
                Back to calendar
              </Link>
            </Button>
            <h1 className="text-2xl font-bold">Attendance report</h1>
            <div className="grid grid-cols-2 gap-3">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">Missed Clock-Ins</CardTitle>
                </CardHeader>
                <CardContent className="text-3xl font-bold tabular-nums">{missedIn}</CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">Missed Clock-Outs</CardTitle>
                </CardHeader>
                <CardContent className="text-3xl font-bold tabular-nums">{missedOut}</CardContent>
              </Card>
            </div>
            {missedRows.length > 0 ? (
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">Missed clock details</CardTitle>
                </CardHeader>
                <CardContent className="overflow-x-auto">
                  <table ref={stackTable} className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-muted-foreground border-b">
                        <th className="py-2 pr-3">Kind</th>
                        <th className="py-2 pr-3">Date</th>
                        <th className="py-2 pr-3">Staff</th>
                        <th className="py-2 pr-3">Site</th>
                        <th className="py-2 pr-3">Shift</th>
                      </tr>
                    </thead>
                    <tbody>
                      {missedRows.map((r, i) => (
                        <tr key={i} className="border-b border-border/50">
                          <td className="py-2 pr-3">{String(r._kind || '')}</td>
                          <td className="py-2 pr-3 whitespace-nowrap">{String(r.date || '')}</td>
                          <td className="py-2 pr-3">{String(r.guard_name || '')}</td>
                          <td className="py-2 pr-3">{String(r.site_name || '')}</td>
                          <td className="py-2 pr-3 tabular-nums">{String(r.shift_start || '')}–{String(r.shift_end || '')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </CardContent>
              </Card>
            ) : null}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Filters</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-4 items-end">
                <div className="space-y-1">
                  <Label>From</Label>
                  <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label>To</Label>
                  <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
                </div>
                <div className="space-y-1 min-w-[200px]">
                  <Label>Employee</Label>
                  <Select value={empId} onValueChange={setEmpId}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__all">All</SelectItem>
                      {state.employees.map((e) => (
                        <SelectItem key={e.id} value={e.id}>
                          {e.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <Button type="button" variant="outline" onClick={exportCsv}>
                  Export CSV
                </Button>
                <Button type="button" onClick={exportPdf}>
                  Export in PDF
                </Button>
              </CardContent>
            </Card>

            {[...byEmp.values()].map(({ emp, totalH, onTime, absent, cancelled, late, lastMin, noShow, lateMinutes }) => (
              <Card key={emp.id}>
                <CardHeader className="flex flex-row items-start gap-4 pb-2">
                  <span
                    className="size-12 rounded-full flex items-center justify-center text-sm font-semibold text-white shrink-0"
                    style={{ backgroundColor: emp.avatarColor }}
                  >
                    {initials(emp.name)}
                  </span>
                  <div className="flex-1 min-w-0">
                    <CardTitle className="text-lg">{emp.name}</CardTitle>
                    <p className="text-sm text-muted-foreground">{emp.role}</p>
                    <div className="flex flex-wrap gap-2 mt-2">
                      <span className="text-xs rounded-full bg-muted px-2 py-0.5 tabular-nums">{totalH.toFixed(1)}h total</span>
                      <span className="text-xs rounded-full bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 px-2 py-0.5">{onTime} on time</span>
                      {lastMin > 0 ? (
                        <span className="text-xs rounded-full bg-sky-500/15 text-sky-800 dark:text-sky-300 px-2 py-0.5">{lastMin} last-minute booking</span>
                      ) : null}
                      <span className="text-xs rounded-full bg-red-500/15 text-red-800 dark:text-red-300 px-2 py-0.5">{absent} absent</span>
                      <span className="text-xs rounded-full bg-amber-500/15 text-amber-900 dark:text-amber-200 px-2 py-0.5">{late} late</span>
                      <span className="text-xs rounded-full bg-red-600/15 text-red-900 dark:text-red-200 px-2 py-0.5">{noShow} no show</span>
                      <span className="text-xs rounded-full bg-slate-500/15 text-slate-800 dark:text-slate-300 px-2 py-0.5">{cancelled} others</span>
                      {lateMinutes > 0 ? (
                        <span className="text-xs rounded-full bg-amber-500/15 text-amber-900 dark:text-amber-200 px-2 py-0.5 tabular-nums">
                          {lateMinutes} late mins
                        </span>
                      ) : null}
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="overflow-x-auto">
                  <table ref={stackTable} className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-left text-muted-foreground">
                        <th className="py-2 pr-3">Date</th>
                        <th className="py-2 pr-3">Time</th>
                        <th className="py-2 pr-3">Site</th>
                        <th className="py-2 pr-3">Hours</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2">Late mins</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows
                        .filter((r) => r.empId === emp.id)
                        .map((r) => {
                          const a = state.attendance[attKey(r.empId, r.dk, r.idx)];
                          const status = normalizeAttStatus(a?.status);
                          return (
                            <tr key={`${r.dk}-${r.idx}`} className="border-b border-border/50">
                              <td className="py-2 pr-3 whitespace-nowrap">{fmtShortDate(r.dk)}</td>
                              <td className="py-2 pr-3 tabular-nums">
                                {r.scheduledStart && r.scheduledStart !== r.start ? `${r.scheduledStart}→${r.start}` : `${r.start}–${r.end}`}
                              </td>
                              <td className="py-2 pr-3">{r.site}</td>
                              <td className="py-2 pr-3 tabular-nums">{r.hours.toFixed(2)}</td>
                              <td className="py-2">
                                <span
                                  className={cn(
                                    'text-xs rounded-full px-2 py-0.5',
                                    status === 'on_time' && 'bg-emerald-500/15',
                                    status === 'absent' && 'bg-orange-500/15',
                                    status === 'late' && 'bg-amber-500/15',
                                    status === 'no_show' && 'bg-red-500/15',
                                    status === 'cancelled' && 'bg-slate-500/15',
                                    status === 'cancelled_paid' && 'bg-violet-500/15',
                                    status === 'last_min_cover' && 'bg-sky-500/15',
                                    !status && 'bg-muted'
                                  )}
                                >
                                  {status ? attStatusLabel(status, a?.cancelReason) : '—'}
                                </span>
                              </td>
                              <td className="py-2 tabular-nums">{a?.lateMinutes ?? '—'}</td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </CardContent>
              </Card>
            ))}

            {state.employees.length === 0 ? <p className="text-sm text-muted-foreground">Add employees on the calendar to see this report.</p> : null}
          </div>
        </div>
      </AppShell>
    </ProtectedRoute>
  );
}
