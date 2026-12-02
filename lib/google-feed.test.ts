// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DESCRIPTION_MAX,
  TITLE_MAX,
  clip,
  feedEntries,
  feedEntry,
  feedImage,
  feedXml,
  validGtin,
  xmlText,
} from "./google-feed.ts";
import { gear, poster, rec } from "./admin/fixtures.ts";

const COVER =
  "https://i.discogs.com/abc/rs:fit/g:sm/q:90/h:600/w:600/czM6Ly9kaXNjb2dz/LWRhdGFiYXNl.jpeg";
const PHOTO =
  "https://spmbjuurarlpyqcqxyyz.supabase.co/storage/v1/object/public/record-photos/7/a.jpg";

const lp = (over = {}) =>
  rec({
    id: 7,
    artist: "Jack White (2)",
    title: "Frozen Charlotte",
    pressing: "2026 · Third Man Records TMR-1062 · LP, Album, Limited Edition",
    media: "VG+",
    sleeve: "NM",
    price: 50,
    cover_image: COVER,
    barcode: "810074425643",
    genres: ["Rock"],
    ...over,
  });

test("validGtin: keeps barcodes with a correct check digit, drops the rest", () => {
  assert.equal(validGtin("810074425643"), "810074425643"); // UPC-A
  assert.equal(validGtin("0827568005465"), "0827568005465"); // EAN-13
  assert.equal(validGtin("8 10074 42564 3"), "810074425643");
  assert.equal(validGtin("810074425644"), null); // wrong check digit
  assert.equal(validGtin("12345"), null); // not a GTIN length
  assert.equal(validGtin("000000000000"), null);
  assert.equal(validGtin(""), null);
  assert.equal(validGtin(null), null);
});

test("feedImage: Discogs covers go through the shop, own photos stay as they are", () => {
  assert.equal(
    feedImage(COVER),
    `https://curiouserrecords.com/_next/image?url=${encodeURIComponent(COVER)}&w=1200&q=75`
  );
  assert.equal(feedImage(PHOTO), PHOTO);
  assert.equal(feedImage("not a url"), "");
});

test("a record: id, link, price, grades and shipping match its page", () => {
  const e = feedEntry(lp());
  assert.ok(e);
  assert.equal(e.id, "CR-7");
  assert.equal(e.link, "https://curiouserrecords.com/r/7-jack-white-2-frozen-charlotte");
  assert.equal(e.title, "Jack White - Frozen Charlotte (Vinyl LP, Album, Limited Edition, 2026)");
  assert.equal(e.price, "50.00 USD");
  assert.equal(e.availability, "in_stock");
  assert.equal(e.condition, "used");
  assert.equal(e.gtin, "810074425643");
  assert.equal(e.google_product_category, 543523);
  assert.equal(e.product_type, "Vinyl Records > Rock");
  assert.deepEqual(e.shipping, { service: "USPS Media Mail", price: "6.00 USD" });
  assert.match(e.description, /media VG\+ \(Very Good Plus\), sleeve NM \(Near Mint\)/);
  assert.match(e.description, /Pressing: 2026, Third Man Records TMR-1062\./);
});

test("a record: own photos lead, the cover follows, and colours are named", () => {
  const e = feedEntry(
    lp({
      photo_urls: [PHOTO],
      disc_formats: [{ name: "Vinyl", qty: "1", text: "Blue", descriptions: ["LP"] }],
      tracklist: [
        { position: "A1", title: "One", duration: "" },
        { position: "A2", title: "Two", duration: "" },
      ],
    })
  );
  assert.ok(e);
  assert.equal(e.image_link, PHOTO);
  assert.deepEqual(e.additional_image_links, [feedImage(COVER)]);
  assert.equal(e.color, "Blue");
  assert.match(e.description, /Vinyl color: Blue\./);
  assert.match(e.description, /Tracklist: One; Two\./);
});

test("a sealed record is new; a held one is out of stock", () => {
  assert.equal(feedEntry(lp({ media: "M" }))?.condition, "new");
  const now = Date.parse("2026-12-02T00:00:00Z");
  assert.equal(
    feedEntry(lp({ hold_until: "2026-12-03T00:00:00Z" }), null, now)?.availability,
    "out_of_stock"
  );
  assert.equal(
    feedEntry(lp({ hold_until: "2026-12-01T00:00:00Z" }), null, now)?.availability,
    "in_stock"
  );
});

test("left out: sold, unlisted, free, pictureless and equipment", () => {
  assert.equal(feedEntry(lp({ sold: true })), null);
  assert.equal(feedEntry(lp({ listed: false })), null);
  assert.equal(feedEntry(lp({ price: 0 })), null);
  assert.equal(feedEntry(lp({ cover_image: "" })), null);
  assert.equal(feedEntry(gear({ photo_urls: [PHOTO] })), null);
});

test("a poster: its own category, tube shipping, no stock cover", () => {
  assert.equal(feedEntry(poster({ id: 8, cover_image: COVER })), null); // photos only
  const e = feedEntry(poster({ id: 8, title: "Wrigley Night 1", photo_urls: [PHOTO] }));
  assert.ok(e);
  assert.equal(e.title, "Pearl Jam - Wrigley Night 1 concert poster (Wrigley Field, Chicago, 2016)");
  assert.equal(e.link, "https://curiouserrecords.com/p/8-pearl-jam-wrigley-night-1");
  assert.equal(e.google_product_category, 500044);
  assert.equal(e.gtin, undefined);
  assert.deepEqual(e.shipping, { service: "USPS", price: "12.00 USD" });
  assert.match(e.description, /Condition: Excellent\./);
});

test("record titles: repeats dropped, the disc named, the bracket always closed", () => {
  const title = (pressing: string, over = {}) => feedEntry(lp({ pressing, ...over }))?.title;
  assert.equal(
    title("2015 · Apple Records 0600753570951 · Reissue, Remastered"),
    "Jack White - Frozen Charlotte (Vinyl, Reissue, Remastered, 2015)"
  );
  assert.equal(
    title("2026 · Tiny Label T1 · LP, Album, Remastered · LP, Album, Remastered, Numbered"),
    "Jack White - Frozen Charlotte (Vinyl LP, Album, Remastered, Numbered, 2026)"
  );
  assert.equal(title("1982 · Asylum Records E1-60129"), "Jack White - Frozen Charlotte (Vinyl, 1982)");
  assert.equal(title(""), "Jack White - Frozen Charlotte (Vinyl)");
  const long = title("2023 · Label L1 · LP, Album, Limited Edition, Reissue, Remastered, Special Edition, Stereo", {
    title: "Stop Making Sense ".repeat(6).trim(),
  });
  assert.ok(long && long.length <= TITLE_MAX);
  assert.match(long, /\(Vinyl LP.*, 2023\)$/);
});

test("long text is cut at a word inside Google's limits", () => {
  assert.equal(clip("one two three", 9), "one two");
  const e = feedEntry(
    lp({
      title: "A ".repeat(200),
      tracklist: Array.from({ length: 600 }, (_, i) => ({ position: "", title: `Track ${i}`, duration: "" })),
    })
  );
  assert.ok(e);
  assert.ok(e.title.length <= TITLE_MAX);
  assert.ok(e.description.length <= DESCRIPTION_MAX);
});

test("xml: markup is escaped and the feed is well formed", () => {
  assert.equal(xmlText(`AC/DC & "Friends" <live>\u0007`), "AC/DC &amp; &quot;Friends&quot; &lt;live&gt;");
  const xml = feedXml(feedEntries([lp({ artist: "Simon & Garfunkel" }), lp({ id: 9, barcode: "" }), gear()]));
  assert.equal(xml.match(/<item>/g)?.length, 2);
  assert.match(xml, /<g:title>Simon &amp; Garfunkel - Frozen Charlotte/);
  assert.match(xml, /<g:gtin>810074425643<\/g:gtin>/);
  assert.match(xml, /<g:identifier_exists>no<\/g:identifier_exists>/);
  assert.match(xml, /&amp;w=1200&amp;q=75<\/g:image_link>/);
  assert.match(
    xml,
    /<g:shipping><g:country>US<\/g:country><g:service>USPS Media Mail<\/g:service><g:price>6\.00 USD<\/g:price><\/g:shipping>/
  );
  assert.ok(!/&(?!amp;|lt;|gt;|quot;|apos;)/.test(xml));
});
