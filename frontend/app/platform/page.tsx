import { PlatformContent } from '@/components/marketing/platform-content';
import { platformMetadata } from '@/lib/marketing-seo';
import { SoftwareJsonLd } from '@/components/seo/page-json-ld';

export const metadata = platformMetadata;

export default function PlatformPage() {
  return (
    <>
      <SoftwareJsonLd crumbs={[{ name: 'Platform', path: '/platform' }]} />
      <PlatformContent />
    </>
  );
}
