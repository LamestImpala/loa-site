// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeSupabase } from "./fake-supabase.ts";
import { isOurInvoice, mirrorInvoice, type InvoicePayment } from "./invoices-db.ts";
import { INVOICE_HOLD_UNTIL } from "./records.ts";
import { order, rec } from "./fixtures.ts";

const payment = (over: Partial<InvoicePayment> = {}): InvoicePayment => ({
  status: "SENT",
  transactionId: null,
  shippingCharged: null,
  paymentDate: null,
  recipientViewUrl: null,
  shipTo: null,
  refundedAmount: null,
  refundDate: null,
  ...over,
});

const sent = () =>
  fakeSupabase({
    orders: [order({ id: 1, status: "invoiced", paypal_invoice_id: "INV2-A" })],
    invoices: [{ paypal_invoice_id: "INV2-A", status: "SENT", record_ids: [10] }],
    records: [rec({ id: 10, order_id: 1, paypal_invoice_id: "INV2-A", hold_until: null })],
  });

test("a paid invoice mirrors as paid, with its paid date", async () => {
  const { client } = sent();
  const res = await mirrorInvoice(client, "INV2-A", payment({ status: "PAID", paymentDate: "2026-12-01" }));
  assert.equal(res.paid, true);
  assert.equal(res.invoice.paid_at, "2026-12-01T00:00:00.000Z");
});

test("a partly refunded invoice is still a paid one", async () => {
  const { client } = sent();
  assert.equal((await mirrorInvoice(client, "INV2-A", payment({ status: "PARTIALLY_REFUNDED" }))).paid, true);
});

test("a part payment is not paid: no paid date, and the records stay held", async () => {
  const { client, db } = sent();
  const res = await mirrorInvoice(client, "INV2-A", payment({ status: "PARTIALLY_PAID", paymentDate: "2026-12-01" }));
  assert.equal(res.paid, false);
  assert.equal(res.invoice.paid_at ?? null, null);
  assert.equal(res.invoice.status, "PARTIALLY_PAID");
  assert.deepEqual(res.heldIds, [10], "a lapsed hold is put back while a balance is owed");
  assert.equal(db.tables.records[0].hold_until, INVOICE_HOLD_UNTIL);
  assert.equal(db.tables.records[0].sold, false);
});

test("an invoice is ours when it has an invoices row or an order", async () => {
  const { client } = fakeSupabase({
    orders: [order({ id: 1, paypal_invoice_id: "INV2-ORDER" })],
    invoices: [{ paypal_invoice_id: "INV2-ROW" }],
  });
  assert.equal(await isOurInvoice(client, "INV2-ROW"), true);
  assert.equal(await isOurInvoice(client, "INV2-ORDER"), true);
  assert.equal(await isOurInvoice(client, "INV2-SOMEONE-ELSE"), false);
});

for (const table of ["invoices", "orders"]) {
  test(`a failed ${table} lookup is an error, never "not ours"`, async () => {
    const { client, db } = sent();
    db.failRead.push({ table, message: "connection reset" });
    await assert.rejects(isOurInvoice(client, "INV2-A"), /connection reset/);
  });
}
