"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { DbRecord, Invoice, Order, Shipment } from "@/lib/supabase";
import { afterSaleChecklist, openAfterSale, type AfterSaleItem } from "@/lib/admin/after-sale";
import { trackingLabel } from "@/lib/delivery";
import { DropOffDate } from "./_ship/drop-off-date";
import {
  deliveryBadge,
  deliveryStatus,
  reviewDmDue,
  reviewNote,
  shortDay,
  type DeliveryKind,
  type DeliveryStatus,
} from "@/lib/admin/delivery-status";
import { ensureReviewInvite } from "@/lib/admin/reviews-db";
import { buyerFirstName, reviewDmText, reviewUrl } from "@/lib/review";
import {
  ARCHIVE_AFTER_DAYS,
  buyerNudge,
  byLongestWaiting,
  confirmationComment,
  groupOrders,
  handDelivered,
  inPayPal,
  needsRepush,
  nextJob,
  orderGone,
  orderPhase,
  orderTimeline,
  pushNotNeeded,
  pushable,
  refundedOrders,
  type OrderGroup,
  type OrderJob,
} from "@/lib/admin/fulfillment";
import { buyerLabel } from "@/lib/admin/buyers";
import { missingBlock, missingPrice, missingSupported, refundOwed } from "@/lib/admin/missing";
import { setOrderCompleted } from "@/lib/admin/orders-db";
import { refundedPatch } from "@/lib/admin/refunds";
import { parseMoney } from "@/lib/admin/sales";
import {
  createParcel as createParcelDb,
  mirrorTracking as mirrorTrackingDb,
  setParcelTracking,
  undoHandOver as undoHandOverDb,
} from "@/lib/admin/shipments-db";
import { useAdmin, useSlice } from "./_shell/admin-provider";
import { blurOnEnter, buttonClass, inputClass, smallButtonClass, useCopied } from "./_shell/ui";
import { BuyerField } from "./_shell/buyer-field";
import { EmptyState } from "./_shell/primitives";
import { EmailBuyer } from "./_ship/email-buyer";
import { CombineControl } from "./_shell/combine-control";
import { saleReviewContext } from "@/lib/admin/combined";
import { AfterSale, OrderTimeline } from "./_ship/order-progress";

/*
 * The Orders page's cards: sold records grouped by order, split into
 * boxes (shipments rows) that each carry one tracking number. A card
 * shows the order's timeline, the one job it is waiting on, and — once
 * its boxes have left — the after-sale checklist, until it's marked done. The buyer's name
 * lives on the order and is edited on the card; sales that predate the
 * orders table still group by buyer name.
 *
 * Tracking comes in through the Labels page (the label PDF is read for
 * its number) or is typed into a box made here. "Sync from PayPal" reads
 * the invoice's money facts and the buyer's address; it also asks the
 * Shipment Tracking API for trackers, but labels PayPal sells (Shipping
 * Center or the invoice page) never appear there — only numbers pushed
 * through the API do. A manual box can be pushed up, which emails the
 * buyer through PayPal; a PayPal-bought label is marked "PayPal label"
 * instead, since the buyer was already emailed. Sales paid off-PayPal
 * just store tracking with no sync in either direction.
 *
 * shipments is the source of truth; records.tracking_number is mirrored
 * per member record so the listings table's quick input stays accurate.
 *
 * Costs live here too: each box takes a postage cost, and each invoice
 * takes the PayPal fee and buyer-paid shipping (both read off PayPal's
 * transaction page). They feed the Net stats tile and the tax records.
 */


const CARRIERS = ["USPS", "UPS", "FEDEX", "DHL", "OTHER"];

// The button for the one job an order is waiting on.
const primaryButtonClass =
  "rounded-lg border border-white bg-white px-4 py-2 text-sm font-medium text-black transition hover:bg-neutral-200 disabled:opacity-40";

const amberPill = "border-amber-400/40 text-amber-300";
const skyPill = "border-sky-400/40 text-sky-300";
const greenPill = "border-green-500/40 bg-green-500/10 text-green-400";
const redPill = "border-red-500/40 bg-red-500/10 text-red-300";

// Once tracking knows where the boxes are, the "After the sale" pill says
// so instead — the first thing the eye lands on in the card header.
const DELIVERY_PILL: Record<DeliveryKind, string> = {
  delivered: "border-green-500/60 bg-green-500/20 font-medium text-green-300",
  transit: amberPill,
  returning: redPill,
  problem: redPill,
};

// The tinted line under the card header: where the boxes are, in the
// carrier's words, and what the review ask is doing.
const DELIVERY_BANNER: Record<DeliveryKind, { glyph: string; className: string }> = {
  delivered: { glyph: "✓", className: "border-green-500/30 bg-green-500/10 text-green-200" },
  transit: { glyph: "➜", className: "border-amber-400/30 bg-amber-400/10 text-amber-200" },
  returning: { glyph: "↩", className: "border-red-500/30 bg-red-500/10 text-red-200" },
  problem: { glyph: "!", className: "border-red-500/30 bg-red-500/10 text-red-200" },
};

function DeliveryBanner({ status, note }: { status: DeliveryStatus; note: string | null }) {
  const look = DELIVERY_BANNER[status.kind];
  const headline =
    status.kind === "delivered"
      ? `Delivered ${shortDay(status.at!)}`
      : status.kind === "transit"
        ? status.delivered > 0
          ? `${status.delivered} of ${status.total} boxes delivered`
          : "In transit"
        : status.kind === "returning"
          ? "Returning to you"
          : "Delivery problem";
  const parts = [
    status.where,
    status.kind === "delivered" && status.total > 1 ? `all ${status.total} boxes` : null,
    note,
    status.kind === "transit" ? "checked each evening" : null,
  ].filter(Boolean);
  return (
    <p
      className={`mt-3 rounded-lg border px-3 py-2 text-sm ${look.className}`}
      title="From carrier tracking (Shippo), checked each evening"
    >
      <span aria-hidden="true" className="mr-1.5">
        {look.glyph}
      </span>
      <span className="font-medium">{headline}</span>
      {parts.length > 0 ? <span className="opacity-80"> · {parts.join(" · ")}</span> : null}
    </p>
  );
}
// What the card's pill says for the one job the order is waiting on.
const JOB_PILL: Record<OrderJob, { label: string; title: string; className: string }> = {
  pack: {
    label: "To pack",
    title: "Items on this order aren't in a box yet",
    className: amberPill,
  },
  label: {
    label: "Needs label",
    title: "A box on this order has no tracking number",
    className: amberPill,
  },
  push: {
    label: "Tracking not in PayPal",
    title: "A manual tracking number hasn't been pushed to PayPal",
    className: amberPill,
  },
  dropoff: {
    label: "To drop off",
    title: "A labeled box on this order is still in the house — mark it dropped off once it's at the post office",
    className: amberPill,
  },
  sync: {
    label: "Fee not recorded",
    title: "The boxes have left; the PayPal fee isn't recorded yet — Sync from PayPal reads it once PayPal publishes the transaction",
    className: skyPill,
  },
  finish: {
    label: "After the sale",
    title: "The boxes have left — tick off the after-sale list, then mark the order done",
    className: skyPill,
  },
  none: {
    label: "Shipped",
    title: "Every box has left and the costs are recorded",
    className: greenPill,
  },
};

export function FulfillmentPanel({
  records,
  shipments,
  invoices,
  orders,
  supabase,
  onShipmentsChange,
  onInvoicesChange,
  onOrdersChange,
  onRecordPatched,
  onRenameBuyer,
  getAccessToken,
  copyText,
  pushToast,
  confirm,
  defaultThreadUrl,
  focusOrderId = null,
}: {
  records: DbRecord[]; // sold records only
  shipments: Shipment[];
  invoices: Invoice[];
  orders: Order[];
  supabase: SupabaseClient;
  // Functional-updater form so async handlers can't clobber each other
  // with a stale copy of the list.
  onShipmentsChange: (update: (prev: Shipment[]) => Shipment[]) => void;
  onInvoicesChange: (update: (prev: Invoice[]) => Invoice[]) => void;
  onOrdersChange: (update: (prev: Order[]) => Order[]) => void;
  onRecordPatched: (id: number, patch: Partial<DbRecord>) => void;
  // Renames the buyer on the order and mirrors it to records and parcels.
  onRenameBuyer: (order: Order, buyer: string) => Promise<boolean>;
  getAccessToken: () => Promise<string>;
  // Shared clipboard helper — falls back to a copy-by-hand modal upstream.
  copyText: (text: string, fallbackTitle: string) => Promise<boolean>;
  // Page-level toast stack, so failures and results are visible even when
  // the card that produced them has scrolled away.
  pushToast?: (kind: "error" | "success" | "info", text: string) => void;
  confirm: (message: string, confirmLabel?: string) => Promise<boolean>;
  defaultThreadUrl: string; // the saved sale-post URL (settings reddit_post_url)
  focusOrderId?: number | null; // ?order=ID — open on this order's card
}) {
  // The after-sale checklist reads beyond the order's own tables: the
  // request it came from (open or closed), its review link, and the
  // Discogs removal.
  const {
    orderRequests,
    closedRequests,
    reviewInvites,
    setReviewInvites,
    reviews,
    removeFromDiscogs,
    discogsStatus,
    removeMissingRecord,
  } = useAdmin();
  useSlice("closedRequests");
  const requestById = useMemo(
    () => new Map([...closedRequests, ...orderRequests].map((r) => [r.id, r])),
    [orderRequests, closedRequests]
  );
  const [showDone, setShowDone] = useState(false);
  const [showArchive, setShowArchive] = useState(false);
  const [selected, setSelected] = useState<Record<string, number[]>>({});
  const [trackingEdits, setTrackingEdits] = useState<Record<number, string>>({});
  const [invoiceEdits, setInvoiceEdits] = useState<Record<string, string>>({});
  const [postageEdits, setPostageEdits] = useState<Record<number, string>>({});
  // Keyed `${group key}:paypal_fee` / `${group key}:shipping_charged`.
  const [costEdits, setCostEdits] = useState<Record<string, string>>({});
  const [threadEdits, setThreadEdits] = useState<Record<string, string>>({});
  // `${group key}:confirm` / `${group key}:nudge` — transient "Copied!" label.
  const { isCopied, flash: flashCopied } = useCopied(2000);
  const [busy, setBusy] = useState<string | null>(null); // group key or `ship-${id}`
  const [notes, setNotes] = useState<Record<string, string>>({}); // group key or shipment id -> status text

  const byId = useMemo(() => new Map(records.map((r) => [r.id, r])), [records]);
  const invoiceById = useMemo(
    () => new Map(invoices.map((inv) => [inv.paypal_invoice_id, inv])),
    [invoices]
  );

  const groups = useMemo(
    () => byLongestWaiting(groupOrders(records, shipments, orders)),
    [records, shipments, orders]
  );

  // Orders PayPal refunded in full have no card; they're listed read-only
  // under the archive so the sale isn't invisible.
  const refunded = useMemo(() => refundedOrders(orders, records), [orders, records]);
  const [showRefunded, setShowRefunded] = useState(false);

  // Which list each card sits in: still shipping, after the sale (boxes
  // gone, not marked done), done, or the month-grouped archive.
  const now = Date.now();
  const phaseOf = (g: OrderGroup) => orderPhase(g, now);
  const shipGroups = groups.filter((g) => phaseOf(g) === "ship");
  const afterGroups = groups.filter((g) => phaseOf(g) === "after");
  const doneGroups = groups.filter((g) => phaseOf(g) === "done");
  const archivedGroups = groups
    .filter((g) => phaseOf(g) === "archived")
    .sort((a, b) => b.lastActivity - a.lastActivity);
  const archivedByMonth: [string, OrderGroup[]][] = [];
  for (const g of archivedGroups) {
    const label = new Date(g.lastActivity).toLocaleString(undefined, {
      month: "long",
      year: "numeric",
    });
    const bucket = archivedByMonth.find(([l]) => l === label);
    if (bucket) bucket[1].push(g);
    else archivedByMonth.push([label, [g]]);
  }

  // ?order=ID: open whichever list holds that order and scroll to its card.
  const focusGroup =
    focusOrderId != null ? groups.find((g) => g.order?.id === focusOrderId) : undefined;
  const focusPhase = focusGroup ? phaseOf(focusGroup) : null;
  const doneOpen = showDone || focusPhase === "done";
  const archiveOpen = showArchive || focusPhase === "archived";
  const focusFound = !!focusGroup;
  useEffect(() => {
    if (focusOrderId == null || !focusFound) return;
    document
      .getElementById(`order-${focusOrderId}`)
      ?.scrollIntoView({ block: "center" });
  }, [focusOrderId, focusFound]);

  // Inline status under the card; outcomes (not progress text) also go to
  // the page toast stack when one is wired in.
  function note(
    key: string,
    text: string,
    kind?: "error" | "success" | "info"
  ) {
    setNotes((prev) => ({ ...prev, [key]: text }));
    if (kind && text && pushToast) pushToast(kind, text);
  }

  function patchShipment(id: number, patch: Partial<Shipment>) {
    onShipmentsChange((prev) =>
      prev.map((s) => (s.id === id ? { ...s, ...patch } : s))
    );
  }

  // Mirror a parcel's tracking number onto its member records; when a
  // record leaves a parcel, fall back to whatever other parcel covers it.
  async function mirrorTracking(recordIds: number[], value: string) {
    if (recordIds.length === 0) return;
    try {
      await mirrorTrackingDb(supabase, recordIds, value);
    } catch (e) {
      note("panel", e instanceof Error ? e.message : "Saving tracking on records failed", "error");
      return;
    }
    for (const id of recordIds) onRecordPatched(id, { tracking_number: value });
  }

  async function createParcel(g: OrderGroup) {
    const ids = (selected[g.key] ?? []).filter((id) =>
      g.unassigned.some((r) => r.id === id)
    );
    if (ids.length === 0 || busy) return;
    setBusy(g.key);
    const invoiceId = (invoiceEdits[g.key] ?? g.invoiceId).trim() || null;
    let created: Shipment;
    try {
      created = await createParcelDb(supabase, {
        buyer: g.buyer,
        orderId: g.order?.id ?? null,
        recordIds: ids,
        invoiceId,
        mode: "manual",
      });
    } catch (e) {
      note(g.key, e instanceof Error ? e.message : "Couldn't create the box", "error");
      return;
    } finally {
      setBusy(null);
    }
    onShipmentsChange((prev) => [created, ...prev]);
    setSelected((prev) => ({ ...prev, [g.key]: [] }));
    note(g.key, "");
  }

  async function deleteParcel(s: Shipment) {
    if (busy) return;
    if (!(await confirm("Delete this box? Its tracking number is discarded and its items go back to loose.", "Delete box")))
      return;
    setBusy(`ship-${s.id}`);
    const { error } = await supabase.from("shipments").delete().eq("id", s.id);
    setBusy(null);
    if (error) {
      note(`ship-${s.id}`, `Delete failed: ${error.message}`, "error");
      return;
    }
    onShipmentsChange((prev) => prev.filter((x) => x.id !== s.id));
    // Clear the mirrored number where no other parcel still covers it.
    const covered = new Set(
      shipments
        .filter((x) => x.id !== s.id)
        .flatMap((x) => x.record_ids ?? [])
    );
    const toClear = (s.record_ids ?? []).filter(
      (id) => !covered.has(id) && byId.get(id)?.tracking_number
    );
    await mirrorTracking(toClear, "");
  }

  async function saveShipment(s: Shipment, patch: Partial<Shipment>) {
    const { error } = await supabase
      .from("shipments")
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq("id", s.id);
    if (error) {
      note(`ship-${s.id}`, `Save failed: ${error.message}`, "error");
      return false;
    }
    patchShipment(s.id, patch);
    return true;
  }

  async function saveTracking(s: Shipment) {
    // Fall back to the stored code — a focus+blur with no typing must
    // not read as "cleared".
    const value = (trackingEdits[s.id] ?? s.tracking_code ?? "").trim();
    if (value === (s.tracking_code ?? "")) return;
    try {
      patchShipment(s.id, await setParcelTracking(supabase, s, value));
    } catch (e) {
      note(`ship-${s.id}`, e instanceof Error ? e.message : "Save failed", "error");
      return;
    }
    setTrackingEdits((prev) => {
      const next = { ...prev };
      delete next[s.id];
      return next;
    });
    await mirrorTracking(s.record_ids ?? [], value);
  }

  async function savePostage(s: Shipment) {
    const raw = postageEdits[s.id];
    if (raw === undefined) return;
    const value = parseMoney(raw);
    if (value === undefined) {
      note(`ship-${s.id}`, `"${raw}" isn't a valid postage cost.`, "error");
      return;
    }
    // Postgres numerics arrive as strings — normalize before comparing.
    if (value === (s.postage_cost == null ? null : Number(s.postage_cost)))
      return;
    const ok = await saveShipment(s, { postage_cost: value });
    if (ok) {
      setPostageEdits((prev) => {
        const next = { ...prev };
        delete next[s.id];
        return next;
      });
    }
  }

  async function saveInvoiceCost(
    g: OrderGroup,
    field: "paypal_fee" | "shipping_charged"
  ) {
    const raw = costEdits[`${g.key}:${field}`];
    if (raw === undefined) return;
    const invoiceId = (invoiceEdits[g.key] ?? g.invoiceId).trim();
    if (!invoiceId) return;
    const value = parseMoney(raw);
    if (value === undefined) {
      note(g.key, `"${raw}" isn't a valid amount.`, "error");
      return;
    }
    const stored = invoiceById.get(invoiceId)?.[field];
    if (value === (stored == null ? null : Number(stored))) return;
    const { data, error } = await supabase
      .from("invoices")
      .upsert({
        paypal_invoice_id: invoiceId,
        [field]: value,
        updated_at: new Date().toISOString(),
      })
      .select()
      .single();
    if (error) {
      note(g.key, `Saving the amount failed: ${error.message}`, "error");
      return;
    }
    const saved = data as Invoice;
    onInvoicesChange((prev) => [
      saved,
      ...prev.filter((inv) => inv.paypal_invoice_id !== invoiceId),
    ]);
    setCostEdits((prev) => {
      const next = { ...prev };
      delete next[`${g.key}:${field}`];
      return next;
    });
    note(g.key, "");
  }

  async function saveThreadUrl(g: OrderGroup) {
    const raw = threadEdits[g.key];
    if (raw === undefined) return;
    const invoiceId = (invoiceEdits[g.key] ?? g.invoiceId).trim();
    if (!invoiceId) return;
    const value = raw.trim();
    const stored = invoiceById.get(invoiceId)?.reddit_thread_url ?? "";
    if (value === stored) return;
    const { data, error } = await supabase
      .from("invoices")
      .upsert({
        paypal_invoice_id: invoiceId,
        reddit_thread_url: value || null,
        updated_at: new Date().toISOString(),
      })
      .select()
      .single();
    if (error) {
      note(g.key, `Saving the thread URL failed: ${error.message}`, "error");
      return;
    }
    const saved = data as Invoice;
    onInvoicesChange((prev) => [
      saved,
      ...prev.filter((inv) => inv.paypal_invoice_id !== invoiceId),
    ]);
    setThreadEdits((prev) => {
      const next = { ...prev };
      delete next[g.key];
      return next;
    });
    note(g.key, "");
  }

  function threadUrlFor(g: OrderGroup, invoice: Invoice | undefined) {
    return (
      (threadEdits[g.key] ?? invoice?.reddit_thread_url ?? "").trim() ||
      defaultThreadUrl.trim()
    );
  }

  async function copyTradeConfirmation(g: OrderGroup, invoice: Invoice | undefined) {
    // Copy before anything else — Safari only allows clipboard writes in the
    // synchronous part of the click gesture.
    const ok = await copyText(
      confirmationComment(g.buyer, g.records),
      "Copy the trade confirmation comment"
    );
    if (ok) flashCopied(`${g.key}:confirm`);
    const url = threadUrlFor(g, invoice);
    if (url) {
      window.open(url, "_blank", "noopener,noreferrer");
    } else {
      note(
        g.key,
        "No thread URL — save the sale post in the Reddit section or type one here.",
        "error"
      );
    }
  }

  // The review DM for a Reddit buyer, right from the card (as on Reviews):
  // the link is made on first copy, which is what marks the buyer asked.
  // A combined sale has one link, on its first order.
  async function copyReviewDm(g: OrderGroup) {
    const order = g.order;
    if (!order) return;
    const sale = saleReviewContext(order, orders, shipments);
    try {
      const invite = await ensureReviewInvite(supabase, sale ? Math.min(...sale.orderIds) : order.id);
      setReviewInvites((prev) => (prev.some((i) => i.id === invite.id) ? prev : [invite, ...prev]));
      const text = reviewDmText({
        firstName: buyerFirstName(order),
        records: g.records,
        url: reviewUrl(invite.token),
      });
      if (await copyText(text, "Review request DM")) flashCopied(`${g.key}:review`);
    } catch (e) {
      note(g.key, e instanceof Error ? e.message : "Couldn't make the review link", "error");
    }
  }

  async function copyBuyerNudge(g: OrderGroup, invoice: Invoice | undefined) {
    const ok = await copyText(
      buyerNudge(g.buyer, threadUrlFor(g, invoice)),
      "Copy the buyer nudge"
    );
    if (ok) flashCopied(`${g.key}:nudge`);
  }

  async function toggleMember(s: Shipment, recordId: number, add: boolean) {
    const current = s.record_ids ?? [];
    const next = add
      ? [...current, recordId]
      : current.filter((id) => id !== recordId);
    const ok = await saveShipment(s, { record_ids: next });
    if (!ok) return;
    if (add) {
      if (s.tracking_code) await mirrorTracking([recordId], s.tracking_code);
    } else {
      const other = shipments.find(
        (x) => x.id !== s.id && (x.record_ids ?? []).includes(recordId)
      );
      await mirrorTracking([recordId], other?.tracking_code ?? "");
    }
  }

  async function saveInvoiceId(g: OrderGroup) {
    // Fall back to the current id — a focus+blur with no typing must not
    // read as "cleared".
    const value = (invoiceEdits[g.key] ?? g.invoiceId).trim();
    if (value === g.invoiceId) return;
    const recordIds = g.records.map((r) => r.id);
    const { error } = await supabase
      .from("records")
      .update({
        paypal_invoice_id: value || null,
        updated_at: new Date().toISOString(),
      })
      .in("id", recordIds);
    if (error) {
      note(g.key, `Saving the invoice id failed: ${error.message}`, "error");
      return;
    }
    for (const id of recordIds)
      onRecordPatched(id, { paypal_invoice_id: value || null });
    // The order remembers its invoice; that's what sync and the pending
    // card read.
    if (g.order) {
      const orderId = g.order.id;
      const { error: orderError } = await supabase
        .from("orders")
        .update({
          paypal_invoice_id: value || null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", orderId);
      if (orderError) {
        note(g.key, `Saving the invoice on the order failed: ${orderError.message}`, "error");
        return;
      }
      onOrdersChange((prev) =>
        prev.map((o) =>
          o.id === orderId ? { ...o, paypal_invoice_id: value || null } : o
        )
      );
    }
    // Parcels not yet known to PayPal follow the group's invoice.
    const followers = g.shipments.filter((s) => !s.paypal_tracker_id);
    if (followers.length > 0) {
      const followerIds = followers.map((s) => s.id);
      const { error: shipError } = await supabase
        .from("shipments")
        .update({
          paypal_invoice_id: value || null,
          updated_at: new Date().toISOString(),
        })
        .in("id", followerIds);
      if (shipError) {
        note(g.key, `Updating boxes failed: ${shipError.message}`, "error");
        return;
      }
      const followerSet = new Set(followerIds);
      onShipmentsChange((prev) =>
        prev.map((s) =>
          followerSet.has(s.id)
            ? { ...s, paypal_invoice_id: value || null }
            : s
        )
      );
    }
    note(g.key, "");
  }

  async function callApi(payload: object): Promise<Record<string, unknown>> {
    const token = await getAccessToken();
    const res = await fetch("/api/paypal-tracking", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((body.error as string) || "Request failed");
    return body;
  }

  // `quiet` (a sync-all pass) keeps the outcome as the card's inline note
  // and leaves the toast to the caller's one summary.
  async function syncFromPayPal(g: OrderGroup, quiet = false): Promise<boolean> {
    const invoiceId = (invoiceEdits[g.key] ?? g.invoiceId).trim();
    if (!invoiceId || (busy && !quiet)) return false;
    setBusy(g.key);
    note(g.key, "Syncing…");
    try {
      const body = await callApi({ action: "pull", invoiceId });
      // The route reads the invoice's paid date, shipping charge and (via
      // Transaction Search) the PayPal fee — reflect what it recorded. This
      // runs before the error return: an invoice marked paid offline still
      // comes back with a row so the confirmation buttons appear.
      const inv = (body.invoice ?? null) as Invoice | null;
      if (inv) {
        onInvoicesChange((prev) => [
          inv,
          ...prev.filter(
            (x) => x.paypal_invoice_id !== inv.paypal_invoice_id
          ),
        ]);
        setCostEdits((prev) => {
          const next = { ...prev };
          delete next[`${g.key}:paypal_fee`];
          delete next[`${g.key}:shipping_charged`];
          return next;
        });
      }
      // The route also stamps the buyer's ship-to on the order.
      const syncedOrder = (body.order ?? null) as Order | null;
      if (syncedOrder) {
        onOrdersChange((prev) =>
          prev.map((o) => (o.id === syncedOrder.id ? { ...o, ...syncedOrder } : o))
        );
      }
      // PayPal refunded the whole payment: the route closed the order, put
      // the unshipped records back for sale and dropped their boxes. The
      // card goes with the order, so the outcome is always a toast.
      if (body.refunded) {
        const dropped = new Set((body.droppedShipments ?? []) as number[]);
        onShipmentsChange((prev) =>
          prev.map((s) => (dropped.has(s.id) ? { ...s, status: "refunded" } : s))
        );
        for (const id of (body.relisted ?? []) as number[]) {
          onRecordPatched(id, refundedPatch());
        }
        note(g.key, "");
        note("panel", String(body.note ?? "Refunded in PayPal — order closed."), "info");
        return true;
      }
      if (body.error) {
        note(g.key, String(body.error), quiet ? undefined : "error");
        return false;
      }
      const returned = (body.shipments ?? []) as Shipment[];
      const returnedIds = new Set(returned.map((s) => s.id));
      onShipmentsChange((prev) => [
        ...returned,
        ...prev.filter((s) => !returnedIds.has(s.id)),
      ]);
      setTrackingEdits((prev) => {
        const next = { ...prev };
        for (const id of returnedIds) delete next[id];
        return next;
      });
      // The route mirrors tracking onto records when it auto-assigns a
      // single parcel — reflect that here without a reload.
      for (const s of (body.created ?? []) as Shipment[]) {
        for (const id of s.record_ids ?? []) {
          if (s.tracking_code)
            onRecordPatched(id, { tracking_number: s.tracking_code });
        }
      }
      const costBits = [
        inv?.paypal_fee != null ? `fee $${inv.paypal_fee}` : null,
        inv?.shipping_charged != null
          ? `shipping $${inv.shipping_charged}`
          : null,
      ].filter(Boolean);
      const created = ((body.created ?? []) as Shipment[]).length;
      note(
        g.key,
        [
          `Found ${body.trackersFound ?? 0} tracking number${
            body.trackersFound === 1 ? "" : "s"
          } in PayPal${created ? `, ${created} new` : ""}.`,
          costBits.length ? `Recorded ${costBits.join(" · ")}.` : null,
          (body.shipToNote as string | null) ?? null,
          (body.refundNote as string | null) ?? null,
          (body.feeNote as string | null) ?? null,
        ]
          .filter(Boolean)
          .join(" "),
        quiet ? undefined : "success"
      );
      return true;
    } catch (e) {
      note(g.key, e instanceof Error ? e.message : "Sync failed", quiet ? undefined : "error");
      return false;
    } finally {
      setBusy(null);
    }
  }

  // Every order still missing its PayPal fee, one after another. Each
  // card keeps its own note; one toast sums the pass up.
  const [syncingAll, setSyncingAll] = useState(false);
  async function syncAll(targets: OrderGroup[]) {
    if (targets.length === 0 || busy || syncingAll) return;
    setSyncingAll(true);
    let ok = 0;
    for (const g of targets) {
      if (await syncFromPayPal(g, true)) ok++;
    }
    setSyncingAll(false);
    const failed = targets.length - ok;
    pushToast?.(
      failed > 0 ? "error" : "success",
      `Synced ${ok} of ${targets.length} order${targets.length === 1 ? "" : "s"} from PayPal${
        failed > 0 ? ` — ${failed} couldn't be synced; see the note on each card` : ""
      }.`
    );
  }

  async function pushToPayPal(list: Shipment[], noteKey: string) {
    const ids = list.map((s) => s.id);
    if (ids.length === 0 || busy) return;
    if (
      !(await confirm(
        `Push ${ids.length} tracking number${ids.length === 1 ? "" : "s"} to PayPal? PayPal emails the buyer a shipping notification.`,
        "Push to PayPal"
      ))
    )
      return;
    setBusy(noteKey);
    note(noteKey, "Pushing…");
    try {
      const body = await callApi({ action: "push", shipmentIds: ids });
      const results = (body.results ?? []) as {
        shipmentId: number;
        ok: boolean;
        trackerId?: string;
        error?: string;
      }[];
      let sent = 0;
      const problems: string[] = [];
      const now = new Date().toISOString();
      for (const res of results) {
        if (res.ok) sent += 1;
        else if (res.error) problems.push(res.error);
      }
      const byShipment = new Map(results.map((r) => [r.shipmentId, r]));
      onShipmentsChange((prev) =>
        prev.map((s) => {
          const res = byShipment.get(s.id);
          if (!res?.ok) return s;
          return {
            ...s,
            paypal_tracker_id: res.trackerId ?? s.paypal_tracker_id,
            paypal_tracked_number: s.tracking_code,
            paypal_synced_at: now,
          };
        })
      );
      note(
        noteKey,
        [
          sent ? `Sent ${sent} to PayPal — buyer notified.` : null,
          ...problems,
        ]
          .filter(Boolean)
          .join(" ") || "Nothing to push.",
        "success"
      );
    } catch (e) {
      note(noteKey, e instanceof Error ? e.message : "Push failed", "error");
    } finally {
      setBusy(null);
    }
  }

  // Close the order: everything after the sale is finished (or the seller
  // says it is — the confirm names whatever the tables still show open).
  async function markDone(g: OrderGroup, items: AfterSaleItem[]) {
    const order = g.order;
    if (!order || busy) return;
    const open = openAfterSale(items);
    if (
      open.length > 0 &&
      !(await confirm(
        `Still open on ${buyerLabel(g.buyer, g.buyerEmail, "this buyer")}'s order:\n\n${open
          .map((i) => `• ${i.label} — ${i.detail}`)
          .join("\n")}\n\nMark it done anyway?`,
        "Mark done"
      ))
    )
      return;
    await saveCompleted(g, new Date().toISOString());
  }

  async function saveCompleted(g: OrderGroup, completedAt: string | null) {
    const order = g.order;
    if (!order) return;
    setBusy(g.key);
    try {
      const saved = await setOrderCompleted(supabase, order.id, completedAt);
      onOrdersChange((prev) => prev.map((o) => (o.id === saved.id ? { ...o, ...saved } : o)));
      note(g.key, "");
      pushToast?.(
        completedAt ? "success" : "info",
        completedAt
          ? `${buyerLabel(g.buyer, g.buyerEmail, "Order")} — order done ✓`
          : `${buyerLabel(g.buyer, g.buyerEmail, "Order")} — order reopened`
      );
    } catch (e) {
      note(g.key, e instanceof Error ? e.message : "Couldn't save the order", "error");
    } finally {
      setBusy(null);
    }
  }

  // A hand-over marked by mistake: the order goes back on the packing
  // table as it was before.
  async function undoHandOver(g: OrderGroup) {
    const boxes = g.shipments.filter(handDelivered);
    if (boxes.length === 0 || busy) return;
    if (
      !(await confirm(
        `Undo the hand-over for ${buyerLabel(g.buyer, g.buyerEmail, "this buyer")}'s order?\n\nIt goes back on the packing table, waiting on a label, as it was before it was marked handed over.`,
        "Undo hand-over"
      ))
    )
      return;
    setBusy(g.key);
    try {
      const plan = await undoHandOverDb(supabase, boxes);
      const gone = new Set(plan.deleteIds);
      const patches = new Map(plan.reverts.map((r) => [r.id, r.patch]));
      onShipmentsChange((prev) =>
        prev
          .filter((s) => !gone.has(s.id))
          .map((s) => (patches.has(s.id) ? { ...s, ...patches.get(s.id) } : s))
      );
      note(g.key, "Hand-over undone — the order is back on Pack.", "info");
    } catch (e) {
      note(g.key, e instanceof Error ? e.message : "Couldn't undo the hand-over", "error");
    } finally {
      setBusy(null);
    }
  }

  // Sequential, to be gentle on Discogs rate limits. Each record's
  // outcome lands in discogsStatus; the checklist re-reads the records.
  const [removing, setRemoving] = useState<string | null>(null);
  async function removeOrderFromDiscogs(g: OrderGroup) {
    if (removing) return;
    setRemoving(g.key);
    try {
      for (const r of g.records) {
        if (r.discogs_release_id && !r.discogs_removed) await removeFromDiscogs(r);
      }
    } finally {
      setRemoving(null);
    }
  }

  // A sold record that isn't on the shelf: it comes off the order and out
  // of the stock for good, and the buyer gets its price back in PayPal.
  // The rest of the order ships as usual.
  async function cantFind(g: OrderGroup, r: DbRecord) {
    if (busy) return;
    const block = missingBlock(r, records, shipments, g.order);
    if (block) {
      note(g.key, block, "info");
      return;
    }
    const name = `"${r.artist} — ${r.title}"`;
    const price = `$${missingPrice(r).toFixed(2)}`;
    const onDiscogs = !!r.discogs_release_id && !r.discogs_removed;
    if (
      !(await confirm(
        `Can't find ${name}?\n\nIt comes off ${buyerLabel(g.buyer, g.buyerEmail, "this buyer")}'s order and is deleted from your stock for good, photos and price history included${
          onDiscogs ? ", and removed from your Discogs collection" : ""
        }. This can't be undone. The rest of the order ships as usual.\n\nIt sold for ${price} — refund that in PayPal, then Sync from PayPal.`,
        "Remove it"
      ))
    )
      return;
    setBusy(g.key);
    try {
      const ok = await removeMissingRecord(r);
      if (ok) {
        setSelected((prev) => ({
          ...prev,
          [g.key]: (prev[g.key] ?? []).filter((id) => id !== r.id),
        }));
        note(g.key, "");
      }
    } finally {
      setBusy(null);
    }
  }

  const recordLabel = (id: number) => {
    const r = byId.get(id);
    return r ? `${r.artist} — ${r.title}` : `#${id}`;
  };

  // Orders not yet archived whose invoice has no PayPal fee recorded.
  const syncTargets = groups.filter(
    (g) =>
      !!g.invoiceId &&
      phaseOf(g) !== "archived" &&
      invoiceById.get(g.invoiceId)?.paypal_fee == null
  );
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  return (
    <div className="mt-6">
      <details className="text-sm text-neutral-400">
        <summary className="cursor-pointer text-neutral-500 transition hover:text-white">
          How tracking and costs sync with PayPal
        </summary>
        <p className="mt-2 max-w-3xl">
          One card per order. Split each order into boxes, one tracking
          number per box. Tracking comes from dropping the label PDF on the
          Labels page or typing it into a box made here; a manual
          box&rsquo;s number can be pushed to PayPal (PayPal emails the
          buyer). &ldquo;Sync from PayPal&rdquo; records the PayPal fee, the
          shipping charged, and the buyer&rsquo;s address. It cannot bring
          back tracking for labels bought from PayPal — PayPal never exposes
          those through its API — so click such a box&rsquo;s
          &ldquo;manual&rdquo; chip to mark it &ldquo;PayPal label&rdquo; instead
          of pushing. Each box takes its postage cost, and each invoice
          the PayPal fee and shipping charged — those feed the Net stat and
          the tax records.
        </p>
      </details>
      {notes["panel"] ? (
        <p className="mt-2 text-xs text-yellow-400">{notes["panel"]}</p>
      ) : null}
      {syncTargets.length > 0 ? (
        <div className="mt-3">
          <button
            type="button"
            onClick={() => syncAll(syncTargets)}
            disabled={!!busy || syncingAll}
            title="Sync from PayPal on every order still missing its PayPal fee — also reads the buyer's address. PayPal publishes a transaction's fee a few hours after payment. Tracking for labels bought from PayPal never comes back this way; drop the label PDF on the Labels page instead."
            className={smallButtonClass}
          >
            {syncingAll
              ? "Syncing…"
              : `Sync ${plural(syncTargets.length, "order")} from PayPal`}
          </button>
        </div>
      ) : null}

      <h2 id="to-ship" className="mt-8 scroll-mt-24 text-xl font-medium">
        To ship{" "}
        <span className="text-sm text-neutral-400">
          ({plural(shipGroups.length, "order")}, longest-waiting first)
        </span>
      </h2>
      {shipGroups.length === 0 ? (
        <EmptyState>
          Nothing to ship. A paid order shows up here until its last box has left.
        </EmptyState>
      ) : (
        <div className="mt-3 grid gap-3">{shipGroups.map(renderGroup)}</div>
      )}

      {afterGroups.length > 0 ? (
        <>
          <h2 id="after-sale" className="mt-10 scroll-mt-24 text-xl font-medium">
            After the sale{" "}
            <span className="text-sm text-neutral-400">
              ({plural(afterGroups.length, "shipped order")} to finish)
            </span>
          </h2>
          <p className="mt-1 text-sm text-neutral-400">
            The boxes have left. Tick off what&rsquo;s left on each, then mark it done.
          </p>
          <div className="mt-3 grid gap-3">{afterGroups.map(renderGroup)}</div>
        </>
      ) : null}

      {doneGroups.length > 0 ? (
        <div className="mt-8">
          <button
            type="button"
            onClick={() => setShowDone((v) => !v)}
            aria-expanded={doneOpen}
            title={`Shipped in the last ${ARCHIVE_AFTER_DAYS} days with nothing left to do`}
            className={smallButtonClass}
          >
            {doneOpen ? "Hide" : "Show"} {plural(doneGroups.length, "done order")}
          </button>
          {doneOpen ? (
            <div className="mt-3 grid gap-3">{doneGroups.map(renderGroup)}</div>
          ) : null}
        </div>
      ) : null}
      {archivedGroups.length > 0 ? (
        <div className="mt-6">
          <button
            type="button"
            onClick={() => setShowArchive((v) => !v)}
            aria-expanded={archiveOpen}
            title={`Orders whose boxes left more than ${ARCHIVE_AFTER_DAYS} days ago`}
            className={smallButtonClass}
          >
            {archiveOpen ? "Hide" : "Show"} archive ({plural(archivedGroups.length, "order")})
          </button>
          {archiveOpen
            ? archivedByMonth.map(([label, gs]) => (
                <div key={label} className="mt-4">
                  <h4 className="text-sm font-medium text-neutral-500">
                    {label} · {gs.length} order{gs.length === 1 ? "" : "s"}
                  </h4>
                  <div className="mt-2 grid gap-3">{gs.map(renderGroup)}</div>
                </div>
              ))
            : null}
        </div>
      ) : null}
      {refunded.length > 0 ? (
        <div className="mt-6">
          <button
            type="button"
            onClick={() => setShowRefunded((v) => !v)}
            title="Orders PayPal refunded in full — closed by a sync, out of the stats"
            className={smallButtonClass}
          >
            {showRefunded ? "Hide" : "Show"} refunded ({refunded.length} order
            {refunded.length === 1 ? "" : "s"})
          </button>
          {showRefunded ? (
            <ul className="mt-3 grid gap-1 text-sm text-neutral-400">
              {refunded.map(({ order, records: kept }) => (
                <li key={order.id}>
                  <span className="text-neutral-200">
                    {buyerLabel(order.buyer_username, order.buyer_email)}
                  </span>
                  {" · "}${Number(order.refunded_amount ?? 0).toFixed(2)} refunded
                  {order.refunded_at
                    ? ` ${new Date(order.refunded_at).toLocaleDateString(undefined, { timeZone: "UTC" })}`
                    : ""}
                  {kept.length > 0
                    ? ` · shipped before the refund, left sold: ${kept
                        .map((r) => `${r.artist} — ${r.title}`)
                        .join("; ")}`
                    : " · items back up for sale"}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  // Shared order-card renderer for every list on the page.
  function renderGroup(g: OrderGroup) {
    const invoiceValue = invoiceEdits[g.key] ?? g.invoiceId;
    const invoice = invoiceById.get(invoiceValue.trim());
    const costValue = (field: "paypal_fee" | "shipping_charged") =>
      costEdits[`${g.key}:${field}`] ??
      (invoice?.[field] == null ? "" : String(invoice[field]));
    const groupBusy = busy === g.key;
    // What the order was invoiced at: record sold prices, less the order's
    // credit, plus the buyer-paid shipping once it's recorded on the invoice.
    const recordsTotal = g.records.reduce(
      (t, r) => t + Number(r.sold_price ?? r.price),
      0
    );
    const credit = Number(g.order?.credit ?? 0);
    const shippingCharged =
      invoice?.shipping_charged == null
        ? null
        : Number(invoice.shipping_charged);
    // Items taken off as missing were invoiced too; what's still to pay
    // back for them shows until a sync reads the refund.
    const removedTotal = Number(g.order?.removed_total ?? 0);
    const owed = refundOwed(g.order);
    const canMiss = g.order?.status === "paid" && missingSupported(g.order);
    const invoicedTotal = recordsTotal + removedTotal - credit + (shippingCharged ?? 0);
    const money = (n: number) =>
      `$${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
    const pushables = g.shipments.filter(pushable);
    const paid = !!invoice?.paid_at;
    const job = nextJob(g, invoice);
    const gone = orderGone(g);
    const completedAt = g.order?.completed_at ?? null;
    // Only orders can be marked done, and only once the completed_at
    // column exists (it reads as undefined until the migration is applied).
    const canMarkDone = gone && g.order?.completed_at === null;
    const pill =
      job === "none" && completedAt
        ? { ...JOB_PILL.none, label: "Done", title: "Marked done" }
        : JOB_PILL[job];
    const timeline = orderTimeline(g, {
      invoice,
      request: g.order?.request_id != null ? requestById.get(g.order.request_id) : null,
    });
    // A combined order's review step follows its whole sale.
    const checklist = gone
      ? afterSaleChecklist(
          g,
          {
            invites: reviewInvites,
            reviews,
            sale: g.order ? saleReviewContext(g.order, orders, shipments) : null,
          },
          now
        )
      : [];
    // Carrier tracking, once the boxes have left: the header pill, the
    // banner, and — for a Reddit buyer whose box landed — the review DM.
    const delivery = gone ? deliveryStatus(g.shipments) : null;
    const reviewItem = checklist.find((i) => i.key === "review");
    const dmDue = reviewDmDue(reviewItem, delivery);
    const shownPill =
      job === "finish" && delivery
        ? {
            label: deliveryBadge(delivery),
            title: delivery.where ?? "From carrier tracking",
            className: DELIVERY_PILL[delivery.kind],
          }
        : pill;
    const onDiscogs = g.records.filter((r) => !!r.discogs_release_id && !r.discogs_removed);
    const discogsNote = onDiscogs.map((r) => discogsStatus[r.id]).find(Boolean);
    const handedOver = g.shipments.some(handDelivered);
    const focused = focusOrderId != null && g.order?.id === focusOrderId;
    // The address comes with the payment; without it Pack has nowhere to
    // send the box.
    const needsAddress =
      !g.done && !!g.order && !!invoiceValue.trim() && !g.order.ship_to?.name;
    // One bright button per card: fetching the address (one click) comes
    // before packing, since the slip and the label match both use it.
    const linkClass = `inline-block ${needsAddress ? buttonClass : primaryButtonClass}`;
    return (
              <div
                key={g.key}
                id={g.order ? `order-${g.order.id}` : undefined}
                className={`scroll-mt-24 rounded-2xl border bg-white/5 p-4 ${
                  focused ? "border-amber-400/60" : "border-white/10"
                }`}
              >
                <div className="flex flex-wrap items-center gap-3">
                  {g.order ? (
                    <BuyerField
                      value={g.buyer}
                      email={g.buyerEmail}
                      disabled={groupBusy}
                      onSave={(next) => onRenameBuyer(g.order!, next)}
                    />
                  ) : (
                    <span
                      className="font-medium"
                      title="Sold before the orders table existed — grouped by the buyer name on the records"
                    >
                      {g.buyer ? buyerLabel(g.buyer, g.buyerEmail) : "No buyer set"}
                    </span>
                  )}
                  {g.order?.ship_to?.name ? (
                    <span
                      className="text-sm text-neutral-400"
                      title={[
                        g.order.ship_to.line1,
                        g.order.ship_to.line2,
                        [g.order.ship_to.city, g.order.ship_to.state, g.order.ship_to.postal_code]
                          .filter(Boolean)
                          .join(" "),
                      ]
                        .filter(Boolean)
                        .join("\n")}
                    >
                      ships to {g.order.ship_to.name}
                    </span>
                  ) : null}
                  {g.records.length > 0 ? (
                    <span
                      className="text-sm text-green-400"
                      title={
                        `Items ${money(recordsTotal)}` +
                        (removedTotal > 0 ? ` + ${money(removedTotal)} not found` : "") +
                        (credit > 0
                          ? ` − credit ${money(credit)}${g.order?.credit_note ? ` (${g.order.credit_note})` : ""}`
                          : "") +
                        (shippingCharged == null
                          ? " — shipping not recorded yet"
                          : ` + shipping ${money(shippingCharged)}`)
                      }
                    >
                      {money(invoicedTotal)}
                    </span>
                  ) : null}
                  {credit > 0 ? (
                    <span
                      className="rounded-full border border-sky-400/40 px-2 py-0.5 text-xs text-sky-300"
                      title={g.order?.credit_note || "Credit applied to this order"}
                    >
                      −{money(credit)} credit
                    </span>
                  ) : null}
                  <span className="text-xs text-neutral-500">
                    {plural(g.records.length, "item")} ·{" "}
                    {plural(g.shipments.length, "box", "boxes")}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-xs ${shownPill.className}`}
                    title={shownPill.title}
                  >
                    {shownPill.label}
                  </span>
                </div>

                {delivery ? <DeliveryBanner status={delivery} note={reviewNote(reviewItem, delivery)} /> : null}

                <OrderTimeline steps={timeline} />

                {/* The one job left on this order gets the bright button; the
                    rest stay available beside it. */}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {job === "pack" ? (
                    <Link href="/admin/pack" className={linkClass}>
                      Pack {plural(g.unassigned.length, "item")} →
                    </Link>
                  ) : job === "label" ? (
                    <Link href="/admin/labels" className={linkClass}>
                      Add labels →
                    </Link>
                  ) : job === "dropoff" ? (
                    <Link href="/admin/ship" className={linkClass}>
                      Drop off →
                    </Link>
                  ) : null}
                  {pushables.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => pushToPayPal(pushables, g.key)}
                      disabled={groupBusy}
                      title="Send this order's manual tracking numbers to PayPal — the buyer gets a shipping email"
                      className={
                        job === "push" && !needsAddress ? primaryButtonClass : buttonClass
                      }
                    >
                      Push {pushables.length} to PayPal
                    </button>
                  ) : null}
                  {invoiceValue.trim() ? (
                    <button
                      type="button"
                      onClick={() => syncFromPayPal(g)}
                      disabled={groupBusy || syncingAll}
                      title="Record the invoice's PayPal fee and shipping charge and read the buyer's address. Tracking for labels bought from PayPal never comes back this way — drop the label PDF on the Labels page, or type it in and mark the box 'PayPal label'"
                      className={
                        job === "sync" || needsAddress ? primaryButtonClass : buttonClass
                      }
                    >
                      {groupBusy ? "Working…" : "Sync from PayPal"}
                    </button>
                  ) : null}
                  {g.order && g.buyerEmail ? (
                    <EmailBuyer
                      order={g.order}
                      email={g.buyerEmail}
                      buyer={g.buyer}
                      records={g.records}
                      paid={paid}
                    />
                  ) : null}
                  {paid && g.records.length > 0 && !g.buyerEmail ? (
                    <>
                      <button
                        type="button"
                        onClick={() => copyTradeConfirmation(g, invoice)}
                        disabled={!g.buyer}
                        title={
                          g.buyer
                            ? "Copies the r/VinylCollectors confirmation comment (plain-text u/ tags — the bot can't read links) and opens the thread. Paste it as a NEW top-level comment; editing an old comment doesn't count."
                            : "Set the buyer's Reddit username on the records first."
                        }
                        className={buttonClass}
                      >
                        {isCopied(`${g.key}:confirm`)
                          ? "Copied!"
                          : "Copy trade confirmation"}
                      </button>
                      <button
                        type="button"
                        onClick={() => copyBuyerNudge(g, invoice)}
                        disabled={!g.buyer}
                        title="Copies a DM asking the buyer to reply to the confirmation comment so the bot credits the trade"
                        className={buttonClass}
                      >
                        {isCopied(`${g.key}:nudge`)
                          ? "Copied!"
                          : "Copy buyer nudge"}
                      </button>
                    </>
                  ) : null}
                  {g.order ? <CombineControl order={g.order} /> : null}
                </div>
                {needsAddress ? (
                  <p className="mt-2 text-xs text-amber-400">
                    No ship-to address on this order yet — Sync from PayPal
                    reads it off the payment.
                  </p>
                ) : null}
                {owed > 0 ? (
                  <p className="mt-2 text-xs text-amber-400">
                    {money(owed)} to refund for what couldn&rsquo;t be found —
                    refund it in PayPal if you haven&rsquo;t, then Sync from
                    PayPal.
                  </p>
                ) : null}

                {gone ? (
                  <AfterSale
                    items={checklist}
                    highlight={dmDue ? "review" : null}
                    actions={{
                      review: dmDue ? (
                        <button
                          type="button"
                          onClick={() => copyReviewDm(g)}
                          title="Copies a ready-to-paste DM with their private review link — paste it to them on Reddit"
                          className="rounded-lg border border-white bg-white px-3 py-1 text-xs font-medium text-black transition hover:bg-neutral-200"
                        >
                          {isCopied(`${g.key}:review`) ? "Copied!" : "Copy review DM"}
                        </button>
                      ) : reviewItem?.state === "todo" ? (
                          <Link
                            href="/admin/reviews"
                            className="text-xs text-neutral-300 underline underline-offset-2 transition hover:text-white"
                          >
                            Ask on Reviews →
                          </Link>
                        ) : null,
                      discogs:
                        onDiscogs.length > 0 ? (
                          <>
                            <button
                              type="button"
                              onClick={() => removeOrderFromDiscogs(g)}
                              disabled={removing !== null}
                              title="Takes this order's records out of your Discogs collection. Can't be undone from here."
                              className={smallButtonClass}
                            >
                              {removing === g.key ? "Removing…" : `Remove ${onDiscogs.length}`}
                            </button>
                            {discogsNote ? (
                              <span className="text-xs text-yellow-400">{discogsNote}</span>
                            ) : null}
                          </>
                        ) : null,
                    }}
                  >
                    {canMarkDone ? (
                      <button
                        type="button"
                        onClick={() => markDone(g, checklist)}
                        disabled={groupBusy}
                        title="Close this order — it moves to the done list"
                        className={job === "finish" ? primaryButtonClass : buttonClass}
                      >
                        Mark done
                      </button>
                    ) : null}
                    {completedAt ? (
                      <>
                        <span className="text-xs text-neutral-400">
                          Done{" "}
                          {new Date(completedAt).toLocaleDateString(undefined, {
                            month: "short",
                            day: "numeric",
                          })}
                        </span>
                        <button
                          type="button"
                          onClick={() => saveCompleted(g, null)}
                          disabled={groupBusy}
                          title="Put this order back under After the sale"
                          className={smallButtonClass}
                        >
                          Reopen
                        </button>
                      </>
                    ) : null}
                    {handedOver ? (
                      <button
                        type="button"
                        onClick={() => undoHandOver(g)}
                        disabled={groupBusy}
                        title="Marked handed over by mistake? Puts the order back on the packing table"
                        className="text-xs text-neutral-500 underline underline-offset-2 transition hover:text-white disabled:opacity-40"
                      >
                        Undo hand-over
                      </button>
                    ) : null}
                  </AfterSale>
                ) : null}

                <details className="mt-3 text-sm">
                  <summary className="cursor-pointer text-xs text-neutral-500 transition hover:text-white">
                    Invoice &amp; costs
                    <span className="ml-2 text-neutral-400">
                      {[
                        invoiceValue.trim() || "no invoice",
                        invoiceValue.trim()
                          ? invoice?.paypal_fee != null
                            ? `fee ${money(Number(invoice.paypal_fee))}`
                            : "fee not recorded"
                          : null,
                        shippingCharged != null
                          ? `shipping ${money(shippingCharged)}`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </summary>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={invoiceValue}
                    onChange={(e) =>
                      setInvoiceEdits((prev) => ({
                        ...prev,
                        [g.key]: e.target.value,
                      }))
                    }
                    onBlur={() => saveInvoiceId(g)}
                    onKeyDown={blurOnEnter}
                    placeholder="PayPal invoice id (INV2-…)"
                    className={`w-64 ${inputClass}`}
                  />
                  {invoiceValue.trim() ? (
                    <>
                      <input
                        type="text"
                        value={costValue("paypal_fee")}
                        onChange={(e) =>
                          setCostEdits((prev) => ({
                            ...prev,
                            [`${g.key}:paypal_fee`]: e.target.value,
                          }))
                        }
                        onBlur={() => saveInvoiceCost(g, "paypal_fee")}
                        onKeyDown={blurOnEnter}
                        placeholder="PayPal fee $"
                        title="PayPal's transaction fee, from the transaction details page — a deductible cost"
                        className={`w-28 ${inputClass}`}
                      />
                      <input
                        type="text"
                        value={costValue("shipping_charged")}
                        onChange={(e) =>
                          setCostEdits((prev) => ({
                            ...prev,
                            [`${g.key}:shipping_charged`]: e.target.value,
                          }))
                        }
                        onBlur={() => saveInvoiceCost(g, "shipping_charged")}
                        onKeyDown={blurOnEnter}
                        placeholder="shipping charged $"
                        title="Shipping the buyer paid on this invoice — counted as income in the Net stat"
                        className={`w-36 ${inputClass}`}
                      />
                    </>
                  ) : null}
                  {paid && g.records.length > 0 && !g.buyerEmail ? (
                    <>
                      <input
                        type="text"
                        value={
                          threadEdits[g.key] ??
                          invoice?.reddit_thread_url ??
                          ""
                        }
                        onChange={(e) =>
                          setThreadEdits((prev) => ({
                            ...prev,
                            [g.key]: e.target.value,
                          }))
                        }
                        onBlur={() => saveThreadUrl(g)}
                        onKeyDown={blurOnEnter}
                        placeholder="confirmation thread URL (this sale)"
                        title="Used instead of the saved sale-post URL for this sale — e.g. when it came from a weekly post. Blank = default."
                        className={`w-72 ${inputClass}`}
                      />
                    </>
                  ) : null}
                  </div>
                </details>
                {notes[g.key] ? (
                  <p className="mt-2 text-xs text-yellow-400">{notes[g.key]}</p>
                ) : null}

                {g.unassigned.length > 0 ? (
                  <div className="mt-3 rounded-xl border border-white/10 p-3">
                    <p className="text-xs text-neutral-400">
                      Not in a box yet:
                    </p>
                    <div className="mt-2 flex flex-col gap-1">
                      {g.unassigned.map((r) => (
                        <div key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <label
                          className="flex items-center gap-2 text-sm"
                        >
                          <input
                            type="checkbox"
                            className="admin-checkbox"
                            checked={(selected[g.key] ?? []).includes(r.id)}
                            onChange={(e) =>
                              setSelected((prev) => {
                                const current = prev[g.key] ?? [];
                                return {
                                  ...prev,
                                  [g.key]: e.target.checked
                                    ? [...current, r.id]
                                    : current.filter((id) => id !== r.id),
                                };
                              })
                            }
                          />
                          <span>
                            {r.artist} — {r.title}
                          </span>
                          {r.picked_at ? (
                            <span
                              title="Pulled from the shelf (pick list)"
                              className="text-xs text-emerald-400"
                            >
                              pulled ✓
                            </span>
                          ) : null}
                        </label>
                          {canMiss ? (
                            <button
                              type="button"
                              onClick={() => cantFind(g, r)}
                              disabled={groupBusy}
                              title="Not on the shelf: take it off this order, delete it from your stock and remove it from Discogs. You refund its price in PayPal; the rest of the order ships."
                              className="text-xs text-neutral-500 underline underline-offset-2 transition hover:text-red-400 disabled:opacity-50"
                            >
                              Can&rsquo;t find it
                            </button>
                          ) : null}
                        </div>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => createParcel(g)}
                      disabled={
                        (selected[g.key] ?? []).length === 0 || groupBusy
                      }
                      className={`mt-2 ${smallButtonClass}`}
                    >
                      New box ({(selected[g.key] ?? []).length} selected)
                    </button>
                  </div>
                ) : null}

                {g.shipments.map((s, i) => {
                  const shipKey = `ship-${s.id}`;
                  const shipBusy = busy === shipKey;
                  return (
                    <div
                      key={s.id}
                      className="mt-3 rounded-xl border border-white/10 p-3"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm text-neutral-300">
                          <span title="The Box # on the mailer and its packing slip">Box #{s.id}</span>
                          {g.shipments.length > 1 ? (
                            <span className="text-neutral-500">
                              {" "}
                              · {i + 1} of {g.shipments.length}
                            </span>
                          ) : null}
                        </span>
                        {s.packed_at ? (
                          <span
                            className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-300"
                            title="Sealed on the pack page with every record checked in"
                          >
                            Packed {new Date(s.packed_at).toLocaleDateString()}
                          </span>
                        ) : null}
                        {s.sent_at && !handDelivered(s) ? (
                          <DropOffDate
                            supabase={supabase}
                            boxId={s.id}
                            sentAt={s.sent_at}
                            disabled={shipBusy}
                            className="rounded-full border border-white/15 px-2 py-0.5 text-xs text-neutral-400"
                            onSaved={(sentAt) => patchShipment(s.id, { sent_at: sentAt })}
                            onError={(m) => note(shipKey, m, "error")}
                          >
                            Dropped off {new Date(s.sent_at).toLocaleDateString()}
                          </DropOffDate>
                        ) : null}
                        {s.sent_at && !handDelivered(s) && s.delivered_at ? (
                          <span
                            className="rounded-full border border-green-500/40 bg-green-500/10 px-2 py-0.5 text-xs text-green-300"
                            title={s.tracking_detail ?? "The carrier scanned it delivered"}
                          >
                            Delivered {new Date(s.delivered_at).toLocaleDateString()}
                          </span>
                        ) : s.sent_at && !handDelivered(s) && trackingLabel(s.tracking_status) ? (
                          <span
                            className={`rounded-full border px-2 py-0.5 text-xs ${
                              s.tracking_status === "RETURNED" || s.tracking_status === "FAILURE"
                                ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                                : "border-white/15 text-neutral-400"
                            }`}
                            title={s.tracking_detail ?? "Latest carrier scan"}
                          >
                            {trackingLabel(s.tracking_status)}
                          </span>
                        ) : null}
                        {handDelivered(s) ? (
                          <span
                            className="rounded-full border border-white/15 px-2 py-0.5 text-xs text-neutral-300"
                            title="Handed to the buyer in person — no label or tracking"
                          >
                            Handed over
                            {s.sent_at ? ` ${new Date(s.sent_at).toLocaleDateString()}` : ""}
                          </span>
                        ) : s.paypal_tracker_id ? (
                          <span className="text-xs text-neutral-500">
                            {s.mode === "paypal" ? "PayPal label" : "manual"}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              saveShipment(s, {
                                mode:
                                  s.mode === "paypal" ? "manual" : "paypal",
                              })
                            }
                            title={
                              s.mode === "paypal"
                                ? "Label bought inside PayPal — tracking is already on the transaction, nothing to push. Click if it was bought elsewhere."
                                : "Label bought elsewhere — tracking can be pushed to PayPal. Click if it was bought inside PayPal."
                            }
                            className="text-xs text-neutral-500 underline decoration-dotted underline-offset-2 transition hover:text-white"
                          >
                            {s.mode === "paypal" ? "PayPal label" : "manual"}
                          </button>
                        )}
                        {inPayPal(s) ? (
                          <span
                            className="rounded-full border border-green-500/40 bg-green-500/10 px-2 py-0.5 text-xs text-green-400"
                            title={s.paypal_tracker_id ?? ""}
                          >
                            In PayPal
                            {s.paypal_synced_at
                              ? ` · ${new Date(s.paypal_synced_at).toLocaleDateString()}`
                              : ""}
                          </span>
                        ) : needsRepush(s) ? (
                          <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-xs text-amber-400">
                            Tracking changed — push again
                          </span>
                        ) : null}
                        {!s.paypal_invoice_id && !handDelivered(s) ? (
                          <span
                            className="text-xs text-neutral-500"
                            title="Paid off-PayPal — tracking is stored here only; tell the buyer yourself"
                          >
                            no invoice
                          </span>
                        ) : null}
                        {!s.paypal_tracker_id ? (
                          <button
                            type="button"
                            onClick={() => deleteParcel(s)}
                            disabled={shipBusy}
                            className="ml-auto text-xs text-neutral-500 underline underline-offset-2 transition hover:text-white"
                          >
                            Delete
                          </button>
                        ) : null}
                      </div>

                      {handDelivered(s) ? null : (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={trackingEdits[s.id] ?? s.tracking_code ?? ""}
                          onChange={(e) =>
                            setTrackingEdits((prev) => ({
                              ...prev,
                              [s.id]: e.target.value,
                            }))
                          }
                          onBlur={() => saveTracking(s)}
                          onKeyDown={blurOnEnter}
                          placeholder="tracking #"
                          className={`w-56 ${inputClass}`}
                        />
                        <select
                          value={
                            CARRIERS.includes(s.carrier) ? s.carrier : "OTHER"
                          }
                          onChange={(e) =>
                            saveShipment(s, { carrier: e.target.value })
                          }
                          className={inputClass}
                        >
                          {CARRIERS.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          value={
                            postageEdits[s.id] ??
                            (s.postage_cost == null
                              ? ""
                              : String(s.postage_cost))
                          }
                          onChange={(e) =>
                            setPostageEdits((prev) => ({
                              ...prev,
                              [s.id]: e.target.value,
                            }))
                          }
                          onBlur={() => savePostage(s)}
                          onKeyDown={blurOnEnter}
                          placeholder="postage $"
                          title="What this label cost — a deductible cost, feeds the Net stat"
                          className={`w-28 ${inputClass}`}
                        />
                        {s.paypal_invoice_id &&
                        s.tracking_code &&
                        !inPayPal(s) &&
                        !pushNotNeeded(s) ? (
                          <button
                            type="button"
                            onClick={() => pushToPayPal([s], shipKey)}
                            disabled={shipBusy}
                            className={buttonClass}
                          >
                            {shipBusy
                              ? "Pushing…"
                              : needsRepush(s)
                                ? "Re-push to PayPal"
                                : "Push to PayPal"}
                          </button>
                        ) : null}
                      </div>
                      )}
                      {notes[shipKey] ? (
                        <p className="mt-2 text-xs text-yellow-400">
                          {notes[shipKey]}
                        </p>
                      ) : null}

                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {(s.record_ids ?? []).map((id) => (
                          <span
                            key={id}
                            className="flex items-center gap-1 rounded-full border border-white/15 bg-white/5 px-2 py-0.5 text-xs"
                          >
                            {recordLabel(id)}
                            <button
                              type="button"
                              onClick={() => toggleMember(s, id, false)}
                              title="Take out of this box"
                              className="text-neutral-500 transition hover:text-white"
                            >
                              ×
                            </button>
                          </span>
                        ))}
                        {g.unassigned.map((r) => (
                          <button
                            key={r.id}
                            type="button"
                            onClick={() => toggleMember(s, r.id, true)}
                            title="Add to this box"
                            className={smallButtonClass}
                          >
                            + {r.artist} — {r.title}
                          </button>
                        ))}
                        {(s.record_ids ?? []).length === 0 &&
                        g.unassigned.length === 0 ? (
                          <span className="text-xs text-neutral-500">
                            Nothing in this box.
                          </span>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
    );
  }
}
