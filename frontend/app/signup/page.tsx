'use client';

import { useState, Suspense, useEffect, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  AUTH_ORANGE,
  AuthLightShell,
  authLightErrorClass,
  authLightFieldClass,
  authLightIconClass,
  authLightLabelClass,
  authLightMutedClass,
  authLightPrimaryStyle,
  authLightSecondaryBtnClass,
  authLightSelectClass,
} from '@/components/auth/auth-light-shell';
import { GoogleIcon } from '@/components/auth/google-icon';
import { signupSchema } from '@/lib/validation';
import { api } from '@/lib/api';
import { toast } from '@/lib/toast';
import { useTranslations } from 'next-intl';
import { Building2, ChevronRight, Eye, EyeOff, Lock, Mail, User, Loader2 } from 'lucide-react';
import { parseEmailVerificationRequired } from '@/lib/sidebar-modules';
import {
  assertEmailAvailable,
  DUPLICATE_EMAIL_MESSAGE,
  isDuplicateEmailError,
} from '@/lib/email-availability';
import { INDUSTRY_VALUES, WORKFORCE_VALUES } from '@/lib/industry-options';
import { cn } from '@/lib/utils';
import { analytics } from '@/lib/analytics';
import { TurnstileWidget } from '@/components/auth/turnstile-widget';

const INDUSTRIES = INDUSTRY_VALUES;
const WORKFORCE = WORKFORCE_VALUES;

function SignupForm() {
  const t = useTranslations('auth');
  const tc = useTranslations('common');
  const tb = useTranslations('marketing.bookDemo');
  const router = useRouter();
  const searchParams = useSearchParams();
  const tierParam = searchParams.get('tier');
  const cycleParam = searchParams.get('cycle');
  const subscription_tier = tierParam || undefined;
  const billing_cycle = cycleParam === 'yearly' ? 'yearly' : 'monthly';
  const wantsTrial = searchParams.get('trial') === '1';
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const completedRef = useRef(false);

  const industryLabels = tb.raw('industries') as string[];
  const workforceLabels = tb.raw('workforce') as string[];

  useEffect(() => {
    if (!tierParam) router.replace('/pricing');
  }, [tierParam, router]);

  useEffect(() => {
    api.auth
      .oauthProviders()
      .then((res) => setGoogleEnabled(res.providers.some((p) => p.provider === 'google' && p.enabled)))
      .catch(() => undefined);
  }, []);

  const startGoogleSignup = () => {
    if (!subscription_tier) return;
    completedRef.current = true;
    window.location.href = api.auth.oauthStartUrl('google', true, '', {
      tier: subscription_tier,
      cycle: billing_cycle,
      trial: wantsTrial,
    });
  };

  useEffect(() => {
    if (!tierParam) return;
    analytics.signUpStart(tierParam);
    analytics.viewPlan(tierParam, billing_cycle);
    completedRef.current = false;
    const onLeave = () => {
      if (!completedRef.current) analytics.registrationAbandoned(tierParam);
    };
    window.addEventListener('pagehide', onLeave);
    return () => window.removeEventListener('pagehide', onLeave);
  }, [tierParam, billing_cycle]);

  const {
    register,
    handleSubmit,
    setValue,
    setError,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(signupSchema),
  });

  const onSubmit = async (data: {
    email: string;
    password: string;
    full_name: string;
    company_name: string;
    industry: string;
    workforce_size: string;
  }) => {
    setLoading(true);
    try {
      const dup = await assertEmailAvailable(data.email);
      if (dup) {
        setError('email', { type: 'manual', message: dup });
        toast.error(dup);
        return;
      }
      const res = await api.auth.signup({
        ...data,
        subscription_tier,
        start_trial: wantsTrial,
        billing_cycle,
      });
      completedRef.current = true;
      const trialDays = res.trial?.started ? (res.trial.days ?? 0) : 0;
      analytics.signUp({ tier: subscription_tier, trial: Boolean(trialDays) });
      if (trialDays) analytics.trialStarted(subscription_tier, trialDays);
      const ref = encodeURIComponent(res.receipt.ref_id);
      const email = encodeURIComponent(data.email);
      const cycleQ = `&cycle=${billing_cycle}`;
      const cidQ = res.company_login_id ? `&cid=${encodeURIComponent(res.company_login_id)}` : '';
      const verifyUrl = `/verify-email?email=${email}&ref=${ref}${cycleQ}${cidQ}&sent=1${
        trialDays ? `&trial_days=${trialDays}` : ''
      }`;
      if (res.email_verification_required) {
        // Nothing is usable until the email is verified, so say that — not "trial started".
        toast.success(t('accountCreatedVerifyFirst'));
        router.push(verifyUrl);
      } else if (trialDays) {
        if (res.company_login_id) {
          toast.success(t('companyIdToast', { id: res.company_login_id }));
        }
        toast.success(t('accountCreatedTrial', { days: trialDays }));
        router.push(`/payment-pending?ref=${ref}${cycleQ}&checkout=1`);
      } else {
        if (res.company_login_id) {
          toast.success(t('companyIdToast', { id: res.company_login_id }));
        }
        toast.success(t('accountCreatedPayment'));
        router.push(`/payment-pending?ref=${ref}&cycle=${billing_cycle}&checkout=1`);
      }
    } catch (err: unknown) {
      const verify = parseEmailVerificationRequired(err);
      if (verify?.email) {
        const q = new URLSearchParams({ email: verify.email });
        if (verify.receipt_ref) q.set('ref', verify.receipt_ref);
        q.set('cycle', billing_cycle);
        q.set('sent', '1');
        toast.info(t('accountCreatedVerify'));
        router.push(`/verify-email?${q.toString()}`);
        return;
      }
      if (isDuplicateEmailError(err)) {
        setError('email', { type: 'manual', message: DUPLICATE_EMAIL_MESSAGE });
        toast.error(DUPLICATE_EMAIL_MESSAGE);
        return;
      }
      toast.error(err instanceof Error ? err.message : t('signupFailed'));
    } finally {
      setLoading(false);
    }
  };

  if (!subscription_tier) {
    return <SignupLoading message={t('signupLoadingPlan')} />;
  }

  const linkStyle = { color: AUTH_ORANGE };

  return (
    <AuthLightShell
      title={t('signupTitle')}
      subtitle={
        subscription_tier ? t('signupSubtitlePlan', { tier: subscription_tier }) : t('signupSubtitle')
      }
      wide
    >
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="full_name" className={authLightLabelClass}>
              {t('fullName')}
            </Label>
            <div className="relative">
              <User className={authLightIconClass} />
              <Input
                id="full_name"
                autoComplete="name"
                placeholder="John Smith"
                className={authLightFieldClass}
                {...register('full_name')}
              />
            </div>
            {errors.full_name && <p className={authLightErrorClass}>{errors.full_name.message as string}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="email" className={authLightLabelClass}>
              {t('email')}
            </Label>
            <div className="relative">
              <Mail className={authLightIconClass} />
              <Input
                id="email"
                type="email"
                autoComplete="email"
                placeholder="name@company.com"
                className={authLightFieldClass}
                {...register('email', {
                  onBlur: async (e) => {
                    const dup = await assertEmailAvailable(e.target.value);
                    if (dup) setError('email', { type: 'manual', message: dup });
                  },
                })}
              />
            </div>
            {errors.email && <p className={authLightErrorClass}>{errors.email.message as string}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="password" className={authLightLabelClass}>
              {t('password')}
            </Label>
            <div className="relative">
              <Lock className={authLightIconClass} />
              <Input
                id="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                placeholder="Create a password"
                className={cn(authLightFieldClass, 'pr-11')}
                {...register('password')}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700 dark:text-neutral-500 dark:hover:text-neutral-200"
                aria-label={showPassword ? t('hidePassword') : t('showPassword')}
              >
                {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
            {errors.password && <p className={authLightErrorClass}>{errors.password.message as string}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="company_name" className={authLightLabelClass}>
              {t('companyName')}
            </Label>
            <div className="relative">
              <Building2 className={authLightIconClass} />
              <Input
                id="company_name"
                autoComplete="organization"
                placeholder="Acme Services Ltd"
                className={authLightFieldClass}
                {...register('company_name')}
              />
            </div>
            {errors.company_name && (
              <p className={authLightErrorClass}>{errors.company_name.message as string}</p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label className={authLightLabelClass}>{t('industry')}</Label>
            <Select onValueChange={(v) => setValue('industry', v, { shouldValidate: true })}>
              <SelectTrigger className={authLightSelectClass}>
                <SelectValue placeholder={t('selectIndustry')} />
              </SelectTrigger>
              <SelectContent>
                {INDUSTRIES.map((v, i) => (
                  <SelectItem key={v} value={v}>
                    {industryLabels[i] ?? v}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {errors.industry && <p className={authLightErrorClass}>{errors.industry.message as string}</p>}
          </div>
          <div className="space-y-1.5">
            <Label className={authLightLabelClass}>{t('workforceSize')}</Label>
            <Select onValueChange={(v) => setValue('workforce_size', v, { shouldValidate: true })}>
              <SelectTrigger className={authLightSelectClass}>
                <SelectValue placeholder={t('selectSize')} />
              </SelectTrigger>
              <SelectContent>
                {WORKFORCE.map((v, i) => (
                  <SelectItem key={v} value={v}>
                    {workforceLabels[i] ?? v}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {errors.workforce_size && (
              <p className={authLightErrorClass}>{errors.workforce_size.message as string}</p>
            )}
          </div>
        </div>
        <p className={cn('text-xs leading-relaxed', authLightMutedClass)}>
          {t('signupPrivacyPrefix')}{' '}
          <Link href="/terms" className="font-medium" style={linkStyle}>
            {t('signupPrivacyTerms')}
          </Link>{' '}
          {t('signupPrivacyAnd')}{' '}
          <Link href="/privacy" className="font-medium" style={linkStyle}>
            {t('signupPrivacyPolicy')}
          </Link>
          .
        </p>
        <TurnstileWidget action="signup" />
        <Button
          type="submit"
          disabled={loading}
          className="relative h-12 w-full rounded-xl text-[15px] font-semibold text-white hover:opacity-95 disabled:opacity-60"
          style={authLightPrimaryStyle}
        >
          <span>{loading ? t('creatingAccount') : t('createAccount')}</span>
          {!loading && <ChevronRight className="absolute right-4 size-5" />}
        </Button>
      </form>

      {googleEnabled && (
        <>
          <div className="my-5 flex items-center gap-3">
            <span className="h-px flex-1 bg-neutral-200 dark:bg-white/10" />
            <span className="text-xs text-neutral-400 dark:text-neutral-500">{t('orDivider')}</span>
            <span className="h-px flex-1 bg-neutral-200 dark:bg-white/10" />
          </div>
          <button
            type="button"
            onClick={startGoogleSignup}
            disabled={loading}
            className={authLightSecondaryBtnClass}
          >
            <GoogleIcon className="size-5 shrink-0" />
            <span>{t('continueWithGoogle')}</span>
          </button>
        </>
      )}

      <p className={cn('mt-5 text-center text-sm', authLightMutedClass)}>
        {tc('alreadyHaveAccount')}{' '}
        <Link href="/login" className="font-semibold" style={linkStyle}>
          {tc('signIn')}
        </Link>
        {' · '}
        <Link href="/pricing" className="font-semibold" style={linkStyle}>
          {tc('viewPlans')}
        </Link>
      </p>
    </AuthLightShell>
  );
}

function SignupLoading({ message }: { message: string }) {
  const tc = useTranslations('common');
  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-4 bg-[#F7F8FB] px-4 text-neutral-900 dark:bg-[#0B0E13] dark:text-neutral-100">
      <Loader2 className="size-8 animate-spin" style={{ color: AUTH_ORANGE }} />
      <p className="text-neutral-600 dark:text-neutral-300">{message}</p>
      <p className={cn('text-sm', authLightMutedClass)}>
        <Link href="/pricing" className="font-medium" style={{ color: AUTH_ORANGE }}>
          {tc('viewPlans')}
        </Link>
        {' · '}
        <Link href="/login" className="font-medium" style={{ color: AUTH_ORANGE }}>
          {tc('signIn')}
        </Link>
      </p>
    </div>
  );
}

function SignupFallback() {
  const t = useTranslations('auth');
  return <SignupLoading message={t('signupPreparing')} />;
}

export default function SignupPage() {
  return (
    <Suspense fallback={<SignupFallback />}>
      <SignupForm />
    </Suspense>
  );
}
