import type { Metadata } from 'next';
import { OG_ALT } from '@/lib/marketing-seo';
import { SITE_URL } from '@/lib/site';
import type { Post } from '@/lib/blog';

export const BLOG_TITLE = 'ControlOps Blog | Rotas, Security and Workforce Operations';
export const BLOG_DESCRIPTION =
  'Practical guides for UK security, cleaning and multi-site service businesses on staff scheduling, workforce records, payroll preparation and invoicing.';

export const rssTypes = {
  'application/rss+xml': [{ url: SITE_URL + '/blog/rss.xml', title: 'ControlOps Blog' }],
};

export const blogMetadata = (opts: {
  title: string;
  description: string;
  path: string;
  post?: Post;
}): Metadata => {
  const url = SITE_URL + opts.path;
  const image = { url: '/opengraph-image.png', width: 1200, height: 630, alt: OG_ALT };
  const shared = { locale: 'en_GB', url, siteName: 'ControlOps', title: opts.title, description: opts.description, images: [image] };
  return {
    title: { absolute: opts.title },
    description: opts.description,
    metadataBase: new URL(SITE_URL),
    ...(opts.post ? { authors: [{ name: opts.post.author, url: SITE_URL }], keywords: opts.post.keywords } : {}),
    alternates: { canonical: url, types: rssTypes },
    robots: { index: true, follow: true, googleBot: { index: true, follow: true } },
    openGraph: opts.post
      ? {
          ...shared,
          type: 'article',
          publishedTime: opts.post.published + 'T00:00:00Z',
          modifiedTime: opts.post.updated + 'T00:00:00Z',
          authors: [opts.post.author],
        }
      : { ...shared, type: 'website' },
    twitter: {
      card: 'summary_large_image',
      title: opts.title,
      description: opts.description,
      images: [{ url: '/opengraph-image.png', alt: OG_ALT }],
    },
  };
};
