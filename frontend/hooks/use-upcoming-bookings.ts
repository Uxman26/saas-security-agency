import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { UpcomingBooking, UpcomingBookingConflict } from '@/lib/types';

const KEY = 'upcoming-bookings';

export function useUpcomingBookings(
  params?: { start_date?: string; end_date?: string },
  enabled = true
) {
  return useQuery({
    queryKey: [KEY, params?.start_date ?? '', params?.end_date ?? ''],
    queryFn: () => api.upcomingBookings.list(params),
    enabled,
    refetchOnMount: 'always',
  });
}

export function useRefreshUpcomingBookings() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: [KEY] });
}

/** The clashes the API names when an officer is already working, or null for any other error. */
export function bookingConflicts(err: unknown): UpcomingBookingConflict[] | null {
  const e = err as { code?: string; detail?: { conflicts?: UpcomingBookingConflict[] } } | null;
  return e?.code === 'booking_conflicts' && Array.isArray(e.detail?.conflicts) ? e.detail.conflicts : null;
}

/** What to call a booking: its shift notes are optional. */
export function bookingName(b: UpcomingBooking): string {
  return b.title || b.site_name || 'Booking';
}

/** Not wholly on a rota yet, and still going ahead. */
export function isWaitingForRota(b: UpcomingBooking): boolean {
  return b.status === 'pending' || b.status === 'partial';
}
