// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeSupabase } from "./fake-supabase.ts";
import { INVOICE_HOLD_UNTIL } from "./records.ts";
import { settlePaidInvoice } from "./sales-db.ts";
import { order, rec } from "./fixtures.ts";

const invoicedSale = () =>
  fakeSupabase({
    orders: [order({ id: 1, status: "invoiced", buyer_username: "amy", paypal_invoice_id: "INV2-A" })],
    records: [
      rec({ id: 10, order_id: 1, price: 30, hold_buyer: "amy", hold_until: INVOICE_HOLD_UNTIL, paypal_invoice_id: "INV2-A" }),
      rec({ id: 11, order_id: 1, price: 40, negotiated_price: 35, hold_buyer: "amy", hold_until: INVOICE_HOLD_UNTIL, paypal_invoice_id: "INV2-A" }),
      rec({ id: 12, price: 20 }), // someone else's shelf
    ],
    order_requests: [
      { id: 5, status: "new", record_ids: [10, 11], created_at: "2026-09-20T00:00:00Z" },
      { id: 6, status: "new", record_ids: [12], created_at: "2026-09-20T00:00:00Z" },
    ],
  });

test("a paid invoice sells its order's records to the buyer at the agreed prices", async () => {
  const { client, db } = invoicedSale();
  const settled = await settlePaidInvoice(client, "INV2-A");
  assert.deepEqual(settled, { kind: "sold", orderId: 1, soldIds: [10, 11], failure: null });
  const [a, b, other] = db.tables.records;
  assert.equal(a.sold, true);
  assert.equal(a.sold_price, 30);
  assert.equal(b.sold_price, 35, "the negotiated price, not the listed one");
  assert.equal(a.buyer_username, "amy");
  assert.equal(a.hold_until, null);
  assert.equal(b.order_id, 1);
  assert.equal(other.sold, false);
  assert.equal(db.tables.orders[0].status, "paid");
  assert.equal(db.tables.order_requests[0].status, "completed");
  assert.equal(db.tables.order_requests[1].status, "new");
});

test("settling again is a no-op", async () => {
  const { client, db } = invoicedSale();
  await settlePaidInvoice(client, "INV2-A");
  const soldAt = db.tables.records[0].sold_at;
  assert.deepEqual(await settlePaidInvoice(client, "INV2-A"), { kind: "none" });
  assert.equal(db.tables.records[0].sold_at, soldAt);
  assert.deepEqual(await settlePaidInvoice(client, "INV2-UNKNOWN"), { kind: "none" });
});

test("a sale that stopped partway is finished by the next settle, in the same order", async () => {
  const { client, db } = invoicedSale();
  db.fail.push({ table: "records", id: 11, message: "network blip" });
  const first = await settlePaidInvoice(client, "INV2-A");
  assert.equal(first.kind, "sold");
  assert.equal(first.kind === "sold" && first.failure, "network blip");
  assert.equal(db.tables.records[1].sold, false);
  assert.equal(db.tables.orders[0].status, "paid");
  assert.equal(db.tables.order_requests[0].status, "new", "not finished yet");

  const retry = await settlePaidInvoice(client, "INV2-A");
  assert.deepEqual(retry, { kind: "sold", orderId: 1, soldIds: [11], failure: null });
  assert.equal(db.tables.records[1].sold, true);
  assert.equal(db.tables.records[1].order_id, 1);
  assert.equal(db.tables.orders.length, 1, "no second order");
  assert.equal(db.tables.order_requests[0].status, "completed", "the retry closes the request");
  assert.equal(db.tables.order_requests[1].status, "new");
});

test("paid, but every record moved on: the order just closes", async () => {
  const { client, db } = fakeSupabase({
    orders: [order({ id: 1, status: "invoiced", paypal_invoice_id: "INV2-A" })],
    records: [rec({ id: 10, sold: true, order_id: 2 })],
    order_requests: [],
  });
  assert.deepEqual(await settlePaidInvoice(client, "INV2-A"), { kind: "closed", orderId: 1 });
  assert.equal(db.tables.orders[0].status, "paid");
});

// --- Only the records on the invoice are sold ---

// The buyer asked for two, the seller took one off the deal and invoiced
// the other. Record 11 is still in the order it was held in.
const partInvoiced = (over: { stamp?: boolean; row?: boolean } = {}) =>
  fakeSupabase({
    orders: [order({ id: 1, status: "invoiced", buyer_username: "amy", paypal_invoice_id: "INV2-A" })],
    records: [
      rec({
        id: 10,
        order_id: 1,
        hold_buyer: "amy",
        hold_until: INVOICE_HOLD_UNTIL,
        paypal_invoice_id: over.stamp === false ? null : "INV2-A",
      }),
      rec({ id: 11, order_id: 1, negotiated_price: 25, hold_buyer: "amy", hold_until: "2099-01-01T00:00:00.000Z" }),
    ],
    invoices: over.row === false ? [] : [{ paypal_invoice_id: "INV2-A", record_ids: [10] }],
    order_requests: [{ id: 5, status: "loaded", record_ids: [10, 11], created_at: "2026-09-20T00:00:00Z" }],
  });

for (const [name, over] of [
  ["stamped and listed", {}],
  ["the stamp never landed, the invoice row lists it", { stamp: false }],
  ["no invoice row, the stamp says so", { row: false }],
] as const) {
  test(`a record taken off the deal is not sold when the invoice is paid (${name})`, async () => {
    const { client, db } = partInvoiced(over);
    const settled = await settlePaidInvoice(client, "INV2-A");
    assert.deepEqual(settled, { kind: "sold", orderId: 1, soldIds: [10], failure: null });
    const [paidFor, takenOff] = db.tables.records;
    assert.equal(paidFor.sold, true);
    assert.equal(takenOff.sold, false, "the buyer did not pay for it");
    assert.equal(takenOff.order_id, null, "it leaves the order");
    assert.equal(takenOff.hold_until, null, "and goes back on the shop");
    assert.equal(takenOff.hold_buyer, null);
    assert.equal(takenOff.negotiated_price, null);
    assert.equal(db.tables.orders[0].status, "paid");
    assert.equal(db.tables.order_requests[0].status, "loaded", "one of its records is still for sale");
  });
}

test("a retry after the sale never picks up a record that was not on the invoice", async () => {
  const { client, db } = partInvoiced();
  db.tables.orders[0].status = "paid";
  db.tables.records[0].sold = true;
  assert.deepEqual(await settlePaidInvoice(client, "INV2-A"), { kind: "none" });
  assert.equal(db.tables.records[1].sold, false);
});

test("an invoice nothing describes still sells every unsold record in its order", async () => {
  // No stamp on any record and no invoice row: an order from before
  // invoices kept a list. Selling nothing would leave paid records on the shop.
  const { client, db } = fakeSupabase({
    orders: [order({ id: 1, status: "invoiced", buyer_username: "amy", paypal_invoice_id: "INV2-A" })],
    records: [rec({ id: 10, order_id: 1 }), rec({ id: 11, order_id: 1 })],
    order_requests: [],
  });
  const settled = await settlePaidInvoice(client, "INV2-A");
  assert.deepEqual(settled, { kind: "sold", orderId: 1, soldIds: [10, 11], failure: null });
  assert.equal(db.tables.records.every((r) => r.sold), true);
});

// --- One caller settles ---

test("two checks arriving together make one sale in one order", async () => {
  const { client, db } = invoicedSale();
  const results = await Promise.all([
    settlePaidInvoice(client, "INV2-A"),
    settlePaidInvoice(client, "INV2-A"),
  ]);
  assert.deepEqual(results.map((r) => r.kind).sort(), ["none", "sold"]);
  assert.equal(db.tables.orders.length, 1, "no second order");
  assert.equal(db.tables.records[0].order_id, 1);
  assert.equal(db.tables.records[1].order_id, 1);
});

test("a check that finds the order settled under it does nothing", async () => {
  const { client, db } = invoicedSale();
  // The webhook lands the whole sale while this check is still reading.
  const from = client.from.bind(client);
  let landed = false;
  (client as { from: unknown }).from = (table: string) => {
    if (table === "order_requests" && !landed) {
      landed = true;
      db.tables.orders[0].status = "paid";
      for (const r of db.tables.records.slice(0, 2)) Object.assign(r, { sold: true, hold_until: null });
    }
    return from(table);
  };
  assert.deepEqual(await settlePaidInvoice(client, "INV2-A"), { kind: "none" });
  assert.equal(db.tables.orders.length, 1, "no second paid order");
  assert.equal(db.tables.records[0].order_id, 1, "the records stay in the invoice's order");
});

test("when the order can't be written the claim is handed back and nothing is sold", async () => {
  const { client, db } = invoicedSale();
  // Fail the order write that follows the claim (the claim is the first write).
  const from = client.from.bind(client);
  let orderCalls = 0;
  (client as { from: unknown }).from = (table: string) => {
    if (table === "orders" && ++orderCalls === 3) {
      db.fail.push({ table: "orders", id: 1, message: "network blip" });
    }
    return from(table);
  };
  await assert.rejects(settlePaidInvoice(client, "INV2-A"), /network blip/);
  assert.equal(db.tables.orders[0].status, "invoiced", "open again for the next check");
  assert.equal(db.tables.records[0].sold, false);

  const retry = await settlePaidInvoice(client, "INV2-A");
  assert.deepEqual(retry, { kind: "sold", orderId: 1, soldIds: [10, 11], failure: null });
  assert.equal(db.tables.orders.length, 1);
});

test("a stamped record that moved to another order still says what the invoice was for", async () => {
  // Record 10 was invoiced, then left for order 2. The invoice row has no
  // list (a mirror made it). Record 11 was never on the invoice.
  const { client, db } = fakeSupabase({
    orders: [order({ id: 1, status: "invoiced", buyer_username: "amy", paypal_invoice_id: "INV2-A" })],
    records: [
      rec({ id: 10, order_id: 2, paypal_invoice_id: "INV2-A" }),
      rec({ id: 11, order_id: 1, hold_buyer: "amy" }),
    ],
    invoices: [{ paypal_invoice_id: "INV2-A", status: "PAID" }],
    order_requests: [],
  });
  assert.deepEqual(await settlePaidInvoice(client, "INV2-A"), { kind: "closed", orderId: 1 });
  assert.equal(db.tables.records[1].sold, false, "not sold on a guess");
});

test("an invoice nothing describes never sells a record on some other invoice", async () => {
  const { client, db } = fakeSupabase({
    orders: [order({ id: 1, status: "invoiced", buyer_username: "amy", paypal_invoice_id: "INV2-A" })],
    records: [rec({ id: 10, order_id: 1 }), rec({ id: 11, order_id: 1, paypal_invoice_id: "INV2-OTHER" })],
    order_requests: [],
  });
  const settled = await settlePaidInvoice(client, "INV2-A");
  assert.deepEqual(settled, { kind: "sold", orderId: 1, soldIds: [10], failure: null });
  assert.equal(db.tables.records[1].sold, false);
  assert.equal(db.tables.records[1].order_id, 1, "and it is not released either");
});

test("a retry closes a request for records the first attempt sold", async () => {
  const { client, db } = invoicedSale();
  db.tables.order_requests.push({ id: 7, status: "new", record_ids: [10], created_at: "2026-09-21T00:00:00Z" });
  db.fail.push({ table: "records", id: 11, message: "network blip" });
  await settlePaidInvoice(client, "INV2-A");
  assert.equal(db.tables.order_requests[2].status, "new", "left open by the failed attempt");
  await settlePaidInvoice(client, "INV2-A");
  assert.equal(db.tables.order_requests[2].status, "completed");
});

test("the claim is not handed back once another check has finished the sale", async () => {
  const { client, db } = invoicedSale();
  // After this caller's claim, a later check finds the order paid and
  // sells the records; then this caller's own order write fails.
  const from = client.from.bind(client);
  let orderCalls = 0;
  (client as { from: unknown }).from = (table: string) => {
    if (table === "orders" && ++orderCalls === 3) {
      for (const r of db.tables.records.slice(0, 2)) Object.assign(r, { sold: true, hold_until: null });
      db.fail.push({ table: "orders", id: 1, message: "network blip" });
    }
    return from(table);
  };
  await assert.rejects(settlePaidInvoice(client, "INV2-A"), /network blip/);
  assert.equal(db.tables.orders[0].status, "paid", "a sold order is not reopened");
});
