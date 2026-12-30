import { AlertTriangle, CircleCheck, Clock, PlayCircle, UserX } from 'lucide-react';
import { Pill, type BadgeTone } from '@/components/module-dashboard';
import { ShiftTypeBadge } from '@/components/rota/shift-rota-sections';
import { WORK_STATUSES, type WorkStatus } from '@/lib/assignment-rows';
import { normalizeShiftType } from '@/lib/rota-shifts-types';

const LOOK: Record<WorkStatus, { tone: BadgeTone; icon: typeof Clock }> = {
  unassigned: { tone: 'warning', icon: UserX },
  conflict: { tone: 'danger', icon: AlertTriangle },
  active: { tone: 'positive', icon: PlayCircle },
  upcoming: { tone: 'neutral', icon: Clock },
  completed: { tone: 'muted', icon: CircleCheck },
};

export function WorkStatusPill({ status }: { status: WorkStatus }) {
  const { tone, icon: Icon } = LOOK[status];
  return (
    <Pill tone={tone}>
      <Icon className="size-3.5" />
      {WORK_STATUSES.find((s) => s.value === status)?.label}
    </Pill>
  );
}

/** The rota's own badge for the four periods; plain words for anything else. */
export function WorkTypeBadge({ type, compact }: { type: string; compact?: boolean }) {
  const known = normalizeShiftType(type);
  if (known) return <ShiftTypeBadge shiftType={known} compact={compact} />;
  return type ? <span className="text-xs capitalize">{type}</span> : <span className="text-muted-foreground">—</span>;
}
