import type { SupabaseClient } from "@supabase/supabase-js";
import type { DbRecord, Order } from "./supabase.ts";
import type { OrderRequestBody } from "./order-request.ts";
import { holdExpiry, sameRequestBuyer } from "./admin/orders.ts";
import { placeOrder, type OrderTarget } from "./admin/orders-db.ts";
import { DEAL_CREDIT_NOTE, bundleDealFor } from "./bundle-deal.ts";

// A "Request to buy" puts what it asks for on hold straight away, the same
// 48-hour hold the sale desk places, so the shop stops offering it and the
// order shows as a card on the Sell page. First come, first served: whatever
// another buyer already has is left alone and reported as pending, and
// that buyer is next in line.

export type RequestHold = {
  heldIds: number[]; // now on hold for this buyer
  pendingIds: number[]; // someone else's: this buyer is waiting on them
  records: HeldRecord[]; // every record asked for, as read before the hold
};

type HeldRecord = OrderTarget & Pick<DbRecord, "kind" | "artist" | "title" | "price">;

// The name the desk would use for this buyer, so loading the request and
// invoicing it continues the same order.
export function requestBuyer(body: OrderRequestBody): string {
  return body.channel === "email"
    ? body.buyerName || body.buyerEmail
    : body.buyerUsername || "";
}

export async function holdForRequest(
  db: SupabaseClient,
  request: { id: number; recordIds: number[]; visitor: string },
  body: OrderRequestBody,
  now: number = Date.now(),
  // The weekend bundle deal was on when the request came in. The order
  // then starts with the deal as its credit, worked out on the records
  // this request actually holds, so the Sell card invoices at what the
  // buyer was shown. It stays editable in Adjust until invoiced.
  dealOn = false
): Promise<RequestHold> {
  const { data: before, error: readError } = await db
    .from("records")
    .select("id, kind, artist, title, price, order_id, hold_buyer, buyer_username")
    .in("id", request.recordIds);
  if (readError) throw new Error(`Couldn't read the records: ${readError.message}`);
  const records = (before ?? []) as HeldRecord[];

  // One conditional write claims whatever is free. Postgres re-checks the
  // condition on each row it updates, so two requests landing together
  // can't both get the same record. A record on an invoice is never free.
  const buyer = requestBuyer(body);
  const nowIso = new Date(now).toISOString();
  const { data: claimed, error: claimError } = await db
    .from("records")
    .update({
      hold_buyer: buyer,
      hold_until: holdExpiry(now),
      negotiated_price: null, // a lapsed hold's deal was with someone else
      updated_at: nowIso,
    })
    .in("id", request.recordIds)
    .eq("listed", true)
    .eq("sold", false)
    .is("paypal_invoice_id", null)
    .or(`hold_until.is.null,hold_until.lt."${nowIso}"`)
    .select("id");
  if (claimError) throw new Error(`Couldn't place the hold: ${claimError.message}`);
  const heldIds = ((claimed ?? []) as { id: number }[]).map((r) => r.id);

  if (heldIds.length > 0) {
    const held = new Set(heldIds);
    const mine = records.filter((r) => held.has(r.id));
    const deal = bundleDealFor(
      mine.map((r) => ({ kind: r.kind, price: Number(r.price) })),
      dealOn
    ).amount;
    try {
      await placeOrder(db, mine, buyer, "held", {
        requestId: request.id,
        extra: {
          ...(body.channel === "email" ? { buyer_email: body.buyerEmail } : {}),
          ...(deal > 0 ? { credit: deal, credit_note: DEAL_CREDIT_NOTE } : {}),
        },
      });
    } catch (e) {
      // The records are still held; they just have no order card. The
      // hold can be released from the Catalog, or runs out by itself.
      console.error("order-request: hold has no order:", e instanceof Error ? e.message : e);
    }
  }

  const rest = request.recordIds.filter((id) => !heldIds.includes(id));
  return { heldIds, pendingIds: await pendingFor(db, rest, body, request.visitor), records };
}

// Of the records that couldn't be claimed, the ones another buyer has. A
// buyer asking again for something already held for them isn't told that
// someone got there first. A Reddit buyer who gave no name and opened the
// DM twice is known by their visitor hash.
async function pendingFor(
  db: SupabaseClient,
  ids: number[],
  body: OrderRequestBody,
  visitor: string
): Promise<number[]> {
  if (ids.length === 0) return [];
  const { data, error } = await db
    .from("records")
    .select("id, order_id")
    .in("id", ids)
    .eq("listed", true)
    .eq("sold", false);
  if (error) {
    console.error("order-request: pending read failed:", error.message);
    return ids;
  }
  const taken = (data ?? []) as { id: number; order_id: number | null }[];
  const orderIds = [...new Set(taken.flatMap((r) => (r.order_id != null ? [r.order_id] : [])))];
  const { data: orders } = orderIds.length
    ? await db.from("orders").select("id, buyer_username, buyer_email, request_id").in("id", orderIds)
    : { data: [] };
  const open = (orders ?? []) as Pick<
    Order,
    "id" | "buyer_username" | "buyer_email" | "request_id"
  >[];
  const requestIds = open.flatMap((o) => (o.request_id != null ? [o.request_id] : []));
  const { data: sent } =
    body.channel === "reddit" && requestIds.length > 0
      ? await db
          .from("order_requests")
          .select("id")
          .in("id", requestIds)
          .eq("channel", "reddit")
          .eq("ip_hash", visitor)
      : { data: [] };
  const sentIds = new Set(((sent ?? []) as { id: number }[]).map((r) => r.id));
  const who =
    body.channel === "email"
      ? { buyer_email: body.buyerEmail, buyer_username: null }
      : { buyer_email: null, buyer_username: body.buyerUsername };
  const own = new Set(
    open
      .filter(
        (o) => sameRequestBuyer(who, o) || (o.request_id != null && sentIds.has(o.request_id))
      )
      .map((o) => o.id)
  );
  return taken.filter((r) => r.order_id == null || !own.has(r.order_id)).map((r) => r.id);
}
