// node --test lib/
// What happens at PayPal's send step: the fetch calls are stubbed, so
// nothing here reaches PayPal.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createAndSendInvoice,
  recipientEmailFromInvoice,
  sendExistingInvoice,
} from "./paypal.ts";

type Call = { method: string; path: string; body: unknown };
type Reply = { status?: number; json?: unknown; text?: string } | "network-error";

// Replaces fetch for one test. `route` answers each PayPal call; the token
// call is answered here. Returns the calls made, token calls left out.
async function withPayPal<T>(
  route: (call: Call, nth: number) => Reply,
  run: () => Promise<T>
): Promise<{ result: T; calls: Call[] }> {
  const realFetch = globalThis.fetch;
  const realError = console.error;
  process.env.PAYPAL_CLIENT_ID = "id";
  process.env.PAYPAL_CLIENT_SECRET = "secret";
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init?: { method?: string; body?: string }) => {
    const path = new URL(String(url)).pathname;
    if (path === "/v1/oauth2/token") {
      return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }));
    }
    const call = {
      method: init?.method ?? "GET",
      path,
      body: init?.body ? JSON.parse(init.body) : null,
    };
    calls.push(call);
    const reply = route(call, calls.length);
    if (reply === "network-error") throw new Error("socket hang up");
    return new Response(reply.text ?? JSON.stringify(reply.json ?? {}), {
      status: reply.status ?? 200,
    });
  }) as typeof fetch;
  console.error = () => {}; // the failures below are logged on purpose
  try {
    return { result: await run(), calls };
  } finally {
    globalThis.fetch = realFetch;
    console.error = realError;
  }
}

const INVOICES = "/v2/invoicing/invoices";
const ID = "INV2-AAAA-BBBB-CCCC-DDDD";
const LINK = `https://www.paypal.com/invoice/p/#${ID}`;
const args = {
  items: [{ name: "A - B", description: "LP", value: "30.00" }],
  shippingValue: "6.00",
  note: "n",
  memo: "m",
  retryDelayMs: 0,
};
const isCreate = (c: Call) => c.method === "POST" && c.path === INVOICES;
const isSend = (c: Call) => c.method === "POST" && c.path === `${INVOICES}/${ID}/send`;
const isRead = (c: Call) => c.method === "GET" && c.path === `${INVOICES}/${ID}`;

test("create and send: a sent invoice says so and carries the pay link", async () => {
  const { result, calls } = await withPayPal(
    (c) =>
      isCreate(c)
        ? { status: 201, json: { id: ID } }
        : isSend(c)
          ? { status: 200 }
          : { json: { status: "SENT", detail: { metadata: { recipient_view_url: LINK } } } },
    () => createAndSendInvoice({ ...args, recipientEmail: "jane@example.com" })
  );
  assert.deepEqual(result, { invoiceId: ID, status: "SENT", sent: true, recipientViewUrl: LINK });
  assert.deepEqual(calls.map((c) => c.method), ["POST", "POST", "GET"]);
  assert.deepEqual(calls[1].body, { send_to_invoicer: false, send_to_recipient: true });
});

test("create and send: a send PayPal refuses twice comes back as a draft, not sent", async () => {
  const { result, calls } = await withPayPal(
    (c) =>
      isCreate(c)
        ? { status: 201, json: { id: ID } }
        : { status: 422, text: '{"name":"UNPROCESSABLE_ENTITY"}' },
    () => createAndSendInvoice({ ...args, recipientEmail: "jane@example.com" })
  );
  assert.equal(result.invoiceId, ID, "the draft's id is never thrown away");
  assert.equal(result.sent, false);
  assert.equal(result.status, "DRAFT");
  assert.equal(result.recipientViewUrl, null);
  assert.match(result.sendError ?? "", /^\(422\) \{"name":"UNPROCESSABLE_ENTITY"\}$/);
  // Nothing in the answer reads as "sent".
  assert.equal(result.warning, undefined);
  assert.equal(calls.filter(isCreate).length, 1, "one invoice, however many sends");
  assert.equal(calls.filter(isSend).length, 2, "the send is tried once more");
});

test("create and send: a send that works on the retry is sent", async () => {
  let sends = 0;
  const { result } = await withPayPal(
    (c) =>
      isCreate(c)
        ? { status: 201, json: { id: ID } }
        : isSend(c)
          ? { status: ++sends === 1 ? 422 : 202 }
          : { json: { status: "SENT", detail: { metadata: { recipient_view_url: LINK } } } },
    () => createAndSendInvoice(args)
  );
  assert.equal(result.sent, true);
  assert.equal(result.recipientViewUrl, LINK);
});

test("create and send: PayPal unreachable at the send leaves a draft, not sent", async () => {
  const { result } = await withPayPal(
    (c) => (isCreate(c) ? { status: 201, json: { id: ID } } : "network-error"),
    () => createAndSendInvoice(args)
  );
  assert.deepEqual(result, {
    invoiceId: ID,
    status: "DRAFT",
    sent: false,
    recipientViewUrl: null,
    sendError: "PayPal could not be reached.",
  });
});

test("create and send: once PayPal took the send, a bad read back is still sent", async () => {
  // The read fails outright.
  const failed = await withPayPal(
    (c) =>
      isCreate(c) ? { status: 201, json: { id: ID } } : isSend(c) ? { status: 200 } : "network-error",
    () => createAndSendInvoice(args)
  );
  assert.equal(failed.result.sent, true);
  assert.equal(failed.result.status, "SENT");
  assert.equal(failed.result.recipientViewUrl, null);
  assert.match(failed.result.warning ?? "", /no share link/);
  // The read still says DRAFT (PayPal's copies lag behind the send).
  const stale = await withPayPal(
    (c) =>
      isCreate(c)
        ? { status: 201, json: { id: ID } }
        : isSend(c)
          ? { status: 200 }
          : { json: { status: "DRAFT", detail: { metadata: { recipient_view_url: LINK } } } },
    () => createAndSendInvoice(args)
  );
  assert.equal(stale.result.sent, true);
  assert.equal(stale.result.status, "SENT");
  assert.equal(stale.result.recipientViewUrl, LINK);
});

test("the address an invoice is made out to", () => {
  assert.equal(
    recipientEmailFromInvoice({
      primary_recipients: [{ billing_info: { email_address: " jane@example.com " } }],
    }),
    "jane@example.com"
  );
  assert.equal(recipientEmailFromInvoice({ primary_recipients: [{ billing_info: {} }] }), null);
  assert.equal(recipientEmailFromInvoice({ primary_recipients: [] }), null);
  assert.equal(recipientEmailFromInvoice({}), null);
  assert.equal(recipientEmailFromInvoice(null), null);
});

test("send it now: a draft is sent, to its recipient when it has one, and no invoice is made", async () => {
  const email = await withPayPal(
    (c) =>
      isRead(c)
        ? {
            json: {
              status: "DRAFT",
              primary_recipients: [{ billing_info: { email_address: "jane@example.com" } }],
            },
          }
        : { status: 202 },
    () => sendExistingInvoice(ID)
  );
  assert.deepEqual(email.result, { kind: "sent", status: "SENT" });
  assert.deepEqual(
    email.calls.map((c) => [c.method, c.path]),
    [
      ["GET", `${INVOICES}/${ID}`],
      ["POST", `${INVOICES}/${ID}/send`],
    ]
  );
  assert.deepEqual(email.calls[1].body, { send_to_invoicer: false, send_to_recipient: true });
  assert.equal(email.calls.filter(isCreate).length, 0);

  // A Reddit buyer's invoice has no recipient: PayPal emails nobody.
  const reddit = await withPayPal(
    (c) => (isRead(c) ? { json: { status: "DRAFT" } } : { status: 200 }),
    () => sendExistingInvoice(ID)
  );
  assert.deepEqual(reddit.calls[1].body, { send_to_invoicer: false, send_to_recipient: false });
});

test("send it now: an invoice that is already out, paid or cancelled is never sent again", async () => {
  for (const [status, kind] of [
    ["SENT", "already"],
    ["UNPAID", "already"],
    ["PAID", "closed"],
    ["PARTIALLY_PAID", "closed"],
    ["CANCELLED", "closed"],
  ] as const) {
    const { result, calls } = await withPayPal(
      () => ({ json: { status } }),
      () => sendExistingInvoice(ID)
    );
    assert.deepEqual(result, { kind, status }, status);
    assert.deepEqual(calls.map((c) => c.method), ["GET"], `${status}: read only`);
  }
});

test("send it now: PayPal refusing the send, or not finding the invoice, is an error", async () => {
  await assert.rejects(
    withPayPal(
      (c) => (isRead(c) ? { json: { status: "DRAFT" } } : { status: 422, text: "nope" }),
      () => sendExistingInvoice(ID)
    ),
    /PayPal would not send it \(422\) nope/
  );
  const missing = withPayPal(
    () => ({ status: 404, text: "not found" }),
    () => sendExistingInvoice(ID)
  );
  await assert.rejects(missing, /PayPal invoice lookup failed \(404\)/);
});
