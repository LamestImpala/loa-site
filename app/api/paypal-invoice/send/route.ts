import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/job-auth";
import { mirrorInvoice } from "@/lib/admin/invoices-db";
import { sendNow } from "@/lib/invoice-sent";
import { getInvoicePayment, paypalConfigured, sendExistingInvoice } from "@/lib/paypal";

// "Send it now" on a Sell card: PayPal made an invoice but did not send
// it, so it sits there as a draft. Admin only.
//
//   POST ?id=INV2-…  — send that same invoice through PayPal, then mirror
//     its status and pay link onto the `invoices` row, as Check PayPal
//     does. It never makes an invoice. An invoice already sent from
//     PayPal's own site is not sent again: its row is brought up to date
//     and the answer still says sent, so the buyer's message can go. A
//     paid, part paid, refunded or cancelled invoice is refused (409).
//     Only an invoice an open order here is on can be sent (404
//     otherwise). The steps are `sendNow` in lib/invoice-sent.ts.

function invoiceIdFrom(req: NextRequest): string | null {
  const id = req.nextUrl.searchParams.get("id")?.trim() ?? "";
  return /^[A-Z0-9-]{6,64}$/i.test(id) ? id : null;
}

export async function POST(req: NextRequest) {
  const supabase = await requireAdmin(req);
  if (!supabase) {
    return NextResponse.json({ error: "Not authorized" }, { status: 401 });
  }
  if (!paypalConfigured()) {
    return NextResponse.json(
      { error: "PayPal credentials are not configured on the server" },
      { status: 500 }
    );
  }
  const id = invoiceIdFrom(req);
  if (!id) {
    return NextResponse.json({ error: "Invalid invoice id" }, { status: 400 });
  }

  // The button lives on the card of an invoiced order, so the invoice must
  // be one such an order is on: not any invoice in the PayPal account.
  const { data: owners, error: ownerError } = await supabase
    .from("orders")
    .select("id")
    .eq("paypal_invoice_id", id)
    .eq("status", "invoiced")
    .limit(1);
  if (ownerError) {
    return NextResponse.json({ error: ownerError.message }, { status: 502 });
  }
  if (!owners || owners.length === 0) {
    return NextResponse.json(
      { error: "No open order here is on that invoice." },
      { status: 404 }
    );
  }

  try {
    const result = await sendNow(id, {
      send: sendExistingInvoice,
      read: getInvoicePayment,
      mirror: (invoiceId, payment) => mirrorInvoice(supabase, invoiceId, payment),
    });
    if (result.kind === "closed") {
      return NextResponse.json(
        {
          error: `PayPal says this invoice is ${result.status}, so there is nothing to send. Press Check PayPal on its card.`,
        },
        { status: 409 }
      );
    }
    return NextResponse.json({
      invoiceId: id,
      status: result.status,
      sent: true,
      sentNow: result.sentNow,
      recipientViewUrl: result.recipientViewUrl,
      invoice: result.invoice,
      warning: result.warning,
    });
  } catch (e) {
    console.error("paypal-invoice send failed:", e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "PayPal request failed" },
      { status: 502 }
    );
  }
}
