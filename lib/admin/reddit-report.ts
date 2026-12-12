import type { RecordEventRow, RedditPost, ShopVisitRow } from "../supabase.ts";

// What each Reddit post brought to the shop: how many people came, which
// records they looked at, and who went on to ask for one. Pure — no React,
// no Supabase.
//
// A visit that landed through a tagged link belongs to the post with that
// tag. Posts copied before tags existed are matched by date instead: an
// untagged Reddit visit goes to the newest untagged post up at the time.

// How far back the admin loads visits and clicks.
export const REPORT_DAYS = 60;

// What someone does on the shop counts for the post they last came from,
// for this long after they landed.
export const CREDIT_DAYS = 7;

// An untagged visit is matched to an untagged post this old at most.
export const DATE_MATCH_DAYS = 30;

const DAY = 24 * 60 * 60 * 1000;

// The Android app names itself instead of a site.
export const fromReddit = (host: string | null) =>
  !!host && (/(^|\.)reddit\.com$/.test(host) || host === "com.reddit.frontpage");

export type ReportRecord = {
  recordId: number;
  visitors: number; // opened it
  added: number; // put it in a bundle
  asked: number; // clicked Request to buy on it
  inPost: boolean; // listed in the post, or found while browsing
};

export type PostReport = {
  post: RedditPost;
  byDate: boolean; // matched by date, not by tag
  visitors: number;
  opened: number; // looked at a record
  added: number; // put one in a bundle
  asked: number; // clicked Request to buy
  records: ReportRecord[]; // most looked at first
};

export type RedditReport = {
  rows: PostReport[]; // newest post first
  other: number; // Reddit visitors no post can be named for
};

type Slot = { post: RedditPost; byDate: boolean; from: number; to: number };

// Who did what with one record, as browser ids.
type RecordTally = { looked: Set<string>; added: Set<string>; asked: Set<string> };

const at = (iso: string) => new Date(iso).getTime();

// Untagged posts as stretches of time. The same post was often copied
// several times before it went up, so copies of one kind made within a day
// of each other are one post: the one with a saved URL, else the last.
function untaggedSlots(posts: RedditPost[]): Slot[] {
  const slots: Slot[] = [];
  for (const post of posts) {
    const t = at(post.created_at);
    const last = slots[slots.length - 1];
    if (last && last.post.kind === post.kind && t - last.to <= DAY) {
      last.to = t;
      if (post.reddit_url || !last.post.reddit_url) last.post = post;
    } else {
      slots.push({ post, byDate: true, from: t, to: t });
    }
  }
  return slots;
}

export function redditReport(
  posts: RedditPost[],
  visits: ShopVisitRow[],
  events: RecordEventRow[]
): RedditReport {
  const whole = posts
    .filter((p) => p.parent_id === null)
    .sort((a, b) => at(a.created_at) - at(b.created_at));
  const byTag = new Map<string, Slot>();
  for (const post of whole) {
    if (!post.tag) continue;
    const t = at(post.created_at);
    byTag.set(post.tag, { post, byDate: false, from: t, to: t });
  }
  const untagged = untaggedSlots(whole.filter((p) => !p.tag));

  const slotFor = (v: ShopVisitRow): Slot | undefined => {
    if (v.campaign) return byTag.get(v.campaign);
    const t = at(v.created_at);
    return untagged.findLast((s) => s.from <= t && t - s.to <= DATE_MATCH_DAYS * DAY);
  };

  // Each browser's arrivals from a known post, oldest first.
  const landings = new Map<string, { t: number; slot: Slot }[]>();
  const unknown = new Set<string>();
  for (const v of visits) {
    if (!v.campaign && !fromReddit(v.referrer_host)) continue;
    const slot = slotFor(v);
    if (!slot) {
      unknown.add(v.session_id);
      continue;
    }
    const list = landings.get(v.session_id) ?? [];
    list.push({ t: at(v.created_at), slot });
    landings.set(v.session_id, list);
  }
  for (const list of landings.values()) list.sort((a, b) => a.t - b.t);

  const tally = new Map<
    Slot,
    {
      visitors: Set<string>;
      opened: Set<string>;
      added: Set<string>;
      asked: Set<string>;
      records: Map<number, RecordTally>;
    }
  >();
  const tallyFor = (slot: Slot) => {
    let t = tally.get(slot);
    if (!t) {
      t = {
        visitors: new Set(),
        opened: new Set(),
        added: new Set(),
        asked: new Set(),
        records: new Map(),
      };
      tally.set(slot, t);
    }
    return t;
  };
  for (const [session, list] of landings)
    for (const { slot } of list) tallyFor(slot).visitors.add(session);

  // The post a browser last came from before doing something.
  const credit = (session: string, createdAt: string) => {
    const t = at(createdAt);
    const hit = landings
      .get(session)
      ?.findLast((l) => l.t <= t && t - l.t <= CREDIT_DAYS * DAY);
    return hit && tallyFor(hit.slot);
  };
  type Tally = NonNullable<ReturnType<typeof credit>>;
  const recordFor = (t: Tally, recordId: number) => {
    let r = t.records.get(recordId);
    if (!r) {
      r = { looked: new Set(), added: new Set(), asked: new Set() };
      t.records.set(recordId, r);
    }
    return r;
  };
  const look = (t: Tally, session: string, recordId: number) => {
    t.opened.add(session);
    recordFor(t, recordId).looked.add(session);
  };
  for (const v of visits) {
    if (v.record_id === null) continue;
    const t = credit(v.session_id, v.created_at);
    if (t) look(t, v.session_id, v.record_id);
  }
  for (const e of events) {
    const t = credit(e.session_id, e.created_at);
    if (!t) continue;
    if (e.event_type === "buy_request") {
      t.asked.add(e.session_id);
      recordFor(t, e.record_id).asked.add(e.session_id);
    } else if (e.event_type === "bundle_add") {
      t.added.add(e.session_id);
      recordFor(t, e.record_id).added.add(e.session_id);
    } else look(t, e.session_id, e.record_id);
  }

  // A copy nobody came from was most likely never posted. The newest post
  // and any with a saved URL still show, so a zero is a real zero.
  const newest = whole[whole.length - 1];
  const oldestVisit = Math.min(...visits.map((v) => at(v.created_at)));
  const rows = [...untagged, ...byTag.values()]
    .filter(
      (s) =>
        tally.has(s) ||
        s.post === newest ||
        (!!s.post.reddit_url && s.to >= oldestVisit)
    )
    .sort((a, b) => b.to - a.to)
    .map((s): PostReport => {
      const t = tallyFor(s);
      const listed = new Set(s.post.record_ids);
      return {
        post: s.post,
        byDate: s.byDate,
        visitors: t.visitors.size,
        opened: t.opened.size,
        added: t.added.size,
        asked: t.asked.size,
        records: [...t.records]
          .map(([recordId, r]) => ({
            recordId,
            visitors: r.looked.size,
            added: r.added.size,
            asked: r.asked.size,
            inPost: listed.has(recordId),
          }))
          .sort((a, b) => b.visitors - a.visitors || a.recordId - b.recordId),
      };
    });
  return { rows, other: [...unknown].filter((s) => !landings.has(s)).length };
}

// How many recent posts the weekly picker reads clicks from. Two, so a post
// copied this morning doesn't hide what last week's post showed.
export const INTEREST_POSTS = 2;

// What Reddit visitors did with one record over those posts.
export type RecordInterest = {
  visitors: number; // opened it
  added: number; // put it in a bundle
  asked: number; // clicked Request to buy on it
  posts: number; // how many of those posts listed it; 0 means found by browsing
};

// Every record those posts listed (a listed record nobody opened is here
// with zeros) and every other record their visitors touched.
export type InterestMap = Map<number, RecordInterest>;

// Clicks per record over the newest posts that brought anyone. A copy with
// no visitors is skipped: it was most likely never posted, and it would
// otherwise push a real post out of the window.
export function recentInterest(
  report: RedditReport,
  posts: number = INTEREST_POSTS
): InterestMap {
  const rows = report.rows.filter((r) => r.visitors > 0).slice(0, posts);
  const out: InterestMap = new Map();
  const entry = (recordId: number) => {
    let sum = out.get(recordId);
    if (!sum) {
      sum = { visitors: 0, added: 0, asked: 0, posts: 0 };
      out.set(recordId, sum);
    }
    return sum;
  };
  for (const row of rows) {
    for (const recordId of new Set(row.post.record_ids)) entry(recordId).posts++;
    for (const r of row.records) {
      const sum = entry(r.recordId);
      sum.visitors += r.visitors;
      sum.added += r.added;
      sum.asked += r.asked;
    }
  }
  return out;
}
