import type { SupabaseClient } from "@supabase/supabase-js";
import type { DbRecord, Order, OrderRequest } from "../supabase.ts";
import { placeOrder, type PlacedOrder } from "./orders-db.ts";
import { finishedRequests, soldPatch } from "./sales.ts";

// The sale writes, shared by the admin provider (browser, admin token),
// the invoice check route (server, admin token) and the PayPal webhook
// (server, service role). Every sale lands the same way: the order first
// (paid), then each record, then the order requests it finished. The
// rules are in sales.ts and orders.ts.

export type SaleTerms = {
  prices?: Map<number, number>; // record id -> agreed price (only where it differs)
  credit?: number;
  creditNote?: string;
  buyerEmail?: string | null; // an email buyer's address, kept on the order
};

export type SoldResult = {
  placed: PlacedOrder;
  patches: Map<number, Partial<DbRecord>>; // what landed, per record
  soldIds: number[];
  failure: string | null; // first record write that failed; the rest stop
  finishedRequestIds: number[]; // order requests closed by this sale
};

// Throws when the order can't be placed — nothing is sold then, so a
// record never ends up sold outside a paid order. A failed record write
// stops the rest and comes back as `failure` with what already landed.
export async function markSold(
  supabase: SupabaseClient,
  targets: DbRecord[],
  buyer: string,
  opts: {
    terms?: SaleTerms;
    requests: OrderRequest[]; // open requests (new/loaded)
    byId: Map<number, DbRecord>; // records the requests point at
    into?: number; // the order this sale lands in (a paid invoice's own)
    only?: boolean; // the order keeps only these records (see placeOrder)
  }
): Promise<SoldResult> {
  const { terms, requests, byId } = opts;
  const extra: Partial<Order> = {};
  if (terms?.credit != null) {
    extra.credit = terms.credit;
    extra.credit_note = (terms.creditNote ?? "").trim();
  }
  if (terms?.buyerEmail) extra.buyer_email = terms.buyerEmail;
  const placed = await placeOrder(supabase, targets, buyer, "paid", {
    requests,
    extra,
    into: opts.into,
    only: opts.only,
  });
  const buyerName = buyer.trim() || placed.order.buyer_username || "";
  const { patches, soldIds, failure } = await writeSold(
    supabase,
    targets,
    buyerName,
    placed.order.id,
    terms?.prices
  );
  const finishedRequestIds = failure
    ? []
    : await closeFinished(supabase, requests, soldIds, byId);
  return { placed, patches, soldIds, failure, finishedRequestIds };
}

// Best-effort: close the requests a sale finished. A failure leaves the
// request card with its manual buttons.
async function closeFinished(
  supabase: SupabaseClient,
  requests: OrderRequest[],
  soldIds: number[],
  byId: Map<number, DbRecord>
): Promise<number[]> {
  const finished = finishedRequests(requests, new Set(soldIds), byId);
  if (finished.length === 0) return [];
  const { error } = await supabase
    .from("order_requests")
    .update({ status: "completed", updated_at: new Date().toISOString() })
    .in(
      "id",
      finished.map((r) => r.id)
    );
  if (error) {
    console.warn("order request auto-complete failed:", error.message);
    return [];
  }
  return finished.map((r) => r.id);
}

// The open requests a server-side sale might finish, and the records they
// point at (read fresh, so ones an earlier attempt sold count as sold).
async function openRequests(
  supabase: SupabaseClient,
  targets: DbRecord[]
): Promise<{ requests: OrderRequest[]; byId: Map<number, DbRecord> }> {
  const { data: reqRows, error: reqError } = await supabase
    .from("order_requests")
    .select("*")
    .in("status", ["new", "loaded"])
    .order("created_at", { ascending: false })
    .limit(50);
  if (reqError) throw new Error(`Couldn't read order requests: ${reqError.message}`);
  const requests = (reqRows ?? []) as OrderRequest[];
  const wanted = [...new Set(requests.flatMap((r) => r.record_ids ?? []))];
  const { data: wantedRows, error: wantedError } = wanted.length
    ? await supabase.from("records").select("*").in("id", wanted)
    : { data: [], error: null };
  if (wantedError) throw new Error(`Couldn't read records: ${wantedError.message}`);
  const byId = new Map(
    [...((wantedRows ?? []) as DbRecord[]), ...targets].map((r) => [r.id, r])
  );
  return { requests, byId };
}

// The record half of a sale, into an order that's already placed: each
// record's sold patch, in chunks of 10. A failed write stops the rest;
// what landed comes back.
async function writeSold(
  supabase: SupabaseClient,
  targets: DbRecord[],
  buyerName: string,
  orderId: number,
  prices?: Map<number, number>
): Promise<{
  patches: Map<number, Partial<DbRecord>>;
  soldIds: number[];
  failure: string | null;
}> {
  const now = new Date();
  const all = new Map(
    targets.map((r) => [
      r.id,
      { ...soldPatch(r, buyerName, now, prices?.get(r.id)), order_id: orderId },
    ])
  );
  const soldIds: number[] = [];
  let failure: string | null = null;
  const chunk = 10;
  for (let i = 0; i < targets.length && !failure; i += chunk) {
    const slice = targets.slice(i, i + chunk);
    const results = await Promise.all(
      slice.map((r) =>
        supabase
          .from("records")
          .update({ ...all.get(r.id), updated_at: new Date().toISOString() })
          .eq("id", r.id)
      )
    );
    slice.forEach((r, j) => {
      if (results[j].error) failure = failure ?? results[j].error!.message;
      else soldIds.push(r.id);
    });
  }
  const patches = new Map([...all].filter(([id]) => soldIds.includes(id)));
  return { patches, soldIds, failure };
}

export type Settled =
  | { kind: "sold"; orderId: number; soldIds: number[]; failure: string | null }
  | { kind: "closed"; orderId: number } // paid, but its records had moved on
  | { kind: "none" }; // no open order on this invoice — already settled

// A paid invoice becomes a sale: the open (invoiced or held) order it
// belongs to, the unsold records on that invoice sold to the order's buyer
// at their negotiated prices. Safe to run again: a settled order with
// nothing left unsold is a no-op, and one a failed write left half-sold
// gets the rest, so the webhook, its retries and the inbox check can all
// call it.
//
// Two rules keep a payment from selling the wrong thing:
//   - Only the records on the invoice are sold. A record the seller took
//     off the deal before invoicing can still be in the order; the buyer
//     did not pay for it (see invoiceRecords).
//   - One caller settles. The webhook and the inbox check can arrive
//     together, so the order is claimed in one conditional write
//     (invoiced/held -> paid) and whoever loses that write does nothing.
export async function settlePaidInvoice(
  supabase: SupabaseClient,
  invoiceId: string
): Promise<Settled> {
  const { data: orderRow, error: orderError } = await supabase
    .from("orders")
    .select("*")
    .eq("paypal_invoice_id", invoiceId)
    .in("status", ["invoiced", "held", "paid"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (orderError) throw new Error(`Couldn't read the order: ${orderError.message}`);
  const order = orderRow as Order | null;
  if (!order) return { kind: "none" };

  const { targets, soldIds: soldBefore } = await invoiceRecords(supabase, invoiceId, order.id);
  if (order.status === "paid") {
    // Settled before. Unsold records still on it are a sale that stopped
    // partway (a failed write): finish them in the same order, and close
    // the requests the first attempt left open.
    if (targets.length === 0) return { kind: "none" };
    const { soldIds, failure } = await writeSold(
      supabase,
      targets,
      order.buyer_username,
      order.id
    );
    if (!failure) {
      // Count what the first attempt sold too: a request for only those
      // records was left open with them.
      const { requests, byId } = await openRequests(supabase, targets);
      await closeFinished(supabase, requests, [...soldBefore, ...soldIds], byId);
    }
    return { kind: "sold", orderId: order.id, soldIds, failure };
  }

  // Read what the sale needs before claiming the order, so a failed read
  // leaves it open for the next check.
  const { requests, byId } =
    targets.length > 0
      ? await openRequests(supabase, targets)
      : { requests: [], byId: new Map<number, DbRecord>() };

  const openStatus = order.status;
  const { data: claimed, error: claimError } = await supabase
    .from("orders")
    .update({ status: "paid", updated_at: new Date().toISOString() })
    .eq("id", order.id)
    .in("status", ["invoiced", "held"])
    .select("id");
  if (claimError) throw new Error(`Couldn't close the order: ${claimError.message}`);
  // Another check got there first and is making the sale.
  if ((claimed ?? []).length === 0) return { kind: "none" };
  if (targets.length === 0) return { kind: "closed", orderId: order.id };

  let result: SoldResult;
  try {
    result = await markSold(supabase, targets, order.buyer_username, {
      requests,
      byId,
      into: order.id,
      only: true,
    });
  } catch (e) {
    await handBack(supabase, order.id, openStatus, targets);
    throw e;
  }
  return {
    kind: "sold",
    orderId: result.placed.order.id,
    soldIds: result.soldIds,
    failure: result.failure,
  };
}

// The order could not be written, so this caller sold nothing: reopen it
// for the next check. Unless a later caller found it paid and finished the
// sale in the meantime, in which case paid is right and it stays.
async function handBack(
  supabase: SupabaseClient,
  orderId: number,
  openStatus: Order["status"],
  targets: DbRecord[]
) {
  const { data: sold, error: soldError } = await supabase
    .from("records")
    .select("id")
    .eq("order_id", orderId)
    .eq("sold", true)
    .in(
      "id",
      targets.map((r) => r.id)
    )
    .limit(1);
  if (soldError || (sold ?? []).length > 0) {
    if (soldError) console.error("settle: couldn't check the order before reopening it:", soldError.message);
    return;
  }
  const { error } = await supabase
    .from("orders")
    .update({ status: openStatus, updated_at: new Date().toISOString() })
    .eq("id", orderId)
    .eq("status", "paid");
  if (error) console.error(`settle: order ${orderId} stayed paid with nothing sold:`, error.message);
}

// The records in an order that a PayPal invoice covers: the ones stamped
// with its id, and the ones its `invoices` row lists (the stamp is a
// separate write that can fail). `targets` are the unsold ones, `soldIds`
// the ones an earlier attempt already sold.
//
// Only when nothing describes the invoice (no list on its row, and no
// record anywhere stamped with it) does every unsold record in the order
// count, as it did before invoices kept a list. Even then a record
// stamped with some other invoice is left alone.
async function invoiceRecords(
  supabase: SupabaseClient,
  invoiceId: string,
  orderId: number
): Promise<{ targets: DbRecord[]; soldIds: number[] }> {
  const [recs, inv, stamped] = await Promise.all([
    supabase.from("records").select("*").eq("order_id", orderId),
    supabase
      .from("invoices")
      .select("record_ids")
      .eq("paypal_invoice_id", invoiceId)
      .maybeSingle(),
    // Anywhere, not just this order: a stamped record that has moved on
    // still says what the invoice was for.
    supabase.from("records").select("id").eq("paypal_invoice_id", invoiceId).limit(1),
  ]);
  if (recs.error) throw new Error(`Couldn't read the records: ${recs.error.message}`);
  if (inv.error) throw new Error(`Couldn't read the invoice: ${inv.error.message}`);
  if (stamped.error) throw new Error(`Couldn't read the records: ${stamped.error.message}`);
  const members = (recs.data ?? []) as DbRecord[];
  const listed = new Set<number>(
    ((inv.data as { record_ids?: number[] | null } | null)?.record_ids ?? []).map(Number)
  );
  const described = listed.size > 0 || (stamped.data ?? []).length > 0;
  const onInvoice = described
    ? (r: DbRecord) => r.paypal_invoice_id === invoiceId || listed.has(r.id)
    : (r: DbRecord) => !r.paypal_invoice_id;
  const covered = members.filter(onInvoice);
  return {
    targets: covered.filter((r) => !r.sold),
    soldIds: covered.filter((r) => r.sold).map((r) => r.id),
  };
}
