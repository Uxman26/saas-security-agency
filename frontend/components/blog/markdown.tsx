import Link from 'next/link';
import { createElement, Fragment, type ReactNode } from 'react';
import type { Token, Tokens } from 'marked';
import { parseMarkdownHeadings } from '@/lib/blog';

const safeHref = (href: string) => {
  const h = href.trim();
  if (/^(https?:\/\/|mailto:|tel:)/i.test(h)) return h;
  if (h.startsWith('#') || (h.startsWith('/') && !h.startsWith('//') && !h.startsWith('/\\'))) return h;
  return null;
};

export const Markdown = ({ body }: { body: string }) => {
  const { tokens, headings } = parseMarkdownHeadings(body);
  const ids = new Map(headings.map((h) => [h.token, h.id]));

  const inline = (items: Token[] = []): ReactNode[] =>
    items.map((token, i) => {
      switch (token.type) {
        case 'text': {
          const t = token as Tokens.Text;
          return <Fragment key={i}>{t.tokens ? inline(t.tokens) : t.text}</Fragment>;
        }
        case 'strong':
          return <strong key={i}>{inline((token as Tokens.Strong).tokens)}</strong>;
        case 'em':
          return <em key={i}>{inline((token as Tokens.Em).tokens)}</em>;
        case 'del':
          return <del key={i}>{inline((token as Tokens.Del).tokens)}</del>;
        case 'codespan':
          return <code key={i} className="rounded bg-muted px-1.5 py-0.5 text-sm">{(token as Tokens.Codespan).text}</code>;
        case 'br':
          return <br key={i} />;
        case 'escape':
          return <Fragment key={i}>{(token as Tokens.Escape).text}</Fragment>;
        case 'link': {
          const t = token as Tokens.Link;
          const href = safeHref(t.href);
          if (!href) return <Fragment key={i}>{inline(t.tokens)}</Fragment>;
          return href.startsWith('/') ? (
            <Link key={i} href={href}>{inline(t.tokens)}</Link>
          ) : (
            <a key={i} href={href}>{inline(t.tokens)}</a>
          );
        }
        case 'image': {
          const t = token as Tokens.Image;
          const src = safeHref(t.href);
          // eslint-disable-next-line @next/next/no-img-element
          return src ? <img key={i} src={src} alt={t.text} title={t.title || undefined} loading="lazy" className="h-auto max-w-full rounded-lg" /> : null;
        }
        case 'checkbox':
          return <input key={i} type="checkbox" checked={Boolean((token as Tokens.Checkbox).checked)} readOnly disabled />;
        case 'html':
          return null;
        default:
          return <Fragment key={i}>{'text' in token ? String(token.text) : token.raw}</Fragment>;
      }
    });

  const blocks = (items: Token[]): ReactNode[] =>
    items.map((token, i) => {
      switch (token.type) {
        case 'space':
        case 'def':
        case 'html':
          return null;
        case 'heading': {
          const t = token as Tokens.Heading;
          return createElement('h' + Math.max(2, t.depth), { key: i, id: ids.get(token) }, inline(t.tokens));
        }
        case 'paragraph':
          return <p key={i}>{inline((token as Tokens.Paragraph).tokens)}</p>;
        case 'text': {
          const t = token as Tokens.Text;
          return <Fragment key={i}>{t.tokens ? inline(t.tokens) : t.text}</Fragment>;
        }
        case 'list': {
          const t = token as Tokens.List;
          const children = t.items.map((item, j) => <li key={j}>{blocks(item.tokens)}</li>);
          return t.ordered ? (
            <ol key={i} start={typeof t.start === 'number' ? t.start : undefined}>{children}</ol>
          ) : (
            <ul key={i}>{children}</ul>
          );
        }
        case 'blockquote':
          return (
            <blockquote key={i} className="my-6 rounded-r-lg border-l-4 border-primary bg-muted px-5 py-4 [&>p:last-child]:mb-0">
              {blocks((token as Tokens.Blockquote).tokens)}
            </blockquote>
          );
        case 'table': {
          const t = token as Tokens.Table;
          return (
            <div key={i} className="my-6 overflow-x-auto rounded-xl border border-border bg-card" tabIndex={0} role="region" aria-label="Table">
              <table className="w-full min-w-[30rem] border-collapse text-left text-sm">
                <thead className="bg-muted">
                  <tr>
                    {t.header.map((c, j) => (
                      <th key={j} scope="col" className="px-4 py-3 font-semibold" style={{ textAlign: c.align || 'left' }}>{inline(c.tokens)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {t.rows.map((row, r) => (
                    <tr key={r} className="border-t border-border">
                      {row.map((c, j) => (
                        <td key={j} className="px-4 py-3" style={{ textAlign: c.align || 'left' }}>{inline(c.tokens)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        case 'code':
          return <pre key={i} className="my-6 overflow-x-auto rounded-lg bg-muted p-4 text-sm"><code>{(token as Tokens.Code).text}</code></pre>;
        case 'hr':
          return <hr key={i} className="my-8 border-border" />;
        default:
          return <Fragment key={i}>{inline([token])}</Fragment>;
      }
    });

  return <div className="legal-prose blog-prose break-words">{blocks(tokens)}</div>;
};
