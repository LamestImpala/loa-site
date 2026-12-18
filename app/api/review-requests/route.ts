import type { NextRequest } from "next/server";
import { authorizeJob } from "@/lib/job-auth";
import { emailConfigured, sendEmail } from "@/lib/email";
import { buyerFirstName, ordersToInvite, reviewRequestEmail, reviewUrl } from "@/lib/review";
import { serviceSupabase } from "@/lib/supabase-service";
import { expireTracking, type TrackExpiry } from "@/lib/track-db";
import type { Order, ReviewInvite, Shipment } from "@/lib/supabase";

// Daily on the Vercel cron (vercel.json): email a private review link to
// each buyer whose box arrived a few days ago — or, when tracking never
// said delivered, went out 10 days ago — within 30 days of drop-off (see
// ordersToInvite; /api/delivery-check fills in delivered_at). A sale with
// a box that is coming back, or has a delivery problem, is skipped. Only
// buyers with an email on file — Reddit buyers get their link from "Copy
// review link" in the admin. Combined orders are one sale and get one
// email, so every paid or refunded order is read (not just the ones with
// an email): a sale's other orders decide whether its boxes are all out
// and whether it was already asked. The invite row is written before the
// email so a buyer is never asked twice; a failed send removes it to retry
// tomorrow. ?dry=1 lists who would be emailed without sending.
//
// As the shop's one daily job it also does the daily housekeeping: shopper
// tracking (clicks and page visits) older than a year is deleted, see
// expireTracking. That runs first and on its own, so neither part can stop
// the other; ?dry=1 only counts what would go. Its result is the
// `tracking` field of every answer.
export const maxDuration = 60;

async function expireOldTracking(dry: boolean): Promise<TrackExpiry | { errors: string[] }> {
  try {
    const t = await expireTracking(serviceSupabase(), { dry });
    if (t.errors.length > 0) {
      console.error("review-requests: tracking cleanup failed:", t.errors.join("; "));
    } else if (!dry && t.record_events + t.shop_visits > 0) {
      console.log(
        `review-requests: deleted ${t.record_events} clicks and ${t.shop_visits} visits from before ${t.before}`
      );
    }
    return t;
  } catch (e) {
    const message = e instanceof Error ? e.message : "cleanup failed";
    console.error("review-requests: tracking cleanup failed:", message);
    return { errors: [message] };
  }
}

async function run(req: NextRequest) {
  if (!(await authorizeJob(req))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const dry = req.nextUrl.searchParams.get("dry") === "1";
  const tracking = await expireOldTracking(dry);
  if (!dry && !emailConfigured()) {
    return Response.json({ error: "RESEND_API_KEY is not set", tracking }, { status: 500 });
  }
  try {
    const supabase = serviceSupabase();
    const { data: orders, error: ordersError } = await supabase
      .from("orders")
      .select("id, status, buyer_email, buyer_username, ship_to, combined_into")
      .in("status", ["paid", "refunded"]);
    if (ordersError) throw new Error(ordersError.message);
    const ids = (orders ?? []).map((o) => o.id as number);
    if (ids.length === 0) return Response.json({ dry, due: [], sent: [], failed: [], tracking });

    const [{ data: shipments, error: shipError }, { data: invites, error: invError }] =
      await Promise.all([
        supabase
          .from("shipments")
          .select("order_id, sent_at, mode, delivered_at, tracking_status")
          .in("order_id", ids),
        supabase.from("review_invites").select("order_id").in("order_id", ids),
      ]);
    if (shipError) throw new Error(shipError.message);
    if (invError) throw new Error(invError.message);

    const due = ordersToInvite(
      orders as Pick<Order, "id" | "status" | "buyer_email" | "combined_into">[],
      (shipments ?? []) as Pick<Shipment, "order_id" | "sent_at" | "mode" | "delivered_at" | "tracking_status">[],
      (invites ?? []) as Pick<ReviewInvite, "order_id">[]
    );
    if (dry) return Response.json({ dry, due, sent: [], failed: [], tracking });

    const byId = new Map((orders ?? []).map((o) => [o.id as number, o]));
    const sent: number[] = [];
    const failed: { orderId: number; error: string }[] = [];
    for (const d of due) {
      const { data: invite, error: insertError } = await supabase
        .from("review_invites")
        .insert({ order_id: d.orderId, email: d.email })
        .select("id, token")
        .single();
      if (insertError || !invite) {
        failed.push({ orderId: d.orderId, error: insertError?.message ?? "insert failed" });
        continue;
      }
      const order = byId.get(d.orderId) as Pick<Order, "ship_to" | "buyer_email" | "buyer_username">;
      const result = await sendEmail(
        reviewRequestEmail({
          to: d.email,
          firstName: buyerFirstName(order),
          url: reviewUrl(invite.token as string),
          inPerson: d.inPerson,
        })
      );
      if (!result.ok) {
        await supabase.from("review_invites").delete().eq("id", invite.id);
        failed.push({ orderId: d.orderId, error: result.error });
        continue;
      }
      await supabase
        .from("review_invites")
        .update({ sent_at: new Date().toISOString() })
        .eq("id", invite.id);
      sent.push(d.orderId);
    }
    if (due.length > 0) {
      console.log(
        `review-requests: due ${due.length}, sent ${sent.length}` +
          `${failed.length ? `, failed ${failed.map((f) => `#${f.orderId}: ${f.error}`).join("; ")}` : ""}`
      );
    }
    return Response.json({ dry, due, sent, failed, tracking });
  } catch (e) {
    console.error("review-requests failed:", e instanceof Error ? e.message : e);
    return Response.json(
      { error: e instanceof Error ? e.message : "run failed", tracking },
      { status: 500 }
    );
  }
}

export const GET = run;
export const POST = run;
