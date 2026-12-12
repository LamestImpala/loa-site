# Email

How buyers reach the shop by form and by mail: the request form, inbound mail, replies, the junk filter, the thank-you email, and provider setup.

Last checked against the code: 2026-12-12 (main at PR #243)

Orders and holds are in `docs/orders-and-shipping.md`. The Sell screen is in `docs/admin.md`. In this doc "the orders mailbox" is the shop's orders address (`ORDERS_ADDRESS` in `lib/email.ts`) and "the admin account" is the owner's sign-in address.

## The request form

Buyers without a Reddit account order by email. The shop's **Request to buy** sheet (`app/(shop)/records/shop-ui.tsx`) has two tabs:

- **Email** (the default): name, email, optional note.
- **Reddit DM**: a pre-filled message the buyer sends themselves.

Both save an `order_requests` row with a ref code (`CR-` plus four characters) through `POST /api/order-request`. The saved request then holds what it asks for (see Holds in `docs/orders-and-shipping.md`), and the cached shop pages are dropped so the next visitor sees the hold.

The email path also sends two emails after the response, both from the orders mailbox: a notification to the admin account (Reply-To the buyer) and a confirmation to the buyer (Reply-To the orders mailbox). A Reddit request sends none. Without `RESEND_API_KEY` requests still save and only the emails are skipped.

### Validation

- `parseOrderRequestBody` in `lib/order-request.ts` is a strict shape check: at least one and at most 40 record ids, a well-formed email on the email channel, and trimmed, length-capped name and note. A filled honeypot field is answered as if it worked and nothing is saved.
- The route is the only public way a request is saved. The public key cannot insert into `order_requests`; the route writes with the service role after its checks.
- The trigger `validate_order_request` then keeps only listed, unsold ids, recomputes the item snapshot and totals, cleans the name, handle, email and note, and refuses an email request with no usable address.
- The buyer's confirmation never repeats their note, and greets them by name only when the name is a few plain words (`greetingName`). The form cannot be used to send a stranger's text from the shop's address. The admin notification keeps both.

### Message line format

The itemized lines of a request must keep their shape, because `lib/order-parse.ts` reads them back when a DM is pasted or an email is turned into a sale.

- Where the lines are written: `bundleBreakdown()` in `lib/records.ts` (the bundle DM, the mailto fallback, the sale-desk reply, and through `quoteLines()` in `lib/order-request.ts` the text of both request emails) and `singleRequestMessage()` in `app/(shop)/records/shop-ui.tsx`. The condition segment comes from `itemSpecLine()` in `lib/items.ts`.
- The shapes: `1. Artist — Title — Media: NM / Sleeve: VG+ — $63` for a record, and `1. Artist — Title — Cond: Excellent · 18 × 24 in — $120` for a poster or equipment. The single-item message writes `Artist — Title` on one line and the condition and price on a later one.
- What the parser splits on: the separator `SEP`, defined as `\s*[—–-]{1,2}\s*`. That is an em dash, an en dash or a hyphen, single or doubled, with any whitespace around it, so a buyer who retypes ` — ` as ` - ` or ` -- ` still parses. The shop itself always writes ` — ` (space, em dash, space).
- Four line patterns are tried in order: `FULL_LINE` (needs the literal words `Media:` and `Sleeve:` with a `/` between), `SPEC_LINE` (needs a segment starting `Cond:`), `PRICED_LINE` (artist, title, then `$` and a number) and `BARE_LINE` (artist and title only). A leading `1.` or `1)` is optional.
- Lines the parser skips: those starting `Subtotal`, `Shipping`, `Equipment shipping` or `Total` followed by `:` or `(`, the `Ref:` line (`REF_LINE_RE` in `lib/records.ts`), and any line containing `(Found on`.
- **Changing the message template breaks parsing.** A new separator, different `Media:` / `Sleeve:` / `Cond:` wording, a moved price or renamed totals labels all need a matching change in `lib/order-parse.ts` and a case in `lib/order-parse.test.ts`, in the same pull request.
- This is the one place buyer-facing text keeps a long dash on purpose. Names everywhere else come from `itemName()` in `lib/items.ts`, which joins with ` · `; the comment above it records the exception.

### Rate limiting

Limits exist in two places, and the numbers must be kept in sync:

| Limit | Route (`lib/order-request-db.ts`) | Trigger (`supabase/migrations/20261123_order_request_limits.sql`) |
|---|---|---|
| Per visitor | 5 an hour (`PER_VISITOR_HOUR`) | 5 an hour |
| Per buyer email | 3 a day (`PER_EMAIL_DAY`) | 3 a day |
| Shop-wide backstop | none | 120 an hour |

- A visitor is the caller's IP address, stored only as a keyed hash in `order_requests.ip_hash` (`lib/rate-limit.ts`). The address itself is never stored.
- The route's check reads, then writes, so a parallel burst could slip past it. The trigger enforces the same two limits again under a lock, one insert at a time.
- A failed count in the route reads as "under the limit", so a limit is never the reason a real buyer is turned away. The trigger is the backstop.
- Rules with tests: `lib/rate-limit.ts`, `lib/order-request-db.ts`, `lib/order-request.ts`.

## Inbound mail

1. Mail to the orders mailbox is received by Resend, which posts an `email.received` event (metadata only) to `POST /api/email-inbound`.
2. The route verifies the Svix signature (`lib/resend-webhook.ts`): an HMAC over the id, timestamp and raw body, with a five-minute tolerance. The signature is the only auth, so the writes use the service role.
3. It skips events it has already stored, fetches the body from Resend's receiving API (`fetchReceivedEmail`), and ignores mail from the shop's own sending address (a loop).
4. It looks for a ref code in the subject or body (`findRefCode` in `lib/admin/messages.ts`) and, when one matches a saved request, sets `shop_messages.request_id`.
5. It asks the junk filter, then saves the message in `shop_messages` as `new` or `junk`.
6. Mail that is not junk is forwarded to the admin account's mailbox with Reply-To set to the sender.

Answers: 401 for a bad signature, 502 when the body could not be fetched or saved (Resend retries), 200 for duplicates and events it does not handle.

## How messages appear on Sell

- A message filed against an open request, or carrying its ref code, joins that sale's card as a thread with the replies (`threadFor`).
- Mail that belongs to no open request shows as its own card, one conversation per sender (`looseThreads`). Its buttons are Reply, **Start a sale**, Archive and Junk.
- **Start a sale** puts the message's records in the Adjust drawer: through its saved request when the ref code matched, else by parsing the body like a pasted DM (`lib/order-parse.ts`). Nothing goes on the desk until the admin confirms the matches.
- Bodies are shown as plain text and never rendered as HTML (`bodyText`).
- An email buyer is named plainly, with no `u/` prefix (`lib/admin/buyers.ts`). Their address is pre-filled for the PayPal invoice and kept on the order (`orders.buyer_email`). Because of that, the Reddit-only actions (trade confirmation, buyer nudge, thread URL) stay hidden for them.

## Replies and attachments

- **Reply** on a card, the invoice message, reminders, offers, and **Email buyer** on an order card all send through `POST /api/email-reply` (admin only), as the orders mailbox. The Resend key exists only on the server.
- The route sends, saves an outbound row in `shop_messages` (status `archived`: outbound rows are history, not work), and marks the inbound message `replied`.
- Replies thread: the subject carries the request's ref code so the buyer's answer files back to the same sale, and `In-Reply-To` points at their last message.
- A note about a paid order (`orderId`) is filed against the order and the request it came from; the subject may be left out.
- **Attachments** are photos only, and only files in the public `record-photos` bucket, which Resend fetches by URL. `parseAttachments` in `lib/admin/attachments.ts` refuses anything else, caps the count at 12, removes duplicates and cleans the filenames. Photos uploaded from the reply box go to the same bucket and join the listing unless that is unticked.

## Junk filter

Before a message is saved, `/api/email-inbound` asks `junkReason` in `lib/admin/junk.ts` whether it is junk. Junk is still saved (status `junk`, with the reason in `junk_reason`), but it stays off the Sell cards and is not copied to the admin account's mailbox. The filter is built to miss junk rather than hide a buyer.

Order of checks:

1. **The admin's own call outranks everything** (`shop_sender_rules`, one row per address): `block` is always junk, `allow` never.
2. **Never checked:** mail from anyone the shop has dealt with. That is a buyer on a request or an order, an address the shop has written to, or a message carrying the ref code of a real request. A failed lookup also counts as known, so database trouble lets mail in.
3. **Exempt in code:** senders on a service the orders mailbox has a real account with (`ACCOUNT_SITES`, currently Google).
4. **For strangers:**
   - a subject or sender name claiming a service or a bank (for example Microsoft or American Express) from somewhere else; or a body naming one beside a link that goes to neither the sender's site nor the service's own. For a bank, a link to the bank's own site in mail that did not come from it also counts. Links to the shop and to common buyer sites (`BUYER_SITES`) are not bait.
   - a mailbox, password or account notice that links off the sender's own site
   - mailing-list wording or headers
   - a subject (12 characters or longer) the admin has sent to Junk by hand in the last 90 days
   - the same body sent again by the same sender within a week

On the Sell page:

- **Junk** on a loose email's card moves that sender's mail to Junk, blocks the address, and files later mail with the same subject. It writes on one click, with an Undo.
- The **Junk** tab (`/admin/sell?view=junk`) lists the last 14 days with the reason and a **Not junk** button. Not junk moves all of that sender's listed mail back and allows the address for good. Older junk stays in the table; it just stops being listed.

Schema: `supabase/migrations/20261025_shop_email.sql` and `20261204_shop_message_junk.sql`.

## Thank-you email on payment

`thankBuyer` in `lib/admin/paid-email.ts` sends an email buyer a "got your payment" note once, when PayPal reports the invoice paid. It is called by the PayPal webhook and by the admin's PayPal check, whichever settles the sale first. A note already filed against the order means the buyer has been told. It uses the request's subject and thread, names the ship day during an away notice, and is saved as an outbound message on the order. Reddit buyers have no address; their Sell card offers a message to copy. It never throws: a note that did not go shows on the Sell page as a button.

## Provider setup, once

1. Resend, Domains: add the shop domain. Add the DKIM and SPF records it shows in Vercel, Domains, DNS Records. Enable **Receiving** (one MX record on the bare domain) and verify.
2. Resend, Webhooks: add `https://curiouserrecords.com/api/email-inbound` for the `email.received` event and copy the signing secret.
3. Vercel environment: `RESEND_API_KEY` (full access, because the receiving API reads bodies), `RESEND_FROM` (the display name and the orders mailbox in `Name <address>` form), `RESEND_WEBHOOK_SECRET`. The inbound route also needs `SUPABASE_SERVICE_ROLE_KEY`. Without `RESEND_FROM` mail goes from Resend's shared test sender, which can only reach the account owner.
4. To answer from Gmail as the orders mailbox: Settings, Accounts, **Send mail as**, with SMTP host `smtp.resend.com`, port 465 (SSL), username `resend`, and a sending-only Resend API key as the password. Gmail's confirmation code arrives as a message on the Sell page.

## How to test safely

- Run `npm test`. The rules have tests: `lib/order-request.test.ts`, `lib/order-request-db.test.ts`, `lib/order-request-hold.test.ts`, `lib/rate-limit.test.ts`, `lib/resend-webhook.test.ts`, `lib/order-parse.test.ts`, and in `lib/admin/`: `messages.test.ts`, `junk.test.ts`, `buyers.test.ts`, `attachments.test.ts`. `lib/email.ts` (the sender) has none.
- **Never send from local.** With a Resend key in the local environment, Reply, Send invoice, Send reminder and Send thank-you send real email to real buyers, and every local write is a production write.
- Do not submit the public request form locally: it saves a real request, places a real hold, and can email the admin account and the address typed in.
- Do not click Junk or Not junk locally: each changes real mail and a real sender rule.
- For a new junk rule, add a case to `lib/admin/junk.test.ts` with a made-up message. Keep real buyer mail and real addresses out of fixtures: this repository is public.

## Decisions

- **Both channels save through one route,** so every request passes the same checks and limits.
- **Junk is saved, never deleted,** and the admin's call on a sender always wins.
- **Known senders are never filtered.** Hiding a buyer costs more than letting spam through.
- **The confirmation email carries no buyer-typed text** beyond a plain name, so the form cannot relay messages.
- **Attachments are fetched by URL from the shop's own bucket,** so nothing large passes through the site and no arbitrary file can be sent.
- **Email failures never lose a request.** `lib/email.ts` does not throw; the request and its hold are saved before any email is tried.

## Open questions

- **"The only way a request is saved."** The old README said the route is the only way. The code also lets the signed-in admin insert a request when a pasted DM is confirmed (`saveParsedRequest` in `app/admin/_sell/paste-dm.tsx`, allowed by the admin insert policy in `20261123_order_request_limits.sql`). That row has no `ip_hash`, so only the shop-wide cap applies to it.
- **Stale wording in code.** Comments in `app/api/order-request/route.ts`, `app/api/email-inbound/route.ts` and `lib/order-request.ts` still say "Inbox" for what is now the Sell page. The links they build (`ADMIN_REQUESTS_URL`, the `#messages` anchor) still land on Sell.
