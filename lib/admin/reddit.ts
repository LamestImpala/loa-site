import type { DbRecord, RedditPost } from "../supabase.ts";
import { FREE_SHIPPING_MIN, SELLER_INFO } from "../records.ts";
import { kindOf } from "../items.ts";
import { cleanDiscogsName, recordPath, recordShortPath, splitPressing } from "../record-info.ts";
import { discColourLines } from "../disc-style.ts";
import { reserved } from "./records.ts";
import { DEAL_MIN_RECORDS, DEAL_PERCENT, type BundleDeal } from "../bundle-deal.ts";
import { todayInPhoenix } from "../shipping-pause.ts";
import type { MarketMap, MarketStats } from "./market.ts";
import { INTEREST_POSTS, type InterestMap } from "./reddit-report.ts";

// Reddit post bodies for r/VinylCollectors: the full-catalog table, the
// weekly picks post, the "sold rows struck through" update, and the retire
// body for a superseded post. Pure — no React, no Supabase.


// Reddit markdown pipes inside a cell break the table — escape them.
function cell(s: string | undefined) {
  return String(s || "")
    .replace(/\|/g, "\\|")
    .replace(/\s+/g, " ")
    .trim();
}

// Discogs artist credits read like a database export in a table cell:
// "The Movement (19)", "Various, Andrew Lloyd Webber And Tim Rice". The post
// shows the name a collector would write.
const artistName = (r: Pick<DbRecord, "artist">) =>
  cell(cleanDiscogsName(r.artist).replace(/^Various,\s+(?=\S)/, ""));

// Rows sort by the name as shown, so a cleaned-up credit lands where a
// reader looks for it.
const byArtistTitle = (a: DbRecord, b: DbRecord) =>
  (artistName(a) + a.title).localeCompare(artistName(b) + b.title);

// Reddit posts should funnel buyers to the site, where every record has a
// "Request to buy" button that pre-fills the DM; SELLER_INFO.contact stays
// as-is for the site's own hero card.
export const SHOP_URL = "https://curiouserrecords.com";

// Every shop link in a post says it came from Reddit: the app and many
// browsers send no referrer, so without the tag most of those visits can't
// be told from any other. The post's own tag says which post it was. Both
// are read by lib/track.ts and counted by ./reddit-report.ts.
export type PostTag = string | null | undefined;
const linkQuery = (tag: PostTag) =>
  `utm_source=reddit${tag ? `&utm_campaign=${tag}` : ""}`;
const shopLink = (tag: PostTag) =>
  `[curiouserrecords.com](${SHOP_URL}/?${linkQuery(tag)})`;
const shopRecordUrl = (r: DbRecord, tag: PostTag) =>
  `${SHOP_URL}${recordPath(r)}?${linkQuery(tag)}`;
// The full list has a link on every row, and with the address above it runs
// into Reddit's length limit. Its rows use the record's short address and
// carry the post's tag alone ("/r/580?r=0101-k3f9"), which lib/track.ts
// reads as a Reddit visit from that post.
const shortRecordUrl = (r: DbRecord, tag: PostTag) =>
  `${SHOP_URL}${recordShortPath(r)}?${tag ? `r=${tag}` : linkQuery(tag)}`;

// A new post's tag: the day it was copied plus four random characters
// ("1206-k3f9"), since one day can see several copies. It is in the links
// before the post is saved, so it can't be the row's id.
export function newPostTag(
  now: Date = new Date(),
  random: () => number = Math.random
): string {
  const day = [now.getMonth() + 1, now.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("");
  const chars = "abcdefghijkmnpqrstuvwxyz23456789";
  const code = Array.from(
    { length: 4 },
    () => chars[Math.floor(random() * chars.length)]
  ).join("");
  return `${day}-${code}`;
}

const howToBuy = (tag: PostTag) => `**How to buy:** browse the full list with live prices at ${shopLink(tag)}. Every record has a "Request to buy" button that pre-fills a DM to me. Or just PM me here; I'm happy to complete everything through Reddit messages. First come, first served.

**Offers:** reasonable offers welcome on bundles of ${FREE_SHIPPING_MIN}+ records (which also ship free). Singles are priced as listed.`;

// How the records were kept, and the offer that stands in for photos in
// the post: the owner sends pictures of any copy a buyer asks about.
const REDDIT_CARE = [
  "**Storage:** smoke-free home. Every record is kept on a shelf in proper inner and outer sleeves.",
  "",
  "**Photos:** happy to send photos of any record, just ask.",
  "",
];

const sellerLines = () => [
  `**Location:** ${SELLER_INFO.location}`,
  "",
  `**Payment:** ${SELLER_INFO.payment}`,
  "",
  `**Shipping:** ${SELLER_INFO.shipping}`,
  "",
];

// The price hold: a weekly or full-list post promises its prices for
// PRICE_HOLD_DAYS. The post row carries hold_until; while it runs (and the post is not
// retired) the daily price run, the Pricing page and the Catalog's price
// field all leave those records' prices alone. Retiring the post, or
// releasing the hold by hand, lets them move again.
export const PRICE_HOLD_DAYS = 7;

// The end of the local day PRICE_HOLD_DAYS from now: a post copied on a
// Sunday holds through the following Sunday night.
export function holdEnd(now: Date = new Date()): Date {
  const d = new Date(now);
  d.setDate(d.getDate() + PRICE_HOLD_DAYS);
  d.setHours(23, 59, 59, 0);
  return d;
}

// "Sunday, November 22" — `timeZone` is injectable for tests; the admin
// leaves it out so the date reads in the owner's own time zone.
export const holdDateText = (until: string, timeZone?: string) =>
  new Date(until).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone,
  });

type PostHold = Pick<RedditPost, "hold_until" | "retired_at">;

export const postHoldActive = (p: PostHold, now: number = Date.now()) =>
  !!p.hold_until && !p.retired_at && new Date(p.hold_until).getTime() > now;

// Record id → when its price hold ends, across every post still holding
// (the latest date wins when two posts carry the same record).
export function heldPrices(
  posts: Pick<RedditPost, "hold_until" | "retired_at" | "record_ids">[],
  now: number = Date.now()
): Map<number, string> {
  const held = new Map<number, string>();
  for (const p of posts) {
    if (!postHoldActive(p, now)) continue;
    const until = p.hold_until as string;
    for (const id of p.record_ids) {
      const prev = held.get(id);
      if (!prev || new Date(prev).getTime() < new Date(until).getTime())
        held.set(id, until);
    }
  }
  return held;
}

// The promise as buyers read it, and what replaces it once the week is up.
function holdLines(
  hold: PostHold | undefined,
  now: number,
  tag: PostTag,
  timeZone?: string
): string[] {
  if (!hold?.hold_until) return [];
  const date = holdDateText(hold.hold_until, timeZone);
  return postHoldActive(hold, now)
    ? [
        `**Prices held through ${date}.** After that, prices may change without notice. The current price is always the one on ${shopLink(tag)}. Availability is live on the site.`,
        "",
      ]
    : [
        `The price hold on this post ended ${date}. The current price for every record is the one on ${shopLink(tag)}.`,
        "",
      ];
}

// The weekend bundle deal (lib/bundle-deal.ts) in a post. A post carries it
// when the deal is on the day it's copied, or starts before the post's price
// hold runs out, so a post copied on Friday can announce Saturday's deal.
// Deal days are Phoenix days, as the shop judges them. With no deal set,
// posts read exactly as before.
export const DEAL_LABEL = "**Bundle deal:**";

const DAY_MS = 24 * 60 * 60 * 1000;

export function dealForPost(
  deal: BundleDeal | null | undefined,
  now: number = Date.now()
): BundleDeal | null {
  if (!deal) return null;
  const today = todayInPhoenix(new Date(now));
  const lastHoldDay = todayInPhoenix(new Date(now + PRICE_HOLD_DAYS * DAY_MS));
  return deal.until < today || deal.from > lastHoldDay ? null : deal;
}

// "Sunday, December 13" and "12/13" for a YYYY-MM-DD day. Noon UTC keeps the
// date itself whatever zone the admin runs in.
const dealDayText = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
const dealDayShort = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;

// When the deal runs, said from the day the post is copied.
function dealWhen(deal: BundleDeal, now: number, short: boolean) {
  const fmt = short ? dealDayShort : dealDayText;
  if (deal.from <= todayInPhoenix(new Date(now))) return `${short ? "thru" : "through"} ${fmt(deal.until)}`;
  if (deal.from === deal.until) return `on ${fmt(deal.from)}`;
  return short
    ? `${fmt(deal.from)} to ${fmt(deal.until)}`
    : `from ${fmt(deal.from)} through ${fmt(deal.until)}`;
}

// The title's tail end. Titles can't be edited, so it always carries dates.
const dealTitleTail = (deal: BundleDeal | null, now: number) =>
  deal ? `, ${DEAL_PERCENT}% off ${DEAL_MIN_RECORDS}+ ${dealWhen(deal, now, true)}` : "";

// The deal line under the post's first line. A term of sale, not a price
// drop: no old prices, no cuts. Once the deal is over, an update body of a
// post that carried it says so instead.
function dealLines(
  deal: BundleDeal | null,
  now: number,
  postedBody?: string
): string[] {
  if (deal) {
    return [
      `${DEAL_LABEL} take ${DEAL_PERCENT}% off when you buy ${DEAL_MIN_RECORDS} or more records, ${dealWhen(deal, now, false)}. Your total on my site shows it, and it comes off your PayPal invoice.`,
      "",
    ];
  }
  if (postedBody?.includes(DEAL_LABEL)) {
    return [
      `**The bundle deal has ended.** Free shipping on ${FREE_SHIPPING_MIN} or more records still applies.`,
      "",
    ];
  }
  return [];
}

// The first line of each copied post is a ready-made [For Sale] title —
// paste it into Reddit's title field, then delete it from the body.
function topCollections(list: DbRecord[], n: number) {
  const counts = new Map<string, number>();
  for (const r of list)
    if (r.collection)
      counts.set(r.collection, (counts.get(r.collection) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([c]) => c);
}

// What a new post may offer: on the shop and not reserved — a record held
// for a buyer or on a live invoice would read as available for weeks.
// Posters and equipment never go in the r/VinylCollectors post, and nor do
// Top Shelf records: priced to keep, they'd be read against Discogs there
// without the shop's note explaining why. The post doesn't mention them
// either: pointing at records it isn't selling reads as self promotion,
// which the sub bans.
export const offerable = (r: DbRecord, now: number = Date.now()) =>
  forSaleOnShop(r, now) && !r.top_shelf;

// A record a buyer can get on the shop right now, Top Shelf included: what
// a post's "N records on the shop" count means.
export const forSaleOnShop = (r: DbRecord, now: number = Date.now()) =>
  kindOf(r) === "record" && r.listed && !reserved(r, now);

// The full-catalog table keeps the whole pressing line, minus Discogs'
// " (2)" label suffixes.
const fullPressing = (r: DbRecord) => cell(cleanDiscogsName(r.pressing));

const FULL_TABLE_HEADER = [
  "| Artist | Title | Price | Pressing | Media | Sleeve | Notes |",
  "|---|---|---|---|---|---|---|",
];

// Sold rows (update and retire bodies) are struck through, price hidden.
function fullRow(r: DbRecord, tag: PostTag) {
  const rest = `${fullPressing(r)} | ${cell(r.media)} | ${cell(r.sleeve)} | ${cell(r.notes)} |`;
  return r.sold
    ? `| ~~${artistName(r)}~~ | ~~${cell(r.title)}~~ | **SOLD** | ${rest}`
    : `| ${artistName(r)} | ${titleLink(r, shortRecordUrl(r, tag))} | $${r.price} | ${rest}`;
}

export function redditMarkdown(
  records: DbRecord[],
  now: number = Date.now(),
  tag?: PostTag,
  hold?: { until: string; timeZone?: string }
) {
  const list = records
    .filter((r) => offerable(r, now))
    .sort(byArtistTitle);
  const series = topCollections(list, 3);
  const title = `[For Sale] ${list.length} vinyl records from a collection sale, audiophile pressings${series.length ? ` (${series.join(", ")})` : ""}, PayPal G&S`;
  return [
    title,
    "",
    `**${SELLER_INFO.pageTitle}.** Browse everything at ${shopLink(tag)}. Tap a title for its page.`,
    "",
    ...(hold
      ? holdLines(
          { hold_until: hold.until, retired_at: null },
          now,
          tag,
          hold.timeZone
        )
      : []),
    ...REDDIT_CARE,
    ...sellerLines(),
    ...FULL_TABLE_HEADER,
    ...list.map((r) => fullRow(r, tag)),
    "",
    howToBuy(tag),
  ].join("\n");
}

// Weekly post is built from the hand-picked records ("Sel" column), not the
// whole catalog, and never shows an old price — steep markdowns read as
// suspicious to buyers. Price sits right after Title so mobile readers see
// it without scrolling the table sideways. The title links to the record's
// own shop page, and it is the row's only link: rows that linked to Discogs
// sent readers there instead of to the shop. The last column is the
// pressing's label and catalog number as plain text; the shop page carries
// the Discogs link for anyone checking it. The post deliberately says
// nothing about scarcity or demand.

// A price drop recent enough to count when picking a weekly post's records
// (the post itself doesn't mention it).
const DROP_WINDOW_DAYS = 14;
export const isRecentDrop = (r: DbRecord, now: number = Date.now()) =>
  r.prev_price != null &&
  Number(r.prev_price) > r.price &&
  now - new Date(r.updated_at).getTime() < DROP_WINDOW_DAYS * 24 * 3600 * 1000;
export const dropPct = (r: DbRecord) => 1 - r.price / Number(r.prev_price);

// Relative demand for ranking picks: wants per existing copy. Not shown
// to buyers — a ratio below 1 reads as weak even when it's the best.
export const demandRatio = (s: MarketStats | undefined) =>
  s && s.want !== null && s.have !== null ? s.want / Math.max(s.have, 1) : null;

// The code a collector looks a pressing up by: label and catalog number
// ("Analogue Productions UHQR 0016"). Discogs files a private pressing under
// "Not On Label", which says nothing: its catalog number stands alone, and
// a release with neither is named for what it is.
function pressingCode(r: DbRecord): string {
  const label = (splitPressing(r.pressing).label ?? "").replace(/\s+none$/i, "");
  const m = label.match(/^Not On Label(?:\s*\(([^)]*)\))?\s*(.*)$/i);
  if (!m) return label;
  if (m[2]) return m[2];
  return /self-released/i.test(m[1] ?? "") ? "Self-released" : "No label";
}

// "Columbia E 80207, 2023". A release Discogs has no year for just leaves
// the year off.
const pressingCell = (r: DbRecord) =>
  [cell(pressingCode(r)), splitPressing(r.pressing).year]
    .filter(Boolean)
    .join(", ");

// The disc's colour in Discogs' wording (or the owner's own, which wins).
// A release Discogs lists with no colour is standard black; one whose
// details haven't been fetched yet says nothing rather than guess.
function colourCell(r: DbRecord): string {
  const lines = discColourLines(r.disc_formats, r.disc_colors);
  if (lines.length) {
    const text = lines.map((l) => l.label).join(" / ");
    return cell(text.charAt(0).toUpperCase() + text.slice(1));
  }
  return Array.isArray(r.disc_formats) || r.disc_colors ? "Black" : "";
}

const weeklyCells = (r: DbRecord) =>
  `${cell(r.media)}/${cell(r.sleeve)} | ${colourCell(r)} | ${pressingCell(r)} |`;

// Square brackets in a title ("[Deluxe]") would end the link text early. A
// record hidden since it was posted has no shop page to link to.
const titleLink = (r: DbRecord, url: string) =>
  r.listed
    ? `[${cell(r.title).replace(/[\[\]]/g, "\\$&")}](${url})`
    : cell(r.title);

const weeklyRow = (r: DbRecord, tag: PostTag) =>
  `| ${artistName(r)} | ${titleLink(r, shopRecordUrl(r, tag))} | $${r.price} | ${weeklyCells(r)}`;

const REDDIT_TABLE_HEADER = [
  "| Artist | Title | Price | Grade (M/S) | Color | Pressing |",
  "|---|---|---|---|---|---|",
];

// Reddit refuses a longer title.
export const REDDIT_TITLE_LIMIT = 300;

// How many of the title's three names go to the records Reddit visitors
// opened most. The last name stays with a record recent posts haven't
// shown, so new stock gets its turn in a title too.
export const TITLE_NAMES = 3;
export const TITLE_CLICK_NAMES = 2;

// The title names three records in the pick, one per artist, with their
// series ("UHQR") when they have one: that is what a collector scanning the
// sub actually reads. Records that recent posts' visitors opened lead, most
// opened first: want count says what collectors everywhere want, clicks say
// what this sub opens. The rest go by want count, starting with records
// those posts didn't show. With no click data it is want count throughout. A
// compilation never takes a spot, since "Various" names nobody. Nor does
// the title mention price drops: the owner sees no need to call them out
// in the post. Post copy is written without long dashes; they read as
// machine-written to the sub.
function weeklyTitle(
  list: DbRecord[],
  liveCount: number,
  market: MarketMap,
  dealTail = "",
  interest?: InterestMap
) {
  const headliners = new Map<string, string>();
  const name = (r: DbRecord) => {
    const artist = artistName(r);
    if (/^various( artists)?$/i.test(artist) || headliners.has(artist)) return;
    const series = r.collection ? ` (${cell(r.collection)})` : "";
    headliners.set(artist, `${artist} - ${cell(r.title)}${series}`);
  };
  const clicks = (r: DbRecord) => interest?.get(r.id)?.visitors ?? 0;
  const byWant = [...list].sort(
    (a, b) => (market[b.id]?.want ?? 0) - (market[a.id]?.want ?? 0)
  );
  // The sort is stable, so want count settles equal clicks.
  for (const r of byWant
    .filter((r) => clicks(r) > 0)
    .sort((a, b) => clicks(b) - clicks(a))) {
    if (headliners.size === TITLE_CLICK_NAMES) break;
    name(r);
  }
  const unshown = headliners.size
    ? byWant.filter((r) => !interest?.has(r.id))
    : [];
  for (const r of [...unshown, ...byWant]) {
    if (headliners.size === TITLE_NAMES) break;
    name(r);
  }
  const names = [...headliners.values()];
  const tail = `from a ${liveCount}-record collection sale. PayPal G&S, free shipping on ${FREE_SHIPPING_MIN}+${dealTail}`;
  const build = (n: number) => {
    if (n === 0) return `[For Sale] Weekly picks ${tail}`;
    const more = list.length - n;
    return `[For Sale] ${names.slice(0, n).join(", ")}${
      more > 0 ? ` and ${more} more` : ""
    } ${tail}`;
  };
  let n = names.length;
  while (n > 0 && build(n).length > REDDIT_TITLE_LIMIT) n--;
  return build(n);
}

// The first line says what a click gets the reader: how much more is on the
// shop than in this post.
function weeklyLead(picked: number, liveCount: number, tag: PostTag) {
  const more = liveCount - picked;
  return more > 0
    ? `**${picked} ${picked === 1 ? "pick" : "picks"} below, ${more} more on my site:** ${shopLink(tag)}. Tap a title for its page.`
    : `**Everything here is also on my site:** ${shopLink(tag)}. Tap a title for its page.`;
}

export function redditWeeklyMarkdown(
  selected: DbRecord[],
  liveCount: number,
  market: MarketMap,
  hold?: { until: string; now?: number; timeZone?: string },
  tag?: PostTag,
  bundleDeal?: BundleDeal | null,
  interest?: InterestMap
) {
  const list = [...selected].sort(byArtistTitle);
  const now = hold?.now ?? Date.now();
  const deal = dealForPost(bundleDeal, now);
  return [
    weeklyTitle(list, liveCount, market, dealTitleTail(deal, now), interest),
    "",
    weeklyLead(list.length, liveCount, tag),
    "",
    ...dealLines(deal, now),
    ...(hold
      ? holdLines(
          { hold_until: hold.until, retired_at: null },
          now,
          tag,
          hold.timeZone
        )
      : []),
    ...REDDIT_TABLE_HEADER,
    ...list.map((r) => weeklyRow(r, tag)),
    "",
    ...REDDIT_CARE,
    ...sellerLines(),
    howToBuy(tag),
  ].join("\n");
}

// Sold records stay visible as struck-through rows with the price hidden.
const updateRow = (r: DbRecord, tag: PostTag) =>
  r.sold
    ? `| ~~${artistName(r)}~~ | ~~${cell(r.title)}~~ | **SOLD** | ${weeklyCells(r)}`
    : weeklyRow(r, tag);

// The table of an already posted list. Full lists keep their wide
// seven-column table; weekly posts keep the compact one.
const postedTable = (list: DbRecord[], full: boolean, tag: PostTag) =>
  full
    ? [...FULL_TABLE_HEADER, ...list.map((r) => fullRow(r, tag))]
    : [...REDDIT_TABLE_HEADER, ...list.map((r) => updateRow(r, tag))];

// Body-only refresh of a live post, in the table shape it was posted in
// (Reddit titles can't be edited, so there's no title line — paste this over the existing post body). When
// the post carries a price hold, the body keeps the promise while it runs
// and says so once it has ended. Its links keep the post's own tag.
export function redditUpdateMarkdown(
  posted: DbRecord[],
  post?: PostHold &
    Pick<RedditPost, "tag"> &
    Partial<Pick<RedditPost, "body" | "kind">>,
  opts: { now?: number; timeZone?: string; deal?: BundleDeal | null } = {}
) {
  const tag = post?.tag;
  const now = opts.now ?? Date.now();
  const list = [...posted].sort(byArtistTitle);
  const full = post?.kind === "full";
  const openCount = list.filter((r) => !r.sold).length;
  return [
    `**${full ? "Update" : "Weekly update"}:** ${openCount} of ${list.length} still available. Browse everything at ${shopLink(tag)}`,
    "",
    ...dealLines(dealForPost(opts.deal, now), now, post?.body),
    ...holdLines(post, now, tag, opts.timeZone),
    ...postedTable(list, full, tag),
    "",
    ...REDDIT_CARE,
    ...sellerLines(),
    howToBuy(tag),
  ].join("\n");
}

// r/vinylcollectors caps post bodies at 40k characters.
export const REDDIT_BODY_LIMIT = 40000;

// Body-only "retire" paste for a superseded post: the sub forbids deleting
// posts, so a stale post keeps its table (sold rows struck through) under a
// banner pointing readers at the newest post. No title line — titles can't
// be edited on Reddit. Retiring ends the post's price hold, and the banner
// says so.
export function redditStaleMarkdown(
  post: RedditPost,
  posted: DbRecord[],
  newestUrl: string
) {
  const tag = post.tag;
  const list = [...posted].sort(byArtistTitle);
  return [
    `**⚠️ This post is outdated${
      post.hold_until ? " and its prices are no longer held" : ""
    }. See my [newest post](${newestUrl}) for current availability, or browse everything at ${shopLink(tag)}.**`,
    "",
    ...postedTable(list, post.kind === "full", tag),
    "",
    ...REDDIT_CARE,
    ...sellerLines(),
    howToBuy(tag),
  ].join("\n");
}

// Fisher–Yates; returns a new array. `random` is injectable for tests.
export function shuffle<T>(arr: T[], random: () => number = Math.random): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// Records the sub has shown it wants to look at, from what visitors did
// after recent posts (recentInterest in reddit-report.ts):
//
// - Back by clicks: a record a recent post listed that enough visitors
//   opened, or that anyone put in a bundle or asked to buy, and that is
//   still for sale. Most opened first. A record every one of those posts
//   listed sits this one out, so no price is held week after week.
// - Found on the shop: a record none of those posts listed that visitors
//   went and found anyway. Browsing is patchier than a row in a post, so
//   the bar is lower and the slots fewer, and a bundle add or an ask
//   outranks any number of looks.
//
// The thresholds are first guesses from one post's numbers.
export const WEEKLY_CARRY_COUNT = 5;
export const WEEKLY_FOUND_COUNT = 3;
export const CARRY_MIN_VISITORS = 4;
export const FOUND_MIN_VISITORS = 2;

export function interestPicks(
  records: DbRecord[],
  interest: InterestMap | undefined,
  now: number = Date.now()
): { carried: DbRecord[]; found: DbRecord[] } {
  if (!interest?.size) return { carried: [], found: [] };
  const of = (r: DbRecord) => interest.get(r.id)!;
  const acted = (r: DbRecord) => of(r).added + of(r).asked;
  const ranked = records
    .filter((r) => interest.has(r.id) && offerable(r, now))
    .sort(
      (a, b) =>
        of(b).visitors - of(a).visitors || acted(b) - acted(a) || a.id - b.id
    );
  const enough = (r: DbRecord, min: number) =>
    of(r).visitors >= min || acted(r) > 0;
  return {
    carried: ranked
      .filter(
        (r) =>
          of(r).posts > 0 &&
          of(r).posts < INTEREST_POSTS &&
          enough(r, CARRY_MIN_VISITORS)
      )
      .slice(0, WEEKLY_CARRY_COUNT),
    found: ranked
      .filter((r) => of(r).posts === 0 && enough(r, FOUND_MIN_VISITORS))
      .sort((a, b) => acted(b) - acted(a))
      .slice(0, WEEKLY_FOUND_COUNT),
  };
}

// Seed the weekly post: first the records recent posts' visitors showed
// interest in (interestPicks), then up to WEEKLY_DROP_COUNT of the biggest
// recent price drops, then the most in-demand of the rest — highest
// Discogs want/have ratio first (wants per existing copy), scarcest copies
// breaking ties. Stock still rotates: other records from the last posted
// set only backfill when the fresh pool runs short. Shuffling before the
// stable sort randomizes exact ties (and records with no snapshot data)
// between clicks. With no click data the pick is drops and demand alone.
export const WEEKLY_PICK_COUNT = 20;
export const WEEKLY_DROP_COUNT = 10;

export function pickWeekly(
  records: DbRecord[],
  market: MarketMap,
  lastPostedIds: Iterable<number>,
  opts: { now?: number; random?: () => number; interest?: InterestMap } = {}
): DbRecord[] {
  const now = opts.now ?? Date.now();
  const random = opts.random ?? Math.random;
  const byDemand = (pool: DbRecord[]) =>
    shuffle(pool, random).sort((a, b) => {
      const d =
        (demandRatio(market[b.id]) ?? -1) - (demandRatio(market[a.id]) ?? -1);
      if (d !== 0) return d;
      return (
        (market[a.id]?.forSale ?? Infinity) - (market[b.id]?.forSale ?? Infinity)
      );
    });
  const pool = records.filter((r) => offerable(r, now));
  const { carried, found } = interestPicks(pool, opts.interest, now);
  const lead = [...carried, ...found];
  const taken = new Set(lead.map((r) => r.id));
  const drops = pool
    .filter((r) => !taken.has(r.id) && isRecentDrop(r, now))
    .sort((a, b) => dropPct(b) - dropPct(a))
    .slice(0, WEEKLY_DROP_COUNT);
  for (const r of drops) taken.add(r.id);
  const lastPosted = new Set(lastPostedIds);
  const fresh = pool.filter((r) => !taken.has(r.id) && !lastPosted.has(r.id));
  const rest = pool.filter((r) => !taken.has(r.id) && lastPosted.has(r.id));
  return [
    ...lead,
    ...drops,
    ...[...byDemand(fresh), ...byDemand(rest)].slice(
      0,
      WEEKLY_PICK_COUNT - taken.size
    ),
  ];
}
