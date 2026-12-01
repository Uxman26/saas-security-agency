'use client';

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { FxKicker } from '@/components/marketing/fx/motion';

/** Shared header for legal pages: kicker, oversized title, accent rule. */
export function LegalHeader({ title, children }: { title: string; children?: ReactNode }) {
  const fx = useTranslations('marketing.fx.legal');
  return (
    <header className="relative overflow-hidden border-b border-border">
      <div
        aria-hidden
        className="absolute inset-0 -z-10"
        style={{ background: 'radial-gradient(ellipse 50% 90% at 0% 0%, rgba(255,106,31,0.12), transparent 70%)' }}
      />
      <div className="mx-auto max-w-3xl px-6 pb-12 pt-20 md:px-10 md:pb-16 md:pt-28">
        <FxKicker>{fx('kicker')}</FxKicker>
        <h1 className="text-[clamp(2.4rem,6vw,4.4rem)]">
          {title}
          <span className="text-primary">.</span>
        </h1>
        <div className="mt-6 h-1 w-16 rounded-full bg-primary" aria-hidden />
        {children}
      </div>
    </header>
  );
}
