import type { DbRecord } from "@/lib/supabase";
import { saleMarketSummary } from "@/lib/admin/market";

const day = (ymd: string) =>
  new Date(`${ymd}T12:00:00Z`).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });

// The Discogs and eBay prices the daily run last saw before this record
// sold, copied onto it at the sale (records.sale_market).
export function SaleMarketLine({ r }: { r: DbRecord }) {
  const s = saleMarketSummary(r.sale_market, r.sold_at, r.sold_price ?? null);
  if (!s) return null;
  const stale = s.daysBefore > 1;
  return (
    <p
      className="text-xs text-neutral-500"
      title="From the daily price run's last market check before the sale. Discogs lowest is the cheapest listing in any grade; eBay is used copies on eBay US, matched by the pressing's barcode when it has one, otherwise by title."
    >
      <span className="text-neutral-400">
        Market at sale ({day(s.asOf)}
        {stale ? `, ${s.daysBefore} days before` : ""}):
      </span>
      {s.discogs ? ` Discogs ${s.discogs}` : ""}
      {s.discogs && s.ebay ? " ·" : ""}
      {s.ebay ? ` eBay ${s.ebay}` : ""}
      {s.vsLowest != null ? (
        <span className={s.vsLowest >= 0 ? "text-green-400" : "text-amber-300"}>
          {" "}
          · sold {s.vsLowest >= 0 ? "+" : "−"}${Math.abs(Math.round(s.vsLowest))} vs
          Discogs lowest
        </span>
      ) : null}
    </p>
  );
}

// The catalog row's short form: the Discogs lowest at the sale.
export function saleLowestLabel(r: DbRecord): string | null {
  const lowest = r.sale_market?.lowest;
  if (lowest == null) return null;
  return `low $${Math.round(Number(lowest))} at sale`;
}
