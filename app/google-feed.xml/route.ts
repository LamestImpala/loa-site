import { PAGE_COLUMNS, getDiscColors, getListedItems, getShippingPause } from "@/app/(shop)/records/data";
import { feedEntries, feedXml } from "@/lib/google-feed";

// The product feed Google Merchant Center fetches once a day
// (https://curiouserrecords.com/google-feed.xml) to show the shop's records
// and posters in Google's free product listings. The path has a dot in it,
// so proxy.ts leaves it alone and it answers at the same address on every
// host; every link inside points at the shop.
//
// Read at request time and held at the CDN for ten minutes, so a sale or a
// price change reaches Google on its next fetch.
export const dynamic = "force-dynamic";

export async function GET() {
  // The away notice set on /admin/settings, if any: while it runs, every
  // item's delivery estimate stretches to its ship day (handlingDays).
  const [{ items, error }, colours, pause] = await Promise.all([
    getListedItems(PAGE_COLUMNS),
    getDiscColors(),
    getShippingPause(),
  ]);
  // A product missing from a fetch is removed from Google. If the catalog
  // can't be read, fail the fetch instead of sending an empty feed: Google
  // then keeps what it had and tries again.
  if (error) {
    return new Response("Feed unavailable", {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "600" },
    });
  }
  return new Response(feedXml(feedEntries(items, { colours, pause })), {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, s-maxage=600, stale-while-revalidate=3600",
    },
  });
}
