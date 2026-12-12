---
paths:
  - "supabase/**"
  - "lib/supabase*.ts"
---

- Never apply a migration or run SQL against the live database without the owner's yes. Migrations are applied by hand in the Supabase SQL editor; nothing applies them automatically.
- Local development uses the production database. There is no local or test database in the repo.
- The core shop tables (`records`, `order_requests`, `invoices`, `shipments`, `settings`, `price_history`, `price_runs`, `pending_price_changes`, `market_snapshots`, `record_events`, `reddit_posts`) have no `create table` statement in the repo. Do not assume their column types, defaults or constraints.
- An insert into `records` must state `listed` explicitly. The code records that the column defaults to true (comment in `app/api/discogs-import/route.ts`), so a row that leaves it out could appear on the shop.
- Changing `records.price` fires a database trigger (not in the repo) that stores the previous price and writes `price_history`. Bulk price SQL must allow for it.
- Every insert into `order_requests` passes through `validate_order_request()`: it enforces limits and overwrites the ids, totals, status and timestamps. Replace the function whole, starting from the newest migration, and keep it in step with `shippingFor()` in `lib/items.ts` and the limits in `lib/order-request-db.ts`.
- Inserts into `shop_visits` and `record_events` are silently dropped past an hourly cap and cannot be backdated.
- Name a migration `YYYYMMDD_short_name.sql`. Make it safe to run twice. Its header says what it does and whether it goes live before or after the code.
- A new table gets row level security on. An admin table also gets the admin policy and the restrictive second-factor policy (copy the pattern in `20261204_shop_message_junk.sql`).
- `anon` reads `records` through column grants. A new column the shop shows needs its own grant; never grant buyer, sale or admin-only columns.
- `lib/supabase-service.ts` bypasses row level security. Server code only, and only after the caller is authenticated. Never import it into a client component.
- The URL and publishable key in `lib/supabase.ts` are public by design. Never put the service role key or any other secret in a file.
- Row types in `lib/supabase.ts` and `lib/pickem.ts` are written by hand. Update them, and `docs/data-model.md`, in the same pull request as the migration.

Read `docs/data-model.md` before changing these files; the migration procedure is in `docs/testing-and-deploy.md`.
