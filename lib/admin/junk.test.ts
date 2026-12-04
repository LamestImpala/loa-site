// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import { BLOCKED_REASON, bodyKey, junkReason, linkHosts, type JunkMail } from "./junk.ts";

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
