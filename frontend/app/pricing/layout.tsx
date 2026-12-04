import { pricingMetadata } from '@/lib/marketing-seo';
import { SoftwareJsonLd } from '@/components/seo/page-json-ld';

export const metadata = pricingMetadata;

export default function PricingLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <SoftwareJsonLd crumbs={[{ name: 'Pricing', path: '/pricing' }]} />
      {children}
    </>
  );
}
