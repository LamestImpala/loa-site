import { cache } from "react";
import { createServerSupabase, type DbRecord, type ItemKind, type Track } from "@/lib/supabase";
import { toReviewQuotes, toReviewSummary } from "@/lib/review";
import { isRecord, kindOf } from "@/lib/items";
import { fetchShippingPause } from "@/lib/shipping-pause";
import { fetchBundleDeal } from "@/lib/bundle-deal";
import { discStyle, type DiscFormat, type DiscStyle } from "@/lib/disc-style";
import { discCount } from "@/lib/disc-count";

// Columns the catalog grid needs. Every column named here must be granted to
// anon (see the records_anon_column_grants migrations) or the query fails.
export const LIST_COLUMNS =
  "id, kind, artist, title, pressing, media, sleeve, condition, details, price, prev_price, notes, photos, photo_urls, discogs_release_id, cover_image, genres, collection, sold, listed, hold_until, created_at, updated_at";

// A record page also shows release details; styles feed "More from the shelves",
// disc_formats the colour of the record itself.
export const PAGE_COLUMNS = `${LIST_COLUMNS}, tracklist, country, barcode, styles, disc_formats`;

// The rest of the shelf, as an item page needs it: "More from the shelves"
// (which matches on styles) and the bundle. Not PAGE_COLUMNS: every
// tracklist in the shop is most of that query's weight, and the bundle
// candidates go to the browser in the page.
export const POOL_COLUMNS = `${LIST_COLUMNS}, styles`;

// Everything listed, of every kind, in one query — deduped per request so
// a page's generateMetadata and the page itself share it. The bundle
// (shop-ui.tsx useBundle) needs the full pool: a poster added on
// /posters must still count on the records page.
export const getListedItems = cache(async (columns: string = LIST_COLUMNS) => {
  const { data, error } = await createServerSupabase()
    .from("records")
    .select(columns)
    .eq("listed", true)
    .order("artist");
  return { items: (data ?? []) as unknown as DbRecord[], error };
});

// One listed item with everything its own page shows, or null.
export const getListedItem = cache(async (id: number) => {
  const { data } = await createServerSupabase()
    .from("records")
    .select(PAGE_COLUMNS)
    .eq("listed", true)
    .eq("id", id)
    .maybeSingle();
  return (data ?? null) as unknown as DbRecord | null;
});

// Records only: the catalog grid, the sitemap, "More from the shelves".
export const getListedRecords = cache(async (columns: string = LIST_COLUMNS) => {
  const { items, error } = await getListedItems(columns);
  return { records: items.filter(isRecord), error };
});

export const getListedByKind = cache(
  async (kind: ItemKind, columns: string = LIST_COLUMNS) => {
    const { items, error } = await getListedItems(columns);
    return { items: items.filter((r) => kindOf(r) === kind), error };
  }
);

// The owner's own words for a disc's colours, per record id
// (records.disc_colors, typed in admin). Its own query, and empty on any
// error, so the shop still loads where the column isn't there yet.
export const getDiscColors = cache(async (): Promise<Record<number, string>> => {
  const { data, error } = await createServerSupabase()
    .from("records")
    .select("id, disc_colors")
    .eq("listed", true)
    .not("disc_colors", "is", null);
  if (error || !data) return {};
  const typed: Record<number, string> = {};
  for (const row of data as unknown as { id: number; disc_colors: string | null }[]) {
    if (row.disc_colors?.trim()) typed[row.id] = row.disc_colors;
  }
  return typed;
});

// Ids of the listed records the owner has marked Top Shelf. Its own query,
// and empty on any error, so the shop still loads where the column isn't
// there yet.
export const getTopShelfIds = cache(async (): Promise<number[]> => {
  const { data, error } = await createServerSupabase()
    .from("records")
    .select("id")
    .eq("listed", true)
    .eq("top_shelf", true);
  if (error || !data) return [];
  return (data as { id: number }[]).map((row) => row.id);
});

// Disc colour per record id, for the catalog and the crate view, read from
// what Discogs says about each pressing (records.disc_formats) unless the
// owner has said it in their own words. Its own query, and empty on any
// error, so the catalog still loads where the column isn't there yet.
export const getDiscStyles = cache(async (): Promise<Record<number, DiscStyle>> => {
  const [{ data, error }, typed] = await Promise.all([
    createServerSupabase()
      .from("records")
      .select("id, disc_formats")
      .eq("listed", true)
      .not("disc_formats", "is", null),
    getDiscColors(),
  ]);
  if (error || !data) return {};
  const styles: Record<number, DiscStyle> = {};
  const seen = new Set<number>();
  for (const row of data as { id: number; disc_formats: DiscFormat[] | null }[]) {
    seen.add(row.id);
    const style = discStyle(row.disc_formats, typed[row.id]);
    if (style) styles[row.id] = style;
  }
  // A record Discogs has no vinyl entry for can still be described.
  for (const [id, words] of Object.entries(typed)) {
    if (seen.has(Number(id))) continue;
    const style = discStyle(null, words);
    if (style) styles[Number(id)] = style;
  }
  return styles;
});

// How many discs each listed record is ("LP", "2×LP", "2×LP + 7″"), for the
// tag on the catalog covers and the crate. From Discogs' vinyl entries, or
// the side letters where Discogs hasn't been asked yet (lib/disc-count.ts).
// Its own query, and empty on any error, so the catalog still loads.
export const getDiscCounts = cache(() => discCountsFor());

// The same for a handful of records: an item page's "More from the shelves"
// asks for the covers it shows, not every tracklist in the shop.
export async function discCountsFor(ids?: number[]): Promise<Record<number, string>> {
  if (ids?.length === 0) return {};
  const listed = createServerSupabase()
    .from("records")
    .select("id, kind, disc_formats, tracklist")
    .eq("listed", true);
  const { data, error } = await (ids ? listed.in("id", ids) : listed);
  if (error || !data) return {};
  const counts: Record<number, string> = {};
  for (const row of data as unknown as {
    id: number;
    kind: ItemKind | null;
    disc_formats: DiscFormat[] | null;
    tracklist: Track[] | null;
  }[]) {
    if (!isRecord(row)) continue;
    const count = discCount(row.disc_formats, row.tracklist);
    if (count) counts[row.id] = count.label;
  }
  return counts;
}

export const getRedditPostUrl = cache(async () => {
  const { data } = await createServerSupabase()
    .from("settings")
    .select("value")
    .eq("key", "reddit_post_url")
    .single();
  return (data?.value as string | undefined)?.trim() ?? "";
});

// The away notice (settings.shipping_pause), null unless a window is set
// and still open. The layout shows it; BuyDialog reads it via context.
export const getShippingPause = cache(() => fetchShippingPause(createServerSupabase()));

// The weekend bundle deal (settings.bundle_deal), null unless one is set
// and not yet over. The browser decides whether it is on today.
export const getBundleDeal = cache(() => fetchBundleDeal(createServerSupabase()));

// Seller track record from the shop_stats() function (anon can't see sold
// rows, which are unlisted once they ship). Null when unavailable — the
// shop simply leaves the line out.
export const getShopStats = cache(async () => {
  const { data, error } = await createServerSupabase().rpc("shop_stats").single();
  if (error || !data) return null;
  const row = data as { sold_count: number | string; first_sale: string | null };
  return { soldCount: Number(row.sold_count), firstSale: row.first_sale };
});

// Published shop reviews from shop_review_summary(): the average, the
// count, and up to three quotes. Null when none are published or the call
// fails — the shop leaves the section out.
export const getReviewSummary = cache(async () => {
  const { data, error } = await createServerSupabase().rpc("shop_review_summary");
  if (error) return null;
  return toReviewSummary(data);
});

// Every published review, newest first, for the /reviews page. Empty when
// none are published or the call fails.
export const getPublishedReviews = cache(async () => {
  const { data, error } = await createServerSupabase().rpc("shop_reviews_published");
  if (error) return [];
  return toReviewQuotes(data);
});
