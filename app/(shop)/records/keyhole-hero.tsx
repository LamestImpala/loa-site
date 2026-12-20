import { SectionLink } from "../section-link";
import Image from "next/image";
import { PageLayer } from "../page-transitions";
import { WarmBandArt } from "./warm-band-art";

// The Records home page's title page: the shop's name as a two-line
// headline and a few lines of copy at left, and one still illustration at
// right (on top, under 800px): the White Rabbit climbing through a keyhole
// at the centre of a record. Posters and Equipment keep the shared title
// band (ShopHero in shop-hero.tsx).
//
// The art is one approved square, shown whole: never cropped, recoloured,
// animated or written over. Its own ground is the hero's navy
// (--keyhole-ink in shop.css), and a soft mask fades its outer edge, so no
// square shows. It is the page's largest paint, so it is preloaded at
// high priority; it is a plain <img> in the server HTML, so it shows
// without JavaScript.
//
// `rating` is the home page's live review line (page.tsx); nothing here is
// a fixed number.
export function KeyholeHero({ rating }: { rating?: React.ReactNode }) {
  return (
    <PageLayer>
      <section className="shop-keyhole" aria-labelledby="keyhole-heading">
        <div className="shop-keyhole-stage">
          <div className="shop-keyhole-copy">
            <p className="shop-keyhole-place">
              Independent vinyl shop&nbsp;&nbsp;/&nbsp;&nbsp;Phoenix, AZ
            </p>
            <h1 id="keyhole-heading">
              Curiouser <em>and curiouser.</em>
            </h1>
            <p className="shop-keyhole-note">
              My record collection got away from me. I play-grade every record
              and round down when it&rsquo;s close.
            </p>
            <div className="shop-keyhole-actions">
              <SectionLink className="shop-keyhole-browse" href="#records">
                Browse the records <span aria-hidden="true">↓</span>
              </SectionLink>
              {rating}
            </div>
          </div>
          <Image
            className="shop-keyhole-art"
            src="/images/brand/keyhole-1254.webp"
            alt="The White Rabbit climbs toward a sunlit garden through a keyhole in the center of a vinyl record."
            width={1254}
            height={1254}
            preload
            fetchPriority="high"
            // Above the default 75, which blurred the grooves (the allowed
            // values are in next.config.ts).
            quality={90}
            // The widths .shop-keyhole-art draws at (shop.css): beside the
            // copy from 800px, above it below that.
            sizes="(max-width: 799px) min(74vw, 304px), min(43vw, 624px)"
            draggable={false}
          />
        </div>
        {/* Fetches the sky strip the next page opens on, once this one is
            idle (the old title band did the same). */}
        <WarmBandArt />
      </section>
    </PageLayer>
  );
}
