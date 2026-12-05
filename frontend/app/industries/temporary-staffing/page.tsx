import { IndustryPageClient } from '@/components/marketing/industry-page-client';
import { staffingIndustryMetadata } from '@/lib/marketing-seo';
import { IndustryJsonLd } from '@/components/seo/page-json-ld';

export const metadata = staffingIndustryMetadata;

export default function TemporaryStaffingPage() {
  return (
    <>
      <IndustryJsonLd industry="temporary" name="Temporary Staffing" path="/industries/temporary-staffing" />
      <IndustryPageClient industry="temporary" />
    </>
  );
}
