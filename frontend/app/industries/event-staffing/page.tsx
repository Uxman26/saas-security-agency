import { IndustryPageClient } from '@/components/marketing/industry-page-client';
import { eventIndustryMetadata } from '@/lib/marketing-seo';
import { IndustryJsonLd } from '@/components/seo/page-json-ld';

export const metadata = eventIndustryMetadata;

export default function EventStaffingPage() {
  return (
    <>
      <IndustryJsonLd industry="event" name="Event Staffing" path="/industries/event-staffing" />
      <IndustryPageClient industry="event" />
    </>
  );
}
