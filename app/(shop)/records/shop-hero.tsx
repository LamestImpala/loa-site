import { preload } from "react-dom";
import { CelestialArt } from "./celestial-art";
import { HeroLogo } from "./logo-zoom";
import { PageLayer } from "../page-transitions";
import { WarmBandArt } from "./warm-band-art";

// The garden wall is a CSS background, which the browser only finds once
// the stylesheet has loaded and the page is laid out. On tablet-width
// screens it fills the margins of the first screen, so its AVIF (the file
// shop.css picks there; same path and 641px break) is preloaded to start
// with the fonts. Not on phones: the garden is a thin band there, and its
// bytes would hold up the hero art and the covers. Not from 1024px up
// either: the wall is plain paper there (shop.css, same break), and only
// the footer still draws the garden, far down the page. Nor the celestial
// strip: it is 40px tall, and Next renders the 404 (which has one) on
// every page, so its preload went out on the home page too.
function preloadGarden() {
  preload("/images/brand/garden-indigo-1536.avif", {
    as: "image",
    type: "image/avif",
    media: "(min-width: 641px) and (max-width: 1023.98px)",
  });
}

// The title band shared by Posters and Equipment (the Records home page
// has its own title page, keyhole-hero.tsx): the emblem and a few lines of
// copy on the night sky at left, a strip of the celestial-observatory
// engraving at right (on top, on phones). It is a
// band, not a title page, so the listings start on the first screen; the
// introduction and buying terms sit under them (buying-terms.tsx). The
// emblem stays off the art, which is too busy (moon, armillary, rabbit) to
// carry it without a fight. Clicking it opens it full size to zoom in.
export function ShopHero({ children }: { children: React.ReactNode }) {
  return (
    <PageLayer>
      <div className="shop-hero-band">
        <header className="shop-hero">
          <div className="shop-hero-copy">
            <HeroLogo />
            {children}
          </div>
          {/* Decorative scene: a single engraving, never tiled, drifting slowly. */}
          <CelestialArt />
        </header>
        <WarmBandArt />
      </div>
    </PageLayer>
  );
}

// The pages without the hero (a record, the reviews, a missing page): a
// thin strip of the same celestial engraving under the nav, so they open
// on the home page's sky without pushing the cover and price down. Still
// and decorative: no motion controller, just a CSS background.
export function CelestialBand() {
  return (
    <PageLayer>
      <div className="shop-celestial-band" aria-hidden="true" />
    </PageLayer>
  );
}

// Wraps everything below the hero: the wall, with the listings on an ivory
// sheet in front of it. The wall is the midnight-garden wallpaper up to
// 1023px wide and plain warm paper from 1024px (shop.css).
export function GardenWall({ children }: { children: React.ReactNode }) {
  preloadGarden();
  return (
    <PageLayer>
      <div className="shop-garden">
        {/* The engraving: one screen tall, pinned behind the sheet as it
            scrolls past, so it stays in the margins all the way down (and
            stops at the wall's bottom edge, short of the footer). Not
            drawn from 1024px up. */}
        <div className="shop-garden-art" aria-hidden="true" />
        <div className="shop-garden-sheet">{children}</div>
      </div>
    </PageLayer>
  );
}
