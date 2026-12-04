import { JsonLd } from '@/components/seo/json-ld';
import { graph, organizationNode, websiteNode } from '@/lib/seo/json-ld';

/**
 * Site-wide entity graph (every page): who publishes the site. Page-specific nodes
 * (SoftwareApplication with live prices, FAQPage, BreadcrumbList) are emitted by the pages
 * that actually show that content.
 */
export function SiteJsonLd() {
  return <JsonLd data={graph(organizationNode(), websiteNode())} />;
}
