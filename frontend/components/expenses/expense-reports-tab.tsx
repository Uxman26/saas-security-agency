'use client';

import { useMemo } from 'react';
import { format, parseISO } from 'date-fns';
import { Activity, Coins, Download, FileText, ReceiptText } from 'lucide-react';
import { ExpenseStats, Panel } from '@/components/expenses/expense-parts';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { downloadCsv } from '@/lib/csv';
import { categoryLabel, countedExpenses, gbp, groupExpenses, monthsBetween, sumExpenses } from '@/lib/expense-format';
import type { Expense } from '@/lib/types';

const NUM = 'text-right tabular-nums';

function share(part: number, whole: number) {
  return whole > 0 ? `${((part / whole) * 100).toLocaleString('en-GB', { maximumFractionDigits: 1 })}%` : '0%';
}

export function ExpenseReportsTab({ expenses, startDate, endDate }: { expenses: Expense[]; startDate: string; endDate: string }) {
  const { totals, byCategory, byVendor, byMonth } = useMemo(() => {
    const rows = countedExpenses(expenses);
    const months = new Map(groupExpenses(rows, (e) => e.expense_date.slice(0, 7)).map((g) => [g.key, g.total]));
    const keys = monthsBetween(startDate, endDate);
    // A month's year only matters when the period covers more than one.
    const label = new Set(keys.map((k) => k.slice(0, 4))).size > 1 ? 'MMMM yyyy' : 'MMMM';
    return {
      totals: sumExpenses(rows),
      byCategory: groupExpenses(rows, (e) => e.category),
      byVendor: groupExpenses(rows, (e) => e.vendor_name?.trim() || 'No vendor'),
      byMonth: keys.map((key) => ({ key, label: format(parseISO(`${key}-01`), label), total: months.get(key) ?? 0 })),
    };
  }, [expenses, startDate, endDate]);

  const exportReport = () =>
    downloadCsv(
      `expense-report-${startDate}-to-${endDate}.csv`,
      ['Section', 'Name', 'Records', 'Ex VAT', 'VAT', 'Total', 'Share'],
      [
        ...byCategory.map((g) => ['Category', categoryLabel(g.key), g.count, g.ex.toFixed(2), g.vat.toFixed(2), g.total.toFixed(2), share(g.total, totals.total)]),
        ...byVendor.map((g) => ['Vendor', g.key, g.count, g.ex.toFixed(2), g.vat.toFixed(2), g.total.toFixed(2), share(g.total, totals.total)]),
        ...byMonth.map((m) => ['Month', m.label, '', '', '', m.total.toFixed(2), share(m.total, totals.total)]),
        ['Total', '', totals.count, totals.ex.toFixed(2), totals.vat.toFixed(2), totals.total.toFixed(2), ''],
      ]
    );

  const none = (cols: number) => (
    <TableRow>
      <TableCell colSpan={cols} className="py-6 text-center text-muted-foreground">
        No expenses in this period.
      </TableCell>
    </TableRow>
  );

  return (
    <Panel
      title="Expense reports"
      actions={
        <Button variant="outline" size="sm" onClick={exportReport} disabled={totals.count === 0}>
          <Download className="mr-1.5 size-4" />
          Export report
        </Button>
      }
    >
      <ExpenseStats
        stats={[
          { label: 'Total expenses', value: gbp(totals.total), icon: FileText, tone: 'blue' },
          { label: 'Net expenses', value: gbp(totals.ex), icon: Coins, tone: 'orange' },
          { label: 'Expense VAT', value: gbp(totals.vat), icon: Activity, tone: 'amber', accent: 'text-primary' },
          { label: 'Expense records', value: totals.count, icon: ReceiptText, tone: 'indigo' },
        ]}
      />
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel title="Category breakdown" note="Detailed expenses by category for the selected period.">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Category</TableHead>
                <TableHead className="text-right">Records</TableHead>
                <TableHead className="text-right">Ex VAT</TableHead>
                <TableHead className="text-right">VAT</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead className="text-right">Share</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {byCategory.map((g) => (
                <TableRow key={g.key}>
                  <TableCell>{categoryLabel(g.key)}</TableCell>
                  <TableCell className={NUM}>{g.count}</TableCell>
                  <TableCell className={NUM}>{gbp(g.ex)}</TableCell>
                  <TableCell className={NUM}>{gbp(g.vat)}</TableCell>
                  <TableCell className={`${NUM} font-semibold`}>{gbp(g.total)}</TableCell>
                  <TableCell className={NUM}>{share(g.total, totals.total)}</TableCell>
                </TableRow>
              ))}
              {byCategory.length === 0 ? none(6) : null}
            </TableBody>
          </Table>
        </Panel>
        <div className="grid min-w-0 grid-cols-1 content-start gap-4">
          <Panel title="Expenses by vendor">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Vendor</TableHead>
                  <TableHead className="text-right">Records</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {byVendor.map((g) => (
                  <TableRow key={g.key}>
                    <TableCell className="max-w-[10rem] truncate" title={g.key}>
                      {g.key}
                    </TableCell>
                    <TableCell className={NUM}>{g.count}</TableCell>
                    <TableCell className={`${NUM} font-semibold`}>{gbp(g.total)}</TableCell>
                  </TableRow>
                ))}
                {byVendor.length === 0 ? none(3) : null}
              </TableBody>
            </Table>
          </Panel>
          <Panel title="Period breakdown">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Month</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {byMonth.map((m) => (
                  <TableRow key={m.key}>
                    <TableCell>{m.label}</TableCell>
                    <TableCell className={`${NUM} font-semibold`}>{gbp(m.total)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Panel>
        </div>
      </div>
    </Panel>
  );
}
