# Pricing and Discogs

How record prices are set, what the daily price run changes on its own, and every place the app talks to Discogs.

Last checked against the code: 2026-12-12 (main at PR #243)

## How prices are set

All of these are columns on `records` (types in `lib/supabase.ts`).

| Column | Meaning | Written by |
|---|---|---|
| `price` | The list price. The shop shows it and order totals are built from it. | The Catalog price field, the price run, approvals on the Pricing page |
| `manual_price` | `true` means the daily run skips the record. | The "manual" tick box under the Catalog price field, the Top Shelf button, and Add item for posters and equipment (nothing on Discogs to price from) |
| `negotiated_price` | The price agreed for the current sale when it differs from `price`. The list price stays as it is. Cleared when a hold is released or the record is un-sold, and folded into `sold_price` when the sale lands. | The sale desk and the PayPal invoice route; read through `salePrice` in `lib/admin/sales.ts` |
| `prev_price` | The price before the most recent change. Drives the "reduced" tag on the shop and the admin's change percentage. | A database trigger (see "Database behaviour to respect"); the admin also sends it with each price save |

- Typing a price in the Catalog does not lock it. Only `manual_price` keeps the run away.
- The run works in whole dollars (`planPrice` rounds every target) and only on `kind = 'record'`. The Catalog accepts any number that is 0 or more.

## The daily price run

- **Where it runs:** GitHub Actions, `.github/workflows/price-run.yml`, which runs `node scripts/price-run.mjs` on Node 22 after `npm ci`. It is not a Vercel cron.
- **Schedule:** `0 13 * * *`, 13:00 UTC every day. It can also be started by hand (`workflow_dispatch`). The admin's "6 AM" wording refers to this run in the owner's local time.
- **No overlap:** the workflow's `concurrency` group queues a second run instead of cancelling or running beside the first, because each run reads prices and history at its start. The job times out after 50 minutes.
- **Secrets, by name:** `DISCOGS_TOKEN` and `SUPABASE_SERVICE_ROLE_KEY` are required (the script exits with an error without them). `RESEND_API_KEY` (report email), `EBAY_CLIENT_ID` and `EBAY_CLIENT_SECRET` (eBay input) are optional. The database address and the report's recipient are constants in the script, not env vars.
- **Switches (env vars read by the script):**
  - `DRY_RUN=1` plans and prints one line per record and writes nothing: no price, no pending row, no snapshot, no `price_runs` row, no backfill, no email. It still calls Discogs and still needs both required secrets.
  - `ONLY_IDS=1,2,3` limits the run to those record ids. In this mode the `manual_price` filter is dropped, so manually priced records (Top Shelf included) are planned too. Without `DRY_RUN=1` their prices can be written.
  - The workflow passes neither switch. They are for a run started by hand with the env set, which needs the owner's say-so first (see `CLAUDE.md`).

### Inputs

1. Records where `kind = 'record'`, `sold = false`, `discogs_release_id` is set, `manual_price = false`, and either `listed = true` or (`draft = true` and `price = 0`).
2. Per record, two Discogs calls: `/marketplace/price_suggestions/{release}` (a suggestion per grade) and `/releases/{release}?curr_abbr=USD` (`lowest_price`, `num_for_sale`, community `have` and `want`, rating, barcode). The run paces itself at 1.1 seconds between calls for Discogs' 60 requests a minute.
3. `pending_price_changes` rows with status `pending` (a record gets at most one) and rows rejected in the last 14 days.
4. `reddit_posts` whose `hold_until` is in the future (see `docs/reddit-and-analytics.md`).
5. The newest `price_history.changed_at` per record, used as "days since the last price change". A record with no history uses `created_at`.
6. Optional: eBay Browse API asking prices for used copies.

### What a run writes

- Before pricing: cover art, release details (tracklist, country, barcode, styles) and disc formats for records still missing them.
- One `market_snapshots` row per record per day (upsert on `record_id, snapped_on`), including for records it then skips.
- Price changes on `records`, and proposals in `pending_price_changes`.
- One `price_runs` row: counts plus a `summary` array, one line per record that moved or was flagged.
- An email report through Resend when something was flagged, a cut is waiting, or a draft was published, if `RESEND_API_KEY` is set.

### Failure handling

- An error on one record is logged and counted in `price_runs.errors`. The loop goes on.
- A Discogs 429 on the suggestions call waits 65 seconds, up to three tries. A 404 means no suggestion, so the record is not priced.
- A failed release call leaves `lowest` and `for_sale` unknown: the record is planned in the normal tier with no comparable listing.
- eBay failures only switch the eBay input off (for the run, or for that record).
- An uncaught error exits non-zero. The workflow's last step then opens a GitHub issue titled "Daily price run failed (date)" with a link to the log.

## Pricing rules as the code implements them

The decision for one record is `planPrice()` in `scripts/price-run.mjs`, a pure function tested in `scripts/price-run.test.mjs`. `applyMode()` decides whether the result is applied or queued. The constants named below are at the top of the script.

### Market reference

The base is the Discogs price suggestion for the record's **media** grade (`GRADE_KEY` maps `M`, `NM`, `VG+`, `VG`, `G+`, `G`, `F`, `P`). The sleeve grade is not used. A record with no media grade, or a release with no suggestion for that grade, is not priced at all.

### Tiers

| Tier | Test | Asks | Floor |
|---|---|---|---|
| scarce | `num_for_sale` is 5 or fewer and want / have is 0.4 or more | 100% of the suggestion | 85% |
| stocked | `num_for_sale` is 30 or more | 70% | 40% |
| normal | everything else, including unknown counts | 85% | 55% |

The floor is a share of the suggestion (at least $1). No listing-based price, eBay cap or decay step goes below it.

### Comparability test for the Discogs lowest price

Discogs' `lowest_price` covers any grade and any country and is converted from other currencies, so it is often not a copy a buyer here could get. The run uses it only when both hold:

1. It is at least half the grade suggestion (`COMPARABLE_FACTOR = 0.5`).
2. Lowest (rounded) plus $6 (`LOWEST_MARKUP`, standing for that copy's shipping) is not below the tier floor.

When it passes, the target is lowest plus $6 in place of the tier price. The result of test 1 is saved as `market_snapshots.lowest_plausible`. The column comment in `20260912_free_shipping_3plus_and_lowest_plausible.sql` still describes an earlier Fair-grade bar; the code is the half-suggestion bar.

### eBay input

Used only when both eBay secrets are set. The run searches used US listings in the records category by the pressing's barcode (`gtin`). Only an exact barcode match with 3 or more listings counts: its median asking price caps the target, never below the tier floor. Fuzzy title matches are stored in the snapshot but never move a price.

### Ratchet and the climb rule

Outside the scarce tier, a record that already has a price is never jumped up to a higher target. The one exception is the climb:

- There is a comparable listing, the record is priced below the target, and its price has not changed for 7 days (`CLIMB_QUIET_DAYS`).
- It steps up 10% (`CLIMB_STEP`), at least $1, and never past the target. An eBay cap below lowest plus $6 also caps the climb.
- With no comparable listing there is no climb and the price holds.

### Time decay

A record listed 30 days or more (`DECAY_AFTER_DAYS`, from `created_at`) whose price has not changed for 14 days (`DECAY_QUIET_DAYS`), and whose market target equals its price, gets a 5% step down (`DECAY_STEP`, at least $1), not below the floor. A climbing record never decays. Decay is a cut, so it is queued.

### What applies automatically and what is queued

| Planned move | Result |
|---|---|
| First price on a record at $0 | Applied |
| Climb step | Applied |
| Raise of 5% or less (in practice the scarce tier only) | Applied |
| Raise of more than 5% | Queued |
| Any cut: market, listing-based, eBay cap or decay | Queued, never applied by the run |

After the main decision the run also checks whether the price is above a comparable listing plus $6 and, if no proposal is queued yet, queues that cut. A record gets one pending proposal at a time. A proposal within 5% of one rejected in the last 14 days is not queued again.

### Records the run leaves alone

- **Manual price:** `manual_price = true` rows are not selected (except with `ONLY_IDS`).
- **Top Shelf:** the run never reads `top_shelf`. Top Shelf is excluded because turning it on also sets `manual_price` (`setTopShelf` in `app/admin/_catalog/catalog-page.tsx`). Turning Top Shelf off does not clear `manual_price`; untick "manual" as well to hand the record back to the run.
- **Held for a buyer or on an invoice:** a record whose `hold_until` is in the future is skipped (its snapshot is still saved).
- **Held by a live Reddit post:** `postHeldIds()` collects the `record_ids` of posts whose `hold_until` is ahead and whose `retired_at` is null. Those records get no raise, no climb step and no proposal.
- **Not selected at all:** sold, hidden (unless a $0 draft), no Discogs release id, posters and equipment.

## Pending changes and the Pricing admin page

`/admin/pricing` (`app/admin/_pricing/pricing-page.tsx`, helpers in `lib/admin/pricing.ts`) shows:

- **Pending price changes:** rows of `pending_price_changes` (`record_id`, `run_id`, `old_price`, `suggested_price`, `pct_change`, `status`, `resolved_at`) with the reason the run gave. A filter splits them into "worth acting on" (`isActionable`: a cut of 30% or less with 3 or more copies for sale, or any cut on a release with 30 or more copies) and the rest.
- **Approve:** writes `price`, `prev_price` (the old price) and `updated_at` on the record, then marks the row `approved`. Because the price went down and `updated_at` is now, the shop shows it as reduced for a day. That is intended for approved cuts.
- **Reject:** marks the row `rejected` with `resolved_at`. The price is untouched.
- **Blocked approvals** (`approvalBlock`): the record is sold, on an invoice, on hold, price-held by a live Reddit post, or its price no longer equals the proposal's `old_price`. Bulk approve skips blocked rows and leaves them pending. Bulk reject takes everything shown.
- **Daily price runs:** the last 14 `price_runs` rows with their summaries.

The Catalog row and drawer show the latest snapshot (suggestion, lowest listing and whether it was comparable) from `lib/admin/market.ts`.

## Database behaviour to respect

**The price trigger.** `records` has a trigger that acts on any update that changes `price`, whoever makes it: the admin, the price run (service role) or SQL typed in the database console. It sets `prev_price` to the old price and feeds `price_history`, which the run reads for its quiet-day rules. Neither the trigger nor the `price_history` table has a migration file in this repo, so read the live definition before relying on a detail.

What bulk SQL on prices must allow for:

1. Every row whose price changes gets its `prev_price` replaced with the old price. Do not expect an earlier `prev_price` to survive.
2. Every changed row gets a new `price_history` entry. That resets the run's clocks: no climb for 7 days and no decay for 14 days on those records.
3. A revert is a second price change. Raising a price and then putting it back leaves `prev_price` above `price`, which reads as a price drop.
4. `updated_at` is stamped by the app on each write (`updateRecord`, `updateRecords`, the run's `setPrice`). Nothing in this repo shows the database maintaining it, so SQL decides for itself whether it moves.

**The fresh price drop side effect.** The shop treats a record as newly reduced when `prev_price > price` and `updated_at` is less than 24 hours old (`isReduced`, `REDUCED_WINDOW_HOURS` in `lib/record-info.ts`). The weekly Reddit picker uses the same two fields with a 14 day window (`isRecentDrop` in `lib/admin/reddit.ts`). So any write that stamps `updated_at` on a record with an old drop still stored (`prev_price` above `price`) shows the reduced tag again for a day, even if the write only changed a note.

How to avoid a false drop:

- In admin code, pass the row's existing `updated_at` in the patch when the edit is not a price change. `updateRecord` stamps the current time only when the patch has no `updated_at`. `setTopShelf` does this.
- In SQL, do not set `updated_at` unless the change should count as recent.
- After a correction that lowered a price but should not be announced, fix `prev_price` in a second statement that leaves `price` alone, or leave `updated_at` more than 24 hours old.
- Check before and after: select records where `prev_price > price` and `updated_at` is within the last 24 hours.

## First price of a draft

Items added in the admin or imported from Discogs start hidden (`listed = false`). They are drafts (`draft = true`) until they have a price above $0 and, for records, both grades (`publishBlock` in `lib/admin/records.ts`).

What the run does, as the code and the test "a $0 draft's first price also puts it on the shop" state:

1. The run selects a draft only when `draft = true` and `price = 0` (and it is an unsold record with a release id and `manual_price = false`).
2. If the draft has a media grade and Discogs has a suggestion for it, `planPrice` returns a target (lowest plus $6 when comparable, otherwise the tier share of the suggestion, capped by eBay when that applies). `applyMode(0, target)` is `auto`, so there is no approval step.
3. `firstPricePatch()` then writes `{ price: target, listed: true, draft: false }` in one update. The record is priced and visible on the shop from that moment.
4. The run counts it as published, marks its summary line `published: true`, runs the disc format backfill a second time so the new listing has its disc colour the same day, and lists it under "Now on the shop" in the report email.

Cases that do not publish:

- An ungraded draft has no suggestion, so it is never priced or published. It waits until it is graded.
- A draft that already has a price is not selected. When the owner prices and grades a draft by hand, `withDraftCleared` sets `draft = false` and leaves it hidden until Shown is ticked.
- A $0 record that is already listed, or a row read without the `draft` column, gets only the price.

The admin tells the owner this will happen (the Add item hint and the draft notice in the drawer, via `awaitsPriceRun`, which stops saying so 36 hours after the item was added).

## Discogs integration

### API auth

Every call sends a `User-Agent` and `Authorization: Discogs token=...` built from `DISCOGS_TOKEN`. Collection routes also need `DISCOGS_USERNAME` and answer 500 when either is missing. The price run refuses to start without the token. `/api/discogs-release` and the import's per-release fetch send the token only when it is set.

### Collection import to drafts

- **Route:** `/api/discogs-import` (GET or POST), `app/api/discogs-import/route.ts`. Callers must pass `authorizeJob`: the Vercel cron secret (`CRON_SECRET`) or the signed-in owner. `?dry=1` reports what would happen and writes nothing.
- **Schedule:** `0 * * * *` in `vercel.json`, every hour on the hour (UTC). The Catalog's "Check Discogs" button runs the same route on demand.
- **Pairing key:** the Discogs collection `instance_id`, remembered in `discogs_imports` (`instance_id` primary key, `release_id`, `record_id`, `seen_at`). A record stores only its `discogs_release_id`, so `planImport()` in `lib/admin/discogs-import.ts` pairs by count per release: Stock records with that release id (and not `discogs_removed`) are matched with the oldest unseen copies, and only the copies left over become drafts, oldest first.
- **Limits:** 25 imports a run, 1.1 seconds apart, a 45 second budget, and it stops on a Discogs 429. The rest come in on later runs. An instance once seen is never imported again, even after its draft is deleted.
- **Copied:** artist, title, pressing line (year, label and catalog number, format descriptions), cover image, genres, series (`collection`), tracklist, country, barcode, styles, release id. The row is `listed: false`, `draft: true`, price 0, grades blank.
- **Not copied:** grades or condition, notes, price, the Discogs folder, photos, and `disc_formats` (the price run fills that for listed records).
- **Duplicate risk:** pairing needs a release id on the Stock record. A record with no release id, or one linked to a different release than the copy in the collection, cannot be paired, so its copy is imported as a second row. A record flagged `discogs_removed` is not counted either.

### Release lookup for the admin form

`GET /api/discogs-release?id=<release id>` (owner only) fetches `/releases/{id}` server side. Add item accepts an id or a pasted release URL and fills the form through `recordRowFromRelease()` in `lib/admin/discogs-row.ts`, the same mapping the import uses. A 404 from Discogs is passed on as 404; other failures are 502.

### Removal, and when it is allowed

`POST /api/discogs-remove` with `{ releaseId }` (owner only) looks up the collection copies of that release:

- **None:** 404. The admin treats this as already gone and flags the record.
- **Exactly one:** the copy is deleted and the route returns its folder. The admin sets `discogs_removed = true` and saves the folder in `discogs_folder_id`.
- **Several:** nothing is deleted. The route answers 409 with the copies, and the owner removes the right one on Discogs and marks it removed by hand (`removableInstance()` in `lib/admin/discogs-instances.ts`).

The route does not check the sale. The admin offers removal for `discogsReady()` records (`lib/admin/fulfillment.ts`): sold records with a release id whose order is fully boxed and every box tracked or handed over, or whose order was refunded after shipping. The drawer of a sold record also has a single remove link behind a confirm, and deleting a record from Stock tries the removal after the row is gone.

### Re-add

`POST /api/discogs-readd` with `{ releaseId, folderId, force }` (owner only) adds the release back for a record that is for sale again. It goes into the saved folder, or Uncategorized (folder 1) when the folder is unknown or gone. If the collection already holds the release the route adds nothing and answers 409 with the count, unless `force` is set. Discogs creates a new instance: a new date added and none of the old copy's notes. On success the admin clears `discogs_removed` and `discogs_folder_id`.

### Disc format data

`records.disc_formats` holds the Vinyl entries of the release's `formats` (`qty`, `text`, `descriptions`). `null` means not fetched yet; an empty array means fetched with nothing there. The price run's backfill fills up to 150 listed records a run (`DISC_FORMATS_PER_RUN`), and runs again after it publishes drafts. Neither Add item nor the import writes it. `discFormats()` in the script and `discFormatsFromDiscogs()` in `lib/disc-style.ts` must keep the same shape; a test compares them. `records.disc_colors` is the owner's own wording and wins over it. Drawing is covered in `docs/shop.md`.

### Other Discogs reads

`getDiscogsCollection()` in `lib/discogs.ts` also feeds the public vinyl collection page on the Late Onset Audiophile site, cached for an hour. The import asks for a fresh copy.

## Decisions

- **No automatic cuts.** Prices get quoted to buyers and in posts, so a silent overnight cut could undercut a price already promised. Every reduction waits for approval.
- **The lowest listing is gated, not chased.** The raw field is blind to condition and country, so it counts only at half the grade suggestion or more and never below the tier floor. The anchor is the grade suggestion: the run reads two Discogs figures per release, the suggestions (`/marketplace/price_suggestions/{id}`) and the release's own `lowest_price` and counts (`/releases/{id}?curr_abbr=USD`), and never reads individual listings, so it has no way to find the cheapest copy in a given grade that ships to this country. Do not bring back a rule that follows the raw `lowest_price`.
- **No jumps up outside the scarce tier.** A rising suggestion only matters for records buyers are hunting. Under-priced records climb in small weekly steps so a quoted price holds for days.
- **Only exact barcode matches from eBay cap a price.** Title searches mix every pressing of an album.
- **Runs never overlap.** A second run would re-apply or undo the first and queue duplicate proposals.
- **`planPrice` does no I/O** so the rules can be unit tested without Discogs or the database.
- **Copies are paired by count and ambiguous deletes are refused.** Records do not store the collection instance, and a Discogs delete cannot be undone.
- **Removal waits for shipping.** Before that a refund would put the record back on the shelf with its collection entry gone.
- **Imports arrive ungraded.** An ungraded draft cannot be priced, so nothing imported reaches the shop before the owner has looked at it.

## Open questions

1. **Who puts an item on the shop.** The owner's recorded rule is that items become visible in the shop only when the owner ticks Shown, and the hand-priced path follows it (`withDraftCleared` leaves a ready item hidden). The price run does something different: a graded draft still at $0 is priced and listed in one write (`firstPricePatch`), with no tick. The owner has not yet decided which is intended, so do not change either path without asking.
2. **The price trigger's definition is not in the repo.** The behaviour above comes from code comments and from how the admin and the run write prices. Not confirmable from the repo: whether a `prev_price` supplied in the same statement is kept or overwritten, whether a first price from $0 is recorded like any other change, and whether the database ever sets `updated_at`.
3. **Discogs without a token.** `/api/discogs-release` and the import's release fetch treat `DISCOGS_TOKEN` as optional, and a comment says anonymous calls are only rate limited. Discogs has also been seen to answer 401 to requests with no token. Whether the optional path still works is unverified.
4. **`ONLY_IDS` without `DRY_RUN`.** The script header calls `ONLY_IDS` a spot-check mode, yet on its own it writes, and it includes manually priced and Top Shelf records. Whether it should imply a dry run, or keep skipping manual prices when writing, is undecided.
5. **Is there a Discogs endpoint for the cheapest comparable copy?** The design note behind the gate says Discogs has no public endpoint for "the cheapest copy in this grade that ships to the US", which is why the grade suggestion is the anchor. The code agrees in that it calls no such endpoint. Whether one exists today was not checked against the Discogs API documentation.
6. **Spotting a foreign-currency listing.** The same note gives a diagnostic: a `lowest_price` that drifts by a few cents from day to day is a fixed listing in another currency being converted at each day's rate. The code comments say the field is currency-converted; the drift pattern itself was not checked in `market_snapshots`.
