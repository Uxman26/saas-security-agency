'use client';

import { useState } from 'react';
import type { useForm } from 'react-hook-form';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { TimeHmField } from '@/components/ui/time-hm-field';
import { classifyShiftType } from '@/lib/rota-shifts-types';
import type { AssignmentFormData } from '@/lib/validation';

export type AssignmentShiftType = 'morning' | 'afternoon' | 'evening' | 'night' | 'weekend';

export function AssignmentForm({
  form,
  guards,
  sites,
  onSubmit,
  isPending,
  submitLabel,
}: {
  form: ReturnType<typeof useForm<AssignmentFormData>>;
  guards: { id: number; full_name: string }[];
  sites: { id: number; name: string }[];
  onSubmit: (data: AssignmentFormData) => void;
  isPending: boolean;
  submitLabel: string;
}) {
  const { register, handleSubmit, setValue, watch, formState: { errors } } = form;
  const guardId = watch('guard_id');
  const siteId = watch('site_id');
  const shiftType = watch('shift_type');
  const shiftStart = watch('shift_start') || '';
  const shiftEnd = watch('shift_end') || '';
  // Manual type picks (e.g. weekend) stick until times move away from the last auto value.
  const [shiftTypeTouched, setShiftTypeTouched] = useState(() => {
    const auto = classifyShiftType(shiftStart, shiftEnd);
    return Boolean(shiftType && shiftType !== auto);
  });

  const applyTimes = (patch: { shift_start?: string; shift_end?: string }) => {
    const nextStart = patch.shift_start ?? shiftStart;
    const nextEnd = patch.shift_end ?? shiftEnd;
    const prevAuto = classifyShiftType(shiftStart, shiftEnd);
    const auto = classifyShiftType(nextStart, nextEnd);
    if (patch.shift_start !== undefined) {
      setValue('shift_start', patch.shift_start, { shouldValidate: true });
    }
    if (patch.shift_end !== undefined) {
      setValue('shift_end', patch.shift_end, { shouldValidate: true });
    }
    if (!auto) return;
    const followAuto = !shiftTypeTouched || !shiftType || shiftType === prevAuto;
    if (followAuto) {
      setValue('shift_type', auto, { shouldValidate: true });
    }
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1">
          <Label>Staff <span className="text-destructive">*</span></Label>
          <SearchableSelect
            value={guardId?.toString() || ''}
            onChange={(v) => setValue('guard_id', parseInt(v))}
            options={guards.map((g) => ({ value: String(g.id), label: g.full_name }))}
            placeholder="Select staff"
            searchPlaceholder="Search staff…"
            emptyText="No matching staff"
          />
          {errors.guard_id && <p className="text-xs text-destructive">{errors.guard_id.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Site <span className="text-destructive">*</span></Label>
          <SearchableSelect
            value={siteId?.toString() || ''}
            onChange={(v) => setValue('site_id', parseInt(v))}
            options={sites.map((s) => ({ value: String(s.id), label: s.name }))}
            placeholder="Select site"
            searchPlaceholder="Search sites…"
            emptyText="No matching sites"
          />
          {errors.site_id && <p className="text-xs text-destructive">{errors.site_id.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Date <span className="text-destructive">*</span></Label>
          <Input type="date" {...register('date')} />
          {errors.date && <p className="text-xs text-destructive">{errors.date.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Shift Type</Label>
          <Select
            value={shiftType || ''}
            onValueChange={(v) => {
              setShiftTypeTouched(true);
              setValue('shift_type', v as AssignmentShiftType);
            }}
          >
            <SelectTrigger>
              <SelectValue placeholder="Select type" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="morning">Morning</SelectItem>
              <SelectItem value="afternoon">Afternoon</SelectItem>
              <SelectItem value="evening">Evening</SelectItem>
              <SelectItem value="night">Night</SelectItem>
              <SelectItem value="weekend">Weekend</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label>Shift Start</Label>
          <TimeHmField
            aria-label="Shift start"
            value={shiftStart || '00:00'}
            onChange={(v) => applyTimes({ shift_start: v })}
          />
          {errors.shift_start && <p className="text-xs text-destructive">{errors.shift_start.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Shift End</Label>
          <TimeHmField
            aria-label="Shift end"
            value={shiftEnd || '00:00'}
            onChange={(v) => applyTimes({ shift_end: v })}
          />
          {errors.shift_end && <p className="text-xs text-destructive">{errors.shift_end.message}</p>}
        </div>
        <div className="space-y-1">
          <Label>Break (minutes)</Label>
          <Input type="number" min="0" step="5" {...register('break_minutes', { valueAsNumber: true })} placeholder="30" />
        </div>
      </div>
      <Button type="submit" className="w-full" disabled={isPending}>
        {isPending ? 'Saving...' : submitLabel}
      </Button>
    </form>
  );
}
