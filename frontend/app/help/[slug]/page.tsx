import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { HelpShell } from '@/components/help/help-shell';
import { HelpArticleRenderer } from '@/components/help/help-article-renderer';
import { getAllHelpSlugs, getHelpArticle } from '@/lib/help-content';
import { SITE_URL } from '@/lib/site';
import { BreadcrumbJsonLd } from '@/components/seo/page-json-ld';
import { JsonLd } from '@/components/seo/json-ld';
import { faqNode, graph } from '@/lib/seo/json-ld';
import type { HelpArticle } from '@/lib/help-content';

/** Article description, topped up with the article's own first paragraph so it reaches ~150 chars. */
function metaDescription(article: HelpArticle) {
  let d = article.description.trim();
  const para = article.body.find((b) => b.type === 'paragraph');
  if (d.length < 110 && para && 'text' in para) {
    const extra = para.text.trim();
    d = `${d.replace(/\.?$/, '.')} ${extra}`;
  }
  if (d.length > 158) d = `${d.slice(0, 155).replace(/\s+\S*$/, '')}…`;
  return d;
}

/** The FAQ article is question headings followed by answers; expose them as FAQPage. */
function helpFaqs(article: HelpArticle) {
  const out: { q: string; a: string }[] = [];
  let q: string | null = null;
  let a: string[] = [];
  const flush = () => {
    if (q && a.length) out.push({ q, a: a.join(' ') });
    q = null;
    a = [];
  };
  for (const b of article.body) {
    if (b.type === 'heading') {
      flush();
      q = b.text;
    } else if (q && (b.type === 'paragraph' || b.type === 'tip')) a.push(b.text);
    else if (q && (b.type === 'bullets' || b.type === 'steps')) a.push(b.items.join(' '));
  }
  flush();
  return out.filter((f) => f.q.trim().endsWith('?'));
}

type Props = { params: Promise<{ slug: string }> };

export function generateStaticParams() {
  return getAllHelpSlugs().map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const article = getHelpArticle(slug);
  if (!article) return { title: { absolute: 'Help | Control Operations' } };
  const url = `${SITE_URL}/help/${slug}`;
  return {
    title: { absolute: `${article.title} | Help | Control Operations` },
    description: metaDescription(article),
    alternates: { canonical: url },
    robots: { index: true, follow: true },
    openGraph: {
      type: 'article',
      url,
      title: article.title,
      description: metaDescription(article),
      siteName: 'ControlOps',
      locale: 'en_GB',
      images: [{ url: '/opengraph-image.png', width: 1200, height: 630 }],
    },
    twitter: {
      card: 'summary_large_image',
      title: article.title,
      description: metaDescription(article),
      images: ['/opengraph-image.png'],
    },
  };
}

export default async function HelpArticlePage({ params }: Props) {
  const { slug } = await params;
  const article = getHelpArticle(slug);
  if (!article) notFound();

  const faqs = slug === 'faq' ? helpFaqs(article) : [];
  return (
    <>
      <BreadcrumbJsonLd
        crumbs={[
          { name: 'Help Centre', path: '/help' },
          { name: article.title, path: `/help/${slug}` },
        ]}
        page={{ name: article.title, description: article.description }}
      />
      {faqs.length ? <JsonLd data={graph(faqNode(faqs, `/help/${slug}`))} /> : null}
      <HelpShell activeSlug={slug}>
        <HelpArticleRenderer article={article} />
      </HelpShell>
    </>
  );
}
