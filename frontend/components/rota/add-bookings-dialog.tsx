'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { CalendarCheck, ChevronDown, CircleCheck, Clock, Search, Users } from 'lucide-react';
import { BookingConflictList } from '@/components/bookings/booking-conflicts';
import { Pill, type BadgeTone } from '@/components/module-dashboard';
import { ModuleTabs } from '@/components/module-layout';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { format } from 'date-fns';
import { bookingConflicts, bookingName } from '@/hooks/use-upcoming-bookings';
import { fmtShortDate, parseDateKey } from '@/lib/rota-shifts-utils';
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

type Tab = 'rota' | 'future' | 'all';

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
const shifts = (n: number) => plural(n, 'shift');

const STATUS: Record<UpcomingBooking['allocation'], { label: string; tone: BadgeTone; icon: typeof Clock }> = {
  allocated: { label: 'Allocated', tone: 'positive', icon: CircleCheck },
  partial: { label: 'Partially allocated', tone: 'warning', icon: Clock },
  unallocated: { label: 'Not allocated', tone: 'muted', icon: Clock },
};

/** Places with nobody on them. */
const openPlaces = (b: UpcomingBooking) => Math.max(0, b.officers_required - b.guards.length);
/** Places not on a rota yet: what adding the booking puts on this one. */
const toAdd = (b: UpcomingBooking) => Math.max(0, b.officers_required - b.officers_on_rota);

const siteKey = (b: UpcomingBooking) => (b.site_id ? String(b.site_id) : 'none');

/** One set of columns for the heading and every row; below lg a row lays itself out as a card. */
const COLS = 'lg:grid-cols-[1.5rem_minmax(0,1fr)_8rem_7rem_4.5rem_4.5rem_5.5rem_10.5rem_2rem] lg:items-center lg:gap-x-3';

export function AddBookingsDialog({ bookings, rotaLastDay, onAdd, loading, onClose }: Props) {
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [opened, setOpened] = useState<Set<number>>(new Set());
  const [tab, setTab] = useState<Tab>('rota');
  const [search, setSearch] = useState('');
  const [site, setSite] = useState('all');
  const [conflicts, setConflicts] = useState<UpcomingBookingConflict[] | null>(null);
  const [busy, setBusy] = useState(false);

  // One that was added elsewhere while this was open is no longer on offer.
  const chosen = useMemo(() => bookings.filter((b) => picked.has(b.id)), [bookings, picked]);
  const selected = chosen.map((b) => b.id);
  const openToAdd = chosen.reduce((n, b) => n + Math.min(openPlaces(b), toAdd(b)), 0);
  const shiftsToAdd = chosen.reduce((n, b) => n + toAdd(b), 0);

  const sites = useMemo(() => {
    const names = new Map(bookings.map((b) => [siteKey(b), b.site_id ? b.site_name : 'No site yet']));
    return [...names].sort((a, b) => a[1].localeCompare(b[1]));
  }, [bookings]);

  const matching = useMemo(() => {
    const q = search.trim().toLowerCase();
    return bookings.filter(
      (b) =>
        (site === 'all' || siteKey(b) === site) &&
        (!q || [bookingName(b), b.site_name, b.client_name, ...b.guards.map((g) => g.name)].join(' ').toLowerCase().includes(q))
    );
  }, [bookings, search, site]);
  const isLater = (b: UpcomingBooking) => !!rotaLastDay && b.date > rotaLastDay;
  const inRota = matching.filter((b) => !isLater(b));
  const later = matching.filter(isLater);
  // "In this rota" comes first, with what is next underneath it.
  const sections: { title?: string; rows: UpcomingBooking[]; empty?: string }[] =
    tab === 'all'
      ? [{ rows: matching }]
      : tab === 'future'
        ? [{ rows: later }]
        : [{ rows: inRota, empty: 'No bookings are waiting on this rota’s dates.' }, { title: 'Future bookings', rows: later }];
  const visible = sections.flatMap((x) => x.rows);
  const pickedVisible = visible.filter((b) => picked.has(b.id)).length;
  const allPicked = visible.length > 0 && pickedVisible === visible.length;
  const hiddenPicked = chosen.length - pickedVisible;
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

  const toggle = (b: UpcomingBooking) => {
    const next = new Set(picked);
    const on = !next.delete(b.id);
    if (on) next.add(b.id);
    change(next);
    // Picking one shows who is going with it.
    setOpened((o) => {
      const n = new Set(o);
      if (on) n.add(b.id);
      else n.delete(b.id);
      return n;
    });
  };

  const toggleAll = () => {
    const next = new Set(picked);
    for (const b of visible) {
      if (allPicked) next.delete(b.id);
      else next.add(b.id);
    }
    change(next);
  };

  const figure = (label: string, n: number, className?: string) => (
    <span className={cn('tabular-nums lg:text-center', className)}>
      <span className="text-xs text-muted-foreground lg:sr-only">{label} </span>
      <span className="font-medium lg:font-normal">{n}</span>
    </span>
  );

  const row = (b: UpcomingBooking) => {
    const on = picked.has(b.id);
    const open = opened.has(b.id);
    const vacant = openPlaces(b);
    const status = STATUS[b.allocation];
    const StatusIcon = status.icon;
    return (
      <li key={b.id} className={cn('border-b border-hairline last:border-b-0', on && 'bg-primary/5 ring-1 ring-inset ring-primary first:rounded-t-xl last:rounded-b-xl')}>
        <div
          className={cn('grid cursor-pointer grid-cols-[1.5rem_minmax(0,1fr)_2rem] gap-x-2.5 gap-y-1.5 px-3 py-3 text-sm lg:py-2.5', !on && 'hover:bg-muted/40', COLS)}
          onClick={() => toggle(b)}
        >
          <input
            type="checkbox"
            className="mt-0.5 size-4 cursor-pointer lg:mt-0"
            checked={on}
            aria-label={`Select ${bookingName(b)}, ${fmtShortDate(b.date)}`}
            onClick={(e) => e.stopPropagation()}
            onChange={() => toggle(b)}
          />
          <div className="min-w-0">
            <p className="font-semibold leading-snug break-words">{bookingName(b)}</p>
            <p className="truncate text-xs uppercase text-muted-foreground" title={b.client_name || undefined}>
              {b.site_name || b.client_name || 'No client or site yet'}
            </p>
            {!b.site_id ? (
              <Pill tone="warning" className="mt-1">
                Needs a site
              </Pill>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 max-lg:col-start-2 max-lg:col-end-4 max-lg:row-start-2 lg:contents">
            <span className="whitespace-nowrap tabular-nums">{format(parseDateKey(b.date), 'EEE dd MMM yyyy')}</span>
            <span className="whitespace-nowrap tabular-nums">
              {b.shift_start} – {b.shift_end}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 max-lg:col-start-2 max-lg:col-end-4 max-lg:row-start-3 lg:contents">
            {figure('Required', b.officers_required)}
            {figure('Allocated', b.guards.length)}
            {figure('Open', vacant)}
            <span>
              <Pill tone={status.tone}>
                <StatusIcon className="size-3.5" />
                {status.label}
              </Pill>
            </span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 max-lg:col-start-3 max-lg:row-start-1"
            aria-expanded={open}
            aria-label={open ? 'Hide officers' : 'Show officers'}
            onClick={(e) => {
              e.stopPropagation();
              setOpened((o) => {
                const n = new Set(o);
                if (!n.delete(b.id)) n.add(b.id);
                return n;
              });
            }}
          >
            <ChevronDown className={cn('size-4 transition-transform', open && 'rotate-180')} />
          </Button>
        </div>
        {open ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-hairline px-3 py-2.5 text-sm lg:pl-12">
            <span className="inline-flex items-center gap-2 text-muted-foreground">
              <Users className="size-4" />
              Allocated officers ({b.guards.length})
            </span>
            <span className="flex min-w-0 flex-1 flex-wrap gap-1.5 empty:hidden max-lg:basis-full">
              {b.guards.map((g) => (
                <span key={g.id} className="rounded-md bg-muted px-2 py-0.5 text-[13px]">
                  {g.name}
                </span>
              ))}
            </span>
            {b.officers_on_rota ? (
              <span className="text-muted-foreground">
                {b.officers_on_rota} of {b.officers_required} already on a rota
              </span>
            ) : null}
            {vacant ? <span className="font-medium text-primary">{plural(vacant, 'open position')}</span> : null}
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="flex max-h-[min(90dvh,52rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-6xl">
        <div className="space-y-3 px-4 pt-4 sm:px-6 sm:pt-5">
          <DialogHeader className="pr-8 text-left">
            <DialogTitle className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xl">
              Upcoming bookings
              {bookings.length ? <Pill className="font-medium">{plural(bookings.length, 'booking')}</Pill> : null}
            </DialogTitle>
            <DialogDescription>
              Assigned officers will receive their shifts. Unassigned positions will go to Open shifts.
            </DialogDescription>
          </DialogHeader>
          {bookings.length ? (
            <>
              <ModuleTabs
                tabs={[
                  { id: 'rota', label: 'In this rota' },
                  { id: 'future', label: 'Future bookings' },
                  { id: 'all', label: 'All bookings' },
                ]}
                value={tab}
                onChange={setTab}
              />
              <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-2.5 sm:grid-cols-[minmax(0,20rem)_14rem]">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    className="pl-9"
                    placeholder="Search booking or site…"
                    aria-label="Search booking or site"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
                <Select value={site} onValueChange={setSite}>
                  <SelectTrigger className="w-full" aria-label="Site">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All sites</SelectItem>
                    {sites.map(([id, name]) => (
                      <SelectItem key={id} value={id}>
                        {name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </>
          ) : null}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 sm:px-6">
          {bookings.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-8 text-center text-sm text-muted-foreground">
              <CalendarCheck className="size-8 opacity-60" />
              {loading ? 'Loading bookings…' : 'No bookings are waiting from this rota’s start to a month ahead.'}
            </div>
          ) : visible.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              {search.trim() || site !== 'all' ? 'No bookings match that search.' : 'No bookings are waiting after this rota ends.'}
            </p>
          ) : (
            <div className="space-y-3">
              <div className={cn('grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-2.5 rounded-lg bg-muted px-3 py-2 text-[13px] font-semibold', COLS)}>
                <input
                  type="checkbox"
                  className="size-4 cursor-pointer self-center"
                  aria-label="Select all"
                  checked={allPicked}
                  ref={(el) => {
                    if (el) el.indeterminate = pickedVisible > 0 && !allPicked;
                  }}
                  onChange={toggleAll}
                />
                <span>
                  <span className="lg:hidden">Select all</span>
                  <span className="max-lg:hidden">Booking / Site</span>
                </span>
                <span className="max-lg:hidden">Date</span>
                <span className="max-lg:hidden">Time</span>
                <span className="text-center max-lg:hidden">Required</span>
                <span className="text-center max-lg:hidden">Allocated</span>
                <span className="whitespace-nowrap text-center max-lg:hidden">Open shifts</span>
                <span className="max-lg:hidden">Status</span>
              </div>
              {sections.map((x, i) =>
                x.rows.length ? (
                  <section key={i} className="space-y-2">
                    {x.title ? <h3 className="pt-1 text-base font-semibold">{x.title}</h3> : null}
                    <ul className="rounded-xl border border-hairline">{x.rows.map(row)}</ul>
                  </section>
                ) : x.empty && !search.trim() && site === 'all' ? (
                  <p key={i} className="px-3 py-2 text-sm text-muted-foreground">
                    {x.empty}
                  </p>
                ) : null
              )}
            </div>
          )}
        </div>

        {(extendTo && !conflicts) || conflicts ? (
          <div className="space-y-2 px-4 pb-3 sm:px-6">
            {conflicts ? (
              <>
                <BookingConflictList conflicts={conflicts} />
                <p className="text-sm text-muted-foreground">
                  Nothing has been added. Add those shifts with nobody on them, or leave them on the booking for now?
                </p>
              </>
            ) : (
              <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                Some selected bookings are after this rota ends. Adding them extends the rota to {fmtShortDate(extendTo)}.
              </p>
            )}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 border-t border-hairline px-4 py-3 text-sm sm:px-6">
          <Link href="/upcoming-bookings" className="font-medium text-primary underline underline-offset-4 hover:no-underline">
            Manage bookings
          </Link>
          {chosen.length ? (
            <p className="font-medium lg:border-l lg:border-border lg:pl-4" aria-live="polite">
              {plural(chosen.length, 'booking')} selected ·{' '}
              {openToAdd ? `${plural(openToAdd, 'open shift')} to add` : `${shifts(shiftsToAdd)} to add`}
              {hiddenPicked ? <span className="font-normal text-muted-foreground"> ({hiddenPicked} not shown here)</span> : null}
            </p>
          ) : null}
          <div className="ml-auto flex flex-wrap items-center justify-end gap-x-4 gap-y-2 max-sm:w-full">
            <p className="text-xs text-muted-foreground max-sm:w-full">Shifts remain drafts until you publish the rota.</p>
            <div className="flex gap-2 max-sm:w-full max-sm:[&>*]:flex-1">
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
                <>
                  <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
                    Cancel
                  </Button>
                  <Button type="button" disabled={busy || selected.length === 0} onClick={() => void add()}>
                    {busy ? 'Adding…' : 'Add to rota'}
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
