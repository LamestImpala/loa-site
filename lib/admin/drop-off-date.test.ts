import { test } from "node:test";
import assert from "node:assert/strict";
import { dropOffAt, localDay, validDropOffDay } from "./drop-off-date.ts";

// Local-time moments, so the tests read the same in any timezone.
const now = new Date(2026, 11, 11, 9, 30); // Dec 11, 9:30 am

test("localDay is the local calendar day", () => {
  assert.equal(localDay(now), "2026-12-11");
  assert.equal(localDay(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
  assert.equal(localDay(now.toISOString()), "2026-12-11");
});

test("today is stamped with the moment it was marked", () => {
  assert.equal(dropOffAt("2026-12-11", now), now.toISOString());
});

test("an earlier day is stamped at noon and reads back as that day", () => {
  const at = dropOffAt("2026-12-10", now);
  assert.equal(at, new Date(2026, 11, 10, 12).toISOString());
  assert.equal(localDay(at), "2026-12-10");
  assert.ok(Date.parse(at) < now.getTime());
});

test("a day that hasn't happened, or isn't a date, is refused", () => {
  assert.equal(validDropOffDay("2026-12-12", now), false);
  assert.equal(validDropOffDay("2026-02-30", now), false);
  assert.equal(validDropOffDay("", now), false);
  assert.equal(validDropOffDay("12/10/2026", now), false);
  assert.equal(validDropOffDay("2026-12-10", now), true);
  assert.throws(() => dropOffAt("2026-12-12", now));
});
