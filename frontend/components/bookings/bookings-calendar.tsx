'use client';

import { addDays, addMonths, format, isSameMonth, startOfMonth, startOfWeek } from 'date-fns';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { ALLOCATION, bookingTint } from '@/components/bookings/booking-parts';
import { Button } from '@/components/ui/button';
import { localDateKey } from '@/lib/date-format';
import type { UpcomingBooking } from '@/lib/types';
import { cn } from '@/lib/utils';

const SHOWN = 3;

/** A month at a glance. Choosing a day opens it in the By date view, where it can be worked on. */
export function BookingsCalendar({
  month,
  onMonthChange,
  rows,
  onOpenDay,
}: {
  month: Date;
  onMonthChange: (m: Date) => void;
  rows: UpcomingBooking[];
  onOpenDay: (day: string) => void;
}) {
  const first = startOfWeek(startOfMonth(month), { weekStartsOn: 1 });
  const weeks = addDays(first, 35) < addMonths(startOfMonth(month), 1) ? 6 : 5;
  const today = localDateKey();

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Button variant="outline" size="icon" aria-label="Previous month" onClick={() => onMonthChange(addMonths(month, -1))}>
          <ChevronLeft />
        </Button>
        <Button variant="outline" size="icon" aria-label="Next month" onClick={() => onMonthChange(addMonths(month, 1))}>
          <ChevronRight />
        </Button>
        <h3 className="text-base font-semibold">{format(month, 'MMMM yyyy')}</h3>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={() => onMonthChange(startOfMonth(new Date()))}>
          This month
        </Button>
      </div>
      <div className="overflow-x-auto">
        <div className="grid min-w-[56rem] grid-cols-7 overflow-hidden rounded-lg border-t border-l">
          {Array.from({ length: 7 }, (_, i) => (
            <div key={i} className="border-r border-b bg-primary px-2 py-1.5 text-xs font-semibold text-primary-foreground">
              {format(addDays(first, i), 'EEEE')}
            </div>
          ))}
          {Array.from({ length: weeks * 7 }, (_, i) => {
            const d = addDays(first, i);
            const key = localDateKey(d);
            if (!isSameMonth(d, month)) return <div key={key} className="min-h-28 border-r border-b bg-muted/40" />;
            const list = rows.filter((b) => b.date === key);
            const label = `${format(d, 'EEEE d MMMM')}, ${list.length} booking${list.length === 1 ? '' : 's'}`;
            return (
              <div key={key} className="relative min-h-28 border-r border-b p-1">
                {list.length ? (
                  <button
                    type="button"
                    aria-label={label}
                    onClick={() => onOpenDay(key)}
                    className="absolute inset-0 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  />
                ) : null}
                <div
                  className={cn(
                    'mb-1 flex size-6 items-center justify-center rounded-full text-xs font-medium',
                    key === today && 'bg-primary text-primary-foreground'
                  )}
                >
                  {format(d, 'd')}
                </div>
                <ul className="pointer-events-none relative space-y-1">
                  {list.slice(0, SHOWN).map((b) => (
                    <li key={b.id} className={cn('rounded border border-l-4 px-1.5 py-0.5 text-[11px] leading-tight', bookingTint(b))}>
                      <span className="block truncate font-semibold">{b.site_name || 'No site yet'}</span>
                      <span className="tabular-nums">
                        {b.shift_start}–{b.shift_end} · {b.guards.length}/{b.officers_required}
                      </span>
                      <span className="sr-only"> {ALLOCATION[b.allocation].label}</span>
                    </li>
                  ))}
                  {list.length > SHOWN ? <li className="px-1 text-[11px] font-medium text-primary">+{list.length - SHOWN} more</li> : null}
                </ul>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
