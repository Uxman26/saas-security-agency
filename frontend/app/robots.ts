import type { MetadataRoute } from 'next';
import { PRIVATE_ROOTS, SITE_URL } from '@/lib/site';

/** App, auth and API paths: never useful in search results or AI answers. */
const DISALLOW = [
  ...PRIVATE_ROOTS.map((root) => (root === 'auth' ? '/auth/' : `/${root}`)),
  '/api/',
  '/swagger',
];

/**
 * Search and AI crawlers we explicitly welcome on the public marketing site.
 * A crawler that matches a named group ignores the `*` group, so each group repeats
 * the same Disallow list — the private app stays blocked for every bot.
 */
const AI_AND_SEARCH_BOTS = [
  'Googlebot',
  'Bingbot',
  'GPTBot',
  'OAI-SearchBot',
  'ChatGPT-User',
  'PerplexityBot',
  'Perplexity-User',
  'ClaudeBot',
  'Claude-SearchBot',
  'Claude-User',
  'Google-Extended',
  'Applebot',
  'Applebot-Extended',
  'DuckAssistBot',
  'CCBot',
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: AI_AND_SEARCH_BOTS, allow: '/', disallow: DISALLOW },
      { userAgent: '*', allow: '/', disallow: DISALLOW },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL.replace(/^https?:\/\//, ''),
  };
}
