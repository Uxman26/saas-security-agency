'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';
import { revealTab } from '@/lib/reveal-tab';
import { useAuth } from '@/contexts/auth-context';
import { canModule } from '@/lib/permissions';

const TABS: { href: string; label: string; admin?: boolean }[] = [
  { href: '/documents', label: 'Dashboard' },
  { href: '/documents/my', label: 'My documents' },
  { href: '/documents/readable', label: 'Readable', admin: true },
  { href: '/documents/forms', label: 'Fillable Forms', admin: true },
  { href: '/documents/read-sign', label: 'Read & Sign', admin: true },
  { href: '/documents/fill-sign', label: 'Fillable & Sign', admin: true },
  { href: '/documents/submissions', label: 'Submissions', admin: true },
  { href: '/documents/approvals', label: 'Pending approvals', admin: true },
  { href: '/documents/staff', label: 'Staff files', admin: true },
];

/** Secondary navigation inside Documents & Forms, so the sidebar keeps one entry. */
export function CentreNav() {
  const pathname = usePathname() || '';
  const { user } = useAuth();
  const isAdmin = canModule(user, 'documents', 'view');
  return (
    <nav aria-label="Documents & Forms" className="-mx-1 flex gap-1 overflow-x-auto border-b pb-px">
      {TABS.filter((t) => !t.admin || isAdmin).map((t) => {
        const active = t.href === '/documents' ? pathname === '/documents' : pathname.startsWith(t.href);
        return (
          <Link
            key={t.href}
            ref={active ? revealTab : undefined}
            href={t.href}
            className={cn(
              '-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors',
              active ? 'border-primary font-medium text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'
            )}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
