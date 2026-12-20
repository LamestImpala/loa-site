"use client";

import type { DbRecord, Invoice, OrderRequest, RequestChannel, ShopMessage } from "@/lib/supabase";
import { quoteTotals, salePrice, saleReplyText } from "@/lib/admin/sales";
import { replySubject, requestReplySubject } from "@/lib/admin/messages";
import type { PhotoAttachment } from "@/lib/admin/attachments";
import { useAdmin } from "../_shell/admin-provider";

// "Send invoice": the PayPal invoice and the one message that goes with
// it, in a single step. An email buyer gets one email, in the same thread
// as their request, with the breakdown and the pay link. A Reddit buyer
// can't be written to from here, so their message is copied, ready to
// paste. A card's main button and the Adjust drawer both call this.

export type InvoiceJob = {
  recs: DbRecord[];
  buyer: string;
  channel: RequestChannel;
  payEmail: string | null; // where PayPal sends the invoice
  prices?: Map<number, number>; // agreed price per record; else its own
  credit?: number;
  creditNote?: string;
  gearShipping?: number;
  // The conversation the message joins.
  request?: OrderRequest | null;
  latestIn?: ShopMessage | null;
  to?: string | null; // where the email goes; else payEmail
  photos?: PhotoAttachment[];
};

export type SentInvoice = {
  invoiceId: string;
  payUrl: string | null;
  emailed: string | null; // the address the message went to
  dm: string | null; // the message copied for a Reddit buyer
};

export function useInvoice() {
  const {
    supabase,
    getAccessToken,
    setRecords,
    setOrderRequests,
    upsertInvoiceLocal,
    applyPlacedOrder,
    sendShopEmail,
    loadData,
    copyText,
    pushToast,
  } = useAdmin();

  // Null when no invoice was made (already said in a toast).
  async function sendInvoice(job: InvoiceJob): Promise<SentInvoice | null> {
    const buyer = job.buyer.trim().replace(/^u\//, "");
    const targets = job.recs.filter((r) => !r.sold);
    if (!buyer || targets.length === 0) return null;
    const price = (r: DbRecord) => job.prices?.get(r.id) ?? salePrice(r);
    const credit = job.credit ?? 0;
    const creditNote = (job.creditNote ?? "").trim();
    const gearShipping = job.gearShipping ?? 0;
    const payEmail = job.payEmail?.trim() || null;

    let body: {
      error?: string;
      invoiceId?: string;
      soldIds?: number[];
      recipientViewUrl?: string | null;
      warning?: string;
      invoiceStamped?: boolean;
      holdUntil?: string | null;
      invoice?: Invoice | null;
      placed?: Parameters<typeof applyPlacedOrder>[0] | null;
    };
    try {
      const res = await fetch("/api/paypal-invoice", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${await getAccessToken()}`,
        },
        body: JSON.stringify({
          ids: targets.map((r) => r.id),
          buyer,
          email: payEmail ?? undefined,
          channel: job.channel,
          prices: Object.fromEntries(targets.map((r) => [r.id, price(r)])),
          credit,
          creditNote,
          gearShipping,
        }),
      });
      body = await res.json().catch(() => ({}));
      if (res.status === 409 && !body.invoiceId) {
        pushToast("error", "Some of these have already sold. Refreshing the records.");
        await loadData();
        return null;
      }
      if (!res.ok || !body.invoiceId) {
        pushToast("error", body.error || "The invoice didn't go through.");
        return null;
      }
    } catch {
      pushToast("error", "The invoice didn't go through: couldn't reach the server.");
      return null;
    }

    const invoiceId = body.invoiceId;
    const payUrl = body.recipientViewUrl?.trim() || null;
    // The route stamped the invoice and an until-paid hold on the records:
    // mirror it, but only when the stamp landed.
    if (body.invoiceStamped !== false) {
      const invoicedIds = new Set(targets.map((r) => r.id));
      setRecords((prev) =>
        prev.map((r) => {
          if (!invoicedIds.has(r.id)) return r;
          const agreed = price(r);
          return {
            ...r,
            paypal_invoice_id: invoiceId,
            hold_buyer: buyer,
            hold_until: body.holdUntil ?? r.hold_until,
            negotiated_price: agreed !== Number(r.price) ? agreed : null,
          };
        })
      );
    }
    if (body.invoice) upsertInvoiceLocal(body.invoice);
    if (body.placed) applyPlacedOrder(body.placed);
    // Records taken off the deal before invoicing left the order.
    const released = body.placed?.releasedIds?.length ?? 0;

    // The request has been acted on: it's no longer new.
    const req = job.request;
    if (req?.status === "new") {
      const { error } = await supabase
        .from("order_requests")
        .update({ status: "loaded", updated_at: new Date().toISOString() })
        .eq("id", req.id);
      if (!error) {
        setOrderRequests((prev) =>
          prev.map((r) => (r.id === req.id ? { ...r, status: "loaded" } : r))
        );
      }
    }

    const totals = quoteTotals(targets, {
      prices: new Map(targets.map((r) => [r.id, price(r)])),
      credit,
      gearShipping,
    });
    const to = job.channel === "email" ? job.to?.trim() || payEmail : null;
    const text = saleReplyText({
      buyer,
      email: to,
      payUrl,
      invoiced: true,
      lines: totals.lines,
      subtotal: totals.subtotal,
      credit: totals.credit,
      creditNote,
      shipping: totals.shipping,
      shippingDetail: totals.shippingDetail,
      shippingNote: totals.shippingNote,
      total: totals.total,
    });

    let emailed: string | null = null;
    let dm: string | null = null;
    if (to) {
      const photos = job.photos ?? [];
      const ok = await sendShopEmail({
        to,
        subject: req
          ? requestReplySubject(req.ref_code)
          : job.latestIn
            ? replySubject(job.latestIn.subject)
            : "Your Curiouser Records order",
        text,
        requestId: req?.id ?? job.latestIn?.request_id ?? null,
        inReplyTo: job.latestIn?.message_id ?? null,
        messageId: job.latestIn?.id,
        attachments: photos.map(({ url, filename }) => ({ url, filename })),
      });
      if (ok) {
        emailed = to;
        pushToast("success", `Invoice sent. ${to} has the breakdown and the pay link ✓`);
      } else {
        pushToast(
          "info",
          `The invoice is out and PayPal has emailed it to ${payEmail ?? to}, but your own email with the breakdown didn't send.`
        );
      }
    } else if (payUrl) {
      await copyText(text, "Copy this message");
      dm = text;
      pushToast("success", `Invoice made and the message is copied. Paste it to u/${buyer} ✓`);
    } else {
      pushToast(
        "info",
        "The invoice is made, but PayPal didn't hand back the pay link. Use Check PayPal on its card to fetch it."
      );
    }
    if (released > 0) {
      pushToast(
        "info",
        `${released} record${released === 1 ? "" : "s"} you took off this deal ${released === 1 ? "is" : "are"} back on the shop.`
      );
    }
    if (body.warning) pushToast("info", body.warning);
    return { invoiceId, payUrl, emailed, dm };
  }

  return { sendInvoice };
}
