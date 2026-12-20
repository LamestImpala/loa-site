// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  draftNotice,
  invoiceOutcome,
  invoiceUnsent,
  invoiceWentOut,
  sendAgainFailedNotice,
  sendPlan,
  statusAfterSend,
  unsentHint,
} from "./invoice-sent.ts";

test("only a draft or a scheduled invoice counts as unsent", () => {
  assert.equal(invoiceUnsent("DRAFT"), true);
  assert.equal(invoiceUnsent(" draft "), true);
  assert.equal(invoiceUnsent("SCHEDULED"), true);
  for (const status of ["SENT", "UNPAID", "PAID", "PARTIALLY_PAID", "CANCELLED", "REFUNDED"]) {
    assert.equal(invoiceUnsent(status), false, status);
  }
  // Nothing says an invoice with no status is a draft.
  assert.equal(invoiceUnsent(null), false);
  assert.equal(invoiceUnsent(undefined), false);
  assert.equal(invoiceUnsent(""), false);
});

test("the route's own word on whether it was sent wins over the status", () => {
  assert.equal(invoiceWentOut({ sent: false, status: "DRAFT" }), false);
  assert.equal(invoiceWentOut({ sent: true, status: "SENT" }), true);
  // PayPal took the send, but its read straight after still said DRAFT.
  assert.equal(invoiceWentOut({ sent: true, status: "DRAFT" }), true);
  // An answer without the flag is read from its status.
  assert.equal(invoiceWentOut({ status: "DRAFT" }), false);
  assert.equal(invoiceWentOut({ status: "SENT" }), true);
  assert.equal(invoiceWentOut({}), true);
});

test("after an accepted send, a stale DRAFT read is saved as SENT", () => {
  assert.equal(statusAfterSend("DRAFT"), "SENT");
  assert.equal(statusAfterSend(undefined), "SENT");
  assert.equal(statusAfterSend("UNKNOWN"), "SENT");
  assert.equal(statusAfterSend("UNPAID"), "UNPAID");
  assert.equal(statusAfterSend("sent"), "SENT");
  assert.equal(statusAfterSend("PAID"), "PAID");
});

test("send it now: only an unsent invoice is sent", () => {
  assert.equal(sendPlan("DRAFT"), "send");
  assert.equal(sendPlan("SCHEDULED"), "send");
  // Already sent from PayPal's own site: nothing to send again.
  for (const status of ["SENT", "UNPAID", "PAYMENT_PENDING"]) {
    assert.equal(sendPlan(status), "already", status);
  }
  // Money has moved or the invoice is over: nothing is sent, nobody is told.
  for (const status of [
    "PAID",
    "MARKED_AS_PAID",
    "PARTIALLY_PAID",
    "PARTIALLY_REFUNDED",
    "REFUNDED",
    "MARKED_AS_REFUNDED",
    "CANCELLED",
    "UNKNOWN",
    "",
    null,
  ]) {
    assert.equal(sendPlan(status), "closed", String(status));
  }
});

test("a draft never leads to a message for the buyer", () => {
  const payUrl = "https://www.paypal.com/invoice/p/#INV2-ABCD";
  // Not sent: no email and no copied message, whoever the buyer is and
  // even if a link came back.
  assert.equal(invoiceOutcome({ sent: false, to: "jane@example.com" }), "draft");
  assert.equal(invoiceOutcome({ sent: false, to: "jane@example.com", payUrl }), "draft");
  assert.equal(invoiceOutcome({ sent: false, to: null, payUrl }), "draft");
  assert.equal(invoiceOutcome({ sent: false }), "draft");
  // Sent: an email buyer is emailed, a Reddit buyer gets the copied message.
  assert.equal(invoiceOutcome({ sent: true, to: "jane@example.com" }), "email");
  assert.equal(invoiceOutcome({ sent: true, to: "jane@example.com", payUrl }), "email");
  assert.equal(invoiceOutcome({ sent: true, to: null, payUrl }), "dm");
  assert.equal(invoiceOutcome({ sent: true, to: " ", payUrl: " " }), "no-link");
});

test("the draft notice says nothing was sent, what to press, and not to invoice twice", () => {
  const text = draftNotice({ who: "Jane", detail: "(422)  {\"name\":\"UNPROCESSABLE_ENTITY\"}" });
  assert.match(text, /did not send it/);
  assert.match(text, /Jane has not been sent anything yet/);
  assert.match(text, /The records are held/);
  assert.match(text, /Send it now/);
  assert.match(text, /Do not make a second one/);
  assert.match(text, /PayPal said: \(422\) \{"name":"UNPROCESSABLE_ENTITY"\}$/);
  assert.doesNotMatch(text, /Invoice sent|emailed/i);
  // No detail: no dangling "PayPal said".
  assert.doesNotMatch(draftNotice({ who: "u/amy" }), /PayPal said/);
  // PayPal's answer is cut short, not pasted whole.
  assert.ok(draftNotice({ who: "Jane", detail: "x".repeat(900) }).length < 500);
});

test("a failed send-again says so and points at PayPal's own site", () => {
  const text = sendAgainFailedNotice({ who: "u/amy", detail: "PayPal would not send it (422)" });
  assert.match(text, /still has not been sent/);
  assert.match(text, /nothing has gone to them/);
  assert.match(text, /PayPal would not send it \(422\)/);
  assert.match(text, /Check PayPal/);
});

test("the card's hint for an unsent invoice, by buyer and count", () => {
  const email = unsentHint({ who: "Jane", count: 1, byEmail: true });
  assert.match(email, /Jane has not been sent anything yet/);
  assert.match(email, /The record stays held for them/);
  assert.match(email, /emails them the breakdown with the pay link/);
  assert.match(email, /Do not make a second invoice/);
  const reddit = unsentHint({ who: "u/amy", count: 3, byEmail: false });
  assert.match(reddit, /The records stay held for them/);
  assert.match(reddit, /copies the message with the pay link for you to paste/);
  for (const text of [email, reddit]) assert.doesNotMatch(text, /—/);
});
