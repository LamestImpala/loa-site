// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import { DONT_COUNT_URL, hasNoTrackCookie } from "./no-track.ts";

test("the opt-out cookie is found only under its exact name and value", () => {
  assert.equal(hasNoTrackCookie("cr_no_track=1"), true);
  assert.equal(hasNoTrackCookie("a=b; cr_no_track=1; c=d"), true);
  for (const c of [null, undefined, "", "cr_no_track=", "cr_no_track=0", "xcr_no_track=1", "a=cr_no_track=1"]) {
    assert.equal(hasNoTrackCookie(c), false, String(c));
  }
});

test("the link is on the shop's own domain, where the cookie has to live", () => {
  assert.equal(DONT_COUNT_URL, "https://curiouserrecords.com/api/count-me?set=off");
});
