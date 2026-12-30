'use client';

import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { EmployeeRec } from '@/lib/rota-shifts-types';
import { initials } from '@/lib/rota-shifts-utils';

type Props = {
  from: EmployeeRec;
  shiftCount: number;
  /** The staff record was deleted for good, so these shifts cannot be published as they are. */
  deleted: boolean;
  staff: EmployeeRec[];
  onMove: (to: EmployeeRec) => void;
  onClose: () => void;
};

/** Gives everything on one rota row to someone else and takes the old row off the rota. */
export function MoveAllShiftsDialog({ from, shiftCount, deleted, staff, onMove, onClose }: Props) {
  const [search, setSearch] = useState('');
  const shown = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return staff.filter((e) => e.id !== from.id && words.every((w) => `${e.name} ${e.role}`.toLowerCase().includes(w)));
  }, [staff, search, from.id]);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="rota-density sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Move {from.name}&rsquo;s shifts</DialogTitle>
          <DialogDescription className="text-sm">
            {deleted ? `${from.name} has been deleted from Staff, so these shifts cannot be published. ` : ''}
            Choose who takes {shiftCount === 1 ? 'the shift' : `all ${shiftCount} shifts`}. Attendance moves with them
            and the old row comes off this rota.
          </DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search staff…"
            aria-label="Search staff"
            className="pl-8"
          />
        </div>
        <div className="grid max-h-72 gap-1.5 overflow-y-auto">
          {shown.length === 0 ? <p className="py-2 text-sm text-muted-foreground">No matching staff.</p> : null}
          {shown.map((e) => (
            <button
              key={e.id}
              type="button"
              onClick={() => onMove(e)}
              className="flex items-center gap-2 rounded-md border px-2 py-2 text-left text-sm hover:bg-muted"
            >
              <span
                className="flex size-8 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold text-white"
                style={{ backgroundColor: e.avatarColor }}
              >
                {initials(e.name)}
              </span>
              <span className="min-w-0">
                <span className="block truncate font-medium">{e.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{e.role}</span>
              </span>
            </button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
