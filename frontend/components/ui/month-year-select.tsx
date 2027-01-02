'use client';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { localDateKey } from '@/lib/date-format';
import { MONTH_OPTIONS } from '@/lib/invoice-month';
import { cn } from '@/lib/utils';

const ANY = '__any';

/** Month and year as two dropdowns. `value` is "YYYY-MM", or '' for none. */
export function MonthYearSelect({
  value,
  onChange,
  anyLabel,
  label,
  disabled,
  className,
}: {
  value: string;
  onChange: (month: string) => void;
  /** Adds this choice to the month list, which clears the value (e.g. "All months"). */
  anyLabel?: string;
  /** What the month is for, read out with each dropdown. */
  label: string;
  disabled?: boolean;
  className?: string;
}) {
  const thisYear = Number(localDateKey().slice(0, 4));
  const year = value.slice(0, 4);
  const month = value.slice(5, 7);
  const years = new Set(Array.from({ length: 7 }, (_, i) => String(thisYear + 1 - i)));
  if (year) years.add(year);

  /** With no year picked yet: the latest such month that is not in the future. */
  const pickMonth = (m: string) => {
    if (m === ANY) return onChange('');
    const y = year || String(m > localDateKey().slice(5, 7) ? thisYear - 1 : thisYear);
    onChange(`${y}-${m}`);
  };

  return (
    <div className={cn('grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] gap-2', className)}>
      <Select value={month || (anyLabel ? ANY : '')} onValueChange={pickMonth} disabled={disabled}>
        <SelectTrigger className="w-full" aria-label={`${label}: month`}>
          <SelectValue placeholder="Month" />
        </SelectTrigger>
        <SelectContent>
          {anyLabel ? <SelectItem value={ANY}>{anyLabel}</SelectItem> : null}
          {MONTH_OPTIONS.map((m) => (
            <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select value={year} onValueChange={(y) => onChange(`${y}-${month}`)} disabled={disabled || !month}>
        <SelectTrigger className="w-full" aria-label={`${label}: year`}>
          <SelectValue placeholder="Year" />
        </SelectTrigger>
        <SelectContent>
          {[...years].sort().reverse().map((y) => (
            <SelectItem key={y} value={y}>{y}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
