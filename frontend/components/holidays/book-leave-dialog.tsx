'use client';

import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { api } from '@/lib/api';
import { toast } from '@/lib/toast';
import { localDateKey } from '@/lib/date-format';
import type { HolidayStaffRow, LeaveConflict } from '@/lib/types';
import { amountText, withEmbargoOverride } from './holiday-utils';

export function BookLeaveDialog({
  open,
  onOpenChange,
  staff,
  onSaved,
  defaultKind = 'annual_leave',
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  staff: HolidayStaffRow[];
  onSaved: () => void;
  defaultKind?: 'annual_leave' | 'toil';
}) {
  const [guardId, setGuardId] = useState('');
  const [kind, setKind] = useState<'annual_leave' | 'toil'>(defaultKind);
  const [start, setStart] = useState(localDateKey());
  const [end, setEnd] = useState(localDateKey());
  const [hours, setHours] = useState('');
  const [status, setStatus] = useState<'approved' | 'pending'>('approved');
  const [notes, setNotes] = useState('');
  const [checked, setChecked] = useState<{ key: string; conflicts: LeaveConflict[] }>({ key: '', conflicts: [] });
  const [saving, setSaving] = useState(false);

  // The parent re-keys this dialog on every open, so the form starts fresh without a reset effect.

  const person = useMemo(() => staff.find((s) => String(s.guard_id) === guardId), [staff, guardId]);
  const options = useMemo(() => staff.map((s) => ({ value: String(s.guard_id), label: s.name })), [staff]);

  const dayCount = start && end && end >= start ? Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1 : 0;
  const estimate = person ? (hours ? parseFloat(hours) || 0 : dayCount * person.hours_per_day) : 0;
  const balance = person ? (kind === 'toil' ? person.toil_balance_hours : person.remaining_hours) : 0;

  // Warn about embargoes while the dates are being picked, not only on save.
  const checkKey = open && guardId && start && end && end >= start ? `${guardId}|${start}|${end}` : '';
  useEffect(() => {
    if (!checkKey) return;
    const [g, s, e] = checkKey.split('|');
    let live = true;
    api.holidays
      .check(parseInt(g, 10), s, e)
      .then((c) => live && setChecked({ key: checkKey, conflicts: c }))
      .catch(() => live && setChecked({ key: checkKey, conflicts: [] }));
    return () => {
      live = false;
    };
  }, [checkKey]);
  const conflicts = checkKey && checked.key === checkKey ? checked.conflicts : [];

  const save = async () => {
    if (!guardId) {
      toast.error('Choose an employee');
      return;
    }
    if (!start || !end || end < start) {
      toast.error('Check the dates');
      return;
    }
    setSaving(true);
    await withEmbargoOverride(async (override) => {
      await api.holidays.book({
        guard_id: parseInt(guardId, 10),
        kind,
        start_date: start,
        end_date: end,
        hours: hours ? parseFloat(hours) : undefined,
        status,
        notes: notes.trim() || undefined,
        override,
      });
      toast.success(status === 'pending' ? 'Request added' : kind === 'toil' ? 'TOIL booked' : 'Holiday booked');
      onOpenChange(false);
      onSaved();
    }, 'Could not book this leave');
    setSaving(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Book leave</DialogTitle>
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
              <Label>Type</Label>
              <Select value={kind} onValueChange={(v) => setKind(v as typeof kind)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="annual_leave">Holiday</SelectItem>
                  <SelectItem value="toil">TOIL (time off in lieu)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Status</Label>
              <Select value={status} onValueChange={(v) => setStatus(v as typeof status)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="approved">Approved</SelectItem>
                  <SelectItem value="pending">Pending request</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>From</Label>
              <Input
                type="date"
                value={start}
                onChange={(e) => {
                  setStart(e.target.value);
                  if (end < e.target.value) setEnd(e.target.value);
                }}
              />
            </div>
            <div className="space-y-1.5">
              <Label>To</Label>
              <Input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Hours (optional)</Label>
            <Input
              type="number"
              min={0}
              step="0.25"
              value={hours}
              onChange={(e) => setHours(e.target.value)}
              placeholder={person ? `${dayCount} × ${person.hours_per_day} hrs average day` : 'Average working day × days'}
            />
          </div>
          {person ? (
            <p className="text-xs text-muted-foreground">
              Uses {amountText(estimate, person.unit, person.hours_per_day)}.{' '}
              {kind === 'toil' ? 'TOIL balance' : 'Remaining'} afterwards:{' '}
              <span className={balance - estimate < 0 ? 'font-semibold text-red-600' : 'font-semibold text-foreground'}>
                {amountText(balance - estimate, person.unit, person.hours_per_day)}
              </span>
            </p>
          ) : null}
          {conflicts.length ? (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
              {conflicts.map((c) => (
                <p key={c.embargo_id} className="flex items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                  {c.message}
                </p>
              ))}
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label>Notes</Label>
            <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button onClick={save} disabled={saving}>
              {saving ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : null}
              Book
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
