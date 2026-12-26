'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { FilterBar, FilterField, Pill, RecordAvatar } from '@/components/module-dashboard';
import { api } from '@/lib/api';
import { formatDateTimeUK, formatDateUK } from '@/lib/date-format';
import type { WhosInRow } from '@/lib/types';
import { ClockMethodBadge } from './clock-method-badge';

const GROUPS: { state: WhosInRow['state']; title: string; empty: string }[] = [
  { state: 'clocked_in', title: 'Clocked in', empty: 'Nobody is clocked in.' },
  { state: 'not_in', title: 'Not in yet', empty: 'Everyone due has clocked in.' },
  { state: 'upcoming', title: 'Due later', empty: 'No more shifts today.' },
  { state: 'clocked_out', title: 'Clocked out', empty: 'Nobody has clocked out today.' },
];

function options(rows: WhosInRow[], id: 'guard_id' | 'site_id', name: 'guard_name' | 'site_name') {
  const seen = new Map<string, string>();
  for (const r of rows) if (r[id] != null) seen.set(String(r[id]), r[name]);
  return [...seen].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
}

function Person({ row }: { row: WhosInRow }) {
  return (
    <li className="flex break-inside-avoid gap-3 rounded-xl border bg-card p-3">
      <RecordAvatar name={row.guard_name} />
      <div className="min-w-0 flex-1 space-y-1 text-sm">
        <p className="truncate font-medium">{row.guard_name}</p>
        <p className="truncate text-muted-foreground">{row.site_name || 'No site'}</p>
        <p className="text-xs text-muted-foreground tabular-nums">
          {formatDateUK(row.date)}, {row.shift_start || '?'}–{row.shift_end || '?'}
        </p>
        {row.booked_at ? <p className="text-xs tabular-nums">In: {formatDateTimeUK(row.booked_at)}</p> : null}
        {row.booked_off_at ? <p className="text-xs tabular-nums">Out: {formatDateTimeUK(row.booked_off_at)}</p> : null}
        <div className="flex flex-wrap gap-1 empty:hidden">
          {row.overdue ? (
            <Pill tone="danger">{row.state === 'clocked_in' ? 'Past end time' : 'Late'}</Pill>
          ) : null}
          <ClockMethodBadge method={row.clock_in_method} distance={row.clock_in_distance_m} event="In" />
          <ClockMethodBadge method={row.clock_out_method} distance={row.clock_out_distance_m} event="Out" />
        </div>
      </div>
    </li>
  );
}

export function WhosInBoard() {
  const [siteId, setSiteId] = useState('');
  const [guardId, setGuardId] = useState('');
  const { data, isLoading, error } = useQuery({
    queryKey: ['attendance', 'whos-in'],
    queryFn: () => api.attendance.whosIn(),
    refetchInterval: 30_000,
  });
  const rows = useMemo(() => data?.rows ?? [], [data]);
  const sites = useMemo(() => options(rows, 'site_id', 'site_name'), [rows]);
  const guards = useMemo(() => options(rows, 'guard_id', 'guard_name'), [rows]);
  const shown = rows.filter(
    (r) => (!siteId || String(r.site_id) === siteId) && (!guardId || String(r.guard_id) === guardId)
  );

  if (isLoading) return <p className="py-10 text-center text-sm text-muted-foreground">Loading…</p>;
  if (!data) {
    return (
      <p className="py-10 text-center text-sm text-destructive">
        {error instanceof Error ? error.message : 'Could not load who is in.'}
      </p>
    );
  }

  return (
    <div className="space-y-5">
      <FilterBar
        onClear={
          siteId || guardId
            ? () => {
                setSiteId('');
                setGuardId('');
              }
            : undefined
        }
      >
        <FilterField label="Site" className="min-w-[180px]">
          <SearchableSelect value={siteId} onChange={setSiteId} options={sites} noneOption={{ value: '', label: 'All sites' }} />
        </FilterField>
        <FilterField label="Staff" className="min-w-[180px]">
          <SearchableSelect value={guardId} onChange={setGuardId} options={guards} noneOption={{ value: '', label: 'All staff' }} />
        </FilterField>
        <Button variant="outline" className="self-end" onClick={() => window.print()}>
          <Printer className="size-4" /> Print
        </Button>
      </FilterBar>

      {/* Print only the board, not the menu and filters around it. */}
      <style>{`@media print {
        body * { visibility: hidden; }
        #whos-in, #whos-in * { visibility: visible; }
        #whos-in { position: absolute; inset: 0 0 auto 0; }
      }`}</style>
      <div id="whos-in" className="space-y-6">
        <p className="text-xs text-muted-foreground">
          As of {formatDateTimeUK(data.as_of)}
          {error ? '. Could not refresh; trying again.' : ''}
        </p>
        {GROUPS.map((g) => {
          const group = shown.filter((r) => r.state === g.state);
          return (
            <section key={g.state} className="space-y-3">
              <h2 className="flex items-center gap-2 text-base font-semibold">
                {g.title}
                <Pill tone={g.state === 'not_in' && group.length ? 'warning' : 'muted'}>{group.length}</Pill>
              </h2>
              {group.length ? (
                <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 print:grid-cols-2">
                  {group.map((r) => (
                    <Person key={r.assignment_id} row={r} />
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">{g.empty}</p>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
