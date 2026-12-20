import type { SupabaseClient } from "@supabase/supabase-js";
import type { DbRecord, Order, OrderRequest } from "../supabase.ts";
import {
  advanceStatus,
  fallbackBuyer,
  pickOrder,
  requestForOrder,
} from "./orders.ts";

// The order writes, shared by the admin provider (browser) and the PayPal
// routes (server). Both hold a Supabase client under the admin's own
// token, so RLS applies either way. The rules are in orders.ts.

export type OrderTarget = Pick<
  DbRecord,
  "id" | "order_id" | "hold_buyer" | "buyer_username"
>;

export type PlacedOrder = {
  order: Order;
  created: boolean;
  movedIds: number[]; // records that now point at the order (didn't before)
  cancelledIds: number[]; // held orders emptied by the move, now cancelled
  releasedIds: number[]; // records the order let go, back on the shop (see `only`)
};

// Put a sale's records in an order: continue the open one they share, or
// start a new one and move the records to it. A held order the records
// leave behind is cancelled once empty; an invoiced one keeps its live
// PayPal invoice and stays in the inbox until that's dealt with.
//
// An order that is invoiced or paid covers exactly the records in that
// sale. A record the seller took off the deal first is still in the order
// it was held in, so `only` lets those go: off the order, hold and agreed
// price cleared, back on the shop. Without it they would be sold with the
// rest when the invoice is paid.
export async function placeOrder(
  supabase: SupabaseClient,
  targets: OrderTarget[],
  buyer: string,
  status: "held" | "invoiced" | "paid",
  opts: {
    requests?: OrderRequest[];
    extra?: Partial<Order>;
    // A shop request placing its own hold: always a new order, named only
    // for that buyer. A lapsed order its records were left in belongs to
    // someone else.
    requestId?: number;
    // Land in this order whatever state it is in. A paid invoice settles
    // into its own order, which is no longer open by the time it is
    // written, and must never start a second one.
    into?: number;
    // The order keeps only these records (an invoice or a settled sale).
    only?: boolean;
  } = {}
): Promise<PlacedOrder> {
  const name = buyer.trim().replace(/^u\//, "");
  const prevIds = [
    ...new Set(
      [...targets.map((r) => r.order_id), opts.into].filter(
        (id): id is number => id != null
      )
    ),
  ];
  let existing = new Map<number, Order>();
  if (prevIds.length > 0) {
    const { data, error } = await supabase
      .from("orders")
      .select("*")
      .in("id", prevIds);
    if (error) throw new Error(`Couldn't read orders: ${error.message}`);
    existing = new Map(((data ?? []) as Order[]).map((o) => [o.id, o]));
  }
  const now = new Date().toISOString();
  const request = opts.requests
    ? requestForOrder(
        targets.map((r) => r.id),
        opts.requests,
        { name, email: opts.extra?.buyer_email }
      )
    : null;
  if (opts.into != null && !existing.has(opts.into)) {
    throw new Error(`Couldn't read order ${opts.into}`);
  }
  const reuse =
    opts.into != null
      ? (existing.get(opts.into) ?? null)
      : opts.requestId == null
        ? pickOrder(targets, name, existing)
        : null;
  let order: Order;
  let created = false;
  if (reuse) {
    const patch: Partial<Order> = {
      ...opts.extra,
      status: advanceStatus(reuse.status, status),
      updated_at: now,
    };
    if (name && name !== reuse.buyer_username) patch.buyer_username = name;
    if (request && reuse.request_id == null) patch.request_id = request.id;
    const { data, error } = await supabase
      .from("orders")
      .update(patch)
      .eq("id", reuse.id)
      .select()
      .single();
    if (error) throw new Error(`Couldn't update the order: ${error.message}`);
    order = data as Order;
  } else {
    const { data, error } = await supabase
      .from("orders")
      .insert({
        ...opts.extra,
        buyer_username: name || (opts.requestId == null ? fallbackBuyer(targets) : ""),
        status,
        request_id: opts.requestId ?? request?.id ?? null,
        updated_at: now,
      })
      .select()
      .single();
    if (error) throw new Error(`Couldn't create the order: ${error.message}`);
    order = data as Order;
    created = true;
  }

  const movedIds = targets
    .filter((r) => r.order_id !== order.id)
    .map((r) => r.id);
  if (movedIds.length > 0) {
    const { error } = await supabase
      .from("records")
      .update({ order_id: order.id, updated_at: now })
      .in("id", movedIds);
    if (error) {
      throw new Error(
        `Order saved, but linking its records failed: ${error.message}`
      );
    }
  }

  const cancelledIds: number[] = [];
  for (const id of prevIds) {
    const old = existing.get(id);
    if (id === order.id || !old || old.status !== "held") continue;
    const { count } = await supabase
      .from("records")
      .select("id", { count: "exact", head: true })
      .eq("order_id", id);
    if ((count ?? 0) > 0) continue;
    const { error } = await supabase
      .from("orders")
      .update({ status: "cancelled", updated_at: now })
      .eq("id", id);
    if (!error) cancelledIds.push(id);
  }
  const releasedIds = opts.only
    ? await releaseOthers(supabase, order.id, new Set(targets.map((r) => r.id)), now)
    : [];
  return { order, created, movedIds, cancelledIds, releasedIds };
}

// Let go of an order's unsold records that are not in `keep`. One on a
// PayPal invoice stays: its hold ends with that invoice, not here. Never
// throws. The order is already saved, and a paid invoice only ever sells
// the records it lists (settlePaidInvoice), so a record left attached is
// untidy, not sold.
async function releaseOthers(
  supabase: SupabaseClient,
  orderId: number,
  keep: Set<number>,
  now: string
): Promise<number[]> {
  const { data, error } = await supabase
    .from("records")
    .select("id, paypal_invoice_id")
    .eq("order_id", orderId)
    .eq("sold", false);
  if (error) {
    console.error("placeOrder: couldn't read the order's other records:", error.message);
    return [];
  }
  const rest = ((data ?? []) as Pick<DbRecord, "id" | "paypal_invoice_id">[])
    .filter((r) => !keep.has(r.id) && !r.paypal_invoice_id)
    .map((r) => r.id);
  if (rest.length === 0) return [];
  // The conditions are checked again in the write itself: a record that
  // was sold, moved or invoiced since the read is not touched.
  const { data: released, error: releaseError } = await supabase
    .from("records")
    .update({
      hold_buyer: null,
      hold_until: null,
      order_id: null,
      negotiated_price: null,
      updated_at: now,
    })
    .in("id", rest)
    .eq("order_id", orderId)
    .eq("sold", false)
    .is("paypal_invoice_id", null)
    .select("id");
  if (releaseError) {
    console.error("placeOrder: couldn't release the order's other records:", releaseError.message);
    return [];
  }
  return ((released ?? []) as { id: number }[]).map((r) => r.id);
}

// Rename the buyer on an order and mirror it onto the records and parcels
// that carry the name: sold records' buyer_username, unsold members'
// hold_buyer, and every parcel.
export async function renameOrderBuyer(
  supabase: SupabaseClient,
  order: Order,
  buyer: string
): Promise<Order> {
  const name = buyer.trim().replace(/^u\//, "");
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from("orders")
    .update({ buyer_username: name, updated_at: now })
    .eq("id", order.id)
    .select()
    .single();
  if (error) throw new Error(`Couldn't rename the buyer: ${error.message}`);
  const [sold, held, parcels] = await Promise.all([
    supabase
      .from("records")
      .update({ buyer_username: name, updated_at: now })
      .eq("order_id", order.id)
      .eq("sold", true),
    supabase
      .from("records")
      .update({ hold_buyer: name, updated_at: now })
      .eq("order_id", order.id)
      .eq("sold", false)
      .not("hold_buyer", "is", null),
    supabase
      .from("shipments")
      .update({ buyer_username: name, updated_at: now })
      .eq("order_id", order.id),
  ]);
  const failed = sold.error ?? held.error ?? parcels.error;
  if (failed) {
    throw new Error(
      `Renamed the order, but mirroring the name failed: ${failed.message}`
    );
  }
  return data as Order;
}

// End a held order: release its unsold records back to the shop (the
// negotiated prices go with the sale) and mark it cancelled. Returns the
// released record ids.
export async function releaseOrder(
  supabase: SupabaseClient,
  order: Order
): Promise<number[]> {
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from("records")
    .update({
      hold_buyer: null,
      hold_until: null,
      order_id: null,
      negotiated_price: null,
      updated_at: now,
    })
    .eq("order_id", order.id)
    .eq("sold", false)
    .select("id");
  if (error) throw new Error(`Couldn't release the records: ${error.message}`);
  const { error: orderError } = await supabase
    .from("orders")
    .update({ status: "cancelled", updated_at: now })
    .eq("id", order.id);
  if (orderError) {
    throw new Error(`Records released, but the order stayed open: ${orderError.message}`);
  }
  return ((data ?? []) as { id: number }[]).map((r) => r.id);
}

// Mark an order done once its after-sale checklist is finished, or (null)
// reopen it. The order's status is untouched — "paid" stays "paid".
export async function setOrderCompleted(
  supabase: SupabaseClient,
  orderId: number,
  completedAt: string | null
): Promise<Order> {
  const { data, error } = await supabase
    .from("orders")
    .update({ completed_at: completedAt, updated_at: new Date().toISOString() })
    .eq("id", orderId)
    .select()
    .single();
  if (error) {
    throw new Error(
      `Couldn't ${completedAt ? "mark the order done" : "reopen the order"}: ${error.message}`
    );
  }
  return data as Order;
}

// Tie orders into one sale: every order in the plan points at the sale's
// first order (see combinePlan). Only the link is written — invoices,
// boxes and review links stay where they are.
export async function combineOrders(
  supabase: SupabaseClient,
  plan: { rootId: number; ids: number[] }
): Promise<Order[]> {
  const { data, error } = await supabase
    .from("orders")
    .update({ combined_into: plan.rootId, updated_at: new Date().toISOString() })
    .in("id", plan.ids)
    .select();
  if (error) throw new Error(`Couldn't combine the orders: ${error.message}`);
  return (data ?? []) as Order[];
}

// Undo a combine: these orders are their own sales again (see splitPlan).
export async function splitOrders(supabase: SupabaseClient, ids: number[]): Promise<Order[]> {
  const { data, error } = await supabase
    .from("orders")
    .update({ combined_into: null, updated_at: new Date().toISOString() })
    .in("id", ids)
    .select();
  if (error) throw new Error(`Couldn't split the orders: ${error.message}`);
  return (data ?? []) as Order[];
}
