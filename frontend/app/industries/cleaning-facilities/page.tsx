import { IndustryPageClient } from '@/components/marketing/industry-page-client';
import { cleaningIndustryMetadata } from '@/lib/marketing-seo';
import { IndustryJsonLd } from '@/components/seo/page-json-ld';

export const metadata = cleaningIndustryMetadata;

export default function CleaningIndustryPage() {
  return (
    <>
      <IndustryJsonLd industry="cleaning" name="Cleaning & Facilities" path="/industries/cleaning-facilities" />
      <IndustryPageClient industry="cleaning" />
    </>
  );
}
