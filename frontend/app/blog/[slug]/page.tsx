import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SitePage } from '@/components/marketing/fx/site-page';
import { JsonLd } from '@/components/seo/json-ld';
import { Markdown } from '@/components/blog/markdown';
import { BlogCta, BlogHeader, BlogLinks, PostCard } from '@/components/blog/shared';
import { formatDate, getPost, getPosts, postPath, readingMinutes } from '@/lib/blog';
import { blogMetadata } from '@/lib/blog-seo';
import { breadcrumbNode, faqNode, graph, ORG_ID, WEBSITE_ID } from '@/lib/seo/json-ld';
import { SITE_URL } from '@/lib/site';

type Props = { params: Promise<{ slug: string }> };

export const dynamicParams = false;

export function generateStaticParams() {
  return getPosts().map((post) => ({ slug: post.slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const post = getPost(slug);
  if (!post) notFound();
  return blogMetadata({ title: post.seoTitle, description: post.description, path: postPath(post), post });
}

export default async function BlogPostPage({ params }: Props) {
  const { slug } = await params;
  const posts = getPosts();
  const post = posts.find((p) => p.slug === slug);
  if (!post) notFound();

  const path = postPath(post);
  const url = SITE_URL + path;
  const toc = post.headings.filter((h) => h.level === 2);
  const related = posts.filter((p) => p.slug !== post.slug).slice(0, 2);

  const data = graph(
    {
      '@type': 'BlogPosting',
      '@id': url + '#article',
      headline: post.title,
      description: post.description,
      abstract: post.summary,
      url,
      mainEntityOfPage: { '@type': 'WebPage', '@id': url },
      image: [SITE_URL + '/opengraph-image.png'],
      datePublished: post.published + 'T00:00:00Z',
      dateModified: post.updated + 'T00:00:00Z',
      inLanguage: 'en-GB',
      wordCount: post.words,
      keywords: post.keywords.join(', '),
      isPartOf: { '@id': WEBSITE_ID },
      author: {
        '@type': 'Organization',
        '@id': ORG_ID,
        name: 'ControlOps',
        url: SITE_URL,
      },
      publisher: {
        '@type': 'Organization',
        '@id': ORG_ID,
        name: 'ControlOps',
        url: SITE_URL,
        logo: {
          '@type': 'ImageObject',
          url: SITE_URL + '/ControlOps-Logos/controlOps-logo.png',
          width: 931,
          height: 851,
        },
      },
    },
    breadcrumbNode([
      { name: 'Blog', path: '/blog' },
      { name: post.title, path },
    ]),
    faqNode(post.faqs, path)
  );

  return (
    <>
      <JsonLd data={data} />
      <SitePage theme="graphite">
        <article lang="en" dir="ltr">
          <BlogHeader title={post.title} crumbs={[{ name: 'Blog', path: '/blog' }, { name: post.title }]}>
            <div className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-sm text-muted-foreground">
              <span>By <span className="font-medium text-foreground">{post.author}</span></span>
              <span>Published <time dateTime={post.published}>{formatDate(post.published)}</time></span>
              <span>Updated <time dateTime={post.updated}>{formatDate(post.updated)}</time></span>
              <span>{readingMinutes(post)} min read</span>
            </div>
          </BlogHeader>

          <div className="mx-auto max-w-6xl px-6 py-10 md:px-10 md:py-14">
            <div className="mx-auto max-w-3xl">
              <aside aria-label="Summary" className="rounded-2xl border border-primary/30 bg-card p-6">
                <p className="mb-2 text-sm font-semibold uppercase tracking-wider text-primary">In brief</p>
                <p className="text-lg leading-relaxed text-foreground">{post.summary}</p>
              </aside>

              {post.words >= 800 && toc.length >= 3 ? (
                <nav aria-labelledby="table-of-contents" className="mt-8 rounded-2xl border border-border bg-muted/60 p-6">
                  <h2 id="table-of-contents" className="text-lg">Contents</h2>
                  <ol className="mt-4 list-decimal space-y-2 pl-5 text-sm leading-relaxed">
                    {toc.map((h) => (
                      <li key={h.id}>
                        <a href={'#' + h.id} className="text-muted-foreground underline-offset-4 hover:text-primary hover:underline">{h.text}</a>
                      </li>
                    ))}
                  </ol>
                </nav>
              ) : null}

              <Markdown body={post.body} />
            </div>

            <BlogLinks />
            <BlogCta />

            {related.length ? (
              <section className="mt-16">
                <h2 className="text-2xl md:text-3xl">More from the ControlOps Blog</h2>
                <div className="mt-6 grid gap-6 md:grid-cols-2">
                  {related.map((p) => <PostCard key={p.slug} post={p} level={3} />)}
                </div>
              </section>
            ) : null}
          </div>
        </article>
      </SitePage>
    </>
  );
}
