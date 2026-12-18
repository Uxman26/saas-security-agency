'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { BookingConflictList } from '@/components/bookings/booking-conflicts';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { Textarea } from '@/components/ui/textarea';
import { TimeHmField } from '@/components/ui/time-hm-field';
import { useClients } from '@/hooks/use-clients';
import { useGuards } from '@/hooks/use-guards';
import { useSites } from '@/hooks/use-sites';
import { bookingConflicts, useRefreshUpcomingBookings } from '@/hooks/use-upcoming-bookings';
import { api } from '@/lib/api';
import { formatDateUK, localDateKey } from '@/lib/date-format';
import { toast, toastMutationError } from '@/lib/toast';
import type { UpcomingBooking, UpcomingBookingConflict } from '@/lib/types';
import { cn } from '@/lib/utils';

type Props = {
  /** The booking being changed; none for a new one. */
  booking?: UpcomingBooking | null;
  onClose: () => void;
};

function Req() {
  return <span className="text-destructive"> *</span>;
}

function minutesOf(hm: string): number {
  const [h, m] = hm.split(':').map(Number);
  return h * 60 + m;
}

/** Mount it when it opens, so it always starts from the booking it was given. */
export function BookingFormDialog({ booking, onClose }: Props) {
  const refresh = useRefreshUpcomingBookings();
  const { data: clients = [] } = useClients();
  const { data: sites = [] } = useSites();
  const { data: guards = [] } = useGuards();
  const { data: jobTitles = [] } = useQuery({
    queryKey: ['job-titles'],
    queryFn: () => api.jobTitles.list(),
    retry: false,
  });

  const [clientId, setClientId] = useState(booking?.client_id ? String(booking.client_id) : '');
  const [siteId, setSiteId] = useState(booking?.site_id ? String(booking.site_id) : '');
  const [title, setTitle] = useState(booking?.title ?? '');
  const [dates, setDates] = useState<string[]>(booking ? [booking.date] : []);
  const [start, setStart] = useState(booking?.shift_start ?? '09:00');
  const [end, setEnd] = useState(booking?.shift_end ?? '17:00');
  const [officers, setOfficers] = useState(String(booking?.officers_required ?? 1));
  const [role, setRole] = useState(booking?.role ?? '');
  const [breakMinutes, setBreakMinutes] = useState(String(booking?.break_minutes ?? 0));
  const [reference, setReference] = useState(booking?.client_reference ?? '');
  const [notes, setNotes] = useState(booking?.notes ?? '');
  const [guardIds, setGuardIds] = useState<number[]>(booking?.guard_ids ?? []);
  const [guardSearch, setGuardSearch] = useState('');
  const [error, setError] = useState('');
  const [conflicts, setConflicts] = useState<UpcomingBookingConflict[] | null>(null);
  const [saving, setSaving] = useState(false);

  const today = localDateKey();
  const officerCount = Math.floor(Number(officers)) || 0;
  const overnight = start !== end && minutesOf(end) <= minutesOf(start);

  // A site with no client set can be booked for anyone.
  const siteOptions = useMemo(
    () =>
      sites
        .filter((s) => !clientId || !s.client_id || String(s.client_id) === clientId)
        .map((s) => ({ value: String(s.id), label: s.name })),
    [sites, clientId]
  );
  const shownGuards = useMemo(() => {
    const q = guardSearch.trim().toLowerCase();
    const list = q ? guards.filter((g) => `${g.full_name} ${g.job_title ?? ''}`.toLowerCase().includes(q)) : guards;
    const picked = new Set(booking?.guard_ids ?? []);
    return [...list].sort(
      (a, b) => Number(picked.has(b.id)) - Number(picked.has(a.id)) || a.full_name.localeCompare(b.full_name)
    );
  }, [guards, guardSearch, booking]);

  /** Anything changed after a clash was shown has to be checked again. */
  const edited = () => {
    setConflicts(null);
    setError('');
  };

  const pickClient = (id: string) => {
    edited();
    setClientId(id);
    const site = sites.find((s) => String(s.id) === siteId);
    if (site?.client_id && String(site.client_id) !== id) setSiteId('');
  };

  const pickSite = (id: string) => {
    edited();
    setSiteId(id);
    const site = sites.find((s) => String(s.id) === id);
    if (!clientId && site?.client_id) setClientId(String(site.client_id));
  };

  const toggleGuard = (id: number) => {
    edited();
    setGuardIds((prev) => (prev.includes(id) ? prev.filter((g) => g !== id) : [...prev, id]));
  };

  const problem = (): string => {
    const brk = Number(breakMinutes || 0);
    if (!title.trim()) return 'Enter a booking title.';
    if (!dates.length) return 'Choose at least one date.';
    if (!booking && dates.some((d) => d < today)) return 'Bookings are for today or a future date.';
    if (start === end) return 'The shift must finish at a different time from when it starts.';
    if (officerCount < 1 || officerCount > 100) return 'Officers required must be between 1 and 100.';
    if (!Number.isInteger(brk) || brk < 0) return 'Enter the break in whole minutes.';
    if (brk >= (minutesOf(end) - minutesOf(start) + 1440) % 1440) return 'The break must be shorter than the shift.';
    if (guardIds.length > officerCount)
      return `You have allocated ${guardIds.length} officers but the booking needs ${officerCount}.`;
    return '';
  };

  const save = async (allowConflicts = false) => {
    const p = problem();
    setError(p);
    if (p) return;
    const body = {
      client_id: clientId ? Number(clientId) : null,
      site_id: siteId ? Number(siteId) : null,
      title: title.trim(),
      shift_start: start,
      shift_end: end,
      officers_required: officerCount,
      role: role.trim() || null,
      break_minutes: Number(breakMinutes || 0),
      notes: notes.trim() || null,
      client_reference: reference.trim() || null,
      guard_ids: guardIds,
      allow_conflicts: allowConflicts,
    };
    setSaving(true);
    try {
      if (booking) {
        await api.upcomingBookings.update(booking.id, { ...body, date: dates[0] });
        toast.success('Booking updated');
      } else {
        const made = await api.upcomingBookings.create({ ...body, dates });
        toast.success(made.length === 1 ? 'Booking added' : `${made.length} bookings added, one for each date`);
      }
      void refresh();
      onClose();
    } catch (err) {
      const found = bookingConflicts(err);
      if (found) setConflicts(found);
      else toastMutationError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{booking ? 'Edit booking' : 'New booking'}</DialogTitle>
          <DialogDescription>
            Record the work now. Add it to the rota for those dates when you make it.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Client</Label>
              <SearchableSelect
                value={clientId}
                onChange={pickClient}
                options={clients.map((c) => ({ value: String(c.id), label: c.name }))}
                noneOption={{ value: '', label: 'No client yet' }}
                placeholder="Select client (optional)"
                searchPlaceholder="Search clients…"
                emptyText="No matching clients"
              />
            </div>
            <div className="space-y-1.5">
              <Label>Site</Label>
              <SearchableSelect
                value={siteId}
                onChange={pickSite}
                options={siteOptions}
                noneOption={{ value: '', label: 'No site yet' }}
                placeholder="Select site (optional)"
                searchPlaceholder="Search sites…"
                emptyText={clientId ? 'No sites for this client' : 'No matching sites'}
              />
              {!siteId ? (
                <p className="text-xs text-muted-foreground">Optional now. Pick a site before adding it to a rota.</p>
              ) : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bk-title">Booking / event title<Req /></Label>
              <Input
                id="bk-title"
                value={title}
                maxLength={120}
                placeholder="e.g. Summer Gala"
                onChange={(e) => {
                  setError('');
                  setTitle(e.target.value);
                }}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bk-ref">Client booking reference</Label>
              <Input id="bk-ref" value={reference} maxLength={80} onChange={(e) => setReference(e.target.value)} />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-[auto_1fr]">
            <div className="space-y-1.5">
              <Label htmlFor={booking ? 'bk-date' : undefined}>{booking ? 'Booking date' : 'Booking date(s)'}<Req /></Label>
              {booking ? (
                <Input
                  id="bk-date"
                  type="date"
                  value={dates[0] ?? ''}
                  onChange={(e) => {
                    edited();
                    setDates(e.target.value ? [e.target.value] : []);
                  }}
                />
              ) : (
                <>
                  <Calendar
                    mode="multiple"
                    weekStartsOn={1}
                    className="rounded-lg border"
                    selected={dates.map((d) => new Date(`${d}T00:00:00`))}
                    disabled={{ before: new Date(`${today}T00:00:00`) }}
                    onSelect={(days) => {
                      edited();
                      setDates((days ?? []).map((d) => localDateKey(d)).sort());
                    }}
                  />
                  <p className="max-w-64 text-xs text-muted-foreground">
                    {dates.length === 0
                      ? 'Pick one date or several.'
                      : dates.length <= 3
                        ? dates.map(formatDateUK).join(', ')
                        : `${dates.length} dates, ${formatDateUK(dates[0])} to ${formatDateUK(dates[dates.length - 1])}`}
                  </p>
                </>
              )}
            </div>
            <div className="grid content-start gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Shift start<Req /></Label>
                <TimeHmField aria-label="Shift start" value={start} onChange={(v) => { edited(); setStart(v); }} />
              </div>
              <div className="space-y-1.5">
                <Label>Shift finish<Req /></Label>
                <TimeHmField aria-label="Shift finish" value={end} onChange={(v) => { edited(); setEnd(v); }} />
                {overnight ? <p className="text-xs text-muted-foreground">Finishes the next day.</p> : null}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bk-officers">Officers required<Req /></Label>
                <Input
                  id="bk-officers"
                  type="number"
                  min={1}
                  max={100}
                  step={1}
                  value={officers}
                  onChange={(e) => { edited(); setOfficers(e.target.value); }}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bk-break">Unpaid break (minutes)</Label>
                <Input
                  id="bk-break"
                  type="number"
                  min={0}
                  step={5}
                  value={breakMinutes}
                  onChange={(e) => { setError(''); setBreakMinutes(e.target.value); }}
                />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="bk-role">Staff role</Label>
                <Input
                  id="bk-role"
                  list="bk-roles"
                  value={role}
                  maxLength={80}
                  placeholder="e.g. Door Supervisor"
                  onChange={(e) => setRole(e.target.value)}
                />
                <datalist id="bk-roles">
                  {jobTitles.map((j) => (
                    <option key={j.id} value={j.name} />
                  ))}
                </datalist>
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label>Guard allocation (optional)</Label>
              <span
                className={cn(
                  'text-xs tabular-nums text-muted-foreground',
                  guardIds.length > officerCount && 'font-semibold text-destructive'
                )}
              >
                {guardIds.length} of {officerCount} allocated
              </span>
            </div>
            <div className="rounded-lg border">
              <div className="relative border-b">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  aria-label="Search staff"
                  className="border-0 pl-9 shadow-none focus-visible:ring-0"
                  placeholder="Search staff…"
                  value={guardSearch}
                  onChange={(e) => setGuardSearch(e.target.value)}
                />
              </div>
              <div className="grid max-h-44 gap-x-4 overflow-y-auto p-2 sm:grid-cols-2">
                {shownGuards.map((g) => {
                  const on = guardIds.includes(g.id);
                  return (
                    <label
                      key={g.id}
                      className={cn(
                        'flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-muted',
                        !on && guardIds.length >= officerCount && 'cursor-not-allowed opacity-50'
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={!on && guardIds.length >= officerCount}
                        onChange={() => toggleGuard(g.id)}
                      />
                      <span className="min-w-0 truncate">
                        {g.full_name}
                        {g.job_title ? <span className="text-muted-foreground"> · {g.job_title}</span> : null}
                      </span>
                    </label>
                  );
                })}
                {shownGuards.length === 0 ? (
                  <p className="px-1.5 py-3 text-sm text-muted-foreground">No matching staff</p>
                ) : null}
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Anyone not allocated here becomes a vacant shift on the rota, ready to fill later.
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="bk-notes">Special instructions / notes</Label>
            <Textarea id="bk-notes" rows={3} maxLength={4000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>

          {conflicts ? <BookingConflictList conflicts={conflicts} /> : null}
          {error ? (
            <p role="alert" className="text-sm font-medium text-destructive">
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Close
            </Button>
            {conflicts ? (
              <Button type="button" variant="secondary" disabled={saving} onClick={() => void save(true)}>
                Save anyway
              </Button>
            ) : null}
            <Button type="submit" disabled={saving || !!conflicts}>
              {saving ? 'Saving…' : booking ? 'Save changes' : 'Save booking'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
