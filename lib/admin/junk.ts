import type { ShopMessage } from "../supabase.ts";
import { bodyText } from "./messages.ts";

// The junk filter for mail to orders@. /api/email-inbound asks junkReason
// about each new message; a reason files it as "junk" (off the Sell page,
// no copy to the admin's mailbox) and null lets it through. Pure.
//
// It is built to miss junk rather than hide a buyer: the admin's own call
// on a sender always wins, mail from anyone the shop has dealt with is
// never checked, and each check looks for something a person writing
// about records doesn't send.

// The admin's call on one address: "block" is always junk, "allow" never.
export type SenderRule = "block" | "allow";

export type JunkMail = {
  fromEmail: string;
  fromName: string | null;
  subject: string | null;
  text: string | null;
  html: string | null;
  headers?: Record<string, string> | null;
};

export type JunkContext = {
  rule: SenderRule | null;
  // A buyer on a request or an order, someone the shop has written to, or
  // a message carrying the ref code of a real request.
  known: boolean;
  // Bodies of this sender's other recent mail, for the repeat check.
  earlier?: string[];
};

export const BLOCKED_REASON = "You marked this sender as junk";
export const MANUAL_REASON = "Marked as junk by you";

// How long junk stays in the Sell page's Junk view. Older junk is still in
// the table; it just stops being listed.
export const JUNK_DAYS = 14;

// Services whose notices get faked. orders@ has an account with none of
// them, so a subject or sender name carrying one, from somewhere that
// isn't theirs, is an impersonation. Names a buyer might put in a subject
// (PayPal, a carrier) and names mail apps sign with (Outlook, Yahoo) are
// left out on purpose.
const BRANDS: { name: string; re: RegExp; domains: string[] }[] = [
  {
    name: "Microsoft",
    re: /\bmicrosoft\b|\boffice ?365\b|\bsharepoint\b|\bonedrive\b/i,
    domains: ["microsoft.com", "office.com", "office365.com", "sharepoint.com", "onmicrosoft.com"],
  },
  { name: "DocuSign", re: /\bdocusign\b/i, domains: ["docusign.com", "docusign.net"] },
  { name: "Dropbox", re: /\bdropbox\b/i, domains: ["dropbox.com", "dropboxmail.com"] },
  { name: "Adobe", re: /\badobe (sign|acrobat)\b/i, domains: ["adobe.com", "adobesign.com"] },
  { name: "Apple", re: /\bapple id\b|\bicloud\b/i, domains: ["apple.com", "icloud.com"] },
];

// Notices about a mailbox, a password or a work chat. orders@ is an
// address the site receives for: it has no mailbox to fill, no password
// to expire and no chat to be mentioned in.
const FAKE_NOTICE_RE = new RegExp(
  [
    "\\bunread (mention|message)s?\\b",
    "\\btrying to reach you\\b",
    "\\bpassword (will expire|expires|has expired|is expiring|is about to expire)\\b",
    "\\b(mailbox|inbox|email storage|mail storage) (is |is almost |has |will be |quota )?(almost full|full|exceeded|suspended|deactivated|closed)\\b",
    "\\b(messages|emails|mails) (are|were|have been) (held|pending|quarantined|suspended|blocked|undelivered)\\b",
  ].join("|"),
  "i"
);

// Wording every mailing list carries and a person writing by hand doesn't.
const BULK_RE =
  /\bunsubscribe\b|\breply (with )?["']?stop\b|\bopt[- ]out\b|\b(email|notification|mailing) preferences\b/i;

function domainOf(email: string): string {
  return email.slice(email.lastIndexOf("@") + 1).trim().toLowerCase();
}

function within(domain: string, parent: string): boolean {
  return domain === parent || domain.endsWith(`.${parent}`);
}

// The part of a host a sender and its links share when they're one
// outfit: the last two labels, or three under a two-letter country code
// with a generic second level (example.co.uk).
function siteOf(host: string): string {
  const labels = host.toLowerCase().replace(/\.$/, "").split(".");
  const three =
    labels.length > 2 &&
    labels[labels.length - 1].length === 2 &&
    /^(co|com|org|net|ac|gov|edu)$/.test(labels[labels.length - 2]);
  return labels.slice(three ? -3 : -2).join(".");
}

// Hosts of every web link in the mail: hrefs in the HTML, URLs in the text.
export function linkHosts(mail: Pick<JunkMail, "text" | "html">): string[] {
  const hosts = new Set<string>();
  const host = "https?:\\/\\/([a-z0-9.-]+\\.[a-z]{2,})";
  for (const m of (mail.text ?? "").matchAll(new RegExp(host, "gi"))) {
    hosts.add(m[1].toLowerCase());
  }
  // Only what a reader can click: not image sources or the doctype.
  for (const m of (mail.html ?? "").matchAll(new RegExp(`href\\s*=\\s*["']?\\s*${host}`, "gi"))) {
    hosts.add(m[1].toLowerCase());
  }
  return [...hosts];
}

// The body as compared between two messages: case and spacing ignored.
export function bodyKey(m: Pick<ShopMessage, "text_body" | "html_body">): string {
  return bodyText(m).toLowerCase().replace(/\s+/g, " ").trim();
}

function header(headers: JunkMail["headers"], name: string): string {
  for (const [k, v] of Object.entries(headers ?? {})) {
    if (k.toLowerCase() === name && typeof v === "string") return v;
  }
  return "";
}

// Why this mail is junk, in words for the Junk list, or null to let it in.
export function junkReason(mail: JunkMail, ctx: JunkContext): string | null {
  if (ctx.rule === "block") return BLOCKED_REASON;
  if (ctx.rule === "allow" || ctx.known) return null;

  const from = domainOf(mail.fromEmail);
  const label = `${mail.subject ?? ""}\n${mail.fromName ?? ""}`;
  const brand = BRANDS.find((b) => b.re.test(label));
  if (brand && !brand.domains.some((d) => within(from, d))) {
    return `Claims to be ${brand.name} but was sent from ${from}`;
  }

  const body = bodyText({ text_body: mail.text, html_body: mail.html });
  const elsewhere = linkHosts(mail).find((h) => siteOf(h) !== siteOf(from));
  if (elsewhere && FAKE_NOTICE_RE.test(`${mail.subject ?? ""}\n${body}`)) {
    return `Fake account notice with a link to ${elsewhere}`;
  }

  if (
    header(mail.headers, "list-unsubscribe") ||
    /^(bulk|junk|list)$/i.test(header(mail.headers, "precedence").trim()) ||
    BULK_RE.test(body)
  ) {
    return "Bulk mail from a sender you haven't dealt with";
  }

  const key = bodyKey({ text_body: mail.text, html_body: mail.html });
  if (key && (ctx.earlier ?? []).includes(key)) {
    return "The same message again from this sender";
  }
  return null;
}
