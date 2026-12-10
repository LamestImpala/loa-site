// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BLOCKED_REASON,
  SUBJECT_REASON,
  bodyKey,
  junkReason,
  linkHosts,
  subjectKey,
  type JunkMail,
} from "./junk.ts";

const mail = (over: Partial<JunkMail>): JunkMail => ({
  fromEmail: "someone@example.com",
  fromName: null,
  subject: "Hello",
  text: "Do you still have the Helmet record?",
  html: null,
  ...over,
});
const stranger = { rule: null, known: false };

// The two kinds of junk that prompted the filter, as they arrived.
const teams = mail({
  fromEmail: "officeteams-orders@email.cz",
  subject: "New Message on Microsoft Teams Meeting - orders",
  text: "MICROSOFT TEAMS\n\nHi,\n\n1 unread mention\n\nYOUR TEAMMATES ARE TRYING TO REACH YOU\n\nReply, Go to conversation [https://cloudmegs.site/scsnew/indexx.html]",
  html: '<a href="https://cloudmegs.site/scsnew/indexx.html">Go to conversation</a>',
});
const pitch = mail({
  fromEmail: "partnerships@fatberrydsp.site",
  subject: "Re: Plug-ins your customers can try first",
  text: "Hi again,\n\nThe partner terms are still here:\nhttps://fatberrydsp.com/api/marketing/click/x4\n\nNot for you? Reply stop, or unsubscribe here: https://fatberrydsp.com/api/marketing/unsubscribe/3",
});

test("a stranger writing about records gets through", () => {
  assert.equal(junkReason(mail({}), stranger), null);
  assert.equal(
    junkReason(
      mail({
        subject: "PayPal invoice question",
        text: "Did my payment go through? Here's the listing: https://www.discogs.com/release/123\n\nGet Outlook for iOS<https://aka.ms/o0ukef>",
      }),
      stranger
    ),
    null
  );
});

test("a faked service notice is junk, the real service is not", () => {
  assert.equal(junkReason(teams, stranger), "Claims to be Microsoft but was sent from email.cz");
  assert.equal(
    junkReason(mail({ fromEmail: "noreply@email.teams.microsoft.com", subject: "Microsoft Teams" }), stranger),
    null
  );
  // The name in the sender's display name counts too.
  assert.match(
    junkReason(mail({ fromEmail: "x@gmail.com", fromName: "DocuSign", subject: "Please sign" }), stranger) ?? "",
    /^Claims to be DocuSign/
  );
});

test("a mailbox or password notice with a link elsewhere is junk", () => {
  const notice = mail({
    fromEmail: "admin@mail-support.example",
    subject: "Notice",
    text: "Your mailbox is almost full. Keep your account: https://storage-fix.example.net/login",
  });
  assert.equal(
    junkReason(notice, stranger),
    "Fake account notice with a link to storage-fix.example.net"
  );
  // The same words with no link, or a link to the sender's own site, aren't enough.
  assert.equal(junkReason({ ...notice, text: "Your mailbox is almost full." }, stranger), null);
  assert.equal(
    junkReason(
      { ...notice, text: "Your mailbox is almost full: https://www.mail-support.example/x" },
      stranger
    ),
    null
  );
});

test("bulk mail from a stranger is junk: unsubscribe wording or list headers", () => {
  assert.equal(junkReason(pitch, stranger), "Bulk mail from a sender you haven't dealt with");
  assert.equal(
    junkReason(mail({ headers: { "List-Unsubscribe": "<mailto:u@example.com>" } }), stranger),
    "Bulk mail from a sender you haven't dealt with"
  );
  assert.equal(
    junkReason(mail({ headers: { Precedence: "bulk" } }), stranger),
    "Bulk mail from a sender you haven't dealt with"
  );
  assert.equal(junkReason(mail({ headers: { Precedence: "normal" } }), stranger), null);
});

test("the same body again from one sender is junk; a new message is not", () => {
  const first = mail({ text: "Buy  my\nSEO service" });
  const earlier = [bodyKey({ text_body: "buy my seo SERVICE", html_body: null })];
  assert.equal(
    junkReason(first, { ...stranger, earlier }),
    "The same message again from this sender"
  );
  assert.equal(junkReason(mail({ text: "Something else" }), { ...stranger, earlier }), null);
  // Two empty messages aren't a repeat.
  assert.equal(junkReason(mail({ text: "" }), { ...stranger, earlier: [""] }), null);
});

test("anyone the shop has dealt with skips every check", () => {
  const known = { rule: null, known: true };
  assert.equal(junkReason(teams, known), null);
  assert.equal(junkReason(pitch, known), null);
});

test("the admin's own call wins: block over known, allow over the checks", () => {
  assert.equal(junkReason(mail({}), { rule: "block", known: true }), BLOCKED_REASON);
  assert.equal(junkReason(teams, { rule: "allow", known: false }), null);
  assert.equal(junkReason(pitch, { rule: "allow", known: false }), null);
});

test("link hosts: text URLs and clickable hrefs only", () => {
  assert.deepEqual(
    linkHosts({
      text: "see https://A.example.com/x and http://b.example.org.",
      html: '<html xmlns="http://www.w3.org/1999/xhtml"><img src="https://img.example.net/p.png"><a href="https://c.example.io/y">y</a>',
    }).sort(),
    ["a.example.com", "b.example.org", "c.example.io"]
  );
  assert.deepEqual(linkHosts({ text: null, html: null }), []);
});

// The December wave: fake American Express notices from throwaway
// domains, the brand only in the body, the bait link somewhere else.
const amex = mail({
  fromEmail: "donotreplyus@scot.net",
  subject: "Your account has been limited due to non-compliance issues",
  text: "Your account is limited due to non-compliance issues\nAmerican Express Logo [https://ecp.yusercontent.com/mail?url=https%3A%2F%2Fcdaas.americanexpress.com%2Flogo.png]\nReview your account: https://secure-review.example.net/axp",
});

test("a bank named in the body beside a link elsewhere is an impersonation", () => {
  assert.equal(
    junkReason(amex, stranger),
    "Claims to be American Express but was sent from scot.net"
  );
  // HTML only, as some of them arrived.
  assert.equal(
    junkReason(
      mail({
        fromEmail: "soft@info.net",
        subject: "Your Disputed transaction is available for review",
        text: null,
        html: '<p>AMERICAN EXPRESS</p><a href="https://aexpfeedback.ca1.qualtrics.com/x">Review</a>',
      }),
      stranger
    ),
    "Claims to be American Express but was sent from info.net"
  );
  // In the body of a "sign this" notice, the service is caught the same way.
  assert.equal(
    junkReason(
      mail({
        fromEmail: "dse_na4_orders@info.net",
        subject: "Please Review & Sign: New Document",
        text: "Hi orders, a new document has been shared with you. Use the button below to access it through OneDrive. https://docs-share.example.org/view",
      }),
      stranger
    ),
    "Claims to be Microsoft but was sent from info.net"
  );
  // The real thing is let in.
  assert.equal(
    junkReason(
      mail({
        fromEmail: "noreply@welcome.americanexpress.com",
        subject: "Your American Express statement",
        text: "View it: https://www.americanexpress.com/statement",
      }),
      stranger
    ),
    null
  );
});

test("a buyer who mentions a bank or shares a file link gets through", () => {
  assert.equal(
    junkReason(mail({ text: "Can I pay the invoice with American Express?" }), stranger),
    null
  );
  assert.equal(
    junkReason(
      mail({
        fromEmail: "buyer@gmail.com",
        text: "Photos of the sleeve damage are in Dropbox: https://www.dropbox.com/s/abc/photos",
      }),
      stranger
    ),
    null
  );
  // A bank beside a link to a listing is still a buyer.
  assert.equal(
    junkReason(
      mail({
        fromEmail: "buyer@gmail.com",
        text: "Do you take Amex for this one? https://curiouserrecords.com/r/12-helmet-meantime",
      }),
      stranger
    ),
    null
  );
  // A band and an album are not a bank.
  assert.equal(
    junkReason(
      mail({ text: "Do you have The Chase by Wolfgang? https://www.discogs.com/release/1" }),
      stranger
    ),
    null
  );
});

test("an account notice with a link elsewhere is junk whoever it claims to be", () => {
  assert.equal(
    junkReason(
      mail({
        fromEmail: "alerts@kiwi.net",
        subject: "Attempted Purchase: Please verify a recent purchase",
        text: "Please verify a recent purchase. https://card-check.example.com/v",
      }),
      stranger
    ),
    "Fake account notice with a link to card-check.example.com"
  );
});

test("a subject the admin junked by hand files the next one from a stranger", () => {
  const junked = [subjectKey("LOAN FUNDING / FINANCING OFFER")];
  const again = mail({
    fromEmail: "other@elsewhere.example",
    subject: "Re:  Loan funding / financing offer",
    text: "A different body this time.",
  });
  assert.equal(junkReason(again, { ...stranger, junked }), SUBJECT_REASON);
  // Not for a sender the shop knows or the admin allowed.
  assert.equal(junkReason(again, { rule: null, known: true, junked }), null);
  assert.equal(junkReason(again, { rule: "allow", known: false, junked }), null);
  // A subject too ordinary to go by is never matched.
  assert.equal(
    junkReason(mail({ subject: "Hello" }), { ...stranger, junked: [subjectKey("Hello")] }),
    null
  );
  assert.equal(junkReason(mail({ subject: null }), { ...stranger, junked: [""] }), null);
});

test("subjectKey ignores case, spacing and reply prefixes", () => {
  assert.equal(subjectKey("  RE: Fwd:  Your   Account "), "your account");
  assert.equal(subjectKey(null), "");
});

test("a bank's fake that links only to the bank's own site is still caught", () => {
  assert.equal(
    junkReason(
      mail({
        fromEmail: "donotreply_us@secure.net",
        subject: "Your account has been limited due to non-compliance issues",
        text: null,
        html: '<p>American Express</p><a href="https://go.amex/review">Review</a>',
      }),
      stranger
    ),
    "Claims to be American Express but was sent from secure.net"
  );
});

test("mail from a service orders@ has an account with is never checked", () => {
  assert.equal(
    junkReason(
      mail({
        fromEmail: "googlebase-noreply@google.com",
        subject: "Your Merchant Center account has been suspended",
        text: "Your account has been suspended. Details: https://c.gle/abc\n\nChange your email preferences or unsubscribe.",
        headers: { "List-Unsubscribe": "<https://c.gle/u>" },
      }),
      stranger
    ),
    null
  );
  // Unless the admin blocked the address.
  assert.equal(
    junkReason(mail({ fromEmail: "ads-noreply@google.com" }), { rule: "block", known: false }),
    BLOCKED_REASON
  );
});
