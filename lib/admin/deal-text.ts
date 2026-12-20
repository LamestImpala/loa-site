import type { DbRecord, OrderRequest } from "../supabase.ts";
import { itemName } from "../items.ts";
import type { Deal } from "./deals.ts";
import { paymentReceivedText } from "./messages.ts";
import { HOLD_HOURS, quotedGearShipping } from "./orders.ts";
import { payLinkOf } from "../invoice-sent.ts";
import {
  offerText,
  paidDmText,
  quoteTotals,
  reminderText,
  salePrice,
  saleReplyText,
} from "./sales.ts";

// What a sale's card says to its buyer, and the terms it says it at.
// Each main button on the Sell page sends (or copies) one of these, and
// "See the message" shows the same text first. Pure.

// The terms a card would invoice at without anyone adjusting them: each
// record at its agreed price, and the credit and equipment shipping
// already on the buyer's order.
export function dealTerms(deal: Deal) {
  const o = deal.open;
  const credit = Number(o?.order.credit ?? 0);
  const gearShipping = o ? quotedGearShipping(o) : 0;
  return {
    recs: deal.sellable,
    buyer: (o?.buyer || deal.buyer).trim().replace(/^u\//, ""),
    // Where PayPal sends the invoice: the address they gave the shop.
    payEmail:
      (deal.request?.channel === "email" ? deal.request.buyer_email : null) ??
      o?.order.buyer_email?.trim() ??
      (deal.channel === "email" ? deal.email : null) ??
      null,
    channel: deal.channel,
    prices: new Map(deal.sellable.map((r) => [r.id, salePrice(r)])),
    credit,
    creditNote: (o?.order.credit_note ?? "").trim(),
    gearShipping,
    totals: quoteTotals(deal.sellable, { credit, gearShipping }),
  };
}

// Why a card can't invoice in one click, if it can't. Null when it can.
// Anything here is settled in Adjust first.
export function invoiceBlocker(deal: Deal): string | null {
  const t = dealTerms(deal);
  if (t.recs.length === 0) return "Nothing here is still for sale.";
  if (!t.buyer) return "This buyer gave no name, so add one first.";
  if (t.channel === "email" && !t.payEmail) return "There's no email address for this buyer yet.";
  if (t.credit > t.totals.subtotal) return "The credit is more than the subtotal.";
  if (t.totals.gearQuoted && t.gearShipping === 0) {
    return "Equipment ships at a quoted rate, so set that first.";
  }
  return null;
}

// The total a buyer is being asked for: what PayPal says once there's an
// invoice, else what the terms come to.
export function dealTotal(deal: Deal): number {
  const invoiced = deal.open?.invoice?.total;
  return invoiced != null ? Number(invoiced) : dealTerms(deal).totals.total;
}

// The quote with how to pay: the one message that goes with an invoice.
export function invoiceMessage(deal: Deal, payUrl: string | null, invoiced = true): string {
  const t = dealTerms(deal);
  return saleReplyText({
    buyer: t.buyer,
    email: deal.channel === "email" ? deal.email : null,
    payUrl,
    invoiced,
    lines: t.totals.lines,
    subtotal: t.totals.subtotal,
    credit: t.totals.credit,
    creditNote: t.creditNote,
    shipping: t.totals.shipping,
    shippingDetail: t.totals.shippingDetail,
    shippingNote: t.totals.shippingNote,
    total: t.totals.total,
  });
}

// The records an existing invoice covers, out of those on its order: the
// ones stamped with it or listed on its row. An order can still hold a
// record that was taken off the deal before invoicing, and the message
// that goes with the invoice must not list it. With nothing to go on,
// every record on the order counts.
export function invoiceRecords(
  recs: DbRecord[],
  invoiceId: string,
  listed: number[] | null | undefined
): DbRecord[] {
  const onRow = new Set(listed ?? []);
  const mine = recs.filter((r) => r.paypal_invoice_id === invoiceId || onRow.has(r.id));
  return mine.length > 0 ? mine : recs;
}

export function reminderMessage(deal: Deal): string {
  const t = dealTerms(deal);
  return reminderText({
    buyer: t.buyer,
    email: deal.channel === "email" ? deal.email : null,
    total: dealTotal(deal),
    payUrl: payLinkOf(deal.open?.invoice),
    count: t.recs.length,
  });
}

// What the next buyer in line would be offered: the records that came
// free from this sale and that they asked for.
export function offeredRecords(deal: Deal, next: OrderRequest): DbRecord[] {
  const wanted = new Set(next.record_ids);
  return (deal.open?.recs ?? deal.sellable).filter((r) => wanted.has(r.id) && !r.sold);
}

export function offerMessage(deal: Deal, next: OrderRequest): string {
  const byEmail = next.channel === "email";
  return offerText({
    buyer: byEmail ? next.buyer_name || "" : next.buyer_username || "",
    email: byEmail ? next.buyer_email : null,
    titles: offeredRecords(deal, next).map((r) => itemName(r.artist, r.title)),
    holdHours: HOLD_HOURS,
  });
}

// "Got your payment": the note an email buyer gets by itself, and the DM
// a Reddit buyer gets pasted. `shipsOn` is the shipping-pause day.
export function thanksMessage(deal: Deal, shipsOn: string | null = null): string {
  const titles = (deal.paid?.recs ?? []).map((r) => itemName(r.artist, r.title));
  return deal.channel === "email"
    ? paymentReceivedText({ name: deal.buyer.includes("@") ? null : deal.buyer, titles, shipsOn })
    : paidDmText({ buyer: deal.buyer, titles, shipsOn });
}
