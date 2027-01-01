// What a shopper's browser may send to /api/track: a click on a record
// (photo opened, Discogs link, added to bundle, request to buy) or a shop
// page load. The shape check here is the first abuse guard; anything that
// doesn't match is answered 400 and never reaches the database.

export const TRACK_EVENTS = ["photo_open", "discogs_click", "bundle_add", "buy_request"] as const;
export type TrackEventType = (typeof TRACK_EVENTS)[number];

export type TrackHit =
  | { kind: "event"; recordId: number; event: TrackEventType; sessionId: string }
  | {
      kind: "visit";
      sessionId: string;
      path: string;
      recordId: number | null;
      referrerHost: string | null;
      campaign: string | null; // the Reddit post's tag, landing page only
    };

const EVENTS = new Set<string>(TRACK_EVENTS);
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PATH_RE = /^\/records(\/[\w\-./%]*)?$/;
const HOST_RE = /^[a-z0-9.-]{1,100}$/i;
const CAMPAIGN_RE = /^[a-z0-9-]{1,40}$/;

const positiveInt = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

// The parsed hit, or null when the body isn't one.
export function parseTrackBody(body: unknown): TrackHit | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const sessionId = b.session_id;
  if (typeof sessionId !== "string" || !UUID_RE.test(sessionId)) return null;

  // A shop page load:
  // { event: "visit", path, record_id?, referrer_host?, campaign? }.
  if (b.event === "visit") {
    const { path, record_id: recordId, referrer_host: referrerHost, campaign } = b;
    if (typeof path !== "string" || path.length > 200 || !PATH_RE.test(path)) return null;
    if (recordId != null && !positiveInt(recordId)) return null;
    if (referrerHost != null && (typeof referrerHost !== "string" || !HOST_RE.test(referrerHost))) {
      return null;
    }
    if (campaign != null && (typeof campaign !== "string" || !CAMPAIGN_RE.test(campaign))) {
      return null;
    }
    return {
      kind: "visit",
      sessionId,
      path,
      recordId: (recordId as number | null | undefined) ?? null,
      referrerHost: (referrerHost as string | null | undefined)?.toLowerCase() ?? null,
      campaign: (campaign as string | null | undefined) ?? null,
    };
  }

  if (!positiveInt(b.record_id) || typeof b.event !== "string" || !EVENTS.has(b.event)) {
    return null;
  }
  return {
    kind: "event",
    recordId: b.record_id,
    event: b.event as TrackEventType,
    sessionId,
  };
}

// A full-list Reddit post has a link on every row and has to stay under
// Reddit's length limit, so its links carry the post's tag alone
// ("?r=0101-k3f9", written by lib/admin/reddit.ts). Only the exact shape of
// a tag counts; any other r= is ignored.
const SHORT_TAG_RE = /^\d{4}-[a-z0-9]{4}$/;

function shortPostTag(params: URLSearchParams): string | undefined {
  const tag = params.get("r")?.toLowerCase();
  return tag && SHORT_TAG_RE.test(tag) ? tag : undefined;
}

// Where a landing visit came from, as a host. A tagged link (the Reddit
// posts' ?utm_source=reddit, or an Instagram or Threads link) wins,
// because the apps and many browsers send no referrer; otherwise it is the
// referring site, unless that is the shop itself. "ig" is the tag Instagram
// puts on profile links by itself.
const TAGGED_SOURCES = new Map([
  ["reddit", "reddit.com"],
  ["instagram", "instagram.com"],
  ["ig", "instagram.com"],
  ["threads", "threads.com"],
]);

export function landingReferrer(
  search: string,
  referrer: string,
  ownHost: string
): string | undefined {
  const params = new URLSearchParams(search);
  const tag =
    params.get("utm_source")?.toLowerCase() ??
    (shortPostTag(params) ? "reddit" : undefined);
  const tagged = tag ? TAGGED_SOURCES.get(tag) : undefined;
  if (tagged) return tagged;
  if (!referrer) return undefined;
  const host = new URL(referrer).hostname;
  return host === ownHost ? undefined : host;
}

// Which post a landing visit came from: the utm_campaign its links carry
// (reddit_posts.tag), or the short form above. Read only beside the Reddit source tag: the per-post
// report counts every visit with a campaign as a Reddit one, and other
// people's campaign names are never stored.
export function landingCampaign(search: string): string | undefined {
  const params = new URLSearchParams(search);
  const source = params.get("utm_source")?.toLowerCase();
  if (source === undefined) return shortPostTag(params);
  if (source !== "reddit") return undefined;
  const campaign = params.get("utm_campaign")?.toLowerCase();
  return campaign && CAMPAIGN_RE.test(campaign) ? campaign : undefined;
}
