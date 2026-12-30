import { BreadcrumbJsonLd } from '@/components/seo/page-json-ld';
import { SitePage } from '@/components/marketing/fx/site-page';
import { BlogCta, BlogHeader, BlogLinks, PostCard } from '@/components/blog/shared';
import { getPosts } from '@/lib/blog';
import { BLOG_DESCRIPTION, BLOG_TITLE, blogMetadata } from '@/lib/blog-seo';

export const metadata = blogMetadata({ title: BLOG_TITLE, description: BLOG_DESCRIPTION, path: '/blog' });

export default function BlogPage() {
  const posts = getPosts();
  return (
    <>
      <BreadcrumbJsonLd crumbs={[{ name: 'Blog', path: '/blog' }]} page={{ name: BLOG_TITLE, description: BLOG_DESCRIPTION }} />
      <SitePage theme="graphite">
        <div lang="en" dir="ltr">
          <BlogHeader title="ControlOps Blog" crumbs={[{ name: 'Blog' }]}>
            <p className="mt-6 max-w-2xl text-lg leading-relaxed text-muted-foreground">{BLOG_DESCRIPTION}</p>
          </BlogHeader>
          <div className="mx-auto max-w-6xl px-6 py-12 md:px-10 md:py-16">
            {posts.length ? (
              <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
                {posts.map((post) => <PostCard key={post.slug} post={post} />)}
              </div>
            ) : (
              <p className="text-muted-foreground">No articles published yet.</p>
            )}
            <p className="mt-6 text-sm text-muted-foreground">
              <a href="/blog/rss.xml" className="text-primary hover:underline">Subscribe via RSS</a>
            </p>
            <BlogLinks />
            <BlogCta />
          </div>
        </div>
      </SitePage>
    </>
  );
}
