'use client';

import { MonthYearSelect } from '@/components/ui/month-year-select';

/**
 * The month an invoice's work belongs to. `value` is '' until someone picks a month, and
 * the suggested one is shown and saved meanwhile.
 */
export function InvoiceMonthField({
  value,
  suggested,
  onChange,
  disabled,
}: {
  value: string;
  suggested: string;
  onChange: (month: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <MonthYearSelect label="Invoice month" value={value || suggested} onChange={onChange} disabled={disabled} />
      <p className="text-xs text-muted-foreground">
        The month the work was done. Payments and reports count towards it, whenever the invoice is raised or paid.
      </p>
    </div>
  );
}
