import { ArrowDown, ArrowUp } from 'lucide-react';
import { cn } from '@/lib/utils';

export type WorkCard = {
  key: string;
  label: string;
  value: number;
  icon: React.ComponentType<{ className?: string }>;
  /** Icon colours. */
  tint: string;
  /** Turns red once there is something to sort out. */
  alert?: boolean;
  /** The figure for the period before, when a date range makes one. */
  previous?: number | null;
  active?: boolean;
  onClick?: () => void;
};

function Trend({ value, previous }: { value: number; previous: number }) {
  if (!previous || value === previous) return null;
  const pct = Math.round(((value - previous) / previous) * 100);
  const Arrow = pct >= 0 ? ArrowUp : ArrowDown;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums',
        pct >= 0 ? 'bg-success-soft text-success' : 'bg-muted text-muted-foreground'
      )}
      title={`${previous} in the period before`}
    >
      <Arrow className="size-3" />
      {Math.abs(pct)}%
    </span>
  );
}

/** The figures along the top. Each one filters the list below; pressing it again clears it. */
export function WorkCards({ cards }: { cards: WorkCard[] }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 2xl:grid-cols-8">
      {cards.map(({ key, label, value, icon: Icon, tint, alert, previous, active, onClick }) => {
        const body = (
          <>
            <span className="flex items-center gap-2 text-[13px] font-medium text-muted-foreground">
              <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg', tint)}>
                <Icon className="size-4" />
              </span>
              <span className="leading-tight">{label}</span>
            </span>
            <span className="mt-3 flex items-end justify-between gap-2">
              <span className={cn('text-2xl leading-none font-semibold tabular-nums', alert && value > 0 && 'text-danger')}>
                {value.toLocaleString('en-GB')}
              </span>
              {previous != null ? <Trend value={value} previous={previous} /> : null}
            </span>
          </>
        );
        const cls = cn(
          'dash-card min-w-0 p-4 text-left',
          active && 'ring-2 ring-primary',
          onClick && 'transition-shadow hover:shadow-card-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'
        );
        return onClick ? (
          <button key={key} type="button" aria-pressed={!!active} onClick={onClick} className={cls}>
            {body}
          </button>
        ) : (
          <div key={key} className={cls}>
            {body}
          </div>
        );
      })}
    </div>
  );
}
