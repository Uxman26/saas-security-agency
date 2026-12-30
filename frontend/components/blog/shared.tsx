import type { ReactNode } from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { MarketingCta } from '@/components/marketing/marketing-cta';
import { formatDate, postPath, readingMinutes, type Post } from '@/lib/blog';

export const BlogHeader = ({ title, crumbs, children }: {
  title: string;
  crumbs: { name: string; path?: string }[];
  children?: ReactNode;
}) => (
  <header className="relative isolate overflow-hidden border-b border-border">
    <div
      aria-hidden
      className="absolute inset-0 -z-10"
      style={{ background: 'radial-gradient(ellipse 50% 90% at 0% 0%, rgba(255,106,31,0.12), transparent 70%)' }}
    />
    <div className="mx-auto max-w-6xl px-6 pb-10 pt-12 md:px-10 md:pb-14 md:pt-20">
      <nav aria-label="Breadcrumb" className="mb-6">
        <ol className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <li><Link href="/" className="hover:text-foreground hover:underline">Home</Link></li>
          {crumbs.map((c) => (
            <li key={c.name} className="flex min-w-0 items-center gap-2">
              <span aria-hidden>/</span>
              {c.path ? (
                <Link href={c.path} className="hover:text-foreground hover:underline">{c.name}</Link>
              ) : (
                <span aria-current="page" className="line-clamp-1">{c.name}</span>
              )}
            </li>
          ))}
        </ol>
      </nav>
      <h1 className="max-w-4xl text-[clamp(2.1rem,4.5vw,3.75rem)]">{title}</h1>
      <div className="mt-6 h-1 w-16 rounded-full bg-primary" aria-hidden />
      {children}
    </div>
  </header>
);

export const PostCard = ({ post, level = 2 }: { post: Post; level?: 2 | 3 }) => {
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <article className="flex h-full flex-col rounded-2xl border border-border bg-card p-6 transition-colors hover:border-primary/50 md:p-7">
      <p className="text-sm text-muted-foreground">
        <time dateTime={post.published}>{formatDate(post.published)}</time>
        <span aria-hidden> · </span>
        {readingMinutes(post)} min read
      </p>
      <Heading className="!mt-4 text-2xl !leading-tight">
        <Link href={postPath(post)} className="hover:text-primary">{post.title}</Link>
      </Heading>
      <p className="mt-4 flex-1 leading-relaxed text-muted-foreground">{post.description}</p>
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4 text-sm">
        <span className="text-muted-foreground">{post.author}</span>
        <Link href={postPath(post)} className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline" aria-label={'Read article: ' + post.title}>
          Read article <ArrowRight className="size-4" aria-hidden />
        </Link>
      </div>
    </article>
  );
};

const related = [
  { href: '/platform', name: 'Platform overview', text: 'See how rotas, staff records and billing connect.' },
  { href: '/industries/security', name: 'Security companies', text: 'Explore tools for guards, subcontractors and sites.' },
  { href: '/pricing', name: 'Plans and pricing', text: 'Compare Basic, Standard, Premium and Enterprise.' },
  { href: '/book-demo', name: 'Book a demo', text: 'Walk through ControlOps using your own operation.' },
];

export const BlogLinks = () => (
  <nav aria-label="Explore ControlOps" className="mt-12 border-t border-border pt-10">
    <h2 className="text-2xl">Explore ControlOps</h2>
    <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {related.map((l) => (
        <li key={l.href}>
          <Link href={l.href} className="block h-full rounded-xl border border-border bg-card p-4 transition-colors hover:border-primary/50">
            <span className="block font-semibold text-primary">{l.name}</span>
            <span className="mt-1 block text-sm leading-relaxed text-muted-foreground">{l.text}</span>
          </Link>
        </li>
      ))}
    </ul>
  </nav>
);

export const BlogCta = () => (
  <section className="mt-12 rounded-2xl border border-border bg-card px-6 py-10 text-center md:px-10 md:py-12">
    <h2 className="text-2xl md:text-3xl">See ControlOps in your operation</h2>
    <p className="mx-auto mt-4 max-w-2xl leading-relaxed text-muted-foreground">
      Book a tailored demonstration or start a 180-day free trial. Plans start from £29 per month, excluding VAT.
      A card is required for the free trial.
    </p>
    <div className="mt-6 flex flex-wrap justify-center gap-3">
      <MarketingCta href="/book-demo">Book a demo</MarketingCta>
      <MarketingCta href="/pricing" variant="outline">Start your free trial</MarketingCta>
    </div>
  </section>
);
