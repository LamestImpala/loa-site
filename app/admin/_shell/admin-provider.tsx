"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import type {
  DbRecord,
  Invoice,
  MarketSnapshotRow,
  Order,
  OrderRequest,
  PendingPriceChange,
  PriceRun,
  RecordEventRow,
  RecordInterest,
  RedditPost,
  RequestChannel,
  ReviewInvite,
  Shipment,
  ShopMessage,
  ShopReview,
  ShopVisitRow,
} from "@/lib/supabase";
import { NO_TRACK } from "@/lib/no-track";
import { REPORT_DAYS } from "@/lib/admin/reddit-report";
import { loadPaged } from "@/lib/admin/paged";
import { latestMarket, loadSnapshots, type MarketMap } from "@/lib/admin/market";
import { holdActive, invoiceHold } from "@/lib/admin/records";
import { heldOrderFor, waitingRequests } from "@/lib/admin/orders";
import {
  combineOrders as combineOrdersDb,
  placeOrder as placeOrderDb,
  releaseOrder as releaseOrderDb,
  renameOrderBuyer,
  splitOrders as splitOrdersDb,
  type PlacedOrder,
} from "@/lib/admin/orders-db";
import { combinePlan, orderNumbers, splitPlan } from "@/lib/admin/combined";
import { discogsReady } from "@/lib/admin/fulfillment";
import { partlySoldRequests, unsellPlan, unsoldPatch } from "@/lib/admin/sales";
import { missingBlock, missingPlan } from "@/lib/admin/missing";
import { removeMissing } from "@/lib/admin/missing-db";
import { markSold, type SaleTerms } from "@/lib/admin/sales-db";
import { buyerLabel } from "@/lib/admin/buyers";
import { JUNK_DAYS } from "@/lib/admin/junk";
import { useAdminSession } from "../admin-gate";
import type { ConfirmRequest, Toast } from "./ui";

// Everything the admin pages share: the signed-in Supabase client, the
// loaded tables, the toast/clipboard helpers, the sale desk and the weekly
// Reddit picks. It lives in the /admin layout, so it survives navigation
// between pages — put records on the desk on one page, invoice them on
// another.

export type PostedInfo = { ids: number[]; posted_at: string | null };
type Setter<T> = React.Dispatch<React.SetStateAction<T>>;

// Tables only some pages need. They load the first time a page asks
// (useSlice), so most pages open without the 5,000-row events query or
// a week of market snapshots; Refresh reloads whatever has been asked for.
export type SliceName =
  | "pending"
  | "runs"
  | "interest"
  | "events"
  | "visits"
  | "market"
  | "redditPosts"
  | "closedRequests"
  | "closedMessages";
export type SliceStatus = "idle" | "loading" | "loaded" | "error";
const SLICE_NAMES: SliceName[] = [
  "pending",
  "runs",
  "interest",
  "events",
  "visits",
  "market",
  "redditPosts",
  "closedRequests",
  "closedMessages",
];

// What /api/email-reply takes. orderId files the note against a paid
// order (and the request it came from); the subject may then be left out.
export type ShopEmailBody = {
  to: string;
  subject?: string;
  text: string;
  inReplyTo?: string | null;
  messageId?: number;
  requestId?: number | null;
  orderId?: number | null;
  attachments?: { url: string; filename: string }[];
};

type AdminContextValue = {
  supabase: SupabaseClient;
  session: Session;
  getAccessToken: () => Promise<string>;

  records: DbRecord[];
  setRecords: Setter<DbRecord[]>;
  shipments: Shipment[];
  setShipments: Setter<Shipment[]>;
  invoices: Invoice[];
  setInvoices: Setter<Invoice[]>;
  orders: Order[];
  setOrders: Setter<Order[]>;
  ordersById: Map<number, Order>;
  pending: PendingPriceChange[];
  setPending: Setter<PendingPriceChange[]>;
  runs: PriceRun[];
  orderRequests: OrderRequest[];
  setOrderRequests: Setter<OrderRequest[]>;
  // Mail to orders@ (inbound, not yet archived) for the Sell page.
  messages: ShopMessage[];
  setMessages: Setter<ShopMessage[]>;
  // Mail sent as orders@ (the newest 200), so a conversation shows both
  // sides and a card can say it was answered.
  sentMessages: ShopMessage[];
  setSentMessages: Setter<ShopMessage[]>;
  // Mail the junk filter (or the Junk button) kept off the Sell page
  // in the last JUNK_DAYS days, newest first, for the Sell page's Junk view.
  junkMessages: ShopMessage[];
  setJunkMessages: Setter<ShopMessage[]>;
  // Send mail as orders@ through /api/email-reply (the Resend key lives on
  // the server). False when it didn't go — already toasted.
  sendShopEmail: (body: ShopEmailBody) => Promise<boolean>;
  // Close an open request (completed = sold or settled, dismissed = not
  // going anywhere) with an Undo toast, and put a closed one back.
  // Dismissing a request with a live hold asks before letting it go;
  // `release` skips the question (the hold already ran out, or the caller
  // asked). `quiet` leaves the toasts to the caller.
  closeRequest: (
    req: OrderRequest,
    status: "completed" | "dismissed",
    opts?: { release?: boolean; quiet?: boolean }
  ) => Promise<boolean>;
  restoreRequest: (req: OrderRequest) => Promise<boolean>;
  // Un-archive mail, each message to the status it's handed in with.
  restoreMessages: (mail: ShopMessage[]) => Promise<boolean>;
  // The Sell page's Closed view (lazy slices): requests completed or
  // dismissed, and archived mail, newest first.
  closedRequests: OrderRequest[];
  closedMessages: ShopMessage[];
  setClosedMessages: Setter<ShopMessage[]>;
  // Shop reviews (newest first) and review links, for the Reviews page.
  reviews: ShopReview[];
  setReviews: Setter<ShopReview[]>;
  reviewInvites: ReviewInvite[];
  setReviewInvites: Setter<ReviewInvite[]>;
  interest: Record<number, RecordInterest>;
  events: RecordEventRow[];
  visits: ShopVisitRow[];
  market: MarketMap;
  redditPosts: RedditPost[];
  setRedditPosts: Setter<RedditPost[]>;
  postUrl: string;
  setPostUrl: Setter<string>;
  postedInfo: PostedInfo;
  setPostedInfo: Setter<PostedInfo>;

  loading: boolean;
  loadError: string;
  setLoadError: Setter<string>;
  loadData: () => Promise<void>;
  // When the shared tables last loaded (ms; 0 until the first load), by
  // Refresh or by the quiet refresh on coming back to the tab.
  loadedAt: number;
  sliceStatus: Record<SliceName, SliceStatus>;
  ensureSlice: (name: SliceName) => void;

  toasts: Toast[];
  pushToast: (kind: Toast["kind"], text: string, action?: Toast["action"]) => void;
  dismissToast: (id: number) => void;
  // The admin's own confirm dialog: resolves true only on the confirm button.
  confirm: (message: string, confirmLabel?: string) => Promise<boolean>;
  confirmRequest: ConfirmRequest | null;
  clipboardFallback: { title: string; text: string } | null;
  setClipboardFallback: Setter<{ title: string; text: string } | null>;
  copyText: (text: string, fallbackTitle: string) => Promise<boolean>;

  // Rows with a save in flight, so two quick blur-saves on different rows
  // don't re-enable each other early.
  savingIds: Set<number>;
  setSaving: (id: number, on: boolean) => void;
  // `quiet` skips the "Saved ✓" toast — for rapid taps like the pick list.
  updateRecord: (
    id: number,
    patch: Partial<DbRecord>,
    opts?: { quiet?: boolean }
  ) => Promise<boolean>;
  updateRecords: (
    ids: number[],
    patch: Partial<DbRecord>,
    opts?: { quiet?: boolean }
  ) => Promise<boolean>;
  upsertInvoiceLocal: (inv: Invoice) => void;
  // Parcels: mirror a row written elsewhere (pack page, label intake).
  upsertShipmentLocal: (s: Shipment) => void;
  patchShipmentLocal: (id: number, patch: Partial<Shipment>) => void;
  byId: Map<number, DbRecord>;

  // Discogs collection removal, per record, with the last outcome per id.
  discogsStatus: Record<number, string>;
  setDiscogsStatus: Setter<Record<number, string>>;
  discogsRemoveRequest: (
    releaseId: number
  ) => Promise<{ outcome: DiscogsOutcome; error?: string; folderId?: number }>;
  flagDiscogsRemoved: (id: number, folderId?: number) => Promise<void>;
  removeFromDiscogs: (r: DbRecord) => Promise<void>;
  // Puts a for-sale-again record back in the Discogs collection and
  // clears its flag. Busy ids are in discogsReadding.
  readdToDiscogs: (r: DbRecord) => Promise<void>;
  discogsReadding: Set<number>;
  // The one mark-sold path: sale desk, paid invoice, held order, catalog drawer.
  // `terms` carries what the desk negotiated: per-record prices and the
  // order credit; without it the records' own negotiated prices apply and
  // the order keeps whatever credit it has.
  markRecordsSold: (
    targets: DbRecord[],
    buyer: string,
    terms?: SaleTerms
  ) => Promise<boolean>;

  // Orders. placeOrder puts records in an order (continuing the open one
  // they share, else a new one) and mirrors the result locally; null
  // when the write failed (already toasted). `requestId` starts a fresh
  // order for that shop request's own hold. The rest edit one order.
  placeOrder: (
    targets: DbRecord[],
    buyer: string,
    status: "held" | "invoiced" | "paid",
    extra?: Partial<Order>,
    requestId?: number
  ) => Promise<PlacedOrder | null>;
  // Change the credit (and its note) on an order in place.
  saveOrderCredit: (order: Order, credit: number, note: string) => Promise<boolean>;
  applyPlacedOrder: (placed: PlacedOrder) => void;
  upsertOrderLocal: (order: Order) => void;
  renameBuyer: (order: Order, buyer: string) => Promise<boolean>;
  // Tie two paid orders into one sale (one review request and review for
  // both), or undo it. No confirm — callers ask first.
  combineOrders: (a: Order, b: Order) => Promise<boolean>;
  splitOrder: (order: Order) => Promise<boolean>;
  // Let a held order go: its records back on the shop, the order
  // cancelled. `quiet` leaves the toasts to the caller.
  releaseOrder: (order: Order, opts?: { quiet?: boolean }) => Promise<boolean>;
  // Release one record's hold; a held order it leaves empty is cancelled.
  releaseHold: (r: DbRecord) => Promise<boolean>;
  // The one un-sell path: records back on the shop, out of their parcels,
  // an order left empty cancelled. No confirm — callers ask first.
  unsellRecords: (targets: DbRecord[]) => Promise<boolean>;
  // A sold record that couldn't be found: off its paid order (which keeps
  // its price as removed_total), out of the stock for good, and out of
  // the Discogs collection. No confirm — callers ask first.
  removeMissingRecord: (r: DbRecord) => Promise<boolean>;

  // Two separate selections: what's on the sale desk, and the picks for
  // the weekly Reddit post. `selectionMode` says which one the Catalog's
  // Sel checkboxes edit — the desk (default) or the weekly picks — so
  // working a sale never disturbs the picks, and the other way round.
  saleIds: Set<number>;
  setSaleIds: Setter<Set<number>>;
  weeklyIds: Set<number>;
  setWeeklyIds: Setter<Set<number>>;
  selectionMode: "sale" | "weekly";
  setSelectionMode: Setter<"sale" | "weekly">;
  saleBuyer: string;
  setSaleBuyer: Setter<string>;
  saleEmail: string;
  setSaleEmail: Setter<string>;
  // Where the buyer on the desk came from: a Reddit DM (the default) or
  // the shop's email form. An email buyer's order carries their email and
  // shows their name without the u/ prefix.
  saleChannel: RequestChannel;
  setSaleChannel: Setter<RequestChannel>;
  // Negotiated prices as typed at the desk, keyed by record id (blank =
  // listed price), and the order credit with its reason. Persisted to the
  // records/order on Hold, PayPal invoice, or Mark sold.
  salePrices: Record<number, string>;
  setSalePrices: Setter<Record<number, string>>;
  saleCredit: string;
  setSaleCredit: Setter<string>;
  saleCreditNote: string;
  setSaleCreditNote: Setter<string>;
  // Shipping quoted for the equipment on the desk, added to the invoice.
  saleGearShipping: string;
  setSaleGearShipping: Setter<string>;
  // Tick or untick a record in whichever selection the mode points at.
  toggleSelected: (id: number) => void;
  // Empty the desk: its records, buyer and terms. The weekly picks stay.
  clearSaleDesk: () => void;
  // Drop the weekly picks and hand the checkboxes back to the desk.
  clearWeeklyPicks: () => void;
};

// How a Discogs removal went. "ambiguous" = the collection has more than
// one copy of the release, so nothing was deleted — the seller removes
// the right copy on Discogs by hand. Only removed/gone flag the record.
export type DiscogsOutcome = "removed" | "gone" | "ambiguous" | "failed";

export const discogsStatusText = (outcome: DiscogsOutcome, error?: string) =>
  outcome === "removed"
    ? "Removed from Discogs ✓"
    : outcome === "gone"
      ? "Already gone from Discogs ✓"
      : error || "Failed";

// What the sale desk negotiated, handed to the mark-sold path.
export type { SaleTerms };

const AdminContext = createContext<AdminContextValue | null>(null);

export function useAdmin(): AdminContextValue {
  const ctx = useContext(AdminContext);
  if (!ctx) throw new Error("useAdmin must be used inside <AdminProvider>");
  return ctx;
}

// Ask for a lazily-loaded table from a page; returns its load state so the
// page can show "Loading…" instead of an empty state. `when` defers the
// request (e.g. events only once a drawer opens).
export function useSlice(name: SliceName, when = true): SliceStatus {
  const { sliceStatus, ensureSlice } = useAdmin();
  useEffect(() => {
    if (when) ensureSlice(name);
  }, [name, when, ensureSlice]);
  return sliceStatus[name];
}

let toastSeq = 0;

// Coming back to the tab reloads the tables quietly if they're older than this.
const QUIET_REFRESH_SECONDS = 60;

export function AdminProvider({ children }: { children: ReactNode }) {
  const { supabase, session } = useAdminSession();

  const [records, setRecords] = useState<DbRecord[]>([]);
  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [pending, setPending] = useState<PendingPriceChange[]>([]);
  const [runs, setRuns] = useState<PriceRun[]>([]);
  const [orderRequests, setOrderRequests] = useState<OrderRequest[]>([]);
  const [messages, setMessages] = useState<ShopMessage[]>([]);
  const [sentMessages, setSentMessages] = useState<ShopMessage[]>([]);
  const [junkMessages, setJunkMessages] = useState<ShopMessage[]>([]);
  const [reviews, setReviews] = useState<ShopReview[]>([]);
  const [reviewInvites, setReviewInvites] = useState<ReviewInvite[]>([]);
  const [interest, setInterest] = useState<Record<number, RecordInterest>>({});
  // Raw shopper events for the last 60 days, newest first (capped at 5000).
  const [events, setEvents] = useState<RecordEventRow[]>([]);
  // Shop page loads for the last 60 days, newest first (capped at 10000).
  const [visits, setVisits] = useState<ShopVisitRow[]>([]);
  const [market, setMarket] = useState<MarketMap>({});
  const [redditPosts, setRedditPosts] = useState<RedditPost[]>([]);
  const [postUrl, setPostUrl] = useState("");
  // What the last weekly post covered — mirrors settings.reddit_post_records.
  const [postedInfo, setPostedInfo] = useState<PostedInfo>({
    ids: [],
    posted_at: null,
  });

  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadedAt, setLoadedAt] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [clipboardFallback, setClipboardFallback] = useState<null | {
    title: string;
    text: string;
  }>(null);

  const [savingIds, setSavingIds] = useState<Set<number>>(new Set());
  const setSaving = useCallback((id: number, on: boolean) => {
    setSavingIds((prev) => {
      if (prev.has(id) === on) return prev;
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const [closedRequests, setClosedRequests] = useState<OrderRequest[]>([]);
  const [closedMessages, setClosedMessages] = useState<ShopMessage[]>([]);

  const [saleIds, setSaleIds] = useState<Set<number>>(new Set());
  const [weeklyIds, setWeeklyIds] = useState<Set<number>>(new Set());
  const [selectionMode, setSelectionMode] = useState<"sale" | "weekly">("sale");
  const [saleBuyer, setSaleBuyer] = useState("");
  const [saleEmail, setSaleEmail] = useState("");
  const [saleChannel, setSaleChannel] = useState<RequestChannel>("reddit");
  const [salePrices, setSalePrices] = useState<Record<number, string>>({});
  const [saleCredit, setSaleCredit] = useState("");
  const [saleCreditNote, setSaleCreditNote] = useState("");
  const [saleGearShipping, setSaleGearShipping] = useState("");

  const pushToast = useCallback(
    (kind: Toast["kind"], text: string, action?: Toast["action"]) => {
      const id = ++toastSeq;
      setToasts((prev) => [
        // Only one success toast at a time — rapid blur-saves shouldn't stack
        ...(kind === "success" ? prev.filter((t) => t.kind !== "success") : prev),
        { id, kind, text, action },
      ]);
      // A toast that offers an action stays long enough to be acted on.
      const ttl = action ? 20000 : kind === "success" ? 2500 : kind === "info" ? 8000 : 10000;
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, ttl);
    },
    []
  );

  // One question at a time: asking again cancels the one still open.
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const confirm = useCallback(
    (message: string, confirmLabel?: string) =>
      new Promise<boolean>((resolve) => {
        setConfirmRequest((prev) => {
          prev?.resolve(false);
          return {
            message,
            confirmLabel,
            resolve: (ok) => {
              setConfirmRequest(null);
              resolve(ok);
            },
          };
        });
      }),
    []
  );

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Clipboard writes fall back to a copyable modal (window.prompt truncates
  // multi-KB markdown). Returns whether the silent copy worked.
  const copyText = useCallback(
    async (text: string, fallbackTitle: string): Promise<boolean> => {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        setClipboardFallback({ title: fallbackTitle, text });
        return false;
      }
    },
    []
  );

  const getAccessToken = useCallback(async () => {
    const {
      data: { session: current },
    } = await supabase.auth.getSession();
    return current?.access_token ?? "";
  }, [supabase]);

  const sendShopEmail = useCallback(
    async (body: ShopEmailBody): Promise<boolean> => {
      try {
        const res = await fetch("/api/email-reply", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${await getAccessToken()}`,
          },
          body: JSON.stringify(body),
        });
        const json = (await res.json().catch(() => ({}))) as {
          error?: string;
          sent?: ShopMessage | null;
        };
        if (!res.ok) {
          pushToast("error", json.error || `Email failed (${res.status})`);
          return false;
        }
        const sent = json.sent;
        if (sent) {
          setSentMessages((prev) => [sent, ...prev.filter((m) => m.id !== sent.id)]);
        }
        return true;
      } catch {
        pushToast("error", "Email failed — couldn't reach the server");
        return false;
      }
    },
    [getAccessToken, pushToast]
  );

  // --- Lazy slices ---
  const [sliceStatus, setSliceStatus] = useState<Record<SliceName, SliceStatus>>(
    () =>
      Object.fromEntries(SLICE_NAMES.map((n) => [n, "idle"])) as Record<
        SliceName,
        SliceStatus
      >
  );
  // Slices some page has asked for; Refresh reloads exactly these.
  const requestedSlices = useRef<Set<SliceName>>(new Set());

  // `silent` (the quiet refresh) swaps the rows in without the page's
  // "Loading…" state, and keeps what's there if the reload fails.
  const loadSlice = useCallback(
    async (name: SliceName, silent = false) => {
      if (!silent) setSliceStatus((prev) => ({ ...prev, [name]: "loading" }));
      const fail = (what: string, message: string) => {
        if (silent) return;
        setSliceStatus((prev) => ({ ...prev, [name]: "error" }));
        pushToast("error", `${what} didn't load: ${message}`);
      };
      const ok = () =>
        setSliceStatus((prev) => ({ ...prev, [name]: "loaded" }));
      switch (name) {
        case "pending": {
          const res = await supabase
            .from("pending_price_changes")
            .select("*, records(artist, title, pressing, price)")
            .eq("status", "pending")
            .order("created_at", { ascending: false });
          if (res.error) return fail("Pending price changes", res.error.message);
          setPending((res.data ?? []) as PendingPriceChange[]);
          return ok();
        }
        case "runs": {
          const res = await supabase
            .from("price_runs")
            .select("*")
            .order("ran_at", { ascending: false })
            .limit(14);
          if (res.error) return fail("Price runs", res.error.message);
          setRuns((res.data ?? []) as PriceRun[]);
          return ok();
        }
        case "interest": {
          const res = await supabase.from("record_interest").select("*");
          if (res.error) return fail("Interest data", res.error.message);
          setInterest(
            Object.fromEntries(
              ((res.data ?? []) as RecordInterest[]).map((x) => [x.record_id, x])
            )
          );
          return ok();
        }
        case "events": {
          const since = new Date(
            Date.now() - REPORT_DAYS * 24 * 60 * 60 * 1000
          ).toISOString();
          const res = await loadPaged<RecordEventRow>(
            (from, to) =>
              supabase
                .from("record_events")
                .select("record_id,event_type,session_id,created_at")
                .gte("created_at", since)
                .order("created_at", { ascending: false })
                .order("id", { ascending: false })
                .range(from, to),
            5000
          );
          if (res.error) return fail("Interest history", res.error.message);
          setEvents(res.data);
          return ok();
        }
        case "visits": {
          const since = new Date(
            Date.now() - REPORT_DAYS * 24 * 60 * 60 * 1000
          ).toISOString();
          const res = await loadPaged<ShopVisitRow>(
            (from, to) =>
              supabase
                .from("shop_visits")
                .select("*")
                .gte("created_at", since)
                .order("created_at", { ascending: false })
                .order("id", { ascending: false })
                .range(from, to),
            10000
          );
          if (res.error) return fail("Shop visits", res.error.message);
          setVisits(res.data);
          return ok();
        }
        case "market": {
          // Without market data, picks fall back to random order and the
          // post just omits the scarcity/demand callouts.
          const res = await loadSnapshots(supabase);
          if (res.error) return fail("Market data", res.error.message);
          setMarket(
            latestMarket((res.data ?? []) as unknown as MarketSnapshotRow[])
          );
          return ok();
        }
        case "redditPosts": {
          const res = await supabase
            .from("reddit_posts")
            .select("*")
            .order("created_at", { ascending: false });
          if (res.error) return fail("Post archive", res.error.message);
          setRedditPosts((res.data ?? []) as RedditPost[]);
          return ok();
        }
        case "closedRequests": {
          const res = await supabase
            .from("order_requests")
            .select("*")
            .in("status", ["completed", "dismissed"])
            .order("updated_at", { ascending: false })
            .limit(50);
          if (res.error) return fail("Closed requests", res.error.message);
          setClosedRequests((res.data ?? []) as OrderRequest[]);
          return ok();
        }
        case "closedMessages": {
          const res = await supabase
            .from("shop_messages")
            .select("*")
            .eq("direction", "in")
            .eq("status", "archived")
            .order("received_at", { ascending: false })
            .limit(50);
          if (res.error) return fail("Archived messages", res.error.message);
          setClosedMessages((res.data ?? []) as ShopMessage[]);
          return ok();
        }
      }
    },
    [supabase, pushToast]
  );

  const ensureSlice = useCallback(
    (name: SliceName) => {
      if (requestedSlices.current.has(name)) return;
      requestedSlices.current.add(name);
      void loadSlice(name);
    },
    [loadSlice]
  );

  // Whether the seller is mid-change: a save in flight or a question on
  // screen. The quiet refresh waits rather than swap rows under them.
  const midChange = useRef(false);
  useEffect(() => {
    midChange.current = savingIds.size > 0 || confirmRequest != null;
  }, [savingIds, confirmRequest]);
  const fetching = useRef(false);
  const lastLoaded = useRef(0);

  // The tables every page needs: records, the reddit settings, open order
  // requests, parcels, invoices, and orders. Page-specific tables are slices.
  // `silent` is the quiet refresh: no "Refreshing…", no toasts, and nothing
  // is replaced unless every table came back.
  const fetchTables = useCallback(async (silent: boolean) => {
    if (silent && fetching.current) return;
    fetching.current = true;
    if (!silent) {
      setLoadError("");
      setLoading(true);
    }
    const [
      recordsRes,
      settingsRes,
      requestsRes,
      shipmentsRes,
      invoicesRes,
      ordersRes,
      messagesRes,
      sentRes,
      junkRes,
      reviewsRes,
      invitesRes,
    ] = await Promise.all([
        supabase.from("records").select("*").order("artist").order("title"),
        supabase
          .from("settings")
          .select("key,value")
          .in("key", ["reddit_post_url", "reddit_post_records"]),
        supabase
          .from("order_requests")
          .select("*")
          .in("status", ["new", "loaded"])
          .order("created_at", { ascending: false })
          .limit(50),
        supabase
          .from("shipments")
          .select("*")
          .order("created_at", { ascending: false }),
        supabase.from("invoices").select("*"),
        supabase
          .from("orders")
          .select("*")
          .order("created_at", { ascending: false }),
        supabase
          .from("shop_messages")
          .select("*")
          .eq("direction", "in")
          .in("status", ["new", "read", "replied"])
          .order("received_at", { ascending: false })
          .limit(50),
        supabase
          .from("shop_messages")
          .select("*")
          .eq("direction", "out")
          .order("received_at", { ascending: false })
          .limit(200),
        supabase
          .from("shop_messages")
          .select("*")
          .eq("direction", "in")
          .eq("status", "junk")
          .gte("received_at", new Date(Date.now() - JUNK_DAYS * 86_400_000).toISOString())
          .order("received_at", { ascending: false })
          .limit(50),
        supabase
          .from("shop_reviews")
          .select("*")
          .order("created_at", { ascending: false })
          .limit(200),
        supabase
          .from("review_invites")
          .select("*")
          .order("created_at", { ascending: false })
          .limit(200),
      ]);
    fetching.current = false;
    if (silent) {
      const failed = [
        recordsRes,
        settingsRes,
        requestsRes,
        shipmentsRes,
        invoicesRes,
        ordersRes,
        messagesRes,
        sentRes,
        junkRes,
        reviewsRes,
        invitesRes,
      ].some((r) => r.error);
      // Something changed hands while the rows were on their way: what
      // came back may already be out of date, so wait for the next return.
      if (failed || midChange.current) return;
    } else {
      setLoading(false);
    }
    if (recordsRes.error || requestsRes.error) {
      setLoadError(
        recordsRes.error?.message || requestsRes.error?.message || "Failed to load"
      );
      return;
    }
    setRecords((recordsRes.data ?? []) as DbRecord[]);
    // The rest are non-fatal — an error leaves that panel empty, but say so
    // instead of failing silently.
    if (shipmentsRes.error) {
      pushToast("error", `Shipments didn't load: ${shipmentsRes.error.message}`);
    }
    if (invoicesRes.error) {
      pushToast("error", `Invoice costs didn't load: ${invoicesRes.error.message}`);
    }
    if (ordersRes.error) {
      pushToast("error", `Orders didn't load: ${ordersRes.error.message}`);
    }
    if (messagesRes.error) {
      pushToast("error", `Messages didn't load: ${messagesRes.error.message}`);
    }
    setMessages((messagesRes.data ?? []) as ShopMessage[]);
    if (sentRes.error) {
      pushToast("error", `Sent replies didn't load: ${sentRes.error.message}`);
    }
    setSentMessages((sentRes.data ?? []) as ShopMessage[]);
    if (junkRes.error) {
      pushToast("error", `Junk mail didn't load: ${junkRes.error.message}`);
    }
    setJunkMessages((junkRes.data ?? []) as ShopMessage[]);
    if (reviewsRes.error || invitesRes.error) {
      pushToast(
        "error",
        `Reviews didn't load: ${reviewsRes.error?.message ?? invitesRes.error?.message}`
      );
    }
    setReviews((reviewsRes.data ?? []) as ShopReview[]);
    setReviewInvites((invitesRes.data ?? []) as ReviewInvite[]);
    setShipments((shipmentsRes.data ?? []) as Shipment[]);
    setInvoices((invoicesRes.data ?? []) as Invoice[]);
    setOrders((ordersRes.data ?? []) as Order[]);
    setOrderRequests((requestsRes.data ?? []) as OrderRequest[]);
    const settingsMap = new Map(
      ((settingsRes.data ?? []) as { key: string; value: string }[]).map(
        (s) => [s.key, s.value]
      )
    );
    setPostUrl(settingsMap.get("reddit_post_url") ?? "");
    try {
      const saved = JSON.parse(settingsMap.get("reddit_post_records") || "null");
      if (saved && Array.isArray(saved.ids)) {
        setPostedInfo({
          ids: saved.ids.filter((id: unknown) => typeof id === "number"),
          posted_at: typeof saved.posted_at === "string" ? saved.posted_at : null,
        });
      }
    } catch {
      // Malformed saved post list — treat as no saved post.
    }
    lastLoaded.current = Date.now();
    setLoadedAt(lastLoaded.current);
    // Quietly, only the price changes waiting (the Pricing badge) — not
    // the 60 days of shop visits behind the Numbers.
    await Promise.all(
      [...requestedSlices.current]
        .filter((name) => !silent || name === "pending")
        .map((name) => loadSlice(name, silent))
    );
  }, [supabase, pushToast, loadSlice]);

  const loadData = useCallback(() => fetchTables(false), [fetchTables]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Coming back to the tab — from PayPal, the mail, the post office —
  // shows what changed meanwhile without a click on Refresh: a paid
  // invoice, a new request, a review. At most once a minute, and never
  // while a save is in flight or a confirm is open.
  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState !== "visible") return;
      if (midChange.current || !lastLoaded.current) return;
      if (Date.now() - lastLoaded.current < QUIET_REFRESH_SECONDS * 1000) return;
      void fetchTables(true);
    };
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [fetchTables]);

  // Keep this browser's visits to the admin's own domain out of Vercel
  // Analytics. The shop is another domain and can't see this flag: there
  // the owner opens the "Don't count this browser" link (lib/no-track.ts).
  useEffect(() => {
    try {
      localStorage.setItem(NO_TRACK, "1");
    } catch {}
  }, []);

  const updateRecord = useCallback(
    async (id: number, patch: Partial<DbRecord>, opts?: { quiet?: boolean }) => {
      setSaving(id, true);
      const { error } = await supabase
        .from("records")
        // A patch may carry updated_at to keep it: the shop reads a recent
        // updated_at under a lower price as a fresh drop ("Drink me").
        .update({ updated_at: new Date().toISOString(), ...patch })
        .eq("id", id);
      setSaving(id, false);
      if (error) {
        pushToast("error", `Save failed: ${error.message}`);
        return false;
      }
      setRecords((prev) =>
        prev.map((r) => (r.id === id ? { ...r, ...patch } : r))
      );
      if (!opts?.quiet) pushToast("success", "Saved ✓");
      return true;
    },
    [supabase, pushToast, setSaving]
  );

  // One patch across many rows, in a single write.
  const updateRecords = useCallback(
    async (ids: number[], patch: Partial<DbRecord>, opts?: { quiet?: boolean }) => {
      if (ids.length === 0) return true;
      const { error } = await supabase
        .from("records")
        .update({ ...patch, updated_at: new Date().toISOString() })
        .in("id", ids);
      if (error) {
        pushToast("error", `Save failed: ${error.message}`);
        return false;
      }
      const idSet = new Set(ids);
      setRecords((prev) =>
        prev.map((r) => (idSet.has(r.id) ? { ...r, ...patch } : r))
      );
      if (!opts?.quiet) pushToast("success", "Saved ✓");
      return true;
    },
    [supabase, pushToast]
  );

  const upsertInvoiceLocal = useCallback((inv: Invoice) => {
    setInvoices((prev) =>
      prev.some((i) => i.paypal_invoice_id === inv.paypal_invoice_id)
        ? prev.map((i) =>
            i.paypal_invoice_id === inv.paypal_invoice_id ? { ...i, ...inv } : i
          )
        : [...prev, inv]
    );
  }, []);

  const upsertShipmentLocal = useCallback((s: Shipment) => {
    setShipments((prev) =>
      prev.some((x) => x.id === s.id)
        ? prev.map((x) => (x.id === s.id ? { ...x, ...s } : x))
        : [s, ...prev]
    );
  }, []);

  const patchShipmentLocal = useCallback((id: number, patch: Partial<Shipment>) => {
    setShipments((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }, []);

  const byId = useMemo(
    () => new Map(records.map((r) => [r.id, r])),
    [records]
  );
  const ordersById = useMemo(
    () => new Map(orders.map((o) => [o.id, o])),
    [orders]
  );

  // --- Orders ---
  const upsertOrderLocal = useCallback((order: Order) => {
    setOrders((prev) =>
      prev.some((o) => o.id === order.id)
        ? prev.map((o) => (o.id === order.id ? { ...o, ...order } : o))
        : [order, ...prev]
    );
  }, []);

  // Mirror a placement: the order row, the held orders it emptied, the
  // records that moved into it, and the ones it let go.
  const applyPlacedOrder = useCallback(
    (placed: PlacedOrder) => {
      upsertOrderLocal(placed.order);
      if (placed.cancelledIds.length > 0) {
        const gone = new Set(placed.cancelledIds);
        setOrders((prev) =>
          prev.map((o) => (gone.has(o.id) ? { ...o, status: "cancelled" } : o))
        );
      }
      if (placed.movedIds.length > 0) {
        const moved = new Set(placed.movedIds);
        setRecords((prev) =>
          prev.map((r) =>
            moved.has(r.id) ? { ...r, order_id: placed.order.id } : r
          )
        );
      }
      if (placed.releasedIds?.length) {
        const released = new Set(placed.releasedIds);
        setRecords((prev) =>
          prev.map((r) =>
            released.has(r.id)
              ? { ...r, hold_buyer: null, hold_until: null, order_id: null, negotiated_price: null }
              : r
          )
        );
      }
    },
    [upsertOrderLocal]
  );

  async function placeOrder(
    targets: DbRecord[],
    buyer: string,
    status: "held" | "invoiced" | "paid",
    extra?: Partial<Order>,
    requestId?: number
  ): Promise<PlacedOrder | null> {
    try {
      const placed = await placeOrderDb(supabase, targets, buyer, status, {
        requests: orderRequests,
        extra,
        requestId,
      });
      applyPlacedOrder(placed);
      return placed;
    } catch (e) {
      pushToast("error", e instanceof Error ? e.message : "Couldn't save the order");
      return null;
    }
  }

  async function saveOrderCredit(order: Order, credit: number, note: string) {
    const patch = {
      credit,
      credit_note: note.trim(),
      updated_at: new Date().toISOString(),
    };
    const { error } = await supabase
      .from("orders")
      .update(patch)
      .eq("id", order.id);
    if (error) {
      pushToast("error", `Couldn't save the credit: ${error.message}`);
      return false;
    }
    setOrders((prev) =>
      prev.map((o) => (o.id === order.id ? { ...o, ...patch } : o))
    );
    return true;
  }

  async function renameBuyer(order: Order, buyer: string) {
    try {
      const saved = await renameOrderBuyer(supabase, order, buyer);
      upsertOrderLocal(saved);
      const name = saved.buyer_username;
      setRecords((prev) =>
        prev.map((r) =>
          r.order_id !== order.id
            ? r
            : r.sold
              ? { ...r, buyer_username: name }
              : r.hold_buyer != null
                ? { ...r, hold_buyer: name }
                : r
        )
      );
      setShipments((prev) =>
        prev.map((s) =>
          s.order_id === order.id ? { ...s, buyer_username: name } : s
        )
      );
      pushToast("success", `Buyer renamed to ${buyerLabel(name, order.buyer_email)} ✓`);
      return true;
    } catch (e) {
      pushToast("error", e instanceof Error ? e.message : "Rename failed");
      return false;
    }
  }

  async function combineOrders(a: Order, b: Order) {
    const plan = combinePlan(orders, a.id, b.id);
    if (!plan.ok) {
      pushToast("error", plan.error);
      return false;
    }
    try {
      const saved = await combineOrdersDb(supabase, plan);
      if (saved.length === 0) throw new Error("Couldn't combine the orders: nothing was saved");
      saved.forEach(upsertOrderLocal);
      const ids = [
        plan.rootId,
        ...orders.filter((o) => o.combined_into === plan.rootId).map((o) => o.id),
        ...plan.ids,
      ];
      const sale = [...new Set(ids)].sort((x, y) => x - y);
      pushToast("success", `Orders ${orderNumbers(sale)} are now one sale ✓`);
      return true;
    } catch (e) {
      pushToast("error", e instanceof Error ? e.message : "Couldn't combine the orders");
      return false;
    }
  }

  async function splitOrder(order: Order) {
    const ids = splitPlan(orders, order.id);
    if (ids.length === 0) {
      pushToast("error", `Order #${order.id} isn't combined with another`);
      return false;
    }
    try {
      const saved = await splitOrdersDb(supabase, ids);
      if (saved.length === 0) throw new Error("Couldn't split the orders: nothing was saved");
      saved.forEach(upsertOrderLocal);
      pushToast("success", "Split — each order is its own sale again ✓");
      return true;
    } catch (e) {
      pushToast("error", e instanceof Error ? e.message : "Couldn't split the orders");
      return false;
    }
  }

  async function releaseOrder(order: Order, opts: { quiet?: boolean } = {}) {
    try {
      const released = new Set(await releaseOrderDb(supabase, order));
      setRecords((prev) =>
        prev.map((r) =>
          released.has(r.id)
            ? { ...r, hold_buyer: null, hold_until: null, order_id: null }
            : r
        )
      );
      setOrders((prev) =>
        prev.map((o) => (o.id === order.id ? { ...o, status: "cancelled" } : o))
      );
      if (opts.quiet) return true;
      pushToast(
        "success",
        `Released ${released.size} record${released.size === 1 ? "" : "s"}. Back on the shop.`
      );
      // Anyone who asked after this buyer was told they'd hear about it.
      const waiting = waitingRequests(released, order, orderRequests);
      if (waiting.length > 0) {
        pushToast(
          "info",
          `Also asked for: ${waiting.map((r) => r.ref_code).join(", ")}. They were waiting on this sale, so their card on the Sell page is ready to invoice.`
        );
      }
      return true;
    } catch (e) {
      pushToast("error", e instanceof Error ? e.message : "Release failed");
      return false;
    }
  }
  const [discogsStatus, setDiscogsStatus] = useState<Record<number, string>>({});

  // Shared by the per-record flow and the bulk "remove all sold" button.
  // "gone" means Discogs already doesn't have it — success for our purposes.
  async function discogsRemoveRequest(
    releaseId: number
  ): Promise<{ outcome: DiscogsOutcome; error?: string; folderId?: number }> {
    try {
      const {
        data: { session: current },
      } = await supabase.auth.getSession();
      const res = await fetch("/api/discogs-remove", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${current?.access_token ?? ""}`,
        },
        body: JSON.stringify({ releaseId }),
      });
      const body = await res.json();
      if (res.ok) return { outcome: "removed", folderId: body.folderId };
      if (res.status === 404) return { outcome: "gone", error: body.error };
      if (res.status === 409 && body.ambiguous) {
        return { outcome: "ambiguous", error: body.error };
      }
      return { outcome: "failed", error: body.error || "Failed" };
    } catch {
      return { outcome: "failed", error: "Request failed" };
    }
  }

  // Persists that the copy is out of the Discogs collection so the bulk
  // button can skip it on later runs. Deliberately quiet — no toast, and a
  // failure just means the record gets retried (and 404s) next time.
  // The folder, when the removal knew it, is where a re-add puts it back.
  async function flagDiscogsRemoved(id: number, folderId?: number) {
    const patch = {
      discogs_removed: true,
      discogs_folder_id: folderId ?? null,
    };
    const { error } = await supabase
      .from("records")
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq("id", id);
    if (!error) {
      setRecords((prev) =>
        prev.map((r) => (r.id === id ? { ...r, ...patch } : r))
      );
    }
  }

  const [discogsReadding, setDiscogsReadding] = useState<Set<number>>(new Set());

  async function readdToDiscogs(r: DbRecord) {
    if (!r.discogs_release_id || discogsReadding.has(r.id)) return;
    setDiscogsReadding((prev) => new Set(prev).add(r.id));
    try {
      const {
        data: { session: current },
      } = await supabase.auth.getSession();
      const send = (force: boolean) =>
        fetch("/api/discogs-readd", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${current?.access_token ?? ""}`,
          },
          body: JSON.stringify({
            releaseId: r.discogs_release_id,
            folderId: r.discogs_folder_id ?? null,
            force,
          }),
        });
      let res = await send(false);
      let body = await res.json();
      // Already in the collection: re-added by hand, or a keeper copy.
      let added = res.ok;
      if (res.status === 409 && body.already) {
        const addAnother = await confirm(
          `${body.error}\n\nIf you already re-added ${r.artist} — ${r.title}, just clear the flag. If that's a different copy you're keeping, add this one too.`,
          "Add another copy"
        );
        if (!addAnother) {
          if (
            await confirm(
              `Clear the "re-add to Discogs" flag on ${r.artist} — ${r.title} without adding anything?`,
              "Clear flag"
            )
          ) {
            await updateRecord(r.id, { discogs_removed: false, discogs_folder_id: null });
          }
          return;
        }
        res = await send(true);
        body = await res.json();
        added = res.ok;
      }
      if (!added) {
        pushToast("error", body.error || "Re-add to Discogs failed");
        return;
      }
      // Added on Discogs even if clearing the flag fails — updateRecord
      // toasts that, and the manual "I re-added it ✓" clears it later.
      await updateRecord(
        r.id,
        { discogs_removed: false, discogs_folder_id: null },
        { quiet: true }
      );
      pushToast(
        "success",
        `${r.artist} — ${r.title} is back in your Discogs collection${body.folderId === 1 ? " (Uncategorized)" : ""}.`
      );
    } catch {
      pushToast("error", "Re-add to Discogs failed");
    } finally {
      setDiscogsReadding((prev) => {
        const next = new Set(prev);
        next.delete(r.id);
        return next;
      });
    }
  }

  async function removeFromDiscogs(r: DbRecord) {
    if (!r.discogs_release_id) return;
    setDiscogsStatus((prev) => ({ ...prev, [r.id]: "Removing…" }));
    const { outcome, error, folderId } = await discogsRemoveRequest(r.discogs_release_id);
    setDiscogsStatus((prev) => ({ ...prev, [r.id]: discogsStatusText(outcome, error) }));
    if (outcome === "removed" || outcome === "gone") await flagDiscogsRemoved(r.id, folderId);
  }

  // The Discogs removal is offered once a sale can't come back — every
  // record of the order boxed and every box tracked — wherever the last
  // tracking number landed (the card, a label PDF, a PayPal sync). The
  // delete can't be undone, and before shipping a refund would put the
  // record back on the shelf. Offered, not asked: several orders can
  // finish at once. What was already ready at load is left to the Next up
  // chip and the catalog's bulk button, which also catch a skipped toast.
  const discogsOffered = useRef<Set<number> | null>(null);
  useEffect(() => {
    if (loading || records.length === 0) return;
    const ready = discogsReady(records, shipments, orders);
    if (discogsOffered.current === null) {
      discogsOffered.current = new Set(ready.map((r) => r.id));
      return;
    }
    const seen = discogsOffered.current;
    const fresh = ready.filter((r) => !seen.has(r.id));
    if (fresh.length === 0) return;
    for (const r of fresh) seen.add(r.id);
    pushToast(
      "info",
      `${fresh.length} shipped record${fresh.length > 1 ? "s are" : " is"} still in your Discogs collection.`,
      {
        label: "Remove",
        onClick: async () => {
          // Sequential to be gentle on Discogs rate limits
          for (const r of fresh) {
            await removeFromDiscogs(r);
          }
        },
      }
    );
    // removeFromDiscogs is recreated each render; the toast keeps the one it was given.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, records, shipments, orders, pushToast]);

  // Stable identity (memoised catalog rows take it as a prop); it reads the
  // current records through a ref rather than closing over them.
  const recordsRef = useRef(records);
  useEffect(() => {
    recordsRef.current = records;
  }, [records]);
  const toggleSelected = useCallback(
    (id: number) => {
      const flip = (prev: Set<number>) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      };
      if (selectionMode === "weekly") {
        setWeeklyIds(flip);
        return;
      }
      setSaleIds(flip);
      // Seed the buyer input from an active hold the first time it's useful
      setSaleBuyer((prev) => {
        if (prev.trim()) return prev;
        const r = recordsRef.current.find((x) => x.id === id);
        return r && holdActive(r) && r.hold_buyer ? r.hold_buyer : prev;
      });
    },
    [selectionMode]
  );

  // Release one record's hold. The record leaves a held order (which is
  // cancelled once empty); an invoiced order keeps it, since the invoice
  // still covers it.
  async function releaseHold(r: DbRecord) {
    // A live invoice's hold ends with the invoice — cancel it instead, or
    // the buyer can still pay for a record that's back on the shop.
    if (invoiceHold(r)) {
      pushToast(
        "error",
        `On invoice ${r.paypal_invoice_id ?? ""}. Cancel it from its card on the Sell page to release the record.`
      );
      return false;
    }
    const order = r.order_id != null ? ordersById.get(r.order_id) : null;
    const leaving = order?.status === "held";
    const ok = await updateRecord(r.id, {
      hold_buyer: null,
      hold_until: null,
      ...(leaving ? { order_id: null, negotiated_price: null } : {}),
    });
    if (!ok || !leaving || !order) return ok;
    const others = recordsRef.current.some(
      (x) => x.id !== r.id && x.order_id === order.id && !x.sold
    );
    if (others) return true;
    const { error } = await supabase
      .from("orders")
      .update({ status: "cancelled", updated_at: new Date().toISOString() })
      .eq("id", order.id);
    if (!error) {
      setOrders((prev) =>
        prev.map((o) => (o.id === order.id ? { ...o, status: "cancelled" } : o))
      );
    }
    return true;
  }

  async function unsellRecords(targets: DbRecord[]) {
    const sold = targets.filter((r) => r.sold);
    if (sold.length === 0) return false;
    const plan = unsellPlan(sold, recordsRef.current, shipments, orders);
    const now = new Date().toISOString();
    const patch = unsoldPatch();
    const { error } = await supabase
      .from("records")
      .update({ ...patch, updated_at: now })
      .in(
        "id",
        sold.map((r) => r.id)
      );
    if (error) {
      pushToast("error", `Un-sell failed: ${error.message}`);
      return false;
    }
    const ids = new Set(sold.map((r) => r.id));
    setRecords((prev) => prev.map((r) => (ids.has(r.id) ? { ...r, ...patch } : r)));
    // The tidy-up is best-effort: the records are already back on the
    // shop; a parcel or order that didn't update is named in the toast.
    const problems: string[] = [];
    for (const p of plan.parcels) {
      const { error: parcelError } = p.remove
        ? await supabase.from("shipments").delete().eq("id", p.id)
        : await supabase
            .from("shipments")
            .update({ record_ids: p.record_ids, updated_at: now })
            .eq("id", p.id);
      if (parcelError) problems.push(`parcel #${p.id}`);
      else if (p.remove) setShipments((prev) => prev.filter((s) => s.id !== p.id));
      else patchShipmentLocal(p.id, { record_ids: p.record_ids });
    }
    if (plan.cancelOrderIds.length > 0) {
      const { error: orderError } = await supabase
        .from("orders")
        .update({ status: "cancelled", updated_at: now })
        .in("id", plan.cancelOrderIds);
      if (orderError) problems.push("its order");
      else {
        const cancelled = new Set(plan.cancelOrderIds);
        setOrders((prev) =>
          prev.map((o) => (cancelled.has(o.id) ? { ...o, status: "cancelled" } : o))
        );
      }
    }
    const n = sold.length;
    const message = [
      `${n} record${n === 1 ? "" : "s"} un-sold — back on the shop.`,
      plan.offDiscogs.length > 0
        ? `${plan.offDiscogs.length} already came out of your Discogs collection — re-add ${plan.offDiscogs.length === 1 ? "it" : "them"} there.`
        : "",
      problems.length > 0 ? `Couldn't update ${problems.join(", ")} — Refresh and check.` : "",
    ]
      .filter(Boolean)
      .join(" ");
    pushToast(problems.length > 0 ? "error" : plan.offDiscogs.length > 0 ? "info" : "success", message);
    return true;
  }

  async function removeMissingRecord(r: DbRecord) {
    const order = r.order_id != null ? ordersById.get(r.order_id) : undefined;
    const block = missingBlock(r, recordsRef.current, shipments, order);
    if (block || !order) {
      pushToast("error", block ?? "That record isn't on an order.");
      return false;
    }
    const plan = missingPlan(r, recordsRef.current, shipments, order);
    let saved: Order;
    try {
      saved = await removeMissing(supabase, r, order, plan);
    } catch (e) {
      pushToast("error", e instanceof Error ? e.message : "Couldn't take the record off the order");
      return false;
    }
    setOrders((prev) => prev.map((o) => (o.id === saved.id ? { ...o, ...saved } : o)));
    for (const p of plan.parcels) {
      if (p.remove) setShipments((prev) => prev.filter((s) => s.id !== p.id));
      else patchShipmentLocal(p.id, { record_ids: p.record_ids });
    }
    setRecords((prev) => prev.filter((x) => x.id !== r.id));
    setPending((prev) => prev.filter((x) => x.record_id !== r.id));
    // Discogs last: its delete can't be undone, so it waits until the
    // record is really gone here. The row no longer exists to flag.
    let discogs = "";
    let discogsLeft = false;
    if (r.discogs_release_id && !r.discogs_removed) {
      const { outcome, error } = await discogsRemoveRequest(r.discogs_release_id);
      discogsLeft = outcome !== "removed" && outcome !== "gone";
      discogs = discogsLeft
        ? ` It's still in your Discogs collection (${discogsStatusText(outcome, error)}) — take it out there.`
        : " It's out of your Discogs collection too.";
    }
    pushToast(
      discogsLeft ? "info" : "success",
      `"${r.artist} — ${r.title}" is off the order and out of your stock.${discogs} Refund $${plan.price.toFixed(2)} in PayPal if you haven't, then Sync from PayPal.`
    );
    return true;
  }

  // The shared mark-sold path: sale desk, paid invoice, row and bulk
  // checkboxes all land here. Puts the records in an order (paid), then
  // writes sold/price/buyer, clears holds and closes finished order
  // requests. No confirm — callers decide whether one is needed. The
  // Discogs removal isn't offered here: it waits for tracking (above).
  // Resolves true once every record landed sold.
  async function markRecordsSold(
    targets: DbRecord[],
    buyer: string,
    terms?: SaleTerms
  ): Promise<boolean> {
    if (targets.length === 0) return false;
    try {
      // The shared sale write (lib/admin/sales-db.ts): the order first —
      // it names the buyer when the desk left it blank — then the records,
      // then the requests it finished. No order, no sale.
      const result = await markSold(supabase, targets, buyer, {
        terms,
        requests: orderRequests,
        byId,
      });
      applyPlacedOrder(result.placed);
      if (result.patches.size > 0) {
        setRecords((prev) =>
          prev.map((r) => {
            const patch = result.patches.get(r.id);
            return patch ? { ...r, ...patch } : r;
          })
        );
      }
      if (result.finishedRequestIds.length > 0) {
        const finishedIds = new Set(result.finishedRequestIds);
        setOrderRequests((prev) => prev.filter((r) => !finishedIds.has(r.id)));
      }
      if (result.failure) {
        pushToast(
          "error",
          `Marked ${result.soldIds.length} of ${targets.length} sold before an error: ${result.failure}`
        );
        return false;
      }
      pushToast("success", `Marked ${result.soldIds.length} sold ✓`);
      // A request this sale only half-finished would sit open forever:
      // say so, with a way to close it.
      const justSold = new Set(result.soldIds);
      for (const req of partlySoldRequests(orderRequests, justSold, byId)) {
        const left = req.record_ids.filter(
          (id) => !justSold.has(id) && !byId.get(id)?.sold
        ).length;
        pushToast(
          "info",
          `Request ${req.ref_code} still has ${left} of ${req.record_ids.length} record${req.record_ids.length === 1 ? "" : "s"} unsold.`,
          { label: "Close request", onClick: () => void closeRequest(req, "completed") }
        );
      }
      return true;
    } catch (e) {
      pushToast("error", e instanceof Error ? e.message : "Mark sold failed");
      return false;
    }
  }

  // --- Order requests: close and reopen ---
  // Closing a request files its mail away with it (the buyer's messages
  // filed against it are archived), so nothing of a finished conversation
  // is left behind on the Sell page. Undo brings both back.
  // Dismissing a request whose records are still on hold for it lets them
  // go too, after asking: the shop would show them on hold for nobody.
  async function closeRequest(
    req: OrderRequest,
    status: "completed" | "dismissed",
    opts: { release?: boolean; quiet?: boolean } = {}
  ) {
    const held = status === "dismissed" ? heldOrderFor(req, orders) : null;
    const heldCount = held
      ? records.filter((r) => r.order_id === held.id && !r.sold).length
      : 0;
    if (held && heldCount > 0) {
      if (
        !opts.release &&
        !(await confirm(
          `Close ${req.ref_code} and release its hold? ${heldCount} record${heldCount === 1 ? " goes" : "s go"} back on the shop.`,
          "Close and release"
        ))
      )
        return false;
      if (!(await releaseOrder(held, { quiet: opts.quiet }))) return false;
    }
    const now = new Date().toISOString();
    const { error } = await supabase
      .from("order_requests")
      .update({ status, updated_at: now })
      .eq("id", req.id);
    if (error) {
      pushToast("error", `Couldn't update the request: ${error.message}`);
      return false;
    }
    setOrderRequests((prev) => prev.filter((r) => r.id !== req.id));
    setClosedRequests((prev) => [
      { ...req, status, updated_at: now },
      ...prev.filter((r) => r.id !== req.id),
    ]);
    let mail = messages.filter((m) => m.request_id === req.id);
    if (mail.length > 0) {
      const { error: mailError } = await supabase
        .from("shop_messages")
        .update({ status: "archived", updated_at: now })
        .in(
          "id",
          mail.map((m) => m.id)
        );
      // Best-effort: mail that didn't archive just stays under Conversations.
      if (mailError) mail = [];
      else {
        const gone = new Set(mail.map((m) => m.id));
        setMessages((prev) => prev.filter((m) => !gone.has(m.id)));
        setClosedMessages((prev) => [
          ...mail.map((m) => ({ ...m, status: "archived" as const })),
          ...prev.filter((m) => !gone.has(m.id)),
        ]);
      }
    }
    if (opts.quiet) return true;
    // The card leaves the open list, so offer a way back.
    pushToast("info", `Request ${req.ref_code} closed.`, {
      label: "Undo",
      onClick: () => void restoreRequest(req, mail),
    });
    return true;
  }

  // Back to the open list. An Undo passes the request and its mail as
  // they were; reopening from the Closed view brings the request back as
  // "loaded" (already seen, so it doesn't count as new) with whatever
  // archived mail is filed against it, as read.
  async function restoreRequest(req: OrderRequest, mail?: ShopMessage[]) {
    const status: OrderRequest["status"] = req.status === "new" ? "new" : "loaded";
    const now = new Date().toISOString();
    const { error } = await supabase
      .from("order_requests")
      .update({ status, updated_at: now })
      .eq("id", req.id);
    if (error) {
      pushToast("error", `Couldn't restore the request: ${error.message}`);
      return false;
    }
    setClosedRequests((prev) => prev.filter((r) => r.id !== req.id));
    setOrderRequests((prev) =>
      prev.some((r) => r.id === req.id)
        ? prev
        : [...prev, { ...req, status, updated_at: now }].sort((a, b) =>
            b.created_at.localeCompare(a.created_at)
          )
    );
    const back = (
      mail ??
      closedMessages
        .filter((m) => m.request_id === req.id)
        .map((m) => ({ ...m, status: "read" as const }))
    ).filter((m) => m.status !== "archived");
    if (back.length > 0) await restoreMessages(back);
    return true;
  }

  // Un-archive mail, each message to the status it's handed in with.
  async function restoreMessages(mail: ShopMessage[]) {
    const now = new Date().toISOString();
    const statuses = [...new Set(mail.map((m) => m.status))];
    const results = await Promise.all(
      statuses.map((status) =>
        supabase
          .from("shop_messages")
          .update({ status, updated_at: now })
          .in(
            "id",
            mail.filter((m) => m.status === status).map((m) => m.id)
          )
      )
    );
    const failed = results.find((r) => r.error)?.error;
    if (failed) {
      pushToast("error", `Couldn't restore the message: ${failed.message}`);
      return false;
    }
    const ids = new Set(mail.map((m) => m.id));
    setClosedMessages((prev) => prev.filter((m) => !ids.has(m.id)));
    setMessages((prev) =>
      [...prev.filter((m) => !ids.has(m.id)), ...mail].sort((a, b) =>
        b.received_at.localeCompare(a.received_at)
      )
    );
    return true;
  }

  function clearSaleDesk() {
    setSaleIds(new Set());
    setSaleBuyer("");
    setSaleEmail("");
    setSaleChannel("reddit");
    setSalePrices({});
    setSaleCredit("");
    setSaleCreditNote("");
    setSaleGearShipping("");
  }

  function clearWeeklyPicks() {
    setWeeklyIds(new Set());
    setSelectionMode("sale");
  }

  const value: AdminContextValue = {
    supabase,
    session,
    getAccessToken,
    records,
    setRecords,
    shipments,
    setShipments,
    invoices,
    setInvoices,
    orders,
    setOrders,
    ordersById,
    pending,
    setPending,
    runs,
    orderRequests,
    setOrderRequests,
    messages,
    setMessages,
    sentMessages,
    setSentMessages,
    junkMessages,
    setJunkMessages,
    sendShopEmail,
    closeRequest,
    restoreRequest,
    restoreMessages,
    closedRequests,
    closedMessages,
    setClosedMessages,
    reviews,
    setReviews,
    reviewInvites,
    setReviewInvites,
    interest,
    events,
    visits,
    market,
    redditPosts,
    setRedditPosts,
    postUrl,
    setPostUrl,
    postedInfo,
    setPostedInfo,
    loading,
    loadError,
    setLoadError,
    loadData,
    loadedAt,
    sliceStatus,
    ensureSlice,
    toasts,
    pushToast,
    dismissToast,
    confirm,
    confirmRequest,
    clipboardFallback,
    setClipboardFallback,
    copyText,
    savingIds,
    setSaving,
    updateRecord,
    updateRecords,
    upsertInvoiceLocal,
    upsertShipmentLocal,
    patchShipmentLocal,
    byId,
    discogsStatus,
    setDiscogsStatus,
    discogsRemoveRequest,
    flagDiscogsRemoved,
    removeFromDiscogs,
    readdToDiscogs,
    discogsReadding,
    markRecordsSold,
    placeOrder,
    applyPlacedOrder,
    upsertOrderLocal,
    renameBuyer,
    combineOrders,
    splitOrder,
    releaseOrder,
    releaseHold,
    unsellRecords,
    removeMissingRecord,
    saveOrderCredit,
    saleIds,
    setSaleIds,
    weeklyIds,
    setWeeklyIds,
    selectionMode,
    setSelectionMode,
    saleBuyer,
    setSaleBuyer,
    saleEmail,
    setSaleEmail,
    saleChannel,
    setSaleChannel,
    salePrices,
    setSalePrices,
    saleCredit,
    setSaleCredit,
    saleCreditNote,
    setSaleCreditNote,
    saleGearShipping,
    setSaleGearShipping,
    toggleSelected,
    clearSaleDesk,
    clearWeeklyPicks,
  };

  return <AdminContext.Provider value={value}>{children}</AdminContext.Provider>;
}
