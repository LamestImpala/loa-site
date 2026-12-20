# Architecture

How one app serves three products: hosts, routing, sign-in, security headers, API routes, scheduled jobs, outside services and environment variable names.

Last checked against the code: 2026-12-12 (main at PR #243)

## What this repo is

One Next.js 16 app (App Router), one Supabase project (Postgres, Auth, Storage), deployed on Vercel from `main`. There is no separate backend: server work is done by route handlers in `app/api/`, by Vercel cron calls to those handlers, and by one GitHub Actions workflow that runs a Node script.

| Product | Public address | Code |
|---|---|---|
| Curiouser Records shop | `curiouserrecords.com` | `app/(shop)/`, `lib/` |
| Shop admin | `lateonsetaudiophile.com/admin` | `app/admin/`, `lib/admin/` |
| Late Onset Audiophile (LOA) site | `lateonsetaudiophile.com` | `app/(loa)/` |
| Pick'em (NFL and college football) | `lateonsetaudiophile.com/pickem` | `app/(loa)/pickem/`, `app/admin/pickem/`, `lib/pickem*.ts` |

## Folder map

| Path | What is in it |
|---|---|
| `app/(loa)/` | LOA pages (home, about, contact, music, mysystem, podcast, reviews, vinyl-collection) and `pickem/` |
| `app/(shop)/` | Shop layout, hand-written `shop.css`, visit tracker. Pages sit under `records/`: `(catalog)` (shop home), `r/[slug]` (record), `p/[slug]` (poster), `e/[slug]` (equipment), `posters`, `equipment`, `reviews`, `returns`, `review/[token]` |
| `app/admin/` | Admin pages (Today at `/admin`, `sell`, `ship`, `ship/orders`, `catalog`, `pricing`, `reddit`, `reviews`, `pick`, `pack`, `labels`, `settings`, `pickem`). Folders starting with `_` hold their components. `admin-gate.tsx` is the sign-in gate, `_shell/admin-provider.tsx` loads the shared data |
| `app/api/`, `app/google-feed.xml/` | Route handlers (table below); the product feed for Google Merchant Center |
| `app/layout.tsx`, `global-not-found.tsx`, `sitemap.ts`, `robots.ts`, `analytics.tsx` | Root layout, the 404 for unmatched addresses, per-host sitemap and robots, Vercel Analytics wrapper |
| `proxy.ts` | Host routing, redirects, the shop rewrite, the per-request policy nonce |
| `next.config.ts` | Static security headers, image hosts, dev origin |
| `lib/` (shop) | `supabase.ts` (clients, row types), `supabase-service.ts`, `items.ts`, `records.ts`, `record-info.ts`, `order-request*.ts`, `shipping-pause.ts`, `review*.ts`, `track*.ts`, `no-track.ts`, `google-feed.ts`, `disc-*.ts` |
| `lib/` (platform) | `hosts.ts`, `security-headers.ts`, `job-auth.ts`, `rate-limit.ts` |
| `lib/` (outside services) | `paypal.ts`, `discogs.ts`, `email.ts`, `resend-webhook.ts`, `delivery.ts`, `delivery-db.ts` |
| `lib/admin/` | Admin rules as pure modules, plus the database writers (`*-db.ts`), `mfa.ts`, `junk.ts`, and test helpers (`fake-supabase.ts`, `fixtures.ts`) |
| `lib/pickem*.ts` | Pick'em. `pickem-server.ts` is the server-only part, `pickem.ts` the shared types |
| `scripts/` | `price-run.mjs` (daily price run), image and icon generators, `gen-*.mjs` (generated pick'em tables) |
| `supabase/migrations/` | SQL migrations, applied by hand (see `docs/data-model.md`) |
| `public/images/`, `assets/brand-source/`, `types/` | Served images; the source art the image scripts read; one type shim for React's canary build |
| `vercel.json`, `.github/workflows/price-run.yml` | Cron schedules; the daily price run |

## Host routing

All of it is in `proxy.ts`. Host names are constants in `lib/hosts.ts`. The proxy does not run for `/api`, `/_next`, `/_vercel`, `/images`, `/favicon.ico` or any path containing a dot, so API routes and `/google-feed.xml` answer at the same path on every host.

| Request | What happens |
|---|---|
| Old shop host (`thebeeskneesrecords.com`, with or without `www`) | 308 redirect to the same path on the shop host |
| `www.curiouserrecords.com` | 308 redirect to the apex |
| Shop host, path `/records` or `/records/...` | 308 redirect to the path without the prefix |
| Shop host, path `/admin` or `/admin/...` | 307 redirect to the admin on the LOA host |
| Shop host, any other path | Rewritten to `/records` plus the path, so the `(shop)` subtree is served |
| LOA host, `/records` or `/records/...` | 308 redirect to the shop home |
| Any host but the shop's, `/admin` or `/pickem` | Served with a per-request nonce policy (see below) |
| Any other host (localhost, Vercel previews), `/records...` | Served as is, tagged with a request header so the shop's 404 is used |

The admin exists only on the LOA host. Links from the admin or from emails to the shop, and from the shop to the admin, must be absolute (`ADMIN_URL` in `lib/hosts.ts`).

Reaching the shop on your own machine:

- `npm run dev`: `http://shop.localhost:<port>/` serves the shop at its real paths (the proxy treats `shop.localhost` as the shop host in development only). `http://localhost:<port>/records` also works.
- Production build (`npm run build`, then `npm start`): only `http://localhost:<port>/records` works.
- The admin and LOA pages are at `http://localhost:<port>/admin` and `/`. On `shop.localhost`, `/admin` redirects to the live admin.

Shop pages are prerendered and revalidated (`export const revalidate` in the page files), and `/api/order-request` calls `revalidatePath` after it places a hold. Admin and pick'em pages render per request.

## Authentication and authorization

Row level security in the database is the real protection. Everything else decides what to show or which key to use.

| Caller | How it is identified | What it can reach |
|---|---|---|
| Shopper | Nobody signs in. Pages and the browser use the publishable key (a constant in `lib/supabase.ts`), which maps to the `anon` role | Listed items (a fixed column list), settings, published reviews through functions |
| The admin account | Supabase Auth: password or magic link, then a code from an authenticator app | Everything the admin policies allow |
| Pick'em player | Supabase Auth magic link, no second step | Own profile, picks, tails, wagers |
| Vercel cron | `Authorization: Bearer` with the cron secret | Job routes |
| Webhooks | Provider signature checked in the route | Their own route |

- **Admin gate.** `app/admin/admin-gate.tsx` is a client component around every admin page. It only decides what to render. It requires a session for the admin account whose access token carries assurance level `aal2` (a second factor was given this session); otherwise it asks for the code or walks through authenticator setup. The pure helpers are in `lib/admin/mfa.ts`.
- **Admin routes.** `requireAdmin()` in `lib/job-auth.ts` accepts only a bearer token that is `aal2` and that the auth server confirms belongs to the admin account. It returns a Supabase client that acts with that token, so row level security still applies to every write the route makes.
- **Job routes.** `authorizeJob()` in the same file accepts the cron secret (compared in constant time) or an admin token as above. Job routes then use the service role.
- **Service role.** `serviceSupabase()` in `lib/supabase-service.ts` bypasses row level security. It is used only after the caller was authenticated another way (cron secret, webhook signature) or, for the two public write routes, after a shape check and per-visitor limits (`lib/rate-limit.ts`, which stores a keyed hash of the address, never the address).
- **Database.** Admin tables carry a policy for the admin account plus a restrictive policy requiring `aal2` (`supabase/migrations/20261125_admin_two_step.sql`). The admin account is a constant in `lib/supabase.ts` and is also written into the policies, so changing it means a code change and a migration.

## Security headers and content security policy

Defined in `lib/security-headers.ts`, sent from two places:

- `next.config.ts` `headers()` sends the basic set (`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `Permissions-Policy`) on every response, and the **static policy** on every path except `/admin` and `/pickem`. Static pages are prerendered and cached, so their `script-src` keeps `'unsafe-inline'`.
- `proxy.ts` sends `/admin` and `/pickem` a **per-request nonce policy** (`'nonce-...'` with `'strict-dynamic'`). It sets the policy on the request headers, where Next.js reads the nonce while rendering, and on the response. These pages must get no other policy header: on Vercel the render also sees response headers, and a policy without the nonce hides it (see `frameGuardHeaders`).

The flag is `CSP_ENFORCED` in `lib/security-headers.ts`. **Its current value is `false`**: the full policy goes out as `Content-Security-Policy-Report-Only` and blocks nothing. While it is `false`, non-nonce pages also get a one-directive enforced policy (`frame-ancestors 'none'`). Setting it to `true` sends the full policy as `Content-Security-Policy`.

## API routes

"Job" means `authorizeJob()`: the cron secret or the admin. Job routes answer GET and POST.

| Path | Purpose | Caller |
|---|---|---|
| `/api/order-request` | Save a "Request to buy" (email or Reddit channel), hold the items, send emails | Public |
| `/api/track` | Record a shop click or page visit | Public |
| `/api/review` | Save a buyer review; the invite token is the credential | Public |
| `/api/count-me` | Set or clear the "do not count this browser" cookie | Public |
| `/api/pickem/[league]/live` | Live scores; also grades finals it sees | Public, and cron |
| `/api/pickem/slip` | Read a bet slip screenshot with Claude | Signed-in pick'em player |
| `/api/pickem/[league]/sync` | Pull lines, snapshot movement, grade finals, store signals | Job |
| `/api/pickem/[league]/house` | House picks from Claude, then rebuild parlays | Job |
| `/api/pickem/[league]/research` | News research per game with Claude | Job |
| `/api/paypal-costs` | Fill in the PayPal fee and ship-to for recent paid invoices | Job |
| `/api/review-requests` | Email review links; delete tracking older than the keep period | Job |
| `/api/discogs-import` | Turn new Discogs collection copies into draft stock | Job |
| `/api/delivery-check` | Ask Shippo for carrier status of dropped-off boxes | Job |
| `/api/paypal-invoice` | Create, read or cancel a PayPal invoice and its order | Admin |
| `/api/paypal-invoice/send` | Send an invoice PayPal made but did not send; never makes one | Admin |
| `/api/paypal-tracking` | Pull tracking from PayPal or push it there | Admin |
| `/api/discogs-release` | Fetch a Discogs release for the add-item form | Admin |
| `/api/discogs-remove`, `/api/discogs-readd` | Remove a copy from the Discogs collection, or add it back | Admin |
| `/api/email-reply` | Send mail from the shop's orders mailbox and file it | Admin |
| `/api/paypal-webhook` | Settle a paid invoice; signature verified with PayPal | Webhook (PayPal) |
| `/api/email-inbound` | File inbound mail, run the junk filter; Svix-style signature | Webhook (Resend) |
| `/google-feed.xml` | Product feed (not under `/api`) | Public (Google Merchant Center) |

Several job routes take `?dry=1` to report without writing (see each route's header comment).

## Scheduled jobs

Vercel cron, from `vercel.json`. Times are UTC. Vercel calls with GET and the cron secret. Pick'em job details are in `docs/pickem.md`.

| Path | Schedule (UTC) | Purpose |
|---|---|---|
| `/api/paypal-costs` | Every 30 minutes | Fee and ship-to for paid invoices |
| `/api/discogs-import` | Hourly, on the hour | New Discogs copies become drafts |
| `/api/delivery-check` | Daily 02:00 | Delivery status from Shippo |
| `/api/review-requests` | Daily 17:00 | Review emails and tracking cleanup |
| `/api/pickem/ncaaf/sync` | Daily 13:30; Saturday 17:00, 20:00, 23:00 | College lines, grading, signals |
| `/api/pickem/nfl/sync` | Daily 14:30; Sunday 20:00, 23:00 | NFL lines, grading, signals |
| `/api/pickem/ncaaf/house` | Tuesday and Saturday 14:00 and 14:30; with `?since=call` Saturday 15:00 | College house picks, then the news pass |
| `/api/pickem/nfl/house` | Tuesday 15:00 and 15:30; Thursday 15:00; with `?since=call` Thursday 15:30 | NFL house picks, then the news pass |
| `/api/pickem/ncaaf/research` | Friday 14:00 and 20:00 | College news research |
| `/api/pickem/nfl/research` | Wednesday 21:00; Thursday 14:00 | NFL news research |
| `/api/pickem/ncaaf/live` | Saturday and Sunday 03:30; Sunday 06:30 | Grade late college finals |
| `/api/pickem/nfl/live` | Monday, Tuesday, Friday 05:00 | Grade late NFL finals |

GitHub Actions, from `.github/workflows/price-run.yml`:

| Job | Schedule (UTC) | Purpose |
|---|---|---|
| `node scripts/price-run.mjs` | Daily 13:00, and manual dispatch | Reprice records from Discogs (and eBay), queue cuts for approval, backfill release details, email a report. Runs never overlap (a concurrency group queues them). A failed run opens a GitHub issue |

## Outside services

| Service | Used for | Code |
|---|---|---|
| Supabase | Database, Auth (admin and pick'em players), Storage bucket `record-photos` | `lib/supabase.ts`, `lib/supabase-service.ts` |
| Vercel | Hosting, cron, Web Analytics, Speed Insights | `vercel.json`, `app/analytics.tsx`, `app/layout.tsx` |
| PayPal (Invoicing, tracking, webhooks) | Invoices, payment status, tracking numbers | `lib/paypal.ts`, `app/api/paypal-*` |
| Discogs | Release data, price suggestions, the collection | `lib/discogs.ts`, `app/api/discogs-*`, `scripts/price-run.mjs` |
| eBay Browse API | Optional second price signal | `scripts/price-run.mjs` |
| Resend | Outbound mail, inbound mail webhook | `lib/email.ts`, `lib/resend-webhook.ts`, `app/api/email-*`, `scripts/price-run.mjs` |
| Shippo | Carrier tracking status | `lib/delivery.ts`, `lib/delivery-db.ts` |
| Anthropic API | Pick'em house picks, news research, bet slip reading | `lib/pickem-server.ts` |
| The Odds API | Pick'em lines and scores | `lib/pickem-server.ts` |
| ESPN (public endpoints), CollegeFootballData, nflverse, Sleeper, Open-Meteo | Live scores, team logos, ratings, injuries, weather | `lib/pickem-server.ts`, `lib/pickem-logos.ts`, `scripts/gen-*.mjs` |
| Google Merchant Center | Reads the product feed | `lib/google-feed.ts`, `app/google-feed.xml/route.ts` |

## Environment variables

Names only. Values live in the Vercel project, in GitHub Actions secrets, or in an untracked `.env.local` (`.env*` is git-ignored). Built by searching for `process.env` in `app/`, `lib/`, `scripts/`, `proxy.ts`, `next.config.ts` and the workflow file.

| Name | Used by | Where it must be set |
|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | `lib/supabase-service.ts`, `lib/rate-limit.ts`, `lib/pickem-server.ts`, `app/api/email-inbound`, `scripts/price-run.mjs` | Vercel; GitHub Actions secrets |
| `CRON_SECRET` | `lib/job-auth.ts` | Vercel |
| `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET` | `lib/paypal.ts` | Vercel |
| `PAYPAL_ENV` | `lib/paypal.ts` (`sandbox` when unset, or `live`) | Vercel |
| `PAYPAL_WEBHOOK_ID` | `app/api/paypal-webhook` | Vercel |
| `DISCOGS_TOKEN` | `lib/discogs.ts`, `app/api/discogs-*`, `scripts/price-run.mjs` | Vercel; GitHub Actions secrets |
| `DISCOGS_USERNAME` | `lib/discogs.ts`, `app/api/discogs-remove`, `app/api/discogs-readd` | Vercel |
| `RESEND_API_KEY` | `lib/email.ts`, `scripts/price-run.mjs` | Vercel; GitHub Actions secrets |
| `RESEND_FROM` | `lib/email.ts` (optional sender override) | Vercel |
| `RESEND_WEBHOOK_SECRET` | `app/api/email-inbound` | Vercel |
| `SHIPPO_API_KEY` | `lib/delivery.ts` | Vercel |
| `ODDS_API_KEY` | `lib/pickem-server.ts` | Vercel |
| `CFBD_API_KEY` | `lib/pickem-server.ts`, `scripts/gen-venues.mjs`, `scripts/gen-push-rates.mjs` | Vercel; the shell when running the scripts |
| `ANTHROPIC_API_KEY` | Not named in the code: `new Anthropic()` in `lib/pickem-server.ts` reads it by the SDK's default | Vercel |
| `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET` | `scripts/price-run.mjs` (optional) | GitHub Actions secrets |
| `DRY_RUN`, `ONLY_IDS` | `scripts/price-run.mjs` | The shell, for a manual run |
| `NODE_ENV` | `proxy.ts`, `next.config.ts` and a few pages | Set by Next.js |

None of these is needed to start `npm run dev`. Without a key the matching feature reports that it is not configured or does nothing (for example `/api/track` saves nothing without the service role key).

Settings that are constants in code, not environment variables:

- Supabase URL, publishable key and the admin account: `lib/supabase.ts` (the URL is repeated in `lib/security-headers.ts`, `next.config.ts` and `scripts/price-run.mjs`).
- Host names and the admin URL: `lib/hosts.ts`.
- The policy flag `CSP_ENFORCED` and the allowed sources: `lib/security-headers.ts`. Image hosts: `next.config.ts`.
- Per-visitor limits: `lib/order-request-db.ts`, `lib/track-db.ts`, `app/api/pickem/slip/route.ts`.
- Pricing rules and the report recipient: top of `scripts/price-run.mjs`.
- Pick'em season and Claude model: `lib/pickem.ts`, `lib/pickem-server.ts`.

## Open questions

- Which of the variables above are actually set in each Vercel environment (production, preview) cannot be read from the repo.
- The redirect between the LOA apex and its `www` host is not in `proxy.ts`. If one exists it is set outside the repo.
- Inline scripts on prerendered pages: a planning rule for storefront work says to add no inline `<script>` and no third-party origins. The policy in `lib/security-headers.ts` backs the second part everywhere (`script-src` lists only `'self'`, plus a nonce on `/admin` and `/pickem`). For the first part it differs by page: the nonce pages would block an inline script without the nonce once the policy is enforced, while every prerendered page, the shop included, keeps `'unsafe-inline'` in `script-src`, so the policy would not block one there. Whether `'unsafe-inline'` is meant to be dropped from the static policy later is not recorded in the code, so the "no inline script" half is not written into `.claude/rules/shop-ui.md`; the "no third-party origins" half is. Today the only script tag in the shop's own components is the JSON-LD data block in `app/(shop)/records/_item/item-page.tsx`.
