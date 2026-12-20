// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeSupabase } from "./fake-supabase.ts";
import { combineOrders, placeOrder, setOrderCompleted, splitOrders } from "./orders-db.ts";
import { order, rec } from "./fixtures.ts";

test("mark done stamps the order and leaves its status alone; reopen clears the stamp", async () => {
  const { client, db } = fakeSupabase({
    orders: [
      order({ id: 1, status: "paid", completed_at: null }),
      order({ id: 2, status: "paid", completed_at: null }),
    ],
  });
  const at = "2026-11-12T20:00:00.000Z";
  const done = await setOrderCompleted(client, 1, at);
  assert.equal(done.completed_at, at);
  assert.equal(done.status, "paid");
  assert.equal(db.tables.orders[1].completed_at, null, "only the order asked for");

  const reopened = await setOrderCompleted(client, 1, null);
  assert.equal(reopened.completed_at, null);
});

test("a failed write names what was being done", async () => {
  const { client, db } = fakeSupabase({ orders: [order({ id: 1, status: "paid", completed_at: null })] });
  db.fail.push({ table: "orders", id: 1, message: 'column "completed_at" does not exist' });
  await assert.rejects(
    setOrderCompleted(client, 1, "2026-11-12T20:00:00.000Z"),
    /Couldn't mark the order done: column "completed_at" does not exist/
  );
  db.fail.push({ table: "orders", id: 1, message: "nope" });
  await assert.rejects(setOrderCompleted(client, 1, null), /Couldn't reopen the order: nope/);
});

test("combine points the plan's orders at the sale's first order; split clears it", async () => {
  const { client, db } = fakeSupabase({
    orders: [
      order({ id: 27, status: "paid", combined_into: null }),
      order({ id: 29, status: "paid", combined_into: null }),
      order({ id: 31, status: "paid", combined_into: null }),
    ],
  });
  const saved = await combineOrders(client, { rootId: 27, ids: [29, 31] });
  assert.deepEqual(saved.map((o) => [o.id, o.combined_into]), [[29, 27], [31, 27]]);
  assert.equal(db.tables.orders[0].combined_into, null, "the first order itself is untouched");
  assert.equal(saved[0].status, "paid");

  const split = await splitOrders(client, [29]);
  assert.deepEqual(split.map((o) => [o.id, o.combined_into]), [[29, null]]);
  assert.equal(db.tables.orders[2].combined_into, 27, "only the order asked for");
});

test("a failed combine or split says so", async () => {
  const { client, db } = fakeSupabase({ orders: [order({ id: 29, status: "paid" })] });
  db.fail.push({ table: "orders", id: 29, message: 'column "combined_into" does not exist' });
  await assert.rejects(
    combineOrders(client, { rootId: 27, ids: [29] }),
    /Couldn't combine the orders: column "combined_into" does not exist/
  );
  db.fail.push({ table: "orders", id: 29, message: "nope" });
  await assert.rejects(splitOrders(client, [29]), /Couldn't split the orders: nope/);
});

// --- placeOrder: `only` and `into` ---

const heldForAmy = () =>
  fakeSupabase({
    orders: [order({ id: 1, status: "held", buyer_username: "amy" })],
    records: [
      rec({ id: 10, order_id: 1, hold_buyer: "amy", hold_until: "2099-01-01T00:00:00.000Z" }),
      rec({ id: 11, order_id: 1, negotiated_price: 25, hold_buyer: "amy", hold_until: "2099-01-01T00:00:00.000Z" }),
      rec({ id: 12, order_id: 1, hold_buyer: "amy", paypal_invoice_id: "INV2-OLD" }),
      rec({ id: 13, order_id: 1, sold: true }),
    ],
  });

test("invoicing part of a held order lets the rest go back on the shop", async () => {
  const { client, db } = heldForAmy();
  const [ten] = db.tables.records;
  const placed = await placeOrder(client, [ten as never], "amy", "invoiced", {
    only: true,
    extra: { paypal_invoice_id: "INV2-A" },
  });
  assert.equal(placed.order.id, 1, "the same order carries on");
  assert.equal(placed.order.status, "invoiced");
  assert.deepEqual(placed.releasedIds, [11]);
  const [kept, released, onInvoice, sold] = db.tables.records;
  assert.equal(kept.order_id, 1);
  assert.equal(kept.hold_until, "2099-01-01T00:00:00.000Z");
  assert.equal(released.order_id, null);
  assert.equal(released.hold_buyer, null);
  assert.equal(released.hold_until, null);
  assert.equal(released.negotiated_price, null);
  assert.equal(onInvoice.order_id, 1, "a record on a PayPal invoice is let go by that invoice, not here");
  assert.equal(sold.order_id, 1, "a sold record stays in its order");
});

test("without `only` an order keeps its other records", async () => {
  const { client, db } = heldForAmy();
  const placed = await placeOrder(client, [db.tables.records[0] as never], "amy", "held");
  assert.deepEqual(placed.releasedIds, []);
  assert.equal(db.tables.records[1].order_id, 1);
});

test("`into` lands a sale in its own order even once that order is paid", async () => {
  const { client, db } = fakeSupabase({
    orders: [order({ id: 1, status: "paid", buyer_username: "amy", paypal_invoice_id: "INV2-A" })],
    records: [rec({ id: 10, order_id: 1 })],
  });
  const placed = await placeOrder(client, [db.tables.records[0] as never], "amy", "paid", { into: 1 });
  assert.equal(placed.created, false);
  assert.equal(placed.order.id, 1);
  assert.equal(db.tables.orders.length, 1, "no second order");
});

test("`into` an order that isn't there fails instead of starting a new one", async () => {
  const { client, db } = fakeSupabase({ orders: [], records: [rec({ id: 10 })] });
  await assert.rejects(
    placeOrder(client, [db.tables.records[0] as never], "amy", "paid", { into: 7 }),
    /order 7/
  );
  assert.equal(db.tables.orders.length, 0);
});

test("a record invoiced or moved between the read and the release is not let go", async () => {
  const { client, db } = heldForAmy();
  // Record 11 lands on an invoice just after placeOrder reads the order's records.
  const from = client.from.bind(client);
  let recordCalls = 0;
  (client as { from: unknown }).from = (table: string) => {
    if (table === "records" && ++recordCalls === 2) db.tables.records[1].paypal_invoice_id = "INV2-NEW";
    return from(table);
  };
  const placed = await placeOrder(client, [db.tables.records[0] as never], "amy", "invoiced", { only: true });
  assert.deepEqual(placed.releasedIds, []);
  assert.equal(db.tables.records[1].order_id, 1);
  assert.equal(db.tables.records[1].hold_buyer, "amy");
});
