// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { DbRecord, Invoice, Order, OrderRequest } from "../supabase.ts";
import { buildDeals, type Deal } from "./deals.ts";
import {
  dealTerms,
  dealTotal,
  invoiceBlocker,
  invoiceMessage,
  invoiceRecords,
  offerMessage,
  offeredRecords,
  reminderMessage,
  thanksMessage,
} from "./deal-text.ts";
import { HOLD_HOURS, openOrders, recentlyPaid } from "./orders.ts";
import { DAY, gear, invoice, iso, order, rec } from "./fixtures.ts";

const NOW = new Date("2026-12-07T12:00:00.000Z").getTime();
const HOUR = 3600 * 1000;
const PAY = "https://www.paypal.com/invoice/p/#INV2-ABCD";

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

type World = {
  records?: DbRecord[];
  orders?: Order[];
  invoices?: Invoice[];
  requests?: OrderRequest[];
};

function deals(w: World): Deal[] {
  const records = w.records ?? [];
  const orders = w.orders ?? [];
  return buildDeals(
    {
      requests: w.requests ?? [],
      open: openOrders(orders, records, w.invoices ?? [], NOW),
      paid: recentlyPaid(orders, records, NOW),
      messages: [],
      sent: [],
      byId: new Map(records.map((r) => [r.id, r])),
      orders: new Map(orders.map((o) => [o.id, o])),
    },
    NOW
  );
}

const held = (id: number, orderId: number, buyer: string, over: Partial<DbRecord> = {}) =>
  rec({ id, order_id: orderId, hold_buyer: buyer, hold_until: iso(NOW + DAY), ...over });

// Amy's shop request for one $30 record, held for her.
const amy = (over: World = {}): World => ({
  records: [held(501, 71, "Amy Adams", { artist: "Low", title: "Trust" })],
  orders: [
    order({
      id: 71,
      status: "held",
      request_id: 1,
      buyer_username: "Amy Adams",
      buyer_email: "amy@example.com",
    }),
  ],
  requests: [request({ record_ids: [501] })],
  ...over,
});

// The same sale started from a Reddit chat.
const bo = (over: World = {}): World => ({
  records: [held(502, 72, "bo", { artist: "Low", title: "Trust" })],
  orders: [order({ id: 72, status: "held", request_id: 2, buyer_username: "bo" })],
  requests: [
    request({
      id: 2,
      ref_code: "CR-BBBB",
      channel: "reddit",
      buyer_username: "bo",
      buyer_name: null,
      buyer_email: null,
      record_ids: [502],
    }),
  ],
  ...over,
});

test("a card's terms: each record at its agreed price, sent to the address they gave", () => {
  const [d] = deals(amy({ records: [held(501, 71, "Amy Adams", { negotiated_price: 25 })] }));
  const t = dealTerms(d);
  assert.equal(t.buyer, "Amy Adams");
  assert.equal(t.payEmail, "amy@example.com");
  assert.equal(t.channel, "email");
  assert.equal(t.prices.get(501), 25);
  assert.equal(t.totals.subtotal, 25);
  assert.equal(t.totals.total, t.totals.subtotal + t.totals.shipping);
  assert.equal(dealTotal(d), t.totals.total);
  assert.equal(invoiceBlocker(d), null);
});

test("a credit already on the order carries into the one-click invoice", () => {
  const world = amy();
  world.orders = [{ ...world.orders![0], credit: 5, credit_note: "sleeve split" }];
  const [d] = deals(world);
  const t = dealTerms(d);
  assert.deepEqual([t.credit, t.creditNote], [5, "sleeve split"]);
  assert.equal(t.totals.total, 30 - 5 + t.totals.shipping);
  assert.match(invoiceMessage(d, PAY), /Credit: −\$5 \(sleeve split\)/);
});

test("what stops a one-click invoice is said in plain words", () => {
  const sold = deals({
    records: [rec({ id: 501, sold: true, sold_at: iso(NOW - 10 * DAY) })],
    requests: [request({ record_ids: [501] })],
  });
  assert.equal(invoiceBlocker(sold[0]), "Nothing here is still for sale.");

  const nameless = deals({
    records: [rec({ id: 502 })],
    requests: [
      request({ channel: "reddit", buyer_name: null, buyer_email: null, record_ids: [502] }),
    ],
  });
  assert.match(invoiceBlocker(nameless[0]) ?? "", /gave no name/);

  const world = amy();
  world.orders = [{ ...world.orders![0], credit: 50 }];
  assert.equal(invoiceBlocker(deals(world)[0]), "The credit is more than the subtotal.");

  const table = deals(
    amy({ records: [gear({ id: 501, order_id: 71, hold_buyer: "Amy Adams", hold_until: iso(NOW + DAY) })] })
  );
  assert.match(invoiceBlocker(table[0]) ?? "", /quoted rate/);
});

test("the invoice message: the quote, the pay link, plain punctuation", () => {
  const [d] = deals(amy());
  const email = invoiceMessage(d, PAY);
  assert.match(email, /^Hi Amy! Here's the breakdown/);
  assert.match(email, /Low · Trust/);
  assert.match(email, /PayPal Goods & Services invoice, and I cover the fee\./);
  assert.match(email, /Total: \$\d+/);
  assert.ok(email.endsWith(`you can also pay here:\n${PAY}`));
  assert.doesNotMatch(email, /—|G&S/);
  // PayPal sent it but gave no link back: say where to look.
  assert.match(invoiceMessage(d, null), /PayPal has emailed it to this address/);

  const dm = invoiceMessage(deals(bo())[0], PAY);
  assert.match(dm, /^Hi u\/bo! /);
  assert.ok(dm.endsWith(`Here's your payment link:\n${PAY}`));
  assert.doesNotMatch(dm, /—|G&S/);
});

const invoiced = (world: World, orderId: number, recId: number): World => ({
  ...world,
  records: world.records!.map((r) =>
    r.id === recId ? { ...r, paypal_invoice_id: "INV-A", hold_until: "9999-12-31T00:00:00.000Z" } : r
  ),
  orders: world.orders!.map((o) =>
    o.id === orderId
      ? { ...o, status: "invoiced" as const, paypal_invoice_id: "INV-A", created_at: iso(NOW - 2 * DAY) }
      : o
  ),
  invoices: [
    invoice({
      paypal_invoice_id: "INV-A",
      total: 41,
      recipient_view_url: PAY,
      created_at: iso(NOW - 2 * DAY),
    }),
  ],
  requests: world.requests!.map((r) => ({ ...r, status: "loaded" as const })),
});

test("a reminder names what PayPal is asking for and offers a way out", () => {
  const [d] = deals(invoiced(amy(), 71, 501));
  assert.equal(d.next, "remind");
  assert.equal(dealTotal(d), 41);
  const email = reminderMessage(d);
  assert.match(email, /^Hi Amy!\n\nJust checking in on the invoice for \$41\. It's still set aside/);
  assert.ok(email.includes(`You can pay here:\n${PAY}`));
  assert.match(email, /changed your mind, no problem/);
  assert.ok(email.endsWith("Curiouser Records"));
  assert.doesNotMatch(email, /—/);

  assert.match(reminderMessage(deals(invoiced(bo(), 72, 502))[0]), /^Hi u\/bo!/);
});

test("the message for an existing invoice lists what that invoice covers", () => {
  const on = rec({ id: 601, paypal_invoice_id: "INV-A" });
  const listed = rec({ id: 602 }); // the stamp did not land; the row lists it
  const other = rec({ id: 603 }); // left on the order from before the invoice
  assert.deepEqual(
    invoiceRecords([on, listed, other], "INV-A", [602]).map((r) => r.id),
    [601, 602]
  );
  assert.deepEqual(invoiceRecords([on, other], "INV-A", null).map((r) => r.id), [601]);
  // Nothing describes the invoice: every record on the order counts.
  assert.deepEqual(invoiceRecords([listed, other], "INV-A", []).map((r) => r.id), [602, 603]);
});

test("the next buyer in line is offered only what they asked for", () => {
  const cy = request({
    id: 3,
    ref_code: "CR-CCCC",
    buyer_name: "Cy Twombly",
    buyer_email: "cy@example.com",
    record_ids: [501],
    created_at: iso(NOW - DAY),
  });
  const world: World = {
    records: [
      rec({ id: 501, order_id: 71, hold_buyer: "Amy Adams", hold_until: iso(NOW - HOUR), artist: "Low", title: "Trust" }),
      rec({ id: 503, order_id: 71, hold_buyer: "Amy Adams", hold_until: iso(NOW - HOUR), artist: "Low", title: "Ones and Sixes" }),
    ],
    orders: amy().orders,
    requests: [
      request({ status: "loaded", record_ids: [501, 503], created_at: iso(NOW - 3 * DAY) }),
      cy,
    ],
  };
  const d = deals(world).find((x) => x.key === "request-1")!;
  assert.equal(d.next, "offer");
  assert.equal(d.nextInLine?.id, 3);
  assert.deepEqual(
    offeredRecords(d, cy).map((r) => r.id),
    [501]
  );
  const text = offerMessage(d, cy);
  assert.match(text, /^Hi Cy!\n\nGood news: Low · Trust has come free, and you were next in line\./);
  assert.ok(text.includes(`on hold for you for ${HOLD_HOURS} hours`));
  assert.match(text, /Reply to this email if you still want it/);
  assert.doesNotMatch(text, /—|Ones and Sixes/);
});

test("the thank-you: an email for shop buyers, a short note to paste for Reddit", () => {
  const paid = (email: string | null, buyer: string): World => ({
    records: [
      rec({ id: 504, order_id: 74, sold: true, sold_at: iso(NOW - HOUR), artist: "Low", title: "Trust" }),
      rec({ id: 505, order_id: 74, sold: true, sold_at: iso(NOW - HOUR), artist: "Low", title: "Hey What" }),
    ],
    orders: [order({ id: 74, status: "paid", buyer_username: buyer, buyer_email: email })],
  });
  const email = thanksMessage(deals(paid("fay@example.com", "Fay Wray"))[0]);
  assert.match(email, /Got your payment for Low · Trust and Low · Hey What\. Thank you!/);
  assert.match(email, /PayPal will email you the tracking number/);
  assert.ok(email.endsWith("Curiouser Records"));
  assert.doesNotMatch(email, /—/);

  const dm = thanksMessage(deals(paid(null, "fay"))[0], "Thursday, Dec 10");
  assert.match(dm, /^Hi u\/fay!\n\nGot your payment for Low · Trust and Low · Hey What\. Thank you! It'll ship Thursday, Dec 10,/);
  assert.doesNotMatch(dm, /—/);
});
