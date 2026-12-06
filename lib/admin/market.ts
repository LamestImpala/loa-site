import type { SupabaseClient } from "@supabase/supabase-js";
import type { MarketSnapshotRow, SaleMarket } from "../supabase.ts";

// Latest daily Discogs market snapshot per record, as the admin uses it for
// price context and weekly-post ranking.
export type MarketStats = {
  forSale: number | null;
  want: number | null;
  have: number | null;
  suggested: number | null; // Discogs suggestion for the record's media grade
  lowest: number | null; // raw Discogs lowest_price — any grade, any country
  lowestPlausible: boolean | null; // did the price run treat it as comparable?
};
export type MarketMap = Record<number, MarketStats>;

// Last 7 days of snapshots, newest first. Falls back to the pre-migration
// column list if the DB doesn't have lowest_plausible yet.
export async function loadSnapshots(supabase: SupabaseClient) {
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000)
    .toISOString()
    .slice(0, 10);
  const query = (cols: string) =>
    supabase
      .from("market_snapshots")
      .select(cols)
      .gte("snapped_on", since)
      .order("snapped_on", { ascending: false });
  const full = await query(
    "record_id,snapped_on,for_sale,want,have,suggested,lowest,lowest_plausible"
  );
  if (full.error && /lowest_plausible/.test(full.error.message)) {
    return query("record_id,snapped_on,for_sale,want,have,suggested,lowest");
  }
  return full;
}

// Rows arrive newest first, so the first row seen per record wins.
export function latestMarket(rows: MarketSnapshotRow[]): MarketMap {
  const out: MarketMap = {};
  for (const s of rows) {
    if (!(s.record_id in out)) {
      out[s.record_id] = {
        forSale: s.for_sale,
        want: s.want,
        have: s.have,
        suggested: s.suggested == null ? null : Number(s.suggested),
        lowest: s.lowest == null ? null : Number(s.lowest),
        lowestPlausible: s.lowest_plausible ?? null,
      };
    }
  }
  return out;
}

// What the market looked like when a record sold, as short phrases for the
// admin: Discogs' cheapest listing and grade suggestion, eBay's cheapest
// and median used asking price, and how the sold price compares with the
// Discogs lowest. Null figures drop out; null overall when there is
// nothing to say.
export type SaleMarketSummary = {
  asOf: string; // YYYY-MM-DD of the snapshot
  daysBefore: number; // snapshot age at the sale; 0 = same day
  discogs: string | null; // "lowest $18 · sugg $26"
  ebay: string | null; // "lowest $25 · median $63 (3 listings, by title)"
  vsLowest: number | null; // sold price minus a comparable Discogs lowest
};

const dollars = (n: number) => `$${Math.round(n)}`;
const num = (v: unknown) =>
  v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v);

export function saleMarketSummary(
  m: SaleMarket | null | undefined,
  soldAt: string | null | undefined,
  soldPrice: number | null | undefined
): SaleMarketSummary | null {
  if (!m?.snapped_on) return null;
  const lowest = num(m.lowest);
  const suggested = num(m.suggested);
  const ebayLowest = num(m.ebay_lowest);
  const ebayMedian = num(m.ebay_median);
  const ebayCount = num(m.ebay_count);

  const discogs =
    [
      lowest != null
        ? `lowest ${dollars(lowest)}${m.lowest_plausible === false ? " (not comparable)" : ""}`
        : null,
      suggested != null ? `sugg ${dollars(suggested)}` : null,
    ]
      .filter(Boolean)
      .join(" · ") || null;

  const ebayFigures = [
    ebayLowest != null ? `lowest ${dollars(ebayLowest)}` : null,
    ebayMedian != null ? `median ${dollars(ebayMedian)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const ebay = ebayFigures
    ? `${ebayFigures}${
        ebayCount != null
          ? ` (${ebayCount} listing${ebayCount === 1 ? "" : "s"}${m.ebay_exact ? ", exact pressing" : ", by title"})`
          : ""
      }`
    : null;

  if (!discogs && !ebay) return null;

  const day = (iso: string) => Date.parse(iso.slice(0, 10) + "T00:00:00Z");
  const daysBefore = soldAt
    ? Math.max(0, Math.round((day(soldAt) - day(m.snapped_on)) / 86_400_000))
    : 0;
  const sold = num(soldPrice);
  return {
    asOf: m.snapped_on,
    daysBefore,
    discogs,
    ebay,
    vsLowest:
      sold != null && lowest != null && m.lowest_plausible !== false
        ? Math.round((sold - lowest) * 100) / 100
        : null,
  };
}
