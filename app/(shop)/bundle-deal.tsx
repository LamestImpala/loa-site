"use client";

import { createContext, useContext, useSyncExternalStore } from "react";
import { todayInPhoenix } from "@/lib/shipping-pause";
import { isBundleDealOnDay, type BundleDeal } from "@/lib/bundle-deal";

// The weekend bundle deal, read once in the shop frame and handed to the
// bundle bar and the buy sheet through context, like the away notice.
// Whether it is on is decided here in the browser, by today's date in
// Phoenix, so a cached page stops offering it at the end of the last day.

const BundleDealContext = createContext<BundleDeal | null>(null);

export function BundleDealProvider({
  deal,
  children,
}: {
  deal: BundleDeal | null;
  children: React.ReactNode;
}) {
  return <BundleDealContext.Provider value={deal}>{children}</BundleDealContext.Provider>;
}

// Today's date in Phoenix, checked once a minute so an open page notices
// midnight. The server answers "" (no deal), so the first paint never
// promises a discount the clock hasn't confirmed.
function subscribe(onChange: () => void) {
  const id = window.setInterval(onChange, 60_000);
  return () => window.clearInterval(id);
}
const phoenixDay = () => todayInPhoenix();
const serverDay = () => "";

export function useBundleDealOn(): boolean {
  const deal = useContext(BundleDealContext);
  const today = useSyncExternalStore(subscribe, phoenixDay, serverDay);
  return isBundleDealOnDay(deal, today);
}
