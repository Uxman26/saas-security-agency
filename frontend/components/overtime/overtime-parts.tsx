'use client';

import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Clock, X } from 'lucide-react';
import { Pill } from '@/components/module-dashboard';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { TimeHmField } from '@/components/ui/time-hm-field';
import { api } from '@/lib/api';
import { formatDateUK, formatDateTimeUK } from '@/lib/date-format';
import { elapsedFromStart } from '@/lib/rota-shifts-utils';
import { toast, toastMutationError } from '@/lib/toast';
import type { OvertimeRequest } from '@/lib/types';

/** 30 → "30m", 90 → "1h 30m". */
export function otMins(m?: number | null): string {
  const n = Math.max(0, Math.round(Number(m) || 0));
  const h = Math.floor(n / 60);
  const r = n % 60;
  if (h && r) return `${h}h ${r}m`;
  return h ? `${h}h` : `${r}m`;
}

/** 8.75 → "8h 45m". */
export function otHours(h?: number | null): string {
  return otMins(Math.round((Number(h) || 0) * 60));
}

/** Minutes of overtime from `base` to `end` on a shift starting at `start`, overnight-safe. */
export function otMinutesBetween(start: string, base: string, end: string): number {
  return elapsedFromStart(start, end) - elapsedFromStart(start, base, true);
}

export function OvertimeStatusPill({ r }: { r: Pick<OvertimeRequest, 'status' | 'payroll_review'> }) {
  if (r.status === 'approved') return <Pill tone="positive" dot>Approved</Pill>;
  if (r.status === 'rejected')
    return (
      <span className="inline-flex flex-wrap items-center gap-1">
        <Pill tone="danger" dot>Rejected</Pill>
        {r.payroll_review ? <Pill tone="warning">Payroll review</Pill> : null}
      </span>
    );
  if (r.status === 'cancelled') return <Pill tone="muted">Cancelled</Pill>;
  return <Pill tone="warning" dot>Pending</Pill>;
}

function Row({ label, children, strong }: { label: string; children: React.ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-hairline py-2 last:border-0">
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className={strong ? 'text-sm font-semibold text-right' : 'text-sm text-right'}>{children}</span>
    </div>
  );
}

/** Review one request: check the times, amend the finish, then approve or reject. */
export function OvertimeReviewDialog({
  request: r,
  open,
  onOpenChange,
  canDecide,
  onDone,
}: {
  request: OvertimeRequest | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  canDecide: boolean;
  onDone: (r: OvertimeRequest) => void;
}) {
  const [end, setEnd] = useState('');
  const [note, setNote] = useState('');
  const [bill, setBill] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!r) return;
    setEnd(r.approved_end || r.requested_end);
    setNote('');
    setBill(false);
    setRejecting(false);
  }, [r]);

  const start = r?.shift_start || '00:00';
  const mins = useMemo(() => (r ? otMinutesBetween(start, r.base_end, end) : 0), [r, start, end]);
  if (!r) return null;
  const pending = r.status === 'pending';
  const amended = end !== r.requested_end;
  const originalMins = Math.round(r.original_hours * 60);
  const clockGap =
    r.clock_out && r.requested_end ? otMinutesBetween(start, r.clock_out, r.requested_end) : null;

  const approve = async () => {
    if (mins <= 0) {
      toast.warning(`The approved finish must be after ${r.base_end}`);
      return;
    }
    if (!note.trim()) {
      toast.warning('Give a reason for approving the overtime');
      return;
    }
    setBusy(true);
    try {
      const out = await api.overtimeRequests.approve(r.id, {
        approved_end: amended ? end : undefined,
        bill_client: bill,
        note: note.trim(),
      });
      toast.success(`Overtime approved: +${otMins(out.approved_minutes)} for ${out.guard_name}`);
      onDone(out);
    } catch (e) {
      toastMutationError(e);
    } finally {
      setBusy(false);
    }
  };

  const reject = async () => {
    if (!note.trim()) {
      toast.warning('Give a reason for rejecting the overtime');
      return;
    }
    setBusy(true);
    try {
      const out = await api.overtimeRequests.reject(r.id, note.trim());
      toast.success('Overtime rejected');
      onDone(out);
    } catch (e) {
      toastMutationError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Clock className="size-5 text-primary" />
            Overtime request
          </DialogTitle>
          <DialogDescription>
            {r.guard_name} requested {otMins(r.requested_minutes)} of overtime.
          </DialogDescription>
        </DialogHeader>

        <div className="rounded-lg bg-muted/50 p-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-semibold uppercase">{r.site_name || '—'}</p>
              <p className="text-sm text-muted-foreground">{formatDateUK(r.shift_date)}</p>
            </div>
            <OvertimeStatusPill r={r} />
          </div>
        </div>

        <div>
          <Row label="Scheduled shift" strong>
            {r.shift_start} – {r.scheduled_end}
          </Row>
          {r.base_end !== r.scheduled_end ? (
            <Row label="Already recorded overtime to">{r.base_end}</Row>
          ) : null}
          <Row label="Clock out on record">
            {r.clock_out ? (
              <span className={clockGap != null && clockGap > 5 ? 'text-warning font-medium' : ''}>
                {r.clock_out}
                {clockGap != null && clockGap > 5 ? ` (${otMins(clockGap)} before the requested finish)` : ''}
              </span>
            ) : (
              <span className="text-muted-foreground">Not clocked out</span>
            )}
          </Row>
          <Row label="Requested finish" strong>
            {r.requested_end}
          </Row>
          <Row label="Requested overtime">
            <span className="font-semibold text-primary">+{otMins(r.requested_minutes)}</span>
          </Row>
          <Row label="Reason">
            <span className="whitespace-pre-wrap">{r.reason}</span>
          </Row>
          <Row label="Original hours">{otMins(originalMins)}</Row>
          <Row label={pending ? 'Revised hours' : 'Approved hours'}>
            {otMins(originalMins + Math.max(0, pending ? mins : r.approved_minutes ?? 0))}
          </Row>
          {!pending && r.status !== 'cancelled' ? (
            <>
              {r.status === 'approved' ? (
                <>
                  <Row label="Approved overtime" strong>
                    +{otMins(r.approved_minutes)} (to {r.approved_end})
                  </Row>
                  <Row label="Client billed">{r.bill_client ? 'Yes' : 'No'}</Row>
                </>
              ) : null}
              <Row label={r.status === 'approved' ? 'Approved by' : 'Rejected by'}>
                {r.reviewed_by_name || '—'}
                {r.reviewed_at ? ` · ${formatDateTimeUK(r.reviewed_at)}` : ''}
              </Row>
              {r.review_note ? (
                <Row label={r.status === 'rejected' ? 'Reason' : 'Remarks'}>
                  <span className="whitespace-pre-wrap">{r.review_note}</span>
                </Row>
              ) : null}
            </>
          ) : null}
        </div>

        {pending && canDecide ? (
          <div className="space-y-4 border-t pt-4">
            {!rejecting ? (
              <>
                <div className="grid grid-cols-2 items-end gap-3">
                  <div className="space-y-1.5">
                    <Label>Approved finish</Label>
                    <TimeHmField value={end} onChange={setEnd} aria-label="Approved finish" />
                  </div>
                  <p className="pb-2 text-sm">
                    <span className={mins > 0 ? 'font-semibold text-success' : 'font-semibold text-danger'}>
                      {mins > 0 ? `+${otMins(mins)}` : 'Before shift end'}
                    </span>
                    {amended && mins > 0 ? <span className="text-muted-foreground"> (amended)</span> : null}
                  </p>
                </div>
                <label className="flex items-start justify-between gap-3 rounded-lg border p-3">
                  <span>
                    <span className="block text-sm font-medium">Bill client for this overtime</span>
                    <span className="block text-xs text-muted-foreground">
                      Staff are paid either way. Tick only if the client has agreed to pay for it.
                    </span>
                  </span>
                  <Switch checked={bill} onCheckedChange={setBill} />
                </label>
              </>
            ) : (
              <p className="flex items-start gap-2 rounded-lg bg-warning-soft p-3 text-xs text-warning">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                Rejecting keeps the shift&apos;s approved hours as they are and sends the time to payroll for review. It
                does not override legal wage obligations.
              </p>
            )}
            <div className="space-y-1.5">
              <Label>{rejecting ? 'Reason for rejecting (required)' : 'Reason for approving (required)'}</Label>
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={1000} />
            </div>
          </div>
        ) : null}

        {r.history.length ? (
          <details className="rounded-lg border px-3 py-2 text-sm">
            <summary className="cursor-pointer font-medium">History ({r.history.length})</summary>
            <ul className="mt-2 space-y-1.5">
              {r.history.map((h, i) => (
                <li key={i} className="text-xs">
                  <span className="font-semibold capitalize">{h.action.replace('_', ' ')}</span>
                  {h.by_name ? ` by ${h.by_name}` : ''} · {formatDateTimeUK(h.at)}
                  {h.detail ? <span className="block text-muted-foreground">{h.detail}</span> : null}
                </li>
              ))}
            </ul>
          </details>
        ) : null}

        {pending && canDecide ? (
          <DialogFooter className="gap-2 sm:justify-between">
            {rejecting ? (
              <>
                <Button variant="ghost" onClick={() => setRejecting(false)} disabled={busy}>
                  Back
                </Button>
                <Button variant="destructive" onClick={() => void reject()} disabled={busy}>
                  <X className="mr-1.5 size-4" />
                  {busy ? 'Rejecting…' : 'Reject request'}
                </Button>
              </>
            ) : (
              <>
                <Button
                  variant="outline"
                  className="border-danger/50 text-danger hover:bg-danger-soft hover:text-danger"
                  onClick={() => setRejecting(true)}
                  disabled={busy}
                >
                  Reject request
                </Button>
                <Button className="bg-emerald-700 text-white hover:bg-emerald-800" onClick={() => void approve()} disabled={busy || mins <= 0 || !note.trim()}>
                  <Check className="mr-1.5 size-4" />
                  {busy ? 'Approving…' : amended ? 'Approve amended overtime' : 'Approve overtime'}
                </Button>
              </>
            )}
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** Staff: ask for overtime on one of their shifts. */
export function RequestOvertimeDialog({
  shift,
  open,
  onOpenChange,
  onDone,
}: {
  shift: {
    assignment_id: number;
    site_name: string;
    date: string;
    shift_start: string;
    shift_end: string;
    guard_name?: string;
    /** Clock-out, HH:MM, used as the starting finish time. */
    clock_out?: string | null;
  } | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onDone: (r: OvertimeRequest) => void;
}) {
  const [end, setEnd] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!shift) return;
    setEnd(shift.clock_out || shift.shift_end);
    setReason('');
  }, [shift]);

  if (!shift) return null;
  const mins = otMinutesBetween(shift.shift_start, shift.shift_end, end);

  const submit = async () => {
    if (mins <= 0) {
      toast.warning(`Your finish time must be after the end of the shift (${shift.shift_end})`);
      return;
    }
    if (!reason.trim()) {
      toast.warning('Give a reason for the overtime');
      return;
    }
    setBusy(true);
    try {
      const out = await api.overtimeRequests.create({
        assignment_id: shift.assignment_id,
        actual_end: end,
        reason: reason.trim(),
      });
      toast.success('Overtime request sent for approval');
      onDone(out);
    } catch (e) {
      toastMutationError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Request overtime</DialogTitle>
          <DialogDescription>Overtime is paid once a manager approves it. You can track the request here.</DialogDescription>
        </DialogHeader>
        <div className="rounded-lg bg-muted/50 p-3">
          <p className="font-semibold uppercase">{shift.site_name}</p>
          <p className="text-sm text-muted-foreground">{formatDateUK(shift.date)}</p>
        </div>
        <div>
          <Row label="Scheduled shift" strong>
            {shift.shift_start} – {shift.shift_end}
          </Row>
          {shift.clock_out ? <Row label="You clocked out at">{shift.clock_out}</Row> : null}
        </div>
        <div className="grid grid-cols-2 items-end gap-3">
          <div className="space-y-1.5">
            <Label>Actual end time</Label>
            <TimeHmField value={end} onChange={setEnd} aria-label="Actual end time" />
          </div>
          <p className="pb-2 text-sm">
            Requested overtime{' '}
            <span className={mins > 0 ? 'font-semibold text-primary' : 'font-semibold text-danger'}>
              {mins > 0 ? `+${otMins(mins)}` : '—'}
            </span>
          </p>
        </div>
        <div className="space-y-1.5">
          <Label>Reason (required)</Label>
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            maxLength={1000}
            placeholder="e.g. Client requested additional security coverage."
          />
        </div>
        <DialogFooter>
          <Button className="w-full" onClick={() => void submit()} disabled={busy || mins <= 0 || !reason.trim()}>
            {busy ? 'Sending…' : 'Submit overtime request'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
