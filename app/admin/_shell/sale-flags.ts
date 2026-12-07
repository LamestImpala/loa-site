"use client";

import { useSyncExternalStore } from "react";

// What was said to a buyer outside email. A reminder or an offer pasted
// into a Reddit chat, or a thank-you DM, leaves no row in the database,
// so the Sell page remembers when it handed one over: `said` by sale
// (the card's key), `thanked` by order id. Kept on this browser only. On
// another device the card simply offers the same message again.

const KEY = "cr-sale-flags-v1";
const KEEP_DAYS = 30;

export type SaleFlags = {
  said: Record<string, number>; // ms, by deal key
  thanked: Record<string, number>; // ms, by order id
};

const EMPTY: SaleFlags = { said: {}, thanked: {} };

let cache: SaleFlags = EMPTY;
let loaded = false;
const listeners = new Set<() => void>();

const recent = (m: unknown, since: number): Record<string, number> =>
  m && typeof m === "object"
    ? Object.fromEntries(
        Object.entries(m as Record<string, unknown>).filter(
          (e): e is [string, number] => typeof e[1] === "number" && e[1] >= since
        )
      )
    : {};

function read(): SaleFlags {
  if (loaded) return cache;
  loaded = true;
  try {
    const raw = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as Partial<SaleFlags> | null;
    const since = Date.now() - KEEP_DAYS * 24 * 3600 * 1000;
    cache = raw ? { said: recent(raw.said, since), thanked: recent(raw.thanked, since) } : EMPTY;
  } catch {
    cache = EMPTY;
  }
  return cache;
}

function write(next: SaleFlags) {
  cache = next;
  loaded = true;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Private mode or a full store: the flag lasts until the page reloads.
  }
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Another tab wrote: read it afresh.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY) return;
    loaded = false;
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useSaleFlags(): SaleFlags {
  return useSyncExternalStore(subscribe, read, () => EMPTY);
}

// A message about this sale was handed over outside email, just now.
export function markSaid(dealKey: string) {
  const f = read();
  write({ ...f, said: { ...f.said, [dealKey]: Date.now() } });
}

// This paid order's buyer has been thanked outside email.
export function markThanked(orderId: number) {
  const f = read();
  write({ ...f, thanked: { ...f.thanked, [String(orderId)]: Date.now() } });
}
