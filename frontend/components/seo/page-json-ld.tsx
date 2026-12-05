import { getTranslations } from 'next-intl/server';
import { JsonLd } from '@/components/seo/json-ld';
import { getPublicPlans } from '@/lib/seo/public-plans';
import { breadcrumbNode, faqNode, graph, softwareNode, webPageNode } from '@/lib/seo/json-ld';

type Crumb = { name: string; path: string };

/** SoftwareApplication (with live plan prices when the API answers) + page breadcrumb. */
export async function SoftwareJsonLd({ crumbs = [] }: { crumbs?: Crumb[] }) {
  const plans = await getPublicPlans();
  return <JsonLd data={graph(softwareNode(plans), crumbs.length ? breadcrumbNode(crumbs) : null)} />;
}

/** Home page: product entity + the FAQ that is shown on the page. */
export async function HomeJsonLd() {
  const [plans, t] = await Promise.all([getPublicPlans(), getTranslations('marketing.home')]);
  const faqs = (t.raw('faqs') as { q: string; a: string }[] | undefined) ?? [];
  return <JsonLd data={graph(softwareNode(plans), faqNode(faqs, '/'))} />;
}

export type IndustryKey = 'security' | 'cleaning' | 'event' | 'temporary';

/** Industry pages: breadcrumb + the page's visible FAQ accordion. */
export async function IndustryJsonLd({ industry, name, path }: { industry: IndustryKey; name: string; path: string }) {
  const t = await getTranslations(`marketing.industries.${industry}`);
  const faqs = (t.raw('faqs') as { q: string; a: string }[] | undefined) ?? [];
  return (
    <JsonLd
      data={graph(
        breadcrumbNode([
          { name: 'Industries', path: '/industries' },
          { name, path },
        ]),
        faqNode(faqs, path)
      )}
    />
  );
}

export function BreadcrumbJsonLd({ crumbs, page }: { crumbs: Crumb[]; page?: { name: string; description?: string } }) {
  const last = crumbs[crumbs.length - 1];
  return (
    <JsonLd
      data={graph(
        page && last ? webPageNode({ path: last.path, name: page.name, description: page.description }) : null,
        breadcrumbNode(crumbs)
      )}
    />
  );
}
