'use client';

import { useMemo, useState } from 'react';
import { addDays, differenceInCalendarDays } from 'date-fns';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { MAX_ROTA_DAYS, applyRotaPeriod, countRotaShifts } from '@/lib/rota-period';
import { dateKey, fmtShortDate, isAttendanceMarked, parseDateKey } from '@/lib/rota-shifts-utils';
import type { RotaJsState } from '@/lib/rota-shifts-types';
import { toast } from '@/lib/toast';

export type RotaDetailsInput = { name: string; startDate: string; dayCount: number; moveShifts: boolean };

const isDateKey = (v: string) => /^[12]\d{3}-\d{2}-\d{2}$/.test(v);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Rota name, dates and length in one place. Mount it only while open, so it starts fresh. */
export function RotaDetailsDialog({
  state,
  hasPublished,
  onSave,
  onClose,
}: {
  state: RotaJsState;
  hasPublished: boolean;
  onSave: (input: RotaDetailsInput) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(state.rotaName || '');
  const [start, setStart] = useState(state.days[0]);
  const [end, setEnd] = useState(state.days[state.days.length - 1]);
  const [daysText, setDaysText] = useState(String(state.days.length));
  const [moveShifts, setMoveShifts] = useState(false);
  const [busy, setBusy] = useState(false);

  const datesOk = isDateKey(start) && isDateKey(end);
  const dayCount = datesOk ? differenceInCalendarDays(parseDateKey(end), parseDateKey(start)) + 1 : 0;
  const error = !name.trim()
    ? 'Please enter a rota name.'
    : !datesOk
      ? 'Please choose a start and end date.'
      : dayCount < 1
        ? 'The end date must be on or after the start date.'
        : dayCount > MAX_ROTA_DAYS
          ? `A rota can be up to ${MAX_ROTA_DAYS} days long.`
          : Number(daysText) !== dayCount
            ? `Number of days must be between 1 and ${MAX_ROTA_DAYS}.`
            : null;

  const startChanged = start !== state.days[0];
  const periodChanged = startChanged || dayCount !== state.days.length;
  const totalShifts = useMemo(() => countRotaShifts(state.shifts), [state.shifts]);
  // Attendance belongs to the day it happened, so marked shifts cannot be re-dated.
  const hasAttendance = useMemo(
    () => Object.values(state.attendance).some((a) => isAttendanceMarked(a?.status)),
    [state.attendance]
  );
  const move = moveShifts && startChanged && !hasAttendance;
  const removed = useMemo(
    () =>
      error || !periodChanged ? 0 : totalShifts - countRotaShifts(applyRotaPeriod(state, start, dayCount, move).shifts),
    [error, periodChanged, totalShifts, state, start, dayCount, move]
  );

  const changeStart = (v: string) => {
    setStart(v);
    // Moving the start keeps the length, so the end follows.
    const n = Number(daysText);
    if (isDateKey(v) && Number.isInteger(n) && n >= 1 && n <= MAX_ROTA_DAYS) {
      setEnd(dateKey(addDays(parseDateKey(v), n - 1)));
    }
  };
  const changeEnd = (v: string) => {
    setEnd(v);
    if (!isDateKey(v) || !isDateKey(start)) return;
    const n = differenceInCalendarDays(parseDateKey(v), parseDateKey(start)) + 1;
    if (n >= 1) setDaysText(String(n));
  };
  const changeDays = (v: string) => {
    setDaysText(v);
    const n = Number(v);
    if (isDateKey(start) && Number.isInteger(n) && n >= 1 && n <= MAX_ROTA_DAYS) {
      setEnd(dateKey(addDays(parseDateKey(start), n - 1)));
    }
  };

  const submit = async () => {
    if (error || busy) return;
    if (!periodChanged && name.trim() === state.rotaName) {
      onClose();
      return;
    }
    setBusy(true);
    try {
      await onSave({ name: name.trim(), startDate: start, dayCount, moveShifts: move });
      toast.success('Rota updated');
      onClose();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Rota could not be updated');
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent showCloseButton className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit rota</DialogTitle>
          <DialogDescription>Change the rota name, dates or number of days.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="rota-edit-name">Rota name</Label>
            <Input id="rota-edit-name" value={name} disabled={busy} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="rota-edit-start">Start date</Label>
              <Input id="rota-edit-start" type="date" value={start} disabled={busy} onChange={(e) => changeStart(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rota-edit-end">End date</Label>
              <Input id="rota-edit-end" type="date" min={start} value={end} disabled={busy} onChange={(e) => changeEnd(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rota-edit-days">Number of days</Label>
            <Input
              id="rota-edit-days"
              type="number"
              min={1}
              max={MAX_ROTA_DAYS}
              value={daysText}
              disabled={busy}
              onChange={(e) => changeDays(e.target.value)}
            />
          </div>
          {error ? (
            <p role="alert" className="text-sm text-destructive">{error}</p>
          ) : (
            <p className="text-xs text-muted-foreground">
              {fmtShortDate(start)} – {fmtShortDate(end)} · {plural(dayCount, 'day')}
            </p>
          )}

          {startChanged && totalShifts > 0 ? (
            <fieldset className="space-y-2 rounded-md border p-3 text-sm" disabled={busy}>
              <legend className="px-1 text-xs font-medium text-muted-foreground">
                {plural(totalShifts, 'shift')} on this rota
              </legend>
              <label className="flex items-start gap-2.5">
                <input
                  type="radio"
                  name="rota-edit-shifts"
                  className="mt-0.5 size-4 accent-primary"
                  checked={!move}
                  onChange={() => setMoveShifts(false)}
                />
                <span>Keep shifts on their current dates</span>
              </label>
              <label className="flex items-start gap-2.5">
                <input
                  type="radio"
                  name="rota-edit-shifts"
                  className="mt-0.5 size-4 accent-primary"
                  checked={move}
                  disabled={hasAttendance}
                  onChange={() => setMoveShifts(true)}
                />
                <span className={hasAttendance ? 'text-muted-foreground' : undefined}>
                  Move shifts with the rota
                  <span className="block text-xs text-muted-foreground">
                    {hasAttendance
                      ? 'Not available: attendance is already recorded on this rota.'
                      : 'Shifts on day 1 stay on day 1, and so on.'}
                  </span>
                </span>
              </label>
            </fieldset>
          ) : null}
          {removed > 0 ? (
            <p role="alert" className="text-sm font-medium text-destructive">
              {plural(removed, 'shift')} outside the new dates will be removed, with any attendance on them.
            </p>
          ) : null}
          {hasPublished && (removed > 0 || (move && totalShifts > 0)) ? (
            <p className="text-xs text-muted-foreground">
              This rota has published shifts. Staff will be notified of the changes.
            </p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant={removed > 0 ? 'destructive' : 'default'} disabled={busy || !!error}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              {removed > 0 ? `Save and remove ${plural(removed, 'shift')}` : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
