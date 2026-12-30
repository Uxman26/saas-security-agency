'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { MapPin } from 'lucide-react';
import { ProtectedRoute } from '@/components/protected-route';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/auth-context';
import { api } from '@/lib/api';
import { formatDateTimeUK, formatDateUK } from '@/lib/date-format';
import { homePathForRole } from '@/lib/nav-modules';
import type { ClockQrShift } from '@/lib/types';

/** The phone's position if it gives one quickly. The QR code is enough without it. */
function currentPosition(): Promise<GeolocationPosition | null> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    // The browser's own timeout does not run while it waits for the permission answer.
    const giveUp = setTimeout(() => resolve(null), 8000);
    const done = (p: GeolocationPosition | null) => {
      clearTimeout(giveUp);
      resolve(p);
    };
    navigator.geolocation.getCurrentPosition(done, () => done(null), {
      enableHighAccuracy: true,
      timeout: 6000,
      maximumAge: 30_000,
    });
  });
}

function Shift({ shift, token, onDone }: { shift: ClockQrShift; token: string; onDone: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [needsReason, setNeedsReason] = useState(false);
  const [reason, setReason] = useState('');
  const off = Boolean(shift.booked_at);

  const book = async () => {
    setBusy(true);
    setError('');
    try {
      const pos = await currentPosition();
      await api.attendance.bookWithQr({
        assignment_id: shift.assignment_id,
        book_off: off,
        site_qr_token: token,
        note: reason.trim() || undefined,
        ...(pos && {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy_m: pos.coords.accuracy,
          captured_at: new Date(pos.timestamp).toISOString(),
        }),
      });
      setNeedsReason(false);
      setReason('');
      await onDone();
    } catch (e) {
      if ((e as { code?: string })?.code === 'reason_required') setNeedsReason(true);
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border p-4">
      <p className="font-medium tabular-nums">
        {formatDateUK(shift.date)}, {shift.shift_start || '?'}–{shift.shift_end || '?'}
      </p>
      {shift.booked_at ? <p className="text-sm">Clocked in: {formatDateTimeUK(shift.booked_at)}</p> : null}
      {shift.booked_off_at ? <p className="text-sm">Clocked out: {formatDateTimeUK(shift.booked_off_at)}</p> : null}
      {needsReason ? (
        <div className="space-y-1">
          <Label htmlFor={`reason-${shift.assignment_id}`}>Reason</Label>
          <Textarea
            id={`reason-${shift.assignment_id}`}
            rows={2}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {shift.booked_off_at ? null : (
        <Button
          className="h-12 w-full text-base"
          disabled={busy || (needsReason && !reason.trim())}
          onClick={() => void book()}
        >
          {busy ? 'Please wait…' : off ? 'Clock out' : 'Clock in'}
        </Button>
      )}
    </div>
  );
}

function ClockCard() {
  const token = String(useParams().token || '');
  const { user } = useAuth();
  const { data, error, refetch } = useQuery({
    queryKey: ['clock-qr', token, user?.id],
    queryFn: () => api.attendance.siteQr(token),
    retry: false,
  });

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <MapPin className="size-5 shrink-0 text-primary" />
            <span className="min-w-0 break-words">{data?.site_name ?? 'Clock in'}</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error.message}
            </p>
          ) : !data ? (
            <p className="text-sm text-muted-foreground">Loading your shifts…</p>
          ) : data.shifts.length ? (
            data.shifts.map((s) => <Shift key={s.assignment_id} shift={s} token={token} onDone={refetch} />)
          ) : (
            <p className="text-sm text-muted-foreground">
              You have no shift at this site today. Contact your manager if that is not right.
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            Signed in as {user?.full_name || user?.email}.{' '}
            <Link className="underline" href={homePathForRole(user?.role)}>
              Open ControlOps
            </Link>
          </p>
        </CardContent>
      </Card>
    </main>
  );
}

export default function ClockPage() {
  return (
    <ProtectedRoute>
      <ClockCard />
    </ProtectedRoute>
  );
}
