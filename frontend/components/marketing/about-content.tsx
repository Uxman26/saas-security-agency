'use client';

import { useTranslations } from 'next-intl';
import { Shield, Target, Users, Layers } from 'lucide-react';
import { RichInline } from '@/components/marketing/marketing-rich-text';
import { BlurFade } from '@/components/ui/blur-fade';
import { FxCanvas } from '@/components/marketing/fx/fx-canvas';
import { SITE_DARK, SitePage, THEME_FX } from '@/components/marketing/fx/site-page';
import { FxButton, FxKicker, ScrambleStat, WordReveal } from '@/components/marketing/fx/motion';

/** About — "violet core": glass-ring orb, scroll-lit manifesto, glass value cards. */
export function AboutContent() {
  const t = useTranslations('marketing.about');
  const tc = useTranslations('marketing.cta');
  const fx = useTranslations('marketing.fx.about');
  const th = useTranslations('marketing.home');
  const stats = th.raw('globeStats') as { value: string; label: string }[];

  const values = [
    { icon: Users, title: t('whoTitle'), text: t.raw('whoText') as string },
    { icon: Target, title: t('missionTitle'), text: t.raw('missionText') as string },
    { icon: Shield, title: t('securityTitle'), text: t.raw('securityText') as string },
  ];

  return (
    <SitePage theme="violet" active="about" overlayNav>
      {/* Hero: the orb */}
      <section className={`${SITE_DARK} relative isolate flex min-h-[100svh] flex-col overflow-hidden`}>
        <FxCanvas kind="orb" palette={THEME_FX.violet} className="absolute inset-0 -z-10" />
        <div
          aria-hidden
          className="absolute inset-0 -z-20"
          style={{ background: 'radial-gradient(ellipse 55% 55% at 68% 48%, rgba(255,119,0,0.28), transparent 70%), #060605' }}
        />
        <div aria-hidden className="fx-hero-fade pointer-events-none absolute inset-0 -z-10" />
        <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-gradient-to-t from-background from-35% via-background/70 to-transparent lg:hidden" />

        <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col justify-end px-6 pb-10 pt-32 md:px-10 lg:justify-center lg:pb-16">
          <div className="max-w-2xl">
            <BlurFade delay={0.05}>
              <FxKicker>{fx('kicker')}</FxKicker>
            </BlurFade>
            <BlurFade delay={0.12}>
              <h1 className="text-[clamp(2.6rem,6.4vw,5.6rem)]">{t('title')}</h1>
            </BlurFade>
            <BlurFade delay={0.2}>
              <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted-foreground">
                <RichInline text={t.raw('hero') as string} />
              </p>
            </BlurFade>
            <BlurFade delay={0.28}>
              <div className="mt-8 flex flex-wrap gap-3">
                <FxButton href="/book-demo">{tc('bookDemo')}</FxButton>
                <FxButton href="/platform" variant="ghost">
                  {tc('explorePlatform')}
                </FxButton>
              </div>
            </BlurFade>
          </div>
        </div>

        {/* Glass strip across the base of the orb, like the reference's "about our team" cards. */}
        <div className="mx-auto w-full max-w-7xl px-6 pb-10 md:px-10">
          <div className="grid gap-3 md:grid-cols-3">
            {values.map((v, i) => (
              <BlurFade key={v.title} delay={0.3 + i * 0.08}>
                <div className="fx-glass h-full rounded-2xl p-5">
                  <v.icon className="mb-3 size-5 text-primary" />
                  <p className="font-medium">{v.title}</p>
                </div>
              </BlurFade>
            ))}
          </div>
        </div>
      </section>

      {/* Manifesto: words light up as you read. */}
      <section className="mx-auto max-w-6xl px-6 py-24 md:px-10 md:py-36">
        <FxKicker>{fx('manifestoLabel')}</FxKicker>
        <WordReveal
          text={`${t.raw('hero2') as string} ${t.raw('whoText') as string}`}
          className="text-[clamp(1.6rem,3.6vw,3rem)] font-medium leading-[1.2] tracking-[-0.02em]"
        />
        <div className="mt-16 grid gap-10 border-t border-border pt-10 sm:grid-cols-3">
          {stats.map((s) => (
            <ScrambleStat key={s.label} value={s.value} label={s.label} />
          ))}
        </div>
      </section>

      {/* What we stand for */}
      <section className="relative mx-auto max-w-7xl px-6 pb-24 md:px-10 md:pb-32">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-1/3 -z-10 h-96 blur-3xl"
          style={{ background: 'radial-gradient(ellipse at center, rgba(255,119,0,0.18), transparent 70%)' }}
        />
        <FxKicker>{fx('cardsLabel')}</FxKicker>
        <div className="grid gap-4 md:grid-cols-2">
          {[
            { icon: Target, title: t('missionTitle'), text: t.raw('missionText') as string },
            { icon: Layers, title: t('audienceTitle'), text: t.raw('audienceText') as string },
            { icon: Users, title: t('whoTitle'), text: t.raw('whoText') as string },
            { icon: Shield, title: t('securityTitle'), text: t.raw('securityText') as string },
          ].map((c, i) => (
            <BlurFade key={c.title} delay={0.05 + i * 0.06} inView>
              <article className="fx-glass group h-full rounded-3xl p-7 transition-transform duration-500 hover:-translate-y-1 md:p-9">
                <span className="mb-6 inline-flex size-12 items-center justify-center rounded-2xl bg-primary/15 ring-1 ring-primary/30">
                  <c.icon className="size-5 text-primary" />
                </span>
                <h2 className="text-2xl md:text-3xl">{c.title}</h2>
                <p className="mt-4 leading-relaxed text-muted-foreground">
                  <RichInline text={c.text} />
                </p>
              </article>
            </BlurFade>
          ))}
        </div>

        <BlurFade delay={0.1} inView>
          <div className="fx-glass mt-16 flex flex-col items-start justify-between gap-6 rounded-3xl p-8 md:flex-row md:items-center md:p-12">
            <h2 className="max-w-xl text-3xl md:text-4xl">{t('cta')}</h2>
            <div className="flex flex-wrap gap-3">
              <FxButton href="/book-demo">{tc('bookDemo')}</FxButton>
              <FxButton href="/pricing" variant="ghost">
                {tc('viewPricing')}
              </FxButton>
            </div>
          </div>
        </BlurFade>
      </section>
    </SitePage>
  );
}
