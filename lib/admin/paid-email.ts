import type { SupabaseClient } from "@supabase/supabase-js";
import { ORDERS_ADDRESS, addressOf, emailConfigured, emailFrom, sendEmail } from "../email.ts";
import { itemName } from "../items.ts";
import { EMAIL_RE } from "../order-request.ts";
import { fetchShippingPause, formatShipDay } from "../shipping-pause.ts";
import { orderEmailSubject, paymentReceivedText } from "./messages.ts";

// "Got your payment", sent to an email buyer the moment PayPal reports
// their invoice paid, so nobody has to open the admin to say thank you.
// Called by the PayPal webhook and by the admin's own PayPal check, right
// after either one settles the sale. Whichever gets there first sends it:
// a note already filed against the order means the buyer has been told.
//
// It is the same note the Sell page's "Send thank-you" button sends, under
// the same subject as the buyer's request, and it is saved as an outbound
// message on the order so the admin shows it. Reddit buyers have no
// address on the order and get nothing here; their card offers a DM to
// paste instead.
//
// Nothing here throws. The sale is already saved, and a thank-you that
// didn't go shows on the Sell page as a button.

export type Thanked = "sent" | "skipped" | "failed";

export async function thankBuyer(supabase: SupabaseClient, orderId: number): Promise<Thanked> {
  try {
    if (!emailConfigured()) return "skipped";
    const { data: order, error } = await supabase
      .from("orders")
      .select("id, buyer_username, buyer_email, request_id, status")
      .eq("id", orderId)
      .maybeSingle();
    if (error || !order) return "skipped";
    const to = String(order.buyer_email ?? "").trim().toLowerCase();
    if (order.status !== "paid" || !to || !EMAIL_RE.test(to)) return "skipped";

    const { data: already } = await supabase
      .from("shop_messages")
      .select("id")
      .eq("direction", "out")
      .eq("order_id", orderId)
      .limit(1);
    if (already && already.length > 0) return "skipped";

    const requestId = (order.request_id as number | null) ?? null;
    const [{ data: recs }, pause, { data: request }, { data: lastIn }] = await Promise.all([
      supabase
        .from("records")
        .select("artist, title")
        .eq("order_id", orderId)
        .eq("sold", true)
        .order("artist")
        .order("title"),
      fetchShippingPause(supabase),
      requestId != null
        ? supabase.from("order_requests").select("ref_code").eq("id", requestId).maybeSingle()
        : Promise.resolve({ data: null }),
      // Their newest mail about the request, so the note threads under it.
      requestId != null
        ? supabase
            .from("shop_messages")
            .select("message_id")
            .eq("direction", "in")
            .eq("request_id", requestId)
            .not("message_id", "is", null)
            .order("received_at", { ascending: false })
            .limit(1)
        : Promise.resolve({ data: [] }),
    ]);

    const subject = orderEmailSubject((request as { ref_code?: string } | null)?.ref_code ?? null);
    const text = paymentReceivedText({
      name: order.buyer_username as string,
      titles: ((recs ?? []) as { artist: string; title: string }[]).map((r) =>
        itemName(r.artist, r.title)
      ),
      shipsOn: pause ? formatShipDay(pause.shipsOn) : null,
    });
    const inReplyTo =
      ((lastIn ?? []) as { message_id: string | null }[])[0]?.message_id?.trim() || null;

    const sent = await sendEmail({
      to,
      subject,
      text,
      replyTo: ORDERS_ADDRESS,
      headers: inReplyTo ? { "In-Reply-To": inReplyTo, References: inReplyTo } : undefined,
    });
    if (!sent.ok) {
      console.error("thank-you email failed:", sent.error);
      return "failed";
    }
    const { error: rowError } = await supabase.from("shop_messages").insert({
      direction: "out",
      resend_email_id: sent.id || null,
      in_reply_to: inReplyTo,
      from_email: addressOf(emailFrom()),
      from_name: "Curiouser Records",
      to_email: to,
      subject,
      text_body: text,
      request_id: requestId,
      order_id: orderId,
      status: "archived", // outbound rows are history, not work
      received_at: new Date().toISOString(),
    });
    // The email went; without its row the Sell page would offer to send it
    // again, so say so loudly in the logs.
    if (rowError) console.error("thank-you email sent, but its row failed:", rowError.message);
    return "sent";
  } catch (e) {
    console.error("thank-you email failed:", e instanceof Error ? e.message : e);
    return "failed";
  }
}
