"use client";

import { createContext, useContext, useState } from "react";
import {
  formatDayRange,
  shippingPauseSentence,
  type ShippingPause,
} from "@/lib/shipping-pause";

// The away notice, read once in the shop layout and handed to whoever needs
// it: the banner under the nav, and BuyDialog (through context, so it
// doesn't have to ride a prop through every page and client component the
// way redditPostUrl does).

const ShippingPauseContext = createContext<ShippingPause | null>(null);

export function ShippingPauseProvider({
  pause,
  children,
}: {
  pause: ShippingPause | null;
  children: React.ReactNode;
}) {
  return (
    <ShippingPauseContext.Provider value={pause}>{children}</ShippingPauseContext.Provider>
  );
}

export function useShippingPause(): ShippingPause | null {
  return useContext(ShippingPauseContext);
}

// The notice is the lib's sentence, word for word. Narrow phones show its
// first sentence ("Heads up: I'm away Dec 3–6.") on one line, and the rest
// (when it ships, and any note) on a tap; from 400px the rest takes a second
// line, and wider screens read it as one line (shop.css).
export function ShippingPauseBanner({ pause }: { pause: ShippingPause | null }) {
  const [open, setOpen] = useState(false);
  if (!pause) return null;
  const sentence = shippingPauseSentence(pause);
  const head = `Heads up: I'm away ${formatDayRange(pause.from, pause.until)}.`;
  const rest = sentence.startsWith(head) ? sentence.slice(head.length).trim() : "";
  if (!rest) {
    return (
      <p className="shop-notice" role="note">
        {sentence}
      </p>
    );
  }
  return (
    <p className={`shop-notice${open ? " is-open" : ""}`} role="note">
      <span className="shop-notice-head">{head}</span>{" "}
      <span className="shop-notice-rest" id="shop-notice-rest">
        {rest}
      </span>
      <button
        type="button"
        className="shop-notice-more"
        aria-expanded={open}
        aria-controls="shop-notice-rest"
        onClick={() => setOpen((o) => !o)}
      >
        {open ? "Less" : "When it ships"}
      </button>
    </p>
  );
}
