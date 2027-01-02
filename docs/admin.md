# Admin

How the shop admin is put together: where it runs, how sign-in works, how `app/admin/` is laid out, and what each screen shows and writes.

Last checked against the code: 2027-01-01 (Reddit post row)

The sale itself (orders, PayPal, labels, delivery) is in `docs/orders-and-shipping.md`. Mail is in `docs/email.md`.

> **Warning: local development uses the same database as production. Any save, tick or upload in the local admin is a real change.**
> There is one Supabase project (`lib/supabase.ts`), so the local admin reads and writes live rows. Check write paths with the unit tests in `lib/admin/*.test.ts` (`lib/admin/fake-supabase.ts` stands in for the database). Do not click save controls to "see if it works", and never script-click by a broad selector such as "every checkbox in the table".

Controls that write on a single click, a blur or a file choice, with no confirm step:

| Screen | Control | What it writes |
|---|---|---|
| Any page | Opening the admin, Refresh, or returning to the tab | The automatic PayPal check (`_shell/paypal-check.tsx`, at most every 15 minutes) calls `GET /api/paypal-invoice` for each invoiced order, which mirrors the invoice and can settle a sale |
| Sell | Junk | Marks the sender's mail junk and adds a block rule in `shop_sender_rules` |
| Sell | Not junk (Junk tab) | Moves the sender's mail back and adds an allow rule |
| Sell | Mark read, Archive, Close (when no hold is live) | `shop_messages.status`, `order_requests.status` |
| Sell | Send invoice, Send it now, Send reminder, Send thank-you, Offer it to the next in line, Send reply | A real PayPal invoice and real email; order, record and message rows |
| Sell (Adjust drawer) | Save and hold 48h, Email the quote only, Paid another way | Orders, holds, negotiated prices, sold records, email |
| Pick | Tapping a row | `records.picked_at` |
| Pack | Seal box (when every record is marked pulled) | A new `shipments` row |
| Labels | Save tracking & print, Save tracking | `shipments.tracking_code`, status and mode; `records.tracking_number` |
| Drop off | Undo on a recently dropped box | Clears `shipments.sent_at` |
| Orders | Tracking, postage, fee and thread URL fields; Sync from PayPal; New box; Send in the Email buyer box | Shipments, invoices, orders, records; real email |
| Orders, and the "Remove" toast | Remove N on the after-sale checklist | Deletes the copies from the Discogs collection through `/api/discogs-remove`. It cannot be undone |
| Catalog | The Shown tick box on a row | `records.listed` (ticking it on a ready draft publishes it) |
| Catalog | Price Save, grade selects, name fields, notes, genres, collection and disc colors (these save on change or on blur), manual tick box, Top Shelf button | `records` |
| Catalog | + Photos file choice | Uploads to the `record-photos` bucket and appends to `records.photo_urls` |
| Catalog | Check Discogs | Runs the Discogs import now; new draft rows |
| Sell reply box, Email buyer box | Photo upload in the photo picker | Uploads to `record-photos`; joins the listing unless unticked |
| Reviews | Publish, Hide, Feature, name field (on blur), Copy review DM, Copy link | `shop_reviews`; copying creates the `review_invites` row |
| Pricing | Approve, Reject | `records.price`, `pending_price_changes` |
| Reddit post | Copy weekly post, Copy full catalog table | A `reddit_posts` archive row; both start a week-long price hold; the weekly copy also updates `settings` |
| Settings | Save away notice, Clear; Save bundle deal, Turn off | `settings.shipping_pause` and `settings.bundle_deal`; the live shop shows them within a minute |
| Pick'em | Refresh lines & scores, Generate missing house picks, Rebuild parlays | Runs job routes that spend outside API calls |

The Sel tick boxes in the Catalog only change local state (the sale desk or the weekly picks). Print buttons on Pack and "Combine & open" on Labels build a PDF in the browser and save nothing. With `PAYPAL_ENV` unset the PayPal client talks to the sandbox (`lib/paypal.ts`), but the rows it writes are still live rows.

## Where it runs

- The admin is served only from the Late Onset Audiophile host. `ADMIN_URL` in `lib/hosts.ts` is the one place that address is built.
- On the shop host every path is rewritten into the shop subtree, so `/admin` does not exist there. `proxy.ts` redirects `/admin` on the shop host to the admin host.
- Because of that, a relative link such as `/` in admin code points at the Late Onset Audiophile site, not the shop. Links from the admin to the shop must be absolute. Examples: the logo link in `app/admin/_shell/admin-shell.tsx`, `SHOP_URL` in `lib/admin/reddit.ts` and `lib/order-request.ts`.
- Links to the admin inside emails use `ADMIN_URL`, never the shop domain.
- `app/admin/layout.tsx` awaits `connection()` so every admin page renders per request. `proxy.ts` sends a content security policy with a fresh nonce, and the nonce only reaches script tags on a per-request render.

## Sign-in

- `app/admin/admin-gate.tsx` is a client gate. It only decides what to render: the sign-in form, the code prompt, the authenticator setup, or the admin.
- Sign-in is two steps. A password or magic link gives a first-level session. The gate then asks for a six-digit authenticator code and shows the admin only once Supabase has raised the session to the second level (`lib/admin/mfa.ts`). An account with no authenticator is walked through setting one up (`_shell/two-step.tsx`, also under Settings, Account).
- The data is protected on the server, not by the gate. Admin API routes call `requireAdmin` and job routes call `authorizeJob` (`lib/job-auth.ts`); both require the admin account and the second-level session, and job routes also accept the cron secret. Row level security policies in `supabase/migrations/` apply the same two conditions to the admin tables.
- Admin API routes act with the caller's own token, so row level security still applies. Only webhooks and scheduled jobs use the service role (`lib/supabase-service.ts`), after they have checked a signature or the cron secret.

## Layout of `app/admin/`

- **Thin route pages.** Each `app/admin/<route>/page.tsx` sets metadata and renders one component from a private folder. Pages that read the query string wrap it in `Suspense`.
- **Private underscore folders.** `_today`, `_sell`, `_ship`, `_pick`, `_pack`, `_labels`, `_catalog`, `_pricing`, `_reddit`, `_reviews` hold the screens. Next.js does not route folders that start with an underscore.
- **`_shell`** holds everything shared:
  - `admin-provider.tsx`: the one data provider and context (`useAdmin`). It loads records, shipments, invoices, orders, order requests, messages, reviews and settings once, and keeps them across page changes. Tables only some pages need load on first use (`useSlice`). It also owns the shared write actions (`placeOrder`, `markRecordsSold`, `unsellRecords`, `releaseOrder`, `combineOrders`, `updateRecord` and others), the sale desk selection and the weekly picks, toasts, and the confirm dialog.
  - `admin-shell.tsx`: page chrome, Refresh, Sign out, and the PayPal check provider.
  - `admin-nav.tsx`: the five destinations, the Stock tabs, and the gear menu. `use-worklist.ts` feeds the count badges from `lib/admin/worklist.ts`.
  - Shared UI: `ui.tsx` (button and input classes, toasts, confirm dialog, clipboard fallback), `primitives.tsx` (page header, pills, tabs, empty state), `inline-fields.tsx`, `buyer-field.tsx`, `photo-picker.tsx`, `combine-control.tsx`, `needs-fixing.tsx`, `next-step.tsx`.
- **`app/admin/fulfillment-panel.tsx`** is the order card list used by Ship, Orders.
- **`lib/admin/`** holds the rules as pure functions with tests beside them, and the database writes in `*-db.ts` files. Screens should call these, not re-implement them.
- The provider reloads quietly when the tab regains focus (at most once a minute) and on Refresh.

Navigation order follows a sale: Today, Sell, Ship, Stock, Reviews. Ship shows a stepper (`_ship/ship-steps.tsx`): Pick, Pack, Labels, Drop off, then Orders. Stock shows tabs: Catalog, Pricing, Reddit post. The gear menu holds Settings and Pick'em.

## Today (`/admin`)

- **Shows:** one to-do list grouped as Sell, Ship, Stock and After the sale, each row linking to where it is cleared. Above it, "Needs fixing" (states that went quietly wrong) and a reminder while an away notice is live. Below it, Numbers (stock value, sold, net, daily visitors).
- **Files:** `_today/today-page.tsx`, `_today/numbers.tsx`, `_shell/needs-fixing.tsx`.
- **Calls:** `lib/admin/worklist.ts`, `today.ts`, `integrity.ts`, `stats.ts`, `lib/shipping-pause.ts`.
- **Writes:** none of its own. Old `#anchor` links from before the redesign are redirected (`movedInboxHash`).

## Sell (`/admin/sell`)

- **Shows:** one card per sale, in three groups: Your move, Waiting on the buyer, Paid. Each card has one main button for its next step (Reply, Send it now for an invoice PayPal made but did not send, Send invoice or Invoice + copy message, Offer it to the next in line, Send or Copy reminder, Send or Copy thank-you, Close or Archive). Tabs: Open, Closed (`?view=closed`), Junk (`?view=junk`). Header buttons: Check PayPal and New sale.
- **Adjust drawer:** the sale desk, for a changed price, a credit, equipment shipping, added or removed records, a quote before the invoice, or a sale that began in a Reddit chat. It can be filled from a card, a pasted DM, the Catalog, or its own search.
- **Files:** `_sell/sell-page.tsx`, `deal-card.tsx`, `sale-desk.tsx`, `use-desk.ts`, `use-invoice.ts`, `paste-dm.tsx`, `messages.tsx`, `closed.tsx`, `junk.tsx`; `_shell/paypal-check.tsx`, `_shell/sale-flags.ts`.
- **Calls:** `lib/admin/deals.ts` (`buildDeals` joins requests, mail, holds and orders into cards), `deal-text.ts`, `orders.ts`, `sales.ts`, `messages.ts`, `junk.ts`, `lib/order-parse.ts`; routes `/api/paypal-invoice`, `/api/paypal-invoice/send` and `/api/email-reply`.
- **Writes:** see the table above. Things said outside email (a reminder pasted into a Reddit chat) are remembered in this browser's local storage only (`sale-flags.ts`).

## Ship

Five pages share the stepper. The Ship nav link opens the first step with work waiting (`shipHref`).

- **Pick (`/admin/pick`)**: sold records in paid orders that are not boxed yet, in shelf order, for a phone. Tap toggles `records.picked_at`. Files: `_pick/pick-page.tsx`, `lib/admin/pick-list.ts`.
- **Pack (`/admin/pack`)**: one card per paid order on the table. Check records in, then **Seal box** creates the shipment (its id is the Box #). Also Unseal, **Handed over in person**, and four print buttons (order sheet, order sheet 4x6, manifest, packing slips). Files: `_pack/pack-page.tsx`, `lib/admin/pack-list.ts`, `packing-slips.ts`, `order-sheet.ts`, `shipments-db.ts`.
- **Labels (`/admin/labels`)**: drop label PDFs, check the matches, **Save tracking & print**. A typed row covers labels with no PDF. Files: `_labels/labels-page.tsx`, `_labels/pdf-text.ts`, `lib/admin/label-intake.ts`, `labels-2up.ts`.
- **Drop off (`/admin/ship`)**: labeled boxes still in the house. **Mark dropped off** stamps `shipments.sent_at` for the chosen day; recently dropped boxes can be undone or re-dated. Files: `_ship/drop-off-page.tsx`, `_ship/drop-off-date.tsx`, `lib/admin/drop-off-date.ts`.
- **Orders (`/admin/ship/orders`)**: one card per paid order from payment to done (`?order=ID` opens one). Timeline, the one job it is waiting on, boxes, costs, Sync from PayPal, Push to PayPal, Email buyer, the after-sale checklist, Mark done, Combine, "Can't find it". Files: `_ship/orders-page.tsx`, `app/admin/fulfillment-panel.tsx`, `_ship/order-progress.tsx`, `_ship/email-buyer.tsx`; `lib/admin/fulfillment.ts`, `after-sale.ts`, `delivery-status.ts`, `missing.ts`, `combined.ts`; route `/api/paypal-tracking`.

The ship day runbook is in `docs/orders-and-shipping.md`.

## Stock

### Catalog (`/admin/catalog`)

- **Shows:** every item (records, posters, equipment) with filters, status chips, and a details drawer (`?record=ID`).
- **Shown** is the tick box that puts an item on the shop (`records.listed`). Hiding gives an Undo toast, not a confirm. The header tick box sets Shown for the whole filter and does ask first.
- **Drafts.** Items added in the admin start as drafts: off the shop until they have a price above zero and, for records, both grades (`isDraft`, `publishBlock` in `lib/admin/records.ts`). Saving the last missing value clears the draft flag but leaves the item hidden (`withDraftCleared`). Ticking Shown on a ready draft publishes it (`PUBLISH_PATCH`).
- **Add item** drawer (`_catalog/add-item.tsx`): a record fetched from Discogs by release id, or a poster or equipment typed in (`_catalog/item-fields.tsx`).
- **Photos** of the actual copy upload to the `record-photos` bucket on file choice (`_catalog/photos.ts`). Deleting a photo asks first.
- **Disc colors** (`_catalog/disc-colors-field.tsx`): free text in `records.disc_colors` that overrides how the shop draws the disc; blank means read the Discogs format notes.
- **Top Shelf** button (beside Collection in the drawer): sets `top_shelf` and locks the price as manual; it keeps `updated_at` so the shop does not show a false price drop.
- **Discogs import drafts.** An hourly job (`/api/discogs-import`, also the Check Discogs button) turns each Discogs collection copy with no Stock row into an ungraded, hidden, zero-price draft. `lib/admin/discogs-import.ts` pairs copies with existing rows; `discogs_imports` remembers what was seen. `?dry=1` writes nothing.
- **Also here:** holds, the Sold tick box (asks first), un-sell, delete, and Discogs removal and re-add.
- **Calls:** `lib/admin/records.ts`, `catalog-filter.ts`, `collection.ts`, `interest.ts`, `market.ts`.

### Pricing (`/admin/pricing`)

Price changes the daily run wants a decision on, and the run history. Approve writes the new price; Reject only closes the row. Bulk approve and reject ask first. Files: `_pricing/pricing-page.tsx`, `lib/admin/pricing.ts`. See `docs/pricing-and-discogs.md`.

### Reddit post (`/admin/reddit`)

Builds the weekly picks post and the full catalog table, keeps the live post URL, and manages the post archive and price holds. Files: `_reddit/reddit-page.tsx`, `_reddit/post-report.tsx`, `lib/admin/reddit.ts`, `reddit-report.ts`. See `docs/reddit-and-analytics.md`.

## Reviews (`/admin/reviews`)

- **Shows:** pending reviews to publish or hide, "Ask for a review" (recent buyers whose boxes have all left), an import form for reviews from other platforms, and published and hidden reviews.
- **Files:** `_reviews/reviews-section.tsx`, `_shell/combine-control.tsx`.
- **Calls:** `lib/admin/reviews.ts`, `reviews-db.ts`, `combined.ts`, `lib/review.ts`.
- **Writes:** Publish, Hide, Feature, reply, and the reviewer name save at once. Copying a review DM or link creates the invite row, which is what marks the buyer as asked. An imported review goes live at once. Combine and Split ask first.

## Settings (`/admin/settings`)

Away notice (dates, ship day, optional note, stored in `settings.shipping_pause`), Weekend bundle deal (first and last day, stored in `settings.bundle_deal`; the section says so when the row is missing because `20261212_bundle_deal.sql` has not run) and Account (password, two-step sign-in). Files: `_shell/settings-page.tsx`, `_shell/bundle-deal-settings.tsx`. Rules: `lib/shipping-pause.ts`, `lib/bundle-deal.ts`.

## Pick'em admin (`/admin/pickem`)

Buttons that run the pick'em job routes for one league with the admin's token, and the calibration table. File: `app/admin/pickem/pickem-panel.tsx`. It is unrelated to the shop. See `docs/pickem.md`.

## Decisions

- **One provider for every page.** Tables load once and survive navigation, so a sale put together on one page can be invoiced on another.
- **Rules live in `lib/admin/` as pure functions.** They have tests; the screens do not. This is also why writes are checked with unit tests, not clicks.
- **Two selections.** The sale desk and the weekly Reddit picks are separate sets, so working a sale never disturbs the picks.
- **Reversible actions get an Undo toast; irreversible ones get a confirm.** Hiding an item, archiving mail and Junk are undo. Deleting, releasing a hold, cancelling an invoice, un-selling and the Catalog's Discogs removal ask first. One exception: the Discogs removal offered on an order card and in the toast runs on one click. It is gated by `discogsReady` and by the route, which deletes nothing when the collection holds more than one copy of the release.
- **No bulk sell.** A sale belongs to one buyer's order, so it goes through the sale desk or a drawer, one order at a time.
- **Putting an item on the shop is the owner's call.** A draft that becomes ready stays hidden until Shown is ticked.
- **Discogs removal waits** until every record of the order is boxed and every box is tracked or handed over (`discogsReady` in `lib/admin/fulfillment.ts`), because the delete cannot be undone and a refund before shipping puts the record back on the shelf.

## Open questions

- **Price run and drafts.** `withDraftCleared` in `lib/admin/records.ts` says a ready draft stays hidden until the owner ticks Shown. `firstPricePatch` in `scripts/price-run.mjs` publishes a draft record that is still at zero when the daily run gives it its first price. The two rules disagree for a graded draft with a Discogs release and no price. Which one is intended is not settled in the code.
- **Stale screen names in comments.** Several comments and one email helper still say "Inbox" or "Send page" for what are now Sell and Ship, Orders (for example `app/api/paypal-webhook/route.ts`, `lib/admin/reviews.ts`). The behaviour is unaffected.
