/*
 * PayPal Invoicing v2 + Add Tracking v1 client. Server-only: credentials
 * come from PAYPAL_CLIENT_ID / PAYPAL_CLIENT_SECRET, with PAYPAL_ENV
 * picking sandbox (default) or live. Used by /api/paypal-invoice and
 * /api/paypal-tracking.
 */

import type { ShipTo } from "./supabase.ts";
import type { ItemKind } from "./supabase.ts";
import {
  FREE_SHIPPING_MIN,
  POSTER_TUBE_RATE,
  SHIPPING_PER_PARCEL,
  SHIP_TO_RULE_ON_INVOICE,
  countKinds,
} from "./items.ts";
import { sendPlan, statusAfterSend } from "./invoice-sent.ts";

const PAYPAL_ENVS: Record<string, string> = {
  sandbox: "https://api-m.sandbox.paypal.com",
  live: "https://api-m.paypal.com",
};

function paypalBase(): string {
  const env = process.env.PAYPAL_ENV ?? "sandbox";
  const base = PAYPAL_ENVS[env];
  if (!base) throw new Error(`PAYPAL_ENV must be "sandbox" or "live", got "${env}"`);
  return base;
}

export function paypalConfigured(): boolean {
  return !!process.env.PAYPAL_CLIENT_ID && !!process.env.PAYPAL_CLIENT_SECRET;
}

// Token cache survives warm serverless invocations; one invoice-plus-
// tracking round trip otherwise fetches the same token 2-3 times.
let cachedToken: { value: string; expiresAt: number } | null = null;

export async function getPayPalAccessToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt - 60_000) {
    return cachedToken.value;
  }
  const id = process.env.PAYPAL_CLIENT_ID;
  const secret = process.env.PAYPAL_CLIENT_SECRET;
  if (!id || !secret) throw new Error("PayPal credentials are not configured");
  const res = await fetch(`${paypalBase()}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  if (!res.ok) throw new Error(`PayPal auth failed (${res.status})`);
  const body = await res.json();
  if (!body?.access_token) throw new Error("PayPal auth returned no token");
  cachedToken = {
    value: body.access_token,
    expiresAt: Date.now() + (Number(body.expires_in) || 0) * 1000,
  };
  return body.access_token;
}

export type InvoiceItemInput = {
  name: string;
  description: string;
  value: string; // "30.00" — the listed price
  discount?: string; // "5.00" — taken off this line (a negotiated price)
};

// Branding shown on every invoice. The logo is the 90×90 PNG in
// public/images/curiouser-invoice-logo.png, uploaded to the PayPal invoice
// template so PayPal serves it from its own CDN: the payer page proxies
// logo_url through www.paypal.com/securecontent on every view, and fetching
// our site each time occasionally showed a broken "Business Logo".
// (PayPal caps logos at 250×90px.)
const INVOICER = {
  business_name: "Curiouser Records",
  website: "https://curiouserrecords.com",
  logo_url:
    "https://pics.paypal.com/00/s/NjQ3YjkyYmUtNDJhNS00NjI3LTk4NDYtYmFiYWIzNzBjYmYw/file.PNG",
};

// Terms on the invoice: where it ships first, because this is the page the
// buyer picks the address on, then one sentence per kind of item it carries.
export function invoiceTerms(items: { kind?: ItemKind | null }[]): string {
  const n = countKinds(items);
  const parts: string[] = [SHIP_TO_RULE_ON_INVOICE];
  if (n.record || (!n.poster && !n.gear)) {
    parts.push(
      "All records are graded to the Goldmine standard. Media and sleeve grades are listed per item. " +
        "Shipped via USPS Media Mail from Phoenix, AZ, outside the jacket in a proper LP mailer. " +
        `Shipping is $${SHIPPING_PER_PARCEL} for 1–2 records and free on ${FREE_SHIPPING_MIN} or more.`
    );
  }
  if (n.poster) {
    parts.push(
      `Posters ship rolled together in a sturdy tube for a flat $${POSTER_TUBE_RATE}; condition is described per item.`
    );
  }
  if (n.gear) {
    parts.push(
      "Equipment is tested and described per item and ships boxed; shipping is quoted per order."
    );
  }
  parts.push("Questions? Reply to this invoice or PM u/ShroomHog on Reddit.");
  return parts.join(" ");
}

const TERMS = invoiceTerms([]);

export type InvoiceResult = {
  invoiceId: string;
  status: string;
  // Whether PayPal accepted the send. False means the invoice exists only
  // as a draft: the buyer has been sent nothing (lib/invoice-sent.ts).
  sent: boolean;
  recipientViewUrl: string | null;
  sendError?: string; // what PayPal answered when the send failed
  warning?: string;
};

// Invoice statuses that count as paid for tracking and for closing a
// pending order. A partly refunded invoice is still a paid one — the
// order ships; the refunded part is recorded on it.
export const PAID_STATUSES = new Set(["PAID", "MARKED_AS_PAID", "PARTIALLY_REFUNDED"]);

// Some money has come in but a balance is still owed. Not paid: the
// records stay held and unsold until the rest arrives. Not cancellable
// either, since the invoice carries a payment. The shop's invoices do not
// offer part payment, so this is a payment recorded by hand in PayPal.
export const PART_PAID_STATUS = "PARTIALLY_PAID";

// The whole payment went back to the buyer: the order is over.
export const REFUNDED_STATUSES = new Set(["REFUNDED", "MARKED_AS_REFUNDED"]);

// What an invoice's JSON says was refunded: the running total
// (refunds.refund_amount) and the latest refund's date. Null amount means
// no refund on the invoice. Pure, so it's tested on fixture JSON.
export function refundFromInvoice(invoice: unknown): {
  amount: number | null;
  date: string | null; // "2026-09-18"
} {
  const refunds = ((invoice ?? {}) as {
    refunds?: {
      refund_amount?: { value?: string };
      transactions?: { refund_date?: string; amount?: { value?: string } }[];
    };
  }).refunds;
  const transactions = refunds?.transactions ?? [];
  const total = Number(refunds?.refund_amount?.value);
  const summed = transactions.reduce((t, x) => t + (Number(x?.amount?.value) || 0), 0);
  const amount = Number.isFinite(total) && total > 0 ? total : summed > 0 ? summed : null;
  const dates = transactions
    .map((t) => t?.refund_date)
    .filter((d): d is string => typeof d === "string" && !!d)
    .sort();
  return {
    amount: amount == null ? null : Math.round(amount * 100) / 100,
    date: dates.length ? dates[dates.length - 1] : null,
  };
}

// Where the buyer wants the parcel, read off an invoice's JSON. The
// payer's address arrives with the payment (payments.transactions[]
// .shipping_info); the recipient block (primary_recipients[0]
// .shipping_info) is what the invoicer set, if anything. First one with
// a name or street wins. Pure, so it's tested on fixture JSON.
export function shipToFromInvoice(invoice: unknown): ShipTo | null {
  const inv = (invoice ?? {}) as {
    payments?: { transactions?: { shipping_info?: unknown }[] };
    primary_recipients?: { shipping_info?: unknown }[];
  };
  const candidates = [
    ...(inv.payments?.transactions ?? []).map((t) => t?.shipping_info),
    inv.primary_recipients?.[0]?.shipping_info,
  ];
  for (const raw of candidates) {
    const parsed = parseShippingInfo(raw);
    if (parsed) return parsed;
  }
  return null;
}

function parseShippingInfo(raw: unknown): ShipTo | null {
  if (!raw || typeof raw !== "object") return null;
  const info = raw as {
    business_name?: string;
    name?: { full_name?: string; given_name?: string; surname?: string };
    address?: {
      address_line_1?: string;
      address_line_2?: string;
      admin_area_2?: string;
      admin_area_1?: string;
      postal_code?: string;
      country_code?: string;
    };
  };
  const clean = (s: unknown) => (typeof s === "string" && s.trim() ? s.trim() : null);
  const name =
    clean(info.name?.full_name) ??
    clean([info.name?.given_name, info.name?.surname].filter(Boolean).join(" ")) ??
    clean(info.business_name);
  const a = info.address ?? {};
  const shipTo: ShipTo = {
    name,
    line1: clean(a.address_line_1),
    line2: clean(a.address_line_2),
    city: clean(a.admin_area_2),
    state: clean(a.admin_area_1),
    postal_code: clean(a.postal_code),
    country_code: clean(a.country_code),
  };
  return shipTo.name || shipTo.line1 ? shipTo : null;
}

// Reads a paid invoice's PayPal transaction id, plus the shipping the
// buyer was charged (off the invoice's amount breakdown), the payment
// date (which scopes the Transaction Search window for the fee lookup),
// and the buyer's ship-to. Invoices marked paid offline (cash/Venmo
// recorded by hand) have no transaction, so tracking can't be attached
// to them — callers must handle transactionId: null.
export async function getInvoicePayment(invoiceId: string): Promise<{
  status: string;
  transactionId: string | null;
  shippingCharged: number | null;
  paymentDate: string | null; // "2026-08-20"
  recipientViewUrl: string | null; // the buyer's payment link
  shipTo: ShipTo | null;
  refundedAmount: number | null; // total refunded so far, null when none
  refundDate: string | null; // "2026-09-18"
}> {
  const token = await getPayPalAccessToken();
  const res = await fetch(
    `${paypalBase()}/v2/invoicing/invoices/${encodeURIComponent(invoiceId)}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(
      `PayPal invoice lookup failed (${res.status}) ${detail.slice(0, 300)}`
    );
  }
  const invoice = await res.json().catch(() => ({}));
  const transactions: {
    payment_id?: string;
    type?: string;
    payment_date?: string;
  }[] = invoice?.payments?.transactions ?? [];
  const withId = transactions.find((t) => t.payment_id);
  const shippingRaw = invoice?.amount?.breakdown?.shipping?.amount?.value;
  const shipping = shippingRaw == null ? NaN : Number(shippingRaw);
  const meta = invoice?.detail?.metadata ?? {};
  const refund = refundFromInvoice(invoice);
  return {
    status: invoice?.status ?? "UNKNOWN",
    transactionId: withId?.payment_id ?? null,
    shippingCharged: Number.isFinite(shipping) ? shipping : null,
    paymentDate: withId?.payment_date ?? null,
    recipientViewUrl: meta.recipient_view_url ?? meta.payer_view_url ?? null,
    shipTo: shipToFromInvoice(invoice),
    refundedAmount: refund.amount,
    refundDate: refund.date,
  };
}

// Cancels a sent invoice (the buyer's link stops working). A draft can't
// be cancelled, only deleted, so fall back to DELETE when PayPal says
// the invoice isn't in a cancellable state.
export async function cancelInvoice(invoiceId: string): Promise<void> {
  const token = await getPayPalAccessToken();
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  const url = `${paypalBase()}/v2/invoicing/invoices/${encodeURIComponent(invoiceId)}`;
  const cancelRes = await fetch(`${url}/cancel`, {
    method: "POST",
    headers,
    body: JSON.stringify({ send_to_invoicer: false, send_to_recipient: false }),
  });
  if (cancelRes.ok) return;
  const cancelDetail = await cancelRes.text().catch(() => "");
  if (cancelRes.status === 422) {
    const deleteRes = await fetch(url, { method: "DELETE", headers });
    if (deleteRes.ok) return;
    const deleteDetail = await deleteRes.text().catch(() => "");
    throw new Error(
      `PayPal invoice delete failed (${deleteRes.status}) ${deleteDetail.slice(0, 300)}`
    );
  }
  throw new Error(
    `PayPal invoice cancel failed (${cancelRes.status}) ${cancelDetail.slice(0, 300)}`
  );
}

// The Transaction Search API reports the buyer's shipping address in its
// own shape (name as a string, address.line1/city/state) — the invoice
// JSON never carries it, so this is where the ship-to comes from for a
// paid invoice. payer_info is the fallback when the payment had no
// shipping block. Pure, tested on fixture JSON.
export function shipToFromTransaction(detail: unknown): ShipTo | null {
  const d = (detail ?? {}) as {
    shipping_info?: { name?: unknown; address?: unknown };
    payer_info?: {
      payer_name?: { given_name?: string; surname?: string; alternate_full_name?: string };
      address?: unknown;
    };
  };
  const clean = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const address = (raw: unknown) => {
    const a = (raw ?? {}) as Record<string, unknown>;
    return {
      line1: clean(a.line1) ?? clean(a.address_line_1),
      line2: clean(a.line2) ?? clean(a.address_line_2),
      city: clean(a.city) ?? clean(a.admin_area_2),
      state: clean(a.state) ?? clean(a.admin_area_1),
      postal_code: clean(a.postal_code),
      country_code: clean(a.country_code),
    };
  };
  const shipName = d.shipping_info?.name;
  const candidates: ShipTo[] = [
    {
      name:
        clean(shipName) ??
        clean((shipName as { full_name?: string } | undefined)?.full_name),
      ...address(d.shipping_info?.address),
    },
    {
      name:
        clean(d.payer_info?.payer_name?.alternate_full_name) ??
        clean(
          [d.payer_info?.payer_name?.given_name, d.payer_info?.payer_name?.surname]
            .filter(Boolean)
            .join(" ")
        ),
      ...address(d.payer_info?.address),
    },
  ];
  return candidates.find((c) => c.name || c.line1) ?? null;
}

// What Transaction Search knows about a payment (requires the
// "Transaction Search" feature on the PayPal app): the seller fee and
// the buyer's shipping address. Transactions surface there a few hours
// after payment, so found: false means "not published yet — retry
// later", while a disabled feature throws.
export async function getTransactionDetails(
  transactionId: string,
  paymentDate: string | null
): Promise<{ found: boolean; fee: number | null; shipTo: ShipTo | null }> {
  const token = await getPayPalAccessToken();
  // Search windows are mandatory: bracket the payment date, or fall back
  // to the last 30 days (the API caps windows at 31 days).
  const day = 24 * 3600 * 1000;
  const anchor = paymentDate ? new Date(`${paymentDate}T00:00:00Z`) : null;
  const start =
    anchor && !Number.isNaN(anchor.getTime())
      ? new Date(anchor.getTime() - day)
      : new Date(Date.now() - 30 * day);
  const end =
    anchor && !Number.isNaN(anchor.getTime())
      ? new Date(anchor.getTime() + 2 * day)
      : new Date();
  const fmt = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "-0000");
  const res = await fetch(
    `${paypalBase()}/v1/reporting/transactions?transaction_id=${encodeURIComponent(
      transactionId
    )}&fields=transaction_info,shipping_info,payer_info&start_date=${encodeURIComponent(
      fmt(start)
    )}&end_date=${encodeURIComponent(fmt(end))}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (res.status === 403) {
    throw new Error(
      "Transaction Search isn't active on the PayPal app yet — it can take a few hours after enabling."
    );
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(
      `PayPal transaction lookup failed (${res.status}) ${detail.slice(0, 300)}`
    );
  }
  const body = await res.json().catch(() => ({}));
  const detail = body?.transaction_details?.[0];
  if (!detail) return { found: false, fee: null, shipTo: null };
  const feeRaw = detail?.transaction_info?.fee_amount?.value;
  const fee = feeRaw == null ? NaN : Math.abs(Number(feeRaw)); // reported as a negative amount
  return {
    found: true,
    fee: Number.isFinite(fee) ? fee : null,
    shipTo: shipToFromTransaction(detail),
  };
}

// Trackers already attached to a transaction — e.g. from shipping labels
// bought inside PayPal from the paid invoice.
export async function listTrackers(
  transactionId: string
): Promise<{ trackingNumber: string; carrier: string; status: string }[]> {
  const token = await getPayPalAccessToken();
  const res = await fetch(
    `${paypalBase()}/v1/shipping/trackers?transaction_id=${encodeURIComponent(transactionId)}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(
      `PayPal tracker lookup failed (${res.status}) ${detail.slice(0, 300)}`
    );
  }
  const body = await res.json().catch(() => ({}));
  const trackers: {
    tracking_number?: string;
    carrier?: string;
    status?: string;
  }[] = body?.trackers ?? [];
  return trackers
    .filter((t) => t.tracking_number)
    .map((t) => ({
      trackingNumber: t.tracking_number as string,
      carrier: t.carrier ?? "USPS",
      status: t.status ?? "SHIPPED",
    }));
}

export type TrackerInput = {
  transactionId: string;
  trackingNumber: string;
  carrier: string;
};

// Attach tracking numbers to transactions (≤20 per call). notify_buyer
// makes PayPal email the buyer each tracking number. A tracker that
// already exists counts as success — re-pushes are idempotent.
export async function addTrackers(
  trackers: TrackerInput[]
): Promise<{ ok: Set<string>; errors: Map<string, string> }> {
  const token = await getPayPalAccessToken();
  const res = await fetch(`${paypalBase()}/v1/shipping/trackers-batch`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      trackers: trackers.map((t) => ({
        transaction_id: t.transactionId,
        tracking_number: t.trackingNumber,
        status: "SHIPPED",
        carrier: t.carrier,
        notify_buyer: true,
      })),
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(
      `PayPal add-tracking failed (${res.status}) ${detail.slice(0, 300)}`
    );
  }
  const body = await res.json().catch(() => ({}));
  const ok = new Set<string>();
  const errors = new Map<string, string>();
  for (const t of body?.tracker_identifiers ?? []) {
    if (t?.tracking_number) ok.add(t.tracking_number);
  }
  for (const e of body?.errors ?? []) {
    // Batch errors reference the tracker as "{txn}-{trackingNumber}"
    const id: string = e?.details?.[0]?.value ?? e?.resource_id ?? "";
    const match = trackers.find((t) => id.endsWith(t.trackingNumber));
    const message: string = e?.message ?? e?.name ?? "unknown error";
    if (match && /exist/i.test(message)) ok.add(match.trackingNumber);
    else if (match) errors.set(match.trackingNumber, message);
    else {
      // Can't tell which tracker failed — fail them all rather than let
      // an unconfirmed one be stamped as sent.
      for (const t of trackers) {
        if (!ok.has(t.trackingNumber)) errors.set(t.trackingNumber, message);
      }
    }
  }
  // Only explicit confirmation (or a duplicate) counts as success.
  for (const t of trackers) {
    if (!ok.has(t.trackingNumber) && !errors.has(t.trackingNumber)) {
      errors.set(
        t.trackingNumber,
        "PayPal returned no confirmation for this tracker — try again"
      );
    }
  }
  return { ok, errors };
}

// Cancel a tracker (e.g. before re-pushing a corrected number). A 404
// means it's already gone — fine either way.
export async function cancelTracker(
  transactionId: string,
  trackingNumber: string
): Promise<void> {
  const token = await getPayPalAccessToken();
  const res = await fetch(
    `${paypalBase()}/v1/shipping/trackers/${encodeURIComponent(`${transactionId}-${trackingNumber}`)}`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        transaction_id: transactionId,
        tracking_number: trackingNumber,
        status: "CANCELLED",
      }),
    }
  );
  if (!res.ok && res.status !== 404) {
    const detail = await res.text().catch(() => "");
    throw new Error(
      `PayPal tracker cancel failed (${res.status}) ${detail.slice(0, 300)}`
    );
  }
}

export async function createAndSendInvoice(args: {
  items: InvoiceItemInput[];
  shippingValue: string; // "6.00"
  discountValue?: string; // "10.00" — an order credit, shown as an invoice-level discount
  note: string;
  memo: string;
  terms?: string;
  recipientEmail?: string;
  retryDelayMs?: number; // the pause before the one retry of a failed send
}): Promise<InvoiceResult> {
  const token = await getPayPalAccessToken();
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  const base = paypalBase();

  const createRes = await fetch(`${base}/v2/invoicing/invoices`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      detail: {
        currency_code: "USD",
        note: args.note,
        memo: args.memo,
        terms_and_conditions: args.terms ?? TERMS,
        payment_term: { term_type: "DUE_ON_RECEIPT" },
      },
      invoicer: INVOICER,
      ...(args.recipientEmail
        ? {
            primary_recipients: [
              { billing_info: { email_address: args.recipientEmail } },
            ],
          }
        : {}),
      items: args.items.map((item) => ({
        name: item.name,
        description: item.description,
        quantity: "1",
        unit_amount: { currency_code: "USD", value: item.value },
        unit_of_measure: "QUANTITY",
        // PayPal renders the listed price on the line with the discount
        // under it, so the buyer sees the reduction rather than a quietly
        // lower number.
        ...(item.discount && Number(item.discount) > 0
          ? { discount: { amount: { currency_code: "USD", value: item.discount } } }
          : {}),
      })),
      amount: {
        breakdown: {
          shipping: {
            amount: { currency_code: "USD", value: args.shippingValue },
          },
          // The order credit: a separate "Discount" line above the total.
          ...(args.discountValue && Number(args.discountValue) > 0
            ? {
                discount: {
                  invoice_discount: {
                    amount: { currency_code: "USD", value: args.discountValue },
                  },
                },
              }
            : {}),
        },
      },
    }),
  });
  if (!createRes.ok) {
    const detail = await createRes.text().catch(() => "");
    throw new Error(`PayPal invoice creation failed (${createRes.status}) ${detail.slice(0, 300)}`);
  }
  // The create response may be the full invoice or just a self-link.
  const created = await createRes.json().catch(() => ({}));
  const invoiceId: string | undefined =
    created?.id ?? created?.href?.split("/").pop();
  if (!invoiceId) throw new Error("PayPal did not return an invoice id");

  // From here on the draft exists — never throw the id away. A send that
  // fails leaves it a draft and says so (`sent: false`): the caller must
  // not tell the buyer anything. Once PayPal has accepted the send, a
  // failure reading the invoice back never turns it into "not sent".
  let accepted = false;
  try {
    const toRecipient = !!args.recipientEmail;
    let send = await postSend(base, headers, invoiceId, toRecipient);
    if (!send.ok) {
      // Live occasionally rejects a send issued immediately after create
      // (draft not yet propagated) — log the full response and retry once.
      console.error(`paypal send failed (${send.status}), retrying:`, send.detail);
      await new Promise((r) => setTimeout(r, args.retryDelayMs ?? 1500));
      send = await postSend(base, headers, invoiceId, toRecipient);
    }
    if (!send.ok) {
      console.error(`paypal send retry failed (${send.status}):`, send.detail);
      return {
        invoiceId,
        status: "DRAFT",
        sent: false,
        recipientViewUrl: null,
        sendError: `(${send.status}) ${send.detail.slice(0, 200)}`.trim(),
      };
    }
    accepted = true;

    const detailRes = await fetch(`${base}/v2/invoicing/invoices/${invoiceId}`, {
      headers,
    });
    const invoice = detailRes.ok ? await detailRes.json().catch(() => ({})) : {};
    const meta = invoice?.detail?.metadata ?? {};
    const recipientViewUrl: string | null =
      meta.recipient_view_url ?? meta.payer_view_url ?? null;
    return {
      invoiceId,
      status: statusAfterSend(invoice?.status),
      sent: true,
      recipientViewUrl,
      ...(recipientViewUrl ? {} : { warning: NO_LINK_WARNING }),
    };
  } catch {
    if (accepted) {
      return {
        invoiceId,
        status: "SENT",
        sent: true,
        recipientViewUrl: null,
        warning: NO_LINK_WARNING,
      };
    }
    return {
      invoiceId,
      status: "DRAFT",
      sent: false,
      recipientViewUrl: null,
      sendError: "PayPal could not be reached.",
    };
  }
}

const NO_LINK_WARNING =
  "Invoice sent, but PayPal returned no share link — find it in the PayPal dashboard.";

// One call to PayPal's send endpoint for an invoice that already exists.
// 200 and 202 both mean PayPal took it.
async function postSend(
  base: string,
  headers: Record<string, string>,
  invoiceId: string,
  toRecipient: boolean
): Promise<{ ok: true } | { ok: false; status: number; detail: string }> {
  const res = await fetch(
    `${base}/v2/invoicing/invoices/${encodeURIComponent(invoiceId)}/send`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ send_to_invoicer: false, send_to_recipient: toRecipient }),
    }
  );
  if (res.status === 200 || res.status === 202) return { ok: true };
  return { ok: false, status: res.status, detail: await res.text().catch(() => "") };
}

// The address an invoice is made out to, if it has one. A Reddit buyer's
// invoice has none: it is paid from a shared link. Pure, tested on
// fixture JSON.
export function recipientEmailFromInvoice(invoice: unknown): string | null {
  const email = (
    (invoice ?? {}) as {
      primary_recipients?: { billing_info?: { email_address?: unknown } }[];
    }
  ).primary_recipients?.[0]?.billing_info?.email_address;
  return typeof email === "string" && email.trim() ? email.trim() : null;
}

// "Send it now" for an invoice PayPal made but did not send. It reads the
// invoice first and sends only one that is still unsent, so it can never
// make a second invoice or send one twice:
//   sent     it was unsent and PayPal has now taken the send
//   already  it is already out with the buyer (sent from PayPal's site)
//   closed   paid, part paid, refunded or cancelled: nothing was done
// A send PayPal refuses throws, with PayPal's answer in the message.
export async function sendExistingInvoice(
  invoiceId: string
): Promise<{ kind: "sent" | "already" | "closed"; status: string }> {
  const token = await getPayPalAccessToken();
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  const base = paypalBase();
  const res = await fetch(
    `${base}/v2/invoicing/invoices/${encodeURIComponent(invoiceId)}`,
    { headers }
  );
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`PayPal invoice lookup failed (${res.status}) ${detail.slice(0, 300)}`);
  }
  const invoice = await res.json().catch(() => ({}));
  const status: string = typeof invoice?.status === "string" ? invoice.status : "UNKNOWN";
  const plan = sendPlan(status);
  if (plan !== "send") return { kind: plan, status };
  const send = await postSend(
    base,
    headers,
    invoiceId,
    recipientEmailFromInvoice(invoice) != null
  );
  if (!send.ok) {
    console.error(`paypal send-again failed (${send.status}):`, send.detail);
    throw new Error(`PayPal would not send it (${send.status}) ${send.detail.slice(0, 200)}`.trim());
  }
  return { kind: "sent", status: "SENT" };
}

// The PayPal-Transmission headers a webhook delivery carries, which PayPal
// checks against the webhook's id to prove the event came from it.
export const WEBHOOK_HEADERS = [
  "paypal-auth-algo",
  "paypal-cert-url",
  "paypal-transmission-id",
  "paypal-transmission-sig",
  "paypal-transmission-time",
] as const;

// Asks PayPal whether a webhook delivery is genuine. `rawBody` is the
// request body exactly as received: PayPal signs those bytes, so the
// event goes back unparsed (re-serializing JSON can change them).
export async function verifyWebhookSignature(
  headers: Record<(typeof WEBHOOK_HEADERS)[number], string | null>,
  rawBody: string,
  webhookId: string
): Promise<boolean> {
  if (WEBHOOK_HEADERS.some((h) => !headers[h])) return false;
  const token = await getPayPalAccessToken();
  const envelope = JSON.stringify({
    auth_algo: headers["paypal-auth-algo"],
    cert_url: headers["paypal-cert-url"],
    transmission_id: headers["paypal-transmission-id"],
    transmission_sig: headers["paypal-transmission-sig"],
    transmission_time: headers["paypal-transmission-time"],
    webhook_id: webhookId,
    webhook_event: "__EVENT__",
  }).replace('"__EVENT__"', () => rawBody); // a function: $ in the body stays literal
  const res = await fetch(`${paypalBase()}/v1/notifications/verify-webhook-signature`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: envelope,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`PayPal webhook verification failed (${res.status}) ${detail.slice(0, 300)}`);
  }
  const body = await res.json().catch(() => ({}));
  return body?.verification_status === "SUCCESS";
}

// The invoice an Invoicing webhook event is about. v2 events carry it as
// resource.invoice; older payloads put the invoice itself in resource.
export function invoiceIdFromEvent(event: unknown): string | null {
  const resource = ((event ?? {}) as { resource?: { id?: unknown; invoice?: { id?: unknown } } })
    .resource;
  const id = resource?.invoice?.id ?? resource?.id;
  return typeof id === "string" && /^INV2?-[A-Z0-9-]{4,60}$/i.test(id) ? id : null;
}
