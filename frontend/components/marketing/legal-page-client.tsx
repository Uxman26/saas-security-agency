'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { SitePage } from '@/components/marketing/fx/site-page';
import { LegalHeader } from '@/components/marketing/legal-header';

type LegalKey = 'privacy' | 'terms' | 'cookies' | 'dpa' | 'accessibility' | 'security';

export function LegalPageClient({ page }: { page: LegalKey }) {
  const t = useTranslations(`marketing.legal.${page}`);
  const tf = useTranslations('marketing.legal');

  return (
    <SitePage theme="graphite">
      <LegalHeader title={t('title')} />
      <article className="legal-prose mx-auto max-w-3xl px-6 py-12 md:px-10 md:pb-24">
        <p>{t('body')}</p>
        <p className="not-prose mt-16 border-t border-border pt-6 text-sm text-muted-foreground">
          {tf('footerPrefix')}{' '}
          <Link href="/book-demo" className="text-primary hover:underline">{tf('footerLink')}</Link>{' '}
          {tf('footerSuffix')}
        </p>
      </article>
    </SitePage>
  );
}
