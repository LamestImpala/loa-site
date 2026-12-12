# Docs index

Read only the page for the area you are working on. Each page opens with the date it was last checked against the code.

| Page | Read it when you are working on |
|---|---|
| [architecture.md](architecture.md) | Hosts and routing, sign-in, security headers, API routes, scheduled jobs, outside services, environment variable names |
| [data-model.md](data-model.md) | Tables, views, triggers, migrations |
| [shop.md](shop.md) | The storefront: catalog, record pages, 3D crate, disc artwork, shop CSS, brand assets, Google feed |
| [admin.md](admin.md) | Admin screens: Today, Sell, Ship, Stock, Reviews, Pricing, Reddit, Settings |
| [orders-and-shipping.md](orders-and-shipping.md) | Orders, PayPal, ship day, labels, delivery tracking, review requests |
| [email.md](email.md) | Order requests, inbound mail, replies, junk filter |
| [pricing-and-discogs.md](pricing-and-discogs.md) | The daily price run, the price trigger, Discogs import |
| [reddit-and-analytics.md](reddit-and-analytics.md) | The Reddit post generator, price holds, visit tracking |
| [pickem.md](pickem.md) | Pick'em |
| [testing-and-deploy.md](testing-and-deploy.md) | Commands, local development, pull requests, previews, deploys |
| [decisions.md](decisions.md) | Where the "why" behind each area is written down |

Also: [`CLAUDE.md`](../CLAUDE.md) at the repo root (rules that always apply) and `.claude/rules/` (short rules that load when matching files are opened).

## How these pages are kept

- They describe how the code works now. No work logs, no pull request history, no to-do lists.
- One home per fact. Link, do not repeat.
- A page ends with **Decisions** (why it is built this way) and **Open questions** (places where the code and its comments or earlier notes disagree, or something could not be confirmed). Open questions are not settled facts; do not act on them without checking.
- When you change behaviour, update the page in the same pull request and refresh its "Last checked" line.
- This repository is public: no secrets, customer details, account ids or private business notes.
