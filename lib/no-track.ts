import { SHOP_HOST } from "./hosts.ts";

// "Don't count this device": the owner's own browsing stays out of the
// shop's visit counts (shop_visits, record_events) and Vercel Analytics.
//
// The admin lives on another domain than the shop, and browsers keep each
// domain's storage apart, so a flag set by the admin never reaches the
// shop. The owner opens a link on the shop's own domain instead, once per
// browser (/api/count-me), which sets this cookie. A cookie set by the
// server also outlasts Safari's seven-day limit on storage set by scripts.
export const NO_TRACK = "cr_no_track";

// Browsers cap a cookie's life at 400 days.
export const NO_TRACK_MAX_AGE = 400 * 24 * 60 * 60;

export const COUNT_ME_PATH = "/api/count-me";
export const DONT_COUNT_URL = `https://${SHOP_HOST}${COUNT_ME_PATH}?set=off`;

export const hasNoTrackCookie = (cookies: string | null | undefined) =>
  (cookies ?? "").split(";").some((c) => c.trim() === `${NO_TRACK}=1`);

// True in a browser that isn't counted. localStorage is the older flag: the
// admin still sets it on its own domain, which keeps the owner's visits to
// Late Onset Audiophile out of Vercel Analytics.
export function notCounted(): boolean {
  try {
    if (hasNoTrackCookie(document.cookie)) return true;
    return !!localStorage.getItem(NO_TRACK);
  } catch {
    return false; // storage blocked
  }
}
