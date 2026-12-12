# Data model

Every table, view, function and trigger the code uses, where each is defined, and what changes data on its own.

Last checked against the code: 2026-12-12 (branch claude/bundle-deal)

## How to read this

- One Supabase project holds everything, in the `public` schema. Supabase Auth (`auth.users`) holds the admin account and pick'em players. Storage holds one bucket, `record-photos`.
- Sources: the 51 files in `supabase/migrations/`, the hand-written row types in `lib/supabase.ts` (shop) and `lib/pickem.ts` (pick'em), and every `.from("...")` and `.rpc("...")` call in `app/`, `lib/` and `scripts/`.
- **The first migration file is dated 2026-09-12. The core shop tables are older and have no `create table` statement in the repo.** They are marked "base table, no create statement in repo". For those, columns come from the row types, later `alter table` files and queries, so types, defaults, keys and indexes are not known from the repo.
- Roles: `anon` (the publishable key: shoppers and server-rendered shop pages), `authenticated` (the admin account, and pick'em players), `service_role` (job routes, webhooks, the price run; bypasses row level security).
- "Admin only" below means: a policy for the admin account plus a restrictive policy requiring a second-factor session (`20261125_admin_two_step.sql`).

## Shop: base tables

All eleven are **base tables, no create statement in repo**.

| Table | Purpose and known columns | Access | Main code |
|---|---|---|---|
| `records` | Every item for sale or sold: records, posters and equipment share it. Columns in the next section | `anon` reads listed rows, granted columns only. Admin only otherwise | Reads: `app/(shop)/records/data.ts`. Writes: `app/admin/_shell/admin-provider.tsx`, `lib/admin/sales-db.ts`, `lib/admin/orders-db.ts`, `lib/order-request-hold.ts`, `scripts/price-run.mjs`, `app/api/discogs-import` |
| `order_requests` | A "Request to buy" from the shop. `id`, `ref_code`, `channel` (`reddit` or `email`), `buyer_username`, `buyer_name`, `buyer_email`, `message`, `record_ids`, `items` (snapshot), `subtotal`, `shipping`, `bundle_deal` (the weekend deal taken off, 0 when none; `20261212_bundle_deal.sql`), `total`, `status` (`new`, `loaded`, `completed`, `dismissed`), `ip_hash`, timestamps | No `anon` insert. Admin only. Public requests are written by the service role | `lib/order-request-db.ts`, `lib/order-request.ts`, `app/api/order-request`, `app/admin/_sell/` |
| `invoices` | Money facts and pending state for one PayPal invoice. `paypal_invoice_id` (unique), `paypal_fee`, `shipping_charged`, `paid_at`, `reddit_thread_url`, `buyer_username`, `recipient_view_url`, `status`, `record_ids`, `total`, `cancelled_at`, timestamps. **A row with a null `status` and null `record_ids` is not a pending invoice.** The pending fields (`buyer_username`, `recipient_view_url`, `status`, `record_ids`, `total`) are written only when an invoice is created (`app/api/paypal-invoice`). Other writers upsert a row by `paypal_invoice_id` with money fields alone: the paid and cost sync in `app/api/paypal-tracking` (`paid_at`, `shipping_charged`, `paypal_fee`) and the amount and thread fields typed on an order card (`app/admin/fulfillment-panel.tsx`). A row first made that way is a fee and cost record with the pending fields empty. The Sell page reads "waiting for payment" from `orders.status` (`invoiced`), not from this table | Admin only | `lib/admin/invoices-db.ts`, `lib/admin/costs-db.ts`, `app/api/paypal-invoice` |
| `shipments` | One parcel of a sale; its `id` is the box number. `order_id`, `buyer_username`, `record_ids`, `to_address`, `paypal_invoice_id`, `tracking_code`, `carrier`, `postage_cost`, `mode`, `status` (`draft`, `shipped`, `refunded`), PayPal tracker fields, `packed_at`, `sent_at`, `delivered_at`, `tracking_status`, `tracking_detail`, `tracking_checked_at` | Admin only | `lib/admin/shipments-db.ts`, `lib/delivery-db.ts`, `app/api/paypal-tracking` |
| `settings` | Key and value text pairs. Keys used: `reddit_post_url`, `reddit_post_records`, `shipping_pause` and `bundle_deal` (JSON text, empty string means off) | `anon` reads. The admin can update existing keys; there is no insert policy, so new keys are seeded by a migration | `lib/shipping-pause.ts`, `app/admin/_shell/settings-page.tsx`, `app/admin/_reddit/reddit-page.tsx` |
| `price_history` | One row per price change of a record. Known columns: `record_id`, `changed_at`. Fed by a database trigger, never written by the code | Admin only | Read by `scripts/price-run.mjs` |
| `price_runs` | One row per daily price run: `ran_at`, counters, `summary` (JSON list of changes) | Admin only | Written by `scripts/price-run.mjs`, read by the admin |
| `pending_price_changes` | Price changes waiting for approval: `record_id`, `run_id`, `old_price`, `suggested_price`, `pct_change`, `status` (`pending`, `approved`, `rejected`), `resolved_at` | Admin only | `scripts/price-run.mjs`, `app/admin/_pricing/pricing-page.tsx` |
| `market_snapshots` | One row per record per day (upsert on `record_id, snapped_on`): Discogs suggestion, lowest listing, `lowest_plausible`, for-sale, want, have, rating, eBay figures | Signed-in with a second-factor session (only the admin's pages read it) | `scripts/price-run.mjs`, `lib/admin/market.ts` |
| `record_events` | Shopper clicks: `record_id`, `event_type` (`photo_open`, `discogs_click`, `bundle_add`, `buy_request`), `session_id`, `created_at` | No public insert. Admin reads. Written by the service role | `lib/track-db.ts`, `lib/track.ts` |
| `reddit_posts` | Archive of generated Reddit sale posts: `kind` (`full`, `weekly`, `update`), `parent_id`, `title`, `body`, `record_ids`, `reddit_url`, `retired_at`, `hold_until` (price hold), `tag` (unique, lower-case) | Admin only | `app/admin/_reddit/reddit-page.tsx`, `lib/admin/reddit.ts`; read by the price run |

### Columns of records

From `DbRecord` in `lib/supabase.ts` and the `alter table` files.

| Group | Columns |
|---|---|
| What it is | `id`, `kind` (`record`, `poster`, `gear`; check constraint), `artist`, `title`, `pressing`, `media`, `sleeve` (empty string, never null, for posters and gear), `condition` (posters and gear; check constraint matching `ITEM_CONDITIONS` in `lib/items.ts`), `details` (JSON, kind-specific), `notes`, `photos`, `photo_urls`, `cover_image`, `genres`, `collection` |
| Discogs | `discogs_release_id`, `discogs_removed`, `discogs_folder_id`, `tracklist`, `country`, `barcode`, `styles`, `disc_formats` (null means not fetched yet), `disc_colors` (the owner's override) |
| Price | `price`, `prev_price`, `manual_price` (the price run skips it), `top_shelf` |
| Shop state | `listed`, `draft` (added in the admin, never yet on the shop), `sold`, `sold_at`, `sold_price`, `hold_until`, `hold_buyer`, `negotiated_price` |
| Sale links | `order_id` (references `orders`), `paypal_invoice_id`, `buyer_username`, `tracking_number`, `picked_at` |
| Time | `created_at`, `updated_at` (set by the code on each write) |

Inserting into `records`: state `listed` explicitly. The comment in `app/api/discogs-import/route.ts` records that `listed` defaults to true in the table, so an insert that leaves it out would put the row on the shop. Both insert paths in the code say `listed: false`: the import route, and `draftFields` in `app/admin/_catalog/add-item.tsx` (which adds it once the `draft` column exists). The default itself is not in any migration (see "Not verified against the live database").

`anon` has column-level `select` on `records`, not table-level (`20260916_records_anon_column_grants.sql`). A new column the shop must read needs its own `grant select (column) on public.records to anon` in its migration. Sale and buyer columns, `draft`, `manual_price` and `discogs_folder_id` are not granted.

## Shop: tables created by migrations

| Table | Purpose and key columns | Access | Created in | Main code |
|---|---|---|---|---|
| `orders` | One row per sale. `status` (`held`, `invoiced`, `paid`, `cancelled`, `refunded`; check constraint), `buyer_username`, `buyer_email`, `paypal_invoice_id`, `request_id`, `credit`, `credit_note`, `ship_to` (JSON from PayPal), `refunded_amount`, `refunded_at`, `removed_total`, `completed_at`, `combined_into` (self reference, never chained) | Admin only | `20260914_orders.sql` and seven later files | Rules: `lib/admin/orders.ts`. Writes: `lib/admin/orders-db.ts` |
| `shop_messages` | Mail to and from the shop's orders mailbox. `direction`, `resend_email_id` (unique, dedupes webhook retries), `message_id`, `in_reply_to`, sender and recipient, bodies, `ref_code`, `request_id`, `order_id`, `status` (`new`, `read`, `replied`, `archived`, `junk`), `junk_reason` | Admin only. Inbound rows are written by the service role | `20261025_shop_email.sql`, `20261204_shop_message_junk.sql` | `app/api/email-inbound`, `app/api/email-reply`, `lib/admin/messages.ts`, `lib/admin/junk.ts` |
| `shop_sender_rules` | The admin's call on one sender: `email` (primary key, lower-case), `rule` (`block` or `allow`) | Admin only | `20261204_shop_message_junk.sql` | `app/admin/_sell/messages.tsx`; read by `app/api/email-inbound` |
| `review_invites` | One private review link per order: `order_id` (unique), `token` (uuid), `email`, `sent_at`, `used_at` | Admin only. Buyers go through functions | `20261101_shop_reviews.sql` | `lib/admin/reviews-db.ts`, `app/api/review-requests` |
| `shop_reviews` | Reviews. `order_id` (unique, null for imports), `source`, `reviewer_name`, `rating`, `body`, `reviewed_on`, `status` (`pending`, `published`, `hidden`), `featured`, `owner_reply` | Admin only. Public reads go through functions | `20261101_shop_reviews.sql` | `lib/admin/reviews-db.ts`, `lib/review.ts` |
| `shop_visits` | One row per shop page load: `session_id`, `path`, `record_id`, `referrer_host`, `campaign` (a `reddit_posts.tag`) | No public insert. Admin reads. Written by the service role | `20261103_shop_visits.sql`, `20261206_reddit_post_tags.sql` | `lib/track-db.ts` |
| `discogs_imports` | Discogs collection copies already imported or matched: `instance_id` (primary key), `release_id`, `record_id` | Admin reads. Written by the service role | `20261122_discogs_imports.sql` | `app/api/discogs-import`, `lib/admin/discogs-import.ts` |
| `rate_hits` | Per-visitor counters for `/api/track`: `scope`, `visitor` (keyed hash), `bucket`, `hits` | Service role only | `20261124_tracking_writes.sql` | `lib/rate-limit.ts` through `rate_hit()` |

Shop view: `record_interest` (per-record totals of `record_events`; base view, no create statement in repo), read by the admin.

## Pick'em tables

All created by migrations (`20260912_pickem.sql` and the later `*_pickem_*.sql` files). Job writes are in `lib/pickem-server.ts`; player writes are in `app/(loa)/pickem/use-pickem-session.ts`; the admin panel is `app/admin/pickem/pickem-panel.tsx`.

| Table | Purpose and key columns | Access |
|---|---|---|
| `pickem_games` | One row per game; `id` is The Odds API event id. `league` (`ncaaf`, `nfl`), `season`, `week`, kickoff, teams, consensus and opening lines, `best` (JSON), `house` (JSON: the latest house call), scores, `completed` | Everyone reads; service role writes |
| `pickem_line_history` | A line snapshot per sync | Everyone reads |
| `pickem_parlays` | House parlays per league and week. `legs` (JSON), `leg_count` (generated), `american_odds`, `hit_probability`, `locks_at` | Everyone reads |
| `pickem_profiles` | Display name per auth user | Everyone reads; a user writes their own |
| `pickem_picks` | One row per user, game and market (unique). Line and price are locked at pick time | Own picks always, everyone's after kickoff; writes only before kickoff |
| `pickem_parlay_tails` | A user tailed a house parlay | Own always, everyone's after lock |
| `pickem_user_parlays` | A player's own parlay from a bet slip; unique on `user_id, signature` | Like picks; inserted only by `pickem_import_bet()` |
| `pickem_wagers` | Stake, book and payout behind a pick or a user parlay (exactly one of the two) | Owner only |
| `pickem_slip_imports` | One row per screenshot read, for the daily cap in `app/api/pickem/slip/route.ts` | Owner only |
| `pickem_house_calls` | Every house run kept: prompt version, model, `house`, `signals`, `feedback`, `variant` | Service role only |
| `pickem_game_signals` | Outside data shown to the house, per game and source | Service role only |
| `pickem_model_lines` | An outside model's prediction per game (ESPN FPI) | Service role writes; admin reads |
| `pickem_job_runs` | Usage and estimated cost of each Claude job run | Service role writes; admin reads |
| `pickem_book_lines` | Per-book lines at each sync, for the shadow price engine | Service role writes; admin reads |
| `pickem_engine_plays` | Plays the engine locked; unique on `game_id, market, tier` | Service role writes; admin reads |

Pick'em views (all `security_invoker`): `pickem_leaderboard`, `pickem_house_record`, `pickem_house_clv`, `pickem_house_clv_summary`, `pickem_house_graded`, `pickem_house_calibration`, `pickem_house_last_week` (public); `pickem_house_experiment`, `pickem_engine_graded`, `pickem_engine_summary`, `pickem_shadow_fade_fpi` (granted to signed-in users, read by the admin panel); `pickem_house_graded_all`, `pickem_house_calibration_all` (service role). Two backup tables from a one-off repair were dropped in `20261126_housekeeping.sql`.

## Functions called from the code

| Function | Who may call | What it does |
|---|---|---|
| `shop_stats()` | `anon` and signed-in | Count of sold records and the first sale date |
| `shop_review_summary()`, `shop_reviews_published()` | `anon` and signed-in | Published reviews as JSON |
| `review_invite_info(token)` | `anon` and signed-in | The buyer's first name and whether the link was used |
| `submit_shop_review(token, rating, body, name)` | `anon` and signed-in | Saves a pending review and marks the invite used |
| `rate_hit(scope, visitor, max, window)` | Service role | Counts one hit; false when over the limit |
| `pickem_import_bet(bet)` | Signed-in players | Saves one bet read off a slip |
| `pickem_replace_parlays(league, season, week, rows)` | Service role | Swaps a week's house parlays |

Helpers used inside views: `pickem_pick_result`, `pickem_units`, `pickem_wilson`.

## Storage

Bucket `record-photos`: public by address (the shop, the image optimizer and email attachments read by URL). Listing, upload and delete need the admin with a second-factor session. A size cap and an image-only type list are set in `20261126_housekeeping.sql`. Written from `app/admin/_catalog/photos.ts` and `app/admin/_shell/photo-picker.tsx`.

## Triggers and functions that change data on their own

Bulk SQL and backfills must allow for these.

| What | Fires on | Effect |
|---|---|---|
| Records price trigger (definition not in the repo) | A change to `records.price` | `scripts/price-run.mjs` states that `price_history` is "trigger-fed on every change", and the price run writes only `price` while the shop reads `prev_price`. Treat any price update as also setting `prev_price` to the old price and adding a `price_history` row. A bulk price edit therefore changes the "was" price buyers see and restarts the quiet-day clocks the price run uses for its decay and climb rules. Read the trigger in the live database before a bulk price change |
| `validate_order_request()` (newest version: `20261212_bundle_deal.sql`; the `create trigger` statement is not in the repo) | Insert into `order_requests`, by any role | Takes an advisory lock so inserts run one at a time. Raises `rate limited` past a shop-wide hourly cap, a per-visitor hourly cap and a per-email daily cap. Drops ids that are not listed or are sold (holds do not block) and raises `no valid records` if none are left. Normalizes the channel and buyer fields. **Overwrites** `record_ids`, `items`, `subtotal`, `shipping`, `bundle_deal`, `total`, `status`, `created_at` and `updated_at`, whatever the insert supplied. Reads `settings.bundle_deal`: inside its window (Phoenix days) a request with 4 or more records gets 10% of the records' prices off; a blank or malformed value means no deal and never blocks a request. Its shipping rule must match `shippingFor()` in `lib/items.ts`; its deal must match `bundleDealFor()` in `lib/bundle-deal.ts`; its two per-sender limits must match `lib/order-request-db.ts` |
| `tracking_backstop(cap)` (triggers `shop_visits_backstop`, `record_events_backstop`) | Before insert on `shop_visits` and `record_events` | Sets `created_at` to now, and silently drops the row once the table's trailing-hour count reaches the cap. A bulk insert is cut short without an error and cannot backdate rows |
| `rate_hit()` | Each call | Upserts a counter in `rate_hits` and deletes that scope's finished windows |
| `pickem_pick_changed()` (trigger `pickem_picks_drop_stale_wager`) | After update on `pickem_picks` | Deletes the wager attached to that pick |
| `pickem_replace_parlays()` | Each call | Deletes the week's parlays that are not locked and not tailed, then inserts the new set |
| `pickem_import_bet()` | Each call | Replaces the player's pick on the same game and market; may add a user parlay and a wager |
| `submit_shop_review()` | Each call | Inserts the review as `pending`, stamps `review_invites.used_at`; has its own hourly cap |
| Foreign keys | Deletes | Cascade: `review_invites` with its order; every pick'em child row with its game, parlay, pick or auth user. Set null: `records.order_id`, `shipments.order_id`, `orders.request_id`, `orders.combined_into`, `shop_messages.request_id` and `order_id`, `shop_reviews.order_id`, `shop_visits.record_id`, `discogs_imports.record_id` |

Cleanup done by application code, not the database: `/api/review-requests` deletes `record_events` and `shop_visits` rows older than `TRACK_KEEP_DAYS` (`lib/track-db.ts`) once a day. Holds are not cleaned up: a hold is active while `hold_until` is in the future.

## Migration conventions

- Files are `supabase/migrations/YYYYMMDD_short_name.sql`. The prefix is a date with no time, and several dates have two or three files, so the name alone does not give a strict order. Read the header comment.
- **Migrations are never applied automatically.** Nothing in the repo runs them (no Supabase CLI config, no npm script, no CI step). They are applied by hand in the Supabase SQL editor by the owner, or with the owner's approval. Ask first.
- Each header says what the file does and whether it must go live before or after the code in the same pull request. Follow that order.
- Write files so they can be run twice: `if not exists`, `create or replace`, `drop policy if exists` before `create policy`.
- Where code ships before its migration, the code tolerates the missing column (examples: `lib/admin/market.ts`, `lib/order-request-db.ts`, `scripts/price-run.mjs`).
- A new admin table needs row level security on, the admin policy, and the restrictive second-factor policy (`20261204_shop_message_junk.sql` is the latest example).
- `validate_order_request()` is replaced whole each time. Start from the newest version.
- The admin account is written literally into the policies.
- There is no schema snapshot, no seed file and no generated types. Update the row types in `lib/supabase.ts` or `lib/pickem.ts` in the same pull request as the migration.

## Not verified against the live database

- Whether every migration file has been applied. Known but not verifiable from the repo: `20261115_records_draft.sql` (the `records.draft` column) was applied by pasting it into the SQL editor, outside Supabase's own migration history, so that history is not a reliable list of what is applied.
- For the eleven base tables and `record_interest`: column types, defaults, nullability, primary keys, indexes, foreign keys, and any columns the code never names.
- The default of `records.listed`. A code comment (`app/api/discogs-import/route.ts`) says it is true; no migration in the repo sets or shows it.
- The records price trigger: its name, timing and exact rules, and the columns of `price_history` beyond `record_id` and `changed_at`.
- The trigger that attaches `validate_order_request()` to `order_requests` (name and timing).
- The base policies on the base tables and on `storage.objects`. Later migrations only describe them in comments (for example that `anon` reads listed `records` and reads `settings`).
- Whether any table keeps `updated_at` by trigger. The code sets it explicitly.
- Extra `market_snapshots` columns written by the price run (`rating`, eBay figures) are not in the `MarketSnapshotRow` type.

## Open questions

- Should the base tables, their policies and the price trigger be captured in a baseline migration or schema snapshot? Until then this doc is partly inference.
- `20261126_housekeeping.sql` drops `pickem_house_backup_20261003`, which no migration creates. It was presumably made by hand.
