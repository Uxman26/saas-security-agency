import { HelpShell, HelpHubGrid } from '@/components/help/help-shell';
import { helpMetadata } from '@/lib/marketing-seo';
import { BreadcrumbJsonLd } from '@/components/seo/page-json-ld';

export const metadata = helpMetadata;

export default function HelpPage() {
  return (
    <>
      <BreadcrumbJsonLd crumbs={[{ name: 'Help Centre', path: '/help' }]} />
      <HelpShell>
        <HelpHubGrid />
      </HelpShell>
    </>
  );
}
