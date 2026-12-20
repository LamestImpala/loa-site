// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { DbRecord, Invoice, Order, OrderRequest, ShopMessage } from "../supabase.ts";
import { buildDeals, yourMoveCount, type Deal } from "./deals.ts";
import { openOrders, recentlyPaid } from "./orders.ts";
import { DAY, invoice, iso, order, rec } from "./fixtures.ts";

const NOW = new Date("2026-12-07T12:00:00.000Z").getTime();
const HOUR = 3600 * 1000;

const request = (over: Partial<OrderRequest> = {}): OrderRequest => ({
  id: 1,
  ref_code: "CR-AAAA",
  channel: "email",
  buyer_username: null,
  buyer_name: "Amy Adams",
  buyer_email: "amy@example.com",
  message: null,
  record_ids: [],
  items: [],
  subtotal: 0,
  shipping: 0,
  total: 0,
  status: "new",
  created_at: iso(NOW - HOUR),
  updated_at: iso(NOW - HOUR),
  ...over,
});

let nextMessage = 9000;
const mail = (over: Partial<ShopMessage> = {}): ShopMessage => ({
  id: nextMessage++,
  direction: "in",
  resend_email_id: null,
  message_id: "<m@example.com>",
  in_reply_to: null,
  from_email: "amy@example.com",
  from_name: "Amy Adams",
  to_email: "orders@curiouserrecords.com",
  subject: "Re: Got your record request (Ref CR-AAAA)",
  text_body: "Is it the first pressing?",
  html_body: null,
  ref_code: null,
  request_id: null,
  order_id: null,
  status: "new",
  junk_reason: null,
  received_at: iso(NOW - 30 * 60 * 1000),
  created_at: iso(NOW),
  updated_at: iso(NOW),
  ...over,
});
const reply = (over: Partial<ShopMessage> = {}): ShopMessage =>
  mail({
    direction: "out",
    from_email: "orders@curiouserrecords.com",
    from_name: "Curiouser Records",
    to_email: "amy@example.com",
    status: "archived",
    ...over,
  });

type World = {
  records?: DbRecord[];
  orders?: Order[];
  invoices?: Invoice[];
  requests?: OrderRequest[];
  messages?: ShopMessage[];
  sent?: ShopMessage[];
  said?: Record<string, number>;
  thanked?: Record<string, number>;
};

function deals(w: World): Deal[] {
  const records = w.records ?? [];
  const orders = w.orders ?? [];
  return buildDeals(
    {
      requests: w.requests ?? [],
      open: openOrders(orders, records, w.invoices ?? [], NOW),
      paid: recentlyPaid(orders, records, NOW),
      messages: w.messages ?? [],
      sent: w.sent ?? [],
      byId: new Map(records.map((r) => [r.id, r])),
      orders: new Map(orders.map((o) => [o.id, o])),
      said: w.said,
      thanked: w.thanked,
    },
    NOW
  );
}

// Amy's shop request for record 501, on hold for her in order 71.
const amy = (over: World = {}): World => ({
  records: [rec({ id: 501, order_id: 71, hold_buyer: "Amy Adams", hold_until: iso(NOW + DAY) })],
  orders: [
    order({
      id: 71,
      status: "held",
      request_id: 1,
      buyer_username: "Amy Adams",
      buyer_email: "amy@example.com",
      created_at: iso(NOW - HOUR),
    }),
  ],
  requests: [request({ record_ids: [501] })],
  ...over,
});

test("a new request and its hold are one card, and the move is yours: invoice", () => {
  const [d, ...rest] = deals(amy());
  assert.equal(rest.length, 0);
  assert.equal(d.key, "request-1");
  assert.deepEqual([d.stage, d.move, d.next], ["open", "you", "invoice"]);
  assert.equal(d.open?.order.id, 71);
  assert.deepEqual(
    d.sellable.map((r) => r.id),
    [501]
  );
  assert.equal(d.buyer, "Amy Adams");
  assert.equal(d.email, "amy@example.com");
  assert.equal(d.isNew, true);
  assert.equal(d.holdHoursLeft, 24);
});

test("the buyer's unread mail comes first; once read it's back to the invoice", () => {
  const theirs = mail({ request_id: 1 });
  const [unread] = deals(amy({ messages: [theirs] }));
  assert.deepEqual([unread.move, unread.next, unread.unread], ["you", "reply", 1]);
  assert.equal(unread.latestIn?.id, theirs.id);
  assert.equal(unread.at, theirs.received_at);

  const [read] = deals(amy({ messages: [{ ...theirs, status: "read" }] }));
  assert.deepEqual([read.move, read.next, read.wroteLast], ["you", "invoice", true]);
});

test("mail carrying the ref code joins the request even before it's filed", () => {
  const [d, ...rest] = deals(amy({ messages: [mail({ ref_code: "cr-aaaa" })] }));
  assert.equal(rest.length, 0);
  assert.equal(d.thread.length, 1);
});

test("once you've answered, the sale waits on the buyer, invoice still at hand", () => {
  const theirs = mail({ request_id: 1, status: "replied" });
  const ours = reply({ request_id: 1, received_at: iso(NOW - 10 * 60 * 1000) });
  const [d] = deals(amy({ messages: [theirs], sent: [ours] }));
  assert.deepEqual([d.move, d.next, d.wroteLast], ["buyer", "invoice", false]);
  assert.equal(d.lastOut?.id, ours.id);
});

test("something said in a Reddit chat counts as an answer too", () => {
  const reddit: World = {
    records: [rec({ id: 502, order_id: 72, hold_buyer: "bo", hold_until: iso(NOW + DAY) })],
    orders: [order({ id: 72, status: "held", request_id: 2, buyer_username: "bo" })],
    requests: [
      request({
        id: 2,
        channel: "reddit",
        buyer_username: "bo",
        buyer_name: null,
        buyer_email: null,
        record_ids: [502],
      }),
    ],
  };
  assert.equal(deals(reddit)[0].move, "you");
  const [d] = deals({ ...reddit, said: { "request-2": NOW - 60 * 1000 } });
  assert.deepEqual([d.move, d.next, d.channel, d.email], ["buyer", "invoice", "reddit", null]);
});

const invoiced = (age: number, over: World = {}): World => ({
  records: [
    rec({ id: 501, order_id: 71, hold_buyer: "Amy Adams", hold_until: "9999-12-31T00:00:00.000Z", paypal_invoice_id: "INV-A" }),
  ],
  orders: [
    order({
      id: 71,
      status: "invoiced",
      paypal_invoice_id: "INV-A",
      request_id: 1,
      buyer_username: "Amy Adams",
      buyer_email: "amy@example.com",
      created_at: iso(NOW - age - HOUR),
    }),
  ],
  invoices: [invoice({ paypal_invoice_id: "INV-A", created_at: iso(NOW - age) })],
  requests: [request({ status: "loaded", record_ids: [501], created_at: iso(NOW - age - 2 * HOUR) })],
  ...over,
});

test("a fresh invoice waits on the buyer; a day of silence makes it yours again", () => {
  const [fresh] = deals(invoiced(HOUR));
  assert.deepEqual([fresh.stage, fresh.move, fresh.next, fresh.stale], ["invoiced", "buyer", "none", false]);
  assert.equal(fresh.holdHoursLeft, null);

  const [old] = deals(invoiced(2 * DAY));
  assert.deepEqual([old.move, old.next, old.stale], ["you", "remind", true]);
});

test("an invoice PayPal never sent is yours to send, never the buyer's to pay", () => {
  const draft = (age: number, over: World = {}) =>
    invoiced(age, {
      invoices: [invoice({ paypal_invoice_id: "INV-A", status: "DRAFT", created_at: iso(NOW - age) })],
      ...over,
    });
  // Fresh: a sent invoice would wait on the buyer; a draft is your move.
  const [fresh] = deals(draft(HOUR));
  assert.deepEqual(
    [fresh.stage, fresh.unsent, fresh.move, fresh.next],
    ["invoiced", true, "you", "send"]
  );
  // The records stay on the card and held: the order is still invoiced.
  assert.deepEqual(fresh.sellable.map((r) => r.id), [501]);
  assert.equal(fresh.open?.order.status, "invoiced");
  // Old: never a reminder about an invoice the buyer was not sent.
  const [old] = deals(draft(2 * DAY));
  assert.deepEqual([old.move, old.next], ["you", "send"]);
  // The buyer's unread mail still comes first, and the card still knows.
  const [wrote] = deals(draft(HOUR, { messages: [mail({ request_id: 1 })] }));
  assert.deepEqual([wrote.next, wrote.unsent], ["reply", true]);
  // A sent invoice, and one whose row or status is missing, are not drafts.
  assert.equal(deals(invoiced(HOUR))[0].unsent, false);
  assert.equal(deals(invoiced(HOUR, { invoices: [] }))[0].unsent, false);
  const [bare] = deals(
    invoiced(HOUR, {
      invoices: [invoice({ paypal_invoice_id: "INV-A", status: null, created_at: iso(NOW - HOUR) })],
    })
  );
  assert.deepEqual([bare.unsent, bare.next], [false, "none"]);
});

test("an unsent invoice on an order with no request is yours to send too, and sorts above invoicing", () => {
  const all = deals({
    records: [
      rec({ id: 501, order_id: 71, hold_buyer: "Amy Adams", hold_until: iso(NOW + DAY) }),
      rec({ id: 503, order_id: 73, hold_buyer: "dee", hold_until: "9999-12-31T00:00:00.000Z", paypal_invoice_id: "INV-D" }),
    ],
    orders: [
      order({ id: 71, status: "held", request_id: 1, buyer_username: "Amy Adams", buyer_email: "amy@example.com", created_at: iso(NOW - HOUR) }),
      order({ id: 73, status: "invoiced", paypal_invoice_id: "INV-D", buyer_username: "dee", created_at: iso(NOW - HOUR) }),
    ],
    invoices: [invoice({ paypal_invoice_id: "INV-D", status: "DRAFT", created_at: iso(NOW - HOUR) })],
    requests: [request({ record_ids: [501] })],
  });
  assert.deepEqual(
    all.map((d) => [d.key, d.move, d.next, d.unsent]),
    [
      ["order-73", "you", "send", true],
      ["request-1", "you", "invoice", false],
    ]
  );
  assert.equal(yourMoveCount(all), 2);
});

test("a reminder restarts the clock, by email or pasted into a chat", () => {
  const nudge = reply({ request_id: 1, received_at: iso(NOW - HOUR) });
  const [emailed] = deals(invoiced(2 * DAY, { sent: [nudge] }));
  assert.deepEqual([emailed.move, emailed.next], ["buyer", "none"]);

  const [pasted] = deals(invoiced(2 * DAY, { said: { "request-1": NOW - HOUR } }));
  assert.deepEqual([pasted.move, pasted.next], ["buyer", "none"]);

  const [again] = deals(invoiced(3 * DAY, { said: { "request-1": NOW - 2 * DAY } }));
  assert.deepEqual([again.move, again.next], ["you", "remind"]);
});

test("a buyer writing about their invoice still comes first", () => {
  const [d] = deals(invoiced(HOUR, { messages: [mail({ request_id: 1 })] }));
  assert.deepEqual([d.stage, d.move, d.next], ["invoiced", "you", "reply"]);
});

const lapsed = (over: World = {}): World =>
  amy({
    records: [rec({ id: 501, order_id: 71, hold_buyer: "Amy Adams", hold_until: iso(NOW - HOUR) })],
    requests: [request({ status: "loaded", record_ids: [501], created_at: iso(NOW - 3 * DAY) })],
    ...over,
  });

test("a hold that ran out is invoiced anyway when nobody else is waiting", () => {
  const [d] = deals(lapsed());
  assert.deepEqual([d.lapsed, d.move, d.next], [true, "you", "invoice"]);
  assert.equal(d.nextInLine, null);
  assert.equal(d.holdHoursLeft, null);
});

test("a hold that ran out after you wrote and heard nothing is closed", () => {
  const [d] = deals(lapsed({ sent: [reply({ request_id: 1, received_at: iso(NOW - 2 * DAY) })] }));
  assert.deepEqual([d.move, d.next], ["you", "close"]);
});

test("a hold that ran out goes to the next buyer in line, first come first served", () => {
  const bo = request({
    id: 2,
    ref_code: "CR-BBBB",
    buyer_name: "Bo",
    buyer_email: "bo@example.com",
    record_ids: [501],
    created_at: iso(NOW - 2 * DAY),
  });
  const cy = request({
    id: 3,
    ref_code: "CR-CCCC",
    buyer_name: "Cy",
    buyer_email: "cy@example.com",
    record_ids: [501],
    created_at: iso(NOW - DAY),
  });
  const world = lapsed();
  const all = deals({ ...world, requests: [...(world.requests ?? []), cy, bo] });
  const first = all.find((d) => d.key === "request-1");
  assert.deepEqual([first?.move, first?.next], ["you", "offer"]);
  assert.equal(first?.nextInLine?.id, 2);
  // The record is still on the first buyer's order, so the others stay in
  // line: one card asks for the decision, not three.
  for (const key of ["request-2", "request-3"]) {
    const waiting = all.find((d) => d.key === key);
    assert.deepEqual([waiting?.move, waiting?.next], ["buyer", "none"]);
    assert.deepEqual(waiting?.standing?.waiting, [501]);
    assert.equal(waiting?.sellable.length, 0);
  }
  assert.equal(yourMoveCount(all), 1);
});

test("a record whose lapsed hold was cleared away is free for the next request", () => {
  const bo = request({
    id: 2,
    ref_code: "CR-BBBB",
    buyer_name: "Bo",
    buyer_email: "bo@example.com",
    record_ids: [501],
  });
  // Released: no order, no hold. Nothing stands between Bo and an invoice.
  const [d] = deals({ records: [rec({ id: 501 })], requests: [bo] });
  assert.deepEqual([d.move, d.next], ["you", "invoice"]);
  assert.deepEqual(d.standing?.free, [501]);
});

test("asking for a record another buyer has: next in line, nothing to do", () => {
  const bo = request({
    id: 2,
    ref_code: "CR-BBBB",
    buyer_name: "Bo",
    buyer_email: "bo@example.com",
    record_ids: [501],
  });
  const world = amy();
  const all = deals({ ...world, requests: [...(world.requests ?? []), bo] });
  const theirs = all.find((d) => d.key === "request-2");
  assert.deepEqual([theirs?.move, theirs?.next], ["buyer", "none"]);
  assert.equal(theirs?.sellable.length, 0);
  assert.deepEqual(theirs?.standing?.waiting, [501]);
  assert.equal(theirs?.open, null);
  assert.equal(yourMoveCount(all), 1);
});

test("a request whose records all sold elsewhere is only good for closing", () => {
  const [d] = deals({
    records: [rec({ id: 501, sold: true, sold_at: iso(NOW - 10 * DAY) })],
    requests: [request({ record_ids: [501] })],
  });
  assert.deepEqual([d.move, d.next], ["you", "close"]);
});

test("each order belongs to one request, the one it was placed for first", () => {
  const second = request({ id: 2, ref_code: "CR-BBBB", record_ids: [502] });
  const all = deals({
    records: [
      rec({ id: 501, order_id: 71, hold_buyer: "Amy Adams", hold_until: iso(NOW + DAY) }),
      rec({ id: 502, order_id: 72, hold_buyer: "Amy Adams", hold_until: iso(NOW + DAY) }),
    ],
    orders: [
      order({ id: 71, status: "held", request_id: 1, buyer_username: "Amy Adams", buyer_email: "amy@example.com" }),
      order({ id: 72, status: "held", request_id: 2, buyer_username: "Amy Adams", buyer_email: "amy@example.com" }),
    ],
    requests: [request({ record_ids: [501] }), second],
  });
  assert.equal(all.length, 2);
  assert.equal(all.find((d) => d.key === "request-1")?.open?.order.id, 71);
  assert.equal(all.find((d) => d.key === "request-2")?.open?.order.id, 72);
});

test("a hold placed by hand waits on the buyer; run out, it's closed", () => {
  const world = (until: number): World => ({
    records: [rec({ id: 503, order_id: 73, hold_buyer: "dee", hold_until: iso(until) })],
    orders: [order({ id: 73, status: "held", buyer_username: "dee" })],
  });
  const [running] = deals(world(NOW + DAY));
  assert.equal(running.key, "order-73");
  assert.deepEqual([running.move, running.next, running.channel], ["buyer", "invoice", "reddit"]);
  const [out] = deals(world(NOW - HOUR));
  assert.deepEqual([out.move, out.next, out.lapsed], ["you", "close", true]);
});

test("mail from an order's buyer joins the order's card instead of making its own", () => {
  const all = deals({
    records: [rec({ id: 503, order_id: 73, hold_buyer: "Dee", hold_until: iso(NOW + DAY) })],
    orders: [order({ id: 73, status: "held", buyer_username: "Dee", buyer_email: "Dee@Example.com" })],
    messages: [mail({ from_email: "dee@example.com", from_name: "Dee" })],
  });
  assert.equal(all.length, 1);
  assert.deepEqual([all[0].key, all[0].next, all[0].channel], ["order-73", "reply", "email"]);
  assert.equal(all[0].thread.length, 1);
});

test("a reminder emailed about an order with no thread still restarts its clock", () => {
  const world: World = {
    records: [rec({ id: 503, order_id: 73, paypal_invoice_id: "INV-D" })],
    orders: [
      order({
        id: 73,
        status: "invoiced",
        paypal_invoice_id: "INV-D",
        buyer_username: "Dee",
        buyer_email: "dee@example.com",
        created_at: iso(NOW - 3 * DAY),
      }),
    ],
    invoices: [invoice({ paypal_invoice_id: "INV-D", created_at: iso(NOW - 3 * DAY) })],
  };
  assert.equal(deals(world)[0].next, "remind");
  const nudged = deals({
    ...world,
    sent: [reply({ to_email: "dee@example.com", received_at: iso(NOW - HOUR) })],
  });
  assert.deepEqual([nudged[0].move, nudged[0].next], ["buyer", "none"]);
});

test("mail that belongs to no sale is a card of its own until it's read", () => {
  const stray = mail({ from_email: "eve@example.com", from_name: "Eve" });
  const [d] = deals({ messages: [stray] });
  assert.deepEqual([d.key, d.move, d.next], ["mail-eve@example.com", "you", "reply"]);
  assert.equal(d.buyer, "Eve");
  const [seen] = deals({ messages: [{ ...stray, status: "read" }] });
  assert.deepEqual([seen.move, seen.next], ["buyer", "none"]);
});

const paidWorld = (email: string | null, over: World = {}): World => ({
  records: [rec({ id: 504, order_id: 74, sold: true, sold_at: iso(NOW - HOUR), sold_price: 30 })],
  orders: [order({ id: 74, status: "paid", buyer_username: email ? "Fay" : "fay", buyer_email: email })],
  ...over,
});

test("a paid email order asks for its thank-you only until one has gone out", () => {
  const [owed] = deals(paidWorld("fay@example.com"));
  assert.deepEqual([owed.key, owed.stage, owed.move, owed.next], ["paid-74", "paid", "paid", "thank"]);
  const note = reply({ to_email: "fay@example.com", order_id: 74 });
  const [done] = deals(paidWorld("fay@example.com", { sent: [note] }));
  assert.deepEqual([done.next, done.thanked], ["none", true]);
  assert.equal(done.lastOut?.id, note.id);
});

test("a paid Reddit order is thanked once its DM has been copied", () => {
  const [owed] = deals(paidWorld(null));
  assert.deepEqual([owed.next, owed.channel], ["thank", "reddit"]);
  const [done] = deals(paidWorld(null, { thanked: { "74": NOW } }));
  assert.equal(done.next, "none");
});

test("paid orders drop off after a few days and never count as your move", () => {
  const old = deals({
    records: [rec({ id: 504, order_id: 74, sold: true, sold_at: iso(NOW - 10 * DAY) })],
    orders: [order({ id: 74, status: "paid" })],
  });
  assert.equal(old.length, 0);
  assert.equal(yourMoveCount(deals(paidWorld(null))), 0);
});

test("cards sort by whose move it is, and yours by what a buyer is waiting on", () => {
  const all = deals({
    records: [
      rec({ id: 501, order_id: 71, hold_buyer: "Amy Adams", hold_until: iso(NOW + DAY) }),
      rec({ id: 503, order_id: 73, paypal_invoice_id: "INV-D" }),
      rec({ id: 504, order_id: 74, sold: true, sold_at: iso(NOW - HOUR) }),
      rec({ id: 505, order_id: 75, paypal_invoice_id: "INV-E" }),
    ],
    orders: [
      order({ id: 71, status: "held", request_id: 1, buyer_username: "Amy Adams", buyer_email: "amy@example.com" }),
      order({ id: 73, status: "invoiced", paypal_invoice_id: "INV-D", buyer_username: "dee", created_at: iso(NOW - 3 * DAY) }),
      order({ id: 74, status: "paid", buyer_username: "fay" }),
      order({ id: 75, status: "invoiced", paypal_invoice_id: "INV-E", buyer_username: "gus", created_at: iso(NOW - HOUR) }),
    ],
    invoices: [
      invoice({ paypal_invoice_id: "INV-D", created_at: iso(NOW - 3 * DAY) }),
      invoice({ paypal_invoice_id: "INV-E", created_at: iso(NOW - HOUR) }),
    ],
    requests: [request({ record_ids: [501] })],
    messages: [mail({ from_email: "eve@example.com", from_name: "Eve" })],
  });
  assert.deepEqual(
    all.map((d) => [d.key, d.move, d.next]),
    [
      ["mail-eve@example.com", "you", "reply"],
      ["request-1", "you", "invoice"],
      ["order-73", "you", "remind"],
      ["order-75", "buyer", "none"],
      ["paid-74", "paid", "thank"],
    ]
  );
  assert.equal(yourMoveCount(all), 3);
});
