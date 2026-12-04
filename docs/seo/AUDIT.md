# ControlOps — technical SEO / AEO / GEO audit

Audited 4 Dec 2026 (Europe/London). Live site: https://controlops.co.uk. Code: local branch `seo-mobile` @ 9e6fe8da (copied from the owner's Mac), Next.js 16.1.4 app router, next-intl (cookie locale), React 19, standalone output behind nginx → Plesk → Cloudflare.

Method: curl as Googlebot and GPTBot; a crawl of every page reachable from the home page and the sitemap (34 pages, 50 URLs checked incl. external links); Lighthouse 12 (`npx lighthouse`, headless Chrome, default mobile and `--preset=desktop`) against the live home page; code review of every public route; local production build (`next build && next start`) of `master` vs `seo-aeo-geo`.

Severity: **P0** fix now · **P1** high · **P2** medium · **P3** low.

## 1. Summary

| Area | Status | Key finding |
|---|---|---|
| Rendering | Good | All public pages are server-rendered (dynamic SSR); Googlebot and GPTBot get the same 210 KB HTML with full copy. Exceptions: **pricing plans/prices are client-fetched** (crawlers see no plans or £), and **FAQ answers were only rendered after a click**. |
| HTTPS / hosts | **P0** | `http://controlops.co.uk/` and `http://www.controlops.co.uk/` return **HTTP 500** (Cloudflare edge, `Server: Pingora`, empty body). `https://www.controlops.co.uk/` returns **200** (duplicate host; mitigated only by canonical). |
| Performance | **P1** | Lighthouse mobile **54**, desktop **64**; mobile LCP 3.9 s, TBT 2,220 ms, TTI 9.3 s. Main cost is JavaScript animation work (motion + three.js drone scene), not bytes (739 KB total). |
| robots.txt / sitemap | Good | Both exist and are correct; private app paths disallowed; 31 URLs in sitemap, all 200. No AI-crawler policy; all `lastmod` identical (build time). |
| Metadata | Mostly good | Unique titles, descriptions, canonicals on all public pages. **No `og:image`/`twitter:image` anywhere.** 21 of 31 indexable pages have descriptions < 110 chars (help articles 43–69). |
| Headings | P2 | 1 × h1 everywhere, but every help article's h1 is "How can we help?" (article title was an h2); animated headings emit their text **twice** to non-JS crawlers. |
| Structured data | P1 | Organization, WebSite, SoftwareApplication on every page. `offers` has **no price**; **no FAQPage** despite FAQs on home, 4 industry pages and /help/faq; no BreadcrumbList. |
| AEO/GEO | P1 | No `llms.txt` (404). Pricing invisible to non-JS bots (an AI answer engine told users "pricing not published"). Cloudflare Email Obfuscation rewrites `info@controlops.co.uk` to `[email protected]` for bots. |
| Locales | P2 | Locale (en/ar) is a cookie, not a URL. Crawlers only ever see English; Arabic is not indexable and **hreflang is not applicable** (no alternate URLs). No duplicate-content risk. |
| Private routes | Good/P3 | All app/auth/API paths disallowed in robots.txt. `/login` has `noindex`; `/dashboard`, `/forgot-password` etc. had **no** noindex (only robots.txt). |
| Broken links | Good | 0 broken internal links. Only non-200: `/cdn-cgi/l/email-protection` (404) — Cloudflare's email-obfuscation link. |
| Images | Good/P2 | All `<img>` have alt text. Header logo served at **3840 px wide** (~50 KB × 2 themes) for a ~200 px slot. |
| Accessibility (Lighthouse) | 89 mobile / 90 desktop | "Learn more" links without descriptive text; `<ul>` containing `<div>` children (rota list); some low-contrast buttons. |
| Security headers | Good | nosniff, Referrer-Policy, X-Frame-Options, Permissions-Policy present. |
| Payments | Note | The live `/api/stripe/config` returns a **`pk_test_` publishable key** (Stripe test mode in production). Not changed — owner will switch to live keys later. |

## 2. Rendering and what bots receive

- `curl -A Googlebot` and `curl -A GPTBot` on `/` both return 200, 210,652 bytes, identical HTML. Title, description, canonical, robots, OG and three JSON-LD blocks are in the initial HTML.
- Text visible to non-JS bots on `/`: ~990 words including hero, feature grid, rota/patrol sections, industries, steps, FAQ *questions*.
- **FAQ answers** (home + 4 industry pages) were rendered only when a question was clicked (`{isOpen && …}`), so they existed only inside the RSC JSON payload, not as HTML text. → fixed (answers now in HTML, `hidden` until opened).
- **Pricing** (`app/pricing/page.tsx`, `'use client'`) fetches `/api/subscriptions/packages` in the browser. Bots see "Pricing … Monthly / Yearly (20% off)" with no plans or prices. Live API values (4 Dec 2026): Basic £29, Standard £79, Premium £149, Enterprise £299 per month, excl. VAT; 180-day trial; 20% yearly discount. → JSON-LD offers + llms.txt now carry the live values server-side; the visible pricing cards are still client-rendered (see §10).
- Animated headings (`components/ui/text-animate.tsx`) render an `sr-only` copy plus per-word spans, so bots read "Built for how security companies actually runBuilt for how security companies actually run". → fixed.
- All marketing HTML is sent with `Cache-Control: private, no-cache, no-store` because `i18n/request.ts` reads the locale cookie, which makes every route dynamic. Cloudflare reports `cf-cache-status: DYNAMIC`; TTFB measured 220–390 ms. Not changed (would alter i18n behaviour) — see recommendations.

## 3. Core Web Vitals / performance (lab, live site, 4 Dec 2026 ~17:20 GMT)

| Lighthouse 12, home page | Mobile (Moto G Power, 4× CPU, slow 4G) | Desktop |
|---|---|---|
| Performance | **54** | **64** |
| Accessibility | 89 | 90 |
| Best practices | 100 | 100 |
| SEO | 92 | 92 |
| FCP | 1.2 s | 0.4 s |
| LCP | **3.9 s** (element: a `<p class="text-sm text-muted-foreground">` in the hero) | 0.8 s (hero h1) |
| TBT | **2,220 ms** | 690 ms |
| CLS | 0 | 0 |
| Speed Index | 6.1 s | 6.1 s |
| TTI | 9.3 s | 18.3 s |
| JS boot-up | 2.8 s | 1.1 s |
| Main-thread work | 13.8 s | 37.5 s (mostly "Other" = WebGL/GPU work) |
| Transfer size | 739 KiB | 746 KiB |
| Server response | 220 ms | 390 ms |

A separate run by the strategy workstream earlier the same day measured mobile 48, LCP 4.4 s, TBT 4,600 ms, and pricing-page CLS 0.155. These lab numbers vary run to run. There is no CrUX field data yet (not enough traffic).

Where the time goes (mobile long tasks):
- The `motion` (framer-motion) runtime chunk accounts for 7.85 s of attributed script time. It carries repeated 70–540 ms tasks right up to 12 s: infinite `BorderBeam` loops (7 on the home page) animate `offset-distance` from JavaScript every frame, plus the BlurFade/TextAnimate reveals.
- three.js drone scene (`components/marketing/drone/drone-scene.ts`, 82 KB chunk). It is already code-split, loaded on `requestIdleCallback` and paused off-screen, but it renders continuously while the hero is in view, which pushes TTI and Speed Index out.
- Header logo: both light and dark logos are fetched at `w=3840` (48 KB + 51 KB) because `next/image` had no `sizes`.
- Unused JS ~80 KiB. Spline, tsparticles and cobe are in `package.json` but **not used on public pages** (no imports in the marketing tree), so they don't cost anything there. `recharts` loads only in the dashboard (already `dynamic`, `ssr:false`).
- Fonts: `next/font` (Inter + display font) is self-hosted and preloaded with `display: swap`. Good.
- `/_next/static/*` assets are `public, max-age=31536000, immutable` and Cloudflare HIT, gzip. Good. Lighthouse "efficient cache policy" flags only the two app-store badge JPEGs (no cache header).

Mobile responsiveness: the viewport meta is correct (`width=device-width, initial-scale=1, viewport-fit=cover`, zoom allowed). No horizontal overflow in a 390 px screenshot check. CLS is 0 on the home page.

## 4. Crawlability and indexing

- **robots.txt** (live): `User-Agent: *`, `Allow: /`, 45 Disallow lines (all app, auth, `/api/`, `/help-assistant`), `Host`, `Sitemap`. Correct, but it has no explicit AI-crawler groups.
- **sitemap.xml** (live): 31 URLs (18 marketing/legal plus 13 help articles), all return 200 and all are self-canonical. Every `lastmod` is the same build timestamp (`2026-12-04T09:12:34Z`), so search engines treat it as weak.
- **Canonicals**: absolute, apex, no trailing slash, on every public page. `/pricing/` 308 → `/pricing`. `?utm_*` variants return 200 with the canonical, which is fine.
- **Hosts**: http → **500** (P0, Cloudflare/Plesk config, not in this repo). `www` → 200 rather than a 301 to the apex (P1).
- **404s**: unknown paths return a real 404 with `noindex`. Good.
- **noindex**: `/login` has `noindex, follow`. `/dashboard`, `/forgot-password` and other app pages have no robots meta. They are blocked in robots.txt, so this is low risk. → `X-Robots-Tag: noindex, nofollow` header now added for every private root.
- **Locale routing**: there are no `/en` or `/ar` prefixes and no middleware, so each URL has one canonical. hreflang would need separate Arabic URLs (P3, only if Arabic search traffic matters).

## 5. On-page

| Page | Title (live) | Desc len | H1 |
|---|---|---|---|
| / | Workforce Operations & Rota Management Software \| Control Operations (68) | 119 | "Eyes on every shift" |
| /platform | ControlOps Platform \| Workforce Operations Software | 121 | One platform for the work behind every shift |
| /pricing | ControlOps Pricing \| Workforce and Rota Software Plans | 130 | Pricing |
| /industries | Industries \| Control Operations | 122 | Shift-based service businesses. |
| /industries/security | Security Workforce Management Software UK \| Control Operations | 114 | Manage guards, sites, rotas, … |
| /contact | Contact \| Control Operations | 92 | Get in touch with ControlOps |
| /help/* (13) | `<article> \| Help \| Control Operations` | 43–69 | "How can we help?" (all 13) |

- The home H1 ("Eyes on every shift") and hero are security-led and contain none of "rota", "workforce management" or "UK". This is a copy/positioning decision, so the visible H1 was left alone. The title and description now carry those terms (§10).
- Brand string drift: titles end "| Control Operations", schema says "ControlOps". It is now unified: brand **ControlOps** with `alternateName` "Control Operations".
- Internal linking is good: nav, a footer with all public pages, feature cards linking to `/platform#…`, and help articles cross-linked. There are 4 non-descriptive "Learn more" links.
- There is no blog or `/blog` (404). The content strategy lives in `strategy/03-content-strategy.md`.

## 6. Structured data (live)

Every page carries `Organization` (name, url, logo = a JPEG named `.png`, email, country, LinkedIn and Facebook `sameAs`), `WebSite`, and `SoftwareApplication` with `offers: {url, priceCurrency}` and **no price**. All three parse. Missing: FAQPage, BreadcrumbList, `alternateName`, app-store `sameAs`, real offers, `@id` linking.

## 7. AEO / GEO

- There is no `llms.txt` or `llms-full.txt`.
- AI crawlers are not blocked (good), but there is no explicit allow policy.
- Cloudflare Email Obfuscation replaces the footer email with `[email protected]` plus a `/cdn-cgi/l/email-protection` link (404 for bots). AI engines therefore cannot read the contact email. (Cloudflare dashboard setting.)
- Name collision: "ControlOps" is also STP Investment Services' audit software and controlops.io. Kovara Group pages about ControlOps contain placeholder text that AI answers already quote (see `strategy/00-README-site-facts.md`).
- The Android app exists: https://play.google.com/store/apps/details?id=uk.co.controlops (verified 200, title "ControlOps – Apps on Google Play"). The iOS app is https://apps.apple.com/us/app/controlops/id6826312490 (verified).

## 8. Live vs repo

The repo (`seo-mobile` @ 9e6fe8da) matches the live HTML: same titles, same robots list, same sitemap and same JSON-LD. The things that differ are outside the repo: the Cloudflare http→500, www, Email Obfuscation, and the Stripe test key (backend config).

## 9. Routes that must stay out of the index

Every root in `PRIVATE_ROOTS` (`lib/site.ts`): dashboard, admin, settings, guards, sites, clients, contractors, sub-contractors, vendors, assignments, rota, payroll, allowances, invoices, custom-invoices, recurring-invoices, statements, payments, accounts, expenses, fixed-expenses, documents, reports, tasks, requests, incidents, accident-reports, occurrence-sheets, patrol (including the public `/patrol/check/[token]`), lone-worker, leads, attendance, absence, client-portal, my-portal, signup, login, secret, forgot-password, reset-password, verify-email, payment-pending, auth, help-assistant, plus `/api/` and `/swagger`.

## 10. What was changed (branch `seo-aeo-geo`) and what was not

See `CHANGELOG.md` for the file-by-file list. In short: robots.txt with AI-crawler groups; a private-route `X-Robots-Tag`; a site-wide OG/Twitter image; retuned titles and descriptions; verification tags from env; a JSON-LD graph (Organization/WebSite site-wide; SoftwareApplication with live plan offers on /, /platform and /pricing; FAQPage on home, industries and /help/faq; BreadcrumbList); `llms.txt` and `llms-full.txt`; FAQ answers in the HTML; help-article h1; deduplicated animated headings; descriptive "Learn more"; valid list markup; logo `sizes`; BorderBeam moved from JS to CSS animation; nginx gzip and static caching.

Deliberately **not** changed (needs an owner decision or is outside the repo):
1. **P0** Cloudflare: turn on "Always Use HTTPS" (or a 301 http→https rule) and check the SSL mode (Full/Strict), because http currently returns 500.
2. **P1** Cloudflare redirect rule `www.controlops.co.uk/*` → `https://controlops.co.uk/$1` (301).
3. **P1** Cloudflare → Scrape Shield → turn off Email Obfuscation, or accept that bots can't read the email.
4. **P1** Server-render the pricing cards (plan names, £, limits) so non-JS bots and AI see them. This is a UI-code change to a client page, so it was left for the owner. JSON-LD and llms.txt now cover the facts in the meantime.
5. **P2** Static or ISR rendering for marketing pages. Today `cookies()` in `i18n/request.ts` forces dynamic, no-store HTML, so pages can't be cached at the edge. The option is to move the locale to a URL prefix or render marketing pages with the default locale and switch on the client. This is a behaviour change.
6. **P2** Drone hero: start three.js only after first interaction or after `load` + 3 s on mobile. This would visibly delay the effect, so it was left as is.
7. **P2** Home H1/hero copy: add "workforce/rota" positioning (copy decision).
8. **P3** Arabic `/ar` URLs with hreflang, if Arabic search matters.
9. **P3** Accurate `lastmod` per page (needs a content-updated date source).
10. Stripe `pk_test_` key: owner to switch to live keys.
