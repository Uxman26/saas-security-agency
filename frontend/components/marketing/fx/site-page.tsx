'use client';

import { MarketingNav } from '@/components/marketing/marketing-nav';
import { MarketingFooter } from '@/components/marketing/marketing-footer';
import { cn } from '@/lib/utils';

/**
 * Every public page shares one colour palette (brand amber/orange) and follows the
 * light/dark toggle; the theme class only changes the heading voice. Sections marked
 * SITE_DARK (the glowing 3D heroes) stay dark in both modes.
 */
export type SiteTheme = 'violet' | 'halcyon' | 'mono' | 'crimson' | 'signal' | 'aurora' | 'graphite';

/** Every scene uses the brand amber/orange — one colour scheme site-wide. */
const BRAND_FX = { a: '#FF7700', b: '#FFB000', c: '#FFD985' };
export const THEME_FX: Record<SiteTheme, { a: string; b: string; c?: string }> = {
  violet: BRAND_FX,
  halcyon: BRAND_FX,
  mono: BRAND_FX,
  crimson: BRAND_FX,
  signal: BRAND_FX,
  aurora: BRAND_FX,
  graphite: BRAND_FX,
};

/** Pins a section to the dark palette in both modes (also enables `dark:` variants). */
export const SITE_DARK = 'dark site-dark';

/** Deeper oranges for scenes drawn on the light background. */
export const LIGHT_FX = { a: '#C94700', b: '#F45100', c: '#FF7700' };

type NavActive = 'home' | 'about' | 'pricing' | 'platform' | 'industries' | 'help';

export function SitePage({
  theme,
  active,
  overlayNav = false,
  className,
  children,
}: {
  theme: SiteTheme;
  active?: NavActive;
  /** Let a full-bleed hero run under a translucent nav. */
  overlayNav?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn('site-theme flex min-h-screen flex-col overflow-x-clip', `theme-${theme}`, className)}>
      <MarketingNav active={active} overlay={overlayNav} />
      <main className="relative flex-1">{children}</main>
      <MarketingFooter />
    </div>
  );
}
