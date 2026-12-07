// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Order, OrderRequest } from "../supabase.ts";
import {
  advanceStatus,
  fallbackBuyer,
  liveInvoiceOn,
  openOrders,
  quotedGearShipping,
  pickOrder,
  recentlyPaid,
  heldOrderFor,
  requestForOrder,
  requestStanding,
  waitingRequests,
} from "./orders.ts";
import { DAY, gear, invoice, iso, order, rec } from "./fixtures.ts";

const NOW = Date.parse("2026-09-13T12:00:00Z");

test("an order only moves forward", () => {
  assert.equal(advanceStatus("held", "invoiced"), "invoiced");
  assert.equal(advanceStatus("invoiced", "held"), "invoiced");
  assert.equal(advanceStatus("invoiced", "paid"), "paid");
  assert.equal(advanceStatus("paid", "held"), "paid");
});

test("a sale continues in the one open order its records share, for the same buyer", () => {
  const orders = new Map<number, Order>([
    [1, order({ id: 1, buyer_username: "Amy", status: "held" })],
    [2, order({ id: 2, buyer_username: "bob", status: "invoiced" })],
    [3, order({ id: 3, buyer_username: "cal", status: "paid" })],
    [4, order({ id: 4, buyer_username: "dee", status: "cancelled" })],
  ]);
  const held = rec({ order_id: 1 });
  assert.equal(pickOrder([held, rec()], "amy ", orders)?.id, 1, "case-insensitive; unlinked records join");
  assert.equal(pickOrder([held], "", orders)?.id, 1, "blank buyer defers to the order's");
  assert.equal(pickOrder([held], "zed", orders), null, "a different buyer starts a new order");
  assert.equal(pickOrder([rec({ order_id: 2 })], "bob", orders)?.id, 2);
  assert.equal(pickOrder([rec({ order_id: 3 })], "cal", orders), null, "paid orders are closed");
  assert.equal(pickOrder([rec({ order_id: 4 })], "dee", orders), null, "so are cancelled ones");
  assert.equal(pickOrder([held, rec({ order_id: 2 })], "", orders), null, "records from two orders");
  assert.equal(pickOrder([rec(), rec()], "amy", orders), null, "nothing to continue");
  assert.equal(pickOrder([rec({ order_id: 9 })], "amy", orders), null, "unknown order");
});

test("a blank desk buyer falls back to a hold, then the row's last buyer", () => {
  assert.equal(fallbackBuyer([rec(), rec({ hold_buyer: " holder " })]), "holder");
  assert.equal(fallbackBuyer([rec({ buyer_username: "old" }), rec({ hold_buyer: "h" })]), "old");
  assert.equal(fallbackBuyer([rec()]), "");
});

const request = (id: number, status: OrderRequest["status"], record_ids: number[]): OrderRequest => ({
  id,
  ref_code: `CR-${id}`,
  channel: "reddit",
  buyer_username: null,
  buyer_name: null,
  buyer_email: null,
  message: null,
  record_ids,
  items: [],
  subtotal: 0,
  shipping: 0,
  total: 0,
  status,
  created_at: "",
  updated_at: "",
});

test("an order fulfils the first open request whose records it covers", () => {
  const requests = [
    request(1, "completed", [1, 2]),
    request(2, "loaded", [1, 2, 3]),
    request(3, "new", [1, 2]),
    request(4, "loaded", []),
  ];
  assert.equal(requestForOrder([1, 2], requests)?.id, 3);
  assert.equal(requestForOrder([1, 2, 3], requests)?.id, 2);
  assert.equal(requestForOrder([5], requests), null);
});

test("two buyers after one record: the order gets its own buyer's request", () => {
  const second = { ...request(2, "new", [1]), buyer_email: "b@x.com", buyer_name: "Bo" };
  const first = { ...request(1, "loaded", [1]), buyer_email: "a@x.com", buyer_name: "Amy" };
  const dm = { ...request(3, "new", [1]), buyer_username: "cal" };
  const requests = [dm, second, first]; // newest first, as loaded
  assert.equal(requestForOrder([1], requests, { name: "Amy", email: "a@x.com" })?.id, 1);
  assert.equal(requestForOrder([1], requests, { name: "bo" })?.id, 2, "by name alone");
  assert.equal(requestForOrder([1], requests, { name: "u/Cal" })?.id, 3);
  assert.equal(requestForOrder([1], requests, { name: "someone" })?.id, 3, "else the newest");
});

test("where a request stands: held, waiting, lapsed, free", () => {
  const first = { ...request(1, "new", [1, 2, 3, 4, 5]), buyer_email: "a@x.com" };
  const second = { ...request(2, "new", [1, 4]), buyer_email: "b@x.com", created_at: "2" };
  const byId = new Map(
    [
      rec({ id: 1, order_id: 10, hold_until: iso(NOW + DAY) }),
      rec({ id: 2, order_id: 10, hold_until: iso(NOW - 1) }),
      rec({ id: 3, order_id: 11, hold_until: iso(NOW + DAY) }),
      rec({ id: 4 }),
      rec({ id: 5, sold: true }),
    ].map((r) => [r.id, r])
  );
  const held = order({ id: 10, status: "held", request_id: 1, buyer_email: "a@x.com" });
  const orders = new Map<number, Order>([
    [10, held],
    [11, order({ id: 11, status: "invoiced", request_id: 9, buyer_email: "c@x.com" })],
  ]);
  assert.deepEqual(requestStanding(first, byId, orders, NOW), {
    held: [1],
    lapsed: [2],
    waiting: [3],
    free: [4],
  });
  assert.deepEqual(requestStanding(second, byId, orders, NOW), {
    held: [],
    lapsed: [],
    waiting: [1],
    free: [4],
  });
  // Their own invoice isn't a hold to report.
  const invoiced = new Map([[10, { ...held, status: "invoiced" as const }]]);
  assert.deepEqual(requestStanding({ ...first, record_ids: [1] }, byId, invoiced, NOW).held, []);

  assert.equal(heldOrderFor(first, [...orders.values()])?.id, 10);
  assert.equal(heldOrderFor(second, [...orders.values()]), null, "dismissing a backup releases nothing");
  assert.deepEqual(waitingRequests([1], held, [second, first]).map((r) => r.id), [2]);
});

test("open orders: held ones need a live hold, invoiced ones outlive their records", () => {
  const records = [
    rec({ id: 1, order_id: 10, hold_buyer: "amy", hold_until: iso(NOW + DAY) }),
    rec({ id: 2, order_id: 10, hold_until: iso(NOW + 2 * DAY) }),
    rec({ id: 3, order_id: 10, sold: true }),
    rec({ id: 4, order_id: 11, hold_until: iso(NOW - 1) }), // lapsed hold
    rec({ id: 5, order_id: 12, sold: true }), // invoiced order, all sold
    rec({ id: 6, order_id: 13 }), // paid order
    rec({ id: 7, order_id: 14, hold_until: iso(NOW - DAY) }), // invoiced, hold expired
    rec({ id: 8 }),
  ];
  const orders = [
    order({ id: 10, buyer_username: " amy ", status: "held", created_at: "2026-09-10T00:00:00Z" }),
    order({ id: 11, buyer_username: "bob", status: "held", created_at: "2026-09-11T00:00:00Z" }),
    order({ id: 12, buyer_username: "cal", status: "invoiced", paypal_invoice_id: "INV-C", created_at: "2026-09-12T00:00:00Z" }),
    order({ id: 13, buyer_username: "dee", status: "paid", created_at: "2026-09-13T00:00:00Z" }),
    order({ id: 14, buyer_username: "eve", status: "invoiced", paypal_invoice_id: "INV-E", created_at: "2026-09-09T00:00:00Z" }),
    order({ id: 15, buyer_username: "fay", status: "held", created_at: "2026-09-08T00:00:00Z" }), // no records at all
    order({ id: 16, buyer_username: "gus", status: "cancelled", created_at: "2026-09-14T00:00:00Z" }),
  ];
  const open = openOrders(orders, records, [invoice({ paypal_invoice_id: "INV-E" })], NOW);
  assert.deepEqual(
    open.map((o) => [o.order.id, o.buyer, o.recs.map((r) => r.id), o.expired, o.invoice?.paypal_invoice_id ?? null]),
    [
      [11, "bob", [4], true, null],
      [14, "eve", [7], false, "INV-E"],
      [12, "cal", [], false, null],
      [10, "amy", [1, 2], false, null],
    ],
    "lapsed holds, then invoices oldest first, then running holds; sold members drop off"
  );
  const amy = open[3];
  assert.equal(amy.holdUntil, NOW + 2 * DAY, "latest expiry among members");
  assert.equal(amy.totals.total, 66, "two records: $60 plus $6 shipping");
  assert.equal(open[0].holdUntil, NOW - 1);
});

test("open orders: an invoice goes stale after a day; running holds sort by next to lapse", () => {
  const HOUR = 3600 * 1000;
  const records = [
    rec({ id: 1, order_id: 30 }),
    rec({ id: 2, order_id: 31 }),
    rec({ id: 3, order_id: 32, hold_until: iso(NOW + 40 * HOUR) }),
    rec({ id: 4, order_id: 33, hold_until: iso(NOW + 2 * HOUR) }),
  ];
  const orders = [
    order({ id: 30, status: "invoiced", paypal_invoice_id: "INV-30", created_at: iso(NOW - 23 * HOUR) }),
    order({ id: 31, status: "invoiced", paypal_invoice_id: "INV-31", created_at: iso(NOW - 24 * HOUR) }),
    order({ id: 32, status: "held", created_at: iso(NOW - 8 * HOUR) }),
    order({ id: 33, status: "held", created_at: iso(NOW - 46 * HOUR) }),
  ];
  const open = openOrders(orders, records, [], NOW);
  assert.deepEqual(
    open.map((o) => [o.order.id, o.stale]),
    [
      [31, true],
      [30, false],
      [33, false],
      [32, false],
    ]
  );
});

test("open order totals use negotiated prices and take the order's credit off", () => {
  const records = [
    rec({ id: 1, order_id: 20, price: 40, negotiated_price: 30, hold_until: iso(NOW + DAY) }),
    rec({ id: 2, order_id: 20, price: 20, hold_until: iso(NOW + DAY) }),
  ];
  const [o] = openOrders(
    [order({ id: 20, buyer_username: "amy", status: "held", credit: 10, credit_note: "make-good" })],
    records,
    [],
    NOW
  );
  assert.equal(o.totals.subtotal, 50, "$30 agreed plus $20 listed");
  assert.equal(o.totals.credit, 10);
  assert.equal(o.totals.total, 46, "$50 − $10 credit + $6 shipping");
  assert.match(o.totals.lines[0], /\$30 \(listed \$40\)$/);
  assert.doesNotMatch(o.totals.lines[1], /listed/);
});

test("an invoiced order's equipment shipping is read back off its invoice", () => {
  const records = [
    gear({ id: 1, order_id: 30, price: 400 }),
    rec({ id: 2, order_id: 30, price: 20 }),
  ];
  const orders = [order({ id: 30, status: "invoiced", paypal_invoice_id: "INV-G" })];
  const open = (inv: Parameters<typeof invoice>[0]) =>
    openOrders(orders, records, [invoice({ paypal_invoice_id: "INV-G", ...inv })], NOW)[0];
  // Before PayPal is checked: the saved total, less the order's own ($420 + $6).
  assert.equal(quotedGearShipping(open({ total: 471 })), 45);
  // Once checked, the invoice's shipping wins: $51 less the $6 for the record.
  assert.equal(quotedGearShipping(open({ total: 999, shipping_charged: 51 })), 45);
  // Local pickup, or nothing saved to go on: no quote.
  assert.equal(quotedGearShipping(open({ total: 426, shipping_charged: 6 })), 0);
  assert.equal(quotedGearShipping(open({})), 0);
  // Without equipment, extra shipping on the invoice isn't an equipment quote.
  const [plain] = openOrders(
    orders,
    [rec({ id: 3, order_id: 30, price: 20 })],
    [invoice({ paypal_invoice_id: "INV-G", shipping_charged: 20 })],
    NOW
  );
  assert.equal(quotedGearShipping(plain), 0);
  // A held order has no invoice to read.
  const [held] = openOrders(
    [order({ id: 31, status: "held" })],
    [gear({ id: 4, order_id: 31, hold_until: iso(NOW + DAY) })],
    [],
    NOW
  );
  assert.equal(quotedGearShipping(held), 0);
});

test("a record already on a live invoice can't be invoiced again", () => {
  const orders = new Map<number, Order>([
    [1, order({ id: 1, status: "invoiced", paypal_invoice_id: "INV2-A" })],
    [2, order({ id: 2, status: "held" })],
    [3, order({ id: 3, status: "cancelled", paypal_invoice_id: "INV2-C" })],
  ]);
  assert.equal(liveInvoiceOn([rec({ paypal_invoice_id: "INV2-B" })], orders), "INV2-B");
  assert.equal(liveInvoiceOn([rec({ order_id: 2 }), rec({ order_id: 1 })], orders), "INV2-A");
  // Sold records keep their stamp after payment; a cancelled order is over.
  assert.equal(
    liveInvoiceOn([rec({ sold: true, paypal_invoice_id: "INV2-B" }), rec({ order_id: 3 })], orders),
    null
  );
  assert.equal(liveInvoiceOn([rec({ order_id: 2 })], orders), null);
});

test("recently paid: paid orders by their newest sale, newest first, inside the window", () => {
  const orders = [
    order({ id: 1, status: "paid", buyer_username: " amy " }),
    order({ id: 2, status: "paid" }),
    order({ id: 3, status: "paid" }), // paid long ago
    order({ id: 4, status: "invoiced" }),
    order({ id: 5, status: "paid" }), // no records left on it
  ];
  const records = [
    rec({ id: 1, order_id: 1, sold: true, sold_at: iso(NOW - DAY) }),
    rec({ id: 2, order_id: 1, sold: true, sold_at: iso(NOW - 2 * DAY) }),
    rec({ id: 3, order_id: 2, sold: true, sold_at: iso(NOW - 3600 * 1000) }),
    rec({ id: 4, order_id: 3, sold: true, sold_at: iso(NOW - 10 * DAY) }),
    rec({ id: 5, order_id: 4, sold: false }),
    rec({ id: 6, order_id: 1, sold: false }), // back on the shop: not part of the sale
  ];
  const paid = recentlyPaid(orders, records, NOW);
  assert.deepEqual(paid.map((p) => p.order.id), [2, 1]);
  assert.equal(paid[1].buyer, "amy");
  assert.deepEqual(paid[1].recs.map((r) => r.id), [1, 2]);
  assert.equal(paid[1].paidAt, iso(NOW - DAY));
  assert.deepEqual(recentlyPaid(orders, records, NOW, 30).map((p) => p.order.id), [2, 1, 3]);
});
