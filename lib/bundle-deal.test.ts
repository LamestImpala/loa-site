// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEAL_CREDIT_NOTE,
  bundleBarNote,
  freeShippingRule,
  bundleDealFor,
  bundleDealLine,
  bundleDealHint,
  bundleDealNudge,
  formatDollars,
  isBundleDealOn,
  parseBundleDeal,
  upcomingBundleDeal,
} from "./bundle-deal.ts";
import { bundleBreakdown } from "./records.ts";
import { shippingFor } from "./items.ts";
import type { ItemKind } from "./supabase.ts";

const LONG_DASH = /[‒-―−]/;

const item = (price: number, kind: ItemKind = "record") => ({
  kind,
  artist: "A",
  title: `T${price}`,
  media: "NM",
  sleeve: "VG+",
  condition: kind === "record" ? null : "Excellent",
  price,
});
const recs = (...prices: number[]) => prices.map((p) => item(p));

// The weekend of Dec 12 and 13, 2026.
const weekend = parseBundleDeal(JSON.stringify({ from: "2026-12-12", until: "2026-12-13" }));

test("bundle deal: parses a window, and anything malformed reads as no deal", () => {
  assert.deepEqual(weekend, { from: "2026-12-12", until: "2026-12-13" });
  assert.deepEqual(parseBundleDeal(JSON.stringify({ from: "2026-12-13", until: "2026-12-13" })), {
    from: "2026-12-13",
    until: "2026-12-13",
  });
  for (const bad of [
    "",
    "  ",
    null,
    undefined,
    "not json",
    "[]",
    "null",
    JSON.stringify({ from: "2026-12-12" }),
    JSON.stringify({ from: "2026-12-14", until: "2026-12-13" }),
    JSON.stringify({ from: "2026-02-30", until: "2026-03-02" }),
    JSON.stringify({ from: "12/12/2026", until: "12/13/2026" }),
  ]) {
    assert.equal(parseBundleDeal(bad), null, String(bad));
  }
});

test("bundle deal: the window opens at midnight and closes at the end of the last day, Phoenix time", () => {
  // Phoenix is UTC-7 all year.
  const at = (iso: string) => isBundleDealOn(weekend, new Date(iso));
  assert.equal(at("2026-12-12T06:59:59Z"), false, "11:59:59 pm Friday in Phoenix");
  assert.equal(at("2026-12-12T07:00:00Z"), true, "midnight Saturday in Phoenix");
  assert.equal(at("2026-12-13T12:00:00Z"), true, "Sunday");
  assert.equal(at("2026-12-14T06:59:59Z"), true, "11:59:59 pm Sunday in Phoenix");
  assert.equal(at("2026-12-14T07:00:00Z"), false, "midnight Monday in Phoenix");
  assert.equal(isBundleDealOn(null, new Date("2026-12-13T12:00:00Z")), false);
});

test("bundle deal: the shop frame passes the deal on until it is over", () => {
  assert.deepEqual(upcomingBundleDeal(weekend, new Date("2026-12-11T20:00:00Z")), weekend, "the day before");
  assert.deepEqual(upcomingBundleDeal(weekend, new Date("2026-12-14T06:59:00Z")), weekend);
  assert.equal(upcomingBundleDeal(weekend, new Date("2026-12-14T07:00:00Z")), null);
});

test("bundle deal: 4 records get 10% off; 3 don't", () => {
  assert.deepEqual(bundleDealFor(recs(30, 30, 25, 22), true), { records: 4, amount: 10.7, short: 0 });
  assert.deepEqual(bundleDealFor(recs(30, 30, 25), true), { records: 3, amount: 0, short: 1 });
  assert.deepEqual(bundleDealFor(recs(30, 30, 25, 22), false), { records: 4, amount: 0, short: 0 });
  assert.equal(bundleDealFor(recs(10, 10, 10, 10, 10, 10), true).amount, 6);
});

test("bundle deal: posters and equipment don't count toward the 4 and get no discount", () => {
  const three = recs(20, 20, 20);
  const withPoster = [...three, item(120, "poster")];
  const withGear = [...three, item(400, "gear")];
  assert.deepEqual(bundleDealFor(withPoster, true), { records: 3, amount: 0, short: 1 });
  assert.deepEqual(bundleDealFor(withGear, true), { records: 3, amount: 0, short: 1 });
  const four = [...recs(20, 20, 20, 20), item(120, "poster"), item(400, "gear")];
  assert.equal(bundleDealFor(four, true).amount, 8, "10% of the records' $80 only");
});

test("bundle deal: Top Shelf records are records like any other", () => {
  // top_shelf is just a flag on a record row: the deal never looks at it.
  const shelf = recs(150, 20, 20, 20).map((r, i) => ({ ...r, top_shelf: i === 0 }));
  assert.equal(bundleDealFor(shelf, true).amount, 21);
});

test("bundle deal: the amount is worked out in cents and rounds half up", () => {
  assert.equal(bundleDealFor(recs(21.5, 21.5, 21.5, 21.55), true).amount, 8.61, "$86.05 → $8.605 → $8.61");
  assert.equal(bundleDealFor(recs(0.1, 0.2, 0.3, 0.4), true).amount, 0.1);
  // The same request the trigger was run against on a scratch Postgres:
  // round(106.55 * 0.10, 2) = 10.66 there, total 95.89.
  assert.equal(bundleDealFor(recs(30, 30, 25, 21.55), true).amount, 10.66);
  assert.equal(bundleBreakdown(recs(30, 30, 25, 21.55), 0, true).total, 95.89);
});

test("bundle breakdown: the deal comes off before shipping, and the listed prices stay", () => {
  const four = recs(30, 30, 25, 22);
  const off = bundleBreakdown(four);
  assert.equal(off.deal, 0);
  assert.equal(off.total, 107);
  const on = bundleBreakdown(four, 0, true);
  assert.equal(on.subtotal, 107);
  assert.equal(on.deal, 10.7);
  assert.equal(on.shipping, 0);
  assert.equal(on.total, 96.3, "no float tail");
  assert.deepEqual(
    on.items.map((r) => r.price),
    [30, 30, 25, 22],
    "item prices are the listed prices"
  );
  assert.ok(on.lines.every((l) => !l.includes("listed")), "no 'was' prices");
  // A poster's tube is still charged; only the records are discounted.
  const mixed = bundleBreakdown([...recs(20, 20, 20, 20), item(40, "poster")], 0, true);
  assert.deepEqual([mixed.subtotal, mixed.deal, mixed.shipping, mixed.total], [120, 8, 12, 124]);
  // Records short of 4: the shop is told how many more.
  assert.equal(bundleBreakdown(recs(10, 10), 0, true).dealShort, 2);
  assert.equal(bundleBreakdown(recs(10, 10)).dealShort, 0, "no nudge when the deal is off");
});

test("bundle breakdown: a credit on top of the deal is capped at what's left", () => {
  const b = bundleBreakdown(recs(10, 10, 10, 10), 100, true);
  assert.equal(b.deal, 4);
  assert.equal(b.credit, 36);
  assert.equal(b.total, 0);
});

test("bundle deal: buyer wording is plain, with no long dashes or old prices", () => {
  assert.equal(bundleDealLine(10.7), "Bundle deal: 10% off 4+ records, -$10.70");
  assert.equal(bundleDealLine(12), "Bundle deal: 10% off 4+ records, -$12");
  assert.equal(bundleDealNudge(), "10% off 4 or more records");
  assert.equal(bundleDealHint(), "10% off when you bundle 4 or more records");
  for (const s of [bundleDealLine(10.7), bundleDealNudge(), bundleDealHint(), DEAL_CREDIT_NOTE]) {
    assert.doesNotMatch(s, LONG_DASH, s);
    assert.doesNotMatch(s, /was|reduced|price drop|marked down/i, s);
  }
});

test("money: whole dollars stay whole, anything else shows cents", () => {
  assert.equal(formatDollars(108), "$108");
  assert.equal(formatDollars(96.3), "$96.30");
  assert.equal(formatDollars(8.605), "$8.61");
  assert.equal(formatDollars(0), "$0");
});

test("bundle bar note: the free-shipping rule while the deal is off", () => {
  const note = (prices: number[], extra: ReturnType<typeof item>[] = []) =>
    bundleBarNote(shippingFor([...recs(...prices), ...extra]));
  assert.equal(freeShippingRule(), "Free record shipping on 3 or more records");
  assert.equal(note([10]), "Free record shipping on 3 or more records");
  assert.equal(note([10, 10]), "Free record shipping on 3 or more records");
  assert.equal(note([10, 10, 10]), "Free shipping unlocked");
  assert.equal(note([10, 10, 10, 10]), "Free shipping unlocked");
  assert.equal(note([10, 10, 10], [item(40, "poster")]), "Records ship free · $12 tube covers every poster");
  assert.equal(note([], [item(400, "gear")]), "Equipment shipping quoted after you request");
});

test("bundle bar note: names the deal while it's on", () => {
  const note = (prices: number[], extra: ReturnType<typeof item>[] = []) =>
    bundleBarNote(shippingFor([...recs(...prices), ...extra]), true);
  assert.equal(note([10]), "Free record shipping on 3 or more records, 10% off 4 or more");
  assert.equal(note([10, 10]), "Free record shipping on 3 or more records, 10% off 4 or more");
  assert.equal(note([10, 10, 10]), "Free shipping unlocked · 10% off 4 or more records");
  assert.equal(note([10, 10, 10, 10]), "Free shipping and 10% off unlocked");
  assert.equal(
    note([10, 10, 10], [item(40, "poster")]),
    "Records ship free · 10% off 4 or more records · $12 tube covers every poster",
    "a poster doesn't make the fourth"
  );
  assert.equal(
    note([10, 10, 10, 10], [item(40, "poster")]),
    "Records ship free, 10% off · $12 tube covers every poster"
  );
  assert.equal(note([], [item(40, "poster")]), "$12 tube covers every poster", "no deal talk for posters alone");
  for (const n of [[10], [10, 10, 10], [10, 10, 10, 10]]) assert.doesNotMatch(note(n), LONG_DASH);
});

// A buyer with one record in the bundle read "Add 2 more records for free
// record shipping" as "2 or more ship free". The notes state the total a
// bundle has to reach and never count what is left to add.
test("bundle wording states totals, never what is left to add", () => {
  const leftToAdd = /\bAdd\b|\d+ more\b/;
  for (const dealOn of [false, true]) {
    for (const n of [1, 2, 3, 4]) {
      const text = bundleBarNote(shippingFor(recs(...Array(n).fill(10))), dealOn);
      assert.doesNotMatch(text, leftToAdd, text);
    }
  }
  assert.doesNotMatch(bundleDealNudge(), leftToAdd);
  assert.doesNotMatch(bundleDealHint(), leftToAdd);
});
