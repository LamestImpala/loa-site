// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { OrderRequest } from "../supabase.ts";
import {
  ordersCount,
  sellCount,
  shipCount,
  shipHref,
  shipSteps,
  catalogCount,
  stockCount,
  worklist,
} from "./worklist.ts";
import { DAY, invoice, iso, order, poster, rec, shipment } from "./fixtures.ts";

const NOW = new Date("2026-09-20T12:00:00.000Z").getTime();

const request = (over: Partial<OrderRequest> = {}): OrderRequest => ({
  id: 1,
  ref_code: "CR-0001",
  channel: "reddit",
  buyer_username: "amy",
  buyer_name: null,
  buyer_email: null,
  message: null,
  record_ids: [],
  items: [],
  subtotal: 0,
  shipping: 0,
  total: 0,
  status: "new",
  created_at: iso(NOW),
  updated_at: iso(NOW),
  ...over,
});

const empty = { records: [], shipments: [], invoices: [], orders: [], orderRequests: [] };

test("nothing to do is all zeros", () => {
  const w = worklist(empty, NOW);
  assert.deepEqual(w, {
    yourMove: 0,
    theirMove: 0,
    pendingReviews: 0,
    toPull: 0,
    toPack: 0,
    needLabels: 0,
    toSend: 0,
    toPush: 0,
    toSync: 0,
    toFinish: 0,
    toUnlist: 0,
    priceApprovals: 0,
    draftsToPublish: 0,
  });
  assert.equal(sellCount(w), 0);
  assert.equal(ordersCount(w), 0);
  assert.equal(shipCount(w), 0);
  assert.equal(stockCount(w), 0);
});

test("manual tracking PayPal hasn't heard about counts as a push", () => {
  const w = worklist(
    {
      ...empty,
      orders: [order({ id: 1, status: "paid", paypal_invoice_id: "INV-1" })],
      invoices: [invoice({ paypal_invoice_id: "INV-1", paypal_fee: 1 })],
      records: [rec({ id: 1, sold: true, order_id: 1 })],
      shipments: [
        shipment({
          order_id: 1,
          record_ids: [1],
          tracking_code: "9400",
          status: "shipped",
          mode: "manual",
          paypal_invoice_id: "INV-1",
          sent_at: iso(NOW),
        }),
      ],
    },
    NOW
  );
  assert.equal(w.toPush, 1);
  assert.equal(ordersCount(w), 1);
});

test("a request is the seller's move until it is invoiced, seen or not", () => {
  const records = [rec({ id: 501 }), rec({ id: 502 }), rec({ id: 503, order_id: 9 })];
  const w = worklist(
    {
      ...empty,
      records,
      orders: [
        order({ id: 9, status: "invoiced", paypal_invoice_id: "INV-9", request_id: 3, buyer_username: "cy", created_at: iso(NOW - 3600 * 1000) }),
      ],
      orderRequests: [
        request({ id: 1, record_ids: [501] }),
        request({ id: 2, status: "loaded", buyer_username: "bo", record_ids: [502] }),
        request({ id: 3, status: "loaded", buyer_username: "cy", record_ids: [503] }),
      ],
    },
    NOW
  );
  assert.equal(w.yourMove, 2);
  assert.equal(w.theirMove, 1);
  assert.equal(sellCount(w), 2);
});

test("open orders: a lapsed hold and a day-old invoice are the seller's move", () => {
  const orders = [
    order({ id: 1, status: "held" }), // hold still running
    order({ id: 2, status: "held" }), // hold lapsed
    order({ id: 3, status: "invoiced", paypal_invoice_id: "INV-3", created_at: iso(NOW - 2 * DAY) }),
    order({ id: 4, status: "invoiced", paypal_invoice_id: "INV-4", created_at: iso(NOW - 3600 * 1000) }),
  ];
  const records = [
    rec({ order_id: 1, hold_buyer: "a", hold_until: iso(NOW + DAY) }),
    rec({ order_id: 2, hold_buyer: "b", hold_until: iso(NOW - DAY) }),
    rec({ order_id: 3 }),
    rec({ order_id: 4 }),
  ];
  const w = worklist({ ...empty, orders, records }, NOW);
  assert.equal(w.yourMove, 2);
  // The two orders just waiting on the buyer aren't the seller's move.
  assert.equal(w.theirMove, 2);
  assert.equal(sellCount(w), 2);
});

test("pull, pack and label counts follow a paid order through the table", () => {
  const orders = [order({ id: 1, status: "paid" })];
  const records = [
    rec({ id: 1, sold: true, order_id: 1 }),
    rec({ id: 2, sold: true, order_id: 1, picked_at: iso(NOW) }),
    rec({ id: 3, sold: true, order_id: 1, picked_at: iso(NOW) }),
  ];
  const loose = worklist({ ...empty, orders, records }, NOW);
  assert.equal(loose.toPull, 1);
  assert.equal(loose.toPack, 3);
  assert.equal(loose.needLabels, 0);

  const sealed = worklist(
    {
      ...empty,
      orders,
      records,
      shipments: [
        shipment({ order_id: 1, record_ids: [2, 3], status: "draft", packed_at: iso(NOW) }),
      ],
    },
    NOW
  );
  assert.equal(sealed.toPull, 1);
  assert.equal(sealed.toPack, 1);
  assert.equal(sealed.needLabels, 1);

  const shipped = worklist(
    {
      ...empty,
      orders,
      records,
      shipments: [
        shipment({ order_id: 1, record_ids: [1, 2, 3], status: "shipped", tracking_code: "9400" }),
      ],
    },
    NOW
  );
  assert.equal(shipped.toPull, 0);
  assert.equal(shipped.toPack, 0);
  assert.equal(shipped.needLabels, 0);
  assert.equal(shipped.toSend, 1, "labeled but still in the house");

  const sent = worklist(
    {
      ...empty,
      orders,
      records,
      shipments: [
        shipment({
          order_id: 1,
          record_ids: [1, 2, 3],
          status: "shipped",
          tracking_code: "9400",
          sent_at: "2026-09-13T10:00:00Z",
        }),
      ],
    },
    NOW
  );
  assert.equal(sent.toSend, 0);
});

test("a refunded order's labeled boxes aren't waiting to be dropped off", () => {
  const w = worklist(
    {
      ...empty,
      orders: [order({ id: 1, status: "refunded" })],
      shipments: [shipment({ order_id: 1, status: "shipped", tracking_code: "9400" })],
    },
    NOW
  );
  assert.equal(w.toSend, 0);
});

test("a paid invoiced order asks for a sync until its fee is recorded", () => {
  const orders = [order({ id: 1, status: "paid", paypal_invoice_id: "INV-1" })];
  const records = [rec({ id: 1, sold: true, order_id: 1 })];
  assert.equal(worklist({ ...empty, orders, records }, NOW).toSync, 1);
  assert.equal(
    worklist({ ...empty, orders, records, invoices: [invoice()] }, NOW).toSync,
    1
  );
  assert.equal(
    worklist(
      { ...empty, orders, records, invoices: [invoice({ paypal_fee: 1.84 })] },
      NOW
    ).toSync,
    0
  );
});

test("orders without an invoice, and long-fulfilled ones, never ask for a sync", () => {
  const noInvoice = worklist(
    {
      ...empty,
      orders: [order({ id: 1, status: "paid" })],
      records: [rec({ id: 1, sold: true, order_id: 1 })],
    },
    NOW
  );
  assert.equal(noInvoice.toSync, 0);

  const old = worklist(
    {
      ...empty,
      orders: [order({ id: 2, status: "paid", paypal_invoice_id: "INV-2" })],
      records: [rec({ id: 2, sold: true, order_id: 2 })],
      shipments: [
        shipment({
          order_id: 2,
          record_ids: [2],
          status: "shipped",
          tracking_code: "9400",
          updated_at: iso(NOW - 30 * DAY),
        }),
      ],
    },
    NOW
  );
  assert.equal(old.toSync, 0);
});

test("a refunded order stops asking for anything", () => {
  const orders = [order({ id: 1, status: "refunded", paypal_invoice_id: "INV-1" })];
  const records = [rec({ id: 1, sold: true, order_id: 1 })]; // shipped before the refund
  const w = worklist({ ...empty, orders, records }, NOW);
  assert.deepEqual([w.toSync, w.toPull, w.toPack], [0, 0, 0]);
});

test("shipped records still on Discogs are counted once their order is fully tracked", () => {
  const orders = [order({ id: 1, status: "paid" })];
  const records = [rec({ id: 1, sold: true, order_id: 1, discogs_release_id: 10 })];
  const box = shipment({ order_id: 1, record_ids: [1] });
  assert.equal(worklist({ ...empty, orders, records, shipments: [box] }, NOW).toUnlist, 0);
  assert.equal(
    worklist({ ...empty, orders, records, shipments: [{ ...box, tracking_code: "9400" }] }, NOW).toUnlist,
    1
  );
});

test("pending reviews are counted for the Reviews badge, not Sell; published and hidden aren't", () => {
  const reviews = [{ status: "pending" as const }, { status: "published" as const }, { status: "hidden" as const }];
  const w = worklist({ ...empty, reviews }, NOW);
  assert.equal(w.pendingReviews, 1);
  assert.equal(sellCount(w), 0);
});

test("pending price changes count toward Stock, and stay off the sell and ship badges", () => {
  const w = worklist({ ...empty, pendingPrices: [{}, {}, {}] }, NOW);
  assert.equal(w.priceApprovals, 3);
  assert.equal(stockCount(w), 3);
  assert.equal(sellCount(w), 0);
  assert.equal(shipCount(w), 0);
});

test("drafts count toward Stock once they need the seller, not while the price run has them", () => {
  const added = iso(NOW - 2 * 3600 * 1000);
  const draft = { listed: false, draft: true, created_at: added };
  const records = [
    rec({ ...draft, price: 0, discogs_release_id: 123 }), // the next run prices and publishes it
    rec({ ...draft, price: 25, discogs_release_id: 123 }), // priced by hand: needs Publish
    rec({ ...draft, price: 0, discogs_release_id: null }), // nothing for the run to price it from
    rec({ ...draft, price: 0, discogs_release_id: 123, manual_price: true }), // the run skips hand-priced
    rec({ ...draft, price: 0, discogs_release_id: 123, created_at: iso(NOW - 3 * DAY) }), // the run had its chance
    poster({ ...draft, price: 0 }),
    rec({ listed: false, price: 25 }), // hidden on purpose
    rec({ ...draft, listed: true, price: 25 }), // already published
  ];
  const w = worklist({ ...empty, records }, NOW);
  assert.equal(w.draftsToPublish, 5);
  assert.equal(catalogCount(w), 5);
  assert.equal(stockCount(w), 5);
  assert.equal(sellCount(w), 0);
});

test("the Ship badge adds up its steps, and Ship opens the first with work", () => {
  const none = worklist(empty, NOW);
  assert.equal(shipHref(none), "/admin/ship/orders", "nothing waiting: the orders");
  const w = { ...none, toPack: 2, needLabels: 1, toSend: 1, toPush: 1, toSync: 1, toFinish: 2 };
  assert.equal(shipCount(w), 8);
  assert.equal(shipHref(w), "/admin/pack");
  assert.equal(shipHref({ ...w, toPull: 3 }), "/admin/pick");
  assert.equal(shipHref({ ...w, toPack: 0 }), "/admin/labels");
  assert.equal(shipHref({ ...w, toPack: 0, needLabels: 0 }), "/admin/ship");
  assert.equal(shipHref({ ...w, toPack: 0, needLabels: 0, toSend: 0 }), "/admin/ship/orders");
});

test("the Ship steps: Pick, Pack, Labels, Drop off in order, then Orders, each with its count", () => {
  const w = {
    ...worklist(empty, NOW),
    toPull: 4,
    toPack: 3,
    needLabels: 2,
    toSend: 1,
    toPush: 1,
    toSync: 1,
    toFinish: 1,
  };
  assert.deepEqual(
    shipSteps(w).map((s) => [s.label, s.href, s.count]),
    [
      ["Pick", "/admin/pick", 4],
      ["Pack", "/admin/pack", 3],
      ["Labels", "/admin/labels", 2],
      ["Drop off", "/admin/ship", 1],
      ["Orders", "/admin/ship/orders", 3],
    ]
  );
});

test("a shipped order waits to be marked done; marked, unmarkable and old ones don't", () => {
  const sent = iso(NOW - DAY);
  const box = (orderId: number, recordId: number, over = {}) =>
    shipment({
      order_id: orderId,
      record_ids: [recordId],
      tracking_code: "9400",
      status: "shipped",
      mode: "paypal",
      sent_at: sent,
      updated_at: sent,
      ...over,
    });
  const w = worklist(
    {
      ...empty,
      orders: [
        order({ id: 1, status: "paid", completed_at: null }), // shipped, not marked
        order({ id: 2, status: "paid", completed_at: iso(NOW) }), // marked done
        order({ id: 3, status: "paid" }), // column not there yet
        order({ id: 4, status: "paid", completed_at: null }), // labeled, still in the house
        order({ id: 5, status: "paid", completed_at: null }), // left a month ago
      ],
      records: [1, 2, 3, 4, 5].map((id) => rec({ id, sold: true, order_id: id })),
      shipments: [
        box(1, 1),
        box(2, 2),
        box(3, 3),
        box(4, 4, { sent_at: null }),
        box(5, 5, { sent_at: iso(NOW - 30 * DAY), updated_at: iso(NOW - 30 * DAY) }),
      ],
    },
    NOW
  );
  assert.equal(w.toFinish, 1);
  assert.equal(w.toSend, 1);
  assert.equal(ordersCount(w), 1);
});
