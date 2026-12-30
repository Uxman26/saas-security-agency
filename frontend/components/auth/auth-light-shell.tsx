'use client';

import Link from 'next/link';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import { ChevronLeft, Globe } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select';
import { setLocale } from '@/actions/locale';
import { LoginHeroPanel } from '@/components/auth/login-hero-panel';
import { ThemeToggle } from '@/components/theme-toggle';
import { cn } from '@/lib/utils';

export const AUTH_ORANGE = '#F45100';

/** Input styling shared by the light sign-in and sign-up cards (leading icon at left-3.5). */
export const authLightFieldClass =
  'h-12 rounded-xl border border-neutral-200 bg-white pl-10 pr-3 text-[15px] text-neutral-800 placeholder:text-neutral-400 shadow-none focus-visible:ring-2 focus-visible:ring-[#F45100]/25 focus-visible:border-[#F45100] dark:border-white/10 dark:bg-white/[0.04] dark:text-neutral-100 dark:placeholder:text-neutral-500 dark:focus-visible:border-[#F45100]';

/** Dropdown trigger matching authLightFieldClass (no leading icon). */
export const authLightSelectClass =
  'h-12 data-[size=default]:h-12 w-full rounded-xl border border-neutral-200 bg-white px-3 text-[15px] text-neutral-800 shadow-none data-[placeholder]:text-neutral-400 focus-visible:ring-2 focus-visible:ring-[#F45100]/25 focus-visible:border-[#F45100] dark:border-white/10 dark:bg-white/[0.04] dark:text-neutral-100 dark:hover:bg-white/[0.06] dark:data-[placeholder]:text-neutral-500';

/** Secondary (social sign-in) button. */
export const authLightSecondaryBtnClass =
  'flex h-12 w-full items-center justify-center gap-3 rounded-xl border border-neutral-200 bg-white text-sm font-medium text-neutral-800 transition-colors hover:bg-neutral-50 dark:border-white/10 dark:bg-white/[0.04] dark:text-neutral-100 dark:hover:bg-white/[0.08]';

/** Muted body text in the card. */
export const authLightMutedClass = 'text-neutral-500 dark:text-neutral-400';

export const authLightIconClass =
  'pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-neutral-400 dark:text-neutral-500';

export const authLightLabelClass = 'text-sm font-medium text-neutral-700 dark:text-neutral-300';

export const authLightErrorClass = 'text-xs text-red-600 dark:text-red-400';

export const authLightPrimaryStyle = {
  background: `linear-gradient(180deg, #FF6A1F 0%, ${AUTH_ORANGE} 100%)`,
};

function AuthLocale() {
  const locale = useLocale();
  const router = useRouter();

  return (
    <div className="flex items-center text-neutral-500 dark:text-neutral-400">
      <Globe className="size-4 shrink-0" aria-hidden />
      <Select
        value={locale}
        onValueChange={async (next) => {
          if (next === locale) return;
          await setLocale(next);
          router.refresh();
        }}
      >
        <SelectTrigger
          size="sm"
          aria-label="Language"
          className="h-8 border-0 bg-transparent px-1.5 text-[13px] font-medium text-neutral-600 shadow-none hover:bg-transparent dark:text-neutral-300 dark:bg-transparent dark:hover:bg-transparent"
        >
          {locale === 'ar' ? 'العربية' : 'English'}
        </SelectTrigger>
        <SelectContent align="end" className="min-w-[9rem]">
          <SelectItem value="en">English</SelectItem>
          <SelectItem value="ar">العربية</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}

/**
 * The auth layout (light or dark, following the public site theme): marketing hero on the left (desktop), white card on the right.
 * Used by the sign-in and sign-up pages so both look the same.
 */
export function AuthLightShell({
  title,
  subtitle,
  wide = false,
  children,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** Wider form column and card, for multi-column forms such as sign-up. */
  wide?: boolean;
  children: React.ReactNode;
}) {
  const cardWidth = wide ? 'max-w-[640px]' : 'max-w-[440px]';
  return (
    <div className="relative min-h-svh overflow-hidden bg-[#F7F8FB] text-neutral-900 dark:bg-[#0B0E13] dark:text-neutral-100">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 dark:opacity-45"
        style={{
          background:
            'radial-gradient(ellipse 48% 52% at 4% -4%, rgba(255,140,50,0.34), transparent 58%), radial-gradient(ellipse 32% 36% at 96% 108%, rgba(255,176,110,0.14), transparent 52%)',
        }}
      />

      <div
        className={cn(
          'relative z-10 grid min-h-svh w-full',
          wide
            ? 'lg:grid-cols-[minmax(0,1fr)_minmax(620px,1fr)]'
            : 'lg:grid-cols-[minmax(0,1.2fr)_minmax(460px,0.8fr)]'
        )}
      >
        <section className="relative hidden min-h-svh lg:block">
          <LoginHeroPanel />
        </section>

        <section className="relative flex min-h-svh flex-col px-4 pb-8 sm:px-8 lg:px-8 lg:pr-14">
          <div className="flex items-center justify-between pt-4 lg:pt-5">
            <Link
              href="/"
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[13px] font-medium text-neutral-600 transition-colors hover:text-neutral-900 dark:text-neutral-300 dark:hover:text-white"
            >
              <ChevronLeft className="size-4" aria-hidden />
              Back to home
            </Link>
            <div className="flex items-center gap-2">
              <AuthLocale />
              <ThemeToggle />
            </div>
          </div>
          <div className="flex flex-1 flex-col items-center justify-center">
            <div className={cn('w-full rounded-[32px]', cardWidth, ' border border-white bg-white px-7 py-8 shadow-[0_24px_60px_rgba(15,23,42,0.08)] sm:px-10 sm:py-10 dark:border-white/10 dark:bg-[#12161D] dark:shadow-[0_24px_60px_rgba(0,0,0,0.45)]')}>
              <div className="mb-6 flex justify-center">
                <Image
                  src="/ControlOps-Logos/controlOps-horizontal-logo-card.png"
                  alt="Control Operations — Command with Clarity"
                  width={320}
                  height={86}
                  priority
                  unoptimized
                  className="h-[82px] w-auto object-contain dark:hidden"
                />
                <Image
                  src="/ControlOps-Logos/controlOps-horizontal-logo-dark-trim.png"
                  alt="Control Operations — Command with Clarity"
                  width={1501}
                  height={405}
                  priority
                  unoptimized
                  className="my-3 hidden h-14 w-auto object-contain dark:block"
                />
              </div>

              <div className="mb-7 text-center">
                <h1 className="text-[32px] font-bold leading-tight tracking-tight text-neutral-900 dark:text-white">
                  {title}
                </h1>
                {subtitle && <p className="mt-1.5 text-[15px] text-neutral-500 dark:text-neutral-400">{subtitle}</p>}
              </div>

              {children}
            </div>

            <footer className={cn('mt-6 flex w-full flex-wrap items-center justify-between gap-2 px-1 text-xs text-neutral-400 dark:text-neutral-500', cardWidth)}>
              <span>© {new Date().getFullYear()} ControlOps. All rights reserved.</span>
              <span className="flex items-center gap-2">
                <Link href="/privacy" className="hover:text-neutral-600 dark:hover:text-neutral-300">
                  Privacy Policy
                </Link>
                <span aria-hidden>|</span>
                <Link href="/help" className="hover:text-neutral-600 dark:hover:text-neutral-300">
                  Support
                </Link>
              </span>
            </footer>
          </div>
        </section>
      </div>
    </div>
  );
}
