'use client';

import Link from 'next/link';
import { Shield } from 'lucide-react';
import { homePathForRole } from '@/lib/nav-modules';
import { useAuth } from '@/contexts/auth-context';
import { cn } from '@/lib/utils';
import { useCompanyLogo } from '@/hooks/use-company-logo';

export function CompanyBrand({ className = '' }: { className?: string }) {
  const { user } = useAuth();
  const logoSrc = useCompanyLogo();
  const name = user?.company_name || 'ControlOps';

  return (
    <Link
      href={homePathForRole(user?.role)}
      className={cn('flex min-w-0 items-start gap-2 font-semibold text-sidebar-foreground', className)}
    >
      {logoSrc ? (
        <img src={logoSrc} alt="" className="mt-0.5 h-8 w-auto max-w-[2.5rem] object-contain shrink-0" />
      ) : (
        <Shield className="mt-0.5 size-5 shrink-0 text-sidebar-primary" />
      )}
      <span className="min-w-0 flex-1 break-words text-[13px] leading-tight [overflow-wrap:anywhere] line-clamp-2">
        {name}
      </span>
    </Link>
  );
}
