import type { Order, ReviewInvite, ShopReview } from "../supabase.ts";
import { kindOf } from "../items.ts";
import { INVITE_AFTER_DELIVERY_DAYS, INVITE_UNTIL_DAYS, reviewDueAt } from "../review.ts";
import { deliveredDay } from "../delivery.ts";
import type { OrderGroup } from "./fulfillment.ts";
import { boxesShipping, saleInvite, type SaleReviewContext } from "./combined.ts";

// What's left on an order once its boxes have gone: ask for a review,
// take the records out of the Discogs collection, and (Reddit buyers)
// post the trade confirmation. Shown as a checklist on the order card;
// "Mark done" closes the order whatever is still open. Pure — no React,
// no Supabase.

export type AfterSaleItem = {
  key: "review" | "discogs" | "reddit";
  label: string;
  // done      the tables show it happened
  // scheduled nothing to do: the daily job emails the review link itself
  // todo      the seller's move
  // manual    can't be seen from here (a Reddit comment) — the seller
  //           ticks it by marking the order done
  state: "done" | "scheduled" | "todo" | "manual";
  detail: string;
};

const DAY = 86_400_000;
const shortDate = (iso: string | number) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

type ReviewCtx = {
  invites: Pick<ReviewInvite, "order_id" | "sent_at" | "used_at" | "created_at">[];
  reviews: Pick<ShopReview, "order_id">[];
  // Set when the order was combined with others: the review is asked
  // once for the whole sale, so its state is the sale's (saleReviewContext).
  sale?: SaleReviewContext | null;
};

export function afterSaleChecklist(
  g: Pick<OrderGroup, "order" | "buyer" | "buyerEmail" | "records" | "shipments">,
  ctx: ReviewCtx,
  now: number = Date.now()
): AfterSaleItem[] {
  const items: AfterSaleItem[] = [];
  const finished = !!g.order?.completed_at;

  // Reviews hang off the order row, so pre-orders sales have none.
  if (g.order) items.push(reviewItem(g.order, g, ctx, now));

  const onDiscogs = g.records.filter(
    (r) => kindOf(r) === "record" && !!r.discogs_release_id
  );
  if (onDiscogs.length > 0) {
    const left = onDiscogs.filter((r) => !r.discogs_removed).length;
    items.push({
      key: "discogs",
      label: "Removed from Discogs",
      state: left === 0 ? "done" : "todo",
      detail:
        left === 0
          ? onDiscogs.length === 1
            ? "out of your collection"
            : `all ${onDiscogs.length} out of your collection`
          : `${left} still in your collection`,
    });
  }

  // The swap bot only counts a new comment on the sale thread, which the
  // admin can't see — so this one is the seller's word.
  if (!g.buyerEmail && g.buyer) {
    items.push({
      key: "reddit",
      label: "Trade confirmed on Reddit",
      state: finished ? "done" : "manual",
      detail: finished ? "marked done" : "copy the confirmation, post it on the sale thread",
    });
  }
  return items;
}

function reviewItem(
  order: Order,
  g: Pick<OrderGroup, "buyerEmail" | "shipments">,
  ctx: ReviewCtx,
  now: number
): AfterSaleItem {
  const base = { key: "review" as const, label: "Review asked" };
  const sale = ctx.sale ?? null;
  const ids = sale ? sale.orderIds : [order.id];
  if (ctx.reviews.some((r) => r.order_id != null && ids.includes(r.order_id))) {
    return { ...base, state: "done", detail: "review received" };
  }
  const invite = saleInvite(ctx.invites, ids);
  if (invite) {
    return {
      ...base,
      state: "done",
      detail: invite.used_at
        ? "review received"
        : invite.sent_at
          ? `emailed ${shortDate(invite.sent_at)}`
          : `link copied ${shortDate(invite.created_at)}`,
    };
  }
  // Email buyers get the link from the daily job a few days after the last
  // box arrived (or INVITE_AFTER_DAYS after it left, when tracking never
  // says delivered) — as long as that day is still inside its window.
  // A combined sale is asked once, counted from its last box — so it waits
  // while another of its orders still has a box at home.
  if (sale?.unsent) {
    return { ...base, state: "scheduled", detail: "waits for the combined order's box to go" };
  }
  const email = sale ? sale.email : !!g.buyerEmail;
  const shipping = sale
    ? {
        lastSent: sale.lastSent,
        lastArrived: sale.lastArrived,
        mailed: sale.mailed,
        notArriving: sale.notArriving,
      }
    : boxesShipping(g.shipments.filter((s) => !!s.sent_at));
  // A box on its way back, or with a delivery problem: nobody is asked
  // (the job skips the sale too) until tracking says delivered or the
  // box is packed again.
  if (shipping.notArriving) {
    return { ...base, state: "scheduled", detail: "on hold: a box hasn't reached the buyer" };
  }
  const sentAt = shipping.lastSent ? Date.parse(shipping.lastSent) : 0;
  // "delivered Nov 27" once tracking has said so; a hand-over says nothing.
  const landed =
    shipping.lastArrived && shipping.mailed ? `delivered ${deliveredDay(shipping.lastArrived)}` : null;
  const dueAt = reviewDueAt({ lastSent: shipping.lastSent, lastArrived: shipping.lastArrived });
  if (email && sentAt > 0 && dueAt != null && now <= sentAt + INVITE_UNTIL_DAYS * DAY) {
    return {
      ...base,
      state: "scheduled",
      detail: landed
        ? `${landed} · emails itself ${shortDate(dueAt)}`
        : shipping.mailed
          ? `emails itself by ${shortDate(dueAt)} — ${INVITE_AFTER_DELIVERY_DAYS} days after delivery if sooner`
          : `emails itself ${shortDate(dueAt)}`,
    };
  }
  return {
    ...base,
    state: "todo",
    detail: email
      ? "the automatic email didn't go — copy a link"
      : landed
        ? `${landed} — copy a review DM`
        : "copy a review DM",
  };
}

// The items still waiting on the seller — what "Mark done" warns about.
export function openAfterSale(items: AfterSaleItem[]): AfterSaleItem[] {
  return items.filter((i) => i.state === "todo");
}
