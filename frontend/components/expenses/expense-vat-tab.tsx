'use client';

import { useMemo } from 'react';
import { Activity, Coins, Download, FileText, TrendingDown, TrendingUp } from 'lucide-react';
import { ExpenseStats, IconTile, Panel } from '@/components/expenses/expense-parts';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { downloadCsv } from '@/lib/csv';
import { categoryLabel, countedExpenses, expenseDay, gbp } from '@/lib/expense-format';
import type { Expense, ExpenseDashboard } from '@/lib/types';
import { cn } from '@/lib/utils';

const NUM = 'text-right tabular-nums';

export function ExpenseVatTab({
  expenses,
  dashboard,
  startDate,
  endDate,
  onReview,
}: {
  expenses: Expense[];
  dashboard: ExpenseDashboard;
  startDate: string;
  endDate: string;
  /** Opens the period's expenses, where each one can be checked and corrected. */
  onReview: () => void;
}) {
  const rows = useMemo(() => countedExpenses(expenses), [expenses]);
  const output = dashboard.total_invoice_vat;
  const input = dashboard.total_expense_vat;
  const net = dashboard.net_vat_payable;
  const invoices = dashboard.issued_invoice_count ?? 0;
  const payable = net >= 0;
  const netLabel = payable ? 'Net VAT payable' : 'Net VAT reclaimable';
  const netColour = payable ? 'text-primary' : 'text-success';

  const detail = () => rows.map((e) => [e.expense_date, e.vendor_name ?? '', categoryLabel(e.category), e.amount_ex_vat.toFixed(2), e.vat_amount.toFixed(2), e.total_amount.toFixed(2)]);

  const exportVat = () =>
    downloadCsv(`vat-report-${startDate}-to-${endDate}.csv`, ['Description', 'Amount'], [
      ['Period', `${startDate} to ${endDate}`],
      ['Output VAT (sales invoices)', output.toFixed(2)],
      ['Input VAT (expenses)', (-input).toFixed(2)],
      [netLabel, Math.abs(net).toFixed(2)],
      ['Issued invoices', invoices],
      ['Expense records', rows.length],
    ]);

  const exportDetail = () =>
    downloadCsv(`expense-vat-${startDate}-to-${endDate}.csv`, ['Date', 'Vendor', 'Category', 'Ex VAT', 'VAT', 'Total'], detail());

  return (
    <Panel
      title="VAT summary"
      actions={
        <Button variant="outline" size="sm" onClick={exportVat}>
          <Download className="mr-1.5 size-4" />
          Export VAT report
        </Button>
      }
    >
      <ExpenseStats
        stats={[
          { label: 'Invoice VAT', value: gbp(output), icon: TrendingUp, tone: 'indigo' },
          { label: 'Expense VAT', value: gbp(input), icon: Activity, tone: 'amber' },
          {
            label: netLabel,
            value: gbp(Math.abs(net)),
            icon: payable ? TrendingUp : TrendingDown,
            tone: payable ? 'red' : 'green',
            accent: netColour,
          },
          { label: 'Issued invoices', value: invoices, icon: FileText, tone: 'blue' },
        ]}
      />

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel title="VAT calculation" note={`Calculation of ${netLabel.replace('Net', 'net')} for the selected period.`}>
          <dl className="text-sm">
            <div className="flex justify-between gap-4 border-b border-hairline px-2.5 py-2 text-sm font-semibold">
              <dt>Description</dt>
              <dd>Amount</dd>
            </div>
            <div className="flex justify-between gap-4 border-b border-hairline px-2.5 py-2.5">
              <dt>Output VAT (sales invoices)</dt>
              <dd className="tabular-nums">{gbp(output)}</dd>
            </div>
            <div className="flex justify-between gap-4 px-2.5 py-2.5">
              <dt>Input VAT (expenses)</dt>
              <dd className="tabular-nums">{gbp(-input)}</dd>
            </div>
            <div className={cn('flex justify-between gap-4 rounded-md px-2.5 py-2.5 font-semibold', netColour, payable ? 'bg-primary/10' : 'bg-success-soft')}>
              <dt>{netLabel}</dt>
              <dd className="text-base font-bold tabular-nums">{gbp(Math.abs(net))}</dd>
            </div>
          </dl>
        </Panel>
        <Panel title="VAT breakdown" note="For selected period.">
          <ul className="divide-y divide-hairline text-sm font-medium">
            <li className="flex items-center gap-3 py-3">
              <IconTile icon={FileText} tone="blue" />
              <span className="flex-1">Issued invoices</span>
              <span className="font-semibold tabular-nums">{invoices}</span>
            </li>
            <li className="flex items-center gap-3 py-3">
              <IconTile icon={Coins} tone="orange" />
              <span className="flex-1">Expense records</span>
              <span className="font-semibold tabular-nums">{rows.length}</span>
            </li>
          </ul>
        </Panel>
      </div>

      <Panel
        className="mt-4"
        title="Expense VAT detail"
        note="Expenses and VAT included in the calculation."
        actions={
          <>
            <Button variant="outline" size="sm" className="border-primary text-primary hover:bg-primary/10 hover:text-primary" onClick={onReview}>
              Review VAT transactions
            </Button>
            <Button variant="outline" size="sm" onClick={exportDetail} disabled={rows.length === 0}>
              <Download className="mr-1.5 size-4" />
              Export
            </Button>
          </>
        }
      >
        <div className="max-h-[28rem] overflow-y-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Vendor</TableHead>
                <TableHead>Category</TableHead>
                <TableHead className="text-right">Ex VAT</TableHead>
                <TableHead className="text-right">VAT</TableHead>
                <TableHead className="text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((e) => (
                <TableRow key={e.id}>
                  <TableCell>{expenseDay(e.expense_date)}</TableCell>
                  <TableCell className="max-w-[14rem] truncate" title={e.vendor_name || undefined}>
                    {e.vendor_name || '—'}
                  </TableCell>
                  <TableCell>{categoryLabel(e.category)}</TableCell>
                  <TableCell className={NUM}>{gbp(e.amount_ex_vat)}</TableCell>
                  <TableCell className={NUM}>{gbp(e.vat_amount)}</TableCell>
                  <TableCell className={`${NUM} font-semibold`}>{gbp(e.total_amount)}</TableCell>
                </TableRow>
              ))}
              {rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-6 text-center text-muted-foreground">
                    No expenses in this period.
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </div>
      </Panel>
    </Panel>
  );
}
