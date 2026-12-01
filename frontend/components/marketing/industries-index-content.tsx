'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ArrowUpRight } from 'lucide-react';
import { RichInline } from '@/components/marketing/marketing-rich-text';
import { BlurFade } from '@/components/ui/blur-fade';
import { FxCanvas } from '@/components/marketing/fx/fx-canvas';
import { SitePage, THEME_FX } from '@/components/marketing/fx/site-page';
import { FxButton, FxKicker } from '@/components/marketing/fx/motion';

const HREFS = [
  '/industries/security',
  '/industries/cleaning-facilities',
  '/industries/event-staffing',
  '/industries/temporary-staffing',
] as const;


/** Industries — mono editorial ("Design. Build. Grow."): wire mesh, big-type index, red band. */
export function IndustriesIndexContent() {
  const t = useTranslations('marketing.industriesIndex');
  const tc = useTranslations('marketing.cta');
  const fx = useTranslations('marketing.fx.industries');
  const items = t.raw('items') as { title: string; desc: string }[];

  return (
    <SitePage theme="mono" active="industries" overlayNav>
      <section className="relative isolate flex min-h-[92svh] items-center overflow-hidden">
        <FxCanvas kind="wire" palette={THEME_FX.mono} className="absolute inset-0 -z-10" />
        <div aria-hidden className="fx-hero-fade pointer-events-none absolute inset-0 -z-10" />
        <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-gradient-to-t from-background from-35% via-background/70 to-transparent lg:hidden" />
        <div className="mx-auto w-full max-w-7xl px-6 pb-16 pt-32 md:px-10">
          <BlurFade delay={0.05}>
            <FxKicker>{t('badge')}</FxKicker>
          </BlurFade>
          <BlurFade delay={0.12}>
            <h1 className="max-w-3xl text-[clamp(2.8rem,7.5vw,6.8rem)]">
              {t('title')}
              <span className="text-primary">.</span>
            </h1>
          </BlurFade>
          <BlurFade delay={0.2}>
            <p className="mt-7 max-w-xl text-lg leading-relaxed text-muted-foreground">
              <RichInline text={t.raw('intro') as string} />
            </p>
          </BlurFade>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-6 py-20 md:px-10 md:py-28">
        <FxKicker>{fx('indexLabel')}</FxKicker>
        <ul className="border-b border-border">
          {items.map((item, i) => (
            <li key={HREFS[i]} className="fx-row group">
              <Link
                href={HREFS[i]}
                className="grid gap-3 py-8 outline-none md:grid-cols-[4rem_minmax(0,1.3fr)_minmax(0,1fr)_2.5rem] md:items-center md:gap-8 md:py-12"
              >
                <span className="font-mono text-sm tabular-nums text-muted-foreground">{String(i + 1).padStart(2, '0')}</span>
                <span className="text-[clamp(1.8rem,4.6vw,4rem)] font-semibold leading-none tracking-[-0.045em] transition-[transform,color] duration-500 group-hover:translate-x-3 group-hover:text-[var(--fx-1)] group-focus-visible:text-[var(--fx-1)] rtl:group-hover:-translate-x-3">
                  {item.title}
                  <span style={{ color: 'var(--fx-1)' }}>.</span>
                </span>
                <span className="text-sm leading-relaxed text-muted-foreground transition-colors duration-500 group-hover:text-foreground md:text-base">
                  <RichInline text={item.desc} />
                </span>
                <ArrowUpRight className="hidden size-8 text-muted-foreground transition-all duration-500 group-hover:rotate-45 group-hover:text-[var(--fx-1)] md:block rtl:-scale-x-100" />
              </Link>
            </li>
          ))}
        </ul>
      </section>

      {/* The bold colour slide ("240+ projects. One standard."). */}
      <section className="relative overflow-hidden bg-primary text-[#0A0A0A]">
        <div
          aria-hidden
          className="absolute -end-40 -top-40 size-[36rem] rounded-full opacity-40 blur-3xl"
          style={{ background: 'radial-gradient(circle, #ffffff, transparent 65%)' }}
        />
        <div className="relative mx-auto grid max-w-7xl gap-10 px-6 py-20 md:grid-cols-[1.4fr_1fr] md:items-end md:px-10 md:py-28">
          <div>
            <p className="mb-5 font-mono text-xs uppercase tracking-[0.26em] opacity-70">{fx('bandKicker')}</p>
            <h2 className="text-[clamp(2.2rem,5vw,4.4rem)] !text-[#0A0A0A]">{t('otherTitle')}</h2>
          </div>
          <div>
            <p className="text-lg leading-relaxed opacity-80">{t('otherDesc')}</p>
            <FxButton href="/book-demo" variant="light" className="mt-8 !bg-[#0A0A0A] !text-white">
              {tc('bookDemo')}
            </FxButton>
          </div>
        </div>
      </section>
    </SitePage>
  );
}
