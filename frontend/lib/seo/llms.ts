import en from '@/messages/en.json';
import pagesEn from '@/messages/pages-en.json';
import { getPosts, postPath } from '@/lib/blog';
import { HELP_ARTICLES, HELP_CATEGORIES, type HelpBlock } from '@/lib/help-content';
import { PUBLIC_SITEMAP_PATHS, SITE_EMAIL, SITE_URL } from '@/lib/site';
import { plainText } from '@/lib/seo/json-ld';
import { getPublicPlans, planName, type PublicPlan } from '@/lib/seo/public-plans';

/**
 * llms.txt / llms-full.txt (https://llmstxt.org). Built from copy already on the site
 * (messages/*.json, lib/help-content.ts) plus the live plan list that /pricing renders, so it
 * cannot drift from the pages. Trial terms (6 months, card required) confirmed by the owner on
 * 4 Dec 2026. No customer numbers, reviews or integrations.
 */
type QA = { q: string; a: string };
type TitleText = { title: string; text: string };

const u = (path: string) => `${SITE_URL}${path === '/' ? '' : path}`;
const t = (s: string) => plainText(s);

const home = en.marketing.home as unknown as {
  spotlightFeatures: (TitleText & { href: string })[];
  patrolItems: TitleText[];
  rotaPoints: string[];
  steps: TitleText[];
  faqs: QA[];
};
const about = en.marketing.about as unknown as Record<string, string>;
const pages = pagesEn.marketing as unknown as {
  platform: { title: string; intro: string; sections: (TitleText & { id: string })[] };
  industries: Record<string, { eyebrow: string; title: string; paragraph: string; capabilities: TitleText[]; faqs: QA[]; disclaimer?: string }>;
};

const INDUSTRY_PAGES: { key: string; name: string; path: string }[] = [
  { key: 'security', name: 'Security companies', path: '/industries/security' },
  { key: 'cleaning', name: 'Cleaning & facilities', path: '/industries/cleaning-facilities' },
  { key: 'event', name: 'Event staffing', path: '/industries/event-staffing' },
  { key: 'temporary', name: 'Temporary staffing', path: '/industries/temporary-staffing' },
];

const INTRO_BASE = [
  '# ControlOps',
  '',
  '> ControlOps (Control Operations) is UK workforce operations and rota management software for shift-based service businesses that manage employees, contractors, sites and client assignments. It connects workforce records, rotas and shifts, attendance, patrols and incidents, pay and charge rates, payroll preparation and client invoicing in one platform. Not to be confused with other products called "ControlOps" (for example audit software from STP Investment Services, or controlops.io).',
  '',
  'Key facts (from controlops.co.uk):',
  '- Audience: security, cleaning and facilities management, event staffing, temporary staffing and other multi-site service businesses in the UK.',
  '- Security is a core specialism: guard and subcontractor records, SIA licence and right-to-work information with expiry reminders, QR checkpoint patrols with GPS validation, incidents and lone-worker check-ins.',
  '- Payroll features are payroll preparation from published rota shifts (pay rates and allowances), not statutory payroll processing.',
  '- Client invoices are prepared from published rota hours and charge rates.',
  '- ControlOps supports internal records and processes; it does not guarantee regulatory compliance or replace an organisation\'s own checks.',
  '- Available as a web app with ControlOps mobile apps for iOS (https://apps.apple.com/us/app/controlops/id6826312490) and Android (https://play.google.com/store/apps/details?id=uk.co.controlops); interface in English and Arabic.',
  `- Plans: Basic, Standard, Premium and Enterprise, billed monthly or yearly; prices exclude VAT. Upgrade any time; downgrades are not available. Current prices: ${u('/pricing')}.`,
  '- Free trial: 6 months, card required at signup.',
  `- Contact: ${SITE_EMAIL} or ${u('/book-demo')}.`,
];

function limit(n: number | null | undefined, noun: string) {
  return n == null ? `unlimited ${noun}` : `up to ${n} ${noun}`;
}

/** Published plan prices, as rendered on /pricing (live API; omitted if unreachable). */
function planLines(plans: PublicPlan[]): string[] {
  if (!plans.length) return [];
  return [
    `Plan prices shown on ${u('/pricing')} (GBP per month, excluding VAT; checked at build/revalidation time):`,
    ...plans.map(
      (p) =>
        `- ${planName(p)}: £${Number.isInteger(p.price_gbp) ? p.price_gbp : p.price_gbp.toFixed(2)}/month — ${limit(p.max_guards, 'active workers')}, ${limit(p.max_sites, 'sites')}, ${limit(p.max_users, 'system users')}`
    ),
  ];
}

async function intro(): Promise<string[]> {
  const plans = await getPublicPlans();
  const pl = planLines(plans);
  return pl.length ? [...INTRO_BASE, '', ...pl] : INTRO_BASE;
}

export async function buildLlmsTxt(): Promise<string> {
  const lines = [...(await intro()), '', '## Product'];
  lines.push(`- [Platform overview](${u('/platform')}): ${pages.platform.sections.map((s) => s.title.toLowerCase()).join(', ')}`);
  lines.push(`- [Pricing](${u('/pricing')}): Basic, Standard, Premium and Enterprise plans; monthly or yearly billing; prices exclude VAT; 6-month free trial (card required)`);
  lines.push(`- [Book a demo](${u('/book-demo')}): tailored walkthrough for your workforce, locations and billing requirements`);
  lines.push(`- [About](${u('/about')}): ${t(about.missionText)}`);
  lines.push('', '## Industries');
  for (const ind of INDUSTRY_PAGES) {
    const p = pages.industries[ind.key];
    lines.push(`- [${ind.name}](${u(ind.path)}): ${t(p.paragraph)}`);
  }
  lines.push('', '## Blog');
  lines.push('- [ControlOps Blog](' + u('/blog') + '): guides to staff scheduling, workforce records, payroll preparation and invoicing');
  for (const p of getPosts()) {
    lines.push('- [' + p.title + '](' + u(postPath(p)) + '): ' + p.description);
  }
  lines.push('', '## Help Centre');
  const catIndex = (c: string) => HELP_CATEGORIES.findIndex((k) => k.id === c);
  for (const a of [...HELP_ARTICLES].sort((x, y) => catIndex(x.category) - catIndex(y.category) || x.order - y.order)) {
    lines.push(`- [${a.title}](${u(`/help/${a.slug}`)}): ${a.description}`);
  }
  lines.push('', '## Trust and legal');
  lines.push(`- [Security](${u('/security')}): application security, access control and operational safeguards`);
  lines.push(`- [Privacy Notice](${u('/privacy')}), [Data Processing Agreement](${u('/dpa')}), [Terms of Service](${u('/terms')}), [Cookie Policy](${u('/cookies')}), [Accessibility](${u('/accessibility')})`);
  lines.push('', '## Optional');
  lines.push(`- [Full text for LLMs](${u('/llms-full.txt')}): platform, industry pages, FAQs, every Help Centre article and every blog article`);
  lines.push(`- [Sitemap](${u('/sitemap.xml')})`);
  return lines.join('\n') + '\n';
}

function blockText(b: HelpBlock): string {
  switch (b.type) {
    case 'heading':
      return `\n### ${b.text}`;
    case 'paragraph':
      return b.text;
    case 'tip':
      return `Tip: ${b.text}`;
    case 'steps':
      return b.items.map((s, i) => `${i + 1}. ${s}`).join('\n');
    case 'bullets':
      return b.items.map((s) => `- ${s}`).join('\n');
    case 'links':
      return b.items.map((l) => `- [${l.label}](${l.href.startsWith('/') ? u(l.href) : l.href})`).join('\n');
  }
}

export async function buildLlmsFullTxt(): Promise<string> {
  const out: string[] = [...(await intro())];
  out.push('', `Source: ${SITE_URL}. Public pages: ${PUBLIC_SITEMAP_PATHS.map(u).join(', ')}`);

  out.push('', `## Platform (${u('/platform')})`, '', t(pages.platform.intro));
  for (const s of pages.platform.sections) out.push(`- ${s.title}: ${t(s.text)}`);

  out.push('', `## Capabilities (${u('/')})`);
  for (const f of home.spotlightFeatures) out.push(`- ${f.title}: ${t(f.text)}`);
  out.push('', 'Rotas and shifts:');
  for (const p of home.rotaPoints) out.push(`- ${t(p)}`);
  out.push('', 'Patrols:');
  for (const p of home.patrolItems) out.push(`- ${p.title}: ${t(p.text)}`);
  out.push('', 'Getting started:');
  home.steps.forEach((s, i) => out.push(`${i + 1}. ${s.title}: ${t(s.text)}`));

  out.push('', `## About (${u('/about')})`, '');
  for (const k of ['hero', 'hero2', 'whoText', 'missionText', 'audienceText', 'securityText']) if (about[k]) out.push(t(about[k]));

  out.push('', `## Frequently asked questions (${u('/')})`);
  for (const f of home.faqs) out.push('', `### ${t(f.q)}`, t(f.a));

  for (const ind of INDUSTRY_PAGES) {
    const p = pages.industries[ind.key];
    out.push('', `## ${ind.name} (${u(ind.path)})`, '', `${t(p.title)} ${t(p.paragraph)}`);
    for (const c of p.capabilities) out.push(`- ${c.title}: ${t(c.text)}`);
    if (p.disclaimer) out.push('', t(p.disclaimer));
    for (const f of p.faqs) out.push('', `### ${t(f.q)}`, t(f.a));
  }

  const posts = getPosts();
  out.push('', '## Blog (' + u('/blog') + ')');
  for (const p of posts) {
    out.push(
      '',
      '## ' + p.title + ' (' + u(postPath(p)) + ')',
      '',
      'By ' + p.author + '. Published ' + p.published + '. Updated ' + p.updated + '.',
      '',
      p.summary,
      '',
      p.body.replace(/\]\(\/(?!\/)/g, '](' + SITE_URL + '/'),
    );
  }

  out.push('', '## Help Centre');
  for (const a of HELP_ARTICLES) {
    out.push('', `## ${a.title} (${u(`/help/${a.slug}`)})`, '', a.description, '');
    out.push(a.body.map(blockText).join('\n'));
  }
  return out.join('\n') + '\n';
}
