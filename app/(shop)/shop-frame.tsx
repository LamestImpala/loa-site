// The shop's page frame: its type, nav, notice, footer and stylesheet.
// layout.tsx wraps every shop page in it, and app/global-not-found.tsx wraps
// the shop's 404 in it, so an unknown address still looks like the shop.
import {
  Alice,
  IM_Fell_English,
  IM_Fell_English_SC,
  Libre_Caslon_Text,
} from "next/font/google";
import Image from "next/image";
import Link from "next/link";
import { GRADES, isReduced } from "@/lib/record-info";
import { kindOf } from "@/lib/items";
import { SELLER_INFO } from "@/lib/records";
import "./celestial-motion.css";
import "./shop.css";
import VisitTracker from "./visit-tracker";
import ShopNavLinks from "./shop-nav-links";
import SkipLink from "./skip-link";
import { ShippingPauseBanner, ShippingPauseProvider } from "./shipping-pause";
import { BundleDealProvider } from "./bundle-deal";
import { getBundleDeal, getListedItems, getShippingPause } from "./records/data";

// IM Fell: 17th-century English types, close kin to the Tenniel-era books
// the Wonderland look borrows from. Roman and italic for display, the
// small-caps cut for labels.
const fell = IM_Fell_English({
  weight: "400",
  style: "normal",
  subsets: ["latin"],
  variable: "--font-fell",
});
// The italic is declared on its own so it isn't preloaded: few pages set
// any (the home page's tagline does), and on a slow phone its 57 KB held
// up the first paint of every page. It is the same "IM Fell English"
// family, so --font-fell picks it up for italic text; the browser fetches
// it when italic first shows.
const fellItalic = IM_Fell_English({
  weight: "400",
  style: "italic",
  subsets: ["latin"],
  preload: false,
  // Only so the face is on the page: nothing reads this variable.
  variable: "--font-fell-italic",
});

const fellSC = IM_Fell_English_SC({
  weight: "400",
  subsets: ["latin"],
  variable: "--font-fell-sc",
});

const alice = Alice({
  weight: "400",
  subsets: ["latin"],
  variable: "--font-alice",
});

// Prices only. IM Fell and Alice both draw old-style figures, where 1 is a
// small-cap I and 0 a lowercase o, so "$15" read as "$I5" on a phone and
// the digits stood half the height of the type. Caslon cut his types after
// the Fell ones and his figures stand full height.
const caslon = Libre_Caslon_Text({
  weight: "400",
  subsets: ["latin"],
  variable: "--font-caslon",
});

export async function ShopFrame({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [pause, deal, { items }] = await Promise.all([
    getShippingPause(),
    getBundleDeal(),
    getListedItems(),
  ]);
  // Posters and Equipment leave the nav and the footer while they have
  // nothing for sale, and come back with the first listing.
  const forSale = items.filter((r) => !r.sold);
  const emptyKinds = (["poster", "gear"] as const).filter(
    (kind) => !forSale.some((r) => kindOf(r) === kind)
  );
  // The footer only explains "Drink me" tags while one is showing.
  const hasDrops = forSale.some((r) => isReduced(r));
  return (
    <div
      className={`shop ${fell.variable} ${fellItalic.variable} ${fellSC.variable} ${alice.variable} ${caslon.variable}`}
    >
      <SkipLink />
      <nav className="shop-nav">
        <Link
          className="shop-nav-home"
          href="/"
          aria-label="Curiouser Records home"
        >
          <Image
            src="/images/brand/logo-192.webp"
            alt=""
            width={192}
            height={192}
            sizes="56px"
            className="shop-nav-logo"
          />
        </Link>
        <div className="shop-nav-brand">
          Curiouser <span>Records</span>
        </div>
        <ShopNavLinks empty={emptyKinds} />
        <div style={{ flex: 1 }} />
        <a
          className="shop-nav-email"
          href={`mailto:${SELLER_INFO.contactEmail}`}
        >
          {SELLER_INFO.contactEmail}
        </a>
      </nav>
      <div className="shop-rule" aria-hidden />
      <ShippingPauseBanner pause={pause} />

      <main id="main" tabIndex={-1}>
        <ShippingPauseProvider pause={pause}>
          <BundleDealProvider deal={deal}>{children}</BundleDealProvider>
        </ShippingPauseProvider>
      </main>
      <VisitTracker />

      <div className="shop-rule" aria-hidden />
      <footer className="shop-footer">
        <div className="shop-footer-inner">
          <div className="shop-footer-about">
            <h2>About the seller</h2>
            <p>
              I&rsquo;m a late-onset audiophile in Phoenix thinning out a
              collection that got away from me. Everything is play-graded under
              good light to the Goldmine standard, and when I&rsquo;m torn
              between two grades I use the lower one. Prices track Discogs daily
              {hasDrops ? (
                <>, so the &ldquo;Drink me&rdquo; drops are genuine.</>
              ) : (
                "."
              )}
            </p>
            <p>
              {SELLER_INFO.guarantee} <Link href="/returns">Return policy</Link>
            </p>
          </div>
          <div className="shop-footer-grades">
            <div className="head">Grade cheat-sheet</div>
            {/* Two columns beside "About the seller" on a wide screen, so
                the nine grades end about where the story does. */}
            <div className="shop-footer-grades-list">
              {GRADES.map((g) => (
                <div key={g.code}>
                  <strong>{g.code}</strong>: {g.meaning}
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="shop-footer-bottom">
          {/* The shop's pages as a row of links, each with a full-height
              hit area; the dots between them are decoration. */}
          <nav className="shop-footer-links" aria-label="Shop pages">
            {[
              { href: "/", label: "Records" },
              ...(emptyKinds.includes("poster")
                ? []
                : [{ href: "/posters", label: "Posters" }]),
              ...(emptyKinds.includes("gear")
                ? []
                : [{ href: "/equipment", label: "Equipment" }]),
              { href: "/reviews", label: "Reviews" },
              { href: "/returns", label: "Returns" },
            ].map((l) => (
              <Link key={l.href} href={l.href}>
                {l.label}
              </Link>
            ))}
          </nav>
          <p>
            curiouserrecords.com ·{" "}
            <a href={`mailto:${SELLER_INFO.contactEmail}`}>
              {SELLER_INFO.contactEmail}
            </a>{" "}
            ·{" "}
            <a
              href={SELLER_INFO.instagramUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Instagram: Curiouser Records (opens in a new tab)"
            >
              Instagram
            </a>{" "}
            · © {new Date().getFullYear()}
          </p>
        </div>
      </footer>
    </div>
  );
}
