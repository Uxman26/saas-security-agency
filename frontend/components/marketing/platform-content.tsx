'use client';

import { useTranslations } from 'next-intl';
import {
  BarChart3,
  Calendar,
  FileText,
  MapPin,
  PoundSterling,
  Receipt,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { RichInline } from '@/components/marketing/marketing-rich-text';
import { BlurFade } from '@/components/ui/blur-fade';
import { FxCanvas } from '@/components/marketing/fx/fx-canvas';
import { SITE_DARK, SitePage, THEME_FX } from '@/components/marketing/fx/site-page';
import { FxButton, FxKicker, ScrambleStat, ScrambleText, plain } from '@/components/marketing/fx/motion';

const SECTION_ICONS: LucideIcon[] = [Users, MapPin, Calendar, FileText, PoundSterling, Wallet, Receipt, BarChart3];

/** Platform — "Halcyon": light tunnel hero, decoding type, editorial module index. */
export function PlatformContent() {
  const t = useTranslations('marketing.platform');
  const tc = useTranslations('marketing.cta');
  const fx = useTranslations('marketing.fx.platform');
  const sections = t.raw('sections') as { id: string; title: string; text: string }[];

  return (
    <SitePage theme="halcyon" active="platform" overlayNav>
      <section className={`${SITE_DARK} relative isolate flex min-h-[100svh] items-end overflow-hidden`}>
        <div aria-hidden className="absolute inset-0 -z-20 bg-[#060605]" />
        <FxCanvas kind="tunnel" palette={THEME_FX.halcyon} fov={70} className="absolute inset-0 -z-10" />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 -z-10"
          style={{ background: 'linear-gradient(to top, #060605 4%, rgba(6,6,5,0.6) 45%, transparent 80%), linear-gradient(90deg, rgba(6,6,5,0.75), transparent 60%)' }}
        />
        <div className="mx-auto w-full max-w-7xl px-6 pb-16 pt-32 md:px-10 md:pb-24">
          <BlurFade delay={0.05}>
            <FxKicker>{fx('kicker')}</FxKicker>
          </BlurFade>
          <ScrambleText
            as="h1"
            text={t('title')}
            duration={1400}
            className="block max-w-5xl text-[clamp(2rem,5.4vw,4.8rem)] text-foreground"
          />
          <BlurFade delay={0.3}>
            <p className="mt-6 max-w-2xl text-lg leading-relaxed text-muted-foreground">
              <RichInline text={t.raw('intro') as string} />
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <FxButton href="/book-demo">{tc('bookDemo')}</FxButton>
              <FxButton href="/pricing" variant="ghost">
                {tc('viewPricing')}
              </FxButton>
            </div>
          </BlurFade>
        </div>
      </section>

      {/* Module index: "Four disciplines. One studio." */}
      <section className="mx-auto max-w-7xl px-6 py-24 md:px-10 md:py-32">
        <FxKicker>{fx('indexLabel')}</FxKicker>
        <h2 className="mb-14 max-w-3xl text-[clamp(1.8rem,3.8vw,3.2rem)]">{fx('indexTitle')}</h2>
        <ol>
          {sections.map((s, i) => {
            const Icon = SECTION_ICONS[i] ?? Users;
            return (
              <li key={s.id} id={s.id} className="fx-row group scroll-mt-28">
                <BlurFade delay={0.03 * i} inView>
                  <div className="grid gap-4 py-8 md:grid-cols-[5rem_minmax(0,1.1fr)_minmax(0,1fr)] md:items-baseline md:gap-8 md:py-10">
                    <span className="font-mono text-sm tabular-nums text-primary">{String(i + 1).padStart(2, '0')}</span>
                    <h3 className="flex items-center gap-4 font-display text-xl uppercase tracking-wide transition-colors duration-300 group-hover:text-primary md:text-3xl rtl:font-sans rtl:normal-case">
                      <Icon className="size-5 shrink-0 text-primary/70 md:size-6" />
                      {s.title}
                    </h3>
                    <p className="leading-relaxed text-muted-foreground transition-colors duration-300 group-hover:text-foreground">
                      <RichInline text={s.text} />
                    </p>
                  </div>
                </BlurFade>
              </li>
            );
          })}
        </ol>
      </section>

      {/* "Small team. Big worlds." */}
      <section className="relative overflow-hidden border-y border-border">
        <div
          aria-hidden
          className="absolute inset-0 -z-10"
          style={{ background: 'radial-gradient(ellipse 60% 80% at 50% 120%, rgba(255,119,0,0.16), transparent 70%)' }}
        />
        <div className="mx-auto grid max-w-7xl gap-12 px-6 py-20 md:grid-cols-[1.1fr_2fr] md:px-10 md:py-28">
          <h2 className="text-[clamp(1.7rem,3.2vw,2.8rem)]">{fx('statsTitle')}</h2>
          <div className="grid gap-10 sm:grid-cols-3">
            <ScrambleStat value={String(sections.length).padStart(2, '0')} label={fx('statModules')} />
            <ScrambleStat value="01" label={fx('statSource')} />
            <ScrambleStat value="24/7" label={fx('statCoverage')} />
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-4xl px-6 py-24 text-center md:py-32">
        <ScrambleText as="h2" text={t('finalTitle')} className="block text-[clamp(1.8rem,4vw,3.4rem)]" />
        <p className="mx-auto mt-6 max-w-xl text-lg text-muted-foreground">{plain(t.raw('finalText') as string)}</p>
        <div className="mt-9 flex justify-center">
          <FxButton href="/book-demo">{tc('bookDemo')}</FxButton>
        </div>
      </section>
    </SitePage>
  );
}
