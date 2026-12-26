'use client';

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { toast } from '@/lib/toast';
import type { GeofenceMode } from '@/lib/types';
import { cn } from '@/lib/utils';

const RULES: { value: GeofenceMode; title: string; text: string }[] = [
  {
    value: 'onsite',
    title: 'Onsite',
    text: 'Staff must be inside the site’s radius, or scan its QR code, to clock in and to clock out.',
  },
  {
    value: 'flexible_clock_out',
    title: 'Flexible clock out',
    text: 'Staff must be inside the radius, or scan the QR code, to clock in. They can clock out from anywhere.',
  },
  {
    value: 'flexible',
    title: 'Flexible',
    text: 'Staff can clock in and out from anywhere. Their distance from the site is still recorded when GPS is available.',
  },
];

export function ClockRules({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const { data, error } = useQuery({
    queryKey: ['attendance', 'clock-rules'],
    queryFn: () => api.attendance.clockRules(),
  });
  const [picked, setPicked] = useState<GeofenceMode | null>(null);
  const [saving, setSaving] = useState(false);
  const value = picked ?? data?.geofence_mode;

  const save = async () => {
    if (!picked) return;
    setSaving(true);
    try {
      qc.setQueryData(['attendance', 'clock-rules'], await api.attendance.setClockRules({ geofence_mode: picked }));
      setPicked(null);
      toast.success('Clock-in rules saved');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save the rules.');
    } finally {
      setSaving(false);
    }
  };

  if (!data) {
    return (
      <p className="py-10 text-center text-sm text-muted-foreground">
        {error instanceof Error ? error.message : 'Loading…'}
      </p>
    );
  }

  return (
    <div className="max-w-2xl space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Where staff can clock in and out</h2>
        <p className="text-sm text-muted-foreground">
          Applies to every site that has a location. Sites without one, and clock-ins recorded by the office, are not
          checked.
        </p>
      </div>
      <fieldset disabled={!canEdit || saving} className="space-y-2">
        <legend className="sr-only">Clock-in rule</legend>
        {RULES.map((r) => (
          <label
            key={r.value}
            className={cn(
              'flex gap-3 rounded-lg border p-4',
              canEdit && 'cursor-pointer',
              value === r.value && 'border-primary bg-primary/5'
            )}
          >
            <input
              type="radio"
              name="geofence_mode"
              className="mt-1 size-4 shrink-0 accent-primary"
              checked={value === r.value}
              onChange={() => setPicked(r.value)}
            />
            <span>
              <span className="block text-sm font-medium">{r.title}</span>
              <span className="block text-sm text-muted-foreground">{r.text}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {canEdit ? (
        <Button disabled={saving || !picked || picked === data.geofence_mode} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
      ) : (
        <p className="text-xs text-muted-foreground">Only someone who can edit the company profile can change this.</p>
      )}
    </div>
  );
}
