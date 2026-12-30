import type { NextConfig } from "next";
import createNextIntlPlugin from 'next-intl/plugin';
import { PRIVATE_ROOTS } from './lib/site';

const withNextIntl = createNextIntlPlugin('./i18n/request.ts');

// Shared with app/robots.ts so the crawl block and the noindex header cover the same paths.
const privateRoots = PRIVATE_ROOTS;

const noStore = { key: 'Cache-Control', value: 'private, no-store, max-age=0, must-revalidate' };
// Belt and braces with robots.txt: if a private URL is ever discovered via a link, it is still kept out of the index.
const noIndex = { key: 'X-Robots-Tag', value: 'noindex, nofollow' };

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingIncludes: {
    '/blog': ['./content/blog/**/*.md'],
    '/blog/*': ['./content/blog/**/*.md'],
    '/sitemap.xml': ['./content/blog/**/*.md'],
    '/llms.txt': ['./content/blog/**/*.md'],
    '/llms-full.txt': ['./content/blog/**/*.md'],
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self)' },
        ],
      },
      ...privateRoots.flatMap((root) => [
        { source: `/${root}`, headers: [noStore, noIndex] },
        { source: `/${root}/:path*`, headers: [noStore, noIndex] },
      ]),
      {
        source: '/ControlOps-Logos/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
      {
        source: '/image.png',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' }],
      },
      {
        source: '/image-dark.png',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' }],
      },
      {
        source: '/robots.txt',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=3600, stale-while-revalidate=86400' }],
      },
      {
        source: '/opengraph-image.png',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' }],
      },
      {
        source: '/llms.txt',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=3600, stale-while-revalidate=86400' }],
      },
      {
        source: '/llms-full.txt',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=3600, stale-while-revalidate=86400' }],
      },
      {
        source: '/badges/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=604800, stale-while-revalidate=2592000' }],
      },
      {
        source: '/sitemap.xml',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=3600, stale-while-revalidate=86400' }],
      },
    ];
  },
};

export default withNextIntl(nextConfig);
