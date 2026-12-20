# Orders and shipping

How a sale is stored and moved from request to delivery: the order model, PayPal, shipping prices, the ship day runbook, labels, delivery tracking and review requests.

Last checked against the code: 2026-12-20 (branch claude/draft-invoice-wording)

Screens are described in `docs/admin.md`. The request form and mail are in `docs/email.md`. Local development writes to the production database: check the write paths below with unit tests, not by clicking.

## The order model

The shop (`app/(shop)/records`, admin at `/admin`) sells used LPs, posters and equipment. Buyers ask through the shop's request form or a Reddit message, and pay by PayPal invoice.

### One row per sale

- `orders` holds one row per sale, from the first hold or invoice through fulfillment. `records.order_id` and `shipments.order_id` point at it. Schema: `supabase/migrations/20260914_orders.sql` and later files that add columns.
- The buyer's name lives on the order. `records.buyer_username`, `records.hold_buyer` and `shipments.buyer_username` are mirrors, renamed together by `renameOrderBuyer`.
- Statuses: `held` (records reserved, no invoice), `invoiced` (PayPal invoice out), `paid` (records sold), `cancelled`, `refunded`. A status only moves forward (`advanceStatus` in `lib/admin/orders.ts`).
- "Done" is not a status. `orders.completed_at` is set by Mark done on the order card; the status stays `paid`.
- Other columns: `paypal_invoice_id` (the live invoice), `request_id`, `buyer_email` (email buyers only), `ship_to`, `credit`, `credit_note`, `refunded_amount`, `refunded_at`, `removed_total`, `combined_into`.

### How a sale is created

Every sale path goes through **`placeOrder`** in `lib/admin/orders-db.ts` before it touches the records:

- a shop request placing its hold (`lib/order-request-hold.ts`)
- "Save and hold 48h" in the Adjust drawer, and a hold typed on a Catalog row
- the invoice route (`POST /api/paypal-invoice`)
- "Offer it to the next in line" on a Sell card
- `markSold` in `lib/admin/sales-db.ts`, which every mark-sold uses: the provider's `markRecordsSold`, and `settlePaidInvoice` for the webhook and the PayPal check

`placeOrder` continues the one open order the records already share when the buyer matches (a blank buyer defers to the order's). Otherwise it starts a new order and moves the records to it. A held order left empty is cancelled; an invoiced one is kept, because its PayPal invoice is still payable. A shop request always gets a new order of its own.

`markSold` places the order as paid first, then writes each record (`soldPatch` in `lib/admin/sales.ts`), then closes the requests the sale finished. If the order cannot be placed, nothing is sold. New sale features should read and write the order. Do not re-derive a sale from buyer names.

An invoiced order covers exactly the records on its invoice. A record the seller took off the deal in Adjust is still in the held order, so the invoice route places the order with `only`: the order's other unsold records leave it and go back on the shop (hold and agreed price cleared). A record already on a PayPal invoice is not touched.

`settlePaidInvoice` turns a paid invoice into a sale:

- **It sells only the records on the invoice:** those stamped with its id, plus those its `invoices` row lists (the stamp is a separate write that can fail). Only when nothing describes the invoice (no list on its row and no record anywhere stamped with it) does every unsold record in the order count, and even then not one stamped with another invoice.
- **One caller settles.** The webhook and the PayPal check can arrive together. The order is claimed with one conditional update (`invoiced` or `held` to `paid`); the caller that loses does nothing. The sale then lands in that order by id (`into`), so a second order is never started. If the order write fails after the claim, the claim is handed back and nothing is sold. A caller that arrives after the claim but before the records are written sees a paid order with unsold records and finishes it as a retry would; the writes are the same, so the sale still lands once in one order.
- **A sale that stopped partway is finished by the next call,** which also closes the requests the first attempt left open.

Sold records with no `order_id` (sales from before the orders table) fall back to grouping by buyer name in `groupOrders`. That is the only place buyer names group anything.

### Order requests and orders

- `order_requests` is what a buyer asked for: a ref code, record ids, the channel (`email` or `reddit`), and a snapshot of items and totals taken by the database trigger. Statuses: `new`, `loaded`, `completed`, `dismissed`.
- A request is saved by `POST /api/order-request` or by the admin pasting a DM (`app/admin/_sell/paste-dm.tsx`). See `docs/email.md`.
- An order is the sale. `orders.request_id` ties it to its request (`requestForOrder`).
- A request closes by itself when all its records are sold (`finishedRequests`). A partly sold request stays open and the admin is offered a Close.

### Holds

- A hold is `records.hold_until` plus `records.hold_buyer`. `hold_until` is public: the shop shows the item as on hold and keeps it out of bundles. `hold_buyer` is admin only.
- **48-hour hold on request.** A shop request holds what it asks for straight away (`HOLD_HOURS` in `lib/admin/orders.ts`). One conditional update claims whatever is free, so two requests landing together cannot both get a record. Anything another buyer already holds comes back as pending: the request is kept and that buyer is next in line.
- A held order stays on the Sell page after its hold lapses, flagged as run out, until it is invoiced, offered on, or released.
- **Hold while invoiced.** A sent invoice holds its records until it is paid or cancelled. The shop can only read `hold_until`, so the hold is a date that never comes (`INVOICE_HOLD_UNTIL` in `lib/admin/records.ts`). Paying or cancelling clears it. `mirrorInvoice` puts it back if it is missing while the invoice is still payable.

### Negotiated price and credit

- **Never change a record's list price for a deal.** A deal goes in `records.negotiated_price`, per record, for the current sale.
- It is saved on hold or invoice, becomes `sold_price` when the record sells, and is cleared on release, invoice cancel, un-sell, and when a new request claims the record.
- On the PayPal invoice a lower negotiated price is the listed price with a line discount. A higher one replaces the price.
- A credit is per order (`orders.credit`, `orders.credit_note`). It goes on the invoice as an invoice-level discount with the reason in the invoice note. It cannot exceed the subtotal.
- Equipment shipping quoted for a sale is sent with the invoice request and is not stored on the order. It is read back from the invoice (`quotedGearShipping`).
- Sold and Net on Today subtract credits and partial refunds of paid orders (`lib/admin/stats.ts`).

### Combined orders

- A buyer who pays on two invoices makes two orders. Combine links them: `orders.combined_into` on the later orders points at the sale's first order. Split clears it. Schema: `supabase/migrations/20261122_orders_combined_into.sql`.
- **Linked, not merged.** Each order keeps its own invoice, boxes, tracking and money. Only review requests and reviews count the sale as one.
- Only paid orders can be combined. The lower-numbered sale stays first and chains are never stored (`combinePlan`, `splitPlan`).
- Anything that is "per sale" must go through the helpers in `lib/admin/combined.ts`: `saleGroups`, `saleShipping`, `saleInvite`, `saleMates`, `saleReviewContext`. `recordsBySale` in `lib/admin/reviews.ts` does the same for a sale's records. Do not look up reviews or invites per order.

### Refunds, un-sell and missing records

- A refund is noticed only when someone clicks **Sync from PayPal** on the order card (the pull action of `/api/paypal-tracking`).
- **Full refund.** The order becomes `refunded` with the amount and date. Decided per record (`refundPlan` in `lib/admin/refunds.ts`): a record in a tracked box, or handed over, stays sold; a record that never shipped goes back up for sale. Boxes with no label are marked refunded. The PayPal fee is still recorded. The order leaves the pick list, pack list, worklist and sales totals; the Orders page lists it read-only.
- **Partial refund.** The invoice still counts as paid and the order still ships. The amount is stored on the order and comes off the sold total like a credit.
- Records that had already been removed from Discogs and are for sale again must be re-added (the Catalog shows "Re-add to Discogs").
- **Un-sell** (`unsellRecords`, plan in `unsellPlan`): the record goes back on the shop and leaves its box. A held or paid order left empty is cancelled; an invoiced one never is, because its invoice must be cancelled first.
- **Can't find it** (`lib/admin/missing.ts`, `missing-db.ts`): a sold record that is not on the shelf comes off its paid order and is deleted. The order keeps its price in `removed_total`, and the buyer is refunded that amount in PayPal by hand.

## PayPal

Credentials exist only on the server. Env var names: `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_ENV` (`sandbox` when unset, or `live`), `PAYPAL_WEBHOOK_ID`. Client: `lib/paypal.ts`.

### Invoices (`/api/paypal-invoice`, admin only)

- **POST** creates and sends one invoice for a set of records, places the order as invoiced, stamps `paypal_invoice_id` and the until-paid hold on the records (one write for all of them, so an invoice is never on only some of its records), and saves an `invoices` row with the pay link. It refuses sold records and records already on a live invoice: one live invoice per sale.
- **GET `?id=`** ("Check PayPal") reads the invoice from PayPal, mirrors it (`mirrorInvoice` in `lib/admin/invoices-db.ts`), settles a paid one (`settlePaidInvoice`) and sends the thank-you email.
- **DELETE `?id=`** cancels the invoice on PayPal, cancels its order and releases the records. It refuses a paid, part paid or refunded invoice.
- **Part payment (`PARTIALLY_PAID`) is not paid.** The records stay held and unsold until the balance arrives, and the invoice cannot be cancelled from the admin while it carries a payment. The invoices do not offer part payment, so this only follows a payment recorded by hand in PayPal. A part refund (`PARTIALLY_REFUNDED`) still counts as paid.
- An invoice cannot be edited. "Change the deal" on a Sell card cancels it and opens the deal in Adjust for a fresh one.
- **Where it ships.** The shop asks for no postal address. An order ships to the address on the buyer's PayPal payment and to no other, and the buyer is told so before paying. One sentence, `SHIP_TO_RULE` in `lib/items.ts`, is printed in the buy sheet's "What happens next" (`shop-ui.tsx`), the buyer's confirmation email (`buyerConfirmationEmail`), the message that goes with the invoice (`saleReplyText` in `lib/admin/sales.ts`) and the payment terms (`SELLER_INFO.payment`: the buying terms, every item page and the Reddit posts). The invoice's own terms open with the same rule about "this payment" (`SHIP_TO_RULE_ON_INVOICE`, `invoiceTerms()` in `lib/paypal.ts`). Change the wording there, not at each use.
- The admin runs the check by itself when it loads, at most every 15 minutes (`app/admin/_shell/paypal-check.tsx`).
- An invoice unpaid and quiet for 24 hours moves its card to Your move with a reminder button (`STALE_INVOICE_HOURS`).

### An invoice PayPal made but did not send

PayPal makes an invoice in two calls: create, which leaves a draft only the seller can see, then send. `createAndSendInvoice` tries the send twice. If both fail it answers `sent: false`, status `DRAFT`, no pay link, and PayPal's answer in `sendError`. The rules for that case are in `lib/invoice-sent.ts`:

- **The records stay held.** The POST route still places the order as invoiced, stamps the until-paid hold and saves the `invoices` row, with status `DRAFT`. The draft exists on PayPal, so making a second invoice would leave two.
- **Nothing goes to the buyer.** `use-invoice.ts` asks `invoiceOutcome`: for a draft the shop's own email is not sent and no message is copied for Reddit. The seller gets one notice (`draftNotice`) instead of "Invoice sent". `saleReplyText` is given `invoiced: false` and no link, so its text cannot claim PayPal emailed anything.
- **The card says so.** `buildDeals` marks the deal `unsent` (`invoiceUnsent` reads the `invoices` row's status: `DRAFT` or `SCHEDULED`; a missing status is not a draft). The card moves to Your move with the main button Send it now, an amber "invoice not sent · held" pill and a hint that the buyer has been sent nothing. It never offers a reminder, the pay link or the invoice message while unsent. `payLinkOf` is the one way a card, the Adjust drawer or a reminder reads an invoice's link, and it gives none for an unsent invoice: PayPal can report a link for a draft.
- **Send it now** is `POST /api/paypal-invoice/send?id=`. It accepts only an invoice an invoiced order here is on (404 otherwise). It reads the invoice from PayPal and sends only one that is still unsent (`sendExistingInvoice`, `sendPlan`), then mirrors it with `mirrorInvoice`; the order of those steps is `sendNow`. It never creates an invoice. If the invoice was already sent from PayPal's own site it is not sent again, and the answer still says sent. A paid, part paid, refunded or cancelled invoice is refused with 409. Once PayPal has taken the send, a failure reading or saving afterwards still answers sent, with a warning to press Check PayPal. On success the browser sends the same message a first-time invoice would: the email with the breakdown, or the copied message for Reddit. That message lists the records the invoice covers (`invoiceRecords`), and sending it restarts the day's wait before a reminder.
- **Sending the draft from PayPal's own site works too.** Check PayPal (and the automatic check) mirrors the new status and the pay link, and the card goes back to a normal invoiced card. That path sends no shop email; a Reddit buyer's message is then under "Copy invoice message".
- **A stale read is not a draft.** Once PayPal has accepted a send, a read that still says `DRAFT`, or fails, is saved as `SENT` (`statusAfterSend`).
- **A missing `invoices` row is not read as a draft.** If the row failed to save when the invoice was made, the card reads as an ordinary invoiced one until Check PayPal (or the automatic check) writes the row with PayPal's status.
- **Wording follows what PayPal did.** The POST route's warnings for a failed save come from `saveWarnings`, which never calls a draft "out" and does not offer its link. Check PayPal's answer for an unpaid invoice comes from `unpaidCheckNotice`: a draft is "made but not sent", and one sent since the last look is "sent now". A check of every invoice counts drafts as "made but not sent", apart from "still unpaid".
- Cancelling an unsent invoice deletes the draft on PayPal (`cancelInvoice` falls back to delete) and releases the records as usual.

### Webhook (`/api/paypal-webhook`)

What it does:

1. Checks the delivery with PayPal's own signature verification. Nothing in the event body is trusted.
2. Ignores everything except invoicing events, and invoices the admin did not create (`isOurInvoice`). If that lookup fails it answers 500, so PayPal delivers again; a failed lookup is never read as "not ours".
3. Reads the invoice fresh from PayPal, then runs the same mirror and settle as the PayPal check. Both are safe to repeat and to run at the same time, so retries and the admin's own check cannot double a sale.
4. After a payment settles, emails the admin account that the invoice was paid and sends an email buyer the thank-you (`docs/email.md`).

What it does not do: it does not fetch the PayPal fee, it does not close refunds (Sync does), and it does not create or read tracking. Answers other than 2xx make PayPal deliver again.

### Cost job (`/api/paypal-costs`, every 30 minutes)

PayPal publishes the seller fee and the buyer's address to Transaction Search up to a few hours after payment. The job (`lib/admin/costs-db.ts`) looks at invoices paid in the last 7 days with no fee, oldest first, and records what has appeared: the fee on the invoice, and the ship-to on the order only when the order has none. The fee is the "done" marker. Invoices marked paid outside PayPal have no transaction and are skipped.

### Tracking sync (`/api/paypal-tracking`, admin only)

- **pull** ("Sync from PayPal"): records the fee, the shipping charged and the ship-to, creates a box for any tracker PayPal lists that is not stored yet, records a partial refund, and closes a fully refunded order.
- **push** ("Push to PayPal"): attaches tracking numbers of labels bought elsewhere to the invoice's transaction, so PayPal emails the buyer. A box pushed before with a different number has its old tracker cancelled.

### Known API limits

- Labels bought in PayPal's Shipping Center never show up in "Sync from PayPal": they are not trackers on the transaction. That is why label intake reads the PDFs. A box labelled that way is `mode: paypal`, so no "Push to PayPal" button appears. PayPal already emails the buyer.
- Transaction Search lags payment by hours and must be enabled on the PayPal app.
- An invoice marked paid outside PayPal has no transaction: no fee lookup and no tracking push.
- Postage cost is typed per box (`shipments.postage_cost`). It cannot be read from PayPal.

## Shipping prices

| Kind | Buyer pays |
|---|---|
| Records | $6 for one or two, free for three or more |
| Posters | $12 flat for any number (one tube) |
| Equipment | Quoted separately: $0 on the request, added to the invoice |

A mixed bundle adds the parts. The function is `shippingFor()` in `lib/items.ts`. The database trigger `validate_order_request` recomputes the same sums when a request is saved; its newest definition is in `supabase/migrations/20261123_order_request_limits.sql`. **A rate change must touch both.**

## Ship day runbook

Every shipping label is bought in PayPal's Shipping Center. Batch the shipping into one run; do not ship as orders trickle in.

1. **Sweep payments (Sell, laptop).** Payments normally land by themselves through the webhook and the automatic check. To ask now, use **Check PayPal** in the Sell header or on an invoiced card. A paid order also records the buyer's ship-to name and address (`orders.ship_to`).
2. **Pick (`/admin/pick`, phone).** Walk the shelf A to Z and tap each record as it is pulled (`records.picked_at`).
3. **Pack (`/admin/pack`, laptop).** One card per paid order, with the ship-to name. Check each record into the mailer, then **Seal box**. That writes the box (`shipments.packed_at`) and gives it a **Box #**, which is the shipment id. Sealed records leave the pick list. **Print packing slips** makes one 4x6 slip per box that has no label yet, in Box # order. Put the slip in the mailer or tape it on, so every box is tagged before it has a label.
4. **Buy labels (PayPal Shipping Center).** Buy them in the Pack page's box order and download the PDFs.
5. **Label intake (`/admin/labels`, laptop).** Drop all the PDFs, check the amber "check match" rows, then **Save tracking & print**. Details are under Labels below.
6. **Drop off (`/admin/ship`).** After the post office run, **Mark dropped off**.
7. **Finish (Ship, Orders).** On each order card: Push to PayPal for a label bought elsewhere, Sync from PayPal for the fee, then the after-sale list and **Mark done**. For Reddit buyers the card offers **Copy trade confirmation** and **Copy buyer nudge**.

**There is no "trade confirmed" flag.** The Reddit confirmation is a comment on the sale thread, which the admin cannot see, so `afterSaleChecklist()` in `lib/admin/after-sale.ts` gives that item the state `manual` until the order is marked done (`orders.completed_at`), and then shows it as done on the seller's word. `invoices.reddit_thread_url` is an optional per-sale thread address (blank means the saved sale post), not proof that a confirmation was posted. Do not build a "needs confirmation" count or filter on either field without asking the owner.

Keep the boxes on the table in Box # order. The labels print in that order.

Printing:

- The printer is a 4x6 direct-thermal label printer (Westinghouse WHTP203e), installed as a normal printer.
- Set the Shipping Center label format to **4x6** so each label downloads as a single 4x6 page.
- Slips and labels print at **100% / Actual size** with 4x6 selected as the paper size. If the browser insists on Letter, open the PDF in Preview or Acrobat and print from there.
- Letter-size label PDFs still work. The Labels page detects them. By default it crops each label onto its own 4x6 page; the other choice stacks two per sheet for half-sheet label stock, printed on Letter at 100%.
- One format per batch. A batch that mixes 4x6 and Letter PDFs is refused.
- Pack also prints a manifest (a 4x6 checklist of every box still open) and an order sheet (Letter or 4x6) of every paid order not yet dropped off.

## Labels

- **PDF intake.** Each PDF is read in the browser with pdf.js (`app/admin/_labels/pdf-text.ts`) for its tracking number and recipient. The files never leave the machine. The reader uses a stream reader because Safari cannot iterate the stream that pdf.js's own helper uses.
- **Matching** (`lib/admin/label-intake.ts`). A label is matched to a box awaiting a label, whether sealed on Pack or made on the order card. `matchParcel` scores the full ship-to name, the ZIP, the surname, and the Reddit handle. A match that is not clear-cut shows as "check match".
- **Save tracking & print** writes each tracking number onto its box (the box becomes `shipped`, mode `paypal`, and its records mirror the number) and opens one PDF with the labels in Box # order.
- A label with no text layer needs its number typed and its box picked in its row.
- **Typed tracking.** A label with no PDF at all goes in through "No PDF? Type the tracking number" under the buttons: pick the box, type the number, choose "PayPal label" or "Bought elsewhere", **Save tracking**. Nothing is printed.
- **2-up** (`lib/admin/labels-2up.ts`). `detectLayout` reads the page sizes; `combineLabels` builds the one PDF. "Combine & open" builds it without saving anything.
- **Drop-off date** (`lib/admin/drop-off-date.ts`). Mark dropped off stamps today by default. "Dropped off on" sets an earlier day, and the date on a dropped box can be changed later on the Drop off page or the order card. A day cannot be in the future. An earlier day is stored at local noon.
- Rules with tests: `lib/admin/pack-list.ts`, `label-intake.ts`, `packing-slips.ts`, `labels-2up.ts`. Writes: `lib/admin/shipments-db.ts`. Schema: `supabase/migrations/20260915_ship_day.sql`.

## Shipping states

A box is a `shipments` row ("parcel" in older code).

| Field | Meaning |
|---|---|
| `packed_at` | Sealed on Pack. Its records leave the pick list |
| `tracking_code`, `status` | A tracking number makes the box `shipped`; clearing it makes it `draft` again |
| `mode` | `paypal` (label bought in PayPal), `manual` (bought elsewhere, can be pushed), `hand` (handed over) |
| `sent_at` | The box physically left: dropped off, or handed over |
| `delivered_at`, `tracking_status`, `tracking_detail` | What the carrier says, from the delivery check |

- **What marks an order's boxes done:** every record is in a box and no box is waiting on a label (`groupOrders` sets `done` in `lib/admin/fulfillment.ts`). This takes the order off the pick and pack lists and makes its records ready for Discogs removal.
- **What marks a box as having left:** `sent_at` only. Labels are bought and tracking is saved before the boxes are taped, so a tracked box can sit in the house for days. Anything that asks "has it gone" must use `sent_at` (`orderGone`, `awaitingDropOff`).
- An order card moves through: ship, after the sale, done, archived (`orderPhase`). It archives 21 days after its last box update.

## Delivery tracking and review requests

- `/api/delivery-check` is a Vercel cron, daily at 02:00 UTC, which is 7:00 pm in the shop's time zone all year (`SHOP_TZ` is `America/Phoenix` in `lib/delivery.ts`, which has no daylight saving), after the day's deliveries. It asks Shippo where each box dropped off in the last 30 days is, and writes the carrier's answer on the shipments row (`delivered_at`, `tracking_status`, `tracking_detail`). Boxes handed over are skipped.
- The order card shows a **Delivered** step and a chip on each box.
- The daily review job (`/api/review-requests`, 17:00 UTC) emails email buyers a private review link. **Timing rule** (`reviewDueAt` in `lib/review.ts`): 3 days after the last box was delivered or handed over; when tracking never says delivered, 10 days after drop-off; whichever comes first.
- **A box that is not arriving holds the ask.** While tracking says a mailed box is `RETURNED` (coming back to the shop) or `FAILURE` (lost, damaged, undeliverable) and it has no `delivered_at`, the sale is not asked: `boxNotArriving` in `lib/admin/combined.ts` sets `notArriving` on the sale and `reviewDueAt` answers null. One such box holds a whole combined sale. The order card's review step reads "on hold: a box hasn't reached the buyer" (for Reddit buyers too, instead of "copy a review DM"), and the Reviews row says the same; Copy link and Copy review DM still work there, because that is the seller's call. The hold ends by itself when tracking says delivered. For a box that came back, delete it on the order card and pack the record again: the new box has its own drop-off day, and the ask counts from it.
- **Windows:** nothing is sent until every box of the sale has left. Sales whose last box left more than 30 days ago are skipped. A sale that already has an invite is never asked again. The Reviews page lists buyers to ask for 60 days.
- For a sale with no buyer email (Reddit), the admin account gets an email when the last box lands, because the review DM is theirs to send (`lib/delivery-db.ts`). Copy review DM is on the Reviews page and the order card.
- The invite row is written before the email, and removed if the send fails, so a buyer is never asked twice.
- A review arrives through `/api/review` as pending and goes public only when published on Reviews.
- **Dry-run switch:** `?dry=1` on the delivery check asks Shippo and reports without writing or emailing. On the review job it lists who would be emailed.
- The review job also deletes shopper tracking older than a year. See `docs/reddit-and-analytics.md`.

Setup, once:

1. Make a Shippo account.
2. Copy the **live** API token (Settings, API).
3. Add it to the Vercel environment as `SHIPPO_API_KEY` and mark it Sensitive.

Until the key is set the job does nothing. Shippo bills about 2 cents per tracked number for labels not bought through it.

Schema: `supabase/migrations/20261127_shipment_delivery.sql`. Rules with tests: `lib/delivery.ts`, `lib/review.ts` (`reviewDueAt`), `lib/admin/combined.ts` (`boxNotArriving`).

## Hand-delivered sales

- **Handed over in person** on a Pack card closes a local sale with no label. Loose records go into a new box and every box waiting on a label is marked `mode: hand`, carrier "In person", with `sent_at` set to now (`handOverOrder`).
- A handed-over box counts as gone and as arrived at the hand-over time. It needs no label and nothing is pushed to PayPal.
- The review email wording changes when nothing was mailed. A refund keeps handed-over records sold.
- **Undo hand-over** on the order card puts the order back on the packing table (`handOverUndoPlan`).

## Shipping pause (away notice)

- Set on Settings: first day away, last day away, the day orders ship, and an optional note. Stored as JSON text in `settings.shipping_pause`; empty means no pause (`lib/shipping-pause.ts`, `supabase/migrations/20261106_shipping_pause.sql`).
- While active the shop shows a banner, the request dialog repeats it, the buyer confirmation email carries it, and thank-you notes name the ship day.
- Dates are judged in the shop's time zone. The notice shows from the moment it is saved and switches itself off the day after the last day away.

## Weekend bundle deal

- 10% off an order of 4 or more records, during a window of days set on Settings (first day, last day). Stored as JSON text in `settings.bundle_deal`; empty means off (`lib/bundle-deal.ts`, `supabase/migrations/20261212_bundle_deal.sql`).
- Only records count toward the 4 and only records are discounted; Top Shelf records are records like any other. Posters and equipment neither count nor get it. Listed prices never change: the deal is one amount off the order.
- Days are judged in Phoenix time. The deal runs from the start of the first day to the end of the last day, and a request that arrives by then keeps it even if the invoice goes out later.
- While it is on and reached, the buy sheet shows the deal line ("Bundle deal: 10% off 4+ records, -$X") and the bundle bar puts ", -$X bundle deal" in its sum; both show the lower total. While the bundle is short of it they name the threshold instead, as a total and never as a count of records left to add: "10% off 4 or more records" in the bar (`bundleDealNudge()`), "10% off when you bundle 4 or more records" in the sheet (`bundleDealHint()`), where it stands alone under a total it has not changed. The Reddit DM and both request emails carry the deal line between Shipping and Total; the mail fallback, which has no Shipping line, carries it before Total. `lib/order-parse.ts` skips that line like the totals.
- `validate_order_request` works the deal out again from the setting and saves it as `order_requests.bundle_deal`, with `total = subtotal - bundle_deal + shipping`. The rule is in two places (the SQL and `bundleDealFor()`); change both.
- The request's hold (`holdForRequest`) opens the order with the deal as its credit and the note "Weekend bundle deal: 10% off 4 or more records", worked out on the records that request actually holds. If another buyer has one of the four, the order holds fewer than 4 and gets no credit. The credit stays editable in Adjust until invoiced; the invoice carries it like any credit.
- The admin's own totals (sale desk, Catalog picks, invoice route) never apply the deal by themselves; they see it only as the order's credit.

## Decisions

- **One order per sale, read from the order.** Before the orders table, two sales to one buyer merged and a typo split one.
- **Combined orders are linked.** An order carries one PayPal invoice id and the PayPal sync finds the order by it, so two invoices cannot live on one order.
- **A deal never edits the list price.** The original price stays intact for the shop and the price run.
- **Refunds decide per record.** A refund after shipping is usually a lost or damaged box, so shipped records stay sold.
- **Labels come only from PayPal's Shipping Center.** The site buys no labels.
- **Dropped off is its own state.** Tracking is saved the moment a label is printed, so tracking cannot mean "gone".
- **Delivery status comes from Shippo, once a day.** Shipping Center labels do not register as PayPal trackers.
- **The review ask is timed from delivery,** so records have had time to be played, with a drop-off fallback.
- **No review ask while a box is coming back or has a delivery problem.** The drop-off fallback exists because tracking often never says delivered, but it also fired for a box the carrier had returned, with an email saying the records should have landed. The carrier's word that a box is not arriving outranks the fallback.
- **The ship-to rule is stated wherever payment is described.** The address is chosen on PayPal's page, not on the shop, so the rule is repeated at each step up to it and leads the invoice terms, the last thing read before paying.
- **A payment sells what the invoice lists, not what the order holds.** An order can hold a record the buyer dropped before the invoice went out; selling by order membership marked it sold unpaid.
- **Settlement is claimed, not locked.** One conditional status update decides which caller makes the sale. It needs no database function and no migration.
- **A shop request holds at once, first come first served.** Later buyers can still ask and are told the item is pending.
- **The bundle deal is a saved amount off the request, not a price change.** The buyer sees the deal total before sending, so the saved request has to match it: the trigger works it out from the same setting, and the order starts with it as its credit so a one-click invoice charges what the buyer was shown.
- **A draft invoice keeps its hold and is finished, not replaced.** When PayPal fails to send an invoice, the draft still exists there. Releasing the records or invoicing again would leave a stray invoice the seller could later send by mistake, so the same invoice is sent again. "Sent" is what PayPal's send call answered, not whether a link came back: a draft can carry a link the buyer cannot open.

## Open questions

- **Where the ship-to comes from.** The old README said a paid order records the ship-to "from the invoice" on Check PayPal. `mirrorInvoice` does write `ship_to` when the invoice JSON has a shipping block (`shipToFromInvoice`). But comments in `lib/paypal.ts` and `app/api/paypal-tracking/route.ts` say the invoice JSON never carries the address and that it comes from Transaction Search hours later. The code handles both; which one happens in practice is not settled here.
- **"Save tracking only".** A button that saves PDF-read tracking without opening the print PDF has been discussed. It is not in the code. The typed-tracking row covers a label with no PDF.
- **Letter-size labels.** The old README said Letter labels are stacked two per sheet. The code now crops them onto 4x6 pages by default and keeps two per sheet as a choice.
- **Split "SHIP TO" lines.** `recipientCandidates` looks for "SHIP TO" on one line. A label whose text puts "SHIP" and "TO" on separate lines falls through to the fallback pass and can show "check match". No test covers that layout.
- **Review timing text.** The Reviews page says email buyers get their link "10 days after drop-off". `reviewDueAt` sends at 3 days after delivery or 10 days after drop-off, whichever is first.
- **Two links on a combined sale.** `submit_shop_review` checks only its own order. If two orders each had a review link before they were combined, the second link still accepts a review.
- **Refund route.** The plan (`refundPlan`) has unit tests. The route branch that applies it (`closeRefunded`) has none.
- A comment at the top of `app/api/delivery-check/route.ts` gives the run time in Pacific time. The code's shop time zone is `America/Phoenix`, where 02:00 UTC is 7:00 pm all year. The comment looks stale; the schedule itself is unaffected.
