// Whether a PayPal invoice has actually reached its buyer, and what the
// admin does when it has not. PayPal makes an invoice in two calls: create
// (a draft only the seller can see) and send. The send can fail after the
// create worked, which leaves a draft: the records are held and the order
// is invoiced, but the buyer has been sent nothing. Pure: no React, no
// Supabase, no PayPal calls, so the browser and the server share it.

// Statuses of an invoice PayPal has not shown to the buyer yet.
export const UNSENT_STATUSES = new Set(["DRAFT", "SCHEDULED"]);

// Out with the buyer and still payable in full.
const OUT_STATUSES = new Set(["SENT", "UNPAID", "PAYMENT_PENDING"]);

// True only when the status says the invoice is unsent. A missing status
// (an older row, or an order whose invoice row never saved) is not read
// as a draft: nothing says so.
export function invoiceUnsent(status: string | null | undefined): boolean {
  return UNSENT_STATUSES.has((status ?? "").trim().toUpperCase());
}

// The pay link to hand a buyer: none while the invoice is unsent, even if
// its row carries one. PayPal can report a link for a draft, and a message
// built around it would say the invoice is out.
export function payLinkOf(
  invoice: { status?: string | null; recipient_view_url?: string | null } | null | undefined
): string | null {
  if (!invoice || invoiceUnsent(invoice.status)) return null;
  return invoice.recipient_view_url?.trim() || null;
}

// Did the invoice the route just made go out? The route says so outright
// (`sent`); an answer without it falls back to the status.
export function invoiceWentOut(result: {
  sent?: boolean | null;
  status?: string | null;
}): boolean {
  if (typeof result.sent === "boolean") return result.sent;
  return !invoiceUnsent(result.status);
}

// The status to keep after PayPal accepted a send. A read made straight
// after can still say DRAFT (PayPal's own copies lag), and saving that
// would show a sent invoice as unsent.
export function statusAfterSend(readStatus: string | null | undefined): string {
  const status = (readStatus ?? "").trim().toUpperCase();
  return !status || status === "UNKNOWN" || invoiceUnsent(status) ? "SENT" : status;
}

// What "Send it now" does with an invoice that already exists, by what
// PayPal says about it at that moment:
//   send     still unsent: send that same invoice
//   already  out with the buyer (it was sent from PayPal's own site):
//            nothing to send, only the buyer's message is still owed
//   closed   paid, part paid, refunded, cancelled or unreadable: nothing
//            is sent and nobody is written to
export type SendPlan = "send" | "already" | "closed";

export function sendPlan(status: string | null | undefined): SendPlan {
  const s = (status ?? "").trim().toUpperCase();
  if (invoiceUnsent(s)) return "send";
  return OUT_STATUSES.has(s) ? "already" : "closed";
}

// "Send it now", start to finish, with PayPal and the database handed in
// so the order of the steps can be tested. `send` is sendExistingInvoice,
// `read` is getInvoicePayment, `mirror` writes the invoices row.
//   closed  nothing was sent and nobody should be written to
//   sent    the invoice is out (just now, or already). Once that is known
//           it is never taken back: if reading or saving afterwards fails,
//           the answer is still sent, with a `warning` and no link.
export type SendNowResult =
  | { kind: "closed"; status: string }
  | {
      kind: "sent";
      sentNow: boolean;
      status: string;
      recipientViewUrl: string | null;
      invoice: unknown;
      warning?: string;
    };

export async function sendNow<P extends { status: string }>(
  id: string,
  deps: {
    send: (id: string) => Promise<{ kind: "sent" | "already" | "closed"; status: string }>;
    read: (id: string) => Promise<P>;
    mirror: (
      id: string,
      payment: P
    ) => Promise<{ invoice: { recipient_view_url?: string | null } }>;
  }
): Promise<SendNowResult> {
  const outcome = await deps.send(id);
  if (outcome.kind === "closed") return { kind: "closed", status: outcome.status };
  const sentNow = outcome.kind === "sent";
  try {
    const payment = await deps.read(id);
    // Paid or cancelled in the moment between the two reads: no message
    // for the buyer. Check PayPal settles it.
    if (!sentNow && sendPlan(payment.status) === "closed") {
      return { kind: "closed", status: payment.status };
    }
    // PayPal has said the invoice is out: a read that still says DRAFT is
    // behind, and saving it would leave the card saying "not sent".
    payment.status = statusAfterSend(payment.status);
    const { invoice } = await deps.mirror(id, payment);
    return {
      kind: "sent",
      sentNow,
      status: payment.status,
      recipientViewUrl: invoice.recipient_view_url?.trim() || null,
      invoice,
    };
  } catch (e) {
    return {
      kind: "sent",
      sentNow,
      status: "SENT",
      recipientViewUrl: null,
      invoice: null,
      warning:
        "The invoice is sent, but the shop could not save that" +
        (e instanceof Error && e.message ? ` (${tidy(e.message)})` : "") +
        ". Press Check PayPal on its card to bring it up to date and fetch the pay link.",
    };
  }
}

// What the admin does once the invoice route has answered:
//   draft    not sent: no message to the buyer, one notice to the seller
//   email    sent: the shop's own email with the breakdown goes
//   dm       sent, link in hand: the message is copied for a Reddit buyer
//   no-link  sent to a Reddit buyer, but the pay link did not come back
export type InvoiceOutcome = "draft" | "email" | "dm" | "no-link";

export function invoiceOutcome(a: {
  sent: boolean;
  to?: string | null; // where the shop's own email would go
  payUrl?: string | null;
}): InvoiceOutcome {
  if (!a.sent) return "draft";
  if (a.to?.trim()) return "email";
  return a.payUrl?.trim() ? "dm" : "no-link";
}

const tidy = (detail: string | null | undefined) =>
  (detail ?? "").replace(/\s+/g, " ").trim().slice(0, 200);

// The one notice the seller gets when the invoice came back as a draft.
export function draftNotice(a: { who: string; detail?: string | null }): string {
  const detail = tidy(a.detail);
  return (
    `PayPal made the invoice for ${a.who} but did not send it, so ${a.who} has not been sent anything yet. ` +
    "The records are held. Press Send it now on the sale's card to send this same invoice. Do not make a second one." +
    (detail ? ` PayPal said: ${detail}` : "")
  );
}

// "Send it now" did not work either.
export function sendAgainFailedNotice(a: { who: string; detail?: string | null }): string {
  const detail = tidy(a.detail);
  return (
    `The invoice for ${a.who} still has not been sent, and nothing has gone to them.` +
    (detail ? ` ${detail}` : "") +
    " You can send the draft from PayPal's own site, then press Check PayPal on the card."
  );
}

// What an unsent invoice's card says under the records.
export function unsentHint(a: { who: string; count: number; byEmail: boolean }): string {
  const held = a.count === 1 ? "The record stays held" : "The records stay held";
  const then = a.byEmail
    ? "emails them the breakdown with the pay link"
    : "copies the message with the pay link for you to paste";
  return (
    `PayPal made this invoice but did not send it, so ${a.who} has not been sent anything yet. ${held} for them. ` +
    `Send it now sends this same invoice through PayPal, then ${then}. ` +
    "Or send the draft from PayPal's own site and press Check PayPal. Do not make a second invoice."
  );
}
