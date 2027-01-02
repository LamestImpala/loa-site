// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import { FREE_SHIPPING_MIN } from "../records.ts";
import type { MarketMap } from "./market.ts";
import {
  REDDIT_BODY_LIMIT,
  REDDIT_TITLE_LIMIT,
  SHOP_URL,
  DEAL_LABEL,
  dealForPost,
  WEEKLY_DROP_COUNT,
  WEEKLY_PICK_COUNT,
  demandRatio,
  dropPct,
  forSaleOnShop,
  offerable,
  heldPrices,
  holdDateText,
  holdEnd,
  postHoldActive,
  isRecentDrop,
  newPostTag,
  pickWeekly,
  redditMarkdown,
  redditStaleMarkdown,
  redditUpdateMarkdown,
  redditWeeklyMarkdown,
  shuffle,
  interestPicks,
  CARRY_MIN_VISITORS,
  FOUND_MIN_VISITORS,
  WEEKLY_CARRY_COUNT,
  WEEKLY_FOUND_COUNT,
} from "./reddit.ts";
import { DAY, iso, poster, rec } from "./fixtures.ts";
import type { InterestMap, RecordInterest } from "./reddit-report.ts";
import { INVOICE_HOLD_UNTIL } from "./records.ts";
import { landingCampaign, landingReferrer } from "../track.ts";

const NOW = Date.parse("2026-09-13T12:00:00Z");
const lines = (md: string) => md.split("\n");
// The shop link as posts write it, and a title linked to its record's page.
const SHOP_LINK = `[curiouserrecords.com](${SHOP_URL}/?utm_source=reddit)`;
const titleLink = (title: string, slug: string) =>
  `[${title}](${SHOP_URL}/r/${slug}?utm_source=reddit)`;
const tableRows = (md: string) =>
  lines(md).filter((l) => l.startsWith("| ") && !l.startsWith("| Artist"));

test("full-catalog post lists only listed, unsold, unheld records, alphabetically", () => {
  const md = redditMarkdown([
    rec({ id: 1, artist: "Zappa", title: "Hot Rats" }),
    rec({ id: 2, artist: "Beatles", title: "Revolver" }),
    rec({ id: 3, artist: "Can", title: "Ege Bamyasi", sold: true }),
    rec({ id: 4, artist: "Ash", title: "1977", listed: false }),
    rec({ id: 5, artist: "Devo", title: "Freedom", hold_until: INVOICE_HOLD_UNTIL }),
    rec({ id: 6, artist: "Eno", title: "Another Green World", hold_until: iso(NOW + DAY) }),
    rec({ id: 7, artist: "Fela", title: "Zombie", hold_until: iso(NOW - DAY) }), // lapsed
  ], NOW);
  const rows = tableRows(md);
  assert.equal(rows.length, 3);
  assert.match(rows[0], /^\| Beatles \| \[Revolver\]\(.+\) \| \$30 \|/);
  assert.match(rows[1], /^\| Fela \| \[Zombie\]/);
  assert.match(rows[2], /^\| Zappa \| \[Hot Rats\]/);
  assert.equal(lines(md)[0], "[For Sale] 3 vinyl records from a collection sale, audiophile pressings, PayPal G&S");
  assert.ok(md.includes(SHOP_URL));
  assert.ok(md.includes(`bundles of ${FREE_SHIPPING_MIN}+ records`));
});

test("Top Shelf records stay out of every post but still count as on the shop", () => {
  const records = [
    rec({ id: 1, artist: "Zappa", title: "Hot Rats" }),
    rec({ id: 2, artist: "Stick Figure", title: "Free Flow Sessions", price: 350, top_shelf: true }),
  ];
  const rows = tableRows(redditMarkdown(records, NOW));
  assert.equal(rows.length, 1);
  assert.match(rows[0], /^\| Zappa \|/);
  assert.deepEqual(pickWeekly(records, {}, [], { now: NOW }).map((r) => r.id), [1]);
  assert.equal(offerable(records[1], NOW), false);
  assert.equal(forSaleOnShop(records[1], NOW), true);
});

test("posters and equipment stay out of the vinyl post", () => {
  const md = redditMarkdown([
    rec({ id: 1, artist: "Zappa", title: "Hot Rats" }),
    poster({ id: 2, artist: "Pearl Jam", title: "Wrigley Night 1" }),
  ], NOW);
  const rows = tableRows(md);
  assert.equal(rows.length, 1);
  assert.ok(!md.includes("Wrigley"));
});

test("full-catalog cells escape pipes, collapse whitespace, and link the shop page", () => {
  const md = redditMarkdown([
    rec({
      id: 12,
      artist: "A | B",
      title: "Split\n  title",
      photos: " https://imgur.com/x ",
      notes: "one|two",
    }),
  ]);
  const row = tableRows(md)[0];
  assert.ok(row.includes("| A \\| B |"));
  assert.ok(row.includes(`| [Split title](${SHOP_URL}/r/12?utm_source=reddit) |`));
  assert.ok(row.includes("| one\\|two |"));
  assert.equal(row.split(" | ").length, 7);
});

test("full-catalog title names the three biggest series", () => {
  const md = redditMarkdown([
    rec({ collection: "VMP" }),
    rec({ collection: "VMP" }),
    rec({ collection: "MoFi" }),
    rec({ collection: "Tone Poet" }),
    rec({ collection: "IVC" }),
    rec({ collection: "IVC" }),
  ]);
  assert.ok(lines(md)[0].includes("(VMP, IVC, MoFi)") || lines(md)[0].includes("(IVC, VMP, MoFi)"));
});

test("weekly post: headline records by want count, titles link to the shop", () => {
  const market: MarketMap = {
    1: { forSale: 3, want: 50, have: 10, suggested: null, lowest: null, lowestPlausible: null },
    2: { forSale: 3, want: 900, have: 10, suggested: null, lowest: null, lowestPlausible: null },
    3: { forSale: 3, want: 200, have: 10, suggested: null, lowest: null, lowestPlausible: null },
  };
  const md = redditWeeklyMarkdown(
    [
      rec({ id: 1, artist: "Low", title: "A", discogs_release_id: 111, pressing: "1999 · X" }),
      rec({ id: 2, artist: "High", title: "B", pressing: "no year" }),
      rec({ id: 3, artist: "Mid", title: "C" }),
      rec({ id: 4, artist: "High", title: "D" }), // same artist, not repeated
    ],
    120,
    market
  );
  assert.equal(
    lines(md)[0],
    `[For Sale] High - B, Mid - C, Low - A and 1 more from a 120-record collection sale. PayPal G&S, free shipping on ${FREE_SHIPPING_MIN}+`
  );
  const rows = tableRows(md);
  assert.equal(lines(md)[2], `**4 picks below, 116 more on my site:** ${SHOP_LINK}. Tap a title for its page.`);
  assert.equal(rows[2], `| Low | ${titleLink("A", "1-low-a")} | $30 | NM/VG+ |  | X, 1999 |`);
  assert.equal(rows[0], `| High | ${titleLink("B", "2-high-b")} | $30 | NM/VG+ |  | no year |`);
  // Every link in the post goes to the shop, and every one is tagged.
  const links = [...md.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(links.length >= 4);
  for (const url of links) {
    assert.ok(url.startsWith(`${SHOP_URL}/`), url);
    assert.equal(new URL(url).searchParams.get("utm_source"), "reddit", url);
  }
  assert.ok(!md.includes("discogs.com"));
  assert.ok(!md.includes("Price drops"));
});

test("weekly title: series named, compilations skipped, never over Reddit's limit", () => {
  const want = (n: number) => ({ forSale: 1, want: n, have: 1, suggested: null, lowest: null, lowestPlausible: null });
  const title = (records: Parameters<typeof redditWeeklyMarkdown>[0], market: MarketMap = {}) =>
    lines(redditWeeklyMarkdown(records, 188, market))[0];
  const tail = `from a 188-record collection sale. PayPal G&S, free shipping on ${FREE_SHIPPING_MIN}+`;
  assert.equal(
    title(
      [
        rec({ id: 1, artist: "Various", title: "Love Actually" }),
        rec({ id: 2, artist: "The White Stripes", title: "Elephant", collection: "UHQR" }),
        rec({ id: 3, artist: "Supertramp", title: "Breakfast In America" }),
      ],
      { 1: want(900), 2: want(700), 3: want(500) }
    ),
    `[For Sale] The White Stripes - Elephant (UHQR), Supertramp - Breakfast In America and 1 more ${tail}`
  );
  // Nothing but a compilation: no name to lead with.
  assert.equal(title([rec({ artist: "Various", title: "Love Actually" })]), `[For Sale] Weekly picks ${tail}`);
  // Long titles drop a headliner rather than get refused.
  const long = [1, 2, 3].map((id) => rec({ id, artist: `Band ${id}`, title: "T".repeat(90) }));
  const capped = title(long, { 1: want(3), 2: want(2), 3: want(1) });
  assert.ok(capped.length <= REDDIT_TITLE_LIMIT);
  assert.ok(capped.includes("Band 2") && !capped.includes("Band 3") && capped.includes("and 1 more"));
});

test("weekly rows escape brackets in a linked title", () => {
  const row = tableRows(redditWeeklyMarkdown([rec({ id: 5, artist: "Can", title: "Ege [Deluxe]" })], 10, {}))[0];
  assert.ok(row.includes(`| ${titleLink("Ege \\[Deluxe\\]", "5-can-ege-deluxe")} |`), row);
});

test("weekly rows: pressing code, colour, and names as a collector would write them", () => {
  const row = (over: Parameters<typeof rec>[0]) =>
    tableRows(redditWeeklyMarkdown([rec({ artist: "Band", discogs_release_id: 7, ...over })], 10, {}))[0];
  // Label + catalog number as plain text; Discogs' " (2)" suffix is dropped.
  assert.equal(
    row({ id: 9, artist: "Dead", title: "T", pressing: "2025 · Rhino Records (2) R1 6020 · Reissue" }),
    `| Dead | ${titleLink("T", "9-dead-t")} | $30 | NM/VG+ |  | Rhino Records R1 6020, 2025 |`
  );
  // No year on Discogs: the cell just leaves it off.
  assert.ok(row({ pressing: "Columbia E 80207 · Reissue, Remastered" }).endsWith("| Columbia E 80207 |"));
  // "Not On Label" says nothing to a buyer.
  assert.ok(row({ pressing: "2022 · Not On Label R42022V · LP, Album" }).endsWith("| R42022V, 2022 |"));
  assert.ok(
    row({ pressing: "2025 · Not On Label (Pearl Jam Self-released) · 12\", 45 RPM" }).endsWith("| Self-released, 2025 |")
  );
  assert.ok(row({ pressing: "2024 · Not On Label (Pink Floyd) · Unofficial Release" }).endsWith("| No label, 2024 |"));
  assert.ok(row({ pressing: "" }).endsWith("|  |"));
  // Colour: Discogs' wording per disc, black when Discogs names none, blank
  // until the release's details are fetched, the owner's words over all.
  const vinyl = (...texts: string[]) => texts.map((text) => ({ qty: "1", text, descriptions: ["LP"] }));
  assert.ok(row({ disc_formats: vinyl("Red Opaque", "Blue Opaque [Ocean Blue]") }).includes("| Red Opaque / Blue Opaque [Ocean Blue] |"));
  assert.ok(row({ disc_formats: vinyl("200g, Clarity Vinyl") }).includes("| Clarity Vinyl |"));
  assert.ok(row({ disc_formats: vinyl("180g, Gatefold") }).includes("| NM/VG+ | Black |"));
  assert.ok(row({ disc_formats: null }).includes("| NM/VG+ |  |"));
  assert.ok(row({ disc_formats: vinyl(""), disc_colors: "orange and black splatter" }).includes("| Orange and black splatter |"));
  // Artist credits lose Discogs' numbering and a leading "Various,".
  assert.ok(row({ artist: "The Movement (19)" }).startsWith("| The Movement | "));
  assert.ok(row({ artist: "Various, Andrew Lloyd Webber And Tim Rice" }).startsWith("| Andrew Lloyd Webber And Tim Rice | "));
  assert.ok(row({ artist: "Various" }).startsWith("| Various | "));
  // ...and sort under the name shown.
  const sorted = tableRows(
    redditWeeklyMarkdown([rec({ artist: "Ween" }), rec({ artist: "Various, Bee Gees" }), rec({ artist: "Can" })], 10, {})
  ).map((r) => r.split(" | ")[0]);
  assert.deepEqual(sorted, ["| Bee Gees", "| Can", "| Ween"]);
  const titled = redditWeeklyMarkdown(
    [rec({ artist: "The Movement (19)" }), rec({ artist: "A" }), rec({ artist: "B" }), rec({ artist: "C" })],
    10,
    { 1: { forSale: 1, want: 9, have: 1, suggested: null, lowest: null, lowestPlausible: null } }
  ).split("\n")[0];
  assert.ok(/^\[For Sale\] .+ and 1 more from a 10-record collection sale\./.test(titled));
  assert.ok(!titled.includes("(19)"));
});

test("post copy: storage and photo lines, and no long dashes anywhere", () => {
  const picks = [rec({ artist: "A" }), rec({ artist: "B", sold: true })];
  const post = { id: 9, parent_id: null, title: "t", body: "", record_ids: [], reddit_url: null, retired_at: null, created_at: "", hold_until: iso(NOW + DAY) };
  const bodies = [
    redditMarkdown(picks, NOW),
    redditWeeklyMarkdown(picks, 10, {}, { until: iso(NOW + DAY), now: NOW, timeZone: "UTC" }),
    redditUpdateMarkdown(picks, post, { now: NOW, timeZone: "UTC" }),
    redditUpdateMarkdown(picks, post, { now: NOW + 30 * DAY, timeZone: "UTC" }),
    redditStaleMarkdown({ ...post, kind: "weekly" }, picks, "https://reddit.com/new"),
    redditStaleMarkdown({ ...post, kind: "full" }, picks, "https://reddit.com/new"),
  ];
  for (const md of bodies) {
    assert.ok(!md.includes("—"), md.split("\n").find((l) => l.includes("—")));
    assert.ok(md.includes("**Storage:** smoke-free home."));
    assert.ok(md.includes("**Photos:** happy to send photos of any record, just ask."));
  }
});

test("weekly post never mentions price drops, even when the pick has recent ones", () => {
  const dropped = rec({ id: 1, price: 20, prev_price: 40, updated_at: iso(NOW - 2 * DAY) });
  const stale = rec({ id: 2, price: 20, prev_price: 40, updated_at: iso(NOW - 30 * DAY) });
  assert.equal(isRecentDrop(dropped, NOW), true);
  assert.equal(isRecentDrop(stale, NOW), false);
  assert.equal(isRecentDrop(rec({ price: 40, prev_price: 20, updated_at: iso(NOW) }), NOW), false);
  assert.equal(dropPct(dropped), 0.5);
  const md = redditWeeklyMarkdown([dropped, rec({ id: 3 })], 10, {});
  assert.ok(!/price drop/i.test(md));
  assert.ok(!md.includes("~~"), "old prices are never shown");
});

test("update body strikes sold rows and counts what's left", () => {
  const md = redditUpdateMarkdown([
    rec({ id: 1, artist: "B", title: "Gone", sold: true }),
    rec({ id: 2, artist: "A", title: "Here" }),
  ]);
  assert.equal(lines(md)[0], `**Weekly update:** 1 of 2 still available. Browse everything at ${SHOP_LINK}`);
  const rows = tableRows(md);
  assert.equal(rows[0], `| A | ${titleLink("Here", "2-a-here")} | $30 | NM/VG+ |  | Label CAT-1, 2020 |`);
  assert.equal(rows[1], "| ~~B~~ | ~~Gone~~ | **SOLD** | NM/VG+ |  | Label CAT-1, 2020 |");
});

test("update body doesn't link a record hidden since it was posted", () => {
  const row = tableRows(redditUpdateMarkdown([rec({ id: 1, artist: "A", title: "Hidden", listed: false })]))[0];
  assert.equal(row, "| A | Hidden | $30 | NM/VG+ |  | Label CAT-1, 2020 |");
});

test("retire body keeps the posted table shape under a pointer banner", () => {
  const posted = [rec({ id: 1, artist: "Zed", sold: true, notes: "n" }), rec({ id: 2, artist: "Amy" })];
  const post = { id: 9, parent_id: null, title: "t", body: "", record_ids: [1, 2], reddit_url: null, retired_at: null, created_at: "" };
  const full = redditStaleMarkdown({ ...post, kind: "full" }, posted, "https://reddit.com/new");
  const weekly = redditStaleMarkdown({ ...post, kind: "weekly" }, posted, "https://reddit.com/new");
  assert.ok(full.startsWith("**⚠️ This post is outdated. See my [newest post](https://reddit.com/new)"));
  assert.ok(full.includes("| Artist | Title | Price | Pressing | Media | Sleeve | Notes |"));
  assert.equal(tableRows(full)[1], "| ~~Zed~~ | ~~Title 1~~ | **SOLD** | 2020 · Label CAT-1 · US | NM | VG+ | n |");
  assert.equal(tableRows(full)[0], `| Amy | [Title 2](${SHOP_URL}/r/2?utm_source=reddit) | $30 | 2020 · Label CAT-1 · US | NM | VG+ |  |`);
  assert.ok(weekly.includes("| Artist | Title | Price | Grade (M/S) | Color | Pressing |"));
  assert.equal(tableRows(weekly).length, 2);
  const held = redditStaleMarkdown({ ...post, kind: "weekly", hold_until: iso(NOW + DAY) }, posted, "https://reddit.com/new");
  assert.ok(held.startsWith("**⚠️ This post is outdated and its prices are no longer held. See my [newest post]"));
});

test("demand ratio is wants per copy, never dividing by zero", () => {
  assert.equal(demandRatio({ forSale: 1, want: 10, have: 4, suggested: null, lowest: null, lowestPlausible: null }), 2.5);
  assert.equal(demandRatio({ forSale: 1, want: 10, have: 0, suggested: null, lowest: null, lowestPlausible: null }), 10);
  assert.equal(demandRatio({ forSale: 1, want: null, have: 4, suggested: null, lowest: null, lowestPlausible: null }), null);
  assert.equal(demandRatio(undefined), null);
});

test("shuffle keeps every element, leaves the input alone, and follows the random source", () => {
  const input = [1, 2, 3, 4, 5];
  const out = shuffle(input, () => 0);
  assert.deepEqual(input, [1, 2, 3, 4, 5]);
  assert.deepEqual([...out].sort(), [1, 2, 3, 4, 5]);
  assert.deepEqual(shuffle(input, () => 0), out, "deterministic under a fixed source");
  assert.deepEqual(shuffle(input, () => 0.999), input, "j = i every step is the identity");
});

test("weekly picks: drops first, then demand, fresh before last-posted, capped", () => {
  const m = (id: number, want: number, have: number, forSale: number) =>
    [id, { forSale, want, have, suggested: null, lowest: null, lowestPlausible: null }] as const;
  const market: MarketMap = Object.fromEntries([
    m(10, 100, 10, 5), // ratio 10
    m(11, 100, 50, 1), // ratio 2, scarcer
    m(12, 100, 50, 9), // ratio 2
    m(13, 5, 100, 1), // ratio 0.05
    m(20, 1000, 1, 1), // very hot but last posted
  ]);
  const records = [
    rec({ id: 1, price: 10, prev_price: 40, updated_at: iso(NOW - DAY) }), // 75% drop
    rec({ id: 2, price: 30, prev_price: 40, updated_at: iso(NOW - DAY) }), // 25% drop
    rec({ id: 3, price: 30, prev_price: 40, updated_at: iso(NOW - 20 * DAY) }), // too old
    rec({ id: 10 }),
    rec({ id: 11 }),
    rec({ id: 12 }),
    rec({ id: 13 }),
    rec({ id: 14 }), // no snapshot data
    rec({ id: 20 }),
    rec({ id: 30, sold: true }),
    rec({ id: 31, listed: false }),
    rec({ id: 32, hold_until: iso(NOW + DAY) }),
    rec({ id: 33, hold_until: iso(NOW - DAY) }), // expired hold — eligible
  ];
  const picks = pickWeekly(records, market, [20], { now: NOW, random: () => 0.999 });
  const ids = picks.map((r) => r.id);
  assert.deepEqual(ids.slice(0, 2), [1, 2], "biggest recent drops lead");
  assert.deepEqual(ids.slice(2, 6), [10, 11, 12, 13], "then demand ratio, scarcest breaking ties");
  assert.ok(ids.indexOf(20) > ids.indexOf(14), "last-posted only backfills after fresh stock");
  assert.ok(!ids.includes(30) && !ids.includes(31) && !ids.includes(32));
  assert.ok(ids.includes(33) && ids.includes(3));
  assert.equal(new Set(ids).size, ids.length);
});

test("weekly picks cap the drops and the whole pick", () => {
  const records = [
    ...Array.from({ length: 15 }, (_, i) =>
      rec({ id: 100 + i, price: 10, prev_price: 20 + i, updated_at: iso(NOW - DAY) })
    ),
    ...Array.from({ length: 30 }, (_, i) => rec({ id: 200 + i })),
  ];
  const picks = pickWeekly(records, {}, [], { now: NOW, random: () => 0.5 });
  assert.equal(picks.length, WEEKLY_PICK_COUNT);
  // The headline slots hold the steepest cuts in order; the remaining
  // five dropped records compete with everything else on demand.
  assert.deepEqual(
    picks.slice(0, WEEKLY_DROP_COUNT).map((r) => r.id),
    [114, 113, 112, 111, 110, 109, 108, 107, 106, 105]
  );
  assert.equal(REDDIT_BODY_LIMIT, 40000);
});

const HOLD = "2026-09-20T23:59:59Z";

test("a post holds its prices until hold_until, unless it is retired", () => {
  assert.equal(postHoldActive({ hold_until: HOLD, retired_at: null }, NOW), true);
  assert.equal(postHoldActive({ hold_until: HOLD, retired_at: iso(NOW) }, NOW), false);
  assert.equal(postHoldActive({ hold_until: iso(NOW - DAY), retired_at: null }, NOW), false);
  assert.equal(postHoldActive({ hold_until: null, retired_at: null }, NOW), false);
  assert.equal(postHoldActive({ retired_at: null }, NOW), false);
});

test("held prices: every record of a holding post, the later date winning", () => {
  const later = "2026-09-25T23:59:59Z";
  const held = heldPrices(
    [
      { record_ids: [1, 2], hold_until: HOLD, retired_at: null },
      { record_ids: [2, 3], hold_until: later, retired_at: null },
      { record_ids: [4], hold_until: later, retired_at: iso(NOW) },
      { record_ids: [5], hold_until: iso(NOW - DAY), retired_at: null },
    ],
    NOW
  );
  assert.deepEqual([...held.keys()].sort(), [1, 2, 3]);
  assert.equal(held.get(1), HOLD);
  assert.equal(held.get(2), later);
});

test("the hold runs to the end of the day a week out", () => {
  const end = holdEnd(new Date(2026, 10, 15, 9, 30));
  assert.equal(end.getDate(), 22);
  assert.equal(end.getMonth(), 10);
  assert.equal(end.getHours(), 23);
  assert.equal(holdDateText("2026-11-22T18:00:00Z", "UTC"), "Sunday, November 22");
});

test("weekly post states the price hold and where prices live afterwards", () => {
  const picks = [rec({ id: 1, artist: "Can", title: "Tago Mago", price: 40 })];
  const md = redditWeeklyMarkdown(picks, 100, {}, { until: HOLD, now: NOW, timeZone: "UTC" });
  const line = lines(md).find((l) => l.startsWith("**Prices held through"));
  assert.ok(line, "hold line present");
  assert.match(line!, /Sunday, September 20/);
  assert.match(line!, /may change without notice/);
  assert.ok(line!.includes(SHOP_URL));
  // Above the table, so nobody reads a price before the promise.
  assert.ok(md.indexOf("**Prices held") < md.indexOf("| Artist"));
  // Without a hold the post makes no promise.
  assert.ok(!redditWeeklyMarkdown(picks, 100, {}).includes("Prices held"));
});

test("update body keeps the promise while it runs and says when it ended", () => {
  const posted = [rec({ id: 1, artist: "Can", title: "Tago Mago" })];
  const running = redditUpdateMarkdown(posted, { hold_until: HOLD, retired_at: null }, { now: NOW, timeZone: "UTC" });
  assert.match(running, /\*\*Prices held through Sunday, September 20\.\*\*/);
  const ended = redditUpdateMarkdown(posted, { hold_until: HOLD, retired_at: null }, { now: NOW + 30 * DAY, timeZone: "UTC" });
  assert.ok(!ended.includes("Prices held through"));
  assert.match(ended, /price hold on this post ended Sunday, September 20/);
  assert.ok(!redditUpdateMarkdown(posted).includes("hold"));
});

test("no post mentions Top Shelf, even while the shop has some", () => {
  const plain = rec({ id: 1, artist: "Can", title: "Tago Mago", price: 40 });
  const shelf = rec({ id: 2, artist: "Stick Figure", title: "Free Flow Sessions", price: 350, top_shelf: true });
  const picks = pickWeekly([plain, shelf], {}, [], { now: NOW });
  for (const md of [
    redditMarkdown([plain, shelf], NOW),
    redditWeeklyMarkdown(picks, 100, {}),
    redditUpdateMarkdown(picks),
  ]) {
    assert.ok(md.includes("Tago Mago"));
    assert.ok(!/top.shelf/i.test(md));
    assert.ok(!md.includes("Free Flow"));
  }
});

test("post tag: the local day plus four characters, safe in a link", () => {
  assert.equal(newPostTag(new Date(2026, 11, 6, 9), () => 0), "1206-aaaa");
  assert.equal(newPostTag(new Date(2026, 0, 2), () => 0.9999), "0102-9999");
  for (let i = 0; i < 50; i++) assert.match(newPostTag(), /^\d{4}-[a-z2-9]{4}$/);
});

test("every shop link in a post carries its tag, and repastes keep it", () => {
  const picks = [rec({ id: 1, artist: "Can", title: "Ege Bamyasi" })];
  const tag = "1206-k3f9";
  const post = {
    id: 1,
    kind: "weekly" as const,
    parent_id: null,
    title: null,
    body: "",
    record_ids: [1],
    reddit_url: null,
    retired_at: null,
    hold_until: iso(NOW + DAY),
    created_at: iso(NOW),
    tag,
  };
  const bodies = (t: string | null) => [
    redditMarkdown(picks, NOW, t),
    redditWeeklyMarkdown(picks, 10, {}, { until: iso(NOW + DAY), now: NOW }, t),
    redditUpdateMarkdown(picks, { ...post, tag: t }, { now: NOW }),
    redditUpdateMarkdown(picks, { ...post, tag: t }, { now: NOW + 30 * DAY }),
    redditStaleMarkdown({ ...post, tag: t }, picks, "https://reddit.com/new"),
    redditUpdateMarkdown(picks, { ...post, kind: "full", tag: t }, { now: NOW }),
    redditStaleMarkdown({ ...post, kind: "full", tag: t }, picks, "https://reddit.com/new"),
  ];
  const campaigns = (md: string) =>
    [...md.matchAll(/\]\(([^)]+)\)/g)]
      .map((m) => new URL(m[1]))
      .filter((u) => u.origin === SHOP_URL)
      .map((u) => u.searchParams.get("utm_campaign") ?? u.searchParams.get("r"));
  for (const md of bodies(tag)) {
    assert.ok(campaigns(md).length >= 2);
    assert.ok(campaigns(md).every((c) => c === tag), md);
  }
  // A post from before tags stays as it was.
  for (const md of bodies(null)) assert.ok(!md.includes("utm_campaign"));
});

// --- The weekend bundle deal in posts ---
// NOW is Sunday, September 13 in Phoenix (5 am there).

const weekendDeal = { from: "2026-09-12", until: "2026-09-13" };
const dealPicks = () => [rec({ id: 1, artist: "Ween", title: "Chocolate And Cheese" })];
const weeklyWith = (deal?: { from: string; until: string } | null, now = NOW) =>
  redditWeeklyMarkdown(dealPicks(), 10, {}, { until: iso(now + 7 * DAY), now, timeZone: "UTC" }, undefined, deal);
const dealLine = (md: string) => lines(md).find((l) => l.startsWith(DEAL_LABEL));

test("weekly post: no deal set reads exactly as before", () => {
  assert.equal(weeklyWith(null), weeklyWith(undefined));
  assert.equal(dealLine(weeklyWith(null)), undefined);
  assert.match(lines(weeklyWith(null))[0], /free shipping on 3\+$/);
});

test("weekly post: a deal on today goes in the title and under the first line", () => {
  const md = weeklyWith(weekendDeal);
  assert.match(lines(md)[0], /free shipping on 3\+, 10% off 4\+ thru 9\/13$/);
  assert.equal(
    dealLine(md),
    "**Bundle deal:** take 10% off when you buy 4 or more records, through Sunday, September 13. Your total on my site shows it, and it comes off your PayPal invoice."
  );
  // Order: lead, deal, price hold, table.
  const l = lines(md);
  const at = (pred: (s: string) => boolean) => l.findIndex(pred);
  assert.ok(at((s) => s.includes("picks below")) < at((s) => s.startsWith(DEAL_LABEL)));
  assert.ok(at((s) => s.startsWith(DEAL_LABEL)) < at((s) => s.startsWith("**Prices held")));
  assert.ok(at((s) => s.startsWith("**Prices held")) < at((s) => s.startsWith("| Artist")));
});

test("weekly post: a deal starting within the price hold is announced with its dates", () => {
  const md = weeklyWith({ from: "2026-09-19", until: "2026-09-20" });
  assert.match(lines(md)[0], /10% off 4\+ 9\/19 to 9\/20$/);
  assert.match(dealLine(md)!, /records, from Saturday, September 19 through Sunday, September 20\./);
  const one = weeklyWith({ from: "2026-09-19", until: "2026-09-19" });
  assert.match(lines(one)[0], /10% off 4\+ on 9\/19$/);
  assert.match(dealLine(one)!, /records, on Saturday, September 19\./);
});

test("weekly post: a deal that is over, or starts after the hold, is left out", () => {
  assert.equal(dealLine(weeklyWith({ from: "2026-09-01", until: "2026-09-12" })), undefined);
  assert.equal(dealLine(weeklyWith({ from: "2026-09-21", until: "2026-09-22" })), undefined);
  // The last day of the hold (Phoenix) still counts.
  assert.ok(dealLine(weeklyWith({ from: "2026-09-20", until: "2026-09-21" })));
});

test("dealForPost judges days in Phoenix time", () => {
  // 11:30 pm Sunday in Phoenix is already Monday in UTC: still the deal's last day.
  const lateSunday = Date.parse("2026-09-14T06:30:00Z");
  assert.deepEqual(dealForPost(weekendDeal, lateSunday), weekendDeal);
  // Half an hour later it's Monday in Phoenix: over.
  assert.equal(dealForPost(weekendDeal, Date.parse("2026-09-14T07:30:00Z")), null);
  assert.equal(dealForPost(null, NOW), null);
});

test("weekly post: the deal never pushes the title past Reddit's limit", () => {
  const long = (i: number) =>
    rec({ id: i, artist: `Artist ${i} ${"x".repeat(80)}`, title: "y".repeat(80) });
  const md = redditWeeklyMarkdown(
    [long(1), long(2), long(3)],
    10,
    {},
    { until: iso(NOW + 7 * DAY), now: NOW },
    undefined,
    weekendDeal
  );
  const title = lines(md)[0];
  assert.ok(title.length <= REDDIT_TITLE_LIMIT, `${title.length}`);
  assert.match(title, /10% off 4\+/);
});

test("update body: deal line while on, an ended line once over, nothing if the post never had it", () => {
  const posted = dealPicks();
  const withDeal = { hold_until: null, retired_at: null, tag: null, body: weeklyWith(weekendDeal) };
  const without = { hold_until: null, retired_at: null, tag: null, body: weeklyWith(null) };
  assert.ok(dealLine(redditUpdateMarkdown(posted, withDeal, { now: NOW, deal: weekendDeal })));
  const monday = Date.parse("2026-09-14T15:00:00Z");
  const ended = redditUpdateMarkdown(posted, withDeal, { now: monday, deal: weekendDeal });
  assert.equal(dealLine(ended), undefined);
  assert.ok(lines(ended).includes("**The bundle deal has ended.** Free shipping on 3 or more records still applies."));
  const never = redditUpdateMarkdown(posted, without, { now: monday, deal: null });
  assert.ok(!never.includes("bundle deal"));
});

test("deal wording has no long dashes", () => {
  const all = [
    weeklyWith(weekendDeal),
    weeklyWith({ from: "2026-09-19", until: "2026-09-20" }),
    redditUpdateMarkdown(dealPicks(), { hold_until: null, retired_at: null, tag: null, body: DEAL_LABEL }, { now: NOW + 3 * DAY }),
  ].join("\n");
  assert.ok(!/[\u2013\u2014]/.test(all));
});

// --- picking and titling from what recent posts' visitors opened ---

const seen = (over: Partial<RecordInterest> = {}): RecordInterest => ({
  visitors: 0,
  added: 0,
  asked: 0,
  posts: 1,
  ...over,
});
const interestOf = (entries: Record<number, Partial<RecordInterest>>): InterestMap =>
  new Map(Object.entries(entries).map(([id, over]) => [Number(id), seen(over)]));

test("interest picks: posted records with enough looks come back, most opened first", () => {
  const records = [1, 2, 3, 4, 5, 6, 7, 8].map((id) => rec({ id }));
  records.push(rec({ id: 9, sold: true }), rec({ id: 10, top_shelf: true }), rec({ id: 11 }));
  const { carried, found } = interestPicks(
    records,
    interestOf({
      1: { visitors: CARRY_MIN_VISITORS },
      2: { visitors: 20 },
      3: { visitors: CARRY_MIN_VISITORS - 1 }, // not enough looks
      4: { visitors: 1, asked: 1 }, // an ask counts on its own
      5: { visitors: 0, added: 1 }, // so does a bundle add
      6: { visitors: 30, posts: 2 }, // in both recent posts: sits this one out
      7: { visitors: 0 }, // listed, nobody opened it
      9: { visitors: 30 }, // sold since
      10: { visitors: 30 }, // Top Shelf never goes in a post
    }),
    NOW
  );
  assert.deepEqual(carried.map((r) => r.id), [2, 1, 4, 5]);
  assert.deepEqual(found, []);
});

test("interest picks: records found by browsing need fewer looks and get fewer slots", () => {
  const records = Array.from({ length: 12 }, (_, i) => rec({ id: i + 1 }));
  const { carried, found } = interestPicks(
    records,
    interestOf({
      1: { posts: 0, visitors: FOUND_MIN_VISITORS },
      2: { posts: 0, visitors: FOUND_MIN_VISITORS - 1 }, // one curious visitor is noise
      3: { posts: 0, visitors: 1, asked: 1 }, // an ask outranks any number of looks
      4: { posts: 0, visitors: 5 },
      5: { posts: 0, visitors: 3 },
      ...Object.fromEntries([6, 7, 8, 9, 10, 11, 12].map((id) => [id, { visitors: 10 + id }])),
    }),
    NOW
  );
  assert.deepEqual(found.map((r) => r.id), [3, 4, 5]);
  assert.equal(found.length, WEEKLY_FOUND_COUNT);
  assert.deepEqual(carried.map((r) => r.id), [12, 11, 10, 9, 8]);
  assert.equal(carried.length, WEEKLY_CARRY_COUNT);
  assert.deepEqual(interestPicks(records, undefined, NOW), { carried: [], found: [] });
  assert.deepEqual(interestPicks(records, new Map(), NOW), { carried: [], found: [] });
});

test("weekly picks: clicked records lead, then drops and demand, still twenty and no repeats", () => {
  const records = [
    rec({ id: 1, price: 10, prev_price: 40, updated_at: iso(NOW - DAY) }), // a drop that also drew looks
    rec({ id: 2, price: 30, prev_price: 40, updated_at: iso(NOW - DAY) }),
    rec({ id: 3 }), // last posted, drew looks
    rec({ id: 4 }), // last posted, nobody opened it
    rec({ id: 5 }), // found on the shop
    ...Array.from({ length: 30 }, (_, i) => rec({ id: 100 + i })),
  ];
  const interest = interestOf({
    1: { visitors: 6 },
    3: { visitors: 9 },
    4: { visitors: 0 },
    5: { posts: 0, visitors: 2 },
  });
  const opts = { now: NOW, random: () => 0.5 };
  const ids = pickWeekly(records, {}, [1, 3, 4], { ...opts, interest }).map((r) => r.id);
  assert.deepEqual(ids.slice(0, 4), [3, 1, 5, 2], "back by clicks, found on the shop, then the other drop");
  assert.equal(ids.length, WEEKLY_PICK_COUNT);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(!ids.includes(4), "a posted record nobody opened still waits behind fresh stock");
  // No click data: exactly the pick as it was before.
  assert.deepEqual(
    pickWeekly(records, {}, [1, 3, 4], { ...opts, interest: new Map() }).map((r) => r.id),
    pickWeekly(records, {}, [1, 3, 4], opts).map((r) => r.id)
  );
});

test("weekly title: two names by clicks, the third a record recent posts didn't show", () => {
  const want = (n: number) => ({ forSale: 1, want: n, have: 1, suggested: null, lowest: null, lowestPlausible: null });
  const records = [
    rec({ id: 1, artist: "Tool", title: "Lateralus" }),
    rec({ id: 2, artist: "Nine Inch Nails", title: "The Downward Spiral", collection: "IVC" }),
    rec({ id: 3, artist: "Supertramp", title: "Breakfast In America" }),
    rec({ id: 4, artist: "Soundgarden", title: "Superunknown" }),
    rec({ id: 5, artist: "Ween", title: "White Pepper" }),
    rec({ id: 6, artist: "Tool", title: "Undertow" }),
  ];
  const market: MarketMap = { 1: want(10), 2: want(50), 3: want(900), 4: want(300), 5: want(20), 6: want(5) };
  const title = (interest?: InterestMap) =>
    lines(redditWeeklyMarkdown(records, 100, market, undefined, undefined, undefined, interest))[0];
  const tail = `and 3 more from a 100-record collection sale. PayPal G&S, free shipping on ${FREE_SHIPPING_MIN}+`;
  // Want count would have led with Supertramp; the sub opened Tool and NIN.
  assert.equal(
    title(interestOf({ 1: { visitors: 30 }, 6: { visitors: 25 }, 2: { visitors: 20 }, 3: { visitors: 2 }, 5: { visitors: 7 } })),
    `[For Sale] Tool - Lateralus, Nine Inch Nails - The Downward Spiral (IVC), Soundgarden - Superunknown ${tail}`
  );
  // Only one clicked record: the other two go by want count, unshown first.
  assert.equal(
    title(interestOf({ 5: { visitors: 7 }, 3: { visitors: 0 } })),
    `[For Sale] Ween - White Pepper, Soundgarden - Superunknown, Nine Inch Nails - The Downward Spiral (IVC) ${tail}`
  );
  // Everything was shown lately: the third name falls back to want count.
  assert.equal(
    title(interestOf({ 1: { visitors: 30 }, 2: { visitors: 20 }, 3: { visitors: 2 }, 4: { visitors: 1 }, 5: { visitors: 7 }, 6: {} })),
    `[For Sale] Tool - Lateralus, Nine Inch Nails - The Downward Spiral (IVC), Supertramp - Breakfast In America ${tail}`
  );
  // No clicks at all: want count throughout, as before.
  const byWant = `[For Sale] Supertramp - Breakfast In America, Soundgarden - Superunknown, Nine Inch Nails - The Downward Spiral (IVC) ${tail}`;
  assert.equal(title(), byWant);
  assert.equal(title(interestOf({ 1: {}, 2: {} })), byWant);
});

// --- the full list: price hold, short links, length ---

test("full list states the price hold above the table, and only when it has one", () => {
  const records = [rec({ id: 1, artist: "Can", title: "Tago Mago" })];
  const md = redditMarkdown(records, NOW, "0913-k3f9", { until: HOLD, timeZone: "UTC" });
  assert.match(md, /\*\*Prices held through Sunday, September 20\.\*\*/);
  assert.ok(md.indexOf("**Prices held") < md.indexOf("| Artist"));
  assert.ok(!redditMarkdown(records, NOW).includes("Prices held"));
});

test("full-list rows use short links that the visit tracker credits to the post", () => {
  const tag = newPostTag();
  const md = redditMarkdown([rec({ id: 580, artist: "Can", title: "Ege [Deluxe]" })], NOW, tag);
  const row = tableRows(md)[0];
  assert.ok(row.startsWith(`| Can | [Ege \\[Deluxe\\]](${SHOP_URL}/r/580?r=${tag}) | $30 |`), row);
  const { search } = new URL(/\]\((https[^)]+)\)/.exec(row)![1]);
  assert.equal(landingCampaign(search), tag);
  assert.equal(landingReferrer(search, "", "curiouserrecords.com"), "reddit.com");
});

test("update body of a full list keeps its table, neutral wording and hold", () => {
  const post = { kind: "full" as const, tag: "0913-k3f9", hold_until: HOLD, retired_at: null };
  const posted = [
    rec({ id: 1, artist: "A", title: "Here", notes: "Small split" }),
    rec({ id: 2, artist: "B", title: "Gone", sold: true, price: 77 }),
    rec({ id: 3, artist: "C", title: "Hidden", listed: false }),
  ];
  const md = redditUpdateMarkdown(posted, post, { now: NOW, timeZone: "UTC" });
  assert.ok(md.startsWith("**Update:** 2 of 3 still available."));
  assert.match(md, /Prices held through Sunday, September 20/);
  assert.ok(md.includes("| Artist | Title | Price | Pressing | Media | Sleeve | Notes |"));
  const rows = tableRows(md);
  assert.ok(rows[0].includes("/r/1?r=0913-k3f9)") && rows[0].endsWith("| Small split |"));
  assert.ok(rows[1].startsWith("| ~~B~~ | ~~Gone~~ | **SOLD** |") && !rows[1].includes("77"));
  assert.ok(rows[2].startsWith("| C | Hidden | $30 |"), "no page to link to");
  const ended = redditUpdateMarkdown(posted, post, { now: NOW + 30 * DAY, timeZone: "UTC" });
  assert.match(ended, /price hold on this post ended Sunday, September 20/);
});

test("a full list of 185 typical records fits Reddit's limit with room to spare", () => {
  // Lengths are the shop's averages on Jan 1, 2027, rounded up.
  const records = Array.from({ length: 185 }, (_, i) =>
    rec({
      id: 1000 + i,
      artist: "a".repeat(12),
      title: "t".repeat(17),
      pressing: `2025 · ${"p".repeat(49)}`,
      price: 100,
      notes: "n".repeat(3),
    })
  );
  const md = redditMarkdown(records, NOW, "0101-k3f9", { until: HOLD });
  assert.equal(tableRows(md).length, 185);
  assert.ok(md.length < REDDIT_BODY_LIMIT * 0.85, `${md.length}`);
});
