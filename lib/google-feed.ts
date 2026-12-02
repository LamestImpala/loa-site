/*
 * The product feed Google Merchant Center fetches (/google-feed.xml), so the
 * shop's records and posters can show in Google's free product listings.
 *
 * Pure functions only: the route (app/google-feed.xml/route.ts) loads the
 * listed items and hands them here. The format is Google's RSS 2.0 feed
 * (https://support.google.com/merchants/answer/160589) and the fields follow
 * its product data specification (answer/7052112).
 *
 * What a feed line says must match the item's own page, which Google also
 * reads: the id is the page's sku, the price its price, and an item on hold
 * is out of stock in both (offer() in _item/item-page.tsx).
 */
import type { DbRecord } from "./supabase";
import { POSTER_TUBE_RATE, SHIPPING_PER_PARCEL, itemPath, itemSubtitle, kindOf } from "./items.ts";
import { cleanDiscogsName, gradeInfo, isOnHold, splitPressing } from "./record-info.ts";
import { discColourLines } from "./disc-style.ts";
import { SHOP_HOST } from "./hosts.ts";
import { todayInPhoenix, type ShippingPause } from "./shipping-pause.ts";

const SITE = `https://${SHOP_HOST}`;

// Google's own category ids (taxonomy-with-ids.en-US.txt).
const CATEGORY = {
  record: 543523, // Media > Music & Sound Recordings > Records & LPs
  poster: 500044, // Home & Garden > Decor > Artwork > Posters, Prints, & Visual Artwork
} as const;

export const TITLE_MAX = 150;
export const DESCRIPTION_MAX = 5000;
const EXTRA_IMAGES_MAX = 10;

export type FeedEntry = {
  id: string;
  title: string;
  description: string;
  link: string;
  image_link: string;
  additional_image_links: string[];
  availability: "in_stock" | "out_of_stock";
  price: string; // "15.00 USD"
  condition: "new" | "used";
  gtin?: string;
  color?: string;
  google_product_category: number;
  product_type: string;
  shipping: { service: string; price: string; handling: DayRange; transit: DayRange };
};

export type DayRange = { min: number; max: number };

// Business days, as Google counts them (Monday to Friday). Packing: out the
// door within two days of payment. Transit: USPS Media Mail's own range.
export const HANDLING_DAYS: DayRange = { min: 0, max: 2 };
export const TRANSIT_DAYS: DayRange = { min: 2, max: 8 };

const dayAt = (day: string) => new Date(`${day}T12:00:00Z`);

// Weekdays after `from` up to and including `to` (both YYYY-MM-DD): an
// order on Tuesday that ships Friday has waited 3.
export function businessDaysUntil(from: string, to: string) {
  let n = 0;
  const d = dayAt(from);
  const end = dayAt(to).getTime();
  while (d.getTime() < end) {
    d.setUTCDate(d.getUTCDate() + 1);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) n++;
  }
  return n;
}

/**
 * How long an order placed today waits before it ships. Normally
 * HANDLING_DAYS. Under an away notice (lib/shipping-pause.ts) it is the wait
 * until the notice's ship day, so the delivery estimate on Google says what
 * the banner on the shop says. The longer wait starts the day before the
 * window opens, because Google reads the feed once a day and an order can
 * arrive a day after it did; it ends with the last day away.
 */
export function handlingDays(pause: ShippingPause | null | undefined, today: string): DayRange {
  if (!pause || today > pause.until) return HANDLING_DAYS;
  const eve = dayAt(pause.from);
  eve.setUTCDate(eve.getUTCDate() - 1);
  if (today < eve.toISOString().slice(0, 10)) return HANDLING_DAYS;
  const wait = Math.max(1, businessDaysUntil(today, pause.shipsOn));
  return { min: wait, max: wait + HANDLING_DAYS.max };
}

export type FeedOptions = {
  ownColours?: string | null; // the owner's wording for the disc (records.disc_colors)
  pause?: ShippingPause | null; // the away notice, when one is set
  now?: number;
};

const usd = (n: number) => `${n.toFixed(2)} USD`;

const tidy = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

// Cut at a word, not mid-word, and never leave a dangling separator.
export function clip(s: string, max: number) {
  if (s.length <= max) return s;
  const cut = s.slice(0, max + 1);
  const at = cut.lastIndexOf(" ");
  return (at > max * 0.6 ? cut.slice(0, at) : s.slice(0, max)).replace(/[\s,;:(-]+$/, "");
}

// A barcode Google will accept as a GTIN: 8, 12, 13 or 14 digits with a
// correct check digit. Discogs barcodes are typed by hand, and a wrong GTIN
// gets a product disapproved, so anything that fails is left out (the item
// then says it has no identifier, which is allowed).
export function validGtin(barcode: string | null | undefined): string | null {
  const digits = (barcode ?? "").replace(/\D/g, "");
  if (![8, 12, 13, 14].includes(digits.length)) return null;
  if (/^0+$/.test(digits)) return null;
  let sum = 0;
  for (let i = digits.length - 2, weight = 3; i >= 0; i--, weight = 4 - weight) {
    sum += Number(digits[i]) * weight;
  }
  return (10 - (sum % 10)) % 10 === Number(digits[digits.length - 1]) ? digits : null;
}

// Discogs refuses crawlers that fetch its covers directly, so those go
// through the shop's own image optimizer, which already serves them to every
// visitor. It never enlarges: a 600px cover stays 600px, over Google's
// 500px minimum. Photos of the actual copy are public in Supabase Storage.
export function feedImage(url: string) {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    return "";
  }
  if (host === "i.discogs.com") {
    return `${SITE}/_next/image?url=${encodeURIComponent(url)}&w=1200&q=75`;
  }
  return url;
}

function images(r: DbRecord) {
  const own = r.photo_urls ?? [];
  const cover = kindOf(r) === "record" ? r.cover_image : "";
  const seen = new Set<string>();
  return [...own, cover]
    .map((u) => feedImage(tidy(u)))
    .filter((u) => u && !seen.has(u) && seen.add(u));
}

const gradeWords = (code: string) => {
  const g = gradeInfo(code);
  return g ? `${g.code} (${g.name})` : tidy(code);
};

// A format line's first word when it names the disc itself: LP, 2xLP, 12", 7".
const DISC_SIZE = /^(\d+\s*x\s*)?(LP|EP|\d{1,2}")/i;

// "Artist - Title (Vinyl LP, Album, Reissue, 2023)". The format words come
// from the pressing line; repeats are dropped, and when the title runs long
// the later words go first so the bracket always closes on the year.
function recordTitle(r: DbRecord) {
  const name = `${cleanDiscogsName(r.artist)} - ${tidy(r.title)}`;
  const { year, formats } = splitPressing(r.pressing ?? "");
  const seen = new Set<string>();
  const words = (formats ?? "")
    .split(/\s·\s|,\s*/)
    .map(tidy)
    .filter((w) => w && !seen.has(w.toLowerCase()) && seen.add(w.toLowerCase()));
  const bits = words.some((w) => /vinyl/i.test(w))
    ? words
    : words.length && DISC_SIZE.test(words[0])
      ? [`Vinyl ${words[0]}`, ...words.slice(1)]
      : ["Vinyl", ...words];
  const build = (n: number) => `${name} (${[...bits.slice(0, n), year].filter(Boolean).join(", ")})`;
  for (let n = bits.length; n >= 1; n--) {
    if (build(n).length <= TITLE_MAX) return build(n);
  }
  return clip(name, TITLE_MAX);
}

function recordDescription(r: DbRecord, colours: string[]) {
  const { year, label, formats } = splitPressing(r.pressing ?? "");
  const parts = [
    `${cleanDiscogsName(r.artist)} - ${tidy(r.title)} on vinyl.`,
    year || label ? `Pressing: ${[year, label].filter(Boolean).join(", ")}.` : "",
    formats ? `Format: ${formats}.` : "",
    colours.length ? `Vinyl color: ${colours.join("; ")}.` : "",
    r.country ? `Country: ${tidy(r.country)}.` : "",
    `Condition: media ${gradeWords(r.media)}, sleeve ${gradeWords(r.sleeve)}, play-graded to the Goldmine standard.`,
    tidy(r.notes) ? `Seller's notes: ${tidy(r.notes)}` : "",
    r.genres?.length ? `Genre: ${[...r.genres, ...(r.styles ?? []).filter((s) => !r.genres.includes(s))].join(", ")}.` : "",
    r.tracklist?.length ? `Tracklist: ${r.tracklist.map((t) => tidy(t.title)).filter(Boolean).join("; ")}.` : "",
  ];
  return clip(parts.filter(Boolean).join(" "), DESCRIPTION_MAX);
}

function posterTitle(r: DbRecord) {
  const sub = itemSubtitle(r).replace(/ · /g, ", ");
  return clip(
    `${cleanDiscogsName(r.artist)} - ${tidy(r.title)} concert poster${sub ? ` (${sub})` : ""}`,
    TITLE_MAX
  );
}

function posterDescription(r: DbRecord) {
  const d = r.details ?? {};
  const sub = itemSubtitle(r).replace(/ · /g, ", ");
  const parts = [
    `${cleanDiscogsName(r.artist)} concert poster: ${tidy(r.title)}.`,
    sub ? `Show: ${sub}.` : "",
    d.designer ? `Poster artist: ${tidy(d.designer)}.` : "",
    d.edition ? `Edition: ${tidy(d.edition)}.` : "",
    d.dimensions ? `Size: ${tidy(d.dimensions)}.` : "",
    d.print_method ? `Print: ${tidy(d.print_method)}.` : "",
    `Condition: ${tidy(r.condition) || "see photos"}${d.condition_note ? `, ${tidy(d.condition_note)}` : ""}.`,
    tidy(r.notes) ? `Seller's notes: ${tidy(r.notes)}` : "",
  ];
  return clip(parts.filter(Boolean).join(" "), DESCRIPTION_MAX);
}

/**
 * One item as Google wants it, or null when it can't be listed: sold, no
 * price, no picture, or equipment. Equipment stays out because its shipping
 * is quoted per order and Google needs a shipping price up front.
 */
export function feedEntry(r: DbRecord, opts: FeedOptions = {}): FeedEntry | null {
  const { ownColours, pause, now = Date.now() } = opts;
  const kind = kindOf(r);
  if (kind === "gear") return null;
  if (r.sold || !r.listed) return null;
  const price = Number(r.price);
  if (!Number.isFinite(price) || price <= 0) return null;
  const [image, ...more] = images(r);
  if (!image) return null;

  const record = kind === "record";
  const colours = record ? discColourLines(r.disc_formats, ownColours).map((l) => l.label) : [];
  const gtin = record ? validGtin(r.barcode) : null;
  // Mint means sealed or never hung; everything else has been used.
  const mint = record ? r.media === "M" : r.condition === "Mint";

  return {
    id: `CR-${r.id}`,
    title: record ? recordTitle(r) : posterTitle(r),
    description: record ? recordDescription(r, colours) : posterDescription(r),
    link: `${SITE}${itemPath(r)}`,
    image_link: image,
    additional_image_links: more.slice(0, EXTRA_IMAGES_MAX),
    availability: isOnHold(r, now) ? "out_of_stock" : "in_stock",
    price: usd(price),
    condition: mint ? "new" : "used",
    ...(gtin ? { gtin } : {}),
    ...(colours.length ? { color: clip(colours.join("/"), 100) } : {}),
    google_product_category: CATEGORY[kind],
    product_type: record
      ? ["Vinyl Records", r.genres?.[0]].filter(Boolean).join(" > ")
      : "Concert Posters",
    shipping: {
      ...(record
        ? { service: "USPS Media Mail", price: usd(SHIPPING_PER_PARCEL) }
        : { service: "USPS", price: usd(POSTER_TUBE_RATE) }),
      handling: handlingDays(pause, todayInPhoenix(new Date(now))),
      transit: TRANSIT_DAYS,
    },
  };
}

// XML 1.0 text: escape the markup characters and drop the control
// characters the format forbids (a stray one would make the whole feed fail).
export function xmlText(s: string) {
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const tag = (name: string, value: string | number) => `<g:${name}>${xmlText(String(value))}</g:${name}>`;

function itemXml(e: FeedEntry) {
  return [
    "<item>",
    tag("id", e.id),
    tag("title", e.title),
    tag("description", e.description),
    tag("link", e.link),
    tag("image_link", e.image_link),
    ...e.additional_image_links.map((u) => tag("additional_image_link", u)),
    tag("availability", e.availability),
    tag("price", e.price),
    tag("condition", e.condition),
    // Used records and one-off posters often have no barcode; Google asks
    // to be told so rather than have one made up.
    e.gtin ? tag("gtin", e.gtin) : tag("identifier_exists", "no"),
    ...(e.color ? [tag("color", e.color)] : []),
    tag("google_product_category", e.google_product_category),
    tag("product_type", e.product_type),
    // Times inside the shipping block are what Google shows as the delivery
    // estimate, and they take priority over the account's own setting.
    `<g:shipping>${[
      tag("country", "US"),
      tag("service", e.shipping.service),
      tag("price", e.shipping.price),
      tag("min_handling_time", e.shipping.handling.min),
      tag("max_handling_time", e.shipping.handling.max),
      tag("min_transit_time", e.shipping.transit.min),
      tag("max_transit_time", e.shipping.transit.max),
    ].join("")}</g:shipping>`,
    "</item>",
  ].join("\n");
}

export function feedEntries(
  items: DbRecord[],
  opts: { colours?: Record<number, string>; pause?: ShippingPause | null; now?: number } = {}
): FeedEntry[] {
  const { colours = {}, pause, now = Date.now() } = opts;
  return items
    .map((r) => feedEntry(r, { ownColours: colours[r.id], pause, now }))
    .filter((e): e is FeedEntry => e !== null);
}

export function feedXml(entries: FeedEntry[]) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss xmlns:g="http://base.google.com/ns/1.0" version="2.0">',
    "<channel>",
    "<title>Curiouser Records</title>",
    `<link>${SITE}</link>`,
    "<description>Records and concert posters for sale from a one-person shop in Phoenix, AZ.</description>",
    ...entries.map(itemXml),
    "</channel>",
    "</rss>",
    "",
  ].join("\n");
}
