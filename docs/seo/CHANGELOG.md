# SEO / AEO / GEO changes: branch `seo-aeo-geo`

Base: `seo-mobile` @ 9e6fe8da (as `master` here). Date: 4 Dec 2026. Audit and evidence: `docs/seo/AUDIT.md`.

Guardrails I kept: no change to business logic, APIs, backend, auth, integrations, layout or visual design. I compared every visual-adjacent change against `master` with headless-Chrome screenshots (desktop 1366 px and mobile 390 px: home, rota list, feature grid, home and industry FAQ opened, help article). They came out pixel-identical apart from the continuously animated beams and the drone hero.

## Search-engine and AI crawler control

| File | Change | Why |
|---|---|---|
| `frontend/lib/site.ts` | Adds the brand constants (`SITE_NAME`, `SITE_LEGAL_NAME`, `SITE_EMAIL`, `SITE_SUMMARY`, `SITE_SAME_AS` including the verified App Store and Google Play URLs), `SITE_VERIFICATION` (read from env) and `PRIVATE_ROOTS`, a single list of app, auth and API paths. | One source of truth, so robots.txt, the noindex header, JSON-LD and llms.txt can't drift apart. Gives a consistent entity (ControlOps, alternate name "Control Operations") for GEO. |
| `frontend/app/robots.ts` | Builds the Disallow list from `PRIVATE_ROOTS` plus `/api/` and `/swagger`. Adds an explicit group for Googlebot, Bingbot, GPTBot, OAI-SearchBot, ChatGPT-User, PerplexityBot, Perplexity-User, ClaudeBot, Claude-SearchBot, Claude-User, Google-Extended, Applebot, Applebot-Extended, DuckAssistBot and CCBot, with `Allow: /` and the same Disallows. Keeps the `*` group. | Makes the "AI crawlers welcome on public pages, never in the app" policy explicit. A bot that matches a named group ignores `*`, which is why the Disallows are repeated. |
| `frontend/next.config.ts` | Private roots now come from `PRIVATE_ROOTS` and now include `/help-assistant`. Adds `X-Robots-Tag: noindex, nofollow` next to the existing `no-store`. Adds cache headers for `/llms.txt`, `/llms-full.txt`, `/opengraph-image.png` and `/badges/*`. | Before, `/dashboard`, `/forgot-password` and others had no noindex at all; it is now belt and braces with robots.txt. Lighthouse flagged the badge images as uncached. |
| `frontend/app/layout.tsx` | `metadataBase` comes from `SITE_URL`. Adds `applicationName` and `publisher`, the site-wide `openGraph.images` and `twitter` card, and `verification` (`google`, `yandex`, and `other['msvalidate.01']` for Bing), each rendered only when its env var is set. | Fixes "no og:image on any page". Enables Search Console and Bing Webmaster verification without code edits. |
| `frontend/Dockerfile`, `docker-compose.yml` | Pass `NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION` and `NEXT_PUBLIC_BING_SITE_VERIFICATION` through as build args (empty default). | `NEXT_PUBLIC_*` values are inlined at build time. |
| `frontend/public/opengraph-image.png` (new) | 1200×630 share card: the existing dark logo, the tagline "Workforce operations & rota management software" and "Staff · Sites · Rotas · Attendance · Payroll · Invoicing". | No page had a share image. It is built from the existing brand assets only. |

## Metadata (titles and descriptions)

| File | Change | Why |
|---|---|---|
| `frontend/lib/marketing-seo.ts` | Adds an explicit `openGraph.images` and `twitter.images` to every marketing page. New titles and descriptions for: home ("Workforce Management & Rota Software UK \| ControlOps", 52 chars, previously 68), platform, pricing (plan names plus the owner-confirmed 6-month free trial), book-demo, industries, contact, help and security. All descriptions are 106–159 chars. Canonicals are unchanged. | Adds the target terms ("workforce management", "rota", "UK", "staff scheduling") that the security-led H1 lacks, removes truncation, and uses the facts on the page only. |
| `frontend/app/help/[slug]/page.tsx` | The meta description is the article description plus its first paragraph, capped at about 155 chars (previously 43–69). Adds OG image, `locale` and a Twitter card. Emits BreadcrumbList and WebPage JSON-LD, and FAQPage for `/help/faq`, built from its "question?" headings. | Thin descriptions; adds rich-result and answer-engine signals. |

Hreflang: not added, deliberately. The locale is a cookie, not a URL, so there are no alternate URLs to point at (AUDIT §4).

## Structured data (JSON-LD)

| File | Change | Why |
|---|---|---|
| `frontend/lib/seo/json-ld.ts` (new) | Builders for a linked `@graph`: Organization (`@id`, `alternateName`, square logo, description, `contactPoint`, `areaServed` GB, `sameAs` LinkedIn, Facebook, App Store and Google Play), WebSite, SoftwareApplication (category, verified `featureList`, operating systems Web, iOS and Android, offers), BreadcrumbList, FAQPage, WebPage. Also a `plainText()` helper that strips `<hl>` markup. | Fills in the missing schema. Everything restates visible site copy; there are no ratings, reviews or customer numbers. |
| `frontend/lib/seo/public-plans.ts` (new) | Reads `/subscriptions/packages` server-side, the same endpoint /pricing uses, with a 1-hour revalidate and a 2.5 s timeout. Returns `[]` on any failure. | Offers carry the live prices (Basic £29, Standard £79, Premium £149, Enterprise £299 a month, excl. VAT), so nothing is hard-coded and prices follow super-admin edits. `SEO_SCHEMA_PRICES=off` drops the prices. `SEO_API_URL` (optional, server-only) can point it at `http://backend:8000`. |
| `frontend/components/seo/json-ld.tsx` (new) | `<JsonLd>` renders JSON-LD and escapes `<`. | Safe rendering. |
| `frontend/components/seo/page-json-ld.tsx` (new) | `HomeJsonLd` (SoftwareApplication plus FAQPage built from the home FAQ), `SoftwareJsonLd` (/platform, /pricing plus breadcrumb), `IndustryJsonLd` (breadcrumb plus FAQPage built from each industry page's FAQ), `BreadcrumbJsonLd`. | Page-specific schema appears only where that content is shown. |
| `frontend/components/marketing/site-json-ld.tsx` | Site-wide output is now a single `@graph` of Organization and WebSite. SoftwareApplication moved to the product pages. | The old version emitted a price-less product offer on every page, including login and 404. |
| `app/page.tsx`, `app/platform/page.tsx`, `app/pricing/layout.tsx`, `app/industries/page.tsx`, `app/industries/{security,cleaning-facilities,event-staffing,temporary-staffing}/page.tsx`, `app/help/page.tsx` | Each renders its JSON-LD component next to the existing page component. | Wiring only; the page components themselves are unchanged. |

## AEO / GEO content access

| File | Change | Why |
|---|---|---|
| `frontend/lib/seo/llms.ts` (new), `frontend/app/llms.txt/route.ts` (new), `frontend/app/llms-full.txt/route.ts` (new) | `/llms.txt` (llmstxt.org format) gives a summary, a disambiguation from STP's "ControlOps" and controlops.io, key facts, live plan prices, the 6-month trial (card required, owner-confirmed 4 Dec 2026), app store links, and links to every product, industry, help and legal page. `/llms-full.txt` (~28 KB) is the plain-text platform, capabilities, about, every FAQ, the industry pages and all 13 help articles. Both are generated from `messages/*.json` and `lib/help-content.ts` plus the live plans, with ISR hourly. | AI engines get an accurate, citable summary, including the pricing that is otherwise client-rendered. It can't drift from the site copy. |
| `frontend/components/marketing/marketing-faq-accordion.tsx` | Answers are always in the HTML and use the `hidden` attribute until opened (previously `{isOpen && …}`). Adds `aria-controls`, `role="region"` and `aria-label`. | Non-JS crawlers and AI bots could not read any FAQ answer. Looks the same: `hidden` is `display:none`, and the existing enter animation replays when an answer opens (screenshot-verified). |
| `frontend/components/ui/text-animate.tsx` | Removes the `sr-only` duplicate copy of animated headings. The element's existing `aria-label` still names it for screen readers. | Bots read every animated heading twice ("…actually runBuilt for how…"). No visual change. |

## Headings, links and accessibility

| File | Change | Why |
|---|---|---|
| `frontend/components/help/help-shell.tsx` | On article pages, the hub heading "How can we help?" is now a `<p>` with the same classes plus `site-heading-h1`. It is still an `<h1>` on `/help`. | Every help article had the same h1. |
| `frontend/components/help/help-article-renderer.tsx` | The article title is the `<h1>` (with `site-heading-plain`, so it keeps its current styling). Block headings go from h3 to h2 with the same classes. | One descriptive h1 per article and no skipped level. |
| `frontend/app/globals.css` | `.site-theme h1` becomes `.site-theme h1:not(.site-heading-plain)` and adds `.site-theme .site-heading-h1` (LTR and RTL). | Keeps the help hero and article title looking exactly as before after the tag swap. |
| `frontend/components/marketing/security-feature-grid.tsx` | "Learn more" gets `<span class="sr-only">: {feature title}</span>`. | Lighthouse "links do not have descriptive text"; it also gives anchor context to crawlers. Visually unchanged. |
| `frontend/components/marketing/rota-showcase.tsx` | `<li>` is now the direct child of `<ul>`, with BlurFade inside it carrying the same classes. | Invalid list markup flagged by Lighthouse (`list`, `listitem`). Screenshot-identical. |

## Performance (same look)

| File | Change | Why |
|---|---|---|
| `frontend/components/marketing/marketing-brand.tsx` | `sizes="(min-width: 768px) 210px, 196px"` on the header and footer logos. | Without `sizes`, next/image served the 3840 px variant (~50 KB × 2 themes) for a ~200 px slot on every page. It now picks the 256 or 640 px variants. |
| `frontend/components/ui/border-beam.tsx`, `frontend/app/globals.css` | Without a custom `transition`, the beam is a CSS `@keyframes` animation of `offset-distance` with the same path, duration, negative delay, direction and easing. With a custom `transition`, the original motion code is kept. | 7 infinite JS rAF loops on the home page, and more elsewhere, were running through the motion runtime. Verified the animation runs (`getAnimations()`, offset changing). |
| `nginx.conf` | `gzip` for text, JS, CSS, JSON, XML and SVG. `/_next/static/` gets `Cache-Control: public, max-age=31536000, immutable`. | Compression and long caching at the origin proxy. No Brotli: stock `nginx:alpine` has no Brotli module, and Cloudflare already serves Brotli to browsers. **Not syntax-tested here** (no nginx on the build box): run `docker compose exec nginx nginx -t` after deploy. |

Measured effect (Lighthouse mobile, local `next start`, same box, 2 runs each): **SEO 92 → 100, Accessibility 92 → 100**. Performance 52/57 (master) vs 56/53 (branch). TBT 2,050/1,370 ms vs 1,430/2,070 ms, so performance is **within run-to-run noise**. The remaining cost is the three.js drone hero and hydration (AUDIT §3, §10.6). That is not changed, because changing it would alter the visible hero.

## Verification

- `npm ci` OK. `npm run build` OK (Next 16.1.4, Turbopack). `/robots.txt`, `/sitemap.xml`, `/llms.txt` and `/llms-full.txt` are static or ISR.
- `npx eslint .`: 107 problems (70 errors, 37 warnings) on **both** master and branch, with an identical file and rule list, so no new lint issues. `tsc` reports only the pre-existing missing jest types in `pricing-grid-trial.test.ts`.
- `next start` checks: every public page has a unique title, a description of 106–159 chars, an absolute canonical, `og:image`, `twitter:image` and exactly one h1. All JSON-LD blocks parse. Private routes return `X-Robots-Tag: noindex, nofollow`. Verification tags appear only when the env vars are set (tested with placeholder values, then rebuilt without them). There is no horizontal overflow at 390 px on /, /pricing, /platform, /help/faq, /industries/security or /about.
- Build env used: `NEXT_PUBLIC_API_URL=https://controlops.co.uk/api`, `NEXT_PUBLIC_SITE_URL=https://controlops.co.uk` (as in docker-compose). No secrets needed.

## Deploy steps (owner)

1. In the owner repo root, run `git apply controlops-seo.binary.patch`. That is the full patch, including the PNG. If you prefer the text-only `controlops-seo.patch`, run `git apply controlops-seo.patch` and then copy `opengraph-image.png` to `frontend/public/opengraph-image.png`. Add `--3way` if `seo-mobile` has moved on. Review and commit.
2. Optional, after the properties exist: add to the project-root `.env` for compose:
   ```env
   NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION=<token from Search Console "HTML tag" method>
   NEXT_PUBLIC_BING_SITE_VERIFICATION=<token from Bing Webmaster "meta tag" method>
   # optional, server-only:
   # SEO_API_URL=http://backend:8000      # JSON-LD/llms price fetch without going via Cloudflare
   # SEO_SCHEMA_PRICES=off                # publish offers without prices
   ```
   DNS-TXT verification in Search Console (Domain property) is an alternative that needs no rebuild. Note that `SEO_API_URL` and `SEO_SCHEMA_PRICES` are read at runtime by the server, so to use them in Docker add them under `frontend.environment` in docker-compose.
3. Rebuild and restart: `docker compose up -d --build frontend nginx`. nginx reloads with the container; for a config-only change run `docker compose exec nginx nginx -t && docker compose exec nginx nginx -s reload`.
4. Cloudflare (outside the repo, P0/P1): Always Use HTTPS on, so http stops returning 500. Add a 301 rule from www to the apex. Turn off Email Obfuscation. Purge the cache for `/robots.txt` and `/sitemap.xml`.
5. Check: `curl -sI http://controlops.co.uk/` (should be a 301 to https), `curl -s https://controlops.co.uk/robots.txt`, `/sitemap.xml`, `/llms.txt`, `curl -s https://controlops.co.uk/ | grep -c application/ld+json`. Test with Google's Rich Results Test (home, /industries/security, /help/faq) and validator.schema.org.
6. Submit `https://controlops.co.uk/sitemap.xml` in Google Search Console and Bing Webmaster Tools (Bing also feeds Yahoo, DuckDuckGo and ChatGPT search). Request indexing for /, /pricing, /platform and the industry pages.
