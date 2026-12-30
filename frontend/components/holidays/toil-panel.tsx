'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { RecordAvatar } from '@/components/module-dashboard';
import { api } from '@/lib/api';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { formatDateUK, localDateKey } from '@/lib/date-format';
import type { HolidayStaffRow, ToilEntry } from '@/lib/types';

function hrs(n: number) {
  const v = Math.round(n * 100) / 100;
  return `${Number.isInteger(v) ? v : v.toFixed(2).replace(/0$/, '')} hrs`;
}

/**
 * Time off in lieu: hours earned (e.g. overtime) are logged here; hours taken are booked
 * as leave of type TOIL. The balance is earned minus taken, across all time.
 */
export function ToilPanel({
  staff,
  canCreate,
  canDelete,
  onBookToil,
  onChanged,
}: {
  staff: HolidayStaffRow[];
  canCreate: boolean;
  canDelete: boolean;
  onBookToil: () => void;
  onChanged: () => void;
}) {
  const [entries, setEntries] = useState<ToilEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [guardId, setGuardId] = useState('');
  const [earnedOn, setEarnedOn] = useState(localDateKey());
  const [hours, setHours] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    api.holidays
      .toil()
      .then(setEntries)
      .catch(() => toast.error('Could not load TOIL'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const balances = useMemo(
    () => staff.filter((s) => s.toil_earned_hours || s.toil_taken_hours),
    [staff]
  );
  const options = useMemo(() => staff.map((s) => ({ value: String(s.guard_id), label: s.name })), [staff]);

  const save = async () => {
    const h = parseFloat(hours);
    if (!guardId || !(h > 0)) {
      toast.error('Choose an employee and the hours earned');
      return;
    }
    setSaving(true);
    try {
      await api.holidays.addToil({
        guard_id: parseInt(guardId, 10),
        hours: h,
        earned_on: earnedOn,
        reason: reason.trim() || undefined,
      });
      toast.success('TOIL added');
      setOpen(false);
      load();
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not add TOIL');
    } finally {
      setSaving(false);
    }
  };

  const remove = (e: ToilEntry) =>
    toast.confirm(`Remove ${hrs(e.hours)} of TOIL for ${e.guard_name ?? 'this employee'}?`, async () => {
      try {
        await api.holidays.deleteToil(e.id);
        setEntries((x) => x.filter((r) => r.id !== e.id));
        onChanged();
        toast.success('TOIL removed');
      } catch {
        toast.error('Could not remove TOIL');
      }
    }, { label: 'Remove' });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Log extra hours as time off in lieu, then book it like holiday with the type “TOIL”.
        </p>
        {canCreate ? (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={onBookToil}>
              Book TOIL off
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setGuardId('');
                setEarnedOn(localDateKey());
                setHours('');
                setReason('');
                setOpen(true);
              }}
            >
              <Plus className="mr-1.5 size-4" />
              Add TOIL earned
            </Button>
          </div>
        ) : null}
      </div>

      <div className="rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Employee</TableHead>
              <TableHead className="text-center">Earned</TableHead>
              <TableHead className="text-center">Taken</TableHead>
              <TableHead className="text-center">Balance</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {balances.length === 0 ? (
              <TableRow>
                <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">
                  No TOIL recorded yet.
                </TableCell>
              </TableRow>
            ) : (
              balances.map((s) => (
                <TableRow key={s.guard_id}>
                  <TableCell>
                    <span className="flex items-center gap-2 font-medium">
                      <RecordAvatar name={s.name} className="size-7 text-[10px]" />
                      {s.name}
                    </span>
                  </TableCell>
                  <TableCell className="text-center">{hrs(s.toil_earned_hours)}</TableCell>
                  <TableCell className="text-center">{hrs(s.toil_taken_hours)}</TableCell>
                  <TableCell
                    className={cn('text-center font-semibold', s.toil_balance_hours < 0 && 'text-red-600')}
                  >
                    {hrs(s.toil_balance_hours)}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <div>
        <h3 className="mb-2 text-sm font-semibold">TOIL earned</h3>
        <div className="rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Employee</TableHead>
                <TableHead>Hours</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead className="w-12" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-6 text-center">
                    <Loader2 className="mx-auto size-4 animate-spin text-muted-foreground" />
                  </TableCell>
                </TableRow>
              ) : entries.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-6 text-center text-muted-foreground">
                    Nothing logged.
                  </TableCell>
                </TableRow>
              ) : (
                entries.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell>{formatDateUK(e.earned_on)}</TableCell>
                    <TableCell className="font-medium">{e.guard_name ?? '—'}</TableCell>
                    <TableCell>{hrs(e.hours)}</TableCell>
                    <TableCell className="max-w-72 truncate text-muted-foreground">{e.reason || '—'}</TableCell>
                    <TableCell>
                      {canDelete ? (
                        <Button variant="ghost" size="icon" className="size-8" aria-label="Remove" onClick={() => remove(e)}>
                          <Trash2 className="size-4" />
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add TOIL earned</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>Employee</Label>
              <SearchableSelect
                value={guardId}
                options={options}
                onChange={setGuardId}
                placeholder="Choose an employee"
                searchPlaceholder="Search employees…"
                emptyText="No matching employees"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Date earned</Label>
                <Input type="date" value={earnedOn} onChange={(e) => setEarnedOn(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label>Hours</Label>
                <Input type="number" min={0} step="0.25" value={hours} onChange={(e) => setHours(e.target.value)} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Reason</Label>
              <Input value={reason} placeholder="e.g. Covered extra night shift" onChange={(e) => setReason(e.target.value)} />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button onClick={save} disabled={saving}>
                {saving ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : null}
                Add
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
