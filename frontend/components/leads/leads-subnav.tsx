'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';
import { revealTab } from '@/lib/reveal-tab';

const links = [
  { href: '/leads', label: 'All leads' },
  { href: '/leads/follow-ups', label: 'Follow-ups' },
  { href: '/leads/follow-ups/today', label: "Today's follow-ups" },
  { href: '/leads/follow-ups/upcoming', label: 'Upcoming follow-ups' },
  { href: '/leads/meetings', label: 'Meetings' },
];

export function LeadsSubnav() {
  const pathname = usePathname();
  return (
    <div className="dash-scroll-x flex gap-2 overflow-x-auto border-b pb-3 [&>*]:shrink-0">
      {links.map((l) => {
        const active = pathname === l.href;
        return (
          <Link
            key={l.href}
            ref={active ? revealTab : undefined}
            href={l.href}
            className={cn(
              'px-3 py-1.5 text-sm rounded-md transition-colors',
              active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'
            )}
          >
            {l.label}
          </Link>
        );
      })}
    </div>
  );
}
