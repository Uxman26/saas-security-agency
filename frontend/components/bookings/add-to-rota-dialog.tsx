'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { BookingConflictList } from '@/components/bookings/booking-conflicts';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { bookingConflicts, useRefreshUpcomingBookings } from '@/hooks/use-upcoming-bookings';
import { api } from '@/lib/api';
import { formatDateUK } from '@/lib/date-format';
import { fmtShortDate } from '@/lib/rota-shifts-utils';
import { toast, toastMutationError } from '@/lib/toast';
import type { UpcomingBooking, UpcomingBookingConflict } from '@/lib/types';

/** Put one booking on a rota that covers its date, without leaving the bookings page. */
export function AddToRotaDialog({ booking, onClose }: { booking: UpcomingBooking; onClose: () => void }) {
  const router = useRouter();
  const refresh = useRefreshUpcomingBookings();
  const { data: rotas, isError, refetch } = useQuery({
    queryKey: ['rotas-covering', booking.date],
    queryFn: async () =>
      (await api.rotaPlans.list({ compact: true })).filter(
        (r) => r.start_date.slice(0, 10) <= booking.date && booking.date <= r.end_date.slice(0, 10)
      ),
    gcTime: 0,
  });
  const [chosen, setChosen] = useState<number | null>(null);
  const [conflicts, setConflicts] = useState<UpcomingBookingConflict[] | null>(null);
  const [busy, setBusy] = useState(false);
  const rotaId = chosen ?? (rotas?.length === 1 ? rotas[0].id : null);

  const add = async (onConflict?: 'vacant' | 'skip') => {
    if (!rotaId) return;
    setBusy(true);
    try {
      const r = await api.upcomingBookings.addToRota({ rota_plan_id: rotaId, booking_ids: [booking.id], on_conflict: onConflict });
      if (r.added === 0) {
        toast.info('Nothing was added. The officers with clashes stay on their booking.', { duration: 4000 });
      } else {
        toast.success(
          [
            `${r.added} shift${r.added === 1 ? '' : 's'} added, not published yet`,
            r.vacant ? `${r.vacant} vacant` : '',
            r.left_on_booking ? `${r.left_on_booking} left on the booking` : '',
          ]
            .filter(Boolean)
            .join(' · '),
          { duration: 5000, action: { label: 'Open rota', onClick: () => router.push(`/rota/calendar?id=${rotaId}`) } }
        );
      }
      void refresh();
      onClose();
    } catch (err) {
      const found = bookingConflicts(err);
      if (found) setConflicts(found);
      else toastMutationError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add to rota</DialogTitle>
          <DialogDescription>
            {booking.site_name}, {fmtShortDate(booking.date)}, {booking.shift_start}–{booking.shift_end}. Places with
            nobody on them go to the Open shifts row. Nothing is published until you publish the rota.
          </DialogDescription>
        </DialogHeader>
        {isError ? (
          <p className="text-sm">
            The rotas could not be loaded.{' '}
            <button type="button" className="font-medium text-primary hover:underline" onClick={() => void refetch()}>
              Try again
            </button>
          </p>
        ) : !rotas ? (
          <p className="text-sm text-muted-foreground">Loading rotas…</p>
        ) : rotas.length === 0 ? (
          <p className="text-sm">No rota covers {fmtShortDate(booking.date)} yet. Create one for that week, then add this booking.</p>
        ) : (
          <fieldset disabled={busy} className="max-h-[40vh] space-y-2 overflow-y-auto">
            <legend className="mb-2 text-sm font-medium">Rotas that cover this date</legend>
            {rotas.map((r) => (
              <label
                key={r.id}
                className="flex cursor-pointer items-center gap-2.5 rounded-lg border p-3 text-sm hover:bg-muted/50 has-checked:border-primary has-checked:bg-primary/5"
              >
                <input
                  type="radio"
                  name="rota"
                  checked={rotaId === r.id}
                  onChange={() => {
                    setConflicts(null);
                    setChosen(r.id);
                  }}
                />
                <span className="min-w-0">
                  <span className="block font-semibold break-words">{r.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {formatDateUK(r.start_date)} – {formatDateUK(r.end_date)}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {conflicts ? (
          <>
            <BookingConflictList conflicts={conflicts} />
            <p className="text-sm text-muted-foreground">
              Nothing has been added. Add those shifts with nobody on them, or leave them on the booking for now?
            </p>
          </>
        ) : null}
        <DialogFooter>
          {conflicts ? (
            <>
              <Button variant="outline" disabled={busy} onClick={() => void add('skip')}>
                Leave on booking
              </Button>
              <Button disabled={busy} onClick={() => void add('vacant')}>
                Add as vacant
              </Button>
            </>
          ) : rotas?.length === 0 ? (
            <Button asChild>
              <Link href="/rota/create">Create rota</Link>
            </Button>
          ) : (
            <Button disabled={busy || !rotaId} onClick={() => void add()}>
              {busy ? 'Adding…' : 'Add to rota'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
