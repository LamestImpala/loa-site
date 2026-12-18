"use client";

import { ViewTransition, useSyncExternalStore } from "react";

/*
 * Page changes in the shop. Every shop link is a next/link, so moving
 * between pages is a client navigation inside a React transition, and
 * React runs it as a View Transition when a <ViewTransition> on the page
 * takes part. Browsers without the API, and reduced motion (shop.css),
 * keep the plain cut they had before.
 *
 * What moves (the CSS is under "page transitions" in shop.css):
 * - The new page fades in over the old one in about 200ms. Each page is
 *   two layers, the sky (hero or strip) and the garden wall with its
 *   sheet, and each fades on its own. The nav and footer don't fade
 *   (React keeps the document itself still), and the sky and garden sit
 *   in the same place on most pages, so they hold steady while the
 *   sheet's content changes.
 * - A record's cover lifts from its catalog card into place on its page,
 *   and back again.
 */

// One layer of a page. React fades a layer in or out only at the very top
// of the page (a <ViewTransition> inside an element that comes or goes
// with the page doesn't count), so KeyholeHero, ShopHero, CelestialBand
// and GardenWall each wrap their own outer element, which every shop page
// renders first.
// A freshly loaded page skips the fade in: React also runs one when a
// Suspense boundary reveals streamed content (the catalog's loading
// state), and that would hold up the first paint. useSyncExternalStore
// reads "not yet" while hydrating and "yes" for a page mounted later by a
// navigation.
const noSubscribe = () => () => {};
export function PageLayer({ children }: { children: React.ReactNode }) {
  const navigated = useSyncExternalStore(noSubscribe, () => true, () => false);
  return (
    <ViewTransition
      enter={navigated ? "shop-page-in" : "none"}
      exit="shop-page-out"
      default="none"
    >
      {children}
    </ViewTransition>
  );
}

// The links on a catalog card pass this, and only that navigation lifts
// the cover. Leaving a record page by the nav or the back button would fly
// it toward a card that is usually off screen, so there it just fades with
// the page.
export const COVER_LIFT = ["shop-cover-lift"];

// A cover that lifts between a catalog card and its item page. The name
// must be unique on a page: only the grid cards and the item page's main
// image carry it (not the "Just in" row, which repeats some covers).
export function CoverTransition({
  id,
  children,
}: {
  id: number;
  children: React.ReactNode;
}) {
  return (
    <ViewTransition
      name={`cover-${id}`}
      share={{ "shop-cover-lift": "shop-cover", default: "none" }}
      default="none"
    >
      {children}
    </ViewTransition>
  );
}
