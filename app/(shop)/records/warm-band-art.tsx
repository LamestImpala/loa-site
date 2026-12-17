"use client";

import { useEffect } from "react";

// Posters and Equipment draw the sky from their title band's own image,
// and the Records home page (keyhole-hero.tsx) has no sky at all. The
// pages a shopper goes to next (a record, the
// reviews, returns) draw a thin strip of it from a separate file, a CSS
// background the browser only asks for once the new page is on screen, so
// the strip showed bare navy for a moment after every click. Once the page
// has loaded and gone quiet, this fetches that file, so the strip is in
// the cache before the click. Same files and 640px break as
// .shop-celestial-band in shop.css; every browser the shop supports reads
// AVIF, which image-set() there picks first.
const BAND_ART = {
  phone: "/images/brand/celestial-800.avif",
  wide: "/images/brand/celestial-1536.avif",
};

export function WarmBandArt() {
  useEffect(() => {
    // A phone on a slow link, or with data saver on, skips it.
    const conn = (navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }).connection;
    if (conn?.saveData || /2g/.test(conn?.effectiveType ?? "")) return;
    let timer = 0;
    let idle = 0;
    const warm = () => {
      const src = matchMedia("(max-width: 640px)").matches
        ? BAND_ART.phone
        : BAND_ART.wide;
      const img = new Image();
      img.decoding = "async";
      img.src = src;
    };
    const later = () => {
      // Safari has no requestIdleCallback; a short delay does the same job.
      if (typeof requestIdleCallback === "function") {
        idle = requestIdleCallback(warm, { timeout: 4000 });
      } else {
        timer = setTimeout(warm, 1500) as unknown as number;
      }
    };
    if (document.readyState === "complete") later();
    else addEventListener("load", later, { once: true });
    return () => {
      removeEventListener("load", later);
      clearTimeout(timer);
      if (idle) cancelIdleCallback(idle);
    };
  }, []);
  return null;
}
