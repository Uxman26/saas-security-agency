'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * Previous / Next through a list of records (invoices, receipts, recurring schedules),
 * in the order the list screen showed them.
 *
 * A list screen calls `saveRecordNavOrder` with the ids it is showing; a detail page
 * opened from it reads them back with `recordNeighbours`. Kept per browser tab
 * (sessionStorage), so two tabs with different filters do not fight.
 */
export function saveRecordNavOrder(key: string, ids: (number | string)[]) {
  try {
    window.sessionStorage.setItem(`record-nav:${key}`, JSON.stringify(ids.map(String)));
  } catch {
    /* storage unavailable: detail pages fall back to their own order */
  }
}

export function readRecordNavOrder(key: string): string[] | null {
  try {
    const raw = window.sessionStorage.getItem(`record-nav:${key}`);
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed.map(String) : null;
  } catch {
    return null;
  }
}

/** The records either side of `id` in `ids`, or nulls at the ends / when not listed. */
export function recordNeighbours<T extends number | string>(
  ids: readonly T[],
  id: T
): { prev: T | null; next: T | null; index: number; total: number } {
  const index = ids.findIndex((x) => String(x) === String(id));
  if (index < 0) return { prev: null, next: null, index: -1, total: ids.length };
  return {
    prev: index > 0 ? ids[index - 1] : null,
    next: index < ids.length - 1 ? ids[index + 1] : null,
    index,
    total: ids.length,
  };
}

export function RecordNavButtons({
  onPrev,
  onNext,
  index,
  total,
  noun = 'record',
  className,
}: {
  onPrev?: (() => void) | null;
  onNext?: (() => void) | null;
  /** Position in the list (0-based); shows "3 of 24" when given. */
  index?: number;
  total?: number;
  noun?: string;
  className?: string;
}) {
  if (!onPrev && !onNext) return null;
  return (
    <div className={cn('inline-flex items-center gap-1', className)}>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={!onPrev}
        onClick={() => onPrev?.()}
        title={`Previous ${noun}`}
        aria-label={`Previous ${noun}`}
      >
        <ChevronLeft className="size-4" />
        <span className="hidden sm:inline">Previous</span>
      </Button>
      {index != null && index >= 0 && total ? (
        <span className="px-1 text-xs tabular-nums text-muted-foreground">
          {index + 1} of {total}
        </span>
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={!onNext}
        onClick={() => onNext?.()}
        title={`Next ${noun}`}
        aria-label={`Next ${noun}`}
      >
        <span className="hidden sm:inline">Next</span>
        <ChevronRight className="size-4" />
      </Button>
    </div>
  );
}
