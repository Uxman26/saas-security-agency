'use client';

import { useEffect, useState, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { rememberNextPath, safeNextPath } from '@/lib/auth-routes';
import { homePathForRole } from '@/lib/nav-modules';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { loginSchema } from '@/lib/validation';
import { useAuth } from '@/contexts/auth-context';
import { toast } from '@/lib/toast';
import { parsePaymentPending, parseEmailVerificationRequired, parseAccountLocked, parsePasswordResetRequired } from '@/lib/sidebar-modules';
import { api } from '@/lib/api';
import { GoogleIcon } from '@/components/auth/google-icon';
import { Building2, ChevronRight, Eye, EyeOff, Lock, Mail } from 'lucide-react';
import { cn } from '@/lib/utils';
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
} from '@/components/auth/auth-light-shell';
import { TurnstileWidget } from '@/components/auth/turnstile-widget';

const ORANGE = AUTH_ORANGE;

function MicrosoftIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 23 23" aria-hidden>
      <path fill="#f25022" d="M1 1h10v10H1z" />
      <path fill="#00a4ef" d="M12 1h10v10H12z" />
      <path fill="#7fba00" d="M1 12h10v10H1z" />
      <path fill="#ffb900" d="M12 12h10v10H12z" />
    </svg>
  );
}

function AppleIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden fill="currentColor">
      <path d="M16.7 12.6c0-2.1 1.7-3.1 1.8-3.2-1-1.4-2.5-1.6-3-1.7-1.3-.1-2.5.8-3.1.8-.7 0-1.7-.7-2.8-.7-1.4 0-2.8.9-3.5 2.2-1.5 2.6-.4 6.5 1.1 8.6.7 1 1.6 2.2 2.7 2.1 1.1 0 1.5-.7 2.8-.7s1.7.7 2.8.7c1.2 0 1.9-1 2.6-2 .8-1.2 1.1-2.3 1.1-2.4-.1 0-2.2-.8-2.2-3.4zM14.4 6.4c.6-.7 1-1.7.9-2.7-0.9.1-2 .6-2.6 1.3-.6.6-1.1 1.6-.9 2.5 1 .1 2-.5 2.6-1.1z" />
    </svg>
  );
}

function LoginForm() {
  const t = useTranslations('auth');
  const tc = useTranslations('common');
  const router = useRouter();
  const searchParams = useSearchParams();
  const { login, completeMfa, user: signedInUser, loading: authLoading } = useAuth();
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [oauthProviders, setOauthProviders] = useState<Record<string, boolean>>({
    google: false,
    microsoft: false,
    apple: false,
  });
  const [lockoutSeconds, setLockoutSeconds] = useState(0);
  const [passwordResetRequired, setPasswordResetRequired] = useState(false);

  useEffect(() => {
    const err = searchParams.get('oauth_error');
    if (err) toast.error(err);
  }, [searchParams]);

  // The account already exists, so social sign-in sent the user back for their Company ID.
  const companyRequired = searchParams.get('company_required') === '1';

  useEffect(() => {
    if (lockoutSeconds <= 0) return;
    const id = window.setInterval(() => {
      setLockoutSeconds((s) => (s <= 1 ? 0 : s - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [lockoutSeconds]);

  useEffect(() => {
    api.auth
      .oauthProviders()
      .then((res) => {
        const map: Record<string, boolean> = {};
        for (const p of res.providers || []) map[p.provider] = !!p.enabled;
        setOauthProviders(map);
      })
      .catch(() => undefined);
  }, []);

  const {
    register,
    handleSubmit,
    watch,
    setError,
    setFocus,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(loginSchema),
    // Signup / verify / payment pages link here with ?company_id= so it is already filled in.
    defaultValues: {
      company_id: (searchParams.get('company_id') || '').trim().toUpperCase().slice(0, 32),
      email: (searchParams.get('email') || '').trim().slice(0, 254),
      password: '',
      remember_me: true,
    },
  });
  const rememberMe = watch('remember_me');
  const companyId = watch('company_id');

  useEffect(() => {
    if (!companyRequired) return;
    setError('company_id', { type: 'manual', message: 'Enter your Company ID to sign in' });
    setFocus('company_id');
  }, [companyRequired, setError, setFocus]);

  const next = safeNextPath(searchParams.get('next'));

  const goAfterLogin = (role?: string | null) => {
    router.push(next ?? homePathForRole(role));
  };

  // Already signed in (e.g. "Sign in" clicked in a new tab): skip the form and go to
  // the app. Not while this form is mid-login or asking for an MFA code.
  useEffect(() => {
    if (authLoading || !signedInUser || loading || mfaToken) return;
    router.replace(next ?? homePathForRole(signedInUser.role));
  }, [authLoading, signedInUser, loading, mfaToken, router, next]);

  const formatLockout = (total: number) => {
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const signInDisabled = loading || lockoutSeconds > 0 || passwordResetRequired;

  const onSubmit = async (data: {
    company_id: string;
    email: string;
    password: string;
    remember_me?: boolean;
  }) => {
    if (signInDisabled) return;
    setLoading(true);
    try {
      const result = await login(data.company_id, data.email, data.password, data.remember_me ?? true);
      setLockoutSeconds(0);
      setPasswordResetRequired(false);
      if ('mfa_required' in result) {
        setMfaToken(result.mfa_token);
        setMfaCode('');
        return;
      }
      goAfterLogin(result.user.role);
    } catch (err: unknown) {
      const pending = parsePaymentPending(err);
      if (pending?.receipt_ref) {
        router.push(`/payment-pending?ref=${encodeURIComponent(pending.receipt_ref)}&checkout=1`);
        return;
      }
      const verify = parseEmailVerificationRequired(err);
      if (verify?.email) {
        const q = new URLSearchParams({ email: verify.email });
        if (verify.receipt_ref) q.set('ref', verify.receipt_ref);
        router.push(`/verify-email?${q.toString()}`);
        return;
      }
      const locked = parseAccountLocked(err);
      if (locked) {
        const secs = Math.max(1, Math.ceil(locked.retry_after_seconds || 15 * 60));
        setLockoutSeconds(secs);
        setPasswordResetRequired(false);
        toast.error(locked.message || 'Account temporarily locked.');
        return;
      }
      const resetReq = parsePasswordResetRequired(err);
      if (resetReq) {
        setPasswordResetRequired(true);
        setLockoutSeconds(0);
        toast.error(resetReq.message || 'Password reset required.');
        return;
      }
      toast.error(err instanceof Error ? err.message : 'Email/phone or password was wrong');
    } finally {
      setLoading(false);
    }
  };

  const onMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaToken || mfaCode.trim().length < 6) {
      toast.error(t('mfaCodeRequired'));
      return;
    }
    setLoading(true);
    try {
      const signedIn = await completeMfa(mfaToken, mfaCode.trim());
      goAfterLogin(signedIn.role);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : t('mfaInvalid'));
    } finally {
      setLoading(false);
    }
  };

  // Only providers with credentials configured on the backend get a button.
  const socialButtons = (
    [
      { id: 'microsoft', label: 'Sign in with Microsoft', Icon: MicrosoftIcon },
      { id: 'google', label: 'Sign in with Google', Icon: GoogleIcon },
      { id: 'apple', label: 'Sign in with Apple', Icon: AppleIcon },
    ] as const
  ).filter(({ id }) => oauthProviders[id]);

  const startOAuth = (provider: string) => {
    if (!oauthProviders[provider]) {
      toast.error(`${provider[0].toUpperCase()}${provider.slice(1)} Sign In is not configured yet.`);
      return;
    }
    // Signing in always needs the Company ID — the same as the email/password form.
    // Brand-new users sign up from the Sign up page, which does not ask for one.
    const cid = (companyId || '').trim();
    if (cid.length < 3) {
      setError('company_id', { type: 'manual', message: 'Enter your Company ID to sign in' });
      setFocus('company_id');
      toast.error('Enter your Company ID first, then sign in.');
      return;
    }
    rememberNextPath(next);
    window.location.href = api.auth.oauthStartUrl(provider, !!rememberMe, cid);
  };

  return (
    <AuthLightShell
      title={mfaToken ? t('mfaTitle') : 'Welcome back'}
      subtitle={mfaToken ? t('mfaSubtitle') : 'Sign in to manage your workforce'}
    >
      {mfaToken ? (
        <form onSubmit={onMfaSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="mfa_code" className={authLightLabelClass}>
              {t('mfaCode')}
            </Label>
            <Input
              id="mfa_code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={8}
              placeholder="000000"
              className={cn(authLightFieldClass, 'pl-3 text-center text-lg tracking-[0.3em]')}
              value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
              autoFocus
            />
          </div>
          <Button
            type="submit"
            disabled={loading || mfaCode.length < 6}
            className="h-12 w-full rounded-xl text-white hover:opacity-95"
            style={{ background: ORANGE }}
          >
            {loading ? t('verifyingMfa') : t('verifyMfa')}
          </Button>
          <button
            type="button"
            className="w-full text-center text-sm font-medium"
            style={{ color: ORANGE }}
            onClick={() => {
              setMfaToken(null);
              setMfaCode('');
            }}
          >
            {t('mfaBack')}
          </button>
        </form>
      ) : (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSubmit(onSubmit)(e);
            }}
            className="space-y-4"
          >
            <div className="space-y-1.5">
              <Label htmlFor="company_id" className={authLightLabelClass}>
                {t('companyId')}
              </Label>
              <div className="relative">
                <Building2 className={authLightIconClass} />
                <Input
                  id="company_id"
                  autoComplete="organization"
                  placeholder="CO7K2M9QP4"
                  className={cn(authLightFieldClass, 'uppercase tracking-wide')}
                  {...register('company_id')}
                />
              </div>
              {errors.company_id && (
                <p className={authLightErrorClass}>{errors.company_id.message as string}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="email" className={authLightLabelClass}>
                Email or mobile number
              </Label>
              <div className="relative">
                <Mail className={authLightIconClass} />
                <Input
                  id="email"
                  type="text"
                  inputMode="email"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="you@example.com or 07700 900123"
                  className={authLightFieldClass}
                  {...register('email')}
                />
              </div>
              {errors.email && (
                <p className={authLightErrorClass}>{errors.email.message as string}</p>
              )}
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
                  autoComplete="current-password"
                  placeholder="••••••••"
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
              {errors.password && (
                <p className={authLightErrorClass}>{errors.password.message as string}</p>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 text-sm">
              <label className="flex cursor-pointer items-center gap-2 text-neutral-600 dark:text-neutral-300">
                <input
                  type="checkbox"
                  className="size-4 rounded border-neutral-300 dark:border-white/20"
                  style={{ accentColor: ORANGE }}
                  {...register('remember_me')}
                />
                <span>{t('rememberMe')}</span>
              </label>
              <Link href="/forgot-password" className="font-medium" style={{ color: ORANGE }}>
                {t('forgotPassword')}
              </Link>
            </div>

            {lockoutSeconds > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                <p className="font-medium">Account temporarily locked</p>
                <p className="mt-0.5 text-amber-800/90 dark:text-amber-200/80">
                  Too many failed sign-in attempts. Try again in{' '}
                  <span className="font-semibold tabular-nums">{formatLockout(lockoutSeconds)}</span>.
                </p>
              </div>
            )}

            {passwordResetRequired && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-900 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200">
                <p className="font-medium">Password reset required</p>
                <p className="mt-0.5">
                  Your account is locked until you reset your password.{' '}
                  <Link href="/forgot-password" className="font-semibold underline">
                    Reset password
                  </Link>
                </p>
              </div>
            )}

            <TurnstileWidget action="login" />

            <Button
              type="submit"
              disabled={signInDisabled}
              className="relative h-12 w-full rounded-xl text-[15px] font-semibold text-white hover:opacity-95 disabled:opacity-60"
              style={authLightPrimaryStyle}
            >
              <span>
                {loading
                  ? t('signingIn')
                  : lockoutSeconds > 0
                    ? `Locked (${formatLockout(lockoutSeconds)})`
                    : passwordResetRequired
                      ? 'Reset required'
                      : 'Sign In'}
              </span>
              {!loading && lockoutSeconds <= 0 && !passwordResetRequired && (
                <ChevronRight className="absolute right-4 size-5" />
              )}
            </Button>
          </form>

          {socialButtons.length > 0 && (
          <>
          <div className="my-5 flex items-center gap-3">
            <span className="h-px flex-1 bg-neutral-200 dark:bg-white/10" />
            <span className="text-xs text-neutral-400 dark:text-neutral-500">or</span>
            <span className="h-px flex-1 bg-neutral-200 dark:bg-white/10" />
          </div>

          <div className="space-y-2.5">
            {socialButtons.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => startOAuth(id)}
                disabled={loading}
                className={authLightSecondaryBtnClass}
              >
                <Icon className="size-5 shrink-0" />
                <span>{label}</span>
              </button>
            ))}
          </div>
          </>
          )}

          <p className={cn('mt-5 text-center text-sm', authLightMutedClass)}>
            {tc('dontHaveAccount')}{' '}
            <Link href="/pricing" className="font-semibold" style={{ color: ORANGE }}>
              {tc('signUp')}
            </Link>
          </p>
        </>
      )}
    </AuthLightShell>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="min-h-svh bg-[#F7F8FB] dark:bg-[#0B0E13]" />}>
      <LoginForm />
    </Suspense>
  );
}
