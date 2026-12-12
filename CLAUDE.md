@AGENTS.md

# loa-site

One Next.js 16 app (App Router) deployed on Vercel, backed by one Supabase project. It serves three products:

| Product | Host | Code |
|---|---|---|
| Curiouser Records shop | curiouserrecords.com | `app/(shop)/`, `lib/` |
| Shop admin | lateonsetaudiophile.com/admin | `app/admin/`, `lib/admin/` |
| Late Onset Audiophile site | lateonsetaudiophile.com | `app/(loa)/` |
| Pick'em (football) | lateonsetaudiophile.com/pickem | `app/(loa)/pickem/`, `lib/pickem*.ts` |

Shared pieces: `app/api/` (public endpoints, webhooks, scheduled jobs), `proxy.ts` (host routing and headers), `supabase/migrations/`, `scripts/` (daily price run, asset generators), `vercel.json` (job schedules), `.github/workflows/price-run.yml`.

This repository is public. Never commit secrets, customer details, account ids or private business notes.

## Commands

```bash
npm run dev     # local server; the shop is at shop.localhost:<port>/ or localhost:<port>/records
npm test        # node --test over lib/**/*.test.ts and scripts/*.test.mjs
npm run lint    # eslint
npm run build   # next build; this is also the only type check
```

- Tests sit next to the code in `lib/` and `scripts/`. Imports in tests carry the `.ts` extension. There are no tests under `app/`.
- Run test, lint and build before opening a pull request.

## Rules that always apply

1. **Local development uses the production database.** Any save, tick or upload in the local admin is a real change on the live shop. Check write paths with unit tests, not by clicking. Never script-click save controls or tick boxes.
2. **Ask the owner before** applying a database migration, running a job route or the price run against production, or merging a pull request.
3. **Pull requests only.** `main` is protected and only merged `main` deploys. Branches are named `claude/<topic>`.
4. **Work in your own git worktree** made from a fresh `origin/main`, with its own `npm ci` (do not symlink `node_modules`). A local `main` checkout may be far behind. Check `git branch --show-current` before committing.
5. **Stacked pull requests:** retarget the next one to `main` before merging one with branch deletion, or the next one closes.
6. **Changes to headers, `proxy.ts`, routing or caching** must be checked on the Vercel preview deployment. A local production build can behave differently.
7. **Next.js 16 differs from older versions.** Read the matching guide in `node_modules/next/dist/docs/` before using an API (see the notice above).
8. **Text shown to buyers** is plain and uses no long dashes.

## Things that bite

- **Shop CSS specificity:** `app/(shop)/shop.css` is hand-written (no Tailwind in the shop). Shop-wide selectors such as `.shop a` outrank a bare class. See `docs/shop.md`.
- **Price trigger:** an update to a record's price fires a database trigger that stores the previous price and writes price history. Bulk SQL must allow for it. See `docs/pricing-and-discogs.md`.
- **Sold items never show a price** anywhere public.
- **The admin runs on the Late Onset Audiophile host**, so links from the admin to the shop must be absolute URLs (`lib/hosts.ts`).
- **Shop URLs:** on the shop host `/x` is rewritten to `/records/x` (`proxy.ts`).
- **Sales go through the shared order helpers** in `lib/admin/`. Do not rebuild a sale from buyer names. Combined orders are linked, not merged.
- **Content Security Policy** is controlled by one flag in `lib/security-headers.ts`.

## Where to read more

Read only the doc for the area you are working on. `docs/README.md` is the index.

| Working on | Read |
|---|---|
| Hosts, routing, auth, jobs, env var names | `docs/architecture.md` |
| Tables, triggers, migrations | `docs/data-model.md` |
| Catalog, record pages, crate, discs, shop CSS | `docs/shop.md` |
| Admin screens | `docs/admin.md` |
| Orders, PayPal, labels, delivery, reviews | `docs/orders-and-shipping.md` |
| Order requests, inbound mail, junk filter | `docs/email.md` |
| Price run, Discogs | `docs/pricing-and-discogs.md` |
| Reddit posts, visit tracking | `docs/reddit-and-analytics.md` |
| Pick'em | `docs/pickem.md` |
| Testing, previews, deploys | `docs/testing-and-deploy.md` |

Path-scoped rules in `.claude/rules/` load on their own when you open matching files in a session started inside this repo.

## Keeping the docs true

- When you change behaviour, update the doc for that area in the same pull request, and its "Last checked" line.
- One home per fact. Link to it instead of repeating it.
- Record why a design choice was made in the "Decisions" section of the area doc.
- Docs describe how things work now. Work logs, pull request history and open to-dos do not belong here.
- Keep this file short. Detail goes in `docs/`.
