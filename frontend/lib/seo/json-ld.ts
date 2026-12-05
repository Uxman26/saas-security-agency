import {
  SITE_EMAIL,
  SITE_LEGAL_NAME,
  SITE_NAME,
  SITE_SAME_AS,
  SITE_SUMMARY,
  SITE_URL,
} from '@/lib/site';
import { planName, type PublicPlan } from '@/lib/seo/public-plans';

/**
 * Schema.org builders. Everything here restates facts already visible on the site —
 * no ratings, reviews, customer counts or prices that are not on /pricing.
 */
export const ORG_ID = `${SITE_URL}/#organization`;
export const WEBSITE_ID = `${SITE_URL}/#website`;
export const SOFTWARE_ID = `${SITE_URL}/#software`;

type Json = Record<string, unknown>;

export function organizationNode(): Json {
  return {
    '@type': 'Organization',
    '@id': ORG_ID,
    name: SITE_NAME,
    alternateName: SITE_LEGAL_NAME,
    url: SITE_URL,
    logo: {
      '@type': 'ImageObject',
      url: `${SITE_URL}/ControlOps-Logos/controlOps-logo.png`,
      width: 931,
      height: 851,
    },
    image: `${SITE_URL}/opengraph-image.png`,
    description: SITE_SUMMARY,
    email: SITE_EMAIL,
    contactPoint: {
      '@type': 'ContactPoint',
      contactType: 'sales',
      email: SITE_EMAIL,
      url: `${SITE_URL}/book-demo`,
      areaServed: 'GB',
      availableLanguage: ['en', 'ar'],
    },
    address: { '@type': 'PostalAddress', addressCountry: 'GB' },
    areaServed: { '@type': 'Country', name: 'United Kingdom' },
    sameAs: [...SITE_SAME_AS],
  };
}

export function websiteNode(): Json {
  return {
    '@type': 'WebSite',
    '@id': WEBSITE_ID,
    name: SITE_NAME,
    alternateName: SITE_LEGAL_NAME,
    url: SITE_URL,
    inLanguage: 'en-GB',
    publisher: { '@id': ORG_ID },
  };
}

export function softwareNode(plans: PublicPlan[] = []): Json {
  const node: Json = {
    '@type': 'SoftwareApplication',
    '@id': SOFTWARE_ID,
    name: SITE_NAME,
    alternateName: SITE_LEGAL_NAME,
    applicationCategory: 'BusinessApplication',
    applicationSubCategory: 'Workforce management and rota scheduling software',
    operatingSystem: 'Web, iOS, Android',
    url: SITE_URL,
    description: SITE_SUMMARY,
    image: `${SITE_URL}/opengraph-image.png`,
    publisher: { '@id': ORG_ID },
    featureList: [
      'Staff, contractor and subcontractor records',
      'SIA licence, right-to-work and document expiry tracking',
      'Client sites, contacts and default rates',
      'Rota planner with table and timeline views',
      'Attendance: book-on, book-off and lateness',
      'QR checkpoint patrols with GPS validation',
      'Incidents and lone-worker check-ins',
      'Payroll preparation from published shifts',
      'Client invoicing from rota hours and charge rates',
      'Client portal and staff mobile apps',
    ],
  };
  // Prices mirror the live /pricing API. Set SEO_SCHEMA_PRICES=off to publish the offer without prices.
  if (plans.length && process.env.SEO_SCHEMA_PRICES !== 'off') {
    node.offers = plans.map((p) => ({
      '@type': 'Offer',
      name: `${planName(p)} plan`,
      description: '6-month free trial (card required). Prices exclude VAT.',
      price: p.price_gbp.toFixed(2),
      priceCurrency: 'GBP',
      url: `${SITE_URL}/pricing`,
      availability: 'https://schema.org/InStock',
      priceSpecification: {
        '@type': 'UnitPriceSpecification',
        price: p.price_gbp.toFixed(2),
        priceCurrency: 'GBP',
        valueAddedTaxIncluded: false,
        unitText: 'month',
        billingDuration: 'P1M',
      },
    }));
  } else {
    node.offers = {
      '@type': 'Offer',
      url: `${SITE_URL}/pricing`,
      priceCurrency: 'GBP',
      description: '6-month free trial (card required). Prices exclude VAT.',
    };
  }
  return node;
}

export function breadcrumbNode(items: { name: string; path: string }[]): Json {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: [{ name: 'Home', path: '/' }, ...items].map((it, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: it.name,
      item: `${SITE_URL}${it.path === '/' ? '' : it.path}`,
    })),
  };
}

/** Strip the light inline markup used in message strings (<hl>, **bold**, [label](href)). */
export function plainText(s: string): string {
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function faqNode(faqs: { q: string; a: string }[], path: string): Json | null {
  const items = faqs.filter((f) => f?.q && f?.a);
  if (!items.length) return null;
  return {
    '@type': 'FAQPage',
    '@id': `${SITE_URL}${path === '/' ? '' : path}#faq`,
    mainEntity: items.map((f) => ({
      '@type': 'Question',
      name: plainText(f.q),
      acceptedAnswer: { '@type': 'Answer', text: plainText(f.a) },
    })),
  };
}

export function webPageNode(opts: { path: string; name: string; description?: string; type?: string }): Json {
  const url = `${SITE_URL}${opts.path === '/' ? '' : opts.path}`;
  return {
    '@type': opts.type || 'WebPage',
    '@id': `${url}#webpage`,
    url,
    name: opts.name,
    ...(opts.description ? { description: opts.description } : {}),
    isPartOf: { '@id': WEBSITE_ID },
    about: { '@id': SOFTWARE_ID },
    inLanguage: 'en-GB',
  };
}

export function graph(...nodes: (Json | null | undefined)[]): Json {
  return { '@context': 'https://schema.org', '@graph': nodes.filter(Boolean) };
}
