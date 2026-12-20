"use client";

import { useMemo, useState } from "react";
import { bundleKindSummary, itemName, itemSpecShort } from "@/lib/items";
import type { DbRecord } from "@/lib/supabase";
import { recordFlags } from "@/lib/order-parse";
import { HOLD_HOURS, holdExpiry, liveInvoiceOn, requestForOrder } from "@/lib/admin/orders";
import { payLinkOf } from "@/lib/invoice-sent";
import { parseMoney, quoteTotals, saleReplyText } from "@/lib/admin/sales";
import { requestReplySubject, threadFor } from "@/lib/admin/messages";
import { buyerLabel } from "@/lib/admin/buyers";
import { DEFAULT_FILTERS, filterRecords } from "@/lib/admin/catalog-filter";
import { isDraft } from "@/lib/admin/records";
import type { PhotoAttachment } from "@/lib/admin/attachments";
import { useAdmin } from "../_shell/admin-provider";
import { PhotoPicker } from "../_shell/photo-picker";
import { buttonClass, inputClass, primaryButtonClass, useCopied } from "../_shell/ui";
import { PasteDm, type PasteDmState } from "./paste-dm";
import type { Desk } from "./use-desk";
import { useInvoice } from "./use-invoice";

const SEARCH_RESULTS = 8;

// The sale desk, inside the Sell page's drawer. A card's own button
// invoices a sale as the buyer asked for it; this is for everything else:
// a different price, a credit, a record added or taken off, a quote
// before the invoice, or a sale that started in a Reddit chat and has no
// card yet. It fills from a card's Adjust, a pasted DM, the Catalog, or
// its own search. `onDone` closes the drawer once the sale has moved on.
export function SaleDesk({
  desk,
  paste,
  onDone,
}: {
  desk: Desk;
  paste: PasteDmState;
  onDone: () => void;
}) {
  const {
    supabase,
    records,
    setRecords,
    orders,
    invoices,
    orderRequests,
    messages,
    sentMessages,
    sendShopEmail,
    pushToast,
    copyText,
    markRecordsSold,
    placeOrder,
    saleIds,
    saleBuyer,
    setSaleBuyer,
    saleEmail,
    setSaleEmail,
    saleChannel,
    setSaleChannel,
    salePrices,
    setSalePrices,
    saleCredit,
    setSaleCredit,
    saleCreditNote,
    setSaleCreditNote,
    saleGearShipping,
    setSaleGearShipping,
    clearSaleDesk,
    confirm,
  } = useAdmin();
  const { sendInvoice } = useInvoice();

  const [saleBusy, setSaleBusy] = useState<
    null | "hold" | "sold" | "invoice" | "email"
  >(null);
  // Photos riding along with an emailed quote or invoice.
  const [salePhotos, setSalePhotos] = useState<PhotoAttachment[]>([]);
  const [saleShowPhotos, setSaleShowPhotos] = useState(false);
  const { isCopied, flash } = useCopied();

  // From records, in catalog order, and still there if a filter elsewhere hides them.
  const selectedRecords = useMemo(
    () => records.filter((r) => saleIds.has(r.id)),
    [records, saleIds]
  );
  const saleRecords = useMemo(
    () => selectedRecords.filter((r) => !r.sold),
    [selectedRecords]
  );
  // What each record sells for at the desk: the typed price, else the
  // listed price. The desk is the source of truth while a record is on
  // it: a cleared box means "back to the listed price", even for a record
  // that carries a negotiated price from its held order.
  const deskPrices = useMemo(() => {
    const m = new Map<number, number>();
    for (const r of saleRecords) {
      const typed = parseMoney(salePrices[r.id] ?? "");
      m.set(r.id, typed == null ? Number(r.price) : typed);
    }
    return m;
  }, [saleRecords, salePrices]);
  const badPriceCount = saleRecords.filter(
    (r) => parseMoney(salePrices[r.id] ?? "") === undefined
  ).length;
  const creditParsed = parseMoney(saleCredit);
  const deskCredit = creditParsed ?? 0;
  // Equipment ships at a quoted rate typed here; the shop charged $0 for
  // it on the request. It rides on top of the per-kind shipping.
  const gearParsed = parseMoney(saleGearShipping);
  const deskGear = gearParsed ?? 0;
  const saleTotals = useMemo(
    () => quoteTotals(saleRecords, { prices: deskPrices, credit: deskCredit, gearShipping: deskGear }),
    [saleRecords, deskPrices, deskCredit, deskGear]
  );
  const creditTooBig = deskCredit > saleTotals.subtotal;
  const termsError =
    badPriceCount > 0
      ? `${badPriceCount} agreed price${badPriceCount === 1 ? " isn't" : "s aren't"} a valid amount.`
      : creditParsed === undefined
        ? "The credit isn't a valid amount."
        : gearParsed === undefined
          ? "The equipment shipping isn't a valid amount."
          : creditTooBig
            ? `A $${deskCredit} credit is more than the $${saleTotals.subtotal} subtotal.`
            : "";
  // A record here already on a live PayPal invoice: holding would cut its
  // until-paid hold to 48h, and a second invoice would orphan the first.
  // Mark sold stays open (paid some other way).
  const deskInvoice = useMemo(
    () => liveInvoiceOn(saleRecords, new Map(orders.map((o) => [o.id, o]))),
    [saleRecords, orders]
  );
  // That invoice's payment link, so a copied message can carry it.
  const payUrl = useMemo(
    () =>
      // Never the link of an invoice PayPal has not sent: a quote built
      // around it would tell the buyer the invoice is out.
      deskInvoice ? payLinkOf(invoices.find((i) => i.paypal_invoice_id === deskInvoice)) : null,
    [deskInvoice, invoices]
  );
  const saleTerms = useMemo(
    () => ({
      prices: deskPrices,
      credit: deskCredit,
      creditNote: saleCreditNote.trim(),
      gearShipping: deskGear,
    }),
    [deskPrices, deskCredit, saleCreditNote, deskGear]
  );
  const soldOnDesk = useMemo(
    () => selectedRecords.filter((r) => r.sold),
    [selectedRecords]
  );
  const empty = saleRecords.length === 0;

  function setSalePrice(id: number, raw: string) {
    setSalePrices((prev) => ({ ...prev, [id]: raw }));
  }
  function clearDesk() {
    clearSaleDesk();
    setSalePhotos([]);
    setSaleShowPhotos(false);
  }

  // --- Add a record: search the unsold catalog ---
  const [query, setQuery] = useState("");
  const results = useMemo(() => {
    if (query.trim().length < 2) return [] as DbRecord[];
    return filterRecords(
      records,
      { ...DEFAULT_FILTERS, search: query, sold: "unsold" },
      { interest: {}, market: {} }
    )
      .filter((r) => !saleIds.has(r.id))
      .slice(0, SEARCH_RESULTS);
  }, [records, query, saleIds]);

  function addResult(r: DbRecord) {
    desk.addToDesk(r.id);
    setQuery("");
  }

  // An email buyer: their order carries the address, the label drops the
  // u/, and messages go out as orders@ from here.
  const deskEmail = saleChannel === "email" ? saleEmail.trim() || null : null;
  // The saved request these records came from: its ref code goes in the
  // subject, and the message threads under the buyer's latest email.
  const deskRequest = useMemo(
    () =>
      requestForOrder(
        saleRecords.map((r) => r.id),
        orderRequests,
        { name: saleBuyer, email: deskEmail }
      ),
    [saleRecords, orderRequests, saleBuyer, deskEmail]
  );
  const latestIn = useMemo(() => {
    if (!deskRequest) return null;
    const thread = threadFor(deskRequest, messages, sentMessages);
    return [...thread].reverse().find((m) => m.direction === "in") ?? null;
  }, [deskRequest, messages, sentMessages]);

  function quoteText() {
    return saleReplyText({
      buyer: saleBuyer,
      email: deskEmail,
      payUrl,
      lines: saleTotals.lines,
      subtotal: saleTotals.subtotal,
      credit: saleTotals.credit,
      creditNote: saleCreditNote,
      shipping: saleTotals.shipping,
      shippingDetail: saleTotals.shippingDetail,
      shippingNote: saleTotals.shippingNote,
      total: saleTotals.total,
    });
  }

  async function copyQuote() {
    if (empty) return;
    if (await copyText(quoteText(), "Copy this message")) flash("quote");
  }

  // The quote alone, before any invoice: for a buyer who is still deciding.
  // Same subject and thread as their request, so it lands in one conversation.
  async function emailQuote() {
    if (!deskEmail || empty || saleBusy) return;
    setSaleBusy("email");
    try {
      const ok = await sendShopEmail({
        to: deskEmail,
        subject: deskRequest
          ? requestReplySubject(deskRequest.ref_code)
          : "Your record request",
        text: quoteText(),
        requestId: deskRequest?.id ?? null,
        inReplyTo: latestIn?.message_id ?? null,
        messageId: latestIn?.id,
        attachments: salePhotos.map(({ url, filename }) => ({ url, filename })),
      });
      if (ok) {
        const n = salePhotos.length;
        pushToast(
          "success",
          `Quote emailed to ${deskEmail}${n ? ` with ${n} photo${n === 1 ? "" : "s"}` : ""} ✓`
        );
        setSalePhotos([]);
        setSaleShowPhotos(false);
      }
    } finally {
      setSaleBusy(null);
    }
  }

  // Save the terms without invoicing: the records go on hold for the
  // buyer at these prices, and the sale's card shows them.
  async function holdSelected() {
    const buyer = saleBuyer.trim().replace(/^u\//, "");
    const ids = saleRecords.map((r) => r.id);
    if (!buyer || ids.length === 0 || saleBusy || termsError || deskInvoice) return;
    setSaleBusy("hold");
    // The order is the durable home for the hold (and the credit); the
    // records point at it and carry their agreed prices.
    const placed = await placeOrder(saleRecords, buyer, "held", {
      credit: saleTerms.credit,
      credit_note: saleTerms.creditNote,
      ...(deskEmail ? { buyer_email: deskEmail } : {}),
    });
    if (!placed) {
      setSaleBusy(null);
      return;
    }
    const hold = {
      hold_buyer: buyer,
      hold_until: holdExpiry(),
    };
    const negotiated = (r: DbRecord) => {
      const agreed = deskPrices.get(r.id) ?? Number(r.price);
      return agreed !== Number(r.price) ? agreed : null;
    };
    const results = await Promise.all(
      saleRecords.map((r) =>
        supabase
          .from("records")
          .update({
            ...hold,
            negotiated_price: negotiated(r),
            updated_at: new Date().toISOString(),
          })
          .eq("id", r.id)
      )
    );
    setSaleBusy(null);
    const error = results.find((x) => x.error)?.error;
    if (error) {
      pushToast("error", `Hold failed: ${error.message}`);
      return;
    }
    const byRecord = new Map(saleRecords.map((r) => [r.id, negotiated(r)]));
    setRecords((prev) =>
      prev.map((r) =>
        byRecord.has(r.id)
          ? { ...r, ...hold, negotiated_price: byRecord.get(r.id) ?? null }
          : r
      )
    );
    pushToast(
      "success",
      `Saved. ${ids.length} record${ids.length === 1 ? " is" : "s are"} on hold for ${buyerLabel(buyer, deskEmail)} for ${HOLD_HOURS} hours ✓`
    );
    clearDesk();
    onDone();
  }

  async function markSelectedSold() {
    const buyer = saleBuyer.trim().replace(/^u\//, "");
    const targets = saleRecords;
    if (targets.length === 0 || saleBusy || termsError) return;
    if (
      !(await confirm(
        `Mark ${targets.length} record${targets.length > 1 ? "s" : ""} sold${buyer ? ` to ${buyerLabel(buyer, deskEmail)}` : ""} for $${saleTotals.subtotal}${
          saleTotals.credit > 0 ? ` less a $${saleTotals.credit} credit` : ""
        }? Each record's sold price is set to its agreed price.`,
        "Mark sold"
      ))
    )
      return;
    setSaleBusy("sold");
    try {
      const sold = await markRecordsSold(targets, buyer, {
        ...saleTerms,
        buyerEmail: deskEmail,
      });
      // The sale is made and on the pick list: the desk is free for the next.
      if (sold) {
        clearDesk();
        onDone();
      }
    } finally {
      setSaleBusy(null);
    }
  }

  // The PayPal invoice and the message that goes with it, at these terms.
  async function sendDeskInvoice() {
    const buyer = saleBuyer.trim().replace(/^u\//, "");
    if (!buyer || empty || saleBusy || termsError || deskInvoice) return;
    setSaleBusy("invoice");
    try {
      const sent = await sendInvoice({
        recs: saleRecords,
        buyer,
        channel: saleChannel,
        payEmail: saleEmail.trim() || null,
        prices: saleTerms.prices,
        credit: saleTerms.credit,
        creditNote: saleTerms.creditNote,
        gearShipping: saleTerms.gearShipping,
        request: deskRequest,
        latestIn,
        to: deskEmail,
        photos: salePhotos,
      });
      // Out the door: the sale's card takes it from here.
      if (sent) {
        clearDesk();
        onDone();
      }
    } finally {
      setSaleBusy(null);
    }
  }

  const needsBuyer = !saleBuyer.trim();
  const blocked = needsBuyer || saleBusy !== null || !!termsError || !!deskInvoice;

  return (
    <section id="sale-desk" aria-label="Adjust a sale">
      <div className="flex flex-wrap items-center justify-between gap-3 pr-10">
        <h2 className="text-lg font-medium">{empty ? "New sale" : "Adjust the deal"}</h2>
        {saleIds.size > 0 || saleBuyer || saleEmail ? (
          <button
            type="button"
            onClick={clearDesk}
            title="Start over: take off the records, the buyer and the terms. Holds and invoices already made are not touched."
            className="text-xs text-neutral-500 underline transition hover:text-white"
          >
            Start over
          </button>
        ) : null}
      </div>
      <p className="mt-1 text-xs text-neutral-400">
        {empty
          ? "For a sale that started somewhere else, like a Reddit chat. Add the records, name the buyer, and send the invoice."
          : "Change a price, add a credit, add or take off a record. Blank prices stay at the listed price."}
      </p>

      {/* Add a record */}
      <div className="relative mt-3">
        <div className="flex gap-2">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && results[0]) {
                e.preventDefault();
                addResult(results[0]);
              } else if (e.key === "Escape" && query) {
                e.stopPropagation();
                setQuery("");
              }
            }}
            placeholder="Add a record: artist, title, pressing…"
            aria-label="Search the catalog to add a record to this sale"
            className={`min-w-0 flex-1 ${inputClass}`}
          />
          <button
            type="button"
            className={buttonClass}
            aria-expanded={paste.open}
            onClick={() => paste.setOpen((v) => !v)}
            title="Fill this in from a buyer's Reddit DM or email text"
          >
            Paste a DM
          </button>
        </div>
        {query.trim().length >= 2 ? (
          <ul className="mt-2 divide-y divide-white/5 overflow-hidden rounded-xl border border-white/10 text-sm">
            {results.length === 0 ? (
              <li className="px-3 py-2 text-neutral-400">
                Nothing unsold matches &ldquo;{query.trim()}&rdquo;.
              </li>
            ) : (
              results.map((r, i) => {
                const flags = [
                  ...recordFlags(r),
                  ...(r.listed
                    ? []
                    : [isDraft(r) ? "draft, not on the shop yet" : "hidden from the shop"]),
                ];
                return (
                  <li key={r.id}>
                    <button
                      type="button"
                      onClick={() => addResult(r)}
                      className={`flex w-full flex-wrap items-baseline gap-x-2 px-3 py-2 text-left transition hover:bg-white/10 ${
                        i === 0 ? "bg-white/5" : ""
                      }`}
                    >
                      <span className="min-w-0 flex-1">
                        {itemName(r.artist, r.title)}{" "}
                        <span className="text-neutral-500">{itemSpecShort(r)}</span>
                        {flags.length > 0 ? (
                          <span className="text-amber-400"> · {flags.join(" · ")}</span>
                        ) : null}
                      </span>
                      <span className="text-neutral-300">${r.price}</span>
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        ) : null}
      </div>
      {/* Always here, so an old link to #paste-dm still lands on it. */}
      <div id="paste-dm" className="scroll-mt-24">
        {paste.open ? <PasteDm paste={paste} desk={desk} /> : null}
      </div>

      {soldOnDesk.length > 0 ? (
        <p className="mt-3 text-xs text-amber-400">
          {soldOnDesk.length} record{soldOnDesk.length === 1 ? "" : "s"} here{" "}
          {soldOnDesk.length === 1 ? "has" : "have"} already sold and{" "}
          {soldOnDesk.length === 1 ? "is" : "are"} left out.{" "}
          <button
            type="button"
            className="underline hover:text-amber-200"
            onClick={() => desk.removeFromDesk(soldOnDesk.map((r) => r.id))}
          >
            Take {soldOnDesk.length === 1 ? "it" : "them"} off
          </button>
        </p>
      ) : null}

      {empty ? (
        <p className="mt-3 rounded-xl border border-dashed border-white/10 px-3 py-4 text-center text-sm text-neutral-400">
          No records yet. Search above, or paste the buyer&rsquo;s message.
        </p>
      ) : (
        <>
          {/* Per-record agreed prices: blank = listed. The listed price
              stays put; a lower agreed price shows on the invoice as a
              discount off it. */}
          <ul className="mt-3 space-y-1.5 text-sm">
            {saleRecords.map((r) => {
              const agreed = deskPrices.get(r.id) ?? Number(r.price);
              const bad = parseMoney(salePrices[r.id] ?? "") === undefined;
              const name = itemName(r.artist, r.title);
              return (
                <li key={r.id} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate" title={name}>
                    {name} <span className="text-neutral-500">{itemSpecShort(r)}</span>
                  </span>
                  <span
                    className={`text-xs ${
                      agreed !== Number(r.price)
                        ? "text-neutral-500 line-through"
                        : "text-neutral-400"
                    }`}
                  >
                    ${r.price}
                  </span>
                  <span className="inline-flex items-center gap-0.5">
                    <span className="text-xs text-neutral-500">$</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={salePrices[r.id] ?? ""}
                      onChange={(e) => setSalePrice(r.id, e.target.value)}
                      placeholder={String(r.price)}
                      aria-label={`Agreed price for ${name}`}
                      title="The price agreed for this sale. Blank keeps the listed price. The invoice shows the listed price with the difference as a discount."
                      className={`w-16 px-2 py-1 ${inputClass} ${bad ? "border-red-400/60" : ""}`}
                    />
                  </span>
                  <button
                    type="button"
                    onClick={() => desk.removeFromDesk([r.id])}
                    aria-label={`Take ${name} off this sale`}
                    title="Take off this sale"
                    className="px-1 text-neutral-500 transition hover:text-white"
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            <span className="text-neutral-400">Credit</span>
            <span className="inline-flex items-center gap-0.5">
              <span className="text-xs text-neutral-500">$</span>
              <input
                type="text"
                inputMode="decimal"
                value={saleCredit}
                onChange={(e) => setSaleCredit(e.target.value)}
                placeholder="0"
                aria-label="Credit off the whole order"
                title="Taken off the whole order: a make-good for an unavailable record, or a bundle deal. Shows on the PayPal invoice as a discount line; the reason goes in the note to the buyer."
                className={`w-16 px-2 py-1 ${inputClass} ${
                  creditParsed === undefined || creditTooBig ? "border-red-400/60" : ""
                }`}
              />
            </span>
            <input
              type="text"
              value={saleCreditNote}
              onChange={(e) => setSaleCreditNote(e.target.value)}
              placeholder="reason (goes in the invoice note)"
              aria-label="Reason for the credit"
              className={`min-w-0 flex-1 px-2 py-1 ${inputClass}`}
            />
          </div>
          {saleTotals.gearQuoted ? (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <span className="text-neutral-400">Equipment shipping</span>
              <span className="inline-flex items-center gap-0.5">
                <span className="text-xs text-neutral-500">$</span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={saleGearShipping}
                  onChange={(e) => setSaleGearShipping(e.target.value)}
                  placeholder="0"
                  aria-label="Equipment shipping"
                  title="What you quoted the buyer to ship the equipment (the shop charged $0 on the request). Added to the invoice's shipping. Leave blank for local pickup."
                  className={`w-16 px-2 py-1 ${inputClass} ${gearParsed === undefined ? "border-red-400/60" : ""}`}
                />
              </span>
              <span className="text-xs text-neutral-500">blank = local pickup</span>
            </div>
          ) : null}
          <p className="mt-3 border-t border-white/10 pt-3 text-sm text-neutral-400">
            {bundleKindSummary(saleRecords)} · Subtotal ${saleTotals.subtotal}
            {saleTotals.credit > 0 ? ` · Credit −$${saleTotals.credit}` : ""} · Shipping $
            {saleTotals.shipping}
            {saleTotals.shippingDetail
              ? ` (${saleTotals.shippingDetail})`
              : saleTotals.shipping === 0 && !saleTotals.gearQuoted
                ? " (free)"
                : ""}{" "}
            · <span className="font-semibold text-white">Total ${saleTotals.total}</span>
          </p>
          {termsError ? <p className="mt-2 text-xs text-red-400">{termsError}</p> : null}
          {deskInvoice ? (
            <p className="mt-2 text-xs text-amber-300">
              Already on PayPal invoice {deskInvoice}, held until it&apos;s
              paid. To change this deal, use &ldquo;Change the deal&rdquo;
              under More on its card: that cancels the invoice first.
            </p>
          ) : null}
        </>
      )}

      {/* The buyer: typed any time, even before the records are on. */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setSaleChannel((c) => (c === "email" ? "reddit" : "email"))}
          title={
            saleChannel === "email"
              ? "Email buyer: their name and email go on the order. Click for a Reddit buyer."
              : "Reddit buyer. Click if this buyer wrote in by email instead."
          }
          className="rounded-full border border-white/15 px-2 py-0.5 text-xs text-neutral-400 transition hover:border-white/40 hover:text-white"
        >
          {saleChannel === "email" ? "email" : "u/"}
        </button>
        <input
          type="text"
          value={saleBuyer}
          onChange={(e) => setSaleBuyer(e.target.value)}
          placeholder={saleChannel === "email" ? "buyer name" : "reddit buyer"}
          aria-label="Buyer"
          className={`w-32 min-w-0 flex-1 ${inputClass}`}
        />
        <input
          type="email"
          value={saleEmail}
          onChange={(e) => setSaleEmail(e.target.value)}
          placeholder={saleChannel === "email" ? "buyer email" : "PayPal email (optional)"}
          aria-label={saleChannel === "email" ? "Buyer email" : "PayPal email"}
          className={`w-44 min-w-0 flex-1 ${inputClass}`}
        />
      </div>

      {empty ? null : (
        <>
          {deskEmail && saleShowPhotos ? (
            <PhotoPicker records={saleRecords} selected={salePhotos} onChange={setSalePhotos} />
          ) : null}
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              className={primaryButtonClass}
              disabled={blocked}
              onClick={sendDeskInvoice}
              title={
                needsBuyer
                  ? "Type the buyer first"
                  : deskEmail
                    ? `Makes the PayPal invoice and emails ${deskEmail} the breakdown with the pay link, in one go`
                    : "Makes the PayPal invoice and copies the message with the pay link, ready to paste into your chat"
              }
            >
              {saleBusy === "invoice"
                ? "Sending…"
                : deskEmail
                  ? `Send invoice · $${saleTotals.total}`
                  : `Invoice + copy message · $${saleTotals.total}`}
            </button>
            <button
              type="button"
              className={buttonClass}
              disabled={blocked}
              onClick={holdSelected}
              title={
                needsBuyer
                  ? "Type the buyer first"
                  : `Keep these terms and hold the records for ${HOLD_HOURS} hours, without invoicing yet`
              }
            >
              {saleBusy === "hold" ? "Saving…" : `Save and hold ${HOLD_HOURS}h`}
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-neutral-400">
            <span className="text-neutral-500">Or:</span>
            {deskEmail ? (
              <>
                <button
                  type="button"
                  className="underline underline-offset-2 transition hover:text-white disabled:opacity-40"
                  disabled={saleBusy !== null}
                  onClick={emailQuote}
                  title={`Email ${deskEmail} the breakdown without invoicing yet, in the same thread as their request`}
                >
                  {saleBusy === "email" ? "Sending…" : "Email the quote only"}
                </button>
                <button
                  type="button"
                  className="underline underline-offset-2 transition hover:text-white disabled:opacity-40"
                  disabled={saleBusy !== null}
                  onClick={() => setSaleShowPhotos((v) => !v)}
                  aria-expanded={saleShowPhotos}
                  title="Pick listing photos or upload new ones to attach to the email"
                >
                  {salePhotos.length ? `Photos (${salePhotos.length})` : "Attach photos"}
                </button>
              </>
            ) : null}
            <button
              type="button"
              className="underline underline-offset-2 transition hover:text-white"
              onClick={copyQuote}
              title={
                payUrl
                  ? "The breakdown with the PayPal pay link, to paste to the buyer"
                  : "The breakdown without a pay link, to paste to the buyer"
              }
            >
              {isCopied("quote") ? "Copied!" : "Copy the quote"}
            </button>
            <button
              type="button"
              className="underline underline-offset-2 transition hover:text-white disabled:opacity-40"
              disabled={saleBusy !== null || !!termsError}
              onClick={markSelectedSold}
              title="They paid some other way: mark these sold now"
            >
              {saleBusy === "sold" ? "Saving…" : "Paid another way"}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
