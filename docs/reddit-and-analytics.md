# Reddit posts and visit analytics

How the admin builds Reddit sale posts, how a post holds its prices, and how shop visits are recorded, attributed to posts and kept free of the shop's own browsing.

Last checked against the code: 2027-01-01 (full-list price hold and short links)

## What the generator does

The app never posts to Reddit. `/admin/reddit` (`app/admin/reddit/page.tsx`, which renders `app/admin/_reddit/reddit-page.tsx`) copies markdown to the clipboard and the owner pastes it. The text comes from pure functions in `lib/admin/reddit.ts`, tested in `lib/admin/reddit.test.ts`.

| Body | Function | What it is |
|---|---|---|
| Weekly post | `redditWeeklyMarkdown` | A hand-picked set of records. Holds their prices. |
| Full-list post | `redditMarkdown` | Every offerable record in one table. Holds all of their prices. |
| Update | `redditUpdateMarkdown` | Body-only refresh of a posted set, sold rows struck through. No title line, because a Reddit title cannot be edited. |
| Retire | `redditStaleMarkdown` | The old table under a banner that points to the newest post. Copying it stamps `retired_at`. |

- **Picking:** "Pick 20: clicks, drops + scarce" calls `pickWeekly()`, which fills 20 slots in this order:
  1. **Back by clicks**, up to 5 (`WEEKLY_CARRY_COUNT`): records a recent post listed that at least 4 Reddit visitors opened (`CARRY_MIN_VISITORS`), or that anyone put in a bundle or asked to buy. Most opened first. A record listed by both recent posts sits this pick out.
  2. **Found on the shop**, up to 3 (`WEEKLY_FOUND_COUNT`): records no recent post listed that at least 2 visitors opened (`FOUND_MIN_VISITORS`), or that anyone put in a bundle or asked to buy. A bundle add or an ask ranks above looks.
  3. Up to 10 records with the largest recent price drops (`prev_price` above `price`, `updated_at` within 14 days).
  4. The rest by Discogs want / have ratio from the latest market snapshot, fewer copies for sale breaking ties. Other records in the last posted set are used only after fresh ones run out.
- **Where the clicks come from:** `recentInterest()` in `lib/admin/reddit-report.ts` adds up the per-post report (below) over the two newest posts that brought at least one visitor (`INTEREST_POSTS`). `interestPicks()` applies steps 1 and 2. With no visit data, or before the visits have loaded, the pick is steps 3 and 4 alone, and the page says so.
- Only offerable records are picked, so a sold, held or Top Shelf record never comes back however many people opened it. Picks can be changed with the Catalog's "Sel" column and live in page state until a post is copied.
- **Archive:** every copy of a full, weekly or update body inserts a `reddit_posts` row: `kind` (`full`, `weekly`, `update`), `parent_id` (updates hang off their post), `title`, `body` (the exact markdown), `record_ids`, `reddit_url` (pasted in after posting), `retired_at`, `hold_until`, `tag`, `created_at`. The clipboard write happens before the save, because Safari drops the clipboard permission when the click has to wait on a network call.
- **Settings rows:** `settings.reddit_post_records` holds the ids and time of the last weekly copy (used by "Copy post update" and by the picker). `settings.reddit_post_url` is the active post's URL, kept in step when the URL is saved on the newest archived post.

## Post format as built

### Weekly post

1. **Title line.** The first line is the title to paste into Reddit's title field: `[For Sale] <headliners> and N more from a <count>-record collection sale. PayPal G&S, free shipping on <FREE_SHIPPING_MIN>+`. Headliners are up to three picks, one per artist, written `Artist - Title (Series)`. The first two (`TITLE_CLICK_NAMES`) are the picks Reddit visitors opened most over the recent posts (`recentInterest()`), want count settling ties. The rest go by Discogs want count, starting with picks those posts did not list. With no click data all three go by want count. A compilation credited to "Various" never takes a spot. With no headliner the title starts `[For Sale] Weekly picks`. `<count>` is everything for sale on the shop (`forSaleOnShop`), Top Shelf included. When the post carries the bundle deal (below), the title ends `, 10% off 4+ thru 12/13` (or `12/19 to 12/20`, or `on 12/19`, for a deal that starts later). The tail is counted in the 300-character limit.
2. **Lead line** (how many picks are below, how many more are on the site, the shop link), then the **bundle deal line** when the post carries the deal, then the **hold line** when the post holds prices. All sit above the table.
   - **Bundle deal:** `dealForPost()` puts the deal in a post when the deal set on the Settings page (`settings.bundle_deal`, see `lib/bundle-deal.ts`) is on the day the post is copied, or starts on or before the last day of the post's price hold. Days are Phoenix days. With no deal, the post is unchanged. The line reads `**Bundle deal:** take 10% off when you buy 4 or more records, through Sunday, December 13. Your total on my site shows it, and it comes off your PayPal invoice.` The Reddit page loads the deal when it opens and notes under the copy buttons when a post will carry it.
3. **Table:** `| Artist | Title | Price | Grade (M/S) | Color | Pressing |`. Every cell has pipes escaped and whitespace collapsed.
4. **Footer:** Storage and Photos lines, then Location, Payment and Shipping from `SELLER_INFO` (`lib/records.ts`), then How to buy and Offers.

| Column | Content |
|---|---|
| Artist | The name as a collector would write it: Discogs numbering such as `(19)` and a leading `Various,` are removed. Rows sort by the shown name, then title. |
| Title | A link to the record's own shop page. It is the row's only link. Square brackets are escaped. A record hidden since posting gets plain text. |
| Price | `$<price>`, the current list price. An old price is never shown. |
| Grade (M/S) | Media grade, slash, sleeve grade. |
| Color | Discogs' wording per disc from `disc_formats`, joined with ` / `; the owner's `disc_colors` wins. `Black` when the release was fetched and names no colour. Blank when not fetched yet. |
| Pressing | Label and catalog number as plain text, then the year. "Not On Label" becomes the catalog number, `Self-released` or `No label`. |

### Full-list, update and retire bodies

- **Full-list:** title `[For Sale] N vinyl records from a collection sale, audiophile pressings (<three biggest series>), PayPal G&S`. Table `| Artist | Title | Price | Pressing | Media | Sleeve | Notes |` with the whole pressing line. The hold line sits above it. The title cell links to the record's shop page through a short link (below).
- **Update:** opens with `**Weekly update:** X of Y still available` (`**Update:**` for a full-list post) and the shop link, and keeps the table shape of its post. A sold row has its artist and title struck through and `**SOLD**` in place of the price. It repeats the bundle deal line while the deal is still on. Once it is over, a post whose archived body carried the deal gets `**The bundle deal has ended.** Free shipping on 3 or more records still applies.` instead.
- **Retire:** uses the table shape of the post it replaces (seven columns for a full-list post, the weekly columns otherwise) and says the prices are no longer held when the post had a hold.

### Where links point, and the campaign tag

- In a weekly post every link goes to the shop (a test checks that none points at Discogs). Record titles link to `https://curiouserrecords.com/r/<id>-<slug>`; the other links go to the shop home page.
- **Full-list rows use a short link,** `https://curiouserrecords.com/r/<id>?r=<tag>`, in the update and retire bodies too. `lib/track.ts` reads an `r` that has the shape of a tag as Reddit plus that campaign. The bare-id page is served without a redirect (`docs/shop.md`), because a redirect would drop the tag. A post with no tag gets `/r/<id>?utm_source=reddit`.
- Every other shop link carries `utm_source=reddit`. When the post has a tag it also carries `utm_campaign=<tag>`.
- `newPostTag()` builds the tag when a full or weekly post is copied: the local month and day plus four random characters, for example `1206-k3f9`. It is stored in `reddit_posts.tag` (unique, `^[a-z0-9-]{1,40}$`, migration `20261206_reddit_post_tags.sql`).
- An update or retire body reuses its post's tag in the links. The update's own archive row has no tag. Posts copied before tags existed have none, and their links carry only `utm_source`.

### Wording rules enforced by tests

- No long dashes in any body, and the Storage and Photos lines appear in every body. Full-list, weekly and update bodies never mention Top Shelf.
- A weekly post never says "price drop" and never shows a struck-through old price, even when its picks include recent drops.
- A weekly post has no `discogs.com` link, and every link has `utm_source=reddit`.
- Every shop link carries the post's tag; a post with no tag has no `utm_campaign`.

### What is left out, and length limits

- **Left out:** `offerable()` decides what a post may list: `kind` is `record` (no posters or equipment), listed, not sold, not held for a buyer or on a live invoice, and not Top Shelf. "Copy weekly post" drops picks that stopped being offerable and says how many.
- **Title limit:** `REDDIT_TITLE_LIMIT` is 300 characters. The title drops headliners one at a time until it fits.
- **Body limit:** `REDDIT_BODY_LIMIT` is 40,000 characters. The page shows the full list's record count and size before copying, and refuses to copy or save one that is too long, so no hold starts. A weekly or update body that is too long is copied with an error. Nothing is trimmed; the list has to be shortened by hand.

## Price hold

- **How:** copying a weekly or full-list post saves `hold_until` on its `reddit_posts` row (migration `20261118_reddit_post_price_hold.sql`). The hold covers the row's `record_ids`. There is no per-record column.
- **How long:** `PRICE_HOLD_DAYS` is 7. `holdEnd()` returns 23:59:59 seven days after the copy, in the local time of the browser that copied it. The post names that date and says prices may change after it.
- **Active when** `hold_until` is in the future and `retired_at` is null (`postHoldActive`). When two posts hold the same record the later date wins (`heldPrices`).
- **It ends** on its date, when the retire body is copied, when "Release price hold" is confirmed (sets `hold_until` to now), or when a newer copy replaces earlier copies of the same kind that never had a URL saved. The notice after copying a full list also has a "Release hold" button, for a copy made by mistake.
- **If the archive insert fails** there is no hold, and the page says so.

Who respects it:

| Writer | Behaviour |
|---|---|
| Daily price run | Reads posts with `hold_until` ahead, builds the held ids with `postHeldIds()` and skips them: no raise, no climb step, nothing queued. The market snapshot is still saved. See `docs/pricing-and-discogs.md`. |
| Pricing page | `approvalBlock()` refuses to approve a proposal on a held record. Rejecting still works. |
| Catalog price field | `savePrice` refuses a different price and points to the Reddit page. |

What is exempt:

- Update rows carry no hold of their own, and every record outside a holding post can be repriced freely.
- A price agreed for one sale (`negotiated_price`) is a separate column and is not blocked.
- Nothing in the database enforces the hold. SQL, or a new code path that writes `records.price`, has to check `reddit_posts` itself.

## Visit tracking

`/api/track` saves each shop page load (`shop_visits`) and each click (`record_events`).

**In the browser** (`app/(shop)/records/shop-ui.tsx`, `app/(shop)/visit-tracker.tsx`):

- The session is a random UUID kept in `localStorage` as `cr_session_id`. There is no account and no tracking cookie.
- A page load sends `{ event: "visit", session_id, path, record_id, referrer_host, campaign }`. `path` is stored under the `/records` namespace on every host. Each path is sent once per page load. Review pages are not tracked, and the tracker is mounted by the shop layout only.
- Only the landing page of a page load carries `referrer_host` and `campaign`. `landingReferrer()` stores a tagged link's site (`TAGGED_SOURCES` in `lib/track.ts`: `reddit`, `instagram`, `threads`, and `ig`, which Instagram adds by itself), because the apps and many browsers send no referrer, otherwise the referring host unless it is the shop itself. `landingCampaign()` reads `utm_campaign` only beside `utm_source=reddit`, or the short `r=<tag>`, so other people's campaign names are never stored.
- The Instagram and Threads profiles use the plain `https://curiouserrecords.com`, because both apps show the whole address. Instagram's own `ig` tag or the referrer names the source. Use `?utm_source=instagram` or `?utm_source=threads` where the address is not shown, such as a Story link sticker with its own text.
- A click sends `{ record_id, event, session_id }` where `event` is `photo_open`, `discogs_click`, `bundle_add` or `buy_request`. Repeats within a page load are suppressed, except `buy_request`. Hits go by `navigator.sendBeacon`, with a `fetch` keepalive fallback.

**On the server** (`app/api/track/route.ts`, `lib/track.ts`, `lib/track-db.ts`):

- `parseTrackBody()` checks the shape. Anything else is answered 400 and never reaches the database. A well-formed hit is always answered 204, saved or not, and the save runs after the response.
- One visitor may log 120 hits per 10 minutes, clicks and page loads together (`TRACK_PER_VISITOR`). Hits past that are dropped silently.
- The route writes with the service role. The public key cannot insert into either table (migration `20261124_tracking_writes.sql`), and only the admin can read them.
- A database backstop drops rows past a shop-wide total of 2,000 page loads and 1,000 clicks per trailing hour, and sets `created_at` itself.
- A visit that lands through a tagged link stores the tag in `shop_visits.campaign`.

**Privacy measures in the code:**

- Tracking rows hold no IP address and no visitor hash. The referrer is stored as a host name, never a full URL.
- The rate limiter keys on an HMAC-SHA256 of the caller's address bucket (a whole IPv4 address, or the /64 of an IPv6 one) made with a server-side secret. It is kept only in `rate_hits`, which is server-only and deletes finished windows (`lib/rate-limit.ts`).

**Expiry:** `expireTracking()` deletes clicks and page loads older than 365 days (`TRACK_KEEP_DAYS`). It runs first inside the daily job `/api/review-requests` (`0 17 * * *` UTC in `vercel.json`), independent of that job's other work. `?dry=1` only counts.

**Admin reads:** the admin loads the last 60 days of both tables. "Interest by day" on Today (`lib/admin/interest.ts`) counts distinct sessions per local day and the top referrer. The `record_interest` view gives per-record totals. `lib/admin/stats.ts` builds the sales tiles on the same page and reads no tracking data.

## Not counting the shop's own visits

To keep your own visits out, open https://curiouserrecords.com/api/count-me?set=off once in each browser you use, phones included. Private windows are always counted.

- The route (`app/api/count-me/route.ts`) sets the cookie `cr_no_track=1` for 400 days, `Path=/`, `SameSite=Lax`, readable by scripts on purpose. `?set=on` clears it. With no parameter the page only says which state the browser is in. There is no sign-in, because it changes nothing but the caller's own cookie.
- The shop tracker and Vercel Analytics both respect it through `notCounted()` in `lib/no-track.ts`. A hit that still arrives with the cookie is dropped by `/api/track`.
- **Host:** the cookie must be set on the shop's own domain. Opening the admin is not enough: it lives on another domain, and browsers keep each domain's storage apart. A cookie set by the server also outlasts Safari's seven-day limit on storage set by scripts.
- **Older flag:** `localStorage` key `cr_no_track`. The admin still sets it on its own host, which keeps the owner's visits to that host out of Vercel Analytics. `notCounted()` accepts either. The count-me page gives a browser that only has the flag the cookie, and `?set=on` removes the flag.
- The link is shown under the per-post report (`DONT_COUNT_URL`).

## The per-post visitor report

"What each post brought" on `/admin/reddit` (`app/admin/_reddit/post-report.tsx`) counts visitors, records opened, bundle adds and buy requests per post. The logic is `redditReport()` in `lib/admin/reddit-report.ts`, a pure function over the posts and the last 60 days (`REPORT_DAYS`) of visits and clicks.

- **Rows:** one per whole post (`parent_id` null). Updates share their post's tag, so they count for it.
- **Tagged visits** go to the post with that `campaign`. A tag no post has is never matched.
- **Posts from before tags are matched by date:** an untagged Reddit visit (referrer `reddit.com`, a subdomain of it, or the Android app's id) goes to the newest untagged post that was up at the time, at most 30 days old (`DATE_MATCH_DAYS`). Untagged copies of the same kind made within a day of each other count as one post. These rows are starred as a rough count.
- **Credit:** what a session does counts for the post it last landed from, for 7 days after landing (`CREDIT_DAYS`).
- **Columns:** Visitors (distinct sessions that landed), Opened a record (a record page load, a photo opened or a Discogs click), Added to bundle, Asked to buy. A row expands to the records visitors touched: how many opened each one, how many added it to a bundle or asked to buy it, marked when a record was not in the post.
- The same per-record numbers feed the weekly pick and title through `recentInterest()` (see "What the generator does").
- A copy nobody came from is hidden, except the newest post and any with a saved URL, so a zero there is a real zero. Reddit visitors that match no post are reported as one extra number.
- Someone who messages on Reddit without opening the shop is not counted.

## Vercel Analytics components

- `app/analytics.tsx` wraps `<Analytics>` from `@vercel/analytics/next` with a `beforeSend` hook. It drops the event when `notCounted()` is true. Otherwise it rewrites the URL with `shopNamespacedUrl()` (`lib/hosts.ts`), so shop pages report under `/records/...` and can be told apart from the other site in the same Vercel project.
- It is mounted in `app/layout.tsx` and `app/global-not-found.tsx`, next to `<SpeedInsights />` from `@vercel/speed-insights/next`, which has no filter.
- Vercel Analytics is separate from `shop_visits` and `record_events`. The per-post report and "Interest by day" use only the shop's own tables.

## How to test without creating real rows

Local development uses the production database, so prefer tests to clicks.

- **Run the unit tests** (`npm test`). Post text, picks and holds: `lib/admin/reddit.test.ts`. Report and recent clicks: `lib/admin/reddit-report.test.ts`. Hit shapes and landing tags: `lib/track.test.ts`. Saving, limits and expiry against a fake client: `lib/track-db.test.ts`. Opt-out: `lib/no-track.test.ts`. Run-side hold: `scripts/price-run.test.mjs`.
- **Generators are pure.** Build records with `rec()` from `lib/admin/fixtures.ts` and pass a fixed `now`, `timeZone` and `random`.
- **`/api/track` locally:** the save needs `SUPABASE_SERVICE_ROLE_KEY`. Without it the route still answers 204 and nothing is saved. With it, local browsing writes real rows, so first open `/api/count-me?set=off` on the local shop host (the cookie is per host). A malformed body is answered 400 before any database call.
- **Do not click on `/admin/reddit` locally.** "Copy weekly post" and "Copy full catalog table" insert an archive row and start a real price hold; the weekly one also overwrites `settings.reddit_post_records`. The other copy buttons, the URL boxes and "Release price hold" write too. Loading the page and reading the report only reads.
- **Expiry:** `?dry=1` counts without deleting, but it is still a production job route. Ask the owner first.
- There are no tests under `app/`, so the admin page's write path (archive, hold, release) is covered only through the pure functions it calls.

## Decisions

- **Links carry their own source and campaign** because the Reddit app and many browsers send no referrer. A campaign is read only beside the Reddit source tag, because the per-post report counts every visit with a campaign as a Reddit one.
- **The tag is made in the browser before the save**, since it has to be in the links before the row exists. It cannot be the row id.
- **The opt-out is a server-set cookie on the shop host**, because a flag set on the admin's host can never be read by the shop.
- **Tracking never shows a shopper an error.** Limits drop hits silently and the route answers 204. The route is the only writer, and the visitor hash lives in a separate counter table that cleans itself.
- **The hold is stored on the post, not on each record**, so retiring or releasing one post frees all its prices at once.
- **Full-list rows use short links** because a link with the full address and both tags on every row brought about 185 records to the edge of Reddit's length limit.
- **An oversized full list is refused before it is saved,** since its hold would freeze every price for a post that cannot go up.
- **Old posts are retired with a pointer, not removed**, and the archive keeps every copied body.
- **The bundle deal is a term of sale in the post, not a price drop.** Listed prices in the table never change for it, and the line never mentions old prices or cuts. A deal title always carries its dates, because a Reddit title cannot be edited.
- **A weekly post shows only the current price** and its rows link only to the shop; the shop page carries the Discogs link.
- **Clicks steer the pick and the title** because Discogs want count measures collectors everywhere, while clicks measure what this subreddit's readers open. Want count still fills every slot clicks do not.
- **Clicks are read from two posts, not one,** so a post copied this morning, with few visitors yet, does not hide what the post before it showed.
- **A record listed by both of those posts rests for one pick.** Every weekly copy holds its prices for a week, so a record that came back every week could never be repriced.
- **Records found by browsing need fewer looks than posted ones** (2 against 4) and get fewer slots (3 against 5): a row in a post is seen by every reader, a record on the shop only by those who browse to it.
- **One title name is kept for a record recent posts did not list,** so the title does not only repeat what was already clicked and new stock gets tested.

## Open questions

1. **Base tables are not in the migrations folder.** `reddit_posts`, `settings`, `record_events` and the `record_interest` view have no create statement under `supabase/migrations/`; only later changes are there. Column lists here come from the types in `lib/supabase.ts`. Constraints and policies on those tables cannot be confirmed from the repo.
2. **Speed Insights and the opt-out.** The opt-out covers the shop tracker and Vercel Analytics. `<SpeedInsights />` is mounted with no filter, so an opted-out browser still reports to it. Nothing records whether that is intended.
3. **Checking the admin write path end to end.** Copying a post, starting a hold and releasing it are untested in code and cannot be clicked locally without changing production. How that path should be verified after a change is not settled.
4. **The click thresholds are first guesses.** `CARRY_MIN_VISITORS`, `FOUND_MIN_VISITORS` and the slot counts were set from one post's numbers, matched by date before posts had tags. They have not been checked against a tagged post.
