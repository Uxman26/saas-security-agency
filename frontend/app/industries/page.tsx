import { IndustriesIndexContent } from '@/components/marketing/industries-index-content';
import { industriesMetadata } from '@/lib/marketing-seo';
import { BreadcrumbJsonLd } from '@/components/seo/page-json-ld';

export const metadata = industriesMetadata;

export default function IndustriesPage() {
  return (
    <>
      <BreadcrumbJsonLd crumbs={[{ name: 'Industries', path: '/industries' }]} />
      <IndustriesIndexContent />
    </>
  );
}
