// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  draftNotice,
  invoiceOutcome,
  invoiceUnsent,
  invoiceWentOut,
  payLinkOf,
  saveWarnings,
  sendAgainFailedNotice,
  sendNow,
  sendPlan,
  statusAfterSend,
  unpaidCheckNotice,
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

test("a draft's pay link is never handed out, even when its row has one", () => {
  const url = "https://www.paypal.com/invoice/p/#INV2-ABCD";
  assert.equal(payLinkOf({ status: "DRAFT", recipient_view_url: url }), null);
  assert.equal(payLinkOf({ status: "SCHEDULED", recipient_view_url: url }), null);
  assert.equal(payLinkOf({ status: "SENT", recipient_view_url: ` ${url} ` }), url);
  assert.equal(payLinkOf({ status: null, recipient_view_url: url }), url);
  assert.equal(payLinkOf({ status: "SENT", recipient_view_url: " " }), null);
  assert.equal(payLinkOf({ status: "SENT" }), null);
  assert.equal(payLinkOf(null), null);
  assert.equal(payLinkOf(undefined), null);
});

// Send it now, with PayPal and the database stood in for.
const LINK = "https://www.paypal.com/invoice/p/#INV2-ABCD";
function world(a: {
  send: "sent" | "already" | "closed" | Error;
  firstStatus?: string;
  read?: string | Error;
  mirror?: Error;
}) {
  const steps: string[] = [];
  const saved: string[] = [];
  return {
    steps,
    saved,
    deps: {
      send: async () => {
        steps.push("send");
        if (a.send instanceof Error) throw a.send;
        return { kind: a.send, status: a.firstStatus ?? "DRAFT" };
      },
      read: async () => {
        steps.push("read");
        if (a.read instanceof Error) throw a.read;
        return { status: a.read ?? "SENT" };
      },
      mirror: async (_id: string, payment: { status: string }) => {
        steps.push("mirror");
        if (a.mirror) throw a.mirror;
        saved.push(payment.status);
        return { invoice: { recipient_view_url: LINK, status: payment.status } };
      },
    },
  };
}

test("send it now: a draft is sent, read back and saved as sent", async () => {
  const w = world({ send: "sent" });
  const result = await sendNow("INV2-ABCD", w.deps);
  assert.deepEqual(w.steps, ["send", "read", "mirror"]);
  assert.deepEqual(result, {
    kind: "sent",
    sentNow: true,
    status: "SENT",
    recipientViewUrl: LINK,
    invoice: { recipient_view_url: LINK, status: "SENT" },
  });
  // PayPal's read can lag the send: DRAFT is never saved after it.
  const lagging = world({ send: "sent", read: "DRAFT" });
  assert.equal((await sendNow("INV2-ABCD", lagging.deps)).status, "SENT");
  assert.deepEqual(lagging.saved, ["SENT"]);
});

test("send it now: an invoice already out is brought up to date, not sent", async () => {
  const w = world({ send: "already", firstStatus: "SENT", read: "UNPAID" });
  const result = await sendNow("INV2-ABCD", w.deps);
  assert.equal(result.kind, "sent");
  assert.equal(result.kind === "sent" && result.sentNow, false);
  assert.deepEqual(w.saved, ["UNPAID"]);
});

test("send it now: a paid or cancelled invoice is left alone and nobody is told it was sent", async () => {
  const closed = world({ send: "closed", firstStatus: "PAID" });
  assert.deepEqual(await sendNow("INV2-ABCD", closed.deps), { kind: "closed", status: "PAID" });
  assert.deepEqual(closed.steps, ["send"], "nothing is read or saved");
  // Paid between the two reads: still no message for the buyer.
  const raced = world({ send: "already", firstStatus: "SENT", read: "PAID" });
  assert.deepEqual(await sendNow("INV2-ABCD", raced.deps), { kind: "closed", status: "PAID" });
  assert.deepEqual(raced.steps, ["send", "read"]);
});

test("send it now: once PayPal took the send, a failure afterwards is still sent", async () => {
  for (const w of [
    world({ send: "sent", read: new Error("PayPal invoice lookup failed (500)") }),
    world({ send: "sent", mirror: new Error("row write failed") }),
  ]) {
    const result = await sendNow("INV2-ABCD", w.deps);
    assert.equal(result.kind, "sent");
    if (result.kind !== "sent") continue;
    assert.equal(result.sentNow, true);
    assert.equal(result.status, "SENT");
    assert.equal(result.recipientViewUrl, null);
    assert.match(result.warning ?? "", /The invoice is sent, but the shop could not save that/);
    assert.match(result.warning ?? "", /Check PayPal/);
  }
});

test("send it now: PayPal refusing the send is an error, and nothing is saved", async () => {
  const w = world({ send: new Error("PayPal would not send it (422)") });
  await assert.rejects(sendNow("INV2-ABCD", w.deps), /would not send it/);
  assert.deepEqual(w.steps, ["send"]);
});

test("save warnings: a sent invoice is out, a draft never is", () => {
  const all = { stampFailed: true, priceFailed: true, orderError: "boom", rowFailed: true };
  const sent = saveWarnings({ sent: true, ...all });
  assert.equal(sent.length, 4);
  assert.match(sent[0], /Link it by hand on the order's card/);
  assert.match(sent[1], /The buyer's invoice is right/);
  assert.match(sent[2], /Couldn't save the order \(boom\)\. The invoice is out/);
  assert.match(sent[3], /Copy the payment link now/);

  const draft = saveWarnings({ sent: false, ...all });
  assert.equal(draft.length, 4);
  assert.match(draft[2], /The unsent invoice is in PayPal/);
  assert.match(draft[2], /send it or delete it on PayPal's own site/);
  assert.match(draft[3], /its card won't say it is unsent\. Press Check PayPal/);
  // Nothing about a draft reads as sent or offers a link to copy.
  assert.doesNotMatch(draft.join(" "), /is out|payment link|buyer's invoice/i);

  // Only what failed is mentioned, in a fixed order.
  assert.deepEqual(saveWarnings({ sent: true }), []);
  assert.deepEqual(saveWarnings({ sent: false, orderError: null, rowFailed: false }), []);
  assert.equal(saveWarnings({ sent: false, rowFailed: true }).length, 1);
  for (const line of [...sent, ...draft]) assert.doesNotMatch(line, /—/);
});

test("check paypal: a draft is called unsent, and a newly sent one is said to be sent", () => {
  const draft = unpaidCheckNotice({ id: "INV2-A", status: "DRAFT", wasUnsent: true, linkSaved: true });
  assert.match(draft, /Invoice INV2-A is made but not sent/);
  assert.match(draft, /the buyer has not been sent it/);
  assert.match(draft, /Send it now/);
  // A draft's link is not announced, even when the check stored one.
  assert.doesNotMatch(draft, /link saved|not paid yet/i);
  // First seen as a draft on this check too.
  assert.match(
    unpaidCheckNotice({ id: "INV2-A", status: "DRAFT", wasUnsent: false, linkSaved: false }),
    /made but not sent/
  );

  assert.equal(
    unpaidCheckNotice({ id: "INV2-A", status: "SENT", wasUnsent: true, linkSaved: true }),
    "Invoice INV2-A has been sent now. Not paid yet. Payment link saved."
  );
  assert.equal(
    unpaidCheckNotice({ id: "INV2-A", status: "SENT", wasUnsent: true, linkSaved: false }),
    "Invoice INV2-A has been sent now. Not paid yet."
  );
  // An ordinary unpaid invoice reads as it did before.
  assert.equal(
    unpaidCheckNotice({ id: "INV2-A", status: "SENT", wasUnsent: false, linkSaved: false }),
    "Invoice INV2-A: not paid yet (SENT)."
  );
  assert.equal(
    unpaidCheckNotice({ id: "INV2-A", status: "UNPAID", wasUnsent: false, linkSaved: true }),
    "Invoice INV2-A: not paid yet (UNPAID). Payment link saved."
  );
});
