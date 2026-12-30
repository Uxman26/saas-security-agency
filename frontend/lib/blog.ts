import fs from 'node:fs';
import path from 'node:path';
import { marked, type Token } from 'marked';

export type Heading = { id: string; text: string; level: number; token: Token };

export type Post = {
  title: string;
  seoTitle: string;
  slug: string;
  description: string;
  summary: string;
  author: string;
  published: string;
  updated: string;
  keywords: string[];
  order: number;
  body: string;
  words: number;
  headings: Heading[];
  faqs: { q: string; a: string }[];
};

const DIR = path.join(process.cwd(), 'content', 'blog');

export const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

export const markdownText = (s: string) =>
  s
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/(^|[^*\w])\*([^*\n]+)\*/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/^\s*(?:[-*]|\d+\.)\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();

const value = (raw: string): unknown => {
  const v = raw.trim();
  if (v.startsWith('"') || v.startsWith('[')) {
    try {
      return JSON.parse(v);
    } catch {
      if (v.startsWith('[') && v.endsWith(']')) {
        return v.slice(1, -1).split(',').map((x) => value(x)).filter(Boolean);
      }
    }
  }
  if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  return v;
};

const frontmatter = (raw: string, file: string) => {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const match = text.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!match) throw new Error(`Missing frontmatter in ${file}`);
  const data: Record<string, unknown> = {};
  let listKey = '';
  for (const line of match[1].split('\n')) {
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && listKey) {
      (data[listKey] as unknown[]).push(value(item[1]));
      continue;
    }
    const pair = line.match(/^([\w-]+):\s*(.*)$/);
    if (!pair) continue;
    listKey = pair[2].trim() ? '' : pair[1];
    data[pair[1]] = listKey ? [] : value(pair[2]);
  }
  return { data, body: text.slice(match[0].length).replace(/<!--[\s\S]*?-->/g, '').trim() };
};

export const parseMarkdownHeadings = (body: string) => {
  const tokens = marked.lexer(body);
  const headings: Heading[] = [];
  const ids = new Set<string>();
  marked.walkTokens(tokens, (token) => {
    if (token.type !== 'heading') return;
    const h = token as Token & { text: string; depth: number };
    const text = markdownText(h.text);
    const base = slugify(text) || 'section';
    let id = base;
    for (let n = 2; ids.has(id); n++) id = base + '-' + n;
    ids.add(id);
    headings.push({ id, text, level: Math.max(2, h.depth), token });
  });
  return { tokens, headings };
};

const extractFaqs = (body: string) => {
  const faqs: Post['faqs'] = [];
  let inFaq = false;
  let current: { q: string; parts: string[] } | null = null;
  let fence = false;
  const flush = () => {
    if (current) {
      const a = markdownText(current.parts.join('\n'));
      if (a) faqs.push({ q: current.q, a });
    }
    current = null;
  };
  for (const line of body.split('\n')) {
    if (/^\s*```/.test(line)) fence = !fence;
    const h = !fence && line.match(/^(#{1,6})\s+(.+)$/);
    if (h && h[1].length <= 2) {
      flush();
      inFaq = /^(frequently asked questions|faqs?)\b/i.test(h[2].trim());
    } else if (inFaq && h && h[1].length === 3) {
      flush();
      current = { q: markdownText(h[2]), parts: [] };
    } else if (current) {
      if (line.trim()) current.parts.push(line.trim());
    }
  }
  flush();
  return faqs;
};

const date = (v: unknown, file: string) => {
  const s = String(v ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) {
    throw new Error(`Invalid date in ${file}: ${s}`);
  }
  return s;
};

export const getPosts = (): Post[] => {
  if (!fs.existsSync(DIR)) return [];
  const seen = new Set<string>();
  const posts = fs
    .readdirSync(DIR)
    .filter((f) => f.endsWith('.md') && !f.startsWith('_') && f.toLowerCase() !== 'readme.md')
    .flatMap((file) => {
      const { data, body } = frontmatter(fs.readFileSync(path.join(DIR, file), 'utf8'), file);
      if (data.draft === true) return [];
      const slug = String(data.slug || file.replace(/\.md$/, '')).replace(/^\/?blog\//, '').replace(/^\//, '');
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || seen.has(slug)) {
        throw new Error(`Invalid or duplicate blog slug in ${file}: ${slug}`);
      }
      seen.add(slug);
      for (const key of ['title', 'description']) {
        if (!data[key]) throw new Error(`Missing ${key} in ${file}`);
      }
      const published = date(data.published, file);
      const description = String(data.description);
      return [{
        title: String(data.title),
        seoTitle: String(data.seoTitle || `${data.title} | ControlOps`),
        slug,
        description,
        summary: String(data.summary || description),
        author: String(data.author || 'ControlOps Team'),
        published,
        updated: data.updated ? date(data.updated, file) : published,
        keywords: Array.isArray(data.keywords) ? data.keywords.map(String) : [],
        order: Number(data.order || 0),
        body: body.replace(/^# +[^\n]+\n+/, ''),
        words: body.split(/\s+/).filter(Boolean).length,
        headings: [],
        faqs: extractFaqs(body),
      } satisfies Post];
    });
  return posts
    .map((p) => ({ ...p, headings: parseMarkdownHeadings(p.body).headings }))
    .sort((a, b) => b.published.localeCompare(a.published) || a.order - b.order || a.slug.localeCompare(b.slug));
};

export const getPost = (slug: string) => getPosts().find((p) => p.slug === slug);

export const postPath = (post: Pick<Post, 'slug'>) => `/blog/${post.slug}`;

export const formatDate = (d: string) =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${d}T00:00:00Z`)
  );

export const readingMinutes = (post: Pick<Post, 'words'>) => Math.max(1, Math.ceil(post.words / 220));
