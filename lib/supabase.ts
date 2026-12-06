import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { DiscFormat } from "./disc-style";

// The publishable key is safe to expose — Row Level Security controls access.
export const SUPABASE_URL = "https://spmbjuurarlpyqcqxyyz.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY =
  "sb_publishable_DJ3UU1iAO7CQDJDWENtcnQ_3-_N6DXM";

export const ADMIN_EMAIL = "brandoncgillihan@gmail.com";

export type Track = {
  position: string; // "A1", "B2", "1" — whatever Discogs lists
  title: string;
  duration: string; // "3:41", or "" when Discogs has none
};

// What a row in `records` is. Posters and audio equipment share the table
// (same id space, so holds, orders, invoices and parcels work unchanged);
// `kind` tells them apart and `details` holds the fields only that kind has.
export type ItemKind = "record" | "poster" | "gear";

export type PosterDetails = {
  venue?: string;
  city?: string;
  show_date?: string; // YYYY-MM-DD
  designer?: string; // poster artist, e.g. "Ames Bros"
  edition?: string; // "142/300", "AP", "open edition"
  dimensions?: string; // "18 × 24 in"
  print_method?: string; // see PRINT_METHODS in lib/items.ts
  condition_note?: string; // "flat, never hung"
};

export type GearDetails = {
  category?: string; // see GEAR_CATEGORIES in lib/items.ts
  working_note?: string; // "Fully working; new belt 2025"
  included?: string; // "Dust cover, 45 adapter, original box"
};

export type ItemDetails = PosterDetails & GearDetails;

export type DbRecord = {
  id: number;
  kind?: ItemKind; // absent/undefined reads as "record" (kindOf in lib/items.ts)
  artist: string; // poster: the band; gear: the brand
  title: string; // poster: the poster's name; gear: the model
  pressing: string; // '' for posters and gear
  media: string; // '' for posters and gear
  sleeve: string; // '' for posters and gear
  condition?: string | null; // posters and gear: one of ITEM_CONDITIONS; null for records
  details?: ItemDetails | null; // kind-specific fields; {} for records
  price: number;
  prev_price?: number | null; // price before the most recent change
  notes: string;
  photos: string;
  discogs_release_id: number | null;
  discogs_removed?: boolean; // copy already removed from the owner's Discogs collection
  discogs_folder_id?: number | null; // admin-only; collection folder it was removed from, for the re-add
  cover_image: string;
  genres: string[]; // from Discogs release data, e.g. ["Rock", "Jazz"]
  // Release details for the record page; null = not fetched from Discogs yet.
  tracklist?: Track[] | null;
  country?: string | null;
  barcode?: string | null;
  styles?: string[] | null; // Discogs styles, e.g. ["Indie Rock", "Shoegaze"]
  // The release's Vinyl format entries, where Discogs notes the disc's
  // colour (lib/disc-style.ts); null = not fetched yet.
  disc_formats?: DiscFormat[] | null;
  // The owner's own words for the disc's colours, for a pressing Discogs
  // names without one ("Volcanic Splash"); wins over disc_formats.
  disc_colors?: string | null;
  collection: string | null; // curated series like "VMP" or "IVC"
  manual_price?: boolean; // true = daily price run leaves this record alone
  // Owner's Top Shelf pick: priced at what it takes to let it go, not at
  // market. Tagged on the shop, never in a Reddit post. Admin rows only;
  // the shop reads it with getTopShelfIds (app/(shop)/records/data.ts).
  top_shelf?: boolean;
  photo_urls: string[]; // uploaded photos of the actual copy (Supabase Storage)
  hold_buyer?: string | null; // admin-only; who claimed it
  hold_until: string | null; // public; active hold when in the future
  created_at?: string; // used for "new this week" merchandising
  sold: boolean;
  listed: boolean;
  // admin-only; true while an item added in the admin has never been on the
  // shop (see isDraft in lib/admin/records.ts). Absent on rows read before
  // the 20261115 migration is applied — the admin then adds items the old
  // way (listed at once) rather than send a write that fails.
  draft?: boolean;
  buyer_username?: string; // admin-only; not selected on the public page
  tracking_number?: string; // admin-only; mirrored from shipments.tracking_code
  sold_price?: number | null; // admin-only; final price the record sold for
  negotiated_price?: number | null; // admin-only; price agreed for the current sale when it differs from `price`
  sold_at?: string | null; // admin-only; when the record was marked sold
  // admin-only; the market snapshot from on or before the sale, copied by
  // a database trigger when sold turns true (20261207 migration). Null when
  // unsold or never snapshotted; absent before the migration is applied.
  sale_market?: SaleMarket | null;
  paypal_invoice_id?: string | null; // admin-only; invoice this record was billed on
  order_id?: number | null; // admin-only; the order it's held for, invoiced on, or sold in
  picked_at?: string | null; // admin-only; when it was pulled from the shelf for its order
  updated_at: string;
};

// One sale, from the first hold or invoice through fulfillment. Records
// and parcels point at it; the buyer's name lives here and is mirrored
// onto them. Status moves held → invoiced → paid; cancelled ends either
// open stage, refunded ends a paid one (PayPal sent the whole payment
// back). "Fulfilled" is derived (every record in a tracked parcel).
export type OrderStatus = "held" | "invoiced" | "paid" | "cancelled" | "refunded";

// Where the buyer wants the parcel, as PayPal reported it when the
// invoice was paid. Name is what the shipping label prints, which is how
// a label PDF is matched back to its box.
export type ShipTo = {
  name: string | null;
  line1: string | null;
  line2: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  country_code: string | null;
};

export type Order = {
  id: number;
  buyer_username: string; // Reddit handle (no u/ prefix), or the buyer's name for an email order
  buyer_email: string | null; // set for buyers who ordered through the shop's email form
  status: OrderStatus;
  paypal_invoice_id: string | null; // the live invoice, if one was sent
  request_id: number | null; // the shop request it came from, if any
  credit: number; // taken off the whole order — a make-good or a deal; 0 = none
  credit_note: string; // why; goes in the invoice note to the buyer
  ship_to: ShipTo | null; // from PayPal once paid; null for off-PayPal sales
  refunded_amount: number; // what PayPal refunded — all of it on a refunded order, part on a paid one; 0 = none
  refunded_at: string | null;
  // Sold prices of items taken off the order because they couldn't be
  // found ("Can't find it"); a refund up to this pays them back. Absent
  // on rows read before the 20261117 migration is applied.
  removed_total?: number;
  // When the seller marked the order done (Orders page); null = not yet.
  // Absent on rows read before the 20261114 migration is applied — the
  // admin then leaves "Mark done" out rather than offer a write that fails.
  completed_at?: string | null;
  // The first order of the sale this one was combined into ("Combine");
  // null = its own sale. The orders keep their own invoices and boxes —
  // only review requests and reviews treat the sale as one. Absent on
  // rows read before the 20261122 migration is applied — the admin then
  // leaves "Combine" out rather than offer a write that fails.
  combined_into?: number | null;
  created_at: string;
  updated_at: string;
};

// One parcel of a sale. mode "manual" = tracking typed in the admin,
// "paypal" = tracking pulled from a label bought inside PayPal — all
// labels are bought through PayPal.
export type Shipment = {
  id: number;
  created_at: string;
  updated_at: string;
  buyer_username: string;
  record_ids: number[];
  to_address: Record<string, unknown>;
  paypal_invoice_id: string | null;
  order_id: number | null; // fulfillment groups parcels by order
  tracking_code: string | null;
  carrier: string; // USPS default
  postage_cost: number | null; // what the label cost — a deductible expense
  mode: string | null;
  status: "draft" | "shipped" | "refunded";
  paypal_tracker_id: string | null; // "{txnId}-{trackingNumber}" once known in PayPal
  paypal_tracked_number: string | null; // the tracking number PayPal currently has
  paypal_synced_at: string | null;
  packed_at: string | null; // sealed on /admin/pack with its records checked in; null for parcels made on the fulfillment card
  sent_at: string | null; // dropped off with the carrier ("Mark dropped off" on /admin/ship) or handed over in person; null = still in the house
  // Carrier tracking, written by /api/delivery-check from Shippo. Optional:
  // they read as undefined until the 20261127 migration is applied.
  delivered_at?: string | null; // scanned delivered; null = not yet, or never tracked
  tracking_status?: string | null; // PRE_TRANSIT / TRANSIT / DELIVERED / RETURNED / FAILURE / UNKNOWN
  tracking_detail?: string | null; // the carrier's words for the latest scan, with its place
  tracking_checked_at?: string | null; // last asked; null = never (older boxes)
};

// Money facts about one PayPal invoice, typed in from the transaction
// details page. Fee and postage feed the net figure on the stats tiles and
// give the tax records something to point at.
export type Invoice = {
  paypal_invoice_id: string;
  paypal_fee: number | null; // PayPal's transaction fee (a cost)
  shipping_charged: number | null; // shipping the buyer paid (income)
  paid_at: string | null; // set by the pull sync once PayPal reports the invoice paid
  reddit_thread_url: string | null; // per-sale confirmation thread; blank = the saved sale post
  // Pending-order fields, written when the invoice is created so the
  // order survives clearing the sale desk.
  buyer_username?: string | null;
  recipient_view_url?: string | null; // buyer's payment link
  status?: string | null; // PayPal status: DRAFT / SENT / PAID / CANCELLED …
  record_ids?: number[] | null;
  total?: number | null;
  cancelled_at?: string | null;
  created_at: string;
  updated_at: string;
};

export type PendingPriceChange = {
  id: number;
  record_id: number;
  run_id?: number | null; // the price run that flagged it
  old_price: number;
  suggested_price: number;
  pct_change: number;
  status: "pending" | "approved" | "rejected";
  created_at: string;
  records?: Pick<DbRecord, "artist" | "title" | "pressing" | "price"> | null;
};

// Snapshot of one record inside an order request, captured at request time.
export type OrderRequestItem = {
  id: number;
  kind?: ItemKind; // absent on requests saved before posters and gear existed
  artist: string;
  title: string;
  media: string;
  sleeve: string;
  condition?: string | null;
  price: number;
};

// How a buyer sent a request: a pre-filled Reddit DM, or the shop's email
// form (the site emails the admin and the buyer; replies go by email).
export type RequestChannel = "reddit" | "email";

export type OrderRequest = {
  id: number;
  ref_code: string; // CR-XXXX, also printed in the buyer's DM or confirmation email
  channel: RequestChannel;
  buyer_username: string | null; // typed by the buyer on the shop, no u/ prefix (Reddit channel)
  buyer_name: string | null; // email channel: the name they typed
  buyer_email: string | null; // email channel: lowercased; always set for that channel
  message: string | null; // email channel: optional note
  record_ids: number[];
  items: OrderRequestItem[];
  subtotal: number;
  shipping: number;
  total: number;
  status: "new" | "loaded" | "completed" | "dismissed";
  created_at: string;
  updated_at: string;
};

// Mail to and from orders@curiouserrecords.com. Inbound rows come from
// the Resend webhook (/api/email-inbound); outbound rows are replies sent
// from the admin Inbox (/api/email-reply).
export type ShopMessageStatus = "new" | "read" | "replied" | "archived";

export type ShopMessage = {
  id: number;
  direction: "in" | "out";
  resend_email_id: string | null;
  message_id: string | null; // RFC 5322 Message-ID
  in_reply_to: string | null;
  from_email: string;
  from_name: string | null;
  to_email: string;
  subject: string | null;
  text_body: string | null;
  html_body: string | null;
  ref_code: string | null; // CR-XXXX found in the subject or body
  request_id: number | null;
  order_id: number | null;
  status: ShopMessageStatus;
  received_at: string;
  created_at: string;
  updated_at: string;
};

export type PriceRun = {
  id: number;
  ran_at: string;
  checked: number;
  auto_applied: number;
  flagged: number;
  above_lowest?: number;
  undercuts?: number;
  errors: number;
  summary: {
    record_id: number;
    artist: string;
    title: string;
    old_price: number;
    new_price: number;
    pct: number;
    lowest?: number | null; // cheapest Discogs listing at run time (any grade, any country)
    lowest_plausible?: boolean; // false = that listing sits below half the grade suggestion, so it was ignored
    for_sale?: number | null; // copies listed on Discogs at run time
    have?: number | null; // Discogs community have count at run time
    want?: number | null; // Discogs community want count at run time
    ebay_median?: number | null; // median used asking price on eBay US
    // what set the target: the tier factor on the grade suggestion
    // (suggestion 85% / scarce 100% / stocked 70%), a comparable cheapest
    // listing, the eBay median, or the unsold-30-days time decay
    reason?: "suggestion" | "scarce" | "stocked" | "lowest" | "climb" | "ebay" | "decay";
    action: "applied" | "flagged" | "above-lowest" | "undercut";
    published?: boolean; // a draft's first price, which also put it on the shop
  }[];
};

// The market a record sold into: its newest market_snapshots row at or
// before the sale (numerics arrive as JSON numbers).
export type SaleMarket = {
  snapped_on: string; // YYYY-MM-DD
  suggested: number | null; // Discogs suggestion for the record's media grade
  lowest: number | null; // raw Discogs lowest_price
  lowest_plausible: boolean | null;
  for_sale: number | null;
  want: number | null;
  have: number | null;
  ebay_lowest: number | null; // cheapest used copy on eBay US
  ebay_median: number | null; // median used asking price on eBay US
  ebay_count: number | null; // listings behind the eBay figures
  ebay_exact: boolean | null; // matched by the pressing's UPC, not by title
};

// One day's market snapshot for a record, written by the daily price run.
// The admin only reads the newest row per record: want/have rank the weekly
// picks by demand, for_sale breaks ties (nothing is shown to buyers).
export type MarketSnapshotRow = {
  record_id: number;
  snapped_on: string; // YYYY-MM-DD
  for_sale: number | null;
  want: number | null; // Discogs community want count
  have: number | null; // Discogs community have count
  suggested: number | null; // Discogs price suggestion for the record's media grade
  lowest: number | null; // raw Discogs lowest_price (any grade, any country, FX-converted)
  lowest_plausible: boolean | null; // whether the run treated that listing as comparable
};

// Per-record aggregate of shopper click events (record_interest view);
// "sessions" are distinct anonymous visitors, "events" are raw clicks.
// Covers the clicks still kept: the daily job deletes tracking older than
// a year (expireTracking in lib/track-db.ts).
export type RecordInterest = {
  record_id: number;
  interest_events: number;
  interest_sessions: number;
  request_events: number;
  request_sessions: number;
  last_event_at: string;
};

// Raw shopper click event (record_events table), written only by
// /api/track with the service role; RLS only lets the admin read these. Powers the day-by-day interest breakdown in the admin.
export type RecordEventRow = {
  record_id: number;
  event_type: "photo_open" | "discogs_click" | "bundle_add" | "buy_request";
  session_id: string;
  created_at: string;
};

// One shop page load (shop_visits table), logged by the shop's VisitTracker;
// admin-read only. Counts browsing that never produced a record_events click.
export type ShopVisitRow = {
  session_id: string;
  path: string; // under /records, e.g. /records/r/118-eric-clapton-…
  record_id: number | null;
  referrer_host: string | null; // landing page only
  campaign?: string | null; // tag of the Reddit post it came from, landing page only
  created_at: string;
};

// One generated Reddit sale post, archived at copy time (r/vinylcollectors
// forbids deleting posts, so old ones get retired with a pointer to the
// newest post instead). Update repastes are child rows via parent_id.
export type RedditPost = {
  id: number;
  kind: "full" | "weekly" | "update";
  parent_id: number | null;
  title: string | null; // null for body-only update repastes
  body: string; // exact markdown that was copied
  record_ids: number[];
  reddit_url: string | null; // pasted in after posting
  retired_at: string | null; // set when a retire body is copied
  // Prices in the post are promised until then (weekly posts only); the
  // hold also ends when the post is retired. See lib/admin/reddit.ts.
  hold_until?: string | null;
  // utm_campaign on the post's shop links; null on posts copied before tags
  // and on update repastes.
  tag?: string | null;
  created_at: string;
};

// What buyers thought of the shop. Site reviews come in through a review
// link (review_invites) as pending; imports are added by the admin. Only
// published reviews are public (via shop_review_summary()).
export type ReviewSource = "site" | "discogs" | "ebay" | "reddit" | "other";
export type ReviewStatus = "pending" | "published" | "hidden";

export type ShopReview = {
  id: number;
  order_id: number | null; // the order a site review was left for; null for imports
  source: ReviewSource;
  source_url: string | null;
  reviewer_name: string; // shown with the quote
  rating: number | null; // 1-5; null for imported feedback without stars
  body: string;
  reviewed_on: string; // yyyy-mm-dd
  status: ReviewStatus;
  featured: boolean; // quoted first on the shop home
  owner_reply: string | null;
  created_at: string;
  updated_at: string;
};

export type ReviewInvite = {
  id: number;
  order_id: number;
  token: string;
  email: string | null; // where it was emailed; null for a link copied into a DM
  sent_at: string | null;
  used_at: string | null;
  created_at: string;
};

// Server-side client for the public /records page (anon role: RLS only
// exposes listed records).
export function createServerSupabase(): SupabaseClient {
  return createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false },
  });
}

let browserClient: SupabaseClient | null = null;

// Browser client for the admin page; keeps the auth session in localStorage.
export function getBrowserSupabase(): SupabaseClient {
  if (!browserClient) {
    browserClient = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
  }
  return browserClient;
}
