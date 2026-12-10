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
  // Subjects (as subjectKey) of mail the admin sent to Junk by hand.
  junked?: string[];
};

export const BLOCKED_REASON = "You marked this sender as junk";
export const MANUAL_REASON = "Marked as junk by you";
export const SUBJECT_REASON = "Same subject as mail you marked as junk";

// How far back a hand-junked message still files mail with its subject.
export const SUBJECT_DAYS = 90;

// How long junk stays in the Sell page's Junk view. Older junk is still in
// the table; it just stops being listed.
export const JUNK_DAYS = 14;

// Services and banks whose notices get faked. orders@ has an account with
// none of them, so a subject or sender name carrying one, from somewhere
// that isn't theirs, is an impersonation. So is a body carrying one beside
// a link to somewhere that is neither the sender's site nor the service's
// own: a buyer can mention a bank, or share a Dropbox link, but a notice
// "from" one that sends the reader elsewhere is a fake. Names a buyer
// might put in a subject (PayPal, a carrier) and names mail apps sign with
// (Outlook, Yahoo) are left out on purpose, and the banks are spelled out
// in full so a band or an album title can't match one.
//
// A bank's fakes often keep the real notice's own links and hide the bait
// among them, so for a bank a link to its own site, in mail that didn't
// come from it, counts as well.
type Brand = { name: string; re: RegExp; domains: string[]; bank?: boolean };
const BRANDS: Brand[] = [
  {
    name: "American Express",
    re: /\bamerican ?express\b|\bamex\b/i,
    // "amex" is a top-level domain of theirs (go.amex).
    domains: ["americanexpress.com", "aexp.com", "aexp-static.com", "amex.com", "amex"],
    bank: true,
  },
  {
    name: "Bank of America",
    re: /\bbank of america\b/i,
    domains: ["bankofamerica.com", "bofa.com"],
    bank: true,
  },
  { name: "Wells Fargo", re: /\bwells fargo\b/i, domains: ["wellsfargo.com", "wf.com"], bank: true },
  { name: "Capital One", re: /\bcapital one\b/i, domains: ["capitalone.com"], bank: true },
  {
    name: "Chase",
    re: /\bchase (bank|online|card|fraud)\b|\bjpmorgan\b/i,
    domains: ["chase.com", "jpmorgan.com", "jpmorganchase.com"],
    bank: true,
  },
  {
    name: "Citibank",
    re: /\bciti ?bank\b|\bciti ?cards?\b/i,
    domains: ["citi.com", "citibank.com", "citicards.com"],
    bank: true,
  },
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

// Where a buyer's own links go: the shop, the places records are listed
// and shown. A link to one of these beside a service's name is a person
// writing about a record, not a notice.
const BUYER_SITES = [
  "curiouserrecords.com",
  "lateonsetaudiophile.com",
  "discogs.com",
  "reddit.com",
  "redd.it",
  "imgur.com",
  "ebay.com",
  "youtube.com",
  "youtu.be",
  "paypal.com",
];

// Services orders@ really has an account with (Google Merchant Center
// writes to it). Their notices are real, footers and all, so mail from
// them is treated like mail from someone the shop has dealt with.
const ACCOUNT_SITES = ["google.com"];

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
    "\\baccount (is|has been|was|will be) (limited|restricted|suspended|locked|frozen|deactivated)\\b",
    "\\bdisputed (transaction|charge|payment)\\b",
    "\\bverify (a|your) recent (purchase|transaction|payment|activity)\\b",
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

// A subject as compared between two messages: case, spacing and any
// "Re:" / "Fwd:" in front ignored.
export function subjectKey(subject: string | null | undefined): string {
  return (subject ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^((re|fwd?|aw|wg)\s*:\s*)+/, "")
    .trim();
}

// A subject shorter than this ("Hello", "Question") is too ordinary to
// file a stranger's mail by.
export const SUBJECT_MIN = 12;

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
  if (ACCOUNT_SITES.some((d) => within(from, d))) return null;
  const label = `${mail.subject ?? ""}\n${mail.fromName ?? ""}`;
  const body = bodyText({ text_body: mail.text, html_body: mail.html });
  const links = linkHosts(mail);
  const away = links.filter((h) => siteOf(h) !== siteOf(from));
  for (const b of BRANDS) {
    const theirs = (host: string) => b.domains.some((d) => within(host, d));
    if (theirs(from)) continue;
    const baited =
      away.some((h) => !theirs(h) && !BUYER_SITES.includes(siteOf(h))) ||
      (b.bank === true && links.some(theirs));
    if (b.re.test(label) || (b.re.test(body) && baited)) {
      return `Claims to be ${b.name} but was sent from ${from}`;
    }
  }

  const elsewhere = away[0];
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

  const subject = subjectKey(mail.subject);
  if (subject.length >= SUBJECT_MIN && (ctx.junked ?? []).includes(subject)) {
    return SUBJECT_REASON;
  }

  const key = bodyKey({ text_body: mail.text, html_body: mail.html });
  if (key && (ctx.earlier ?? []).includes(key)) {
    return "The same message again from this sender";
  }
  return null;
}
