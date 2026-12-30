'use client';

import { format } from 'date-fns';
import { Users } from 'lucide-react';
import { BookingButtons, BookingPills, bookingTint, RotaLinks, ShiftTime, type BookingHandlers } from '@/components/bookings/booking-parts';
import { parseDateKey } from '@/lib/rota-shifts-utils';
import type { UpcomingBooking } from '@/lib/types';
import { cn } from '@/lib/utils';

/** One row per day, with that day's bookings side by side. */
export function BookingsByDate({ rows, handlers }: { rows: UpcomingBooking[]; handlers: BookingHandlers }) {
  const days = new Map<string, UpcomingBooking[]>();
  for (const b of rows) days.set(b.date, [...(days.get(b.date) ?? []), b]);

  return (
    <div className="overflow-hidden rounded-lg border">
      <div className="grid grid-cols-[4.75rem_minmax(0,1fr)] bg-primary text-sm font-semibold text-primary-foreground sm:grid-cols-[8.5rem_minmax(0,1fr)]">
        <div className="px-3 py-2">Date</div>
        <div className="border-l border-primary-foreground/25 px-3 py-2">Bookings</div>
      </div>
      {[...days].map(([day, list]) => {
        const d = parseDateKey(day);
        return (
          <section
            key={day}
            aria-label={format(d, 'EEEE d MMMM yyyy')}
            className="grid grid-cols-[4.75rem_minmax(0,1fr)] border-t sm:grid-cols-[8.5rem_minmax(0,1fr)]"
          >
            <div className="bg-muted/40 px-3 py-3">
              <div className="text-xs text-muted-foreground">
                <span className="sm:hidden">{format(d, 'EEE')}</span>
                <span className="max-sm:hidden">{format(d, 'EEEE')}</span>
              </div>
              <div className="text-sm font-bold sm:text-base">{format(d, 'd MMM')}</div>
              <div className="text-xs text-muted-foreground">{format(d, 'yyyy')}</div>
            </div>
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-2 border-l p-2">
              {list.map((b) => {
                const names = b.guards.map((g) => g.name).join(', ');
                return (
                  <li key={b.id} className={cn('flex min-w-0 flex-col gap-1 rounded-md border border-l-4 px-3 py-2 text-sm', bookingTint(b))}>
                    <div className="font-semibold break-words">{b.site_name || 'No site yet'}</div>
                    {b.client_name ? <div className="-mt-1 truncate text-xs text-muted-foreground">{b.client_name}</div> : null}
                    <div className="flex flex-wrap items-center justify-between gap-x-3">
                      <ShiftTime booking={b} />
                      <span className="inline-flex items-center gap-1 tabular-nums" title="Officers allocated / required">
                        <Users aria-hidden className="size-3.5 text-muted-foreground" />
                        {b.guards.length}/{b.officers_required}
                      </span>
                    </div>
                    <div className="truncate text-xs text-muted-foreground" title={names || undefined}>
                      {names || 'No guards yet'}
                    </div>
                    <div className="mt-auto space-y-1.5 pt-1">
                      <BookingPills booking={b} />
                      <RotaLinks booking={b} canOpen={handlers.canOpenRota} />
                      <BookingButtons booking={b} handlers={handlers} className="justify-between" />
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
