'use client';

import Link from 'next/link';
import { Ban, CalendarPlus, ExternalLink, Moon, Sun, Sunrise, Sunset, UserPlus } from 'lucide-react';
import { Pill, RowActionsMenu, type BadgeTone, type RowAction } from '@/components/module-dashboard';
import { Button } from '@/components/ui/button';
import { isWaitingForRota } from '@/hooks/use-upcoming-bookings';
import { classifyShiftType, shiftTypeOption } from '@/lib/rota-shifts-types';
import type { UpcomingBooking } from '@/lib/types';
import { cn } from '@/lib/utils';

export const ALLOCATION: Record<UpcomingBooking['allocation'], { label: string; tone: BadgeTone }> = {
  allocated: { label: 'Allocated', tone: 'positive' },
  partial: { label: 'Partly allocated', tone: 'warning' },
  unallocated: { label: 'Unallocated', tone: 'danger' },
};

export const TRANSFER: Record<UpcomingBooking['status'], { label: string; tone: BadgeTone }> = {
  pending: { label: 'Pending', tone: 'neutral' },
  partial: { label: 'Partly on rota', tone: 'warning' },
  added: { label: 'Added to rota', tone: 'positive' },
  cancelled: { label: 'Cancelled', tone: 'muted' },
};

/** What a booking card can do. The page decides, so every view offers the same things. */
export type BookingHandlers = {
  /** The ⋯ menu. */
  actionsFor: (b: UpcomingBooking) => RowAction[];
  /** Give the empty places to somebody; left out when this user cannot. */
  allocate: (b: UpcomingBooking) => (() => void) | null;
  addToRota: (b: UpcomingBooking) => (() => void) | null;
  canOpenRota: boolean;
};

const SHIFT_ICON = { morning: Sunrise, afternoon: Sun, evening: Sunset, night: Moon };

/** The coloured bar and tint: green when fully staffed, red when nobody is on it. */
export function bookingTint(b: UpcomingBooking): string {
  if (b.status === 'cancelled') return 'border-l-muted-foreground/40 bg-muted/40 opacity-70';
  if (b.allocation === 'allocated') return 'border-l-success bg-success-soft/40';
  if (b.allocation === 'partial') return 'border-l-warning bg-warning-soft/40';
  return 'border-l-danger bg-danger-soft/40';
}

export function ShiftTime({ booking: b, named, className }: { booking: UpcomingBooking; named?: boolean; className?: string }) {
  const type = classifyShiftType(b.shift_start, b.shift_end);
  const Icon = type ? SHIFT_ICON[type] : Sun;
  const label = shiftTypeOption(type)?.label ?? '';
  return (
    <span className={cn('inline-flex flex-wrap items-center gap-x-1.5 tabular-nums', className)}>
      <Icon
        aria-hidden
        className={cn('size-4 shrink-0', type === 'night' && 'text-foreground')}
        style={type && type !== 'night' ? { color: `var(--shift-${type})` } : undefined}
      />
      {named && label ? <span className="font-medium">{label.charAt(0) + label.slice(1).toLowerCase()}</span> : null}
      <span className="whitespace-nowrap">
        {b.shift_start} – {b.shift_end}
      </span>
    </span>
  );
}

export function BookingPills({ booking: b }: { booking: UpcomingBooking }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {b.status === 'cancelled' ? null : <Pill tone={ALLOCATION[b.allocation].tone}>{ALLOCATION[b.allocation].label}</Pill>}
      <Pill tone={TRANSFER[b.status].tone}>{TRANSFER[b.status].label}</Pill>
    </span>
  );
}

export function RotaLinks({ booking: b, canOpen, className }: { booking: UpcomingBooking; canOpen: boolean; className?: string }) {
  if (!b.rotas.length) return null;
  return (
    <span className={cn('flex flex-wrap gap-x-2 text-xs', className)}>
      {b.rotas.map((r) =>
        canOpen ? (
          <Link
            key={r.id}
            href={`/rota/calendar?id=${r.id}`}
            className="text-primary hover:underline"
            onClick={(e) => e.stopPropagation()}
          >
            {r.name}
          </Link>
        ) : (
          <span key={r.id} className="text-muted-foreground">
            {r.name}
          </span>
        )
      )}
    </span>
  );
}

/** The next thing to do with a booking as a button, and the rest in the ⋯ menu. */
export function BookingButtons({ booking: b, handlers, className }: { booking: UpcomingBooking; handlers: BookingHandlers; className?: string }) {
  const cancelled = b.status === 'cancelled';
  const short = !cancelled && b.allocation !== 'allocated';
  const allocate = short ? handlers.allocate(b) : null;
  const add = !cancelled && isWaitingForRota(b) ? handlers.addToRota(b) : null;
  const menu = handlers.actionsFor(b);
  // Empty places go to the rota's Open shifts row, so it can be added before it is staffed.
  if (allocate && add) menu.unshift({ label: 'Add to rota', icon: CalendarPlus, onSelect: add });
  return (
    <span className={cn('flex items-center gap-1', className)}>
      {allocate ? (
        <Button
          size="sm"
          variant="outline"
          className="border-danger/60 text-danger hover:bg-danger-soft hover:text-danger"
          onClick={allocate}
        >
          <UserPlus />
          Allocate
        </Button>
      ) : add ? (
        <Button size="sm" className="bg-emerald-700 text-white hover:bg-emerald-800" onClick={add}>
          <CalendarPlus />
          Add to rota
        </Button>
      ) : !cancelled && b.rotas.length && handlers.canOpenRota ? (
        <Button size="sm" variant="outline" asChild>
          <Link href={`/rota/calendar?id=${b.rotas[0].id}`}>
            <ExternalLink />
            View rota
          </Link>
        </Button>
      ) : cancelled ? (
        <Ban aria-hidden className="size-4 text-muted-foreground" />
      ) : null}
      <RowActionsMenu actions={menu} label={`More actions for ${b.site_name || 'this booking'}`} />
    </span>
  );
}
