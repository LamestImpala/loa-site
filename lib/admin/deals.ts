import type { DbRecord, Order, OrderRequest, ShopMessage } from "../supabase.ts";
import {
  STALE_INVOICE_HOURS,
  ownsOrder,
  requestStanding,
  waitingRequests,
  type OpenOrder,
  type PaidOrder,
  type RequestStanding,
} from "./orders.ts";
import { latestEmailToOrder, looseThreads, threadFor, type LooseThread } from "./messages.ts";
import { invoiceUnsent } from "../invoice-sent.ts";

// The Sell page shows one card per sale. A sale ("deal") is whatever the
// tables hold about one buyer wanting one set of records: their shop
// request, the emails both ways, the hold or invoice their records are
// on, and at the end the paid order. This file joins those rows into
// deals and says, for each, where it stands and whose move it is. Pure:
// no React, no Supabase.

export type DealStage = "open" | "invoiced" | "paid";

// Which list a card sits in.
export type DealMove = "you" | "buyer" | "paid";

// The one main button a card shows:
//   reply    the buyer wrote and nobody has read it
//   send     PayPal made the invoice but did not send it: send that one
//   invoice  send the PayPal invoice
//   offer    the hold ran out and someone else is next in line
//   close    nothing left to do but file it away
//   remind   the invoice has sat unpaid, with nothing said, for a day
//   thank    paid, and the buyer hasn't been told it arrived
//   none     nothing to do
export type DealNext =
  | "reply"
  | "send"
  | "invoice"
  | "offer"
  | "close"
  | "remind"
  | "thank"
  | "none";

export type Deal = {
  key: string; // stable while the sale is open, so a card keeps its place
  stage: DealStage;
  move: DealMove;
  next: DealNext;
  at: string; // when the buyer last did something (ISO), for sorting

  request: OrderRequest | null;
  open: OpenOrder | null; // their held or invoiced order
  paid: PaidOrder | null;
  loose: LooseThread<ShopMessage> | null; // mail that belongs to no open request

  buyer: string; // a name or a Reddit handle (no u/); "" when nobody gave one
  email: string | null; // where mail to this buyer goes, if anywhere
  channel: "email" | "reddit";

  thread: ShopMessage[]; // both directions, oldest first
  latestIn: ShopMessage | null;
  lastOut: ShopMessage | null;
  unread: number; // inbound mail nobody has read
  wroteLast: boolean; // their newest mail is newer than our newest reply

  // What an invoice sent now would cover: unsold, and not with another buyer.
  sellable: DbRecord[];
  standing: RequestStanding | null; // per-record hold standing, for a request
  isNew: boolean; // a request nobody has acted on
  lapsed: boolean; // their hold ran out
  holdHoursLeft: number | null; // on a running hold not yet invoiced
  stale: boolean; // invoiced, unpaid and quiet for STALE_INVOICE_HOURS
  // Invoiced, but PayPal never sent the invoice: the buyer has had nothing.
  unsent: boolean;
  nextInLine: OrderRequest | null; // who gets a lapsed hold's records next
  thanked: boolean; // paid, and the buyer has been told
};

export type DealInput = {
  requests: OrderRequest[]; // open: new or loaded
  open: OpenOrder[];
  paid: PaidOrder[];
  messages: ShopMessage[]; // inbound, not archived
  sent: ShopMessage[]; // outbound
  byId: Map<number, DbRecord>;
  orders: Map<number, Order>;
  // Things said outside email leave no row to read: a reminder or an offer
  // pasted into a Reddit chat, a thank-you DM. The page remembers when
  // (ms), on this browser only: `said` by deal key, `thanked` by order id.
  said?: Record<string, number>;
  thanked?: Record<string, number>;
};

const HOUR = 3600 * 1000;
const lower = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
const ms = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : 0);

// Whole hours left on a running hold; null once invoiced or run out.
const hoursLeft = (o: OpenOrder | null, now: number) =>
  o && o.order.status === "held" && o.holdUntil > now
    ? Math.max(1, Math.round((o.holdUntil - now) / HOUR))
    : null;

function mailState(thread: ShopMessage[]) {
  const inbound = thread.filter((m) => m.direction === "in");
  const latestIn = inbound[inbound.length - 1] ?? null;
  const lastOut = [...thread].reverse().find((m) => m.direction === "out") ?? null;
  return {
    latestIn,
    lastOut,
    unread: inbound.filter((m) => m.status === "new").length,
    wroteLast: latestIn != null && (!lastOut || latestIn.received_at > lastOut.received_at),
  };
}

// The order a request's records are on, for each request that has one:
// first the order placed for that very request, then one for the same
// buyer covering some of the same records. An invoiced order wins over a
// held one. Each order goes to one request at most.
function ordersByRequest(requests: OrderRequest[], open: OpenOrder[]) {
  const out = new Map<number, OpenOrder>();
  const taken = new Set<number>();
  const pick = (req: OrderRequest, match: (o: OpenOrder) => boolean) => {
    if (out.has(req.id)) return;
    const mine = open.filter((o) => !taken.has(o.order.id) && match(o));
    const best = mine.find((o) => o.order.status === "invoiced") ?? mine[0];
    if (!best) return;
    out.set(req.id, best);
    taken.add(best.order.id);
  };
  for (const req of requests) pick(req, (o) => o.order.request_id === req.id);
  for (const req of requests) {
    pick(
      req,
      (o) => ownsOrder(req, o.order) && o.recs.some((r) => req.record_ids.includes(r.id))
    );
  }
  return { out, taken };
}

const RANK: Record<DealNext, number> = {
  reply: 0,
  send: 1,
  invoice: 2,
  offer: 3,
  remind: 4,
  thank: 5,
  close: 6,
  none: 7,
};

// Where an open sale stands, once its facts are in hand. The buyer's
// unread mail comes first whatever else is true. An invoice PayPal never
// sent is yours to send, however old: the buyer cannot pay or be reminded
// of something they were never sent. A sent invoice is theirs to
// pay until it has sat quiet for a day. A hold that ran out goes to the
// next buyer in line; with nobody waiting it is invoiced anyway, unless
// the buyer was already written to and never answered. A live hold is
// yours to invoice, unless you wrote last and are waiting to hear back.
function whoseMove(a: {
  needsReply: boolean;
  invoiced: boolean;
  unsent: boolean;
  stale: boolean;
  lapsed: boolean;
  nextInLine: boolean;
  sellable: number;
  inLine: boolean; // everything they want is with another buyer
  weSpokeLast: boolean;
}): { move: DealMove; next: DealNext } {
  if (a.needsReply) return { move: "you", next: "reply" };
  if (a.invoiced) {
    if (a.unsent) return { move: "you", next: "send" };
    return a.stale ? { move: "you", next: "remind" } : { move: "buyer", next: "none" };
  }
  if (a.lapsed) {
    if (a.nextInLine) return { move: "you", next: "offer" };
    return { move: "you", next: a.sellable > 0 && !a.weSpokeLast ? "invoice" : "close" };
  }
  if (a.sellable > 0) return { move: a.weSpokeLast ? "buyer" : "you", next: "invoice" };
  if (a.inLine) return { move: "buyer", next: "none" };
  return { move: "you", next: "close" };
}

export function buildDeals(data: DealInput, now: number = Date.now()): Deal[] {
  const { requests, open, paid, messages, sent, byId, orders } = data;
  const said = data.said ?? {};
  const thankedAt = data.thanked ?? {};
  const deals: Deal[] = [];
  const { out: orderFor, taken } = ordersByRequest(requests, open);
  // The open order each record sits on.
  const orderOf = new Map<number, OpenOrder>();
  for (const oo of open) for (const r of oo.recs) orderOf.set(r.id, oo);

  // An invoice nobody has paid, with nothing said about it for a day:
  // sending it, a reminder, or any other word to the buyer restarts the clock.
  const isStale = (o: OpenOrder, lastSpoke: number) => {
    if (o.order.status !== "invoiced") return false;
    const quietSince = Math.max(ms(o.invoice?.created_at ?? o.order.created_at), lastSpoke);
    return now - quietSince >= STALE_INVOICE_HOURS * HOUR;
  };

  for (const req of requests) {
    const key = `request-${req.id}`;
    const o = orderFor.get(req.id) ?? null;
    const thread = threadFor(req, messages, sent);
    const mail = mailState(thread);
    const found = requestStanding(req, byId, orders, now);
    // A record still on another buyer's order after its hold ran out is
    // that sale's to settle first (its card offers it on), so here it
    // counts as with another buyer, the same as a live hold.
    const parked = new Set(
      found.free.filter((id) => {
        const other = orderOf.get(id);
        return !!other && other !== o && !ownsOrder(req, other.order);
      })
    );
    const standing =
      parked.size === 0
        ? found
        : {
            ...found,
            waiting: [...found.waiting, ...parked],
            free: found.free.filter((id) => !parked.has(id)),
          };
    const invoiced = o?.order.status === "invoiced";
    const others = new Set(standing.waiting);
    // Their request, minus what sold or what another buyer has, plus
    // anything else already on their order (added while adjusting).
    const wanted = req.record_ids.flatMap((id) => {
      const r = byId.get(id);
      return r && !r.sold && !others.has(id) ? [r] : [];
    });
    const wantedIds = new Set(wanted.map((r) => r.id));
    const sellable = invoiced
      ? (o?.recs ?? [])
      : [...wanted, ...(o?.recs ?? []).filter((r) => !wantedIds.has(r.id))];
    const lapsed =
      !invoiced && (o ? o.expired : standing.lapsed.length > 0 && standing.held.length === 0);
    const nextInLine =
      lapsed && o
        ? (waitingRequests(
            o.recs.map((r) => r.id),
            o.order,
            requests
          )[0] ?? null)
        : null;
    const lastSpoke = Math.max(ms(mail.lastOut?.received_at), said[key] ?? 0);
    const heardAt = Math.max(ms(req.created_at), ms(mail.latestIn?.received_at));
    const stale = o ? isStale(o, lastSpoke) : false;
    const unsent = invoiced && invoiceUnsent(o?.invoice?.status);

    deals.push({
      key,
      stage: invoiced ? "invoiced" : "open",
      ...whoseMove({
        needsReply: mail.unread > 0 && mail.wroteLast,
        invoiced,
        unsent,
        stale,
        lapsed,
        nextInLine: nextInLine != null,
        sellable: sellable.length,
        inLine: standing.waiting.length > 0,
        weSpokeLast: lastSpoke > heardAt,
      }),
      at:
        mail.latestIn && mail.latestIn.received_at > req.created_at
          ? mail.latestIn.received_at
          : req.created_at,
      request: req,
      open: o,
      paid: null,
      loose: null,
      buyer:
        req.channel === "email"
          ? req.buyer_name || req.buyer_email || ""
          : req.buyer_username || o?.buyer || "",
      email:
        mail.latestIn?.from_email ?? (req.channel === "email" ? req.buyer_email : null) ?? null,
      channel: req.channel,
      thread,
      ...mail,
      sellable,
      standing,
      isNew: req.status === "new",
      lapsed,
      holdHoursLeft: hoursLeft(o, now),
      stale,
      unsent,
      nextInLine,
      thanked: false,
    });
  }

  // Mail that belongs to no open request joins the open order of the
  // same address, when there is one; otherwise it is a card of its own.
  const loose = looseThreads(messages, sent, requests);
  const looseByEmail = new Map(loose.map((t) => [t.email, t]));
  const joined = new Set<string>();

  for (const o of open) {
    if (taken.has(o.order.id)) continue;
    const key = `order-${o.order.id}`;
    const orderEmail = lower(o.order.buyer_email);
    const t = orderEmail ? (looseByEmail.get(orderEmail) ?? null) : null;
    if (t) joined.add(t.email);
    const thread = t?.messages ?? [];
    const mail = mailState(thread);
    const invoiced = o.order.status === "invoiced";
    const lapsed = !invoiced && o.expired;
    const nextInLine = lapsed
      ? (waitingRequests(
          o.recs.map((r) => r.id),
          o.order,
          requests
        )[0] ?? null)
      : null;
    // With no thread to read, mail sent to the order's address since it
    // was placed still counts as a word to the buyer.
    const mailedAt = orderEmail
      ? sent.reduce(
          (max, m) =>
            m.direction === "out" &&
            lower(m.to_email) === orderEmail &&
            m.received_at > o.order.created_at
              ? Math.max(max, ms(m.received_at))
              : max,
          0
        )
      : 0;
    const lastSpoke = Math.max(ms(mail.lastOut?.received_at), mailedAt, said[key] ?? 0);
    const stale = isStale(o, lastSpoke);
    const unsent = invoiced && invoiceUnsent(o.invoice?.status);

    deals.push({
      key,
      stage: invoiced ? "invoiced" : "open",
      ...whoseMove({
        needsReply: mail.unread > 0 && mail.wroteLast,
        invoiced,
        unsent,
        stale,
        lapsed,
        nextInLine: nextInLine != null,
        sellable: o.recs.length,
        inLine: false,
        // A hold placed by hand follows a conversation somewhere: the
        // buyer is deciding, so it waits on them, and once it runs out
        // their silence is the answer.
        weSpokeLast: true,
      }),
      at:
        mail.latestIn && mail.latestIn.received_at > o.order.created_at
          ? mail.latestIn.received_at
          : o.order.created_at,
      request: null,
      open: o,
      paid: null,
      loose: t,
      buyer: o.buyer,
      email: o.order.buyer_email?.trim() || null,
      channel: o.order.buyer_email ? "email" : "reddit",
      thread,
      ...mail,
      sellable: o.recs,
      standing: null,
      isNew: false,
      lapsed,
      holdHoursLeft: hoursLeft(o, now),
      stale,
      unsent,
      nextInLine,
      thanked: false,
    });
  }

  for (const t of loose) {
    if (joined.has(t.email)) continue;
    const mail = mailState(t.messages);
    deals.push({
      key: `mail-${t.email}`,
      stage: "open",
      move: mail.unread > 0 ? "you" : "buyer",
      next: mail.unread > 0 ? "reply" : "none",
      at: t.latestIn.received_at,
      request: null,
      open: null,
      paid: null,
      loose: t,
      buyer: t.name || t.email,
      email: t.email,
      channel: "email",
      thread: t.messages,
      ...mail,
      sellable: [],
      standing: null,
      isNew: false,
      lapsed: false,
      holdHoursLeft: null,
      stale: false,
      unsent: false,
      nextInLine: null,
      thanked: false,
    });
  }

  for (const p of paid) {
    const email = p.order.buyer_email?.trim() || null;
    const note = latestEmailToOrder(sent, p.order.id);
    const thanked = email ? note != null : thankedAt[String(p.order.id)] != null;
    deals.push({
      key: `paid-${p.order.id}`,
      stage: "paid",
      move: "paid",
      next: thanked ? "none" : "thank",
      at: p.paidAt,
      request: null,
      open: null,
      paid: p,
      loose: null,
      buyer: p.buyer,
      email,
      channel: email ? "email" : "reddit",
      thread: sent.filter((m) => m.order_id === p.order.id).reverse(),
      latestIn: null,
      lastOut: note,
      unread: 0,
      wroteLast: false,
      sellable: [],
      standing: null,
      isNew: false,
      lapsed: false,
      holdHoursLeft: null,
      stale: false,
      unsent: false,
      nextInLine: null,
      thanked,
    });
  }

  // Your move: what a buyer is waiting on first, each kind newest first.
  // Waiting on the buyer: the longest-unpaid invoice on top, then holds.
  // Paid: newest first.
  const order: Record<DealMove, number> = { you: 0, buyer: 1, paid: 2 };
  return deals.sort((a, b) => {
    if (a.move !== b.move) return order[a.move] - order[b.move];
    if (a.move === "you") return RANK[a.next] - RANK[b.next] || b.at.localeCompare(a.at);
    if (a.move === "buyer") {
      const ai = a.stage === "invoiced" ? 0 : 1;
      const bi = b.stage === "invoiced" ? 0 : 1;
      return ai - bi || a.at.localeCompare(b.at);
    }
    return b.at.localeCompare(a.at);
  });
}

// What the Sell badge counts: the cards under "Your move".
export const yourMoveCount = (deals: Pick<Deal, "move">[]) =>
  deals.filter((d) => d.move === "you").length;
