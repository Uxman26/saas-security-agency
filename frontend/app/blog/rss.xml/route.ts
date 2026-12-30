import { Marked } from 'marked';
import { BLOG_DESCRIPTION } from '@/lib/blog-seo';
import { getPosts, postPath } from '@/lib/blog';
import { SITE_URL } from '@/lib/site';

export const dynamic = 'force-static';

const xml = (s: string) =>
  s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c] as string);

export function GET() {
  const posts = getPosts();
  const parser = new Marked({
    renderer: {
      html() {
        return '';
      },
    },
  });

  const items = posts.map((post) => {
    const url = SITE_URL + postPath(post);
    const body = post.body.replace(/\]\(\/(?!\/)/g, '](' + SITE_URL + '/');
    const summary = '<p><strong>In brief.</strong> ' + xml(post.summary) + '</p>';
    const content = summary + parser.parse(body, { async: false });
    return [
      '<item>',
      '<title>' + xml(post.title) + '</title>',
      '<link>' + xml(url) + '</link>',
      '<guid isPermaLink="true">' + xml(url) + '</guid>',
      '<pubDate>' + new Date(post.published + 'T00:00:00Z').toUTCString() + '</pubDate>',
      '<dc:creator>' + xml(post.author) + '</dc:creator>',
      '<description>' + xml(post.description) + '</description>',
      '<content:encoded>' + xml(content) + '</content:encoded>',
      '</item>',
    ].join('');
  });

  const latest = posts.map((p) => p.updated).sort().at(-1);
  const feed = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">',
    '<channel>',
    '<title>ControlOps Blog</title>',
    '<link>' + xml(SITE_URL + '/blog') + '</link>',
    '<description>' + xml(BLOG_DESCRIPTION) + '</description>',
    '<language>en-gb</language>',
    '<atom:link href="' + xml(SITE_URL + '/blog/rss.xml') + '" rel="self" type="application/rss+xml" />',
    ...(latest ? ['<lastBuildDate>' + new Date(latest + 'T00:00:00Z').toUTCString() + '</lastBuildDate>'] : []),
    ...items,
    '</channel>',
    '</rss>',
    '',
  ].join('\n');

  return new Response(feed, { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } });
}
