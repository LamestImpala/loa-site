// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeSupabase } from "./admin/fake-supabase.ts";
import { order, rec } from "./admin/fixtures.ts";
import { HOLD_HOURS } from "./admin/orders.ts";
import { INVOICE_HOLD_UNTIL } from "./admin/records.ts";
import type { OrderRequestBody } from "./order-request.ts";
import { holdForRequest } from "./order-request-hold.ts";
import { DEAL_CREDIT_NOTE } from "./bundle-deal.ts";

const NOW = Date.parse("2026-12-07T12:00:00Z");
const hours = (h: number) => new Date(NOW + h * 3600_000).toISOString();

const email = (addr: string, name: string | null = null): OrderRequestBody => ({
  channel: "email",
  recordIds: [],
  buyerName: name,
  buyerEmail: addr,
  message: null,
});
const reddit = (name: string | null): OrderRequestBody => ({
  channel: "reddit",
  recordIds: [],
  buyerUsername: name,
  refCode: null,
});
const req = (id: number, recordIds: number[], visitor = `v${id}`) => ({ id, recordIds, visitor });

function shop(records: ReturnType<typeof rec>[], orders: ReturnType<typeof order>[] = []) {
  return fakeSupabase({
    records: records as unknown as Record<string, unknown>[],
    orders: orders as unknown as Record<string, unknown>[],
    order_requests: [],
  });
}

test("the first request holds the record in its own order; the second is next in line", async () => {
  const { client, db } = shop([rec({ id: 480, listed: true })]);
  const first = await holdForRequest(client, req(76, [480]), email("a@x.com", "Amy"), NOW);
  assert.deepEqual(first.heldIds, [480]);
  assert.deepEqual(first.pendingIds, []);
  const r = db.tables.records[0];
  assert.equal(r.hold_buyer, "Amy");
  assert.equal(r.hold_until, hours(HOLD_HOURS));
  assert.equal(db.tables.orders.length, 1);
  const o = db.tables.orders[0];
  assert.deepEqual(
    [o.status, o.buyer_username, o.buyer_email, o.request_id, r.order_id],
    ["held", "Amy", "a@x.com", 76, o.id]
  );

  const second = await holdForRequest(client, req(77, [480]), email("b@x.com"), NOW + 1000);
  assert.deepEqual(second.heldIds, []);
  assert.deepEqual(second.pendingIds, [480]);
  assert.equal(db.tables.records[0].hold_buyer, "Amy", "the first buyer keeps it");
  assert.equal(db.tables.orders.length, 1, "no order for someone waiting");
});

test("a mixed request holds what's free and reports the rest", async () => {
  const { client } = shop([
    rec({ id: 1, listed: true }),
    rec({ id: 2, listed: true, hold_buyer: "bob", hold_until: hours(5) }),
    rec({ id: 3, listed: true, hold_until: INVOICE_HOLD_UNTIL, paypal_invoice_id: "INV" }),
    rec({ id: 4, listed: true, sold: true }),
  ]);
  const h = await holdForRequest(client, req(9, [1, 2, 3, 4]), reddit("cal"), NOW);
  assert.deepEqual(h.heldIds, [1]);
  assert.deepEqual(h.pendingIds, [2, 3]);
});

test("asking again for your own held record isn't reported as someone else's", async () => {
  const { client } = shop([rec({ id: 1, listed: true }), rec({ id: 2, listed: true })]);
  await holdForRequest(client, req(1, [1]), email("a@x.com", "Amy"), NOW);
  const again = await holdForRequest(client, req(2, [1, 2]), email("a@x.com"), NOW);
  assert.deepEqual([again.heldIds, again.pendingIds], [[2], []]);
});

test("a nameless Reddit buyer who opens the DM twice is recognised; a stranger isn't", async () => {
  const { client, db } = shop([rec({ id: 1, listed: true })]);
  db.tables.order_requests = [{ id: 1, channel: "reddit", ip_hash: "same" }];
  await holdForRequest(client, req(1, [1], "same"), reddit(null), NOW);
  assert.deepEqual((await holdForRequest(client, req(2, [1], "same"), reddit(null), NOW)).pendingIds, []);
  assert.deepEqual((await holdForRequest(client, req(3, [1], "else"), reddit(null), NOW)).pendingIds, [1]);
  assert.deepEqual((await holdForRequest(client, req(4, [1], "same"), email("z@x.com"), NOW)).pendingIds, [1]);
});

test("a lapsed hold is up for grabs: new order, old buyer's terms gone, old order cancelled", async () => {
  const { client, db } = shop(
    [
      rec({
        id: 1,
        listed: true,
        order_id: 10,
        hold_buyer: "bob",
        hold_until: hours(-1),
        negotiated_price: 5,
      }),
    ],
    [order({ id: 10, buyer_username: "bob", status: "held" })]
  );
  // No name given: it must not slip into bob's old order.
  const h = await holdForRequest(client, req(9, [1]), reddit(null), NOW);
  assert.deepEqual(h.heldIds, [1]);
  const [old, fresh] = db.tables.orders;
  assert.equal(old.status, "cancelled");
  assert.deepEqual([fresh.buyer_username, fresh.request_id, fresh.status], ["", 9, "held"]);
  assert.equal(db.tables.records[0].negotiated_price, null);
  assert.equal(db.tables.records[0].order_id, fresh.id);
});

test("the hold stands when its order can't be saved", async () => {
  const { client, db } = shop([rec({ id: 1, listed: true })]);
  db.failInsert.push({ table: "orders", message: "down" });
  const h = await holdForRequest(client, req(9, [1]), email("a@x.com"), NOW);
  assert.deepEqual(h.heldIds, [1]);
  assert.equal(db.tables.records[0].hold_buyer, "a@x.com");
});

test("bundle deal: a request of 4 records under the deal opens its order with the 10% as a credit", async () => {
  const { client, db } = shop([
    rec({ id: 1, listed: true, price: 30 }),
    rec({ id: 2, listed: true, price: 30, top_shelf: true }),
    rec({ id: 3, listed: true, price: 25 }),
    rec({ id: 4, listed: true, price: 22 }),
    rec({ id: 5, listed: true, price: 40, kind: "poster", sleeve: "", condition: "Excellent" }),
  ]);
  await holdForRequest(client, req(9, [1, 2, 3, 4, 5]), email("a@x.com", "Amy"), NOW, true);
  const o = db.tables.orders[0];
  assert.equal(o.credit, 10.7, "10% of the four records, not the poster");
  assert.equal(o.credit_note, DEAL_CREDIT_NOTE);
  assert.equal(o.buyer_email, "a@x.com");
  assert.deepEqual(
    db.tables.records.map((r) => r.price),
    [30, 30, 25, 22, 40],
    "listed prices never change"
  );
});

test("bundle deal: no credit when the deal is off, or fewer than 4 records are held", async () => {
  const four = () => [1, 2, 3, 4].map((id) => rec({ id, listed: true, price: 20 }));
  const off = shop(four());
  await holdForRequest(off.client, req(9, [1, 2, 3, 4]), reddit("cal"), NOW, false);
  assert.equal(off.db.tables.orders[0].credit ?? 0, 0);

  // One of the four is someone else's: this order holds 3, so no deal.
  const records = four();
  records[3] = rec({ id: 4, listed: true, price: 20, hold_buyer: "bob", hold_until: hours(5) });
  const short = shop(records);
  const h = await holdForRequest(short.client, req(9, [1, 2, 3, 4]), reddit("cal"), NOW, true);
  assert.deepEqual([h.heldIds, h.pendingIds], [[1, 2, 3], [4]]);
  assert.equal(short.db.tables.orders[0].credit ?? 0, 0);
  assert.equal(short.db.tables.orders[0].credit_note ?? "", "");
});
