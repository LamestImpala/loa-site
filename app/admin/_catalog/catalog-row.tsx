"use client";

import { memo } from "react";
import { KIND_LABELS, isRecord, itemSpecShort, itemSubtitle, kindOf } from "@/lib/items";
import type { DbRecord, RecordInterest } from "@/lib/supabase";
import {
  PHOTO_NUDGE_PRICE,
  awaitsPriceRun,
  holdActive,
  holdUntilText,
  invoiceHold,
  isDraft,
  needsPhotos,
} from "@/lib/admin/records";
import { buyerLabel } from "@/lib/admin/buyers";
import type { MarketStats } from "@/lib/admin/market";
import { buttonClass, inputClass, pct } from "../_shell/ui";
import { holdDay } from "../_shell/price-holds";
import { saleLowestLabel } from "./sale-market";

// One catalog table row. Memoised: the page passes only this record's own
// slice of state (selected, open, saving, its draft price, its market and
// interest rows) plus stable callbacks, so editing one row's price or
// toggling one checkbox re-renders that row alone, not all 500.
type Props = {
  r: DbRecord;
  selected: boolean;
  isOpen: boolean;
  saving: boolean;
  priceDraft: string | undefined;
  stats: MarketStats | undefined;
  interest: RecordInterest | undefined;
  priceHeldUntil: string | undefined; // price promised in a live Reddit post
  onToggleSelected: (id: number) => void;
  onOpen: (id: number | null) => void;
  onDraftPrice: (id: number, value: string) => void;
  onSavePrice: (r: DbRecord, raw: string | undefined) => void;
  onToggleListed: (r: DbRecord, listed: boolean) => void;
};

export const CatalogRow = memo(function CatalogRow({
  r,
  selected,
  isOpen,
  saving,
  priceDraft,
  stats,
  interest,
  priceHeldUntil,
  onToggleSelected,
  onOpen,
  onDraftPrice,
  onSavePrice,
  onToggleListed,
}: Props) {
  const edited = priceDraft !== undefined && priceDraft !== String(r.price);
  const priceMoved =
    r.prev_price != null &&
    Number(r.prev_price) > 0 &&
    Number(r.prev_price) !== r.price;
  const saleLowest = r.sold ? saleLowestLabel(r) : null;
  const photoCount = (r.photo_urls ?? []).length;
  // Who the Status badge is about: the buyer of a sold copy, or whoever a
  // live hold is for. Shown under the badge, not inside it.
  const who = r.sold
    ? (r.buyer_username ?? "").trim()
      ? buyerLabel(r.buyer_username)
      : ""
    : holdActive(r)
      ? buyerLabel(r.hold_buyer)
      : "";
  return (
    <tr
      className={`border-b border-white/5 last:border-b-0 ${
        isOpen ? "bg-white/5" : ""
      }`}
    >
      <td className="px-3 py-2 text-center align-top">
        <input
          type="checkbox"
          checked={selected}
          onChange={() => onToggleSelected(r.id)}
          aria-label={`Select ${r.artist} — ${r.title}`}
          className="admin-checkbox"
        />
      </td>
      <td className="px-4 py-2">
        <button
          type="button"
          onClick={() => onOpen(isOpen ? null : r.id)}
          aria-expanded={isOpen}
          title="Open details — grades, notes, photos, hold, sold"
          className="block text-left"
        >
          <p className="font-medium text-white hover:underline">
            {r.artist} — {r.title}
          </p>
        </button>
        <p className="text-xs text-neutral-500">{itemSubtitle(r)}</p>
        <p className="mt-0.5 text-xs text-neutral-600">
          {[
            isRecord(r) ? null : KIND_LABELS[kindOf(r)],
            itemSpecShort(r),
            (r.genres ?? []).join(", ") || null,
            r.collection || null,
            photoCount ? `${photoCount} photo${photoCount === 1 ? "" : "s"}` : null,
            (r.notes ?? "").trim() ? "notes" : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </td>
      <td className="px-3 py-2 align-top">
        <div className="flex items-center gap-2">
          <span className="text-neutral-500">$</span>
          <input
            type="number"
            min="0"
            value={priceDraft ?? String(r.price)}
            onChange={(e) => onDraftPrice(r.id, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && edited) onSavePrice(r, priceDraft);
            }}
            className={`w-20 ${inputClass}`}
          />
          {edited ? (
            <button
              type="button"
              disabled={saving}
              onClick={() => onSavePrice(r, priceDraft)}
              className={buttonClass}
            >
              {saving ? "…" : "Save"}
            </button>
          ) : null}
        </div>
        {priceHeldUntil && !r.sold ? (
          <p
            className="mt-1 text-xs text-sky-300"
            title="This price is promised in your Reddit post. The daily run and price edits leave it alone until the hold ends, or you release it on the Reddit page."
          >
            Reddit hold → {holdDay(priceHeldUntil)}
          </p>
        ) : null}
        <p className="mt-1 text-xs text-neutral-500">
          {r.top_shelf ? (
            <span
              className="text-amber-300"
              title="Top Shelf: tagged on the shop, kept out of Reddit posts, price kept manual"
            >
              Top Shelf
            </span>
          ) : r.manual_price ? (
            <span title="Manual price: the daily run leaves it alone">manual</span>
          ) : null}
          {stats?.suggested ? (
            <span title="Discogs suggestion for this grade">
              {r.manual_price ? " · " : ""}sugg ${Math.round(stats.suggested)}
            </span>
          ) : null}
          {priceMoved ? (
            <span
              className={
                r.price > Number(r.prev_price) ? "text-green-400" : "text-red-400"
              }
              title={`Was $${r.prev_price} before the last change`}
            >
              {r.manual_price || stats?.suggested ? " · " : ""}
              {pct((r.price - Number(r.prev_price)) / Number(r.prev_price))}
            </span>
          ) : null}
          {saleLowest ? (
            <span title="Cheapest Discogs listing when it sold — open the record for eBay and the rest">
              {r.manual_price || stats?.suggested || priceMoved ? " · " : ""}
              {saleLowest}
            </span>
          ) : null}
        </p>
      </td>
      <td className="px-3 py-2 whitespace-nowrap align-top">
        {interest ? (
          <button
            type="button"
            onClick={() => onOpen(r.id)}
            className="text-neutral-300 underline decoration-white/30 decoration-dotted underline-offset-4 transition hover:text-white"
            title={`${interest.interest_events} clicks · ${interest.request_events} requests · last ${new Date(interest.last_event_at).toLocaleDateString()} — open for the day-by-day history`}
          >
            {interest.interest_sessions} looked
            {interest.request_sessions > 0 ? (
              <span className="text-green-400">
                {" "}
                · {interest.request_sessions} asked
              </span>
            ) : null}
          </button>
        ) : (
          <span className="text-neutral-600">—</span>
        )}
      </td>
      <td className="px-3 py-2 text-center align-top">
        <input
          type="checkbox"
          checked={r.listed}
          disabled={saving}
          onChange={(e) => onToggleListed(r, e.target.checked)}
          aria-label={`Shown on the shop: ${r.artist} — ${r.title}`}
          title={isDraft(r) ? "Tick to publish this draft to the shop" : undefined}
          className="admin-checkbox"
        />
      </td>
      <td className="px-3 py-2 align-top text-xs">
        {/* Badges never wrap inside themselves: a pill that breaks across
            two lines draws as two half-pills. The buyer's name sits on its
            own line underneath instead of inside the badge. */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 whitespace-nowrap">
          {r.sold ? (
            <span className="rounded-full border border-emerald-500/40 px-2 py-0.5 text-emerald-300">
              Sold
            </span>
          ) : holdActive(r) ? (
            <span
              className="rounded-full border border-amber-400/40 px-2 py-0.5 text-amber-300"
              title={`Held ${holdUntilText(r)}`}
            >
              {invoiceHold(r) ? "Invoiced" : "Held"}
            </span>
          ) : r.listed ? (
            <span className="text-neutral-500">on shop</span>
          ) : isDraft(r) ? (
            <span
              className="rounded-full border border-sky-400/40 px-2 py-0.5 text-sky-300"
              title={
                awaitsPriceRun(r)
                  ? "Not on the shop yet — the next price run sets its price and publishes it"
                  : "Not on the shop yet — open it to set a price (and grades)"
              }
            >
              {awaitsPriceRun(r) ? "Draft · pricing at 6 AM" : "Draft"}
            </span>
          ) : (
            <span className="text-neutral-600">hidden</span>
          )}
          {needsPhotos(r) ? (
            // Buyers want to see the actual copy before paying real money;
            // the shop otherwise shows a Discogs stock cover.
            <span
              className="rounded-full border border-sky-400/40 px-2 py-0.5 text-sky-300"
              title={`$${PHOTO_NUDGE_PRICE}+ with only a stock cover on the shop — add photos of this copy in the drawer`}
            >
              Add photos
            </span>
          ) : null}
          {r.discogs_removed && !r.sold ? (
            // Back for sale (un-sold, or a refund relisted it) but already
            // out of the Discogs collection — the drawer re-adds it.
            <span
              className="rounded-full border border-amber-400/40 px-2 py-0.5 text-amber-300"
              title="This record is for sale again but was removed from your Discogs collection — open the drawer to re-add it"
            >
              Re-add to Discogs
            </span>
          ) : r.discogs_removed ? (
            <span className="text-neutral-600" title="Removed from your Discogs collection">
              ✓ Discogs
            </span>
          ) : null}
        </div>
        {who ? (
          <p className="mt-1 max-w-[11rem] truncate text-neutral-400" title={who}>
            {who}
          </p>
        ) : null}
      </td>
    </tr>
  );
});
