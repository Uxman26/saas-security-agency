'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { CalendarCheck } from 'lucide-react';
import { BookingConflictList } from '@/components/bookings/booking-conflicts';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { bookingConflicts, bookingName } from '@/hooks/use-upcoming-bookings';
import { fmtShortDate } from '@/lib/rota-shifts-utils';
import { toast, toastMutationError } from '@/lib/toast';
import { cn } from '@/lib/utils';
import type { UpcomingBooking, UpcomingBookingConflict, UpcomingBookingImportResult } from '@/lib/types';

type Props = {
  /** Bookings from this rota's first day to a month ahead that are not wholly on a rota yet. */
  bookings: UpcomingBooking[];
  /** The rota's last day; a booking after it extends the rota when added. */
  rotaLastDay?: string;
  loading: boolean;
  onAdd: (ids: number[], onConflict?: 'vacant' | 'skip') => Promise<UpcomingBookingImportResult>;
  onClose: () => void;
};

const shifts = (n: number) => `${n} shift${n === 1 ? '' : 's'}`;

export function AddBookingsDialog({ bookings, rotaLastDay, onAdd, loading, onClose }: Props) {
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [conflicts, setConflicts] = useState<UpcomingBookingConflict[] | null>(null);
  const [busy, setBusy] = useState(false);

  // One that was added elsewhere while this was open is no longer on offer.
  const selected = useMemo(() => bookings.filter((b) => picked.has(b.id)).map((b) => b.id), [bookings, picked]);
  const allPicked = bookings.length > 0 && selected.length === bookings.length;
  const inRota = rotaLastDay ? bookings.filter((b) => b.date <= rotaLastDay) : bookings;
  const later = rotaLastDay ? bookings.filter((b) => b.date > rotaLastDay) : [];
  const extendTo = useMemo(
    () =>
      rotaLastDay
        ? bookings
            .filter((b) => picked.has(b.id) && b.date > rotaLastDay)
            .reduce((m, b) => (b.date > m ? b.date : m), '')
        : '',
    [bookings, picked, rotaLastDay]
  );

  const change = (next: Set<number>) => {
    setConflicts(null);
    setPicked(next);
  };

  const add = async (onConflict?: 'vacant' | 'skip') => {
    setBusy(true);
    try {
      const r = await onAdd(selected, onConflict);
      if (r.added === 0) {
        toast.info('Nothing was added. The officers with clashes stay on their booking.');
      } else {
        toast.success(
          [
            `${shifts(r.added)} added, not published yet`,
            r.vacant ? `${r.vacant} vacant` : '',
            r.left_on_booking ? `${r.left_on_booking} left on the booking` : '',
          ]
            .filter(Boolean)
            .join(' · '),
          { duration: 4000 }
        );
      }
      onClose();
    } catch (err) {
      const found = bookingConflicts(err);
      if (found) setConflicts(found);
      else toastMutationError(err);
    } finally {
      setBusy(false);
    }
  };

  const row = (b: UpcomingBooking) => {
    const left = b.officers_required - b.officers_on_rota;
    return (
      <li key={b.id}>
        <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 hover:bg-muted/50 has-checked:border-primary has-checked:bg-primary/5">
          <input
            type="checkbox"
            className="mt-1"
            checked={picked.has(b.id)}
            onChange={() => {
              const next = new Set(picked);
              if (!next.delete(b.id)) next.add(b.id);
              change(next);
            }}
          />
          <span className="min-w-0 flex-1 text-sm">
            <span className="block font-semibold">
              {bookingName(b)}{' '}
            <span className="font-normal text-muted-foreground">
              · {[b.client_name, b.site_name].filter(Boolean).join(', ') || 'No client or site yet'}
            </span>
            {!b.site_id ? (
              <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200">
                Needs a site
              </span>
            ) : null}
            </span>
            <span className="block text-xs text-muted-foreground tabular-nums">
              {fmtShortDate(b.date)} | {b.shift_start}–{b.shift_end} | {left} officer{left === 1 ? '' : 's'}
              {b.officers_on_rota ? ` still to add of ${b.officers_required}` : ''}
            </span>
            <span className="block text-xs text-muted-foreground">
              {b.guards.length ? b.guards.map((g) => g.name).join(', ') : 'No guards allocated yet'}
            </span>
          </span>
        </label>
      </li>
    );
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Upcoming bookings for this rota</DialogTitle>
          <DialogDescription>
            Allocated officers get their shift. Places with nobody on them go to the Open shifts row. Nothing is
            published until you publish the rota.
          </DialogDescription>
        </DialogHeader>
        {bookings.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-8 text-center text-sm text-muted-foreground">
            <CalendarCheck className="size-8 opacity-60" />
            {loading ? 'Loading bookings…' : 'No bookings are waiting from this rota\'s start to a month ahead.'}
          </div>
        ) : (
          <div className="space-y-2">
            <label className="flex cursor-pointer items-center gap-2.5 px-3 text-sm font-medium">
              <input
                type="checkbox"
                checked={allPicked}
                onChange={() => change(allPicked ? new Set() : new Set(bookings.map((b) => b.id)))}
              />
              Select all
            </label>
            <div className={cn('space-y-3 overflow-y-auto', conflicts ? 'max-h-[24vh]' : 'max-h-[50vh]')}>
              {inRota.length ? (
                <section className="space-y-2">
                  {later.length ? (
                    <h3 className="px-1 text-xs font-semibold uppercase text-muted-foreground">In this rota</h3>
                  ) : null}
                  <ul className="space-y-2">{inRota.map(row)}</ul>
                </section>
              ) : null}
              {later.length ? (
                <section className="space-y-2">
                  <h3 className="px-1 text-xs font-semibold uppercase text-muted-foreground">
                    Coming up (next month)
                  </h3>
                  <ul className="space-y-2">{later.map(row)}</ul>
                </section>
              ) : null}
            </div>
          </div>
        )}
        {extendTo && !conflicts ? (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            Some selected bookings are after this rota ends. Adding them extends the rota to {fmtShortDate(extendTo)}.
          </p>
        ) : null}
        {conflicts ? (
          <>
            <BookingConflictList conflicts={conflicts} />
            <p className="text-sm text-muted-foreground">
              Nothing has been added. Add those shifts with nobody on them, or leave them on the booking for now?
            </p>
          </>
        ) : null}
        <DialogFooter className="sm:items-center">
          <Link href="/upcoming-bookings" className="text-sm font-medium text-primary hover:underline sm:mr-auto">
            Manage bookings
          </Link>
          {conflicts ? (
            <>
              <Button type="button" variant="outline" disabled={busy} onClick={() => void add('skip')}>
                Leave on booking
              </Button>
              <Button type="button" disabled={busy} onClick={() => void add('vacant')}>
                Add as vacant
              </Button>
            </>
          ) : (
            <Button type="button" disabled={busy || selected.length === 0} onClick={() => void add()}>
              {busy
                ? 'Adding…'
                : selected.length === 0
                  ? 'Add to rota'
                  : `Add ${selected.length} selected booking${selected.length === 1 ? '' : 's'} to rota`}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
