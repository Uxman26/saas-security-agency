'use client';

import { useState } from 'react';
import { format } from 'date-fns';
import { ChevronDown, MapPin, Users } from 'lucide-react';
import { BookingButtons, BookingPills, bookingTint, RotaLinks, ShiftTime, type BookingHandlers } from '@/components/bookings/booking-parts';
import { parseDateKey } from '@/lib/rota-shifts-utils';
import type { UpcomingBooking } from '@/lib/types';
import { cn } from '@/lib/utils';

/** One section per site, with its bookings in date order. */
export function BookingsBySite({ rows, handlers }: { rows: UpcomingBooking[]; handlers: BookingHandlers }) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const sites = new Map<string, UpcomingBooking[]>();
  for (const b of rows) {
    const key = String(b.site_id ?? 'none');
    sites.set(key, [...(sites.get(key) ?? []), b]);
  }

  return (
    <div className="space-y-3">
      {[...sites].map(([key, list]) => {
        const open = !closed.has(key);
        const client = [...new Set(list.map((b) => b.client_name).filter(Boolean))].join(', ');
        return (
          <section key={key} className="overflow-hidden rounded-lg border">
            <button
              type="button"
              aria-expanded={open}
              onClick={() =>
                setClosed((prev) => {
                  const next = new Set(prev);
                  if (!next.delete(key)) next.add(key);
                  return next;
                })
              }
              className="flex w-full items-center gap-3 bg-muted/40 px-3 py-2.5 text-left hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <MapPin aria-hidden className="size-5 shrink-0 text-primary" />
              <span className="min-w-0 flex-1">
                <span className="block font-semibold break-words">{list[0].site_name || 'No site yet'}</span>
                <span className="block text-xs text-muted-foreground">{client || 'Client not assigned'}</span>
              </span>
              <span className="shrink-0 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary">
                {list.length} booking{list.length === 1 ? '' : 's'}
              </span>
              <ChevronDown aria-hidden className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} />
            </button>
            {open ? (
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-2 border-t p-2">
                {list.map((b) => {
                  const d = parseDateKey(b.date);
                  const names = b.guards.map((g) => g.name).join(', ');
                  return (
                    <li key={b.id} className={cn('flex min-w-0 gap-3 rounded-md border border-l-4 p-3 text-sm', bookingTint(b))}>
                      <div className="w-16 shrink-0 self-start rounded-md border bg-card py-1.5 text-center">
                        <div className="text-xs text-muted-foreground">{format(d, 'EEE')}</div>
                        <div className="text-sm font-bold whitespace-nowrap">{format(d, 'd MMM')}</div>
                        <div className="text-xs text-muted-foreground">{format(d, 'yyyy')}</div>
                      </div>
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <ShiftTime booking={b} named />
                        <div className="flex min-w-0 items-center gap-1.5">
                          <Users aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="tabular-nums">
                            {b.guards.length}/{b.officers_required}
                          </span>
                          <span className="truncate text-xs text-muted-foreground" title={names || undefined}>
                            {names || 'No guards yet'}
                          </span>
                        </div>
                        <div className="mt-auto space-y-1.5 pt-1">
                          <BookingPills booking={b} />
                          <RotaLinks booking={b} canOpen={handlers.canOpenRota} />
                          <BookingButtons booking={b} handlers={handlers} className="justify-between" />
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
