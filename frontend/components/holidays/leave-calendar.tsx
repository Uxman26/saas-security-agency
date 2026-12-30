'use client';

import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/api';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import type { HolidayCalendar, HolidayStaffRow } from '@/lib/types';
import { KIND_STYLE } from './holiday-utils';

function key(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Staff down the side, the month across the top: who is off when, at a glance. */
export function LeaveCalendar({ staff, refreshKey }: { staff: HolidayStaffRow[]; refreshKey: number }) {
  const [month, setMonth] = useState(() => {
    const t = new Date();
    return new Date(t.getFullYear(), t.getMonth(), 1);
  });
  const [data, setData] = useState<HolidayCalendar | null>(null);
  const [loadedKey, setLoadedKey] = useState('');
  const [onlyOff, setOnlyOff] = useState(true);

  const days = useMemo(() => {
    const out: Date[] = [];
    const d = new Date(month);
    while (d.getMonth() === month.getMonth()) {
      out.push(new Date(d));
      d.setDate(d.getDate() + 1);
    }
    return out;
  }, [month]);

  const wantKey = `${key(days[0])}|${refreshKey}`;
  const loading = loadedKey !== wantKey;
  useEffect(() => {
    let live = true;
    api.holidays
      .calendar(key(days[0]), key(days[days.length - 1]))
      .then((c) => live && setData(c))
      .catch(() => live && toast.error('Could not load the leave calendar'))
      .finally(() => live && setLoadedKey(wantKey));
    return () => {
      live = false;
    };
  }, [days, wantKey]);

  const embargoFor = (dk: string) => data?.embargoes.find((e) => e.start_date <= dk && dk <= e.end_date);

  const absencesFor = (guardId: number, dk: string) =>
    (data?.absences ?? []).filter((a) => a.guard_id === guardId && a.start_date <= dk && dk <= a.end_date);

  const rows = useMemo(() => {
    if (!onlyOff) return staff;
    const off = new Set((data?.absences ?? []).map((a) => a.guard_id));
    return staff.filter((s) => off.has(s.guard_id));
  }, [staff, data, onlyOff]);

  const offCount = (dk: string) =>
    new Set(
      (data?.absences ?? [])
        .filter((a) => a.start_date <= dk && dk <= a.end_date && (a.kind === 'annual_leave' || a.kind === 'toil'))
        .map((a) => a.guard_id)
    ).size;

  const todayKey = key(new Date());

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon"
            className="size-8"
            aria-label="Previous month"
            onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}
          >
            <ChevronLeft className="size-4" />
          </Button>
          <span className="min-w-36 text-center text-sm font-semibold">
            {month.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}
          </span>
          <Button
            variant="outline"
            size="icon"
            className="size-8"
            aria-label="Next month"
            onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>
        {loading ? <Loader2 className="size-4 animate-spin text-muted-foreground" /> : null}
        <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
          <Switch checked={onlyOff} onCheckedChange={setOnlyOff} aria-label="Only staff with leave" />
          Only staff with leave this month
        </label>
      </div>

      <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
        {Object.entries(KIND_STYLE).map(([k, s]) => (
          <span key={k} className="flex items-center gap-1.5">
            <span className={cn('size-2.5 rounded-sm', s.dot)} />
            {s.label}
          </span>
        ))}
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm border border-dashed border-slate-400" />
          Pending
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-red-200 dark:bg-red-900" />
          Embargo
        </span>
      </div>

      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="bg-muted/50">
              <th className="sticky left-0 z-10 min-w-28 sm:min-w-44 bg-muted px-3 py-2 text-left font-semibold">Employee</th>
              {days.map((d) => {
                const dk = key(d);
                const emb = embargoFor(dk);
                const weekend = d.getDay() === 0 || d.getDay() === 6;
                return (
                  <th
                    key={dk}
                    title={emb ? `${emb.name}${emb.max_off ? ` (max ${emb.max_off} off)` : ' (no leave)'}` : undefined}
                    className={cn(
                      'min-w-8 border-l px-0.5 py-1 text-center font-medium',
                      weekend && 'bg-muted',
                      emb && 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
                      dk === todayKey && 'text-primary'
                    )}
                  >
                    <div className="text-[10px] uppercase opacity-70">
                      {d.toLocaleDateString('en-GB', { weekday: 'narrow' })}
                    </div>
                    <div className={cn(dk === todayKey && 'font-bold')}>{d.getDate()}</div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={days.length + 1} className="px-3 py-8 text-center text-muted-foreground">
                  {loading ? 'Loading…' : 'Nobody is off this month.'}
                </td>
              </tr>
            ) : (
              rows.map((s) => (
                <tr key={s.guard_id} className="border-t">
                  <td className="sticky left-0 z-10 truncate bg-background px-3 py-1.5 font-medium">{s.name}</td>
                  {days.map((d) => {
                    const dk = key(d);
                    const hit = absencesFor(s.guard_id, dk)[0];
                    const style = hit ? KIND_STYLE[hit.kind] ?? KIND_STYLE.other : null;
                    const weekend = d.getDay() === 0 || d.getDay() === 6;
                    return (
                      <td key={dk} className={cn('h-8 border-l p-0.5', weekend && 'bg-muted/40')}>
                        {hit && style ? (
                          <div
                            title={`${style.label}${hit.status === 'pending' ? ' (pending)' : ''}: ${hit.start_date} – ${hit.end_date}`}
                            className={cn(
                              'h-full w-full rounded-sm',
                              hit.status === 'pending'
                                ? cn('border-2 border-dashed bg-transparent', style.pending)
                                : style.block
                            )}
                          />
                        ) : null}
                      </td>
                    );
                  })}
                </tr>
              ))
            )}
          </tbody>
          <tfoot>
            <tr className="border-t bg-muted/50 font-semibold">
              <td className="sticky left-0 z-10 bg-muted px-3 py-1.5">Off on holiday</td>
              {days.map((d) => {
                const dk = key(d);
                const n = offCount(dk);
                const emb = embargoFor(dk);
                const over = emb && (emb.max_off == null ? n > 0 : n > emb.max_off);
                return (
                  <td key={dk} className={cn('border-l text-center', over && 'text-red-600')}>
                    {n || ''}
                  </td>
                );
              })}
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}
