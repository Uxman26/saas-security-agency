'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ArrowUpRight, CalendarCheck, LifeBuoy, LogIn, Mail } from 'lucide-react';
import { RichInline } from '@/components/marketing/marketing-rich-text';
import { BlurFade } from '@/components/ui/blur-fade';
import { FxCanvas } from '@/components/marketing/fx/fx-canvas';
import { SitePage, THEME_FX } from '@/components/marketing/fx/site-page';
import { FxKicker } from '@/components/marketing/fx/motion';

const EMAIL = 'info@controlops.co.uk';

/** Contact — "signal": wave field, giant type, three routes in. */
export function ContactContent() {
  const t = useTranslations('marketing.contact');
  const tc = useTranslations('marketing.cta');
  const tn = useTranslations('marketing.nav');
  const fx = useTranslations('marketing.fx.contact');

  const routes = [
    { href: '/book-demo', icon: CalendarCheck, title: tc('bookDemo'), text: fx('demoText'), primary: true },
    { href: '/login', icon: LogIn, title: t('signIn'), text: fx('signInText') },
    { href: '/help', icon: LifeBuoy, title: fx('helpTitle'), text: fx('helpText') },
  ];

  return (
    <SitePage theme="signal" overlayNav>
      <section className="relative isolate overflow-hidden">
        <div aria-hidden className="absolute inset-0 -z-20 bg-background" />
        <FxCanvas kind="wave" palette={THEME_FX.signal} className="absolute inset-0 -z-10" />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 -z-10"
          style={{ background: 'linear-gradient(to bottom, color-mix(in oklab, var(--background) 10%, transparent), color-mix(in oklab, var(--background) 50%, transparent) 50%, var(--background) 92%)' }}
        />
        <div className="mx-auto max-w-7xl px-6 pb-20 pt-36 md:px-10 md:pb-28 md:pt-44">
          <BlurFade delay={0.05}>
            <FxKicker>{t('badge')}</FxKicker>
          </BlurFade>
          <BlurFade delay={0.12}>
            <h1 className="max-w-5xl text-[clamp(1.6rem,8vw,2.2rem)] sm:text-[clamp(2.2rem,6vw,5.4rem)]">{t('title')}</h1>
          </BlurFade>
          <BlurFade delay={0.2}>
            <p className="mt-7 max-w-2xl text-lg leading-relaxed text-muted-foreground">
              <RichInline text={t.raw('intro') as string} />
            </p>
          </BlurFade>

          <BlurFade delay={0.28}>
            <a
              href={`mailto:${EMAIL}`}
              className="group mt-12 inline-flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-border pb-4 transition-colors hover:border-primary"
            >
              <span className="inline-flex items-center gap-2 font-mono text-xs uppercase tracking-[0.24em] text-primary">
                <Mail className="size-4" />
                {fx('emailLabel')}
              </span>
              <span className="text-[clamp(1.4rem,3.6vw,2.8rem)] font-medium tracking-tight transition-colors group-hover:text-primary">
                {EMAIL}
              </span>
            </a>
          </BlurFade>

          <div className="mt-16 grid gap-4 md:grid-cols-3">
            {routes.map((r, i) => (
              <BlurFade key={r.href} delay={0.32 + i * 0.07}>
                <Link
                  href={r.href}
                  className={
                    r.primary
                      ? 'group flex h-full flex-col rounded-3xl bg-primary p-7 text-primary-foreground transition-transform duration-500 hover:-translate-y-1'
                      : 'fx-glass group flex h-full flex-col rounded-3xl p-7 transition-transform duration-500 hover:-translate-y-1'
                  }
                >
                  <div className="mb-10 flex items-center justify-between">
                    <r.icon className={r.primary ? 'size-6' : 'size-6 text-primary'} />
                    <ArrowUpRight className="size-5 transition-transform duration-500 group-hover:rotate-45 rtl:-scale-x-100" />
                  </div>
                  <p className="text-xl font-semibold">{r.title}</p>
                  <p className={r.primary ? 'mt-2 text-sm opacity-80' : 'mt-2 text-sm text-muted-foreground'}>{r.text}</p>
                </Link>
              </BlurFade>
            ))}
          </div>

          <p className="mt-12 text-sm text-muted-foreground">
            {t('newPrefix')}{' '}
            <Link href="/pricing" className="font-medium text-primary hover:underline">
              {tc('viewPricing')}
            </Link>
            {' · '}
            <Link href="/help" className="font-medium text-primary hover:underline">
              {tn('help')}
            </Link>
          </p>
        </div>
      </section>
    </SitePage>
  );
}
