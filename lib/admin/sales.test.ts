// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { OrderRequest } from "../supabase.ts";
import {
  finishedRequests,
  offerText,
  paidDmText,
  parseMoney,
  partlySoldRequests,
  quoteTotals,
  reminderText,
  requestProgress,
  saleItem,
  salePrice,
  saleReplyText,
  soldPatch,
  unsellPlan,
} from "./sales.ts";
import { DAY, gear, iso, order, rec, shipment } from "./fixtures.ts";

const NOW = Date.parse("2026-09-13T12:00:00Z");
const at = new Date(NOW);

test("sold patch: desk buyer beats the hold's buyer beats the row's, holds always clear", () => {
  const held = rec({ price: 45, hold_buyer: "holder", hold_until: iso(NOW + DAY), buyer_username: " old " });
  assert.deepEqual(soldPatch(held, "desk", at), {
    sold: true,
    sold_at: at.toISOString(),
    sold_price: 45,
    negotiated_price: null,
    buyer_username: "desk",
    hold_buyer: null,
    hold_until: null,
    picked_at: null,
  });
  assert.equal(soldPatch(held, "", at).buyer_username, "holder");
  assert.equal(soldPatch(rec({ buyer_username: " old " }), "", at).buyer_username, "old");
  assert.equal(soldPatch(rec(), "", at).buyer_username, "");
  assert.equal(soldPatch(rec({ price: "12.5" as unknown as number }), "", at).sold_price, 12.5);
});

test("sold price: the desk's price beats the negotiated price beats the listed price", () => {
  const dealt = rec({ price: 40, negotiated_price: 32 });
  assert.equal(soldPatch(dealt, "", at).sold_price, 32, "a held order's deal lands");
  assert.equal(soldPatch(dealt, "", at, 30).sold_price, 30, "the desk overrides it");
  assert.equal(soldPatch(dealt, "", at, null).sold_price, 32, "null is no override");
  assert.equal(soldPatch(dealt, "", at).negotiated_price, null, "the deal is spent on sale");
  assert.equal(salePrice(rec({ price: 40 })), 40);
  assert.equal(salePrice(rec({ price: 40, negotiated_price: "35" as unknown as number })), 35);
  assert.deepEqual(saleItem(rec({ artist: "A", title: "T", media: "M", sleeve: "S", price: 40 }), 33), {
    kind: "record",
    condition: null,
    details: {},
    artist: "A",
    title: "T",
    media: "M",
    sleeve: "S",
    price: 33,
    listedPrice: 40,
  });
});

test("parseMoney: blank is none, junk is invalid, amounts round to cents", () => {
  assert.equal(parseMoney(""), null);
  assert.equal(parseMoney("   "), null);
  assert.equal(parseMoney("abc"), undefined);
  assert.equal(parseMoney("-5"), undefined);
  assert.equal(parseMoney("0"), 0);
  assert.equal(parseMoney(" $12.345 "), 12.35);
  assert.equal(parseMoney("40"), 40);
});

const request = (id: number, status: OrderRequest["status"], record_ids: number[]): OrderRequest => ({
  id,
  ref_code: `CR-${id}`,
  channel: "reddit",
  buyer_username: "b",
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

test("an open request finishes once this sale sells its last record", () => {
  const byId = new Map([
    [1, rec({ id: 1 })],
    [2, rec({ id: 2, sold: true })],
    [3, rec({ id: 3 })],
  ]);
  const requests = [
    request(1, "loaded", [1, 2]),
    request(2, "loaded", [1, 3]),
    request(3, "new", [1]), // never loaded, still closes
    request(4, "loaded", [4]), // record not loaded at all
    request(5, "new", [2]), // already sold before — this sale didn't touch it
    request(6, "dismissed", [1]),
  ];
  const done = finishedRequests(requests, new Set([1]), byId);
  assert.deepEqual(done.map((r) => r.id), [1, 3]);
});

test("a sale that leaves a request half-sold names it, so it can be closed by hand", () => {
  const byId = new Map([
    [1, rec({ id: 1 })],
    [2, rec({ id: 2, sold: true })],
    [3, rec({ id: 3 })],
  ]);
  const requests = [
    request(1, "loaded", [1, 2]), // finished by this sale
    request(2, "loaded", [1, 3]), // 3 is still for sale
    request(3, "new", [1, 9]), // 9 is gone from the system
    request(4, "loaded", [3]), // untouched
    request(5, "dismissed", [1, 3]),
  ];
  const partly = partlySoldRequests(requests, new Set([1]), byId);
  assert.deepEqual(partly.map((r) => r.id), [2, 3]);
  assert.deepEqual(requestProgress(requests[0], byId), { sold: 1, total: 2 });
  assert.deepEqual(requestProgress(requests[2], byId), { sold: 0, total: 2 });
});

test("un-selling pulls records out of parcels and cancels an order left empty", () => {
  const a = rec({ id: 1, sold: true, order_id: 10 });
  const b = rec({ id: 2, sold: true, order_id: 10 });
  const c = rec({ id: 3, sold: true, order_id: 11, discogs_removed: true });
  const d = rec({ id: 4, order_id: 12 });
  const records = [a, b, c, d];
  const shipments = [
    shipment({ id: 100, record_ids: [1, 2] }),
    shipment({ id: 101, record_ids: [3] }), // untracked, left empty: deleted
    shipment({ id: 102, record_ids: [3], tracking_code: "9400" }), // kept as history
    shipment({ id: 103, record_ids: [3], status: "refunded" }), // left alone
  ];
  const orders = [
    order({ id: 10, status: "paid" }),
    order({ id: 11, status: "paid" }),
    order({ id: 12, status: "invoiced" }),
  ];
  const plan = unsellPlan([a, c, d], records, shipments, orders);
  assert.deepEqual(plan.parcels, [
    { id: 100, record_ids: [2], remove: false },
    { id: 101, record_ids: [], remove: true },
    { id: 102, record_ids: [], remove: false },
  ]);
  // 10 still has record 2; 12 is invoiced — its invoice gets cancelled first.
  assert.deepEqual(plan.cancelOrderIds, [11]);
  assert.deepEqual(plan.offDiscogs.map((r) => r.id), [3]);
});

test("sale reply: reddit buyers are asked for a PayPal email, email buyers get the invoice at theirs", () => {
  const base = { lines: ["1. A — B — $30"], subtotal: 30, credit: 0, shipping: 6, total: 36 };
  const reddit = saleReplyText({ ...base, buyer: "u/amy" });
  assert.match(reddit, /^Hi u\/amy! /);
  assert.match(reddit, /Reply with your PayPal email/);
  const email = saleReplyText({ ...base, buyer: "Jane", email: "jane@example.com", credit: 5, creditNote: "sleeve split" });
  assert.match(email, /^Hi Jane! /);
  assert.match(email, /Credit: −\$5 \(sleeve split\)/);
  assert.match(email, /send it to this email address/);
  assert.match(saleReplyText({ ...base, buyer: "" }), /^Hi! /);
});

test("sale reply: once the invoice is out, the reply carries its payment link", () => {
  const base = { lines: ["1. A — B — $30"], subtotal: 30, credit: 0, shipping: 6, total: 36 };
  const payUrl = "https://www.paypal.com/invoice/p/#INV2-ABCD";
  const reddit = saleReplyText({ ...base, buyer: "amy", payUrl });
  assert.ok(reddit.endsWith(`Here's your payment link:\n${payUrl}`));
  assert.doesNotMatch(reddit, /Reply with your PayPal email/);
  const email = saleReplyText({ ...base, buyer: "Jane", email: "jane@example.com", payUrl });
  assert.match(email, /PayPal has emailed it to this address/);
  assert.ok(email.endsWith(payUrl));
  // No link yet (or a blank one): the reply still asks how to send it.
  assert.match(saleReplyText({ ...base, buyer: "amy", payUrl: " " }), /Reply with your PayPal email/);
});

test("sale reply: an invoice that was not sent never claims PayPal emailed it", () => {
  const base = { lines: ["1. A — B — $30"], subtotal: 30, credit: 0, shipping: 6, total: 36 };
  // Sent, but no link came back: PayPal's own email is how they pay.
  const sent = saleReplyText({ ...base, buyer: "Jane", email: "jane@example.com", invoiced: true });
  assert.match(sent, /PayPal has emailed it to this address/);
  // A draft is not out: the text for it makes no such claim and holds no link.
  for (const email of ["jane@example.com", null]) {
    const draft = saleReplyText({ ...base, buyer: "Jane", email, invoiced: false, payUrl: null });
    assert.doesNotMatch(draft, /has emailed it|Here's your payment link|pay here|https?:/);
  }
});

test("sale reply: what the buyer reads has no long dashes and spells out Goods & Services", () => {
  const text = saleReplyText({
    lines: ["1. A — B — $30", "2. C — D — $20"],
    subtotal: 50,
    credit: 0,
    shipping: 6,
    total: 56,
    buyer: "amy",
  });
  assert.match(text, /1\. A · B · \$30\n2\. C · D · \$20/);
  assert.match(text, /PayPal Goods & Services invoice/);
  assert.doesNotMatch(text, /—|G&S/);
  // Every way of paying carries where the order ships.
  const rule = "I ship only to the address on your PayPal payment, so check it before you pay.";
  const base = { lines: [], subtotal: 50, credit: 0, shipping: 6, total: 56 };
  const payUrl = "https://www.paypal.com/invoice/p/#INV2-ABCD";
  for (const reply of [
    text,
    saleReplyText({ ...base, buyer: "amy", payUrl }),
    saleReplyText({ ...base, buyer: "Jane", email: "jane@example.com" }),
    saleReplyText({ ...base, buyer: "Jane", email: "jane@example.com", payUrl }),
    saleReplyText({ ...base, buyer: "Jane", email: "jane@example.com", invoiced: true }),
  ]) {
    assert.ok(reply.includes(rule), reply);
  }
  // Someone known only by their address isn't greeted with it.
  const byAddress = saleReplyText({
    lines: [],
    subtotal: 0,
    credit: 0,
    shipping: 0,
    total: 0,
    buyer: "jane@example.com",
    email: "jane@example.com",
  });
  assert.match(byAddress, /^Hi! /);
});

test("quote totals: agreed prices, the credit, and an equipment quote on top", () => {
  const a = rec({ id: 1, price: 30 });
  const b = rec({ id: 2, price: 40, negotiated_price: 35 });
  const plain = quoteTotals([a, b]);
  assert.equal(plain.subtotal, 65);
  assert.equal(plain.total, plain.subtotal + plain.shipping);

  const dealt = quoteTotals([a, b], { prices: new Map([[1, 20]]), credit: 5 });
  assert.equal(dealt.subtotal, 55);
  assert.equal(dealt.total, 55 - 5 + dealt.shipping);

  const deck = gear({ id: 3, price: 400 });
  const unquoted = quoteTotals([a, deck]);
  assert.equal(unquoted.gearQuoted, true);
  const quoted = quoteTotals([a, deck], { gearShipping: 45 });
  assert.equal(quoted.shipping, unquoted.shipping + 45);
  assert.equal(quoted.total, unquoted.total + 45);
  assert.match(quoted.shippingDetail, /\$45 equipment$/);
  assert.equal(quoted.shippingNote, null);
});

test("reminder: the total, where to pay, and an easy way out", () => {
  const one = reminderText({ buyer: "amy", total: 36, count: 1, payUrl: "https://pay.example/x" });
  assert.match(one, /^Hi u\/amy!\n\nJust checking in on the invoice for \$36\. It's still set aside/);
  assert.match(one, /You can pay here:\nhttps:\/\/pay\.example\/x/);
  assert.match(one, /put it back on the shelf/);
  const many = reminderText({ buyer: "Jane Doe", email: "jane@example.com", total: 80, count: 3 });
  assert.match(many, /^Hi Jane!/);
  assert.match(many, /They're still set aside for you\. The PayPal invoice is in your email\./);
  assert.match(many, /put them back on the shelf/);
  assert.doesNotMatch(one + many, /—/);
});

test("next in line: told what came free and how long it's held", () => {
  const dm = offerText({ buyer: "bo", titles: ["A · B", "C · D", "E · F"], holdHours: 48 });
  assert.match(dm, /^Hi u\/bo!\n\nGood news: A · B, C · D and E · F have come free/);
  assert.match(dm, /They're on hold for you for 48 hours\. Reply here if you still want them/);
  const email = offerText({ buyer: "Cy", email: "cy@example.com", titles: [], holdHours: 48 });
  assert.match(email, /Good news: what you asked about has come free/);
  assert.match(email, /Reply to this email if you still want it/);
});

test("paid, on Reddit: a short thank-you to paste, with the ship day when shipping is paused", () => {
  const dm = paidDmText({ buyer: "u/bo", titles: ["A · B"] });
  assert.match(dm, /^Hi u\/bo!\n\nGot your payment for A · B\. Thank you! I'll get it packed up/);
  assert.match(paidDmText({ buyer: "bo", titles: [], shipsOn: "Thursday, Dec 10" }), /your order\. Thank you! It'll ship Thursday, Dec 10,/);
});
