import { AlertTriangle } from 'lucide-react';
import { formatDateUK } from '@/lib/date-format';
import type { UpcomingBookingConflict } from '@/lib/types';

/** Who is already working, when, and where. Shared by the booking form and the rota panel. */
export function BookingConflictList({ conflicts }: { conflicts: UpcomingBookingConflict[] }) {
  return (
    <div
      role="alert"
      className="rounded-lg border border-amber-500/50 bg-amber-50 px-3 py-2.5 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200"
    >
      <p className="flex items-center gap-1.5 font-semibold">
        <AlertTriangle className="size-4 shrink-0" />
        {conflicts.length === 1 ? '1 officer is already working' : `${conflicts.length} clashes with other work`}
      </p>
      <ul className="mt-1.5 max-h-40 space-y-1 overflow-y-auto text-xs">
        {conflicts.map((c, i) => (
          <li key={i}>
            <span className="font-semibold">{c.guard_name}</span>, {formatDateUK(c.date)} ({c.title}): already on{' '}
            {c.clashes_with}
          </li>
        ))}
      </ul>
    </div>
  );
}
