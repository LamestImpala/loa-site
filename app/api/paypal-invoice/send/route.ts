import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/job-auth";
import { mirrorInvoice } from "@/lib/admin/invoices-db";
import { statusAfterSend } from "@/lib/invoice-sent";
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

  try {
    const outcome = await sendExistingInvoice(id);
    if (outcome.kind === "closed") {
      return NextResponse.json(
        {
          error: `PayPal says this invoice is ${outcome.status}, so there is nothing to send. Press Check PayPal on its card.`,
        },
        { status: 409 }
      );
    }
    const payment = await getInvoicePayment(id);
    // PayPal has just taken the send: a read that still says DRAFT is
    // behind, and saving it would leave the card saying "not sent".
    if (outcome.kind === "sent") payment.status = statusAfterSend(payment.status);
    const { invoice, heldIds } = await mirrorInvoice(supabase, id, payment);
    return NextResponse.json({
      invoiceId: id,
      status: payment.status,
      sent: true,
      sentNow: outcome.kind === "sent",
      recipientViewUrl: invoice.recipient_view_url ?? null,
      invoice,
      heldIds,
    });
  } catch (e) {
    console.error("paypal-invoice send failed:", e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "PayPal request failed" },
      { status: 502 }
    );
  }
}
