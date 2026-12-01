'use client';

import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Check } from 'lucide-react';
import { MarketingFaqAccordion } from '@/components/marketing/marketing-faq-accordion';
import { RichInline } from '@/components/marketing/marketing-rich-text';
import { BlurFade } from '@/components/ui/blur-fade';
import { FxCanvas } from '@/components/marketing/fx/fx-canvas';
import { SitePage, THEME_FX } from '@/components/marketing/fx/site-page';
import { FxButton, FxKicker } from '@/components/marketing/fx/motion';

type Props = {
  activeNav?: 'industries';
  eyebrow: string;
  title: string;
  paragraph: string;
  cta: string;
  disclaimer?: string;
  problems: { title: string; text: string }[];
  capabilities: { title: string; text: string }[];
  workflow: string[];
  faqs: { q: string; a: string }[];
};

/** Vertical timeline whose accent line fills as you scroll through it. */
function Workflow({ steps }: { steps: string[] }) {
  const ref = useRef<HTMLOListElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    const fill = fillRef.current;
    if (!el || !fill) return;
    let raf = 0;
    const paint = () => {
      const r = el.getBoundingClientRect();
      const p = Math.min(1, Math.max(0, (window.innerHeight * 0.6 - r.top) / r.height));
      fill.style.transform = `scaleY(${p})`;
    };
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(paint);
    };
    paint();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(raf);
    };
  }, []);
  return (
    <ol ref={ref} className="relative ms-5 space-y-10 md:ms-8">
      <div aria-hidden className="absolute -start-px top-2 bottom-2 w-px bg-border">
        <div ref={fillRef} className="h-full w-full origin-top scale-y-0 bg-primary" />
      </div>
      {steps.map((step, i) => (
        <li key={i} className="relative ps-10 md:ps-14">
          <span className="absolute -start-4 top-0 flex size-8 items-center justify-center rounded-full border border-border bg-background font-mono text-xs text-primary">
            {String(i + 1).padStart(2, '0')}
          </span>
          <p className="text-lg leading-relaxed md:text-xl">
            <RichInline text={step} />
          </p>
        </li>
      ))}
    </ol>
  );
}

export function IndustryPageTemplate({
  activeNav = 'industries',
  eyebrow,
  title,
  paragraph,
  cta,
  disclaimer,
  problems,
  capabilities,
  workflow,
  faqs,
}: Props) {
  const ts = useTranslations('marketing.industrySections');
  const tc = useTranslations('marketing.cta');
  const fx = useTranslations('marketing.fx.industry');

  return (
    <SitePage theme="mono" active={activeNav} overlayNav>
      <section className="relative isolate flex min-h-[88svh] items-center overflow-hidden">
        <FxCanvas kind="wire" palette={THEME_FX.mono} className="absolute inset-0 -z-10" />
        <div aria-hidden className="fx-hero-fade pointer-events-none absolute inset-0 -z-10" />
        <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-gradient-to-t from-background from-35% via-background/70 to-transparent lg:hidden" />
        <div className="mx-auto w-full max-w-7xl px-6 pb-16 pt-32 md:px-10">
          <BlurFade delay={0.05}>
            <FxKicker>{eyebrow}</FxKicker>
          </BlurFade>
          <BlurFade delay={0.12}>
            <h1 className="max-w-4xl text-[clamp(2.2rem,5.6vw,5rem)] [&_span_span]:!font-[inherit] [&_span_span]:!text-primary">
              <RichInline text={title} />
            </h1>
          </BlurFade>
          <BlurFade delay={0.2}>
            <p className="mt-7 max-w-2xl text-lg leading-relaxed text-muted-foreground">
              <RichInline text={paragraph} />
            </p>
            <div className="mt-8">
              <FxButton href="/book-demo">{cta}</FxButton>
            </div>
            {disclaimer ? (
              <p className="mt-8 max-w-2xl border-s-2 border-primary ps-4 text-sm leading-relaxed text-muted-foreground">
                <RichInline text={disclaimer} />
              </p>
            ) : null}
          </BlurFade>
        </div>
      </section>

      {/* Problems: numbered editorial columns. */}
      <section className="mx-auto max-w-7xl px-6 py-20 md:px-10 md:py-28">
        <FxKicker>{fx('problems')}</FxKicker>
        <h2 className="mb-12 max-w-3xl text-[clamp(1.8rem,3.8vw,3.2rem)]">{ts('problems')}</h2>
        <div className="grid gap-px overflow-hidden rounded-3xl border border-border bg-border md:grid-cols-3">
          {problems.map((p, i) => (
            <BlurFade key={p.title} delay={0.06 + i * 0.05} inView className="h-full">
              <div className="group h-full bg-background p-7 transition-colors duration-500 hover:bg-card md:p-9">
                <div className="mb-10 flex items-center justify-between">
                  <span className="font-mono text-5xl font-light tabular-nums text-muted-foreground/40 transition-colors group-hover:text-primary">
                    {String(i + 1).padStart(2, '0')}
                  </span>
                  <AlertTriangle className="size-5 text-primary" />
                </div>
                <h3 className="text-xl font-semibold tracking-tight">{p.title}</h3>
                <p className="mt-3 leading-relaxed text-muted-foreground">
                  <RichInline text={p.text} />
                </p>
              </div>
            </BlurFade>
          ))}
        </div>
      </section>

      {/* Capabilities */}
      <section className="border-y border-border bg-card/40">
        <div className="mx-auto max-w-7xl px-6 py-20 md:px-10 md:py-28">
          <FxKicker>{fx('capabilities')}</FxKicker>
          <h2 className="mb-12 max-w-3xl text-[clamp(1.8rem,3.8vw,3.2rem)]">{ts('capabilities')}</h2>
          <div className="grid gap-x-12 gap-y-2 md:grid-cols-2">
            {capabilities.map((c, i) => (
              <BlurFade key={c.title} delay={0.04 + i * 0.03} inView>
                <div className="fx-row flex gap-4 py-6">
                  <span className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                    <Check className="size-4" strokeWidth={3} />
                  </span>
                  <div>
                    <h3 className="text-lg font-semibold">{c.title}</h3>
                    <p className="mt-1.5 leading-relaxed text-muted-foreground">
                      <RichInline text={c.text} />
                    </p>
                  </div>
                </div>
              </BlurFade>
            ))}
          </div>
        </div>
      </section>

      {/* Workflow + FAQs side by side on desktop. */}
      <section className="mx-auto grid max-w-7xl gap-20 px-6 py-20 md:px-10 md:py-28 lg:grid-cols-2">
        <div>
          <FxKicker>{fx('workflow')}</FxKicker>
          <h2 className="mb-12 text-[clamp(1.8rem,3.4vw,2.8rem)]">{ts('workflow')}</h2>
          <Workflow steps={workflow} />
        </div>
        <div>
          <FxKicker>{fx('faqs')}</FxKicker>
          <h2 className="mb-10 text-[clamp(1.8rem,3.4vw,2.8rem)]">{ts('faqs')}</h2>
          <MarketingFaqAccordion items={faqs} />
        </div>
      </section>

      {/* Accent band */}
      <section className="relative overflow-hidden bg-primary text-[#0A0A0A]">
        <div className="mx-auto flex max-w-7xl flex-col gap-8 px-6 py-20 md:flex-row md:items-end md:justify-between md:px-10 md:py-24">
          <div className="max-w-2xl">
            <h2 className="text-[clamp(2rem,4.6vw,4rem)] !text-[#0A0A0A]">{ts('finalTitle')}</h2>
            <p className="mt-5 text-lg opacity-80">
              <RichInline text={ts.raw('finalText') as string} />
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <FxButton href="/book-demo" variant="light" className="!bg-[#0A0A0A] !text-white">
              {cta}
            </FxButton>
            <FxButton href="/pricing" variant="ghost" className="!border-black/30 !bg-transparent !text-[#0A0A0A]">
              {tc('viewPricing')}
            </FxButton>
          </div>
        </div>
      </section>
    </SitePage>
  );
}
