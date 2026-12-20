"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { itemName, itemSpecShort } from "@/lib/items";
import type { DbRecord } from "@/lib/supabase";
import { matchLines, parseOrderText, recordFlags } from "@/lib/order-parse";
import type { Deal } from "@/lib/admin/deals";
import {
  dealTerms,
  dealTotal,
  invoiceBlocker,
  invoiceMessage,
  invoiceRecords,
  offerMessage,
  offeredRecords,
  reminderMessage,
  thanksMessage,
} from "@/lib/admin/deal-text";
import { HOLD_HOURS, holdExpiry } from "@/lib/admin/orders";
import { bodyText, replySubject, requestReplySubject, threadFor } from "@/lib/admin/messages";
import { offerText, requestProgress, salePrice } from "@/lib/admin/sales";
import { buyerLabel } from "@/lib/admin/buyers";
import { payLinkOf, unsentHint } from "@/lib/invoice-sent";
import type { PhotoAttachment } from "@/lib/admin/attachments";
import { useAdmin } from "../_shell/admin-provider";
import { BuyerField } from "../_shell/buyer-field";
import { paypalInvoiceFetch, usePaypalCheck } from "../_shell/paypal-check";
import { Pill } from "../_shell/primitives";
import { markSaid, markThanked } from "../_shell/sale-flags";
import { buttonClass, primaryButtonClass, timeAgo, useCopied } from "../_shell/ui";
import { ReplyBox, Thread, photoNote, useMail } from "./messages";
import { useInvoice } from "./use-invoice";

// One sale, start to finish, on one card: who wants what, what was said,
// where it stands, and one main button for whatever comes next. The card
// is the same from the buyer's request to the paid order; only its main
// button changes: Send invoice, Reply, Send reminder, Offer it to the
// next buyer, Send thank-you. Anything rarer sits under More, and a
// change to the deal itself opens Adjust. An invoice PayPal made but did
// not send is its own state: the card says the buyer has had nothing, and
// its main button is Send it now.

const linkButton =
  "text-xs text-neutral-400 underline underline-offset-2 transition hover:text-white disabled:opacity-40";

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
const firstName = (s: string) => s.trim().split(/\s+/)[0] ?? "";

type Row = {
  id: number;
  name: string;
  spec: string;
  price: number;
  listed: number;
  flags: string[];
};

// The lines of a card: what the buyer asked for or what their order
// covers, each at the price they'd pay.
function rowsFor(deal: Deal, byId: Map<number, DbRecord>): Row[] {
  const ofRecord = (r: DbRecord, price: number): Row => ({
    id: r.id,
    name: itemName(r.artist, r.title),
    spec: itemSpecShort(r),
    price,
    listed: Number(r.price),
    flags: [],
  });
  if (deal.paid) {
    return deal.paid.recs.map((r) => ofRecord(r, Number(r.sold_price ?? r.price)));
  }
  const o = deal.open;
  const req = deal.request;
  if (!req || deal.stage === "invoiced") {
    return (o?.recs ?? []).map((r) => ofRecord(r, salePrice(r)));
  }
  const mine = new Set([...(deal.standing?.held ?? []), ...(deal.standing?.lapsed ?? [])]);
  const asked = new Set(req.items.map((it) => it.id));
  return [
    ...req.items.map((it) => {
      const r = byId.get(it.id);
      return {
        id: it.id,
        name: itemName(it.artist, it.title),
        spec: itemSpecShort(it),
        price: r ? salePrice(r) : Number(it.price),
        listed: r ? Number(r.price) : Number(it.price),
        // Their own hold is said once, in the pill above.
        flags: r
          ? recordFlags(mine.has(r.id) ? { ...r, hold_until: null } : r, Number(it.price))
          : ["no longer in the system"],
      };
    }),
    // Added while adjusting: on their order, not in what they first asked for.
    ...(o?.recs ?? []).filter((r) => !asked.has(r.id)).map((r) => ofRecord(r, salePrice(r))),
  ];
}

// Where the sale stands, in four steps.
function Steps({ at }: { at: number }) {
  const names = ["Requested", "Invoiced", "Paid", "Shipped"];
  return (
    <ol aria-label="Where this sale stands" className="mt-3 flex items-center gap-1.5 text-xs">
      {names.map((n, i) => (
        <li key={n} className="flex items-center gap-1.5">
          {i > 0 ? <span aria-hidden className="h-px w-4 bg-white/20" /> : null}
          <span
            aria-hidden
            className={`h-2 w-2 rounded-full border ${
              i < at
                ? "border-emerald-400 bg-emerald-400"
                : i === at
                  ? "border-white bg-white ring-2 ring-white/20"
                  : "border-neutral-600"
            }`}
          />
          <span
            aria-current={i === at ? "step" : undefined}
            className={i === at ? "text-white" : i < at ? "text-neutral-400" : "text-neutral-600"}
          >
            {n}
          </span>
        </li>
      ))}
    </ol>
  );
}

type MenuItem = { label: string; onClick: () => void; danger?: boolean; title?: string };

// The rarely-needed actions, behind one button.
function MoreMenu({ who, items, disabled }: { who: string; items: MenuItem[]; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  if (items.length === 0) return null;
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        className={buttonClass}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`More for ${who}`}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
      >
        More
      </button>
      {open ? (
        <ul
          role="menu"
          className="absolute bottom-full right-0 z-20 mb-1.5 min-w-56 rounded-xl border border-white/20 bg-neutral-900 p-1.5 shadow-2xl"
        >
          {items.map((it) => (
            <li key={it.label} role="none">
              <button
                type="button"
                role="menuitem"
                title={it.title}
                onClick={() => {
                  setOpen(false);
                  it.onClick();
                }}
                className={`block w-full rounded-lg px-3 py-2 text-left text-sm transition hover:bg-white/10 ${
                  it.danger ? "text-red-300" : "text-white"
                }`}
              >
                {it.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function DealCard({
  deal,
  shipsOn,
  onAdjust,
  onStartSale,
}: {
  deal: Deal;
  shipsOn: string | null; // the shipping-pause day, for the thank-you
  onAdjust: (deal: Deal) => Promise<void>; // open this deal in the Adjust drawer
  onStartSale: (deal: Deal) => Promise<void>; // a loose email: read it into a new sale
}) {
  const {
    supabase,
    records,
    byId,
    messages,
    sentMessages,
    setMessages,
    setRecords,
    setInvoices,
    setOrders,
    setOrderRequests,
    sendShopEmail,
    closeRequest,
    releaseOrder,
    placeOrder,
    markRecordsSold,
    renameBuyer,
    confirm,
    pushToast,
    copyText,
  } = useAdmin();
  const mail = useMail();
  const { sendInvoice } = useInvoice();
  const { checkInvoice, checkingAll, checkingOrderId } = usePaypalCheck();
  const { isCopied, flash } = useCopied();
  const [busy, setBusy] = useState<string | null>(null);
  const [replyOpen, setReplyOpen] = useState(false);
  const [preview, setPreview] = useState(false);
  // A message copied for a Reddit buyer, kept on the card until it's pasted.
  const [handed, setHanded] = useState<{ text: string; handle: string } | null>(null);

  const { request: req, open: o, paid: p } = deal;
  const byEmail = deal.channel === "email";
  const terms = dealTerms(deal);
  const total = dealTotal(deal);
  const inv = o?.invoice ?? null;
  // PayPal made the invoice but never sent it. Its link is not offered
  // while it is a draft: the buyer has nothing to open yet.
  const unsent = deal.unsent;
  const payUrl = unsent ? null : payLinkOf(inv);
  const inbound = deal.thread.filter((m) => m.direction === "in");
  const who = byEmail
    ? deal.buyer || deal.email || "this buyer"
    : deal.buyer
      ? `u/${deal.buyer}`
      : "this buyer";
  const rows = rowsFor(deal, byId);
  const blocker = deal.stage === "open" && terms.recs.length > 0 ? invoiceBlocker(deal) : null;
  const checking = o != null && checkingOrderId === o.order.id;
  const locked = busy !== null || checking;
  const next = deal.nextInLine;
  const nextWho = next
    ? next.channel === "email"
      ? next.buyer_name || next.buyer_email || "the next buyer"
      : next.buyer_username
        ? `u/${next.buyer_username}`
        : "the next buyer"
    : "";
  const subject = req
    ? requestReplySubject(req.ref_code)
    : deal.latestIn
      ? replySubject(deal.latestIn.subject)
      : "Your Curiouser Records order";
  const progress = req ? requestProgress(req, byId) : null;
  const partlySold = !!progress && progress.sold > 0 && progress.sold < progress.total;

  // Photos offered on a reply: the sale's records, or for a loose email
  // the ones its latest message names.
  const replyRecords = useMemo(() => {
    if (!replyOpen) return [] as DbRecord[];
    if (deal.sellable.length > 0 || !deal.latestIn) return deal.sellable;
    return matchLines(parseOrderText(bodyText(deal.latestIn)), records).flatMap((row) =>
      row.status === "matched" && row.match ? [row.match] : []
    );
  }, [replyOpen, deal.sellable, deal.latestIn, records]);

  async function act(name: string, fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(name);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  }

  // A message that can't be sent from here: copy it and keep it in view.
  async function handOver(text: string, handle: string, title: string) {
    await copyText(text, title);
    setHanded({ text, handle });
  }

  // --- The main buttons ---

  // `draftId` finishes an invoice PayPal made but did not send: that same
  // invoice is sent, then the message goes as usual. Never a second one.
  const invoice = (draftId?: string) =>
    act(draftId ? "send" : "invoice", async () => {
      if (blocker) return onAdjust(deal);
      const sent = await sendInvoice({
        draftId,
        // A draft's message lists what that invoice covers, not a record
        // left on the order from before it.
        recs: draftId ? invoiceRecords(terms.recs, draftId, inv?.record_ids) : terms.recs,
        buyer: terms.buyer,
        channel: terms.channel,
        payEmail: terms.payEmail,
        prices: terms.prices,
        credit: terms.credit,
        creditNote: terms.creditNote,
        gearShipping: terms.gearShipping,
        request: req,
        latestIn: deal.latestIn,
        to: deal.email,
      });
      if (sent?.dm) setHanded({ text: sent.dm, handle: terms.buyer });
      // The buyer has only now been told, however old the draft is: start
      // the day's wait before a reminder from here.
      if (draftId && sent) markSaid(deal.key);
    });
  const sendDraft = () => {
    const id = o?.order.paypal_invoice_id;
    if (id) void invoice(id);
  };

  // The subject carries the ref code, so the buyer's answer files back to
  // this sale; In-Reply-To threads it under their last message.
  async function sendReply(text: string, photos: PhotoAttachment[]) {
    const to = deal.email;
    if (!to) return false;
    const latest = deal.latestIn;
    const ok = await sendShopEmail({
      to,
      subject,
      text,
      requestId: req?.id ?? latest?.request_id ?? null,
      inReplyTo: latest?.message_id ?? null,
      messageId: latest?.id,
      attachments: photos.map(({ url, filename }) => ({ url, filename })),
    });
    if (!ok) return false;
    if (latest) {
      setMessages((prev) =>
        prev.map((x) => (x.id === latest.id ? { ...x, status: "replied" } : x))
      );
    }
    // Anything older they wrote has been seen too.
    void mail.markRead(inbound.filter((m) => m.id !== latest?.id));
    setReplyOpen(false);
    pushToast("success", `Reply sent to ${to}${photoNote(photos)} ✓`);
    return true;
  }

  const remind = () =>
    act("remind", async () => {
      const text = reminderMessage(deal);
      if (byEmail && deal.email) {
        const ok = await sendShopEmail({
          to: deal.email,
          subject,
          text,
          requestId: req?.id ?? null,
          inReplyTo: deal.latestIn?.message_id ?? null,
        });
        if (!ok) return;
        pushToast("success", `Reminder sent to ${deal.email} ✓`);
      } else {
        await handOver(text, terms.buyer, "Copy this reminder");
        pushToast("success", "Reminder copied. Paste it into your chat ✓");
      }
      markSaid(deal.key);
    });

  // The hold ran out and someone else asked for the same records: let
  // this sale go, hold the records for the next buyer, and tell them.
  const offer = () =>
    act("offer", async () => {
      if (!next) return;
      const wanted = offeredRecords(deal, next);
      if (wanted.length === 0) return;
      const nextEmail = next.channel === "email" ? next.buyer_email : null;
      const nextName =
        next.channel === "email"
          ? next.buyer_name || next.buyer_email || ""
          : next.buyer_username || "";
      if (o && !(req && o.order.request_id === req.id)) {
        if (!(await releaseOrder(o.order, { quiet: true }))) return;
      }
      if (req && !(await closeRequest(req, "dismissed", { release: true, quiet: true }))) return;

      // One conditional write claims whatever is still free, the same way
      // a shop request places its hold.
      const nowIso = new Date().toISOString();
      const until = holdExpiry();
      const { data: claimed, error } = await supabase
        .from("records")
        .update({
          hold_buyer: nextName,
          hold_until: until,
          negotiated_price: null,
          updated_at: nowIso,
        })
        .in(
          "id",
          wanted.map((r) => r.id)
        )
        .eq("sold", false)
        .is("paypal_invoice_id", null)
        .or(`hold_until.is.null,hold_until.lt."${nowIso}"`)
        .select("id");
      if (error) {
        pushToast(
          "error",
          `${who}'s sale is closed, but the hold for ${nextWho} didn't save: ${error.message}`
        );
        return;
      }
      const heldIds = new Set(((claimed ?? []) as { id: number }[]).map((r) => r.id));
      const held = wanted.filter((r) => heldIds.has(r.id));
      if (held.length === 0) {
        pushToast(
          "info",
          `${who}'s sale is closed, but those records were no longer free, so nothing was offered.`
        );
        return;
      }
      const hold = { hold_buyer: nextName, hold_until: until, negotiated_price: null };
      setRecords((prev) =>
        prev.map((r) => (heldIds.has(r.id) ? { ...r, ...hold, order_id: null } : r))
      );
      await placeOrder(
        held.map((r) => ({ ...r, ...hold, order_id: null })),
        nextName,
        "held",
        nextEmail ? { buyer_email: nextEmail } : undefined,
        next.id
      );
      if (next.status === "new") {
        const { error: seenError } = await supabase
          .from("order_requests")
          .update({ status: "loaded", updated_at: nowIso })
          .eq("id", next.id);
        if (!seenError) {
          setOrderRequests((prev) =>
            prev.map((r) => (r.id === next.id ? { ...r, status: "loaded" } : r))
          );
        }
      }

      const text = offerText({
        buyer: next.channel === "email" ? next.buyer_name || "" : next.buyer_username || "",
        email: nextEmail,
        titles: held.map((r) => itemName(r.artist, r.title)),
        holdHours: HOLD_HOURS,
      });
      const what = `${held.length === 1 ? "It's" : "They're"} on hold for them for ${HOLD_HOURS} hours`;
      if (nextEmail) {
        const theirs = threadFor(next, messages, sentMessages);
        const latest = [...theirs].reverse().find((m) => m.direction === "in") ?? null;
        const ok = await sendShopEmail({
          to: nextEmail,
          subject: requestReplySubject(next.ref_code),
          text,
          requestId: next.id,
          inReplyTo: latest?.message_id ?? null,
        });
        pushToast(
          ok ? "success" : "info",
          ok
            ? `Offered to ${nextWho}. ${what}, and ${who}'s sale is closed ✓`
            : `${what}, but the email to ${nextWho} didn't send. Write to them from their card.`
        );
      } else {
        await copyText(text, `Copy this message for ${nextWho}`);
        markSaid(`request-${next.id}`);
        pushToast(
          "success",
          `${what}. The message for ${nextWho} is copied: paste it into your chat ✓`
        );
      }
    });

  const thank = () =>
    act("thank", async () => {
      if (!p) return;
      const text = thanksMessage(deal, shipsOn);
      if (byEmail && deal.email) {
        const ok = await sendShopEmail({ to: deal.email, text, orderId: p.order.id });
        if (ok) pushToast("success", `Thank-you sent to ${deal.email} ✓`);
      } else {
        await handOver(text, deal.buyer, "Copy this thank-you");
        markThanked(p.order.id);
        pushToast("success", "Thank-you copied. Paste it into your chat ✓");
      }
    });

  // File the sale away. A live hold is asked about first; one that
  // already ran out has nothing left to release.
  const close = () =>
    act("close", async () => {
      if (req) {
        const sold = (progress?.sold ?? 0) > 0;
        const closed = await closeRequest(req, sold ? "completed" : "dismissed", {
          release: deal.lapsed,
        });
        // A lapsed hold filed under the buyer's name rather than the
        // request would be left behind as a card of its own.
        if (closed && o && o.expired && o.order.request_id !== req.id) {
          await releaseOrder(o.order, { quiet: true });
        }
        return;
      }
      if (o) {
        if (
          !o.expired &&
          !(await confirm(
            `Release ${o.recs.length} record${o.recs.length === 1 ? "" : "s"} held for ${buyerLabel(o.buyer, o.order.buyer_email, "?")}? ${plural(o.recs.length, "It goes", "They go")} back on the shop right away.`,
            "Release hold"
          ))
        )
          return;
        await releaseOrder(o.order);
        return;
      }
      if (deal.loose) await mail.archive(inbound, who);
    });

  // --- The rarer ones, under More ---

  // Cancel on PayPal, end the order, and put the records back on the shelf.
  async function cancelInvoice(question: string, label: string): Promise<boolean> {
    const id = o?.order.paypal_invoice_id;
    if (!o || !id) return false;
    if (!(await confirm(question, label))) return false;
    try {
      const body = await paypalInvoiceFetch(supabase, id, "DELETE");
      const released = new Set<number>(body.releasedIds ?? []);
      const cancelled = new Set<number>([
        o.order.id,
        ...((body.cancelledOrderIds ?? []) as number[]),
      ]);
      const now = new Date().toISOString();
      // A message copied for the old invoice carries a link that is dead now.
      setHanded(null);
      setInvoices((prev) =>
        prev.map((i) =>
          i.paypal_invoice_id === id
            ? { ...i, status: "CANCELLED", cancelled_at: now, updated_at: now }
            : i
        )
      );
      setRecords((prev) =>
        prev.map((r) =>
          released.has(r.id)
            ? { ...r, paypal_invoice_id: null, hold_buyer: null, hold_until: null, order_id: null }
            : r
        )
      );
      setOrders((prev) =>
        prev.map((x) =>
          cancelled.has(x.id) && x.status !== "paid" ? { ...x, status: "cancelled" } : x
        )
      );
      return true;
    } catch (e) {
      pushToast("error", e instanceof Error ? e.message : "Cancel failed");
      return false;
    }
  }

  const cancelAndRelease = () =>
    act("cancel", async () => {
      if (!o) return;
      const n = o.recs.length;
      const ok = await cancelInvoice(
        unsent
          ? `Delete the unsent invoice for ${who} on PayPal and put ${n} record${n === 1 ? "" : "s"} back on the shop? ${who} was never sent it.`
          : `Cancel the invoice for ${who} on PayPal and put ${n} record${n === 1 ? "" : "s"} back on the shop? Their pay link stops working.`,
        unsent ? "Delete invoice" : "Cancel invoice"
      );
      if (ok) pushToast("success", `Invoice cancelled. ${n} record${n === 1 ? " is" : "s are"} back on the shop.`);
    });

  // An invoice can't be edited once it's out: cancel it, then put the
  // same deal in Adjust to send a fresh one.
  const changeDeal = () =>
    act("change", async () => {
      const ok = await cancelInvoice(
        unsent
          ? `To change this deal, the unsent invoice for ${who} is deleted on PayPal first. You then adjust it and send a fresh invoice. Go ahead?`
          : `To change this deal, the invoice ${who} has is cancelled first and their pay link stops working. You then adjust it and send a fresh invoice. Go ahead?`,
        unsent ? "Delete and adjust" : "Cancel and adjust"
      );
      if (ok) await onAdjust(deal);
    });

  const markPaid = () =>
    act("paid", async () => {
      if (!o || o.recs.length === 0) return;
      if (
        !(await confirm(
          `Mark ${o.recs.length} record${o.recs.length > 1 ? "s" : ""} sold to ${buyerLabel(o.buyer, o.order.buyer_email, "?")} for $${o.totals.subtotal}${
            o.totals.credit > 0 ? ` less a $${o.totals.credit} credit` : ""
          }? Use this when they paid outside PayPal.${
            deal.stage === "invoiced" ? " The PayPal invoice stays open until you cancel it." : ""
          }`,
          "Mark paid"
        ))
      )
        return;
      await markRecordsSold(o.recs, o.buyer);
    });

  async function copyPayLink() {
    if (payUrl && (await copyText(payUrl, "Copy the pay link"))) flash("link");
  }
  async function copyInvoiceMessage() {
    if (await copyText(invoiceMessage(deal, payUrl), "Copy this message")) flash("message");
  }
  async function copyRef() {
    if (req && (await copyText(req.ref_code, "Copy the ref code"))) flash("ref");
  }

  // --- What the card shows ---

  const pills: React.ReactNode[] = [
    <Pill key="channel" tone={byEmail ? "sky" : "neutral"}>
      {byEmail ? "email" : "reddit"}
    </Pill>,
  ];
  if (deal.stage === "paid" && p) {
    pills.push(
      <Pill key="paid" tone="green">
        paid {timeAgo(p.paidAt)}
      </Pill>
    );
  } else {
    if (deal.isNew) pills.push(<Pill key="new" tone="amber">new</Pill>);
    if (deal.unread > 0) {
      pills.push(
        <Pill key="unread" tone="amber">
          {deal.unread} new message{deal.unread === 1 ? "" : "s"}
        </Pill>
      );
    } else if (deal.wroteLast) {
      pills.push(<Pill key="wrote" tone="amber">wrote back</Pill>);
    } else if (deal.lastOut) {
      pills.push(<Pill key="replied">you wrote {timeAgo(deal.lastOut.received_at)}</Pill>);
    }
    if (deal.stage === "invoiced") {
      pills.push(
        unsent ? (
          <Pill key="invoiced" tone="amber">
            invoice not sent · held
          </Pill>
        ) : (
          <Pill key="invoiced" tone="green">
            invoice sent · held until paid
          </Pill>
        )
      );
      if (deal.stale && o && !unsent) {
        pills.push(
          <Pill key="stale" tone="amber">
            unpaid since {timeAgo(inv?.created_at ?? o.order.created_at).replace(" ago", "")}
          </Pill>
        );
      }
    } else if (deal.lapsed) {
      pills.push(<Pill key="lapsed" tone="amber">hold ran out</Pill>);
    } else if (deal.holdHoursLeft != null) {
      pills.push(
        <Pill key="hold" tone="green">
          on hold · {deal.holdHoursLeft}h left
        </Pill>
      );
    } else if (deal.standing && deal.standing.held.length > 0) {
      pills.push(<Pill key="hold" tone="green">on hold for them</Pill>);
    }
    if (deal.standing && deal.standing.waiting.length > 0) {
      pills.push(
        <span
          key="line"
          title="Another buyer has it. The shop told this one it's pending sale and that you'll let them know if it falls through."
        >
          <Pill tone="amber">
            next in line
            {deal.standing.waiting.length < (req?.record_ids.length ?? 0)
              ? ` for ${deal.standing.waiting.length}`
              : ""}
          </Pill>
        </span>
      );
    }
    if (partlySold && progress) {
      pills.push(
        <Pill key="part" tone="amber">
          {progress.sold} of {progress.total} sold
        </Pill>
      );
    }
  }

  const n = terms.recs.length;
  let hint: { text: React.ReactNode; tone?: "warn" | "ok" } | null = null;
  if (deal.stage === "paid") {
    const pick = (
      <Link href="/admin/pick" className="underline underline-offset-2 hover:text-white">
        on the pick list
      </Link>
    );
    hint = deal.thanked
      ? {
          tone: "ok",
          text: (
            <>
              ✓ {byEmail ? "They've had their thank-you email" : "Thank-you copied for them"} ·{" "}
              {pick}
            </>
          ),
        }
      : byEmail
        ? { text: <>The thank-you email hasn&rsquo;t gone out yet. Already {pick}.</> }
        : {
            text: (
              <>
                Reddit can&rsquo;t be messaged for you, so the thank-you is ready to paste.
                Already {pick}.
              </>
            ),
          };
  } else if (deal.stage === "invoiced") {
    if (o && o.recs.length === 0) {
      hint = {
        tone: "warn",
        text: "No records are left on this invoice: they sold or moved elsewhere. Cancel it, or Check PayPal to close it as paid.",
      };
    } else if (unsent) {
      hint = { tone: "warn", text: unsentHint({ who, count: o?.recs.length ?? n, byEmail }) };
    } else if (deal.move === "buyer") {
      hint = {
        text: byEmail
          ? "Nothing to do. PayPal tells the shop the moment it's paid, and the thank-you email goes out by itself."
          : "Nothing to do. PayPal tells the shop the moment it's paid, and this card comes back with a thank-you to paste.",
      };
    } else if (deal.next === "remind") {
      hint = { text: "Still unpaid, and nothing has been said for a day. A short reminder usually settles it either way." };
    }
  } else if (deal.lapsed && next) {
    hint = {
      tone: "warn",
      text: `${who} never paid and the hold ran out. ${nextWho} asked for ${plural(offeredRecords(deal, next).length, "it", "them")} too and was told they're next in line.`,
    };
  } else if (deal.lapsed) {
    hint = {
      tone: "warn",
      text:
        deal.next === "close"
          ? `The hold ran out and ${who} never answered, so ${plural(n, "it's", "they're")} back on the shop.`
          : `The hold ran out, so ${plural(n, "it's", "they're")} back on the shop. Invoicing holds ${plural(n, "it", "them")} again until paid.`,
    };
  } else if (deal.next === "invoice" && blocker) {
    hint = { tone: "warn", text: `${blocker} Adjust opens the deal so you can.` };
  } else if (deal.next === "invoice" && deal.move === "buyer") {
    hint = {
      text: req
        ? "You wrote last. It comes back to you when they answer, or when the hold runs out."
        : "You put this on hold for them. Invoice when they say yes; it comes back to you when the hold runs out.",
    };
  } else if (deal.next === "invoice" && !byEmail) {
    hint = {
      text: "Their messages are in your Reddit chat. If you agreed a different price there, use Adjust first.",
    };
  } else if (deal.next === "none" && deal.standing && deal.standing.waiting.length > 0) {
    hint = {
      text: "Another buyer has it for now. This card comes back to you if that sale falls through.",
    };
  } else if (deal.next === "close" && req) {
    hint = { text: "Nothing they asked for is still for sale." };
  }

  // The message the main button sends, shown before it goes.
  const usualPreview: [string, string] | null =
    deal.stage === "paid"
      ? deal.thanked
        ? deal.lastOut
          ? ["The thank-you they got", bodyText(deal.lastOut)]
          : null
        : ["The thank-you they'll get", thanksMessage(deal, shipsOn)]
      : deal.next === "offer" && next
        ? [`What ${firstName(nextWho)} will get`, offerMessage(deal, next)]
        : deal.next === "remind"
          ? ["The reminder they'll get", reminderMessage(deal)]
          : deal.stage === "invoiced" && n > 0
            ? ["What goes with the invoice", invoiceMessage(deal, payUrl)]
            : deal.next === "invoice" && !blocker
              ? [
                  byEmail
                    ? "The one email they'll get, in the same thread as their request"
                    : "The message that gets copied for you to paste",
                  invoiceMessage(deal, "(their PayPal pay link goes here)"),
                ]
              : null;
  // An unsent invoice has no link yet, and nothing has gone to the buyer.
  const previewOf: [string, string] | null =
    unsent && n > 0
      ? [
          "What they'll get once the invoice is sent",
          invoiceMessage(deal, "(their PayPal pay link goes here)"),
        ]
      : usualPreview;

  const sendNowTitle = byEmail
    ? `Sends this same invoice through PayPal, then emails ${deal.email ?? who} the breakdown with the pay link. It does not make a second invoice.`
    : "Sends this same invoice through PayPal, then copies the message with the pay link, ready to paste. It does not make a second invoice.";
  const usualMain: { label: string; onClick: () => void; title?: string } | null =
    deal.next === "reply"
      ? { label: "Reply", onClick: () => setReplyOpen(true), title: `Email ${deal.email} as orders@curiouserrecords.com` }
      : deal.next === "invoice"
        ? blocker
          ? { label: "Adjust and invoice", onClick: () => void invoice(), title: blocker }
          : byEmail
            ? {
                label: busy === "invoice" ? "Sending…" : `Send invoice · $${total}`,
                onClick: () => void invoice(),
                title: `Makes the PayPal invoice and emails ${deal.email} the breakdown with the pay link, in one go`,
              }
            : {
                label: busy === "invoice" ? "Sending…" : `Invoice + copy message · $${total}`,
                onClick: () => void invoice(),
                title: "Makes the PayPal invoice and copies the message with the pay link, ready to paste into your chat",
              }
        : deal.next === "offer"
          ? {
              label: busy === "offer" ? "Offering…" : `Offer it to ${firstName(nextWho)}`,
              onClick: offer,
              title: `Closes ${who}'s sale, holds the records for ${nextWho} for ${HOLD_HOURS} hours, and tells them`,
            }
          : deal.next === "remind"
            ? {
                label: busy === "remind" ? "Sending…" : byEmail ? "Send reminder" : "Copy reminder",
                onClick: remind,
              }
            : deal.next === "thank"
              ? {
                  label: busy === "thank" ? "Sending…" : byEmail ? "Send thank-you" : "Copy thank-you",
                  onClick: thank,
                }
              : deal.next === "close"
                ? { label: busy === "close" ? "Closing…" : deal.loose && !req && !o ? "Archive" : "Close", onClick: close }
                : null;
  // An invoice PayPal never sent: finishing it comes before anything else
  // on the card except answering the buyer.
  const main =
    deal.next === "send" && n > 0
      ? { label: busy === "send" ? "Sending…" : "Send it now", onClick: sendDraft, title: sendNowTitle }
      : usualMain;

  // Nothing left to sell (it sold, or another buyer has it) leaves nothing
  // to adjust either.
  const canAdjust =
    deal.stage === "open" && (req != null || o != null) && deal.sellable.length > 0;
  // An order with no request shows its buyer as an editable name, which
  // carries the email link itself.
  const editableBuyer = o != null && !req && deal.stage !== "paid";
  const closeLabel = req || !o ? "Close" : o.expired ? "Clear this hold away" : "Release the hold";
  const menu: MenuItem[] = [];
  if (deal.stage === "invoiced") {
    if (n > 0) {
      menu.push({
        label: "Change the deal",
        onClick: changeDeal,
        title: unsent
          ? "Deletes this unsent invoice, then opens the deal so you can adjust it and send a fresh one"
          : "Cancels this invoice, then opens the deal so you can adjust it and send a fresh one",
      });
      menu.push({
        label: "They paid another way",
        onClick: markPaid,
        title: "Mark the records sold without PayPal",
      });
    }
    menu.push({
      label: unsent ? "Delete unsent invoice and release" : "Cancel invoice and release",
      onClick: cancelAndRelease,
      danger: true,
    });
  } else if (deal.stage === "open") {
    if (o && o.recs.length > 0) {
      menu.push({
        label: "They paid another way",
        onClick: markPaid,
        title: "Mark the records sold without an invoice",
      });
    }
    if (deal.next === "offer" && req) {
      menu.push({
        label: `Invoice ${firstName(who)} anyway`,
        onClick: () => void onAdjust(deal),
        title: "Opens the deal in Adjust, where you can hold it again or send the invoice",
      });
    }
    if (deal.next !== "close" && (req || o)) {
      menu.push({
        label: req && o && !o.expired && !deal.lapsed ? "Close and release the hold" : closeLabel,
        onClick: close,
        danger: true,
      });
    }
  }

  const border =
    deal.move === "you"
      ? "border-amber-400/40"
      : deal.move === "paid"
        ? "border-emerald-500/25"
        : "border-white/10";

  return (
    <article
      aria-label={`Sale to ${who}`}
      className={`min-w-0 rounded-2xl border bg-white/5 p-4 ${border}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        {editableBuyer && o ? (
          <BuyerField
            value={o.buyer}
            email={o.order.buyer_email}
            disabled={locked}
            onSave={(name) => renameBuyer(o.order, name)}
          />
        ) : (
          <span className="font-medium text-white">{who}</span>
        )}
        {deal.email && deal.email !== who && !(editableBuyer && o?.order.buyer_email) ? (
          <a
            href={`mailto:${deal.email}`}
            className="text-sm text-sky-300 underline-offset-2 hover:underline"
          >
            {deal.email}
          </a>
        ) : null}
        {pills}
        <span className="ml-auto flex items-center gap-2 text-xs text-neutral-500">
          {req ? (
            <button
              type="button"
              onClick={copyRef}
              title="Copy the ref code"
              className="font-mono transition hover:text-white"
            >
              {isCopied("ref") ? "Copied!" : req.ref_code}
            </button>
          ) : null}
          <span>{timeAgo(deal.at)}</span>
        </span>
      </div>

      {deal.loose && !req && !o ? null : (
        <Steps at={deal.stage === "paid" ? 2 : deal.stage === "invoiced" ? 1 : 0} />
      )}

      {rows.length > 0 ? (
        <ul className="mt-3 space-y-1 text-sm">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-baseline gap-x-2">
              <span className="min-w-0 flex-1">
                {row.name} <span className="text-neutral-500">{row.spec}</span>
                {row.flags.length > 0 ? (
                  <span className="text-amber-400"> · {row.flags.join(" · ")}</span>
                ) : null}
              </span>
              {row.price !== row.listed ? (
                <span className="text-xs text-neutral-500 line-through">${row.listed}</span>
              ) : null}
              <span className="tabular-nums">${row.price}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {deal.stage !== "paid" && n > 0 ? (
        <p className="mt-2 text-sm text-neutral-400">
          {terms.totals.credit > 0
            ? `Credit −$${terms.totals.credit}${terms.creditNote ? ` (${terms.creditNote})` : ""} · `
            : ""}
          Shipping ${terms.totals.shipping}
          {terms.totals.shippingDetail
            ? ` (${terms.totals.shippingDetail})`
            : terms.totals.shipping === 0 && !terms.totals.gearQuoted
              ? " (free)"
              : ""}{" "}
          · <span className="font-medium text-white">Total ${total}</span>
        </p>
      ) : null}

      {req?.message ? (
        <blockquote className="mt-3 whitespace-pre-wrap border-l-2 border-white/15 pl-3 text-sm text-neutral-300">
          {req.message}
        </blockquote>
      ) : null}
      {deal.stage === "paid" ? null : <Thread messages={deal.thread} buyer={deal.buyer} />}

      {hint ? (
        <p
          className={`mt-3 text-xs ${
            hint.tone === "warn"
              ? "text-amber-300"
              : hint.tone === "ok"
                ? "text-emerald-300"
                : "text-neutral-400"
          }`}
        >
          {hint.text}
        </p>
      ) : null}

      {preview && previewOf ? (
        <div className="mt-3">
          <p className="text-xs text-neutral-400">{previewOf[0]}</p>
          <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-white/10 bg-black/40 p-3 font-sans text-xs text-neutral-300">
            {previewOf[1]}
          </pre>
        </div>
      ) : null}

      {handed && !unsent ? (
        <div className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-950/30 p-3">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-emerald-200">
            <span>
              Copied. Paste it into your chat
              {handed.handle ? ` with u/${handed.handle}` : ""}.
            </span>
            {handed.handle ? (
              <a
                href={`https://www.reddit.com/message/compose/?to=${encodeURIComponent(handed.handle)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2 hover:text-white"
              >
                Open Reddit ↗
              </a>
            ) : null}
            <button
              type="button"
              className="underline underline-offset-2 hover:text-white"
              onClick={() => void copyText(handed.text, "Copy this message")}
            >
              Copy again
            </button>
            <button
              type="button"
              className="ml-auto underline underline-offset-2 hover:text-white"
              onClick={() => setHanded(null)}
            >
              Done
            </button>
          </p>
          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words font-sans text-xs text-neutral-300">
            {handed.text}
          </pre>
        </div>
      ) : null}

      {replyOpen && deal.email ? (
        <ReplyBox
          to={deal.email}
          name={deal.latestIn?.from_name ?? req?.buyer_name ?? deal.loose?.name}
          records={replyRecords}
          onSend={sendReply}
          onCancel={() => setReplyOpen(false)}
        />
      ) : (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {main ? (
            <button
              type="button"
              className={deal.move === "buyer" ? buttonClass : primaryButtonClass}
              disabled={locked}
              title={main.title}
              onClick={main.onClick}
            >
              {main.label}
            </button>
          ) : null}
          {deal.stage === "open" && deal.next === "reply" && n > 0 && !deal.lapsed ? (
            <button
              type="button"
              className={buttonClass}
              disabled={locked}
              onClick={() => void invoice()}
              title={blocker ?? "Makes the PayPal invoice and sends the breakdown with the pay link"}
            >
              {busy === "invoice"
                ? "Sending…"
                : blocker
                  ? "Adjust and invoice"
                  : `Send invoice · $${total}`}
            </button>
          ) : null}
          {canAdjust && !(deal.next === "invoice" && blocker) ? (
            <button
              type="button"
              className={buttonClass}
              disabled={locked}
              onClick={() => void onAdjust(deal)}
              title="Change a price, add a credit, add or take off a record"
            >
              Adjust
            </button>
          ) : null}
          {deal.stage === "invoiced" ? (
            <>
              {unsent && deal.next !== "send" && n > 0 ? (
                <button
                  type="button"
                  className={buttonClass}
                  disabled={locked}
                  onClick={sendDraft}
                  title={sendNowTitle}
                >
                  {busy === "send" ? "Sending…" : "Send it now"}
                </button>
              ) : null}
              {payUrl ? (
                <button type="button" className={buttonClass} onClick={copyPayLink}>
                  {isCopied("link") ? "Copied!" : "Copy pay link"}
                </button>
              ) : null}
              {!byEmail && payUrl && n > 0 ? (
                <button
                  type="button"
                  className={buttonClass}
                  onClick={copyInvoiceMessage}
                  title="The breakdown with the pay link, to paste into your chat"
                >
                  {isCopied("message") ? "Copied!" : "Copy invoice message"}
                </button>
              ) : null}
              {o ? (
                <button
                  type="button"
                  className={buttonClass}
                  disabled={locked || checkingAll || checkingOrderId != null}
                  onClick={() => void checkInvoice(o)}
                  title="Ask PayPal now. The shop also hears by itself when it's paid."
                >
                  {checking ? "Checking…" : "Check PayPal"}
                </button>
              ) : null}
            </>
          ) : null}
          {deal.email && deal.next !== "reply" && deal.stage !== "paid" ? (
            <button
              type="button"
              className={buttonClass}
              disabled={locked}
              onClick={() => setReplyOpen(true)}
              title={`Email ${deal.email} as orders@curiouserrecords.com`}
            >
              {deal.lastOut ? "Write again" : "Write to them"}
            </button>
          ) : null}
          {deal.loose && !req && !o ? (
            <>
              <button
                type="button"
                className={buttonClass}
                disabled={locked}
                onClick={() => void onStartSale(deal)}
                title="Find the records this email is about and start a sale for them"
              >
                Start a sale
              </button>
              {deal.next !== "close" ? (
                <button
                  type="button"
                  className={buttonClass}
                  disabled={locked}
                  onClick={close}
                  title="Done with this email. It moves to Closed."
                >
                  Archive
                </button>
              ) : null}
              <button
                type="button"
                className={buttonClass}
                disabled={locked}
                onClick={() => void mail.junk(inbound, deal.loose!.email, who)}
                title={`Spam or a sales pitch. It moves to Junk, and so does anything more from ${deal.loose.email} or with the same subject from someone new.`}
              >
                Junk
              </button>
            </>
          ) : null}
          {deal.unread > 0 ? (
            <button
              type="button"
              className={linkButton}
              disabled={locked}
              onClick={() => void mail.markRead(inbound)}
              title="It needs no answer"
            >
              Mark read
            </button>
          ) : null}
          {previewOf ? (
            <button
              type="button"
              className={linkButton}
              aria-expanded={preview}
              onClick={() => setPreview((v) => !v)}
            >
              {preview ? "Hide the message" : "See the message"}
            </button>
          ) : null}
          <span className="ml-auto">
            <MoreMenu who={who} items={menu} disabled={locked} />
          </span>
        </div>
      )}
    </article>
  );
}
