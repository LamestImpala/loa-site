# Decisions

Where the reasons behind the design are recorded. Each area page has its own "Decisions" section, so the reason sits next to the thing it explains. This page is only the index.

Last checked against the code: 2026-12-12 (main at PR #243)

| Area | Decisions section |
|---|---|
| Storefront (styling, caching, disc artwork, crate, feed) | [shop.md](shop.md#11-decisions) |
| Admin layout and behaviour | [admin.md](admin.md#decisions) |
| Orders, PayPal, labels, delivery, reviews | [orders-and-shipping.md](orders-and-shipping.md#decisions) |
| Email ordering and the junk filter | [email.md](email.md#decisions) |
| Pricing and Discogs | [pricing-and-discogs.md](pricing-and-discogs.md#decisions) |
| Reddit posts and visit tracking | [reddit-and-analytics.md](reddit-and-analytics.md#decisions) |
| Pick'em | Reasons are written inline in [pickem.md](pickem.md) |

Repo-wide choices are stated where they apply: one app for three products and host routing in [architecture.md](architecture.md); no schema snapshot and hand-applied migrations in [data-model.md](data-model.md); local development against the production database and pull-request-only deploys in [testing-and-deploy.md](testing-and-deploy.md).

## Adding a decision

Add one line to the "Decisions" section of the area page: what was chosen, and why. If it replaces an earlier choice, say what it replaced. Do not start a separate file.
