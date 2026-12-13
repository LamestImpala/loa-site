import type { SupabaseClient } from "@supabase/supabase-js";
import type { ItemKind } from "./supabase.ts";
import { FREE_SHIPPING_MIN, countKinds, kindOf, type ShippingQuote } from "./items.ts";
import { isIsoDay, todayInPhoenix } from "./shipping-pause.ts";

// The weekend bundle deal: 10% off the records in an order of 4 or more
// records, for a set window of days. Listed prices never change; the deal
// is one line off the order. Posters and equipment don't count toward the
// 4 and get no discount. Top Shelf records are records like any other.
//
// The window is stored as JSON text in the settings table under
// BUNDLE_DEAL_KEY ('' = off). The admin Settings page writes it; the shop
// frame, the request route and the database trigger validate_order_request
// read it. Days are judged in Phoenix time, like the away notice, so the
// deal ends at the end of its last day without a deploy. The trigger holds
// the same rule in SQL (supabase/migrations/20261212_bundle_deal.sql):
// change the two together.

export type BundleDeal = {
  from: string; // first day of the deal, YYYY-MM-DD
  until: string; // last day of the deal, YYYY-MM-DD (through the end of it)
};

export const BUNDLE_DEAL_KEY = "bundle_deal";
export const DEAL_MIN_RECORDS = 4;
export const DEAL_PERCENT = 10;
// What the owner's invoice note says, and what the Sell card's credit
// carries when a request came in under the deal.
export const DEAL_CREDIT_NOTE = "Weekend bundle deal: 10% off 4 or more records";

// Tolerant: anything malformed reads as "no deal" rather than breaking a
// page. The trigger is just as tolerant (a bad value never blocks a request).
export function parseBundleDeal(value: string | null | undefined): BundleDeal | null {
  if (!value || !value.trim()) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (!isIsoDay(o.from) || !isIsoDay(o.until) || o.from > o.until) return null;
  return { from: o.from, until: o.until };
}

// The deal is on from the start of `from` to the end of `until`, Phoenix
// time. A request that arrives by then gets it, even if the invoice goes
// out later.
export function isBundleDealOn(d: BundleDeal | null, now: Date = new Date()): boolean {
  return isBundleDealOnDay(d, todayInPhoenix(now));
}

// The same, for a Phoenix day already worked out (YYYY-MM-DD).
export function isBundleDealOnDay(d: BundleDeal | null, day: string): boolean {
  return !!d && !!day && d.from <= day && day <= d.until;
}

// What the shop frame hands to the browser: the deal unless it's already
// over. A page cached a minute before the start still learns of it; the
// browser checks the window itself (isBundleDealOn) when it draws a total.
export function upcomingBundleDeal(
  d: BundleDeal | null,
  now: Date = new Date()
): BundleDeal | null {
  if (!d) return null;
  return todayInPhoenix(now) <= d.until ? d : null;
}

export type DealQuote = {
  records: number; // records in the order (they count toward the 4)
  amount: number; // dollars off; 0 when the order doesn't qualify
  short: number; // records still to add to qualify (0 once it does)
};

// Cents, so 10% of $87.50 is $8.75 and never $8.749999. Rounds half up,
// like Postgres round(numeric, 2) on a positive amount.
function cents(n: number): number {
  return Math.round(n * 100);
}

// The deal on a set of items, when it's on. `price` is what the buyer
// pays for each item (the listed price on the shop).
export function bundleDealFor(
  items: { kind?: ItemKind | null; price: number }[],
  on: boolean
): DealQuote {
  const records = countKinds(items).record;
  const short = Math.max(0, DEAL_MIN_RECORDS - records);
  if (!on || short > 0) return { records, amount: 0, short };
  const recordCents = items
    .filter((it) => kindOf(it) === "record")
    .reduce((s, it) => s + cents(Number(it.price) || 0), 0);
  return { records, amount: Math.round((recordCents * DEAL_PERCENT) / 100) / 100, short };
}

// "$108" for whole dollars, "$78.30" otherwise.
export function formatDollars(n: number): string {
  const c = cents(n);
  const sign = c < 0 ? "-" : "";
  const abs = Math.abs(c);
  return `${sign}$${abs % 100 === 0 ? abs / 100 : (abs / 100).toFixed(2)}`;
}

// The deal line in the buy sheet, the request messages and the emails.
// A plain hyphen for the minus: no long dashes in buyer text.
export function bundleDealLine(amount: number): string {
  return `Bundle deal: ${DEAL_PERCENT}% off ${DEAL_MIN_RECORDS}+ records, -${formatDollars(amount)}`;
}

// What a bundle has to reach, said as totals ("on 3 or more records"), never
// as what is left to add: "Add 2 more records" beside a bundle of one was
// read as "2 or more ship free". The same "N or more" wording as the buying
// strip and the terms (buying-terms.tsx, SELLER_INFO), so the shop says the
// rule one way everywhere.
export function freeShippingRule(): string {
  return `Free record shipping on ${FREE_SHIPPING_MIN} or more records`;
}

// The deal, the same way. Shown in the bundle bar while the deal is on, the
// bundle is short of it and shipping is already free.
export function bundleDealNudge(): string {
  return `${DEAL_PERCENT}% off ${DEAL_MIN_RECORDS} or more records`;
}

// The same offer in the buy sheet, where it stands alone under a total it
// has not changed: worded so it cannot be read as already taken off.
export function bundleDealHint(): string {
  return `${DEAL_PERCENT}% off when you bundle ${DEAL_MIN_RECORDS} or more records`;
}

// The line under the bundle bar's total: the free-shipping rule for
// records, the deal while it is on, and how posters and equipment ship.
export function bundleBarNote(q: ShippingQuote, dealOn = false): string {
  const parts: string[] = [];
  const n = q.counts.record;
  const freeShipping = n >= FREE_SHIPPING_MIN;
  const dealReached = n >= DEAL_MIN_RECORDS;
  const onlyRecords = n > 0 && q.counts.poster === 0 && q.counts.gear === 0;
  if (n > 0) {
    if (!freeShipping) {
      parts.push(
        dealOn
          ? `${freeShippingRule()}, ${DEAL_PERCENT}% off ${DEAL_MIN_RECORDS} or more`
          : freeShippingRule()
      );
    } else if (!dealOn) {
      parts.push(onlyRecords ? "Free shipping unlocked" : "Records ship free");
    } else if (!dealReached) {
      parts.push(onlyRecords ? "Free shipping unlocked" : "Records ship free", bundleDealNudge());
    } else {
      parts.push(
        onlyRecords
          ? `Free shipping and ${DEAL_PERCENT}% off unlocked`
          : `Records ship free, ${DEAL_PERCENT}% off`
      );
    }
  }
  if (q.counts.poster > 0) parts.push(`$${q.posters} tube covers every poster`);
  if (q.counts.gear > 0) parts.push("Equipment shipping quoted after you request");
  return parts.join(" · ");
}

// Read the setting with whichever client the caller has (anon can read
// settings). Null when unset, malformed, missing or already over.
export async function fetchBundleDeal(
  supabase: SupabaseClient,
  now: Date = new Date()
): Promise<BundleDeal | null> {
  const { data } = await supabase
    .from("settings")
    .select("value")
    .eq("key", BUNDLE_DEAL_KEY)
    .maybeSingle();
  const value = (data as { value?: string | null } | null)?.value ?? null;
  return upcomingBundleDeal(parseBundleDeal(value), now);
}
