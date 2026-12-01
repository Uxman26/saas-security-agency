import type { ReactNode } from 'react';
import Link from 'next/link';
import { SitePage } from '@/components/marketing/fx/site-page';
import { LegalHeader } from '@/components/marketing/legal-header';

type Props = {
  title: string;
  children: ReactNode;
  effectiveDate?: string;
  version?: string;
};

/** Legal documents — "graphite" reading room: no 3D, generous measure, brand accent. */
export function LegalPage({ title, children, effectiveDate, version }: Props) {
  return (
    <SitePage theme="graphite">
      <LegalHeader title={title}>
        {(effectiveDate || version) && (
          <>
            <div className="mt-6 flex flex-wrap gap-2">
              {effectiveDate ? <span className="legal-chip">Effective {effectiveDate}</span> : null}
              {version ? <span className="legal-chip">Version {version}</span> : null}
            </div>
            <p className="mt-4 max-w-2xl text-sm text-muted-foreground">
              English is the authoritative language of this document. For assistance, contact{' '}
              <a className="text-primary hover:underline" href="mailto:info@controlops.co.uk">
                info@controlops.co.uk
              </a>
              .
            </p>
          </>
        )}
      </LegalHeader>
      <article className="legal-prose mx-auto max-w-3xl px-6 pb-24 md:px-10">
        {children}
        <p className="not-prose mt-16 border-t border-border pt-6 text-sm text-muted-foreground">
          For questions,{' '}
          <Link href="/book-demo" className="text-primary hover:underline">
            book a demo
          </Link>{' '}
          or contact your ControlOps representative.
        </p>
      </article>
    </SitePage>
  );
}
