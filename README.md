# loa-site

One Next.js app that serves three things:

- **Curiouser Records**, an online shop for used records, posters and equipment (curiouserrecords.com), with its admin.
- **Late Onset Audiophile**, the audio site (lateonsetaudiophile.com).
- **Pick'em**, a free football pick'em for the NFL and college (lateonsetaudiophile.com/pickem).

It is built with Next.js 16 (App Router), Supabase and Vercel.

## Run it

```bash
npm ci
npm run dev
```

Open `http://localhost:3000` for the Late Onset Audiophile site, and `http://shop.localhost:3000` (or `http://localhost:3000/records`) for the shop.

Local development talks to the production database. Read `docs/testing-and-deploy.md` before saving anything in the local admin.

## Check it

```bash
npm test
npm run lint
npm run build
```

## Documentation

Start at [docs/README.md](docs/README.md).

| Topic | Doc |
|---|---|
| How the pieces fit: hosts, routing, sign-in, scheduled jobs, environment variable names | [docs/architecture.md](docs/architecture.md) |
| Database tables, triggers and migrations | [docs/data-model.md](docs/data-model.md) |
| The storefront: catalog, record pages, 3D crate, disc artwork, styling | [docs/shop.md](docs/shop.md) |
| The admin: Today, Sell, Ship, Stock, Reviews | [docs/admin.md](docs/admin.md) |
| Orders, PayPal, ship day, labels, delivery tracking, review requests | [docs/orders-and-shipping.md](docs/orders-and-shipping.md) |
| Order requests by email, inbound mail, junk filter | [docs/email.md](docs/email.md) |
| Daily price run and Discogs | [docs/pricing-and-discogs.md](docs/pricing-and-discogs.md) |
| Reddit posts and visit tracking | [docs/reddit-and-analytics.md](docs/reddit-and-analytics.md) |
| Pick'em | [docs/pickem.md](docs/pickem.md) |
| Testing, previews and deploys | [docs/testing-and-deploy.md](docs/testing-and-deploy.md) |
| Why things are built the way they are | [docs/decisions.md](docs/decisions.md) |

Instructions for AI coding agents are in [CLAUDE.md](CLAUDE.md) and [AGENTS.md](AGENTS.md).
