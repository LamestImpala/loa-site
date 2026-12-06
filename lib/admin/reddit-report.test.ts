// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import type { RecordEventRow, RedditPost, ShopVisitRow } from "../supabase.ts";
import { fromReddit, redditReport } from "./reddit-report.ts";

const T0 = Date.parse("2026-12-06T16:00:00Z");
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const when = (ms: number) => new Date(T0 + ms).toISOString();

const post = (id: number, ms: number, over: Partial<RedditPost> = {}): RedditPost => ({
  id,
  kind: "weekly",
  parent_id: null,
  title: `Post ${id}`,
  body: "",
  record_ids: [1, 2],
  reddit_url: null,
  retired_at: null,
  created_at: when(ms),
  ...over,
});
const visit = (session: string, ms: number, over: Partial<ShopVisitRow> = {}): ShopVisitRow => ({
  session_id: session,
  path: "/records",
  record_id: null,
  referrer_host: null,
  created_at: when(ms),
  ...over,
});
const click = (
  session: string,
  ms: number,
  event_type: RecordEventRow["event_type"],
  record_id = 1
): RecordEventRow => ({ session_id: session, record_id, event_type, created_at: when(ms) });
const reddit = { referrer_host: "reddit.com" };
const ids = (r: ReturnType<typeof redditReport>) => r.rows.map((x) => [x.post.id, x.visitors]);

test("reddit hosts: the site in all its forms and the Android app, nothing that only looks like it", () => {
  for (const h of ["reddit.com", "www.reddit.com", "old.reddit.com", "com.reddit.frontpage"])
    assert.equal(fromReddit(h), true, h);
  for (const h of [null, "", "notreddit.com", "reddit.com.evil.net", "www.google.com"])
    assert.equal(fromReddit(h), false, String(h));
});

test("tagged visits go to their own post, even after a newer one is up", () => {
  const posts = [post(2, 7 * DAY, { tag: "b" }), post(1, 0, { tag: "a" })];
  const report = redditReport(
    posts,
    [
      visit("s1", HOUR, { ...reddit, campaign: "a" }),
      visit("s2", 8 * DAY, { ...reddit, campaign: "a" }),
      visit("s3", 8 * DAY, { ...reddit, campaign: "b" }),
      visit("s3", 8 * DAY + HOUR, { ...reddit, campaign: "b" }), // same browser again
    ],
    []
  );
  assert.deepEqual(ids(report), [[2, 1], [1, 2]]);
  assert.ok(report.rows.every((r) => !r.byDate));
});

test("what a visitor does counts for the post they last came from, for a week", () => {
  const posts = [post(1, 0, { tag: "a" }), post(2, 2 * DAY, { tag: "b" })];
  const report = redditReport(
    posts,
    [
      visit("s1", HOUR, { ...reddit, campaign: "a", record_id: 1 }),
      visit("s1", HOUR + 1, { record_id: 9 }), // browsed on to one not in the post
      visit("s1", 3 * DAY, { ...reddit, campaign: "b" }),
      visit("s2", HOUR, { ...reddit, campaign: "a" }), // came and left
      visit("s3", 0, { record_id: 1 }), // never came from Reddit
      visit("s4", HOUR, { record_id: 2 }), // looked before coming from the post
      visit("s4", 2 * HOUR, { ...reddit, campaign: "a" }),
    ],
    [
      click("s1", 2 * HOUR, "bundle_add"),
      click("s1", 3 * DAY + HOUR, "buy_request"),
      click("s2", HOUR + 8 * DAY, "buy_request"), // too long after
      click("s3", 1, "buy_request"),
    ]
  );
  const [b, a] = report.rows;
  assert.deepEqual([a.visitors, a.opened, a.added, a.asked], [3, 1, 1, 0]);
  assert.deepEqual(a.records, [
    { recordId: 1, visitors: 1, inPost: true },
    { recordId: 9, visitors: 1, inPost: false },
  ]);
  assert.deepEqual([b.visitors, b.opened, b.added, b.asked], [1, 0, 0, 1]);
});

test("posts from before tags are matched by date, repeat copies as one post", () => {
  const posts = [
    post(1, 0),
    post(2, 3 * HOUR),
    post(3, 4 * HOUR), // the copy that went up
    post(4, 9 * DAY),
    post(5, 10 * DAY, { kind: "update", parent_id: 4 }),
  ];
  const report = redditReport(
    posts,
    [
      visit("s0", -HOUR, reddit), // before any post
      visit("s1", HOUR, { referrer_host: "www.reddit.com" }),
      visit("s2", 8 * DAY, { referrer_host: "com.reddit.frontpage" }),
      visit("s3", 11 * DAY, reddit),
      visit("s4", 60 * DAY, reddit), // long after
      visit("s5", HOUR, { referrer_host: "www.google.com" }),
    ],
    []
  );
  assert.deepEqual(ids(report), [[4, 1], [3, 2]]);
  assert.ok(report.rows.every((r) => r.byDate));
  assert.equal(report.other, 2);
});

test("an untagged visit never goes to a tagged post, nor an unknown tag to any", () => {
  const posts = [post(1, 0), post(2, DAY, { tag: "b" })];
  const report = redditReport(
    posts,
    [visit("s1", 2 * DAY, reddit), visit("s2", 2 * DAY, { ...reddit, campaign: "zzz" })],
    []
  );
  assert.deepEqual(ids(report), [[2, 0], [1, 1]]);
  assert.equal(report.other, 1);
});

test("copies nobody came from are left out, except the newest and those with a URL", () => {
  const posts = [
    post(1, 0, { tag: "a" }),
    post(2, 1, { tag: "b", reddit_url: "https://reddit.com/2" }),
    post(3, 2, { tag: "c" }),
    post(4, -90 * DAY, { tag: "d", reddit_url: "https://reddit.com/4" }), // before the visits begin
  ];
  assert.deepEqual(ids(redditReport(posts, [visit("s", 0)], [])), [[3, 0], [2, 0]]);
  assert.deepEqual(redditReport([], [], []), { rows: [], other: 0 });
});
