"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import { CoverTransition } from "../../page-transitions";
import {
  FREE_SHIPPING_MIN,
  POSTER_TUBE_RATE,
  SHIPPING_PER_PARCEL,
} from "@/lib/records";
import { cleanDiscogsName, discogsUrl, dropPct, isOnHold, isReduced } from "@/lib/record-info";
import { KIND_PLURALS, itemName, kindOf } from "@/lib/items";
import type { DbRecord } from "@/lib/supabase";
import { withFigures } from "../figures";
import {
  BundleBar,
  BundleToggle,
  BuyDialog,
  PhotoLightbox,
  initials,
  tintFor,
  track,
  buyAction,
  useBundle,
  type BuySheet,
  type LightboxState,
} from "../shop-ui";

// Photos of the actual copy when there are any; otherwise the Discogs stock
// cover, labelled as such so nobody mistakes it for this copy. Posters and
// gear have no stock image — only photos, or a placeholder until there are.
export function RecordGallery({ record: r }: { record: DbRecord }) {
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);
  const [active, setActive] = useState(0);
  const kind = kindOf(r);
  const photos = r.photo_urls ?? [];
  const actual = photos.length > 0;
  const shown = actual ? photos[active] : kind === "record" ? r.cover_image : "";
  const tint = tintFor(r.artist);
  const alt = `${itemName(r.artist, r.title)}${actual ? `, photo ${active + 1} of ${photos.length}` : ", stock cover"}`;

  function open(index: number) {
    track(r.id, "photo_open");
    setLightbox({ record: r, index });
  }

  return (
    <div className={`rp-gallery kind-${kind}`}>
      <div
        className="rp-gallery-main"
        style={shown ? undefined : { background: tint.bg }}
      >
        {shown ? (
          actual ? (
            <button
              type="button"
              className="rp-gallery-zoom"
              onClick={() => open(active)}
              aria-label={`Enlarge photo ${active + 1} of ${photos.length}`}
            >
              <CoverTransition id={r.id}>
                <Image
                  src={shown}
                  alt={alt}
                  width={900}
                  height={900}
                  sizes="(min-width: 900px) 480px, 100vw"
                  priority
                />
              </CoverTransition>
            </button>
          ) : (
            <CoverTransition id={r.id}>
              <Image
                src={shown}
                alt={alt}
                width={900}
                height={900}
                sizes="(min-width: 900px) 480px, 100vw"
                priority
              />
            </CoverTransition>
          )
        ) : (
          <span className="initials" style={{ color: tint.text }}>
            {initials(r.artist)}
          </span>
        )}
      </div>
      {photos.length > 1 ? (
        <div className="rp-gallery-thumbs">
          {photos.map((url, i) => (
            <button
              key={url}
              type="button"
              className={i === active ? "is-active" : ""}
              aria-label={`Show photo ${i + 1}`}
              aria-pressed={i === active}
              onClick={() => setActive(i)}
            >
              <Image src={url} alt="" width={150} height={150} sizes="80px" />
            </button>
          ))}
        </div>
      ) : null}
      <p className="rp-gallery-caption">
        {actual
          ? `${kind === "record" ? "Actual copy" : "Actual item"} pictured: ${photos.length} photo${photos.length === 1 ? "" : "s"}. Tap to enlarge.`
          : kind === "record"
            ? "Stock cover from Discogs, not this copy. Want photos of the actual record? Ask in your request."
            : "Photos coming. Ask in your request and I'll send some."}
      </p>
      <PhotoLightbox state={lightbox} onChange={setLightbox} />
    </div>
  );
}

// Price, the all-in total, and the buy actions. Also hosts the bundle bar
// and the request sheet, shared with the catalog through localStorage.
export function RecordBuyBox({
  record: r,
  bundleCandidates,
  redditPostUrl,
}: {
  record: DbRecord;
  bundleCandidates: DbRecord[];
  redditPostUrl: string;
}) {
  const [sheet, setSheet] = useState<BuySheet | null>(null);
  const [liveMessage, setLiveMessage] = useState("");
  const bundle = useBundle(bundleCandidates);
  const kind = kindOf(r);
  const held = isOnHold(r) && !r.sold;
  const reduced = isReduced(r) && !r.sold;
  const inBundle = bundle.has(r.id);
  const buy = buyAction(r, bundle.selectedRecords);
  // What adding this item does to shipping, given what's already bundled —
  // counted among items of the same kind, since each kind ships its own way.
  const othersInBundle = bundle.selectedRecords.filter(
    (x) => x.id !== r.id && kindOf(x) === kind
  ).length;
  const countWithThis = othersInBundle + 1;
  const shipNote =
    kind === "record"
      ? countWithThis >= FREE_SHIPPING_MIN
        ? `Ships free with the ${othersInBundle} other record${othersInBundle === 1 ? "" : "s"} in your bundle.`
        : `+ $${SHIPPING_PER_PARCEL} USPS Media Mail. Bundle ${FREE_SHIPPING_MIN - countWithThis} more and shipping is free.`
      : kind === "poster"
        ? othersInBundle > 0
          ? `Rolls into the same $${POSTER_TUBE_RATE} tube as the ${othersInBundle} other poster${othersInBundle === 1 ? "" : "s"} in your bundle, so no extra shipping.`
          : `+ $${POSTER_TUBE_RATE} shipping in a sturdy tube. Add more posters and they share it.`
        : "Shipping is quoted after you request: boxed, or free local pickup in Phoenix.";

  const closeSheet = useCallback(
    (sentBundle: boolean) => {
      if (sentBundle) bundle.clear();
      setSheet(null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  // A bar pinned to the bottom of the screen carries the price and buy
  // button while the in-page button is out of view. One component, one set
  // of handlers, both widths.
  // Phones: the button sits below the cover, off the first screen. Off
  // screen is the starting assumption, which is true at load on a phone, so
  // the server's HTML already has the bar.
  // Desktop (shop.css: .is-desk): the button starts on screen and scrolls
  // away as the buyer reads down the condition and tracklist. The bar waits
  // for the observer's first answer (no flash at load), and steps aside
  // before the related records' "See all" rows reach it, so it never covers
  // those links (or the footer).
  const buyRef = useRef<HTMLButtonElement | null>(null);
  const [buyInView, setBuyInView] = useState(false);
  const [observed, setObserved] = useState(false);
  const [pastEnd, setPastEnd] = useState(false);
  const canBuy = !r.sold && !held;
  useEffect(() => {
    const el = buyRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        setBuyInView(entry.isIntersecting);
        setObserved(true);
      },
      { threshold: 0.5 }
    );
    io.observe(el);
    // Where the desktop bar stops: the related records (each section opens
    // with its "See all" row) and the footer, which together run to the end
    // of the page. Any of them within a bar's height of the bottom of the
    // screen means the buyer has reached them. Watching what is on screen,
    // rather than whether the row is above or below, stays right after a
    // jump (Home, End, back) that skips past without crossing.
    const ends = [
      ...(el.closest(".rp")?.querySelectorAll(".rp-related") ?? []),
      ...document.querySelectorAll(".shop-footer"),
    ];
    const onScreen = new Set<Element>();
    const endIo = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) onScreen.add(e.target);
          else onScreen.delete(e.target);
        }
        setPastEnd(onScreen.size > 0);
      },
      { rootMargin: "0px 0px -96px 0px" }
    );
    ends.forEach((x) => endIo.observe(x));
    return () => {
      io.disconnect();
      endIo.disconnect();
    };
  }, [canBuy]);
  // One bar at a time: once the bundle has something in it, its own bar
  // (BundleBar, below) takes the bottom of the screen.
  const showBuyBar =
    canBuy && !buyInView && bundle.selectedRecords.length === 0;
  const deskBar = observed && !pastEnd;
  const barShipNote =
    kind === "record"
      ? `+ $${SHIPPING_PER_PARCEL} shipping`
      : kind === "poster"
        ? `+ $${POSTER_TUBE_RATE} shipping`
        : "+ shipping, quoted";

  return (
    <div className="rp-buy">
      <div className="rp-price-row">
        {r.sold ? null : reduced ? (
          <>
            <span className="record-prev-price">${r.prev_price}</span>
            <span className="record-price">${r.price}</span>
            <span className="tag tag-accent-2">
              Drink me · ↓ {dropPct(r)}% since yesterday
            </span>
          </>
        ) : (
          <span className="record-price">${r.price}</span>
        )}
      </div>

      {r.sold ? (
        <>
          <button className="btn btn-secondary btn-block" disabled>
            Sold: gone down the rabbit hole
          </button>
          <p className="rp-buy-note">
            This one has found a new home. The {KIND_PLURALS[kind]} below are
            still on the shelf.
          </p>
        </>
      ) : held ? (
        <p className="record-hold-note">
          On hold for another buyer. Check back in case it falls through.
        </p>
      ) : (
        <>
          <p className="rp-buy-note">{shipNote}</p>
          <button
            ref={buyRef}
            type="button"
            className="btn btn-primary btn-block"
            onClick={() => setSheet(buy.sheet)}
          >
            {buy.label}
          </button>
          <BundleToggle inBundle={inBundle} onToggle={() => bundle.toggle(r.id)} />
          <p className="rp-buy-fine">
            No account needed. Pay by PayPal invoice, and I cover the fee.
          </p>
        </>
      )}

      {showBuyBar ? (
        <div
          className={`rp-buybar${deskBar ? " is-desk" : ""}`}
          role="region"
          aria-label="Price and buying"
        >
          <div className="shop-shell rp-buybar-inner">
            <span className="rp-buybar-name">
              <span className="rp-buybar-artist">{cleanDiscogsName(r.artist)}</span>
              <span className="rp-buybar-title">{withFigures(r.title)}</span>
            </span>
            <span className="rp-buybar-price">
              <span className="record-price">${r.price}</span>
              <span className="rp-buybar-ship">{barShipNote}</span>
            </span>
            <button
              type="button"
              className="record-select rp-buybar-add"
              onClick={() => bundle.toggle(r.id)}
            >
              <span className="rp-buybar-add-short">+ Bundle</span>
              <span className="rp-buybar-add-long">+ Add to bundle</span>
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setSheet({ kind: "single", record: r })}
            >
              Request to buy
            </button>
          </div>
        </div>
      ) : null}
      <BundleBar
        records={bundle.selectedRecords}
        onRequest={() => setSheet({ kind: "bundle" })}
        onClear={bundle.clear}
      />
      <BuyDialog
        sheet={sheet}
        bundleRecords={bundle.selectedRecords}
        redditPostUrl={redditPostUrl}
        onClose={closeSheet}
        onRemove={bundle.remove}
        announce={setLiveMessage}
      />
      <span className="visually-hidden" aria-live="polite">
        {liveMessage}
      </span>
    </div>
  );
}

export function DiscogsLink({ record: r }: { record: DbRecord }) {
  return (
    <a
      href={discogsUrl(r)}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => track(r.id, "discogs_click")}
    >
      {r.discogs_release_id ? "This pressing on Discogs ↗" : "Search Discogs ↗"}
    </a>
  );
}
