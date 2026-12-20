"use client";

/*
 * Client pieces shared by the catalog grid (records-client.tsx) and the
 * per-record page (r/[slug]): interest tracking, the bundle (kept in
 * localStorage so it survives a refresh and the trip to a record page),
 * the bundle bar, the "Request to buy" sheet and the photo lightbox.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Image from "next/image";
import {
  SELLER_INFO,
  bundleBreakdown,
  makeRefCode,
} from "@/lib/records";
import { isOnHold } from "@/lib/record-info";
import {
  KIND_LABELS,
  bundleKindSummary,
  itemSpecLine,
  itemSubtitle,
  kindOf,
  shippingFor,
  type ShippingQuote,
  itemName,
  SHIP_TO_RULE,
} from "@/lib/items";
import type { DbRecord } from "@/lib/supabase";
import { notCounted } from "@/lib/no-track";
import { landingCampaign, landingReferrer } from "@/lib/track";
import { shippingPauseSentence, shippingPauseShort } from "@/lib/shipping-pause";
import { useShippingPause } from "../shipping-pause";
import { useBundleDealOn } from "../bundle-deal";
import {
  bundleBarNote,
  bundleDealLine,
  bundleDealHint,
  formatDollars,
} from "@/lib/bundle-deal";
import { withFigures } from "./figures";

// ── Interest tracking ────────────────────────────────────────────────────

export type TrackEvent = "photo_open" | "discogs_click" | "bundle_add" | "buy_request";
// Suppress repeat interest events within a page load; cross-visit repeats are
// absorbed by distinct-session counting on the admin side.
const sentEvents = new Set<string>();

function trackingSessionId(): string {
  let sid = localStorage.getItem("cr_session_id");
  if (!sid) {
    sid = crypto.randomUUID();
    localStorage.setItem("cr_session_id", sid);
  }
  return sid;
}

export function track(recordId: number, event: TrackEvent) {
  try {
    // The owner's own browsing doesn't count.
    if (notCounted()) return;
    const key = `${recordId}:${event}`;
    if (event !== "buy_request") {
      if (sentEvents.has(key)) return;
      sentEvents.add(key);
    }
    sendTrack({ record_id: recordId, event, session_id: trackingSessionId() });
  } catch {
    // Tracking must never break the shop.
  }
}

// Paths already logged this page load; client-side navigation back to a page
// doesn't count it twice, a reload does (distinct sessions absorb that).
const sentVisits = new Set<string>();

// Logs one shop page load so "Interest by day" counts shoppers who browse
// without clicking anything. `path` is under the /records namespace.
export function trackVisit(path: string) {
  try {
    if (notCounted()) return;
    if (sentVisits.has(path)) return;
    const first = sentVisits.size === 0;
    sentVisits.add(path);
    const recordId = Number(/^\/records\/[rpe]\/(\d+)/.exec(path)?.[1]) || undefined;
    // Only the session's landing page carries where it came from.
    const referrerHost = first
      ? landingReferrer(location.search, document.referrer, location.hostname)
      : undefined;
    sendTrack({
      event: "visit",
      path,
      record_id: recordId,
      referrer_host: referrerHost,
      campaign: first ? landingCampaign(location.search) : undefined,
      session_id: trackingSessionId(),
    });
  } catch {
    // Tracking must never break the shop.
  }
}

// Views already logged this page load.
const sentViews = new Set<string>();

// Logs that a shopper is browsing in a view other than the default covers
// grid, so it can be seen whether anyone finds the crate. Saved as a page
// visit under /records/view/<view>: "Interest by day" counts sessions, not
// rows, so these never inflate it.
export function trackView(view: "full" | "crate") {
  try {
    if (notCounted()) return;
    if (sentViews.has(view)) return;
    sentViews.add(view);
    sendTrack({
      event: "visit",
      path: `/records/view/${view}`,
      session_id: trackingSessionId(),
    });
  } catch {
    // Tracking must never break the shop.
  }
}

function sendTrack(body: Record<string, unknown>) {
  const payload = JSON.stringify(body);
  // sendBeacon survives the new-tab navigation on "Request to buy".
  const blob = new Blob([payload], { type: "application/json" });
  if (!navigator.sendBeacon?.("/api/track", blob)) {
    fetch("/api/track", {
      method: "POST",
      body: payload,
      keepalive: true,
      headers: { "Content-Type": "application/json" },
    }).catch(() => {});
  }
}

// ── Cover placeholders ───────────────────────────────────────────────────

export function initials(artist: string) {
  return artist
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
}

// Deterministic accent tint per artist so placeholder covers vary.
const TINTS = [
  { bg: "var(--color-accent-200)", text: "var(--color-accent-800)" },
  { bg: "var(--color-accent-2-200)", text: "var(--color-accent-2-800)" },
  { bg: "var(--color-neutral-200)", text: "var(--color-neutral-800)" },
  { bg: "var(--color-accent-300)", text: "var(--color-accent-900)" },
  { bg: "var(--color-accent-2-300)", text: "var(--color-accent-2-900)" },
  { bg: "var(--color-neutral-300)", text: "var(--color-neutral-900)" },
];

export function tintFor(artist: string) {
  let h = 0;
  for (const ch of artist) h = (h * 31 + ch.charCodeAt(0)) % 997;
  return TINTS[h % TINTS.length];
}

export function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function onBackdropClick(
  e: React.MouseEvent<HTMLDialogElement>,
  close: () => void
) {
  if (e.target === e.currentTarget) close();
}

// Native <dialog> drives focus trapping and Esc; this keeps it in step
// with React state.
function useModal(open: boolean) {
  const ref = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);
  return ref;
}

// ── Bundle (localStorage-backed, shared across pages and tabs) ───────────

const BUNDLE_KEY = "cr_bundle";
const EMPTY: readonly number[] = [];
let bundleCache: { raw: string | null; ids: readonly number[] } = { raw: null, ids: EMPTY };
const bundleListeners = new Set<() => void>();

function readBundle(): readonly number[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(BUNDLE_KEY);
  } catch {
    return bundleCache.ids; // storage blocked — keep the in-memory bundle
  }
  if (raw === bundleCache.raw) return bundleCache.ids;
  let ids: number[] = [];
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) ids = parsed.filter((n) => Number.isSafeInteger(n));
  } catch {
    // Corrupt value — start over.
  }
  bundleCache = { raw, ids };
  return ids;
}

function writeBundle(ids: number[]) {
  const raw = JSON.stringify(ids);
  bundleCache = { raw, ids };
  try {
    localStorage.setItem(BUNDLE_KEY, raw);
  } catch {
    // Private mode etc. — the bundle still works for this page view.
  }
  bundleListeners.forEach((l) => l());
}

function subscribeBundle(listener: () => void) {
  bundleListeners.add(listener);
  // Another tab changed the bundle.
  const onStorage = (e: StorageEvent) => {
    if (e.key === BUNDLE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    bundleListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useBundle(records: DbRecord[]) {
  const ids = useSyncExternalStore(subscribeBundle, readBundle, () => EMPTY);
  const idSet = useMemo(() => new Set(ids), [ids]);
  // Derived from `records` so records that sell or go on hold fall out of
  // the bundle automatically.
  const selectedRecords = useMemo(
    () => records.filter((r) => idSet.has(r.id) && !r.sold && !isOnHold(r)),
    [records, idSet]
  );
  return {
    has: (id: number) => idSet.has(id),
    toggle: (id: number) => {
      const current = readBundle();
      if (current.includes(id)) writeBundle(current.filter((x) => x !== id));
      else {
        track(id, "bundle_add");
        writeBundle([...current, id]);
      }
    },
    remove: (id: number) => writeBundle(readBundle().filter((x) => x !== id)),
    clear: () => writeBundle([]),
    selectedRecords,
  };
}

// The "add to bundle" switch beside an item. Once the item is in, it turns
// quiet and says how to take it out again, so it can't be mistaken for the
// filled "Request" button it sits next to.
export function BundleToggle({
  inBundle,
  onToggle,
  className = "",
}: {
  inBundle: boolean;
  onToggle: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`record-select ${inBundle ? "is-selected" : ""} ${className}`}
      aria-pressed={inBundle}
      onClick={onToggle}
    >
      {inBundle ? (
        <>
          ✓ In your bundle
          <span className="record-select-remove">Remove</span>
        </>
      ) : (
        "+ Add to bundle"
      )}
    </button>
  );
}

// What the "Request" button beside an item sends, and what it says, given
// what is in the bundle. An item that is part of a bundle of several asks
// for the bundle (the buyer put them together to buy together); with other
// things bundled and this one left out, the button says it is for this one
// alone, so nobody sends one record thinking they sent the lot.
export function buyAction(
  record: DbRecord,
  bundleRecords: DbRecord[]
): { label: string; sheet: BuySheet } {
  const inBundle = bundleRecords.some((r) => r.id === record.id);
  if (inBundle && bundleRecords.length > 1) {
    return {
      label: `Request bundle (${bundleRecords.length})`,
      sheet: { kind: "bundle" },
    };
  }
  return {
    label:
      bundleRecords.length > 0 && !inBundle
        ? "Request just this one"
        : "Request to buy",
    sheet: { kind: "single", record },
  };
}

// What stands in for the buy buttons while another buyer has the item: it
// can still be asked for, on the understanding that it's pending sale. One
// at a time, never in a bundle, so a bundle's total is only ever things
// the buyer can have.
export function HeldRequest({ onRequest }: { onRequest: () => void }) {
  return (
    <>
      <p className="record-hold-note">
        On hold: pending sale to another buyer. You can still send a request,
        and I&rsquo;ll let you know if it falls through.
      </p>
      <button type="button" className="btn btn-secondary btn-block" onClick={onRequest}>
        Request anyway
      </button>
    </>
  );
}

// The fixed bar can wrap as the totals, shipping note or viewport change.
// Reserve its full height (including the safe area) below the footer links.
function measureBundleBar(bar: HTMLDivElement) {
  const shop = bar.closest<HTMLElement>(".shop");
  if (!shop) return;
  const observer = new ResizeObserver(() => {
    shop.style.setProperty("--shop-bundle-height", `${bar.offsetHeight}px`);
  });
  observer.observe(bar, { box: "border-box" });
  return () => {
    observer.disconnect();
    shop.style.removeProperty("--shop-bundle-height");
  };
}

export function BundleBar({
  records,
  onRequest,
  onClear,
}: {
  records: DbRecord[];
  onRequest: () => void;
  onClear: () => void;
}) {
  const dealOn = useBundleDealOn();
  if (records.length === 0) return null;
  const b = bundleBreakdown(records, 0, dealOn);
  return (
    <div
      ref={measureBundleBar}
      className="shop-bundle-bar"
      role="region"
      aria-label="Your bundle"
    >
      <div className="shop-shell shop-bundle-inner">
        <span className="shop-bundle-summary" aria-live="polite">
          {bundleKindSummary(records)} · ${b.subtotal}
          {shippingPhrase(b.shippingQuote)}
          {dealPhrase(b.deal)} <strong>= {formatDollars(b.total)}</strong>
        </span>
        <span className="shop-bundle-shipnote">{bundleBarNote(b.shippingQuote, dealOn)}</span>
        {/* Request sits at the right, where the item page's buy bar keeps
            "Request to buy": this bar takes that one's place, and a thumb
            already there must not land on Clear. The two travel as one
            group, so when the line is too short they wrap together and
            stay at the right. */}
        <div className="shop-bundle-actions">
          <button type="button" className="btn btn-ghost" onClick={onClear}>
            Clear
          </button>
          <button type="button" className="btn btn-primary" onClick={onRequest}>
            Request bundle ({records.length})
          </button>
        </div>
      </div>
    </div>
  );
}

// " + $6 shipping", " + free shipping", or the equipment caveat, for the
// bundle bar and the buy sheet's total line.
function shippingPhrase(q: ShippingQuote): string {
  if (q.shipping > 0) return q.gearQuoted ? ` + $${q.shipping} shipping, equipment extra` : ` + $${q.shipping} shipping`;
  return q.gearQuoted ? " + shipping quoted later" : " + free shipping";
}

// ", -$12 bundle deal" after the shipping phrase, when the deal applies.
// A plain hyphen for the minus: no long dashes in buyer text.
function dealPhrase(deal: number): string {
  return deal > 0 ? `, -${formatDollars(deal)} bundle deal` : "";
}

// ── Request to buy ───────────────────────────────────────────────────────

// DM for one record. The Ref line ties the DM to the order_requests row
// saved when the buyer clicks send, same as the bundle flow.
function singleRequestMessage(
  r: DbRecord,
  hasPost: boolean,
  refCode: string,
  pending: boolean
) {
  const kind = kindOf(r);
  const subject = `${KIND_LABELS[kind]} purchase: ${itemName(r.artist, r.title)}`;
  const commentLine = hasPost
    ? "\nI'll also comment on your Reddit post to confirm I sent this DM.\n"
    : "";
  const quote = shippingFor([r]);
  const subtitle = itemSubtitle(r);
  const spec = itemSpecLine(r);
  const totalLine = quote.gearQuoted
    ? `$${r.price} + shipping (quoted separately)`
    : `$${r.price} + $${quote.shipping} shipping = $${r.price + quote.shipping} total`;
  const pendingLine = pending
    ? "\nI know this one is pending sale. Please let me know if it falls through.\n"
    : "";
  const message = `Hi! I am interested in purchasing this ${kind === "record" ? "title" : "item"} from you:\n\n${r.artist} — ${r.title}\n${subtitle ? `${subtitle}\n` : ""}${spec ? `${spec} — ` : ""}$${r.price}\n${totalLine}\nRef: ${refCode}\n${pendingLine}${commentLine}\n(Found on https://curiouserrecords.com)\n\n`;
  return { subject, message };
}

// One combined DM for a bundle of records; parallels singleRequestMessage but drops
// the pressing line per record to keep the compose URL short. The Ref line
// ties the DM to the order_requests row saved when the buyer clicks send.
function combinedRequestMessage(
  list: DbRecord[],
  hasPost: boolean,
  refCode: string,
  dealOn: boolean
) {
  const allRecords = list.every((r) => kindOf(r) === "record");
  const subject = allRecords
    ? `Record purchase: ${list.length} records from your list`
    : `Purchase request: ${bundleKindSummary(list)} from your list`;
  const { lines, subtotal, shipping, shippingDetail, shippingNote, deal, total } =
    bundleBreakdown(list, 0, dealOn);
  const commentLine = hasPost
    ? "\nI'll also comment on your Reddit post to confirm I sent this DM.\n"
    : "";
  const dealLine = deal > 0 ? `${bundleDealLine(deal)}\n` : "";
  const message = `Hi! I am interested in purchasing these ${allRecords ? "titles" : "items"} from you:\n\n${lines.join(
    "\n"
  )}\n\nSubtotal: $${subtotal}\nShipping: $${shipping}${shippingDetail ? ` (${shippingDetail})` : ""}\n${shippingNote ? `${shippingNote}\n` : ""}${dealLine}Total: ${formatDollars(total)}\nRef: ${refCode}\n${commentLine}\n(Found on https://curiouserrecords.com)\n\n`;
  return { subject, message };
}

function composeUrl(subject: string, message?: string) {
  const base = `https://www.reddit.com/message/compose/?to=${SELLER_INFO.redditUsername}&subject=${encodeURIComponent(subject)}`;
  return message === undefined
    ? base
    : `${base}&message=${encodeURIComponent(message)}`;
}

// Fire-and-forget: save the request so /admin can load it by ref code. It
// goes through /api/order-request like the email form (the browser can't
// write to the table itself); the server revalidates ids and recomputes
// totals. Errors are swallowed because the DM must go out regardless
// (paste parser is the fallback). keepalive lets the save finish even if
// the buyer leaves the page for Reddit straight away. `onPending` hears
// about anything another buyer turned out to have already.
function persistOrderRequest(
  refCode: string,
  ids: number[],
  buyerUsername: string,
  onPending: (ids: number[]) => void
) {
  const buyer = buyerUsername.trim().replace(/^\/?u\//i, "");
  fetch("/api/order-request", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    keepalive: true,
    body: JSON.stringify({
      channel: "reddit",
      record_ids: ids,
      buyer_username: buyer || undefined,
      ref_code: refCode,
    }),
  })
    .then(async (res) => {
      if (!res.ok) {
        console.warn("order request not saved:", res.status);
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { pending?: number[] };
      if (body.pending?.length) onPending(body.pending);
    })
    .catch(() => console.warn("order request not saved: network error"));
}

// Fallback when the request endpoint is down: a plain email to the shop
// with the same list, which still reaches the admin's inbox.
function mailtoFallback(list: DbRecord[], dealOn: boolean) {
  const { lines, deal, total } = bundleBreakdown(list, 0, dealOn);
  const subject = `${list.length === 1 ? KIND_LABELS[kindOf(list[0])] : "Purchase"} request: ${list.length === 1 ? itemName(list[0].artist, list[0].title) : bundleKindSummary(list)}`;
  const dealLine = deal > 0 ? `${bundleDealLine(deal)}\n` : "";
  const body = `Hi! I'd like to buy:\n\n${lines.join("\n")}\n\n${dealLine}Total: ${formatDollars(total)}\n\n(Found on https://curiouserrecords.com)\n`;
  return `mailto:${SELLER_INFO.contactEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

// What the buyer is asking to purchase: one record, or the bundle.
export type BuySheet = { kind: "single"; record: DbRecord } | { kind: "bundle" };
type RequestMode = "email" | "reddit";
type EmailStatus =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "sent"; refCode: string; email: string }
  | { kind: "error"; message: string };

// The buy sheet quotes one record or the whole bundle with the same math the
// DM itself uses. `onClose(sentBundle)` tells the caller a bundle request
// went out, so it can empty the bundle — those records are spoken for.
export function BuyDialog({
  sheet,
  bundleRecords,
  redditPostUrl,
  onClose,
  onRemove,
  announce,
}: {
  sheet: BuySheet | null;
  bundleRecords: DbRecord[];
  redditPostUrl: string;
  onClose: (sentBundle: boolean) => void;
  // Takes one item out of the bundle (useBundle().remove), so a buyer can
  // drop a record here instead of hunting for it in the catalog.
  onRemove?: (id: number) => void;
  announce: (message: string) => void;
}) {
  // Optional Reddit handle typed on the buy sheet; saved with the request so
  // the admin doesn't have to retype it from the DM. In email mode the same
  // field is the buyer's name.
  const [buyerName, setBuyerName] = useState("");
  // How the buyer wants to send the request. Email is the default — no
  // account needed anywhere; the Reddit DM stays for r/VinylCollectors.
  const [requestMode, setRequestMode] = useState<RequestMode>("email");
  const [buyerEmail, setBuyerEmail] = useState("");
  const [buyerNote, setBuyerNote] = useState("");
  const [honeypot, setHoneypot] = useState("");
  const [emailStatus, setEmailStatus] = useState<EmailStatus>({ kind: "idle" });
  const [commentCopied, setCommentCopied] = useState(false);
  const [messageCopied, setMessageCopied] = useState(false);
  // Items the server said another buyer has, when this page didn't know:
  // it was loaded before they asked.
  const [takenIds, setTakenIds] = useState<readonly number[]>([]);

  const items = sheet?.kind === "single" ? [sheet.record] : bundleRecords;
  const ref = useModal(!!sheet && items.length > 0);
  // The deal only ever applies to a bundle: a single record can't reach 4.
  const dealOn = useBundleDealOn() && sheet?.kind === "bundle";
  const quote = bundleBreakdown(items, 0, dealOn);
  const hasPost = Boolean(redditPostUrl);
  const pause = useShippingPause();
  // Pending sale: someone else asked first. The request still goes through,
  // as next in line.
  const pending = items.filter((r) => isOnHold(r) || takenIds.includes(r.id));
  const allPending = pending.length > 0 && pending.length === items.length;
  const pendingText = allPending
    ? items.length === 1
      ? "This one is pending sale to another buyer."
      : "These are pending sale to other buyers."
    : `Pending sale to another buyer: ${pending.map((r) => itemName(r.artist, r.title)).join("; ")}.`;
  // Only a bundle of several, and only before it is sent: the last item
  // stays (Close leaves the sheet), and a sent request is what it is.
  const canRemove =
    !!onRemove && sheet?.kind === "bundle" && items.length > 1 && emailStatus.kind === "idle";

  function close() {
    const sentBundle = emailStatus.kind === "sent" && sheet?.kind === "bundle";
    if (emailStatus.kind !== "sending") setEmailStatus({ kind: "idle" });
    setTakenIds([]);
    onClose(sentBundle);
  }

  // A bundle sheet with nothing left in it has nothing to sell.
  useEffect(() => {
    if (sheet?.kind === "bundle" && bundleRecords.length === 0) onClose(false);
  }, [sheet, bundleRecords, onClose]);

  // Save the request (single record or bundle) and open the pre-filled DM.
  async function sendRequest(list: DbRecord[]) {
    for (const r of list) track(r.id, "buy_request");
    const refCode = makeRefCode();
    const { subject, message } =
      list.length === 1
        ? singleRequestMessage(list[0], hasPost, refCode, isOnHold(list[0]))
        : combinedRequestMessage(list, hasPost, refCode, dealOn);
    // Insert before window.open but without awaiting — popup blockers only
    // tolerate window.open inside the click gesture.
    persistOrderRequest(
      refCode,
      list.map((r) => r.id),
      buyerName,
      setTakenIds
    );
    const url = composeUrl(subject, message);
    if (url.length <= 2000) {
      window.open(url, "_blank", "noopener");
      return;
    }
    // Compose URLs past ~2k chars get truncated — copy the body instead and
    // open the compose window with just the subject.
    try {
      await navigator.clipboard.writeText(message);
      setMessageCopied(true);
      announce("Message copied. Paste it into the Reddit DM.");
      setTimeout(() => setMessageCopied(false), 2500);
    } catch {
      window.prompt("Copy this message, then paste it into the DM:", message);
    }
    window.open(composeUrl(subject), "_blank", "noopener");
  }

  // Email path: the server saves the request (same table and ref code as
  // the DM path), emails the admin, and sends the buyer a confirmation.
  async function sendEmailRequest(list: DbRecord[]) {
    const email = buyerEmail.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      setEmailStatus({ kind: "error", message: "Enter a valid email address so I can reply." });
      return;
    }
    setEmailStatus({ kind: "sending" });
    for (const r of list) track(r.id, "buy_request");
    try {
      const res = await fetch("/api/order-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          record_ids: list.map((r) => r.id),
          buyer_name: buyerName.trim() || undefined,
          buyer_email: email,
          message: buyerNote.trim() || undefined,
          website: honeypot,
        }),
      });
      if (res.status === 204) {
        // Honeypot tripped — pretend it worked, nothing was saved.
        setEmailStatus({ kind: "sent", refCode: makeRefCode(), email });
        return;
      }
      const body = (await res.json().catch(() => ({}))) as {
        refCode?: string;
        pending?: number[];
        error?: string;
      };
      if (!res.ok || !body.refCode) {
        setEmailStatus({
          kind: "error",
          message: body.error || "Couldn't send the request right now.",
        });
        return;
      }
      setTakenIds(body.pending ?? []);
      setEmailStatus({ kind: "sent", refCode: body.refCode, email });
      announce(`Request sent, reference ${body.refCode}.`);
    } catch {
      setEmailStatus({ kind: "error", message: "Couldn't reach the shop. Check your connection." });
    }
  }

  async function copyCommentAndOpenPost() {
    const titles = items.map((r) => itemName(r.artist, r.title));
    const comment =
      items.length === 1
        ? `Sent you a DM about ${titles[0]}!`
        : `Sent you a DM about ${bundleKindSummary(items)}: ${titles.slice(0, 3).join("; ")}${
            titles.length > 3 ? ` and ${titles.length - 3} more` : ""
          }!`;
    try {
      await navigator.clipboard.writeText(comment);
      setCommentCopied(true);
      announce("Comment copied to clipboard.");
      setTimeout(() => setCommentCopied(false), 2500);
    } catch {
      window.prompt("Copy this comment, then paste it on the post:", comment);
    }
    window.open(redditPostUrl, "_blank", "noopener");
  }

  return (
    <dialog
      ref={ref}
      className="shop-dialog"
      aria-label="Request to buy"
      onClose={close}
      onClick={(e) => onBackdropClick(e, close)}
    >
      {sheet && items.length > 0 ? (
        <div className="shop-dialog-body">
          <div className="shop-dialog-head">
            <h3>Request to buy</h3>
            <button
              type="button"
              className="shop-dialog-close"
              aria-label="Close"
              onClick={close}
            >
              ×
            </button>
          </div>
          <ul className="shop-dialog-items">
            {items.map((r) => (
              <li key={r.id}>
                <span>
                  {itemName(r.artist, r.title)}
                  {kindOf(r) !== "record" ? (
                    <>
                      {" "}
                      <span className="tag">{KIND_LABELS[kindOf(r)]}</span>
                    </>
                  ) : null}
                </span>
                <span className="shop-dialog-item-end">
                  ${r.price}
                  {canRemove ? (
                    <button
                      type="button"
                      className="shop-dialog-item-remove"
                      aria-label={`Remove ${itemName(r.artist, r.title)} from your bundle`}
                      title="Remove from bundle"
                      onClick={() => {
                        onRemove?.(r.id);
                        announce(`Removed ${itemName(r.artist, r.title)} from your bundle.`);
                      }}
                    >
                      ×
                    </button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
          <div className="shop-dialog-total">
            <span>
              ${quote.subtotal}
              {shippingPhrase(quote.shippingQuote)}
              {dealPhrase(quote.deal)}
            </span>
            <strong>= {formatDollars(quote.total)}</strong>
          </div>
          {quote.shippingNote ? (
            <p className="shop-dialog-hint">{quote.shippingNote}</p>
          ) : null}
          {quote.deal > 0 ? (
            <p className="shop-dialog-hint shop-dialog-hint-deal">{bundleDealLine(quote.deal)}</p>
          ) : quote.dealShort > 0 && quote.shippingQuote.counts.record > 0 ? (
            <p className="shop-dialog-hint">{bundleDealHint()}</p>
          ) : null}
          {pause ? (
            <p className="shop-dialog-hint shop-dialog-hint-pause">
              {shippingPauseSentence(pause)}
            </p>
          ) : null}
          {pending.length > 0 ? (
            <p className="shop-dialog-hint shop-dialog-hint-pause" role="status">
              <strong>{pendingText}</strong>{" "}
              {emailStatus.kind === "sent"
                ? "Your request is saved, and I’ll let you know if it falls through."
                : "You can still send a request, and I’ll let you know if it falls through."}
            </p>
          ) : null}
          {emailStatus.kind === "sent" ? (
            <div className="shop-dialog-success" role="status">
              <strong>Request sent: ref {emailStatus.refCode}</strong>
              <p>
                A confirmation is on its way to {emailStatus.email}.{" "}
                {allPending ? (
                  <>
                    If the other sale falls through, I&rsquo;ll write to you from{" "}
                    {SELLER_INFO.contactEmail}. There&rsquo;s nothing to pay for now.
                  </>
                ) : (
                  <>
                    I&rsquo;ll reply from {SELLER_INFO.contactEmail}, usually
                    within a day, with a PayPal invoice once we&rsquo;ve
                    confirmed what&rsquo;s available.
                    {pause ? ` ${shippingPauseShort(pause)}` : null}
                  </>
                )}
              </p>
              <button
                type="button"
                className="btn btn-primary btn-block"
                onClick={close}
              >
                Done
              </button>
            </div>
          ) : (
            <>
              {/* What sending a request sets in motion, before the buyer
                  commits to it: the same promises the confirmation and the
                  buying terms make, in order. */}
              <div className="shop-dialog-next">
                <span className="shop-dialog-next-head">What happens next</span>
                <ol>
                  <li>
                    {allPending
                      ? "If the other sale falls through, I write to tell you it’s yours."
                      : "I put it on hold for you and reply, usually within a day."}
                  </li>
                  <li>You pay a PayPal invoice. I cover the fee. {SHIP_TO_RULE}</li>
                  <li>
                    {items.every((r) => kindOf(r) === "record")
                      ? "It ships in a proper LP mailer, and the tracking number comes by email."
                      : "I pack it, and the tracking number comes by email."}
                  </li>
                </ol>
              </div>
              <div
                className="shop-dialog-tabs"
                role="tablist"
                aria-label="How to send the request"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={requestMode === "email"}
                  className={requestMode === "email" ? "is-active" : ""}
                  onClick={() => setRequestMode("email")}
                >
                  Email
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={requestMode === "reddit"}
                  className={requestMode === "reddit" ? "is-active" : ""}
                  onClick={() => setRequestMode("reddit")}
                >
                  Reddit DM
                </button>
              </div>
              {requestMode === "email" ? (
                <form
                  className="shop-dialog-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (emailStatus.kind !== "sending") sendEmailRequest(items);
                  }}
                >
                  <p className="shop-dialog-hint">
                    No account needed, just an address I can reply to.
                  </p>
                  <label className="shop-dialog-field">
                    <span>Your name (optional)</span>
                    <input
                      type="text"
                      className="input"
                      value={buyerName}
                      onChange={(e) => setBuyerName(e.target.value)}
                      maxLength={80}
                      autoComplete="name"
                    />
                  </label>
                  <label className="shop-dialog-field">
                    <span>Your email</span>
                    <input
                      type="email"
                      className="input"
                      value={buyerEmail}
                      onChange={(e) => setBuyerEmail(e.target.value)}
                      placeholder="so I can reply"
                      maxLength={254}
                      autoComplete="email"
                      required
                    />
                  </label>
                  <label className="shop-dialog-field">
                    <span>Anything else? (optional)</span>
                    <textarea
                      className="input"
                      value={buyerNote}
                      onChange={(e) => setBuyerNote(e.target.value)}
                      rows={2}
                      maxLength={1000}
                      placeholder="questions, photos of this copy…"
                    />
                  </label>
                  {/* Honeypot: hidden from people, filled in by bots. */}
                  <div className="shop-honeypot" aria-hidden="true">
                    <label>
                      Website
                      <input
                        type="text"
                        name="website"
                        tabIndex={-1}
                        autoComplete="off"
                        value={honeypot}
                        onChange={(e) => setHoneypot(e.target.value)}
                      />
                    </label>
                  </div>
                  {emailStatus.kind === "error" ? (
                    <p className="shop-dialog-error" role="alert">
                      {emailStatus.message.replace(/[.!?]?$/, ".")}{" "}
                      <a href={mailtoFallback(items, dealOn)}>
                        Email the list instead ↗
                      </a>
                    </p>
                  ) : null}
                  <button
                    type="submit"
                    className="btn btn-primary btn-block"
                    disabled={emailStatus.kind === "sending"}
                  >
                    {emailStatus.kind === "sending" ? "Sending…" : "Send request"}
                  </button>
                </form>
              ) : (
                <>
                  <p className="shop-dialog-hint">
                    {hasPost
                      ? "Two quick steps, per subreddit rules: open the pre-filled Reddit DM (edit anything before sending), then paste the copied comment on the sale post."
                      : "This opens a pre-filled Reddit DM. Edit anything before sending."}{" "}
                    Everything happens on Reddit; no account needed here.
                  </p>
                  <label className="shop-dialog-field">
                    <span>Your Reddit username (optional)</span>
                    <span className="shop-dialog-field-input">
                      <span aria-hidden="true">u/</span>
                      <input
                        type="text"
                        className="input"
                        value={buyerName}
                        onChange={(e) => setBuyerName(e.target.value)}
                        placeholder="so I know who to reply to"
                        maxLength={24}
                        autoComplete="off"
                        autoCapitalize="none"
                        spellCheck={false}
                      />
                    </span>
                  </label>
                  <button
                    type="button"
                    className="btn btn-primary btn-block"
                    onClick={() => sendRequest(items)}
                  >
                    {messageCopied
                      ? "Message copied, paste it into the DM"
                      : hasPost
                        ? "1. Open the pre-filled DM ↗"
                        : "Open the pre-filled DM ↗"}
                  </button>
                  {hasPost ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-block"
                      onClick={copyCommentAndOpenPost}
                    >
                      {commentCopied
                        ? "Comment copied!"
                        : "2. Copy comment & open the post"}
                    </button>
                  ) : null}
                </>
              )}
            </>
          )}
        </div>
      ) : null}
    </dialog>
  );
}

// ── Photo lightbox ───────────────────────────────────────────────────────

export type LightboxState = { record: DbRecord; index: number };

export function PhotoLightbox({
  state,
  onChange,
}: {
  state: LightboxState | null;
  onChange: (next: LightboxState | null) => void;
}) {
  const ref = useModal(!!state);
  const touchX = useRef<number | null>(null);
  const photos = state?.record.photo_urls ?? [];

  function step(delta: number) {
    if (!state || photos.length < 2) return;
    onChange({ ...state, index: (state.index + delta + photos.length) % photos.length });
  }

  const src = state ? photos[state.index] : undefined;
  return (
    <dialog
      ref={ref}
      className="shop-lightbox"
      aria-label="Record photos"
      onClose={() => onChange(null)}
      onClick={(e) => onBackdropClick(e, () => onChange(null))}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") step(1);
        if (e.key === "ArrowLeft") step(-1);
      }}
    >
      {state && src ? (
        <div
          className="shop-lightbox-body"
          onTouchStart={(e) => {
            touchX.current = e.touches[0]?.clientX ?? null;
          }}
          onTouchEnd={(e) => {
            const start = touchX.current;
            touchX.current = null;
            if (start == null) return;
            const dx = (e.changedTouches[0]?.clientX ?? start) - start;
            if (Math.abs(dx) > 40) step(dx < 0 ? 1 : -1);
          }}
        >
          <div className="shop-lightbox-top">
            <span className="shop-lightbox-title">
              {withFigures(itemName(state.record.artist, state.record.title))}
            </span>
            <span className="shop-lightbox-count">
              {state.index + 1} / {photos.length}
            </span>
            <button
              type="button"
              className="shop-dialog-close"
              aria-label="Close photos"
              onClick={() => onChange(null)}
            >
              ×
            </button>
          </div>
          <div className="shop-lightbox-stage">
            {photos.length > 1 ? (
              <button
                type="button"
                className="shop-lightbox-nav"
                aria-label="Previous photo"
                onClick={() => step(-1)}
              >
                ‹
              </button>
            ) : null}
            <Image
              key={src}
              src={src}
              alt={`${itemName(state.record.artist, state.record.title)}, photo ${state.index + 1} of ${photos.length}`}
              width={1200}
              height={1200}
              sizes="100vw"
              className="shop-lightbox-img"
            />
            {photos.length > 1 ? (
              <button
                type="button"
                className="shop-lightbox-nav"
                aria-label="Next photo"
                onClick={() => step(1)}
              >
                ›
              </button>
            ) : null}
          </div>
          {photos.length > 1 ? (
            <div className="shop-lightbox-thumbs">
              {photos.map((u, i) => (
                <button
                  key={u}
                  type="button"
                  className={i === state.index ? "is-active" : ""}
                  aria-label={`Photo ${i + 1}`}
                  onClick={() => onChange({ ...state, index: i })}
                >
                  <Image src={u} alt="" width={80} height={80} />
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </dialog>
  );
}
