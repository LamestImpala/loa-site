import type { DbRecord, Order, OrderRequest, Shipment } from "../supabase.ts";
import { bundleBreakdown, type BundleItem } from "../records.ts";
import { SHIP_TO_RULE, kindOf } from "../items.ts";

// The sale side of the admin: what a mark-sold writes and what it
// finishes. Pure — no React, no Supabase. Order grouping is in orders.ts.

// A money input as typed at the desk: blank means "no override"; anything
// else must be a non-negative amount, rounded to cents.
export function parseMoney(raw: string): number | null | undefined {
  const s = raw.trim();
  if (!s) return null;
  const n = Number(s.replace(/^\$/, ""));
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.round(n * 100) / 100;
}

// What a record sells for right now: the desk's override, else the price
// negotiated on its order, else the listed price.
export function salePrice(r: DbRecord, override?: number | null): number {
  if (override != null) return override;
  if (r.negotiated_price != null) return Number(r.negotiated_price);
  return Number(r.price);
}

// The quote line for a record, listed price alongside when it differs.
export function saleItem(r: DbRecord, override?: number | null): BundleItem {
  return {
    kind: kindOf(r),
    artist: r.artist,
    title: r.title,
    media: r.media,
    sleeve: r.sleeve,
    condition: r.condition ?? null,
    details: r.details ?? null,
    price: salePrice(r, override),
    listedPrice: Number(r.price),
  };
}

// The record patch for a sale. The buyer typed at the desk wins; otherwise
// the hold's buyer, then whatever was already on the row. Holds always
// clear — a sold record must not stay "held". The sold price is the desk's
// override, else the negotiated price, else the listed price; the
// negotiation is spent once it lands in sold_price.
export function soldPatch(
  r: DbRecord,
  buyer: string,
  now: Date = new Date(),
  price?: number | null
): Partial<DbRecord> {
  return {
    sold: true,
    sold_at: now.toISOString(),
    sold_price: salePrice(r, price),
    negotiated_price: null,
    buyer_username:
      buyer || r.hold_buyer || (r.buyer_username ?? "").trim() || "",
    hold_buyer: null,
    hold_until: null,
    picked_at: null, // a fresh sale starts unpulled on the pick list
  };
}

// Open order requests whose records are now all sold — the ones a sale
// closes automatically. A request never loaded into the desk counts too
// (the sale often starts from a DM), as long as this sale touched it;
// otherwise it would sit in the inbox as "new" forever.
export function finishedRequests(
  requests: OrderRequest[],
  justSold: Set<number>,
  byId: Map<number, DbRecord>
): OrderRequest[] {
  return requests.filter(
    (req) =>
      (req.status === "loaded" || req.status === "new") &&
      req.record_ids.some((id) => justSold.has(id)) &&
      req.record_ids.every((id) => justSold.has(id) || byId.get(id)?.sold)
  );
}

// Open requests a sale touched but didn't finish: some of their records
// just sold, others are still for sale (or gone from the system). Nothing
// closes these by itself, so the seller is offered a way to.
export function partlySoldRequests(
  requests: OrderRequest[],
  justSold: Set<number>,
  byId: Map<number, DbRecord>
): OrderRequest[] {
  const finished = new Set(finishedRequests(requests, justSold, byId).map((r) => r.id));
  return requests.filter(
    (req) =>
      (req.status === "loaded" || req.status === "new") &&
      !finished.has(req.id) &&
      req.record_ids.some((id) => justSold.has(id))
  );
}

// How much of a request has sold: for the card's "2 of 3 sold".
export function requestProgress(
  req: Pick<OrderRequest, "record_ids">,
  byId: Map<number, Pick<DbRecord, "sold">>
): { sold: number; total: number } {
  return {
    sold: req.record_ids.filter((id) => byId.get(id)?.sold).length,
    total: req.record_ids.length,
  };
}

// The record patch that undoes a sale: back on the shop (listed is never
// touched by a sale), out of its order, a fresh start on the pick list,
// and cleared of the dead sale's buyer, price, invoice and tracking so the
// row doesn't regroup under it in fulfillment. discogs_removed stays — it
// records what happened on Discogs, not the sale.
export function unsoldPatch(): Partial<DbRecord> {
  return {
    sold: false,
    sold_at: null,
    order_id: null,
    negotiated_price: null,
    picked_at: null,
    sold_price: null,
    buyer_username: "",
    paypal_invoice_id: null,
    tracking_number: "",
  };
}

// Everything else an un-sell has to tidy so no trace of the sale is left
// working: the records leave their parcels (an untracked parcel left
// empty is deleted; a tracked one keeps its row as shipping history), an
// order left with no records is cancelled (never an invoiced one — that
// has a live PayPal invoice to cancel first), and records already taken
// off Discogs are named so the seller can re-add them.
export type UnsellPlan = {
  parcels: { id: number; record_ids: number[]; remove: boolean }[];
  cancelOrderIds: number[];
  offDiscogs: DbRecord[];
};

export function unsellPlan(
  targets: DbRecord[],
  records: DbRecord[],
  shipments: Shipment[],
  orders: Order[]
): UnsellPlan {
  const ids = new Set(targets.map((r) => r.id));
  const parcels = shipments
    .filter(
      (s) => s.status !== "refunded" && (s.record_ids ?? []).some((id) => ids.has(id))
    )
    .map((s) => {
      const left = (s.record_ids ?? []).filter((id) => !ids.has(id));
      return { id: s.id, record_ids: left, remove: left.length === 0 && !s.tracking_code };
    });
  const touched = new Set(
    targets.map((r) => r.order_id).filter((id): id is number => id != null)
  );
  const cancelOrderIds = orders
    .filter(
      (o) =>
        touched.has(o.id) &&
        (o.status === "held" || o.status === "paid") &&
        !records.some((r) => r.order_id === o.id && !ids.has(r.id))
    )
    .map((o) => o.id);
  return {
    parcels,
    cancelOrderIds,
    offDiscogs: targets.filter((r) => r.discogs_removed),
  };
}

// What a sale comes to at the terms in hand: each record at its agreed
// price, the credit, and the per-kind shipping with any equipment quote
// on top (the shop charges $0 for equipment on a request). The desk, the
// one-click invoice and the messages to the buyer all read these figures.
export function quoteTotals(
  recs: DbRecord[],
  terms: { prices?: Map<number, number>; credit?: number; gearShipping?: number } = {}
) {
  const b = bundleBreakdown(
    recs.map((r) => saleItem(r, terms.prices?.get(r.id))),
    terms.credit ?? 0
  );
  const gear = terms.gearShipping ?? 0;
  if (!b.gearQuoted || gear === 0) return b;
  const q = b.shippingQuote;
  const parts = [
    q.counts.record > 0 ? (q.records === 0 ? "free on 3+ records" : `$${q.records} records`) : "",
    q.counts.poster > 0 ? `$${q.posters} poster tube` : "",
    `$${gear} equipment`,
  ].filter(Boolean);
  return {
    ...b,
    shipping: b.shipping + gear,
    total: b.total + gear,
    shippingDetail: parts.length > 1 ? parts.join(" + ") : "",
    shippingNote: null,
  };
}

// How a message opens: an email buyer by first name, a Reddit buyer by
// handle. A buyer known only by their address gets a plain "Hi!".
function greet(buyer: string, byEmail: boolean) {
  const name = buyer.trim().replace(/^u\//, "");
  if (!name || (byEmail && name.includes("@"))) return "Hi!";
  return byEmail ? `Hi ${name.split(/\s+/)[0]}!` : `Hi u/${name}!`;
}

const SIGN_OFF = "Curiouser Records";
const PAYPAL = `Payment is a PayPal Goods & Services invoice, and I cover the fee. ${SHIP_TO_RULE}`;
const ON_HOLD = "Everything is on hold for you until it's paid.";

// The message that goes with a sale's figures: the quote, then how to
// pay. Once the invoice is out the message carries its payment link
// (`payUrl`), or, for an email buyer whose link didn't come back, says
// PayPal has emailed it (`invoiced`). `invoiced` means PayPal sent it: an
// invoice that came back as a draft is not out, so pass false and no link
// (lib/invoice-sent.ts). Before that, a Reddit buyer is
// asked for a PayPal email; an email buyer already gave one, so the
// invoice goes to the address the message is sent to.
export function saleReplyText(a: {
  buyer: string;
  email?: string | null;
  payUrl?: string | null; // the live invoice's payment link, once there is one
  invoiced?: boolean; // PayPal sent the invoice, link or no link (never a draft)
  lines: string[];
  subtotal: number;
  credit: number;
  creditNote?: string;
  shipping: number;
  shippingDetail?: string; // "free on 3+ records", "$6 records + $12 poster tube"
  shippingNote?: string | null; // the equipment "quoted separately" sentence
  total: number;
}): string {
  const byEmail = Boolean(a.email?.trim());
  const hi = greet(a.buyer, byEmail);
  const note = (a.creditNote ?? "").trim();
  const creditLine =
    a.credit > 0 ? `\nCredit: −$${a.credit}${note ? ` (${note})` : ""}` : "";
  const payUrl = a.payUrl?.trim();
  const pay = payUrl
    ? byEmail
      ? `${PAYPAL} ${ON_HOLD} PayPal has emailed it to this address, and you can also pay here:\n${payUrl}`
      : `${PAYPAL} ${ON_HOLD} Here's your payment link:\n${payUrl}`
    : a.invoiced && byEmail
      ? `${PAYPAL} PayPal has emailed it to this address. ${ON_HOLD}`
      : byEmail
        ? `${PAYPAL} I'll send it to this email address once you confirm the list.`
        : `${PAYPAL} Reply with your PayPal email and I'll send the invoice there, or I can post a payment link here.`;
  const detail = a.shippingDetail ?? (a.shipping === 0 ? "free on 3+ records" : "");
  // The shop's own lines join their parts with long dashes (the DM reader
  // depends on that); what goes to a buyer reads plainer with dots.
  const lines = a.lines.map((l) => l.replace(/ — /g, " · "));
  return `${hi} Here's the breakdown for what you asked about:\n\n${lines.join(
    "\n"
  )}\n\nSubtotal: $${a.subtotal}${creditLine}\nShipping: $${a.shipping}${
    detail ? ` (${detail})` : ""
  }${a.shippingNote ? `\n${a.shippingNote}` : ""}\nTotal: $${a.total}\n\n${pay}`;
}

const listed = (titles: string[], none: string) =>
  titles.length === 0
    ? none
    : titles.length === 1
      ? titles[0]
      : `${titles.slice(0, -1).join(", ")} and ${titles[titles.length - 1]}`;

// A nudge about an invoice nobody has paid: the total, the link, and an
// easy way out, so a buyer who changed their mind says so.
export function reminderText(a: {
  buyer: string;
  email?: string | null;
  total: number;
  payUrl?: string | null;
  count: number; // how many items are set aside
}): string {
  const byEmail = Boolean(a.email?.trim());
  const one = a.count <= 1;
  const payUrl = a.payUrl?.trim();
  const where = payUrl
    ? `You can pay here:\n${payUrl}`
    : "The PayPal invoice is in your email.";
  return `${greet(a.buyer, byEmail)}\n\nJust checking in on the invoice for $${a.total}. ${one ? "It's" : "They're"} still set aside for you. ${where}\n\nIf you've changed your mind, no problem. Just let me know and I'll put ${one ? "it" : "them"} back on the shelf.\n\n${SIGN_OFF}`;
}

// To the next buyer in line when the one ahead of them falls through:
// it's theirs now, on hold, and all they have to do is say yes.
export function offerText(a: {
  buyer: string;
  email?: string | null;
  titles: string[];
  holdHours: number;
}): string {
  const byEmail = Boolean(a.email?.trim());
  const one = a.titles.length <= 1;
  return `${greet(a.buyer, byEmail)}\n\nGood news: ${listed(a.titles, "what you asked about")} ${one ? "has" : "have"} come free, and you were next in line. ${one ? "It's" : "They're"} on hold for you for ${a.holdHours} hours. Reply ${byEmail ? "to this email" : "here"} if you still want ${one ? "it" : "them"} and I'll send the invoice.\n\n${SIGN_OFF}`;
}

// "Got your payment", for a buyer the shop can't email: pasted into their
// Reddit chat. Email buyers get paymentReceivedText (messages.ts).
export function paidDmText(a: {
  buyer: string;
  titles: string[];
  shipsOn?: string | null; // the shipping-pause day, when one is active
}): string {
  const when = a.shipsOn
    ? `It'll ship ${a.shipsOn}`
    : "I'll get it packed up and shipped in the next couple of days";
  return `${greet(a.buyer, false)}\n\nGot your payment for ${listed(a.titles, "your order")}. Thank you! ${when}, and PayPal will send you the tracking number once it's on its way.`;
}
