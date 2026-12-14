'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ThemeToggle } from '@/components/theme-toggle';
import { api } from '@/lib/api';
import { toast } from '@/lib/toast';
import { Loader2, Mail } from 'lucide-react';

const RESEND_COOLDOWN_SECONDS = 60;

function VerifyEmailContent() {
  const t = useTranslations('verify');
  const tc = useTranslations('common');
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get('token') || '';
  const email = searchParams.get('email') || '';
  const ref = searchParams.get('ref') || '';
  const cycle = searchParams.get('cycle') || '';
  const coupon = searchParams.get('coupon') || '';
  const signupCompanyId = (searchParams.get('cid') || '').trim();
  const trialDays = Number(searchParams.get('trial_days') || 0);
  const [companyLoginId, setCompanyLoginId] = useState(signupCompanyId);
  const [verifying, setVerifying] = useState(!!token);
  const [verified, setVerified] = useState(false);
  const [resending, setResending] = useState(false);
  // The email was just sent by signup, so start the resend window straight away.
  const [cooldown, setCooldown] = useState(searchParams.get('sent') === '1' ? RESEND_COOLDOWN_SECONDS : 0);
  const verifyStarted = useRef(false);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = window.setTimeout(() => setCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearTimeout(id);
  }, [cooldown]);

  useEffect(() => {
    if (!token || verifyStarted.current) return;
    verifyStarted.current = true;
    api.auth
      .verifyEmail(token)
      .then((res) => {
        setVerified(true);
        if (res.company_login_id) setCompanyLoginId(res.company_login_id);
        toast.success(t('emailVerifiedToast'));
        // The server decides the next step, so a link opened in a fresh tab (no signup
        // state) still lands on payment — or on sign-in for trial / already-paid tenants.
        const payRef = res.next_step === 'payment' ? res.receipt_ref || ref : '';
        if (payRef) {
          const q = new URLSearchParams({ ref: payRef });
          const payCycle = cycle || res.billing_cycle || '';
          if (payCycle) q.set('cycle', payCycle);
          if (coupon) q.set('coupon', coupon);
          q.set('checkout', '1');
          router.replace(`/payment-pending?${q.toString()}`);
        }
        // Sign-in next: stay here so the Company ID is on screen, not lost in a redirect.
      })
      .catch((e: Error) => toast.error(e.message || t('verificationFailed')))
      .finally(() => setVerifying(false));
  }, [token, ref, cycle, coupon, router, t]);

  const resend = async () => {
    if (!email) {
      toast.warning(t('emailMissing'));
      return;
    }
    if (cooldown > 0) return;
    setResending(true);
    try {
      const res = await api.auth.resendVerification(email);
      toast.success(t('sent'));
      setCooldown(res.retry_after_seconds || RESEND_COOLDOWN_SECONDS);
    } catch (e: unknown) {
      const wait = (e as { retryAfterSeconds?: number }).retryAfterSeconds;
      if (wait && wait > 0) setCooldown(wait);
      toast.error(e instanceof Error ? e.message : t('couldNotResend'));
    } finally {
      setResending(false);
    }
  };

  const resendLabel = cooldown > 0 ? t('resendIn', { seconds: cooldown }) : t('resend');
  const loginHref = `/login?${new URLSearchParams({
    ...(companyLoginId ? { company_id: companyLoginId } : {}),
    ...(email ? { email } : {}),
  }).toString()}`;
  const companyIdBox = companyLoginId ? (
    <div className="w-full rounded-md border border-primary/30 bg-primary/5 p-3 text-center">
      <p className="text-xs text-muted-foreground">{t('companyIdLabel')}</p>
      <p className="font-mono text-lg font-bold tracking-wider">{companyLoginId}</p>
      <p className="text-xs text-muted-foreground mt-1">{t('companyIdHint')}</p>
    </div>
  ) : null;

  if (token) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-gradient-to-br from-background via-background to-primary/5">
        <div className="absolute top-4 end-4">
          <ThemeToggle />
        </div>
        <Card className="w-full max-w-lg shadow-xl">
          <CardHeader className="text-center">
            <CardTitle className="text-2xl">{verified ? t('verified') : t('verifying')}</CardTitle>
            <CardDescription>
              {verifying ? t('wait') : verified ? t('verifiedSignIn') : t('invalid')}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col items-center gap-4">
            {verifying && <Loader2 className="size-8 animate-spin text-muted-foreground" />}
            {verified && (
              <>
                {companyIdBox}
                <Button asChild className="w-full">
                  <Link href={loginHref}>{t('signInNow')}</Link>
                </Button>
              </>
            )}
            {!verifying && !verified && (
              <>
                {email ? (
                  <Button variant="outline" onClick={() => void resend()} disabled={resending || cooldown > 0}>
                    {resending ? <Loader2 className="size-4 me-2 animate-spin" /> : null}
                    {resendLabel}
                  </Button>
                ) : null}
                <Button asChild variant="ghost">
                  <Link href="/login">{tc('backToSignIn')}</Link>
                </Button>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-gradient-to-br from-background via-background to-primary/5">
      <div className="absolute top-4 end-4">
        <ThemeToggle />
      </div>
      <Card className="w-full max-w-lg shadow-xl">
        <CardHeader className="text-center">
          <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
            <Mail className="size-6" />
          </div>
          <CardTitle className="text-2xl">{t('title')}</CardTitle>
          <CardDescription>
            {t('descriptionClear', { email: email ? t('emailTo', { email }) : '' })}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <ol className="list-decimal space-y-1 rounded-md border bg-muted/40 p-4 ps-8 text-sm text-muted-foreground">
            <li>{t('step1')}</li>
            <li>{t('step2')}</li>
            <li>{trialDays > 0 ? t('step3Trial', { days: trialDays }) : t('step3')}</li>
          </ol>
          {companyIdBox}
          {email && (
            <Button className="w-full" variant="outline" onClick={() => void resend()} disabled={resending || cooldown > 0}>
              {resending ? <Loader2 className="size-4 me-2 animate-spin" /> : null}
              {resendLabel}
            </Button>
          )}
          <Button asChild className="w-full" variant="ghost">
            <Link href="/login">{tc('backToSignIn')}</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

export default function VerifyEmailPage() {
  const tv = useTranslations('verify');
  return (
    <Suspense fallback={<div className="min-h-screen flex items-center justify-center">{tv('loading')}</div>}>
      <VerifyEmailContent />
    </Suspense>
  );
}
