// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { MarketSnapshotRow, SaleMarket } from "../supabase.ts";
import { latestMarket, saleMarketSummary } from "./market.ts";

const row = (over: Partial<MarketSnapshotRow>): MarketSnapshotRow => ({
  record_id: 1,
  snapped_on: "2026-09-13",
  for_sale: 4,
  want: 10,
  have: 5,
  suggested: 40,
  lowest: 12.5,
  lowest_plausible: true,
  ...over,
});

test("the newest snapshot per record wins and numerics are coerced", () => {
  const market = latestMarket([
    row({ record_id: 1, snapped_on: "2026-09-13", suggested: "41.50" as unknown as number, lowest: "9" as unknown as number }),
    row({ record_id: 1, snapped_on: "2026-09-12", suggested: 40 }),
    row({ record_id: 2, snapped_on: "2026-09-11", for_sale: null, want: null, have: null, suggested: null, lowest: null, lowest_plausible: null }),
    row({ record_id: 3, lowest_plausible: undefined }),
  ]);
  assert.deepEqual(market[1], { forSale: 4, want: 10, have: 5, suggested: 41.5, lowest: 9, lowestPlausible: true });
  assert.deepEqual(market[2], { forSale: null, want: null, have: null, suggested: null, lowest: null, lowestPlausible: null });
  assert.equal(market[3].lowestPlausible, null, "pre-migration rows have no plausibility flag");
  assert.equal(Object.keys(market).length, 3);
});

const sale = (over: Partial<SaleMarket> = {}): SaleMarket => ({
  snapped_on: "2026-12-06",
  suggested: 25.86,
  lowest: 18.47,
  lowest_plausible: true,
  for_sale: 46,
  want: 546,
  have: 2341,
  ebay_lowest: 25,
  ebay_median: 62.99,
  ebay_count: 3,
  ebay_exact: false,
  ...over,
});

test("a sale's market reads as Discogs and eBay figures plus the gap to the lowest", () => {
  assert.deepEqual(saleMarketSummary(sale(), "2026-12-06T23:41:00Z", 24), {
    asOf: "2026-12-06",
    daysBefore: 0,
    discogs: "lowest $18 · sugg $26",
    ebay: "lowest $25 · median $63 (3 listings, by title)",
    vsLowest: 5.53,
  });
});

test("an implausible lowest is marked and not compared with the sold price", () => {
  const s = saleMarketSummary(sale({ lowest_plausible: false }), "2026-12-06T10:00:00Z", 24);
  assert.equal(s?.discogs, "lowest $18 (not comparable) · sugg $26");
  assert.equal(s?.vsLowest, null);
});

test("missing figures drop out; nothing at all is null", () => {
  const noEbay = saleMarketSummary(
    sale({ ebay_lowest: null, ebay_median: null, ebay_count: null, suggested: null }),
    "2026-12-09T01:00:00Z",
    null
  );
  assert.equal(noEbay?.ebay, null);
  assert.equal(noEbay?.discogs, "lowest $18");
  assert.equal(noEbay?.daysBefore, 3);
  assert.equal(noEbay?.vsLowest, null);
  assert.equal(
    saleMarketSummary(
      sale({ lowest: null, suggested: null, ebay_lowest: null, ebay_median: null }),
      null,
      10
    ),
    null
  );
  assert.equal(saleMarketSummary(null, null, 10), null);
});

test("an exact-pressing eBay match of one listing says so", () => {
  const s = saleMarketSummary(
    sale({ ebay_count: 1, ebay_exact: true, ebay_lowest: 40, ebay_median: 40 }),
    "2026-12-06T10:00:00Z",
    30
  );
  assert.equal(s?.ebay, "lowest $40 · median $40 (1 listing, exact pressing)");
});
