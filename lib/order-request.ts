import { ADMIN_EMAIL } from "./supabase.ts";
import { bundleBreakdown, REF_CODE_ALPHABET, type BundleItem } from "./records.ts";
import { ORDERS_ADDRESS } from "./email.ts";
import {
  bundleKindSummary,
  countKinds,
  itemName,
  itemSpecShort,
  shippingSentence,
  SHIP_TO_RULE,
} from "./items.ts";
import { HOLD_HOURS } from "./admin/orders.ts";
import { shippingPauseSentence, type ShippingPause } from "./shipping-pause.ts";
import { ADMIN_URL } from "./hosts.ts";
import { bundleDealLine, formatDollars } from "./bundle-deal.ts";

// The shop's "Request to buy": what the two forms (email, Reddit DM) may
// send, and the two emails that go out when an email request lands — a
// notification to the admin and a confirmation to the buyer. Pure; the
// route owns the database and Resend.

export const MAX_REQUEST_RECORDS = 40;
export const MAX_NAME = 80;
export const MAX_USERNAME = 40;
export const MAX_MESSAGE = 1000;
export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const SHOP_URL = "https://curiouserrecords.com";
export const ADMIN_REQUESTS_URL = `${ADMIN_URL}/sell#requests`;

const REF_CODE_RE = new RegExp(`^CR-[${REF_CODE_ALPHABET}]{4}$`);

export type OrderRequestBody =
  | {
      channel: "email";
      recordIds: number[];
      buyerName: string | null;
      buyerEmail: string;
      message: string | null;
    }
  | {
      // The Reddit DM path: the browser already put its ref code in the DM,
      // so the saved row has to carry that same code.
      channel: "reddit";
      recordIds: number[];
      buyerUsername: string | null;
      refCode: string | null;
    };

export type ParsedBody =
  | { ok: true; body: OrderRequestBody }
  | { ok: true; honeypot: true }
  | { ok: false; error: string };

// Strict shape check for the public endpoint. A filled honeypot ("website")
// means a bot: the caller answers as if it worked and does nothing.
export function parseOrderRequestBody(raw: unknown): ParsedBody {
  if (!raw || typeof raw !== "object") return { ok: false, error: "Invalid request" };
  const b = raw as Record<string, unknown>;
  if (typeof b.website === "string" && b.website.trim()) return { ok: true, honeypot: true };
  const ids = Array.isArray(b.record_ids) ? [...new Set(b.record_ids as unknown[])] : [];
  if (
    ids.length === 0 ||
    ids.length > MAX_REQUEST_RECORDS ||
    ids.some((id) => !Number.isInteger(id) || (id as number) <= 0)
  ) {
    return { ok: false, error: "Pick at least one record" };
  }
  if (b.channel === "reddit") {
    const code = typeof b.ref_code === "string" ? b.ref_code.trim().toUpperCase() : "";
    if (code && !REF_CODE_RE.test(code)) return { ok: false, error: "Invalid request" };
    // The trigger keeps the handle only if it looks like a real one.
    const handle =
      typeof b.buyer_username === "string"
        ? b.buyer_username.trim().replace(/^\/?u\//i, "").slice(0, MAX_USERNAME)
        : "";
    return {
      ok: true,
      body: {
        channel: "reddit",
        recordIds: ids as number[],
        buyerUsername: handle || null,
        refCode: code || null,
      },
    };
  }
  const email = typeof b.buyer_email === "string" ? b.buyer_email.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    return { ok: false, error: "Enter a valid email address" };
  }
  const name = typeof b.buyer_name === "string" ? b.buyer_name.trim().slice(0, MAX_NAME) : "";
  const message =
    typeof b.message === "string" ? b.message.trim().slice(0, MAX_MESSAGE) : "";
  return {
    ok: true,
    body: {
      channel: "email",
      recordIds: ids as number[],
      buyerName: name || null,
      buyerEmail: email,
      message: message || null,
    },
  };
}

export type RequestEmailArgs = {
  refCode: string;
  buyerName: string | null;
  buyerEmail: string;
  message: string | null;
  items: BundleItem[];
  // The away notice in force when the request came in, if any.
  shippingPause?: ShippingPause | null;
  // Of the items: the ones this request put on hold, and the ones another
  // buyer already had, which this buyer is next in line for.
  held?: BundleItem[];
  pending?: BundleItem[];
  // The weekend bundle deal was on when the request came in, so its
  // totals take it off, as the trigger did when it saved the request.
  dealOn?: boolean;
};

const names = (items: BundleItem[]) => items.map((r) => itemName(r.artist, r.title)).join("; ");

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function quoteLines(items: BundleItem[], dealOn = false) {
  const b = bundleBreakdown(items, 0, dealOn);
  const { lines, subtotal, shipping, deal, shippingDetail, shippingNote } = b;
  const total = formatDollars(b.total);
  const text = [
    ...lines,
    "",
    `Subtotal: $${subtotal}`,
    `Shipping: $${shipping}${shippingDetail ? ` (${shippingDetail})` : ""}`,
    ...(shippingNote ? [shippingNote] : []),
    ...(deal > 0 ? [bundleDealLine(deal)] : []),
    `Total: ${total}`,
  ].join("\n");
  const html = `<ol>${b.items
    .map((r) => {
      const spec = itemSpecShort(r);
      return `<li>${escapeHtml(r.artist)} — ${escapeHtml(r.title)}${
        spec ? ` <span style="color:#666">(${escapeHtml(spec)})</span>` : ""
      } — $${r.price}</li>`;
    })
    .join("")}</ol><p>Subtotal $${subtotal} · Shipping $${shipping}${
    shippingDetail ? ` (${escapeHtml(shippingDetail)})` : ""
  }${deal > 0 ? ` · ${escapeHtml(bundleDealLine(deal))}` : ""} · <strong>Total ${total}</strong></p>${shippingNote ? `<p style="color:#666">${escapeHtml(shippingNote)}</p>` : ""}`;
  return { text, html, total };
}

// "record" when the request is all records, "poster"/"equipment" when it's
// all one of those, "" for a mix — so the subject line reads naturally.
function requestNoun(items: BundleItem[]): string {
  const n = countKinds(items);
  const kinds = (["record", "poster", "gear"] as const).filter((k) => n[k] > 0);
  if (kinds.length !== 1) return "";
  return kinds[0] === "gear" ? "equipment" : kinds[0];
}

export function buyerDisplay(name: string | null, email: string): string {
  return name ? `${name} <${email}>` : email;
}

// To the admin: everything needed to act without opening the portal, with
// Reply-To the buyer so a Gmail reply goes straight to them.
export function adminNotificationEmail(a: RequestEmailArgs) {
  const q = quoteLines(a.items, a.dealOn);
  const who = buyerDisplay(a.buyerName, a.buyerEmail);
  const noun = requestNoun(a.items);
  const subject = `New ${noun ? `${noun} ` : ""}request ${a.refCode} from ${a.buyerName || a.buyerEmail} — ${q.total}`;
  const what = bundleKindSummary(a.items);
  const held = a.held ?? [];
  const pending = a.pending ?? [];
  const status = [
    held.length > 0 ? `On hold for this buyer for ${HOLD_HOURS} hours: ${names(held)}.` : "",
    pending.length > 0
      ? `Another buyer asked first: ${names(pending)}. This buyer was told it's pending sale and that you'll let them know if it falls through.`
      : "",
  ].filter(Boolean);
  const text = [
    `${who} wants to buy ${what} (Ref: ${a.refCode}).`,
    "",
    q.text,
    "",
    ...status,
    a.message ? `Their note:\n${a.message}\n` : "",
    `Open it on the Sell page: ${ADMIN_REQUESTS_URL}`,
    `Reply to this email to answer ${a.buyerEmail}, or reply from the admin's Sell page as ${ORDERS_ADDRESS}.`,
  ]
    .filter((l) => l !== "")
    .join("\n");
  const html = `<p><strong>${escapeHtml(who)}</strong> wants to buy ${what} (Ref: <code>${a.refCode}</code>).</p>${q.html}${status
    .map((s) => `<p><strong>${escapeHtml(s)}</strong></p>`)
    .join("")}${
    a.message ? `<p><em>Their note:</em></p><blockquote>${escapeHtml(a.message).replace(/\n/g, "<br>")}</blockquote>` : ""
  }<p><a href="${ADMIN_REQUESTS_URL}">Open it on the Sell page</a></p><p style="color:#666">Reply to this email to answer ${escapeHtml(a.buyerEmail)}, or reply from the admin's Sell page as ${ORDERS_ADDRESS}.</p>`;
  return { to: ADMIN_EMAIL, subject, text, html, replyTo: a.buyerEmail };
}

export type PaidEmailArgs = {
  buyer: string; // the order's buyer: a Reddit handle, or a name for an email order
  buyerEmail: string | null;
  invoiceId: string;
  total: number | null; // the invoice total, when our copy of the invoice has one
  // What the payment just sold. Empty when the order's records had
  // already been sold or moved before the payment landed.
  items: { artist: string; title: string; price: number | null }[];
};

// To the admin when PayPal reports an invoice paid: who paid, what to
// pull, and the pick list. Paying is otherwise silent — the order just
// moves from the Inbox to the Ship pages.
export function adminPaidNotificationEmail(a: PaidEmailArgs) {
  const who = a.buyerEmail ? buyerDisplay(a.buyer, a.buyerEmail) : `u/${a.buyer}`;
  const n = a.items.length;
  const money = a.total != null ? ` — $${a.total}` : "";
  const count = n ? ` (${n} ${n === 1 ? "item" : "items"})` : "";
  const subject = `Paid: ${a.buyer}${money}${count}`;
  const lead = `${who} paid PayPal invoice ${a.invoiceId}${
    a.total != null ? ` ($${a.total})` : ""
  }.`;
  const line = (r: PaidEmailArgs["items"][number]) =>
    `${r.artist} — ${r.title}${r.price != null ? ` — $${r.price}` : ""}`;
  const next = n
    ? { label: "Pull them from the shelf", url: `${ADMIN_URL}/pick` }
    : { label: "Check the order", url: `${ADMIN_URL}/ship` };
  const moved =
    "Its records were already sold or moved before the payment landed, so nothing new is on the pick list.";
  const text = [
    lead,
    "",
    ...(n ? a.items.map((r, i) => `${i + 1}. ${line(r)}`) : [moved]),
    "",
    `${next.label}: ${next.url}`,
  ].join("\n");
  const html = `<p>${escapeHtml(lead)}</p>${
    n
      ? `<ol>${a.items.map((r) => `<li>${escapeHtml(line(r))}</li>`).join("")}</ol>`
      : `<p>${moved}</p>`
  }<p><a href="${next.url}">${next.label}</a></p>`;
  return {
    to: ADMIN_EMAIL,
    subject,
    text,
    html,
    ...(a.buyerEmail ? { replyTo: a.buyerEmail } : {}),
  };
}

// A name the confirmation may repeat back: a few words of letters, spaces,
// hyphens and apostrophes. Anything else (links, digits, a sentence) gets
// the plain greeting, because the name is typed by whoever filled in the
// form and the email goes to an address nobody has verified.
const GREETING_NAME_RE = /^\p{L}[\p{L}\p{M}'’-]*(?: [\p{L}\p{M}'’-]+){0,2}$/u;
const MAX_GREETING_NAME = 40;

export function greetingName(name: string | null): string | null {
  const n = (name ?? "").trim().replace(/\s+/g, " ");
  return n && n.length <= MAX_GREETING_NAME && GREETING_NAME_RE.test(n) ? n : null;
}

// To the buyer: the quote, the ref code, and what happens next. Reply-To is
// the orders address so an answer lands in the admin Inbox. It never
// carries the buyer's note and greets by name only when greetingName()
// allows: the form would otherwise send a stranger's words to any address
// from the shop's own domain. The admin notification keeps both.
export function buyerConfirmationEmail(a: RequestEmailArgs) {
  const q = quoteLines(a.items, a.dealOn);
  const name = greetingName(a.buyerName);
  const hi = name ? `Hi ${name}!` : "Hi!";
  const noun = requestNoun(a.items);
  const subject = `Got your ${noun ? `${noun} ` : ""}request (Ref ${a.refCode})`;
  const ships = shippingSentence(a.items);
  const away = a.shippingPause ? shippingPauseSentence(a.shippingPause) : "";
  const pending = a.pending ?? [];
  const allPending = pending.length > 0 && pending.length === a.items.length;
  const wait =
    pending.length === 0
      ? ""
      : `${
          allPending
            ? "This is pending sale: another buyer asked first."
            : `Pending sale, because another buyer asked first: ${names(pending)}.`
        } I've saved your request, and I'll email you from this address if that sale falls through.`;
  const next = allPending
    ? "There's nothing to pay or do for now."
    : `I'll reply from this address, usually within a day, to confirm what's available. Payment is a PayPal Goods & Services invoice (I cover the fee), sent to this email once we've settled the list. ${SHIP_TO_RULE} ${ships}`;
  const text = [
    hi,
    "",
    `Thanks for your request from ${SHOP_URL}. Here's what you asked about:`,
    "",
    q.text,
    "",
    `Ref: ${a.refCode}`,
    "",
    ...(wait ? [wait, ""] : []),
    next,
    "",
    ...(away ? [away, ""] : []),
    "Curiouser Records",
  ]
    .filter((l) => l !== "")
    .join("\n");
  const html = `<p>${escapeHtml(hi)}</p><p>Thanks for your request from <a href="${SHOP_URL}">curiouserrecords.com</a>. Here's what you asked about:</p>${q.html}<p>Ref: <code>${a.refCode}</code></p>${
    wait ? `<p><strong>${escapeHtml(wait)}</strong></p>` : ""
  }<p>${escapeHtml(next)}</p>${
    away ? `<p><strong>${escapeHtml(away)}</strong></p>` : ""
  }<p>Curiouser Records</p>`;
  return { to: a.buyerEmail, subject, text, html, replyTo: ORDERS_ADDRESS };
}
