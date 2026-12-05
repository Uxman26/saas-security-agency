import { IndustryPageClient } from '@/components/marketing/industry-page-client';
import { securityIndustryMetadata } from '@/lib/marketing-seo';
import { IndustryJsonLd } from '@/components/seo/page-json-ld';

export const metadata = securityIndustryMetadata;

export default function SecurityIndustryPage() {
  return (
    <>
      <IndustryJsonLd industry="security" name="Security" path="/industries/security" />
      <IndustryPageClient industry="security" />
    </>
  );
}
