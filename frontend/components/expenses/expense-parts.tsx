'use client';

import { SURFACE } from '@/components/module-dashboard';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';

type Tone = 'blue' | 'amber' | 'indigo' | 'red' | 'orange' | 'green';

const TILE: Record<Tone, string> = {
  blue: 'bg-info-soft text-info',
  amber: 'bg-warning-soft text-warning',
  indigo: 'bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300',
  red: 'bg-danger-soft text-danger',
  orange: 'bg-primary/10 text-primary',
  green: 'bg-success-soft text-success',
};

export function IconTile({ icon: Icon, tone, className }: { icon: React.ComponentType<{ className?: string }>; tone: Tone; className?: string }) {
  return (
    <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg', TILE[tone], className)}>
      <Icon className="size-[1.125rem]" />
    </span>
  );
}

export type ExpenseStat = {
  label: string;
  value: string | number;
  icon: React.ComponentType<{ className?: string }>;
  tone: Tone;
  caption?: string;
  /** Colours the figure itself. */
  accent?: string;
};

/** Icon on the left, label and figure beside it: four across, two on phones. */
export function ExpenseStats({ stats, className }: { stats: ExpenseStat[]; className?: string }) {
  return (
    <div className={cn('grid grid-cols-2 gap-2.5 sm:gap-4 lg:grid-cols-4', className)}>
      {stats.map((s) => (
        <div key={s.label} className="dash-card flex min-w-0 flex-col gap-2 p-3.5 sm:flex-row sm:gap-3.5 sm:p-4">
          <IconTile icon={s.icon} tone={s.tone} />
          <div className="min-w-0">
            <p className="text-[13px] font-medium leading-tight text-muted-foreground">{s.label}</p>
            <p className={cn('mt-1 break-words text-lg font-bold leading-tight tracking-tight tabular-nums sm:text-[1.375rem]', s.accent)}>
              {s.value}
            </p>
            {s.caption ? <p className="mt-1 text-xs text-muted-foreground">{s.caption}</p> : null}
          </div>
        </div>
      ))}
    </div>
  );
}

/** A titled card: heading and note on the left, buttons on the right. */
export function Panel({
  title,
  note,
  actions,
  children,
  className,
}: {
  title: string;
  note?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Card className={cn(SURFACE, 'min-w-0 p-4 sm:p-5', className)}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>
          {note ? <p className="mt-0.5 text-xs text-muted-foreground">{note}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
      {children}
    </Card>
  );
}
