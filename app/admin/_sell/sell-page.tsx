"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import type { OrderRequest } from "@/lib/supabase";
import { buildDeals, yourMoveCount, type Deal, type DealMove } from "@/lib/admin/deals";
import { dealTerms } from "@/lib/admin/deal-text";
import { RECENTLY_PAID_DAYS, openOrders, recentlyPaid } from "@/lib/admin/orders";
import { fetchShippingPause, formatShipDay } from "@/lib/shipping-pause";
import { useAdmin } from "../_shell/admin-provider";
import { usePaypalCheck } from "../_shell/paypal-check";
import { PageHeader, Pill, Tabs } from "../_shell/primitives";
import { useSaleFlags } from "../_shell/sale-flags";
import { buttonClass, drawerClass, primaryButtonClass } from "../_shell/ui";
import { Closed } from "./closed";
import { DealCard } from "./deal-card";
import { Junk } from "./junk";
import { usePasteDm } from "./paste-dm";
import { SaleDesk } from "./sale-desk";
import { useDesk } from "./use-desk";

// Sell (/admin/sell): everything between "a buyer wants records" and
// "paid", one card per sale. The cards sort themselves by whose move it
// is: yours on top, then the ones waiting on a buyer, then what was just
// paid. Each card has one main button for its next step, so a sale at
// list price is one click from request to invoice, and the thank-you
// goes out by itself when PayPal reports the payment. A deal that needs
// changing opens in the Adjust drawer. Once paid, an order moves down the
// Ship pages: Pick → Pack → Labels → Drop off. ?view=closed shows what
// has left the open list; ?view=junk shows the mail the junk filter kept
// out of it.

const SECTIONS: { move: DealMove; id: string; title: string; sub: string; empty: string }[] = [
  {
    move: "you",
    id: "your-move",
    title: "Your move",
    sub: "New requests, buyers who wrote back, holds that ran out, and invoices nobody has paid or PayPal did not send.",
    empty: "Nothing is waiting on you.",
  },
  {
    move: "buyer",
    id: "waiting",
    title: "Waiting on the buyer",
    sub: "Invoiced, or waiting to hear back. These look after themselves.",
    empty: "Nobody owes you a payment or an answer.",
  },
  {
    move: "paid",
    id: "paid",
    title: "Paid",
    sub: `Paid in the last ${RECENTLY_PAID_DAYS} days. The Ship pages take it from here.`,
    empty: `Nothing paid in the last ${RECENTLY_PAID_DAYS} days.`,
  },
];

// Old links land on the drawer: the Catalog's "Open sale desk", a
// bookmark to the paste box.
const DESK_HASHES = ["#sale-desk", "#paste-dm"];

export function SellPage() {
  const {
    supabase,
    records,
    orders,
    invoices,
    orderRequests,
    messages,
    sentMessages,
    junkMessages,
    byId,
    ordersById,
    saleIds,
    saleBuyer,
    setSaleBuyer,
    setSaleEmail,
    setSaleChannel,
    setSalePrices,
    setSaleCredit,
    setSaleCreditNote,
    setSaleGearShipping,
    clearSaleDesk,
    confirmRequest,
    pushToast,
  } = useAdmin();
  const view = useSearchParams().get("view");
  const closedView = view === "closed";
  const junkView = view === "junk";
  const flags = useSaleFlags();
  const { checkAllInvoices, checkingAll, checkingOrderId } = usePaypalCheck();

  // The Adjust drawer. `fromDeal` says a card filled it, so closing it
  // without sending puts nothing away half done.
  const [deskOpen, setDeskOpen] = useState(
    () => typeof window !== "undefined" && DESK_HASHES.includes(window.location.hash)
  );
  const [fromDeal, setFromDeal] = useState(false);
  const desk = useDesk(() => setDeskOpen(true));
  const paste = usePasteDm();

  const open = useMemo(
    () => openOrders(orders, records, invoices),
    [orders, records, invoices]
  );
  const paid = useMemo(() => recentlyPaid(orders, records), [orders, records]);
  const deals = useMemo(
    () =>
      buildDeals({
        requests: orderRequests,
        open,
        paid,
        messages,
        sent: sentMessages,
        byId,
        orders: ordersById,
        said: flags.said,
        thanked: flags.thanked,
      }),
    [orderRequests, open, paid, messages, sentMessages, byId, ordersById, flags]
  );
  const hasInvoiced = open.some(
    (o) => o.order.status === "invoiced" && !!o.order.paypal_invoice_id
  );

  // The day orders ship while the shop is away, for the thank-you notes.
  const [shipsOn, setShipsOn] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    fetchShippingPause(supabase)
      .then((pause) => {
        if (live) setShipsOn(pause ? formatShipDay(pause.shipsOn) : null);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [supabase]);

  function closeDrawer() {
    setDeskOpen(false);
    paste.setOpen(false);
    if (fromDeal) {
      clearSaleDesk();
      paste.clear();
    }
    setFromDeal(false);
  }

  // Escape closes the drawer, unless a question is being asked on top of it.
  useEffect(() => {
    if (!deskOpen || confirmRequest) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeDrawer();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  // Open a card's deal in the drawer, at the terms it stands at.
  async function adjust(deal: Deal) {
    const t = dealTerms(deal);
    if (t.recs.length === 0) {
      pushToast("info", "Nothing in this sale is still for sale.");
      return;
    }
    if (!(await desk.putOnDesk(t.recs.map((r) => r.id)))) return;
    setSaleBuyer(t.buyer);
    setSaleEmail(t.payEmail ?? "");
    setSaleChannel(t.channel);
    setSalePrices(
      Object.fromEntries(
        t.recs
          .filter((r) => r.negotiated_price != null)
          .map((r) => [r.id, String(r.negotiated_price)])
      )
    );
    setSaleCredit(t.credit > 0 ? String(t.credit) : "");
    setSaleCreditNote(t.creditNote);
    setSaleGearShipping(t.gearShipping > 0 ? String(t.gearShipping) : "");
    setFromDeal(true);
  }

  // An email that belongs to no sale yet: find the records it is about
  // (through its saved request when a ref code matched one, else by
  // reading it like a pasted DM) and start a sale for its sender.
  async function startSale(deal: Deal) {
    const thread = deal.loose;
    if (!thread) return;
    const inbound = thread.messages.filter((m) => m.direction === "in");
    const m = [...inbound].reverse().find((x) => x.request_id != null) ?? thread.latestIn;
    const seedBuyer = () => {
      setSaleChannel("email");
      setSaleEmail((prev) => (prev.trim() ? prev : m.from_email));
      if (m.from_name) {
        const name = m.from_name;
        setSaleBuyer((prev) => (prev.trim() ? prev : name));
      }
    };
    if (m.request_id != null) {
      let req = orderRequests.find((r) => r.id === m.request_id) ?? null;
      if (!req) {
        const { data } = await supabase
          .from("order_requests")
          .select("*")
          .eq("id", m.request_id)
          .maybeSingle();
        req = (data as OrderRequest | null) ?? null;
      }
      if (req) {
        if (await desk.loadRequest(req)) seedBuyer();
        return;
      }
    }
    paste.parseMessage(m);
    seedBuyer();
    setDeskOpen(true);
  }

  // One flat list, headings and cards as siblings, so a card keeps what
  // it's showing (a copied message, a half-typed reply) when its sale
  // moves from one group to the next.
  const nodes: ReactNode[] = [];
  for (const s of SECTIONS) {
    const group = deals.filter((d) => d.move === s.move);
    nodes.push(
      <div key={`head-${s.move}`} className={nodes.length > 0 ? "mt-8" : ""}>
        <h2 id={s.id} className="flex scroll-mt-24 items-center gap-2 text-xl font-medium">
          {s.title}
          {s.move === "you" && group.length > 0 ? (
            <Pill tone="count" label={`${group.length} waiting on you`}>
              {group.length}
            </Pill>
          ) : (
            <span className="text-sm font-normal text-neutral-400">
              {s.move === "you" ? "all clear" : `(${group.length})`}
            </span>
          )}
        </h2>
        <p className="mt-1 text-sm text-neutral-400">{s.sub}</p>
      </div>
    );
    if (group.length === 0) {
      nodes.push(
        <p
          key={`empty-${s.move}`}
          className="rounded-2xl border border-dashed border-white/10 px-4 py-5 text-center text-sm text-neutral-400"
        >
          {s.empty}
        </p>
      );
    }
    for (const deal of group) {
      nodes.push(
        <DealCard
          key={deal.key}
          deal={deal}
          shipsOn={shipsOn}
          onAdjust={adjust}
          onStartSale={startSale}
        />
      );
    }
  }

  const onDesk = saleIds.size;

  return (
    <>
      <PageHeader
        title="Sell"
        description="One card per sale, from “a buyer wants records” to “paid”. The top group is what needs you; each card’s main button is its next step."
        actions={
          closedView || junkView ? null : (
            <>
              {hasInvoiced ? (
                <button
                  type="button"
                  className={buttonClass}
                  disabled={checkingAll || checkingOrderId != null}
                  onClick={() => void checkAllInvoices()}
                  title="Ask PayPal about every unpaid invoice now. The shop also hears by itself when one is paid."
                >
                  {checkingAll ? "Checking…" : "Check PayPal"}
                </button>
              ) : null}
              <button
                type="button"
                className={primaryButtonClass}
                onClick={() => setDeskOpen(true)}
                title="Start a sale that didn't come through the shop, like one agreed in a Reddit chat"
              >
                New sale
              </button>
            </>
          )
        }
      />
      <Tabs
        label="Sell views"
        tabs={[
          {
            href: "/admin/sell",
            label: "Open",
            active: !closedView && !junkView,
            count: yourMoveCount(deals),
            countLabel: "waiting on you",
          },
          { href: "/admin/sell?view=closed", label: "Closed", active: closedView },
          {
            href: "/admin/sell?view=junk",
            // A plain number, not a badge: junk isn't work waiting.
            label: junkMessages.length > 0 ? `Junk (${junkMessages.length})` : "Junk",
            active: junkView,
          },
        ]}
      />
      {closedView ? (
        <Closed />
      ) : junkView ? (
        <Junk />
      ) : (
        <>
          {/* Where older links pointed, before the page was one list. */}
          <span id="requests" className="block scroll-mt-24" />
          <span id="messages" className="block scroll-mt-24" />
          <span id="open-orders" className="block scroll-mt-24" />
          {onDesk > 0 && !deskOpen ? (
            <div className="mt-5 flex flex-wrap items-center gap-3 rounded-2xl border border-amber-400/30 bg-amber-400/5 px-4 py-3 text-sm">
              <span className="min-w-0 flex-1 text-neutral-200">
                A sale is half put together: {onDesk} record{onDesk === 1 ? "" : "s"}
                {saleBuyer.trim() ? ` for ${saleBuyer.trim()}` : ""}.
              </span>
              <button type="button" className={buttonClass} onClick={() => setDeskOpen(true)}>
                Finish it
              </button>
              <button
                type="button"
                className="text-xs text-neutral-400 underline underline-offset-2 hover:text-white"
                onClick={() => {
                  clearSaleDesk();
                  paste.clear();
                }}
              >
                Discard
              </button>
            </div>
          ) : null}
          <div className="mt-6 grid max-w-4xl grid-cols-1 gap-3">{nodes}</div>
        </>
      )}
      {deskOpen && !closedView && !junkView ? (
        <>
          <div aria-hidden className="fixed inset-0 z-30 bg-black/60" onClick={closeDrawer} />
          <aside role="dialog" aria-label="Adjust a sale" className={drawerClass}>
            <button
              type="button"
              onClick={closeDrawer}
              aria-label="Close"
              title="Close"
              className="absolute right-4 top-4 rounded-md px-2 text-xl leading-none text-neutral-400 transition hover:text-white"
            >
              ×
            </button>
            <SaleDesk desk={desk} paste={paste} onDone={closeDrawer} />
          </aside>
        </>
      ) : null}
    </>
  );
}
