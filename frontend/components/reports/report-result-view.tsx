'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { ExternalLink, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatDateTimeUK, formatDateUK } from '@/lib/date-format';
import type { ReportColumn, ReportColumnKind, ReportRow, ReportSection, ReportView } from '@/lib/report-views';
import { stackTable } from '@/lib/stacked-table';
import { cn } from '@/lib/utils';

/** Rows drawn at a time: a month of shift history runs to thousands. */
const PAGE = 100;

const STATUS_LABELS: Record<string, string> = {
  no_show: 'No show',
  cancelled_paid: 'Cancelled (paid)',
  last_min_cover: 'Last-minute booking',
  early_leave: 'Finished early',
  early_finish: 'Finished early',
  booked_off: 'Clocked out',
  completed: 'Clocked out',
};

const GOOD = new Set(['on_time', 'paid', 'success', 'delivered', 'active', 'booked_off', 'completed']);
const WARN = new Set(['late', 'partial', 'early_leave', 'early_finish', 'pending', 'last_min_cover']);
const BAD = new Set(['absent', 'no_show', 'overdue', 'failed', 'error', 'undelivered']);

function statusLabel(value: string): string {
  const raw = value.trim();
  const text = raw.replace(/_/g, ' ');
  return STATUS_LABELS[raw.toLowerCase()] ?? text.charAt(0).toUpperCase() + text.slice(1);
}

const isNumeric = (kind?: ReportColumnKind) => kind === 'money' || kind === 'hours' || kind === 'int';

function money(value: number, currency: unknown): string {
  try {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency: String(currency || 'GBP') }).format(value);
  } catch {
    return `${String(currency)} ${value.toFixed(2)}`;
  }
}

function display(value: unknown, kind: ReportColumnKind = 'text', currency?: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  // A totals row carries words such as "Total" in whatever column comes first.
  if (isNumeric(kind) && !Number.isFinite(Number(value))) return String(value);
  switch (kind) {
    case 'money':
      return money(Number(value), currency);
    case 'hours':
      return Number(value).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    case 'int':
      return Number(value).toLocaleString('en-GB', { maximumFractionDigits: 0 });
    case 'date':
      return formatDateUK(String(value));
    case 'datetime':
      return formatDateTimeUK(String(value));
    case 'status':
      return statusLabel(String(value));
    default:
      return String(value);
  }
}

function StatusBadge({ value }: { value: string }) {
  const key = value.trim().toLowerCase();
  return (
    <span
      className={cn(
        'inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium',
        GOOD.has(key)
          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
          : WARN.has(key)
            ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
            : BAD.has(key)
              ? 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300'
              : 'bg-muted text-muted-foreground'
      )}
    >
      {statusLabel(value)}
    </span>
  );
}

function Cell({ column, row }: { column: ReportColumn; row: ReportRow }) {
  const value = row[column.key];
  const text = display(value, column.kind, row.currency);
  if (!text) return <span className="text-muted-foreground">—</span>;
  if (column.key === 'status') return <StatusBadge value={String(value)} />;
  const href = column.href?.(row);
  if (href) {
    // A new tab, so the generated report is still there to come back to.
    return (
      <Link href={href} target="_blank" className="inline-flex items-center gap-1 font-semibold text-primary hover:underline">
        {text}
        <ExternalLink className="size-3" aria-hidden />
        <span className="sr-only">(opens in a new tab)</span>
      </Link>
    );
  }
  return <>{text}</>;
}

function SectionTable({ section }: { section: ReportSection }) {
  const { columns, rows, totals } = section;
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter((row) =>
      columns.some((c) => display(row[c.key], c.kind, row.currency).toLowerCase().includes(needle))
    );
  }, [columns, query, rows]);
  const visible = matches.slice(0, shown);

  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">
          {section.title}
          <span className="ml-2 font-normal text-muted-foreground">
            {matches.length === rows.length
              ? rows.length.toLocaleString('en-GB')
              : `${matches.length.toLocaleString('en-GB')} of ${rows.length.toLocaleString('en-GB')}`}
          </span>
        </h3>
        {rows.length > 10 && (
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setShown(PAGE);
              }}
              placeholder="Search these rows…"
              aria-label={`Search ${section.title.toLowerCase()}`}
              className="h-9 pl-8"
            />
          </div>
        )}
      </div>
      {!matches.length ? (
        <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
          {rows.length ? 'No rows match your search.' : 'No records for this period.'}
        </p>
      ) : (
        <div className="max-h-[min(60vh,560px)] overflow-auto rounded-lg border bg-background">
          <table ref={stackTable} className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-muted">
              <tr>
                {columns.map((c) => (
                  <th
                    key={c.key}
                    scope="col"
                    className={cn('px-3 py-2.5 text-xs font-semibold', isNumeric(c.kind) ? 'text-right' : 'text-left')}
                  >
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((row, i) => (
                <tr key={i} className="border-t odd:bg-muted/20 hover:bg-muted/50">
                  {columns.map((c) => (
                    <td
                      key={c.key}
                      className={cn(
                        'px-3 py-2.5 align-top',
                        c.wrap ? 'min-w-[104px] max-w-[260px] break-words' : 'whitespace-nowrap',
                        isNumeric(c.kind) && 'text-right tabular-nums'
                      )}
                    >
                      <Cell column={c} row={row} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
            {/* The totals cover every row, so they are hidden while a search narrows the list. */}
            {totals && matches.length === rows.length && (
              <tfoot className="sticky bottom-0 bg-muted">
                <tr className="border-t-2 border-primary/60 font-semibold">
                  {columns.map((c) => (
                    <td
                      key={c.key}
                      className={cn('whitespace-nowrap px-3 py-2.5', isNumeric(c.kind) && 'text-right tabular-nums')}
                    >
                      {totals[c.key] === 'Total' ? 'Total' : display(totals[c.key], c.kind, totals.currency)}
                    </td>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
      {matches.length > visible.length && (
        <div className="flex items-center justify-center gap-3 text-sm text-muted-foreground">
          Showing {visible.length.toLocaleString('en-GB')} of {matches.length.toLocaleString('en-GB')}
          <Button type="button" variant="outline" size="sm" onClick={() => setShown((n) => n + PAGE)}>
            Show more
          </Button>
        </div>
      )}
    </section>
  );
}

export function ReportResultView({ view }: { view: ReportView }) {
  return (
    <div className="space-y-5">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-[repeat(auto-fit,minmax(130px,1fr))]">
        {view.stats.map((s) => (
          <div key={s.label} className="rounded-lg border bg-muted/30 px-4 py-3">
            <dt className="text-xs text-muted-foreground">{s.label}</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums">{display(s.value, s.kind, s.currency) || '—'}</dd>
          </div>
        ))}
      </dl>
      {view.notes.length > 0 && (
        <div className="space-y-1 text-sm text-muted-foreground">
          {view.notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
        </div>
      )}
      {view.sections.map((s) => (
        <SectionTable key={s.title} section={s} />
      ))}
    </div>
  );
}
