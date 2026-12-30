'use client';

import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useTranslations } from 'next-intl';
import { FxCanvas } from '@/components/marketing/fx/fx-canvas';
import { SitePage, THEME_FX } from '@/components/marketing/fx/site-page';
import { FxKicker } from '@/components/marketing/fx/motion';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api';
import { toast } from '@/lib/toast';
import { INDUSTRY_VALUES, WORKFORCE_VALUES } from '@/lib/industry-options';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { analytics } from '@/lib/analytics';

/** Dark glass fields that follow the page theme (the auth pages keep their white fields). */
const fieldLabelClass = 'text-foreground font-medium';
const authFieldClass =
  'h-11 rounded-xl border-white/12 bg-white/[0.04] text-foreground placeholder:text-muted-foreground/70 focus-visible:border-primary focus-visible:ring-primary/40';
const authSelectClass = `w-full ${authFieldClass}`;
const textareaClass = authFieldClass.replace('h-11 ', 'min-h-28 ');

const schema = z.object({
  full_name: z.string().min(2),
  email: z.string().email(),
  company_name: z.string().min(2),
  industry: z.string().min(1),
  workforce_size: z.string().min(1),
  challenge: z.string().min(10),
  phone: z.string().optional(),
  current_system: z.string().optional(),
  preferred_time: z.string().optional(),
});

export default function BookDemoPage() {
  const t = useTranslations('marketing.bookDemo');
  const fx = useTranslations('marketing.fx.demo');
  const demoSteps = fx.raw('steps') as string[];
  const ta = useTranslations('auth');
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);
  const industryLabels = t.raw('industries') as string[];
  const { register, handleSubmit, setValue, formState: { errors } } = useForm({
    resolver: zodResolver(schema),
  });

  const onSubmit = async (data: z.infer<typeof schema>) => {
    setLoading(true);
    try {
      await api.marketing.requestDemo(data);
      analytics.generateLead('book_demo');
      setDone(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : ta('requestFailed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <SitePage theme="signal" overlayNav>
      <section className="relative isolate overflow-hidden">
        <div aria-hidden className="absolute inset-0 -z-20 bg-background" />
        <FxCanvas kind="wave" palette={THEME_FX.signal} className="absolute inset-x-0 top-0 -z-10 h-[100svh]" />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[100svh]"
          style={{ background: 'linear-gradient(to bottom, color-mix(in oklab, var(--background) 20%, transparent), color-mix(in oklab, var(--background) 65%, transparent) 55%, var(--background))' }}
        />
        <div className="mx-auto grid max-w-7xl grid-cols-1 gap-12 px-6 pb-24 pt-32 md:px-10 md:pt-40 lg:grid-cols-[1fr_minmax(0,32rem)] lg:gap-20">
          <div className="lg:sticky lg:top-32 lg:self-start">
            <FxKicker>{t('badge')}</FxKicker>
            <h1 className="text-[clamp(1.6rem,8vw,2.1rem)] sm:text-[clamp(2.1rem,4.6vw,4rem)]">{t('title')}</h1>
            <p className="mt-6 max-w-lg text-lg leading-relaxed text-muted-foreground">{t('intro')}</p>
            <h2 className="mt-14 font-mono !text-xs !normal-case tracking-[0.26em] text-primary rtl:!font-sans">{fx('stepsTitle')}</h2>
            <ol className="mt-6 space-y-5">
              {demoSteps.map((step, i) => (
                <li key={i} className="flex gap-4">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-full border border-primary/40 font-mono text-sm text-primary">
                    {i + 1}
                  </span>
                  <p className="pt-1.5 leading-relaxed text-foreground/85">{step}</p>
                </li>
              ))}
            </ol>
          </div>

          <div className="fx-glass rounded-[2rem] p-6 md:p-9">
          {done ? (
            <div className="py-10 text-center">
              <CheckCircle2 className="mx-auto mb-4 size-12 text-primary" />
              <p className="text-lg font-medium">{t('success')}</p>
            </div>
          ) : (
            <>
            <p className="mb-7 text-xl font-semibold">{fx('formTitle')}</p>
            <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
              <div className="space-y-2">
                <Label htmlFor="full_name" className={fieldLabelClass}>{t('fullName')}</Label>
                <Input id="full_name" className={authFieldClass} {...register('full_name')} />
                {errors.full_name && <p className="text-sm text-destructive">{ta('required')}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="email" className={fieldLabelClass}>{t('workEmail')}</Label>
                <Input id="email" type="email" className={authFieldClass} {...register('email')} />
                {errors.email && <p className="text-sm text-destructive">{ta('validEmailRequired')}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="company_name" className={fieldLabelClass}>{t('companyName')}</Label>
                <Input id="company_name" className={authFieldClass} {...register('company_name')} />
              </div>
              <div className="space-y-2">
                <Label className={fieldLabelClass}>{t('industry')}</Label>
                <Select onValueChange={(v) => setValue('industry', v)}>
                  <SelectTrigger className={authSelectClass}><SelectValue placeholder={ta('selectIndustry')} /></SelectTrigger>
                  <SelectContent>
                    {INDUSTRY_VALUES.map((v, i) => (
                      <SelectItem key={v} value={v}>{industryLabels[i] ?? v}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {errors.industry && <p className="text-sm text-destructive">{ta('required')}</p>}
              </div>
              <div className="space-y-2">
                <Label className={fieldLabelClass}>{t('workforceSize')}</Label>
                <Select onValueChange={(v) => setValue('workforce_size', v)}>
                  <SelectTrigger className={authSelectClass}><SelectValue placeholder={ta('selectSize')} /></SelectTrigger>
                  <SelectContent>
                    {WORKFORCE_VALUES.map((w) => <SelectItem key={w} value={w}>{w}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="challenge" className={fieldLabelClass}>{t('challenge')}</Label>
                <Textarea id="challenge" rows={4} className={textareaClass} {...register('challenge')} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="phone" className={fieldLabelClass}>{t('phone')}</Label>
                <Input id="phone" className={authFieldClass} {...register('phone')} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="current_system" className={fieldLabelClass}>{t('currentSystem')}</Label>
                <Input id="current_system" className={authFieldClass} {...register('current_system')} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="preferred_time" className={fieldLabelClass}>{t('preferredTime')}</Label>
                <Input id="preferred_time" className={authFieldClass} {...register('preferred_time')} />
              </div>
              <Button type="submit" className="h-12 w-full rounded-full text-base font-semibold shadow-[0_12px_40px_-12px_var(--fx-1)]" disabled={loading}>
                {loading ? <Loader2 className="size-4 animate-spin" /> : t('submit')}
              </Button>
            </form>
            </>
          )}
          </div>
        </div>
      </section>
    </SitePage>
  );
}
