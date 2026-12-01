'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { FxCanvas } from '@/components/marketing/fx/fx-canvas';
import { SitePage, THEME_FX } from '@/components/marketing/fx/site-page';
import { FxButton, FxKicker, ScrambleText } from '@/components/marketing/fx/motion';
import { BillingCycleToggle } from '@/components/billing/billing-cycle-toggle';
import { PricingGrid } from '@/components/billing/pricing-grid';
import { api } from '@/lib/api';
import type { PackageFeature, PlanTier, PublicTrialConfig } from '@/lib/types';
import { DEFAULT_PLAN_TIERS } from '@/lib/plan-tiers';
import { analytics } from '@/lib/analytics';

export default function PricingPage() {
  const t = useTranslations('marketing.pricing');
  const tp = useTranslations('marketing.plans');
  const tc = useTranslations('marketing.cta');
  const tcommon = useTranslations('common');
  const tpayment = useTranslations('payment');
  const fx = useTranslations('marketing.fx.pricing');
  const [tiers, setTiers] = useState<PlanTier[]>([]);
  const [featureCatalog, setFeatureCatalog] = useState<PackageFeature[]>([]);
  const [loading, setLoading] = useState(true);
  const [cycle, setCycle] = useState<'monthly' | 'yearly'>('monthly');
  const [yearlyDiscount, setYearlyDiscount] = useState(20);
  const [trialConfig, setTrialConfig] = useState<PublicTrialConfig | null>(null);

  useEffect(() => {
    analytics.viewPricing();
    api.packages
      .list()
      .then((rows) => setTiers(rows.length ? rows : DEFAULT_PLAN_TIERS))
      .catch(() => setTiers(DEFAULT_PLAN_TIERS))
      .finally(() => setLoading(false));
    api.packages
      .features()
      .then(setFeatureCatalog)
      .catch(() => {});
    api.packages
      .trialConfig()
      .then(setTrialConfig)
      .catch(() => {});
    api.stripe
      .config()
      .then((c) => {
        if (c.yearly_discount_percent) setYearlyDiscount(c.yearly_discount_percent);
      })
      .catch(() => {});
  }, []);

  return (
    <SitePage theme="crimson" active="pricing" overlayNav>
      {/* Portal hero */}
      <section className="relative isolate overflow-hidden pt-32 md:pt-40">
        <div
          aria-hidden
          className="absolute inset-0 -z-20"
          style={{ background: 'radial-gradient(ellipse 60% 50% at 50% 30%, rgba(255,119,0,0.22), transparent 70%), var(--background)' }}
        />
        <FxCanvas kind="portal" palette={THEME_FX.crimson} className="absolute inset-x-0 top-0 -z-10 h-[46rem]" />
        <div className="container mx-auto px-4">
          <div className="mx-auto mb-12 max-w-3xl text-center">
            <FxKicker className="justify-center">{t('badge')}</FxKicker>
            <ScrambleText as="h1" text={t('title')} className="block text-[clamp(3.4rem,11vw,9rem)]" />
            <p className="mx-auto mt-5 max-w-xl text-lg text-muted-foreground">{t('subtitle')}</p>
          </div>

          <div className="mb-12 flex justify-center">
            <BillingCycleToggle
              value={cycle}
              onChange={setCycle}
              yearlyDiscount={yearlyDiscount}
              monthlyLabel={tpayment('monthly')}
              yearlyLabel={tpayment('yearly', { discount: yearlyDiscount })}
            />
          </div>

          <div className="fx-glass mx-auto max-w-7xl rounded-[2rem] p-3 md:p-6">
            {loading ? (
              <div className="flex justify-center py-16 text-muted-foreground">
                <Loader2 className="size-8 animate-spin" />
              </div>
            ) : tiers.length === 0 ? (
              <p className="text-center text-muted-foreground">{t('unavailable')}</p>
            ) : (
              <PricingGrid
                tiers={tiers}
                featureCatalog={featureCatalog}
                cycle={cycle}
                yearlyDiscount={yearlyDiscount}
                tp={tp}
                tr={tp}
                tcommon={tcommon}
                perMonthLabel={tcommon('perMonth')}
                getStartedLabel={tc('getStarted')}
                trial={{
                  enabled: Boolean(trialConfig?.enabled),
                  defaultDays: trialConfig?.default_days,
                  requireCard: trialConfig?.require_card,
                  eligibleTiers: trialConfig?.eligible_tiers,
                  label: (days, requireCard) =>
                    requireCard ? tp('freeTrial', { days }) : tp('freeTrialNoCard', { days }),
                  ctaLabel: (days) => tc('startTrial', { days }),
                }}
              />
            )}
          </div>

          <p className="mx-auto mt-8 max-w-xl text-center text-sm text-muted-foreground">{t('upgradeNote')}</p>
          <p className="mt-4 pb-20 text-center text-sm text-muted-foreground md:pb-28">
            {tcommon('alreadyHaveAccount')}{' '}
            <Link href="/login" className="font-medium text-primary hover:underline">{tcommon('signIn')}</Link>
          </p>
        </div>
      </section>

      {/* The bold red slide. */}
      <section className="relative overflow-hidden bg-primary text-[#140A00]">
        <div
          aria-hidden
          className="absolute -bottom-48 -end-24 size-[40rem] rounded-full opacity-50 blur-3xl"
          style={{ background: 'radial-gradient(circle, #FFB000, transparent 65%)' }}
        />
        <div className="relative mx-auto grid max-w-7xl gap-10 px-6 py-20 md:grid-cols-[1.4fr_1fr] md:items-end md:px-10 md:py-28">
          <div>
            <p className="mb-5 font-mono text-xs uppercase tracking-[0.26em] opacity-70">{fx('bandKicker')}</p>
            <h2 className="text-[clamp(2.4rem,6vw,5.2rem)] !text-[#140A00]">{fx('bandTitle')}</h2>
          </div>
          <div>
            <p className="text-lg leading-relaxed opacity-85">
              {t('helpPrefix')}{' '}
              <Link href="/book-demo" className="font-semibold underline underline-offset-4">{tc('bookDemoLink')}</Link>{' '}
              {t('helpSuffix')}
            </p>
            <FxButton href="/book-demo" variant="light" className="mt-8 !bg-[#140A00] !text-white">
              {tc('discussRequirements')}
            </FxButton>
          </div>
        </div>
      </section>
    </SitePage>
  );
}
