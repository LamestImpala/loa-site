This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Ship day

The shop (`app/(shop)/records`, admin at `/admin`) sells used LPs claimed on
Reddit and paid by PayPal invoice; every shipping label is bought in PayPal's
Shipping Center. Batch the shipping into one run rather than shipping as
orders trickle in:

| Step | Where | What |
|---|---|---|
| 1. Sweep payments | Inbox (laptop) | "Check PayPal" on each invoiced order. A paid order also records the buyer's ship-to name and address from the invoice (`orders.ship_to`). |
| 2. Pick | `/admin/pick` (phone) | Walk the shelf A→Z, tap each record as it's pulled (`records.picked_at`). |
| 3. Pack | `/admin/pack` (laptop) | One card per paid order, with the ship-to name. Check each record into the mailer, then **Seal box**: that writes the parcel (`shipments.packed_at`) and gives it a **Box #** (the shipment id). Sealed records leave the pick list. **Print packing slips** makes one 4×6 slip per sealed box, in Box # order — put it in (or tape it to) the mailer so every box is tagged before it has a label. |
| 4. Buy labels | PayPal Shipping Center | Buy labels in the pack page's box order and download the PDFs. |
| 5. Label intake | `/admin/labels` (laptop) | Drop all the PDFs. Each is read in the browser (pdf.js) for its tracking number and recipient and matched to a box awaiting a label (sealed here, or a parcel made on the fulfillment card) by the ship-to name; check the amber "check match" rows. **Save tracking & print** writes each tracking number onto its box (the box becomes shipped, its records mirror the number) and opens one PDF with the labels in Box # order. A label with no text layer just needs its number typed and its box picked. A label with no PDF at all (printed straight from PayPal) goes in through **No PDF? Type the tracking number** under the buttons: pick the box, type the number, **Save tracking**. |
| 6. Confirm | Inbox fulfillment cards | Trade confirmations and buyer nudges as before. |

Keep the boxes on the table in Box # order; the labels print in that order.

Printer: a 4×6 direct-thermal label printer (Westinghouse WHTP203e), installed
as a normal printer. Set PayPal's Shipping Center label format to **4×6** so
each label downloads as a single 4×6 page; slips and labels then print at
**100% / Actual size** with 4×6 selected as the paper size (if the browser
insists on Letter, open the PDF in Preview or Acrobat and print from there).
Letter-size label PDFs still work: the labels page detects them and stacks two
per sheet for half-sheet label stock, printed on Letter at 100%. One format
per batch.

PayPal Shipping Center labels never show up in "Sync from PayPal" (they aren't
trackers on the transaction), which is why intake reads the PDFs; a parcel
labelled that way is `mode: paypal`, so no "Push to PayPal" button appears —
PayPal already emails the buyer.

Schema: `supabase/migrations/20260914_orders.sql` and `20260915_ship_day.sql`.
Rules with tests: `lib/admin/pack-list.ts`, `lib/admin/label-intake.ts`,
`lib/admin/packing-slips.ts`, `lib/admin/labels-2up.ts`; writes in
`lib/admin/shipments-db.ts`.

## Email orders

Buyers without a Reddit account order by email. The shop's **Request to buy**
sheet has two tabs: **Email** (default — name, email, optional note) and
**Reddit DM** (the pre-filled message, as before). Both save an
`order_requests` row with a `CR-XXXX` ref code through
`POST /api/order-request`; the email path also emails the admin a
notification and the buyer a confirmation, both from
`orders@curiouserrecords.com`.

That route is the only way a request is saved: the public key can't insert
into `order_requests`. It allows 5 requests an hour per visitor (the IP,
stored only as a keyed hash in `ip_hash`) and 3 a day per buyer email, and
the `validate_order_request` trigger enforces the same two limits again
under a lock (so a parallel burst can't slip past) with a shop-wide cap of
120 an hour behind them. The buyer's confirmation never repeats their note, and greets
them by name only when the name is a few plain words: the form can't be
used to send a stranger's text from the shop's address. Rules with tests:
`lib/rate-limit.ts`, `lib/order-request-db.ts`; schema
`supabase/migrations/20261123_order_request_limits.sql`.

Mail *to* orders@ is received by Resend and delivered to
`POST /api/email-inbound` (Svix-signed webhook), which files it in
`shop_messages` — the **Messages** section of the Inbox — and forwards a copy
to the admin's Gmail with Reply-To set to the sender. From the Inbox, **Reply**
sends as orders@ (`POST /api/email-reply`), and **Load into sale desk** puts
the message's records on the desk (through its saved request when the ref
code matched, else by parsing the body like a pasted DM). An email buyer on
the desk is named plainly (no `u/`), their address is pre-filled for the
PayPal invoice, and it is kept on the order (`orders.buyer_email`), so the
Reddit-only actions (trade confirmation, buyer nudge, thread URL) stay hidden
for them.

**Junk filter.** Before a message is saved, `/api/email-inbound` asks
`lib/admin/junk.ts` whether it is junk. Junk is still saved (status `junk`,
with the reason) but stays off the Sell page's cards and is not copied to
Gmail; the Sell page's **Junk** view lists the last 14 days with a **Not
junk** button. Mail from anyone the shop has dealt with (a buyer on a request
or an order, an address the shop has written to, a message carrying a real
ref code) is never checked. For strangers the checks are: a subject or sender
name claiming a service or a bank (Microsoft, American Express) from somewhere
else, or a body naming one beside a link that goes to neither the sender's
site nor the service's own; a mailbox, password or account notice linking off
the sender's own site; mailing-list wording or headers; a subject the admin
has already sent to Junk by hand in the last 90 days; and the same body sent
again within a week. The admin's own call outranks all of it
(`shop_sender_rules`): **Junk** on an email's card blocks that address and
files later mail with the same subject, **Not junk** allows the address for
good.

Setup, once:

1. Resend → Domains → add `curiouserrecords.com`; add the DKIM/SPF records it
   shows in Vercel → Domains → DNS Records; enable **Receiving** (one MX
   record on the bare domain) and verify.
2. Resend → Webhooks → add `https://curiouserrecords.com/api/email-inbound`
   for the `email.received` event; copy the signing secret.
3. Vercel env: `RESEND_API_KEY` (full access — the receiving API reads
   bodies), `RESEND_FROM="Curiouser Records <orders@curiouserrecords.com>"`,
   `RESEND_WEBHOOK_SECRET`. Without `RESEND_API_KEY` requests still save and
   only the emails are skipped.
4. To answer from Gmail as orders@: Settings → Accounts → **Send mail as**,
   SMTP `smtp.resend.com`, port 465 (SSL), username `resend`, password = a
   sending-only Resend API key. The confirmation code lands in Messages.

Schema: `supabase/migrations/20261025_shop_email.sql` and
`20261204_shop_message_junk.sql`. Rules with tests: `lib/order-request.ts`,
`lib/resend-webhook.ts`, `lib/admin/messages.ts`, `lib/admin/junk.ts`,
`lib/admin/buyers.ts`; mail in `lib/email.ts`.

## Delivery tracking

`/api/delivery-check` (Vercel cron, daily at 02:00 UTC — 6 pm Pacific in
winter, 7 pm in summer, after the day's deliveries) asks Shippo where each
box dropped off in the last 30 days is, and writes the carrier's answer on
the shipments row (`delivered_at`, `tracking_status`, `tracking_detail`).
The order card shows a **Delivered** step and a chip on each box. The daily
review job (`/api/review-requests`) then emails email buyers 3 days after
the last box was delivered (or handed over); when tracking never says
delivered it still goes 10 days after drop-off. For a sale with no buyer
email (Reddit), the admin gets an email when the last box lands, since the
review DM is theirs to send.

Setup, once: make a Shippo account, copy the **live** API token (Settings →
API), and add it to Vercel env as `SHIPPO_API_KEY` (mark it Sensitive).
Until it is set the job does nothing. Shippo bills about 2¢ per tracked
number for labels not bought through it. `?dry=1` asks Shippo and reports
without writing or emailing.

Schema: `supabase/migrations/20261127_shipment_delivery.sql`. Rules with
tests: `lib/delivery.ts`, `lib/review.ts` (`reviewDueAt`).

## Shop visits and Reddit posts

`/api/track` saves each shop page load (`shop_visits`) and click
(`record_events`). Every Reddit post copied on `/admin/reddit` gets a tag
(`reddit_posts.tag`), its shop links carry it as `utm_campaign`, and the
visit that lands through one stores it (`shop_visits.campaign`). "What each
post brought" on that page counts visitors, records opened, bundle adds and
buy requests per post (`lib/admin/reddit-report.ts`); posts from before tags
are matched by date.

To keep your own visits out, open
https://curiouserrecords.com/api/count-me?set=off once in each browser you
use. It sets a cookie on the shop's domain that the tracker and Vercel
Analytics both respect (`lib/no-track.ts`). Opening the admin isn't enough:
it lives on another domain.

## Pick'em

`/pickem` is a free football pick'em, NFL and college, one league at a time
(`?league=nfl` or `?league=ncaaf`; the default is whichever kicks off next).
College is ~40 games a week, the NFL is every game. Both come with consensus
and best-available lines from The Odds API, line movement, house calls on
every game (generated by Claude in batches of seven with a calibrated 1-10
confidence, shown to readers as a LEAN, LIKE or BEST pill, or nothing for a
pass; `houseTier` in `lib/pickem.ts`),
house parlays computed from those picks (one per leg count, two through seven,
ranked by expected value; `lib/pickem-parlays.ts`), and a net-units
leaderboard. Players sign in with a Supabase magic link.

The house learns from its own record (`supabase/migrations/20261014_pickem_house_calibration.sql`).
`pickem_house_calibration` counts the latest call on every completed game by league, market,
confidence, basis and prompt version, with win rate and closing line value (CLV: the locked number
against the last line before kickoff); `pickem_house_calibration_all` is the same over every call
including re-picks, for research. Calls under the `feedback-on` prompt variant (see House prompt
experiments below) are shown that record and last week's calls with their CLV after the slate
(`lib/pickem-feedback.ts`; rows under 25 calls read "too few to judge"), and each stores what it was shown
in `pickem_house_calls.feedback`. Stakes are earned, not asserted: every play is
1u until its confidence has 50+ completed spread and total calls in the league winning 55%, and only then
does a 7 stake 2u and an 8+ 3u (`effectiveStake` in `lib/pickem-house.ts`, mirrored by
`pickem_house_record`; the test reads the current record, so a tier that qualifies restates the
season's units). Parlay probabilities use a confidence's observed win rate once it has 50 calls
(`confidenceShift` in `lib/pickem-parlays.ts`). The admin page shows the calibration table.

Schema: `supabase/migrations/20260912_pickem.sql` and the later files in that folder.
Server code: `lib/pickem-server.ts`. League config, week math and team display names: `lib/pickem.ts`.

Players can also import a screenshot of a sportsbook bet slip (`slip-import.tsx`).
`POST /api/pickem/slip` has Claude read the image against the games on the board
(`parseSlip` in `lib/pickem-server.ts`, checked by `lib/pickem-slip.ts`) and returns the
reading for the player to confirm; the image is not stored. Confirming calls
`pickem_import_bet`, which saves each leg as a pick at the slip's line and price, a
parlay as a ticket in `pickem_user_parlays`, and the stake in `pickem_wagers`, which
only its owner can read. A player gets 20 reads a day.

Weeks run Tuesday through Monday and roll over at 10:00 UTC (6 AM Eastern) so a
Monday night game stays in its week. Each league has its own week numbering:
NFL week 1 (Sept 10–14, 2026) is the same days as college week 2. The
leaderboard is one table across both leagues; only the "this week" column is
per league.

The board (`app/(loa)/pickem/`) is a sportsbook-style sheet: one row per game,
day dividers, and a view picker (starting soon / by conference / all) whose
choice lives in `?view=` and `?conf=`. Conference membership is the static map
in `lib/pickem-conferences.ts`; the sync job's JSON lists any team strings that
fell through to FCS so a misspelled FBS school is easy to spot. Outside
production, `?at=<ISO timestamp>` pretends it is another time. Pure board logic
has tests: `npm test`.

Environment variables (Vercel project + `.env.local`):

| Name | Used for |
|---|---|
| `ODDS_API_KEY` | The Odds API (the-odds-api.com). Free tier is 500 requests/month; a sync costs 3 (the nine US books and Pinnacle asked for by name, which counts as one region), plus 2 when there are finals to grade. The house and research jobs fetch Pinnacle themselves, 3 more, only when the last sync is over 6 hours old (see below). |
| `SUPABASE_SERVICE_ROLE_KEY` | Writing games, lines and house picks from the jobs (bypasses RLS). |
| `ANTHROPIC_API_KEY` | House picks and research digests (`claude-opus-5-5`, falls back to an Opus-tier model on a safety refusal); parlays are computed from the picks, no model call. |
| `CRON_SECRET` | Vercel sends it as a bearer token to the cron routes; any random string. |
| `CFBD_API_KEY` | College team ratings shown to the house (free key from collegefootballdata.com, 1,000 calls a month). Without it the college sync reports a `cfbd` error and the house runs without ratings. Also used, locally, by `node scripts/gen-venues.mjs` (two calls), which writes the college stadium table `lib/pickem-venues-ncaaf.ts` for the weather signal. |

Jobs (schedules in `vercel.json`; the admin page can run either on demand):

- `GET /api/pickem/{ncaaf|nfl}/sync` — pull one league's lines, refresh its slate, snapshot movement,
  grade its finals. College: 13:30 UTC daily plus 17:00, 20:00 and 23:00 UTC Saturday. NFL: 14:30 UTC
  daily plus 20:00 and 23:00 UTC Sunday. Monday's NFL sync grades Sunday; Tuesday's grades Monday night.
  It also stores what the house is shown for each upcoming game (`pickem_game_signals`), at most once a
  day per source: CollegeFootballData SP+, Elo and advanced stats for college; nflverse EPA per play and
  Sleeper's injured starters for the NFL (with opponent-adjusted `adj_off` / `adj_def`); for both, the
  Open-Meteo forecast at kickoff (`weather`: free, no key; stadiums in `lib/pickem-venues.ts`, neutral
  sites found through ESPN's scoreboard, domes stored as indoor) and each team's rest from the board's own
  schedule (`schedule`: days since its last game, bye, short week, and for the NFL the time-zone change).
  College also stores ESPN's FPI on every run. The JSON result has a count per source (`cfbd`, `epa`,
  `injuries`, `fpi`, `weather`, `schedule`) with any `unmatched` teams or venues. None of these spends Odds
  API requests.
- `GET /api/pickem/{ncaaf|nfl}/house` — house picks for that league's games that don't have them, then a
  parlay rebuild. `?force=1` re-picks the week; `?dry=1` returns what would be written without writing
  (still spends Claude calls); `?only=parlays` skips Claude and only rebuilds parlays. `?games=id1,id2`
  re-picks only those games, and `?since=<iso>` (or `since=call`) only games whose newest research digest
  has news after that time (after each game's own call); the two combine, and either re-picks without
  `force`. The JSON's `scope` block lists `games_in_scope` (with the news date that put each there),
  `repicked`, `untouched` and `unknown` ids ("Two-pass week" below). Tailed and locked
  parlays are never removed (`pickem_replace_parlays` in the migration). College runs 14:00 UTC Tuesday
  and Saturday; the NFL runs 15:00 UTC Tuesday and Thursday, after that day's sync. Each has a
  gap-filling run 30 minutes later, except the NFL's Thursday run. The news pass, `?since=call`, runs
  15:00 UTC Saturday for college and 15:30 UTC Thursday for the NFL, after that week's research runs
  ("Two-pass week" below). Times are UTC, so they land an hour earlier in
  Central after the November clock change. The JSON result lists `missing` games, per-batch timing and
  variant, `variants` (games asked of each) and `feedback_chars`; a dry run's `preview` adds the record
  block (`feedback`) and, per variant, a user message with one game in it (`sample_user_messages`).
  When there are games to pick, the run first stores Pinnacle's line (`pinnacle` in the JSON, with the
  Odds API requests it cost and how many are left): `bookmakers=pinnacle`, 3 requests, skipped when this
  league already has a Pinnacle row from the last 6 hours. Every line sync writes one, so a run that
  follows a sync and the gap-filling runs cost nothing. The house
  sees it as `pinnacle` and `vs_pinnacle` (consensus and best lines against Pinnacle's no-vig line, in
  points). The pick call has two web searches a batch; the news comes from the research digests.
- `GET /api/pickem/{ncaaf|nfl}/research` — a news digest for every game kicking off within four days that
  is inside 10 points, is in the top two college tiers (Arkansas, Power Four vs Power Four), or is in the
  NFL: one Claude call with up to four web searches per game, returning dated, sourced injuries,
  quarterback status, weather, suspensions, coaching changes and one line on what changed since Tuesday.
  Text that comes back over size is clipped after parsing (300 characters an item, 240 for what changed),
  not rejected. Stored as the `news` signal; the house reads it instead of searching. A game researched in the last 20
  hours is skipped, so a run that runs out of time (12 at once, 250 s) is finished by the next. Also
  refreshes Pinnacle (as the house does). `?dry=1` returns the digests without storing them or fetching
  Pinnacle; `?games=id1,id2` limits the run. College runs 14:00 and 20:00 UTC Friday, the NFL 21:00 UTC
  Wednesday and 14:00 UTC Thursday; the second run of each only finishes what the first left (the 20-hour
  skip) and spends nothing when there is nothing left. With the four-day window, the NFL's Wednesday run
  reaches Sunday afternoon's games, Thursday's adds Sunday night, and Monday night is never researched.
  See "Two-pass week" below.

  ```
  curl -H "Authorization: Bearer $CRON_SECRET" "https://www.lateonsetaudiophile.com/api/pickem/nfl/house?dry=1"
  ```

Every house and research run that made a Claude call, dry runs included, adds a row to `pickem_job_runs`
(`supabase/migrations/20261024_pickem_job_runs.sql`): its calls, tokens by kind, web searches and a cost at
the list prices in `lib/pickem-usage.ts` (the model that answered prices each call, so a refusal fallback is
charged at its own rate). The route's JSON carries the same numbers as `spend`, the admin log line reads
them back ("$0.84 · 9 calls · 18 searches · 240k in, 61k out"), and the admin page adds the rows up by
season week under "Claude spend". A run with nothing to pick, or `?only=parlays`, writes no row. The cost
is an estimate at list prices, not the invoice; a call that timed out or was refused reports no usage and is
counted under `failed` only. A run that threw before it could count its calls (a failed games read, a crash
in the route) writes a row with no calls and the error in `detail.error` (`recordJobFailure`), so a cron that
ran and failed is told apart from one that never ran; the admin table shows those as failed runs. A research
run whose digest insert failed records its calls first, with the error in `detail.error`, then fails. Every
run also prints one line to the function log on Vercel, since the routes are otherwise silent there:
`[pickem] nfl research: 13 calls, 0 failed, 52 searches, $5.33 (97s)`, or `[pickem] nfl research failed
after 2s: <message>`. A run the platform kills at its 300 s limit leaves neither.

### Shadow price engine

A review of the house's first ten weeks (about 1,800 graded calls) found no side-picking edge: plays were
352-321, the projected scores missed by more than the closing line, and the one thing that separated
winners from losers was whether the number taken beat the close. The price engine (`lib/pickem-engine.ts`)
tests the opposite approach: no opinion on the game, only on the price. It runs in shadow. The board, the
house and the parlays do not read it, and it makes no Claude calls.

At every line sync, for each game's spread and total:

1. Pinnacle's two prices at its own number give the fair (no-vig) chance of each side there.
2. Each regulated book's number (`ENGINE_BOOKS`: DraftKings, FanDuel, BetMGM, BetRivers) is usually a half
   point or more away. The chance is walked from Pinnacle's number to the book's, adding the share of
   games that land on each number crossed. Those shares are in `lib/pickem-push-rates.ts`, generated from
   2015-2025 results by `CFBD_API_KEY=... node scripts/gen-push-rates.mjs`: an NFL game lands on 3 about
   10% of the time and on 5 about 3%, so a half point through 3 is worth three times as much.
3. Win, push and loss at the book's line, with the book's own price, give an expected value per unit.
4. The best one in the market is a **play** at 2% or more (`ENGINE_MIN_EV`; 1 unit, 2 from 3.5%, 3 from
   5%) and a **lean** between zero and 2%, tracked at no stake. Each is locked the first time it appears,
   at that book's line and price, and never moved. A market that has a play takes no lean afterwards.
5. A quote is ignored when it or Pinnacle's is over 3 hours old, when the book is more than 2 points
   (spread) or 3 (total) from Pinnacle, or when the price is outside -135 to +120. A gap that wide is news
   or bad data.

Expect few plays. On the feed of 2026-11-12, none of 150 markets had a regulated price worth 2% against
Pinnacle and 10 were above zero; with the offshore books included, one reached 2%. Leans exist so the
shadow still learns something in weeks with no plays.

What is stored (migration `20261113_pickem_engine.sql`): `pickem_book_lines`, every book's spread and total
per game per sync, Pinnacle included, so another threshold or book list can be replayed over the same
lines; and `pickem_engine_plays`. Once a game has kicked off, the next sync fills `close_line` and
`close_ev`: the locked line and price valued against Pinnacle's last pre-game price. Above zero beat the
close. The sync's JSON carries an `engine` block: `snapshots`, `pinnacle`, `plays` and `leans` newly
locked, `closed`, and `skipped` by reason (`no_pinnacle`, `stale_pinnacle`, `no_book`, `stale_book`, `gap`,
`price`, `no_edge`), or `error` when the tables are missing, which does not fail the sync.

The admin page's "Shadow price engine" table (view `pickem_engine_summary`) puts the engine beside the
house's plays over the same games and beside a second paper record, `pickem_shadow_fade_fpi`: when ESPN's
FPI is 5 or more points from the consensus spread, take the market's side at that consensus, -110. Graded
against the closing line that side went 53-29 through October 2 and 31-22 from then to November 11;
locked at the first sighting, the way the view does it, the second stretch was 35-28-1. All three count
games from 2026-11-13 on.

**Decision rule, written before any results.** Judge the engine after at least 50 graded plays. It takes
over staking if its average closing edge is above zero and at least 55% of plays beat the Pinnacle close.
The win-loss record is reported and is not the test: 50 plays cannot settle it. If plays are too rare to
reach 50, the leans answer a narrower question, whether small edges at regulated books hold to the close,
and the threshold or the book list is what to revisit. If the engine passes, the next step is Claude as a
veto and explainer on engine plays, then the board.

### House prompt experiments

Every house call is made under one variant of the house prompt, listed in `HOUSE_VARIANTS`
(`lib/pickem-variants.ts`). Each variant has an `id`, a `prompt_version` stored with every call, a
`system` diff appended to the control system prompt (`houseSystemControl` in `lib/pickem-server.ts`), and
a `feedback` flag for whether the house's record follows the slate. Today there are two: `control` (no
record shown) and `feedback-on` (control plus the record block and last week's calls).

Each run deals the week's games to the variants in turn, in an order seeded by league and week over every
game of the week (`assignVariants`). A game whose current call was made under a variant still in the map
keeps that variant, so a forced re-pick, the Saturday/Thursday gap-filling run and a retried batch ask the
same game of the same variant. Each batch is one variant's games, and the variants' batches alternate so
both are in the first wave. The variant is stored in `pickem_games.house.variant` and
`pickem_house_calls.variant`, next to `prompt_version`.

`pickem_house_experiment` (`supabase/migrations/20261015_pickem_house_variants.sql`) compares them on the
latest call of every completed game made under the experiment, per league and for both: spread and total
win rate with a 95% Wilson interval, the same for plays at 6+, average CLV and units. The admin page shows it
under Calibration, variants side by side. Nothing picks a winner automatically.

- **Add a variant:** append `{ id, prompt_version: `${HOUSE_PROMPT_VERSION}+<tag>`, system, feedback, note }`
  to `HOUSE_VARIANTS`. Games are then dealt three ways; already-picked games keep their variant.
- **Change a variant's text:** change its `prompt_version` tag too, so the record splits.
- **Promote a variant to control:** fold its diff into `houseSystemControl` (and set control's `feedback`
  if it was the record block), bump `HOUSE_PROMPT_VERSION`, and delete the promoted entry. Every remaining
  variant's version moves with the bump, so old and new calls never pool.
- **Stop an experiment:** delete the variant. Its calls keep their id in the record, and games it picked
  are dealt again only if they are re-picked.
- Two variants split a 60-game college slate into 5 + 5 batches, which is why the house route runs 10
  batches at once. A third variant would need `BATCH_CONCURRENCY` raised again or a longer wave.

### Two-pass week

Scheduled since October 2026 (crons in `vercel.json`). The house makes its calls once, Tuesday morning after the week's first line
sync, and the Saturday (college) and Thursday (NFL) runs only fill gaps. That locks early numbers, which
is where the CLV is, but by the weekend some lines have moved and the research digests hold news the
Tuesday call never saw. The second pass re-picks only those games and leaves the rest of the week's calls
where they are.

1. **Tuesday, the number pass** — the `house` run as today: every game without a call, early lines, no
   digests yet (the research runs come later in the week, when the news exists).
2. **Friday (college) / Wednesday and Thursday (NFL), research** — the `research` run stores a `news`
   digest for every game that matters, dated and sourced.
3. **Saturday 15:00 UTC (college) / Thursday 15:30 UTC (NFL), the news pass** — `house?since=call` re-picks only the
   games whose newest digest was researched after the game's own call and has an item dated on or after
   that call's Eastern day, or an item with no date, which counts as news from the research time
   (`newsAfter` in `lib/pickem-repick.ts`; the digest a call was shown never re-triggers it). A game with no call yet is left to the gap-filling run, so the two runs stay separate.
   Games that moved without news go in by hand with `?games=id1,id2`; a line-move trigger (the sync's
   stored movement, or the consensus line against Pinnacle) could feed the same scope later.

The re-picked call keeps the game's variant, is stored with `scope: "news"` (`"games"` for a plain
`?games=` run) in `pickem_games.house` and in the `pickem_house_calls` history, so the calibration views
can split the number pass from the news pass once there are enough of them, and the earlier call stays in
the history for the comparison. The re-picked call also keeps a summary of the call it replaced (`previous`: each
market's side and confidence, and when), and every call made with a digest keeps the digest's key items
(`news`: up to five injuries, suspensions and coaching changes, with what changed since Tuesday;
`houseNews` in `lib/pickem-house.ts`), both inside `pickem_games.house`, because the board cannot read the
signals table. The board's "lines & house" panel shows them: a "Re-picked Sat 10:05 AM on news" line with
the markets that moved, and the news the house read. Tailed and locked parlays are never touched; the open untailed ones are
rebuilt from the mixed slate. Cost is one Claude call per batch of in-scope games and the usual Pinnacle
refresh (free within 6 hours of the last).

The crons (`vercel.json`): college research 14:00 and 20:00 UTC Friday, then the news pass
`/api/pickem/ncaaf/house?since=call` at 15:00 UTC Saturday, after the 14:00 and 14:30 gap-fill runs; NFL
research 21:00 UTC Wednesday and 14:00 UTC Thursday, then the news pass at 15:30 UTC Thursday, after the
15:00 gap-fill run. A game the gap-fill run picks is not re-picked by the news pass behind it, because its
digest is older than its call. Vercel invokes a cron `path` as written, query string included; a scheduled
news pass shows a `scope` block in its JSON (the Vercel log), so a run without one means the query string
was dropped. To try it by hand, `?since=call&dry=1` returns the scope and the picks without writing them.
