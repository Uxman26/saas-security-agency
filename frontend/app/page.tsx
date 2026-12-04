import { homeMetadata } from '@/lib/marketing-seo';
import { HomePage } from '@/components/marketing/home-page';
import { HomeJsonLd } from '@/components/seo/page-json-ld';

export const metadata = homeMetadata;

export default function Page() {
  return (
    <>
      <HomeJsonLd />
      <HomePage />
    </>
  );
}
