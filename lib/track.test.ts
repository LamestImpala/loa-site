// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import { landingCampaign, landingReferrer, parseTrackBody } from "./track.ts";

const SID = "3f2b8c1e-5d47-4a9b-8e21-0c6d9f7a1b23";

test("click: a known event on a record parses", () => {
  for (const event of ["photo_open", "discogs_click", "bundle_add", "buy_request"]) {
    assert.deepEqual(parseTrackBody({ record_id: 118, event, session_id: SID }), {
      kind: "event",
      recordId: 118,
      event,
      sessionId: SID,
    });
  }
});

test("click: anything else is refused", () => {
  const ok = { record_id: 118, event: "photo_open", session_id: SID };
  const bad: unknown[] = [
    null,
    undefined,
    "photo_open",
    42,
    [],
    {},
    { ...ok, event: "page_view" },
    { ...ok, event: 7 },
    { ...ok, event: undefined },
    { ...ok, record_id: "118" },
    { ...ok, record_id: 0 },
    { ...ok, record_id: -3 },
    { ...ok, record_id: 1.5 },
    { ...ok, record_id: null },
    { ...ok, session_id: "not-a-uuid" },
    { ...ok, session_id: `${SID}; drop table records` },
    { ...ok, session_id: 12 },
    { record_id: 118, event: "photo_open" },
  ];
  for (const body of bad) assert.equal(parseTrackBody(body), null, JSON.stringify(body));
});

test("visit: catalog and record pages parse, the referrer is lowercased", () => {
  assert.deepEqual(parseTrackBody({ event: "visit", path: "/records", session_id: SID }), {
    kind: "visit",
    sessionId: SID,
    path: "/records",
    recordId: null,
    referrerHost: null,
    campaign: null,
  });
  assert.deepEqual(
    parseTrackBody({
      event: "visit",
      path: "/records/r/118-eric-clapton-life-in-12-bars",
      record_id: 118,
      referrer_host: "Old.Reddit.com",
      session_id: SID,
    }),
    {
      kind: "visit",
      sessionId: SID,
      path: "/records/r/118-eric-clapton-life-in-12-bars",
      recordId: 118,
      referrerHost: "old.reddit.com",
      campaign: null,
    }
  );
  // sendBeacon's JSON drops undefined; an explicit null means the same.
  const nulls = parseTrackBody({
    event: "visit",
    path: "/records/reviews",
    record_id: null,
    referrer_host: null,
    session_id: SID,
  });
  assert.equal(nulls?.kind, "visit");
});

// trackView (shop-ui.tsx) logs the crate and cards views as visits.
test("visit: a view choice parses as a visit under /records/view", () => {
  for (const view of ["full", "crate"]) {
    assert.deepEqual(
      parseTrackBody({ event: "visit", path: `/records/view/${view}`, session_id: SID }),
      {
        kind: "visit",
        sessionId: SID,
        path: `/records/view/${view}`,
        recordId: null,
        referrerHost: null,
        campaign: null,
      }
    );
  }
});

test("visit: anything else is refused", () => {
  const ok = { event: "visit", path: "/records", session_id: SID };
  const bad: unknown[] = [
    { ...ok, path: "/admin" },
    { ...ok, path: "/recordsx" },
    { ...ok, path: "/records/<script>" },
    { ...ok, path: "/records?x=1" },
    { ...ok, path: "/records/a b" },
    { ...ok, path: `/records/${"a".repeat(200)}` },
    { ...ok, path: 5 },
    { event: "visit", session_id: SID },
    { ...ok, session_id: "nope" },
    { ...ok, record_id: "118" },
    { ...ok, record_id: 0 },
    { ...ok, referrer_host: "evil.com/path" },
    { ...ok, referrer_host: "a b" },
    { ...ok, referrer_host: "a".repeat(101) },
    { ...ok, referrer_host: 9 },
    { ...ok, referrer_host: "" },
    { ...ok, campaign: "" },
    { ...ok, campaign: "a b" },
    { ...ok, campaign: "a".repeat(41) },
    { ...ok, campaign: 7 },
  ];
  for (const body of bad) assert.equal(parseTrackBody(body), null, JSON.stringify(body));
});

test("landing referrer: a Reddit post's tag wins, then the referring site", () => {
  const own = "curiouserrecords.com";
  // The Reddit app sends no referrer, so the tag is all there is.
  assert.equal(landingReferrer("?utm_source=reddit", "", own), "reddit.com");
  assert.equal(landingReferrer("?coll=Top+Shelf&utm_source=Reddit", "https://old.reddit.com/", own), "reddit.com");
  // So do tagged Instagram and Threads links, and Instagram's own "ig".
  assert.equal(landingReferrer("?utm_source=instagram", "", own), "instagram.com");
  assert.equal(landingReferrer("?utm_source=ig&utm_medium=social", "https://l.instagram.com/", own), "instagram.com");
  assert.equal(landingReferrer("?utm_source=threads", "", own), "threads.com");
  // A tag nobody here writes is ignored rather than stored.
  assert.equal(landingReferrer("?utm_source=spam", "", own), undefined);
  assert.equal(landingReferrer("?utm_source=spam", "https://www.google.com/", own), "www.google.com");
  assert.equal(landingReferrer("", "https://m.facebook.com/x", own), "m.facebook.com");
  assert.equal(landingReferrer("", `https://${own}/r/1`, own), undefined);
  assert.equal(landingReferrer("", "", own), undefined);
});

test("landing campaign: a post's tag is read only beside the Reddit source tag", () => {
  assert.equal(landingCampaign("?utm_source=reddit&utm_campaign=1206-k3f9"), "1206-k3f9");
  assert.equal(landingCampaign("?utm_source=Reddit&utm_campaign=1206-K3F9"), "1206-k3f9");
  assert.equal(landingCampaign("?utm_source=reddit"), undefined);
  assert.equal(landingCampaign("?utm_campaign=1206-k3f9"), undefined);
  assert.equal(landingCampaign("?utm_source=spam&utm_campaign=1206-k3f9"), undefined);
  // The Reddit report would count a campaign from anywhere else as Reddit.
  assert.equal(landingCampaign("?utm_source=instagram&utm_campaign=1206-k3f9"), undefined);
  assert.equal(landingCampaign("?utm_source=threads&utm_campaign=1206-k3f9"), undefined);
  assert.equal(landingCampaign("?utm_source=reddit&utm_campaign=%3Cscript%3E"), undefined);
  const hit = parseTrackBody({
    event: "visit",
    path: "/records",
    session_id: SID,
    campaign: "1206-k3f9",
  });
  assert.equal(hit?.kind === "visit" && hit.campaign, "1206-k3f9");
});

test("short post links: the tag alone names Reddit and the post", () => {
  const own = "curiouserrecords.com";
  assert.equal(landingReferrer("?r=0101-k3f9", "", own), "reddit.com");
  assert.equal(landingCampaign("?r=0101-k3f9"), "0101-k3f9");
  assert.equal(landingCampaign("?r=0101-K3F9"), "0101-k3f9");
  // Anything that isn't a post tag is ignored.
  for (const q of ["?r=", "?r=abc", "?r=friend", "?r=0101-k3f9x", "?r=%3Cscript%3E"]) {
    assert.equal(landingCampaign(q), undefined, q);
    assert.equal(landingReferrer(q, "", own), undefined, q);
  }
  // A full source tag beside it wins.
  assert.equal(landingReferrer("?utm_source=instagram&r=0101-k3f9", "", own), "instagram.com");
  assert.equal(landingCampaign("?utm_source=instagram&r=0101-k3f9"), undefined);
});
