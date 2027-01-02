import type { CSSProperties } from "react";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { POSTER_TUBE_RATE, SELLER_INFO } from "@/lib/records";
import {
  cleanDiscogsName,
  gradeInfo,
  groupBySide,
  idFromSlug,
  isOnHold,
  relatedGroups,
  splitPressing,
  TOP_SHELF_LABEL,
  TOP_SHELF_NOTE,
  trackRecordLine,
} from "@/lib/record-info";
import {
  KIND_PLURALS,
  isItemAddress,
  itemName,
  itemPath,
  itemSpecShort,
  itemSubtitle,
  kindOf,
  posterYear,
} from "@/lib/items";
import { discCount } from "@/lib/disc-count";
import { validGtin } from "@/lib/google-feed";
import { discColourLines, discFill, type DiscColor } from "@/lib/disc-style";
import type { DbRecord, ItemKind } from "@/lib/supabase";
import {
  POOL_COLUMNS,
  discCountsFor,
  getDiscColors,
  getListedItem,
  getListedItems,
  getRedditPostUrl,
  getShopStats,
  getTopShelfIds,
} from "../data";
import { CelestialBand, GardenWall } from "../shop-hero";
import { withFigures } from "../figures";
import { StackedName } from "../stacked-name";
import { DiscogsLink, RecordBuyBox, RecordGallery } from "./item-client";

/*
 * One detail page for every kind of item. The route files under r/, p/
 * (and e/) are thin: they name the kind and hand the slug here. The page
 * shows the sections that kind has — a record's pressing and tracklist, a
 * poster's show and edition — and redirects a wrong-prefix or stale-slug
 * link to the item's canonical path.
 */

const SITE = "https://curiouserrecords.com";

// Where each kind's list lives and what to call it in links.
const LIST_PATH: Record<ItemKind, string> = { record: "/", poster: "/posters", gear: "/equipment" };

// The item itself in full, and the rest of the shelf in the lighter
// POOL_COLUMNS shape, fetched side by side.
export async function loadItem(slug: string) {
  const id = idFromSlug(slug);
  if (id == null) return { item: null, items: [] as DbRecord[] };
  const [item, { items }] = await Promise.all([getListedItem(id), getListedItems(POOL_COLUMNS)]);
  return { item, items };
}

// What the bundle (BundleBar, BuyDialog and the request message) reads of
// each item. The candidates are every unsold item in the shop and go to
// the browser in the page, so nothing else rides along.
const BUNDLE_FIELDS = [
  "id", "kind", "artist", "title", "pressing", "media", "sleeve",
  "condition", "details", "price", "sold", "hold_until",
] as const satisfies readonly (keyof DbRecord)[];

function forBundle(r: DbRecord): DbRecord {
  const out: Partial<DbRecord> = {};
  for (const k of BUNDLE_FIELDS) (out as Record<string, unknown>)[k] = r[k];
  return out as DbRecord;
}

function coverOf(r: DbRecord) {
  return r.photo_urls?.[0] || (kindOf(r) === "record" ? r.cover_image : "") || "";
}

function showDate(r: DbRecord) {
  const raw = r.details?.show_date;
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw ?? "";
  return new Date(`${raw}T12:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

// Cut text to at most `max` characters on a word boundary, with an ellipsis.
function clipWords(text: string, max: number) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:·]+$/, "")}…`;
}

// Search results show about 155 characters of a description, so it is built
// to fit: the item's facts first, then the seller's note cut short (or left
// out), then the price and the shop.
const DESCRIPTION_MAX = 155;

function fitDescription(head: string, note: string, tail: string) {
  const room = DESCRIPTION_MAX - head.length - tail.length;
  if (note && note.length + 1 <= room) return `${head} ${note}${tail}`;
  if (note && room >= 30) return `${head} ${clipWords(note, room - 1)}${tail}`;
  if (head.length + tail.length <= DESCRIPTION_MAX) return `${head}${tail}`;
  return `${clipWords(head, DESCRIPTION_MAX - tail.length)}${tail}`;
}

function describe(r: DbRecord) {
  const note = r.notes ? r.notes.replace(/\s+/g, " ").trim() : "";
  const price = r.sold ? " Sold" : ` $${r.price}`;
  const tail = `${price} from a one-person shop in Phoenix, AZ.`;
  switch (kindOf(r)) {
    case "record": {
      // A long pressing line (Discogs' list of formats) is cut before the
      // grades are.
      const grades = `Media ${r.media}, sleeve ${r.sleeve}.`;
      const pressing = cleanDiscogsName(r.pressing);
      const room = DESCRIPTION_MAX - grades.length - tail.length - 2;
      const lead = pressing.length + 1 <= room ? `${pressing}.` : clipWords(pressing, room);
      return fitDescription(`${lead} ${grades}`, note, tail);
    }
    case "poster": {
      const d = r.details ?? {};
      const bits = [itemSubtitle(r), d.designer ? `by ${d.designer}` : "", d.edition, d.dimensions]
        .filter(Boolean)
        .join(" · ");
      return fitDescription(`Concert poster${bits ? `: ${bits}` : ""}. Condition: ${r.condition ?? "see photos"}.`, note, tail);
    }
    case "gear": {
      const d = r.details ?? {};
      return fitDescription(`${[d.category, d.working_note].filter(Boolean).join(". ")}. Condition: ${r.condition ?? "see notes"}.`, note, tail);
    }
  }
}

function displayName(r: DbRecord) {
  return itemName(cleanDiscogsName(r.artist), r.title);
}

// Tab and search-result titles stay within about 65 characters. The shop's
// name always fits: a long name drops its grade (or "concert poster") first,
// then the title is cut short on a word.
const TITLE_MAX = 65;
const TITLE_SUFFIX = " | Curiouser Records";

function pageTitle(r: DbRecord) {
  const name = displayName(r);
  const kind = kindOf(r);
  const extra =
    kind === "record"
      ? ` (${r.media}/${r.sleeve})`
      : kind === "poster"
        ? " concert poster"
        : r.condition
          ? ` (${r.condition})`
          : "";
  const room = TITLE_MAX - TITLE_SUFFIX.length;
  if (name.length + extra.length <= room) return `${name}${extra}${TITLE_SUFFIX}`;
  if (name.length <= room) return `${name}${TITLE_SUFFIX}`;
  const artist = cleanDiscogsName(r.artist);
  const titleRoom = room - artist.length - 3;
  const short =
    titleRoom >= 12 ? itemName(artist, clipWords(r.title, titleRoom)) : clipWords(name, room);
  return `${short}${TITLE_SUFFIX}`;
}

export async function itemMetadata(kind: ItemKind, slug: string): Promise<Metadata> {
  const { item: r } = await loadItem(slug);
  if (!r) return { title: `${kind === "gear" ? "Item" : kind === "poster" ? "Poster" : "Record"} not found | Curiouser Records` };
  const name = displayName(r);
  const cover = coverOf(r);
  const path = itemPath(r);
  const og = `${name} · ${r.sold ? "Sold" : `$${r.price}`}`;
  return {
    title: pageTitle(r),
    description: describe(r),
    alternates: { canonical: path },
    openGraph: {
      title: og,
      description: describe(r),
      url: path,
      siteName: "Curiouser Records",
      type: "website",
      images: cover ? [{ url: cover, alt: name }] : undefined,
    },
    twitter: {
      card: cover ? "summary_large_image" : "summary",
      title: og,
      description: describe(r),
      images: cover ? [cover] : undefined,
    },
  };
}

function offer(r: DbRecord, url: string) {
  const kind = kindOf(r);
  // On hold = claimed by another buyer and not for sale right now. Google
  // reads this beside the product feed (lib/google-feed.ts), which says
  // out of stock for the same item; the two must agree.
  const availability = isOnHold(r)
    ? "https://schema.org/OutOfStock"
    : "https://schema.org/InStock";
  // Mint means sealed/unhung here; everything else has been used.
  const mint = kind === "record" ? r.media === "M" : r.condition === "Mint";
  return {
    "@type": "Offer",
    url,
    price: r.price.toFixed(2),
    priceCurrency: "USD",
    availability,
    itemCondition: mint ? "https://schema.org/NewCondition" : "https://schema.org/UsedCondition",
    seller: { "@type": "Organization", name: "Curiouser Records", url: SITE },
    // Gear is quoted per order, so it carries no shipping rate.
    ...(kind === "gear"
      ? {}
      : {
          shippingDetails: {
            "@type": "OfferShippingDetails",
            shippingRate: {
              "@type": "MonetaryAmount",
              value: kind === "poster" ? POSTER_TUBE_RATE.toFixed(2) : "6.00",
              currency: "USD",
            },
            shippingDestination: { "@type": "DefinedRegion", addressCountry: "US" },
          },
        }),
  };
}

function jsonLd(r: DbRecord) {
  const kind = kindOf(r);
  const url = `${SITE}${itemPath(r)}`;
  const images = (r.photo_urls?.length ? r.photo_urls : [coverOf(r)]).filter(Boolean);
  const name = displayName(r);
  const gtin = validGtin(r.barcode);
  const product = {
    "@type": "Product",
    "@id": `${url}#product`,
    url,
    image: images,
    description: describe(r),
    sku: `CR-${r.id}`,
    // Sold items carry no offer, so search results don't show a price.
    ...(r.sold ? {} : { offers: offer(r, url) }),
  };
  const graph =
    kind === "record"
      ? [
          {
            ...product,
            name: `${name} (vinyl)`,
            // Same check as the feed: a barcode Google would reject is left out.
            ...(gtin ? { gtin } : {}),
            category: "Media > Music & Sound Recordings > Vinyl",
            subjectOf: { "@id": `${url}#album` },
          },
          {
            "@type": "MusicAlbum",
            "@id": `${url}#album`,
            name: r.title,
            byArtist: { "@type": "MusicGroup", name: cleanDiscogsName(r.artist) },
            ...(r.genres?.length ? { genre: r.genres } : {}),
            ...(r.tracklist?.length
              ? {
                  numTracks: r.tracklist.length,
                  track: r.tracklist.map((t) => ({ "@type": "MusicRecording", name: t.title })),
                }
              : {}),
          },
        ]
      : kind === "poster"
        ? [
            {
              ...product,
              name: `${name} (concert poster)`,
              category: "Home & Garden > Decor > Artwork > Posters, Prints, & Visual Artwork",
              ...(r.details?.designer ? { creator: { "@type": "Person", name: r.details.designer } } : {}),
            },
          ]
        : [
            {
              ...product,
              name,
              brand: { "@type": "Brand", name: r.artist },
              model: r.title,
              category: "Electronics > Audio",
            },
          ];
  const data = { "@context": "https://schema.org", "@graph": graph };
  // Escape "<" so a title like "</script>" can't end the tag early.
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

function Row({ label, value }: { label: string; value?: string | null }) {
  if (!value) return null;
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

// A small disc in the pressing's colours beside Discogs' wording for them.
// Two or three colours share the disc in equal parts; a clear one lets the
// page show through. A picture disc has no colours and gets no swatch.
function DiscSwatch({ colors }: { colors: DiscColor[] }) {
  if (colors.length === 0) return null;
  return (
    <span
      className="rp-disc-swatch"
      style={{ "--disc": discFill(colors) } as CSSProperties}
      aria-hidden="true"
    />
  );
}

export async function ItemPage({ kind, slug }: { kind: ItemKind; slug: string }) {
  const [{ item: r, items }, redditPostUrl, stats] = await Promise.all([
    loadItem(slug),
    getRedditPostUrl(),
    getShopStats(),
  ]);
  if (!r) notFound();
  // One URL per item: a stale slug, or the wrong kind's prefix, forwards
  // to the real one. The bare id ("/r/580") is served as it is: Reddit
  // posts link it to save length, and a redirect would drop the post's tag
  // (this cached page can't read the query). The canonical link in the
  // metadata names the full address for search engines.
  if (!isItemAddress(kind, slug, r)) permanentRedirect(itemPath(r));
  const actualKind = kindOf(r);

  const records = items.filter((x) => kindOf(x) === "record");
  const bundleCandidates = items.filter((x) => !x.sold).map(forBundle);
  const listPath = LIST_PATH[actualKind];
  const trackRecord = trackRecordLine(stats);

  // Record-only bits.
  const spec = splitPressing(r.pressing);
  // "2×LP" ahead of Discogs' words for the pressing ("Reissue, Repress").
  const discs = discCount(r.disc_formats, r.tracklist)?.label ?? null;
  // Some pressings already spell the size out ('12", EP'); the count says it.
  const otherFormats = discs
    ? (spec.formats ?? "")
        .split(", ")
        .filter((w) => !/^(LP|Album|EP|Single|\d+×?LP|\d+"|\d+″)$/i.test(w.trim()))
        .join(", ")
    : spec.formats;
  const formatLine = [discs, otherFormats].filter(Boolean).join(" · ") || null;
  const discColours = discColourLines(r.disc_formats, (await getDiscColors())[r.id]);
  const topShelf = !r.sold && (await getTopShelfIds()).includes(r.id);
  const media = gradeInfo(r.media);
  const sleeve = gradeInfo(r.sleeve);
  const sides = groupBySide(r.tracklist ?? []);
  const styles = (r.styles ?? []).filter((s) => !(r.genres ?? []).includes(s));
  const related =
    actualKind === "record"
      ? relatedGroups(r, records)
      : (() => {
          const others = items.filter(
            (x) => x.id !== r.id && kindOf(x) === actualKind && !x.sold
          );
          if (others.length === 0) return [];
          const same = others.filter((x) => x.artist === r.artist);
          const pool = same.length >= 2 ? same : others;
          return [
            {
              title: `More ${KIND_PLURALS[actualKind]}`,
              href: listPath,
              records: pool.slice(0, 8),
            },
          ];
        })();
  // "2×LP" on the related covers, the same tag the catalog's carry.
  const relatedDiscs =
    actualKind === "record"
      ? await discCountsFor([...new Set(related.flatMap((g) => g.records.map((x) => x.id)))])
      : {};
  const d = r.details ?? {};
  const year = posterYear(r);
  const shipping =
    actualKind === "poster"
      ? SELLER_INFO.posterShipping
      : actualKind === "gear"
        ? SELLER_INFO.gearShipping
        : SELLER_INFO.shipping;

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(r) }} />
      <CelestialBand />
      {/* Hung on the garden wall like the listings, so a buyer arriving
          from a link lands in the same shop as the home page. */}
      <GardenWall>
        <div className={`shop-shell rp kind-${actualKind}`}>
          <nav className="rp-crumbs" aria-label="Breadcrumb">
            <Link href={listPath}>← All {KIND_PLURALS[actualKind]}</Link>
            {actualKind === "record" && r.genres?.[0] ? (
              <>
                <span aria-hidden="true">/</span>
                <Link href={`/?genre=${encodeURIComponent(r.genres[0])}`}>{r.genres[0]}</Link>
              </>
            ) : null}
            {actualKind === "poster" && year ? (
              <>
                <span aria-hidden="true">/</span>
                <Link href={`/posters?year=${year}`}>{year}</Link>
              </>
            ) : null}
            {actualKind === "gear" && d.category ? (
              <>
                <span aria-hidden="true">/</span>
                <Link href={`/equipment?cat=${encodeURIComponent(d.category)}`}>{d.category}</Link>
              </>
            ) : null}
          </nav>

          {/* The name is its own grid cell (shop.css: .rp-top), so a phone
              can set it above the cover while a wide screen keeps it at the
              head of the right-hand column. A buyer who lands from a shared
              link reads what the record is before anything else. */}
          <div className="rp-top">
            <header className="rp-head">
              <p className="rp-artist">
                <Link href={`${listPath}?q=${encodeURIComponent(r.artist)}`}>
                  {cleanDiscogsName(r.artist)}
                </Link>
              </p>
              <h1 className="rp-title">{withFigures(r.title)}</h1>
              <p className="rp-sub">
                {actualKind === "record"
                  ? [spec.year, spec.label, r.collection].filter(Boolean).join(" · ")
                  : itemSubtitle(r)}
              </p>
            </header>

            <RecordGallery record={r} />

            <div className="rp-info">
              {topShelf ? (
                <p className="rp-top-shelf">
                  <span className="tag tag-top-shelf">{TOP_SHELF_LABEL}</span>{" "}
                  {TOP_SHELF_NOTE}
                </p>
              ) : null}

              <RecordBuyBox record={r} bundleCandidates={bundleCandidates} redditPostUrl={redditPostUrl} />

              <section className="rp-section" aria-labelledby="rp-condition">
                <h2 id="rp-condition">Condition</h2>
                {actualKind === "record" ? (
                  <dl className="rp-grades">
                    <div>
                      <dt>Media</dt>
                      <dd>
                        <strong>{r.media}</strong>
                        {media ? `: ${media.name}. ${media.meaning}` : null}
                      </dd>
                    </div>
                    <div>
                      <dt>Sleeve</dt>
                      <dd>
                        <strong>{r.sleeve}</strong>
                        {sleeve ? `: ${sleeve.name}.` : null}
                      </dd>
                    </div>
                  </dl>
                ) : (
                  <dl className="rp-grades">
                    <div>
                      <dt>Overall</dt>
                      <dd>
                        <strong>{r.condition ?? "See photos"}</strong>
                        {actualKind === "poster" && d.condition_note ? `: ${d.condition_note}` : null}
                        {actualKind === "gear" && d.working_note ? `: ${d.working_note}` : null}
                      </dd>
                    </div>
                  </dl>
                )}
                {r.notes ? (
                  <blockquote className="rp-note">
                    <p>{r.notes}</p>
                    <footer>My notes on this {actualKind === "record" ? "copy" : "one"}</footer>
                  </blockquote>
                ) : null}
                {actualKind === "record" ? (
                  <p className="rp-fine">
                    Play-graded under good light to the{" "}
                    <a
                      href="https://www.discogs.com/selling/resources/how-to-grade-items/"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Goldmine standard
                    </a>
                    . If I&rsquo;m unsure between two grades, I use the lower one.
                  </p>
                ) : actualKind === "poster" ? (
                  <p className="rp-fine">
                    Stored flat and out of the sun. Anything beyond the odd handling mark is
                    called out above and shown in the photos.
                  </p>
                ) : (
                  <p className="rp-fine">
                    Tested in my own system before listing. Anything that doesn&rsquo;t work as
                    it should is called out above.
                  </p>
                )}
              </section>

              {actualKind === "record" ? (
                <section className="rp-section" aria-labelledby="rp-pressing">
                  <h2 id="rp-pressing">Pressing</h2>
                  <dl className="rp-specs">
                    <Row label="Released" value={spec.year} />
                    <Row label="Label · Cat #" value={spec.label} />
                    <Row label="Format" value={formatLine} />
                    {discColours.length ? (
                      <div>
                        <dt>Vinyl color</dt>
                        <dd>
                          {discColours.map((line) => (
                            <span className="rp-disc-line" key={line.label}>
                              <DiscSwatch colors={line.colors} />
                              {line.label}
                            </span>
                          ))}
                        </dd>
                      </div>
                    ) : null}
                    <Row label="Country" value={r.country} />
                    <Row label="Barcode" value={r.barcode} />
                    {r.genres?.length ? (
                      <div>
                        <dt>Genre</dt>
                        <dd>{[...r.genres, ...styles].join(", ")}</dd>
                      </div>
                    ) : null}
                    {r.collection ? (
                      <div>
                        <dt>Series</dt>
                        <dd>
                          <Link href={`/?coll=${encodeURIComponent(r.collection)}`}>{r.collection}</Link>
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                  <p className="rp-fine">
                    <DiscogsLink record={r} />
                  </p>
                </section>
              ) : actualKind === "poster" ? (
                <section className="rp-section" aria-labelledby="rp-details">
                  <h2 id="rp-details">The show &amp; the print</h2>
                  <dl className="rp-specs">
                    <Row label="Show" value={showDate(r)} />
                    <Row label="Venue" value={d.venue} />
                    <Row label="City" value={d.city} />
                    <Row label="Poster artist" value={d.designer} />
                    <Row label="Edition" value={d.edition} />
                    <Row label="Size" value={d.dimensions} />
                    <Row label="Print" value={d.print_method} />
                  </dl>
                </section>
              ) : (
                <section className="rp-section" aria-labelledby="rp-details">
                  <h2 id="rp-details">Details</h2>
                  <dl className="rp-specs">
                    <Row label="Brand" value={r.artist} />
                    <Row label="Model" value={r.title} />
                    <Row label="Category" value={d.category} />
                    <Row label="Included" value={d.included} />
                  </dl>
                </section>
              )}

              {actualKind === "record" && sides.length ? (
                <section className="rp-section" aria-labelledby="rp-tracks">
                  <h2 id="rp-tracks">Tracklist</h2>
                  <div className="rp-sides">
                    {sides.map(({ side, tracks }) => (
                      <div key={side || "all"} className="rp-side">
                        {side ? <h3>Side {side}</h3> : null}
                        <ol>
                          {tracks.map((t, i) => (
                            <li key={`${t.position}-${i}`}>
                              <span className="rp-pos">{t.position}</span>
                              <span className="rp-track">{t.title}</span>
                              {t.duration ? <span className="rp-dur">{t.duration}</span> : null}
                            </li>
                          ))}
                        </ol>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}

              <section className="rp-section" aria-labelledby="rp-shipping">
                <h2 id="rp-shipping">Shipping &amp; buying</h2>
                <ul className="rp-terms">
                  <li>{shipping}</li>
                  <li>{SELLER_INFO.payment}</li>
                  <li>
                    {SELLER_INFO.guaranteeShort}. <Link href="/returns">Return policy</Link>
                  </li>
                  {trackRecord ? <li>{trackRecord}, all from my own shelves.</li> : null}
                </ul>
              </section>
            </div>
          </div>

          {related.length ? (
            <h2 className="rp-related-heading">
              {actualKind === "record"
                ? "More from the shelves"
                : actualKind === "poster"
                  ? "Also on the wall"
                  : "Also on the rack"}
            </h2>
          ) : null}
          {related.map((g, i) => (
            <section key={g.title} className="rp-related" aria-labelledby={`rel-${i}`}>
              <div className="rp-related-head">
                <h3 id={`rel-${i}`}>{g.title}</h3>
                <Link href={g.href}>See all →</Link>
              </div>
              <ul className="rp-related-grid">
                {g.records.map((x) => {
                  const cover = coverOf(x);
                  // The pressing year tells two copies of one album apart.
                  const year = kindOf(x) === "record" ? splitPressing(x.pressing).year : null;
                  const count = x.sold ? undefined : relatedDiscs[x.id];
                  return (
                    <li key={x.id}>
                      <Link href={itemPath(x)} className="rp-related-card">
                        <span className="rp-related-cover">
                          {cover ? (
                            <Image
                              src={cover}
                              alt=""
                              width={240}
                              height={240}
                              sizes="(min-width: 900px) 180px, 45vw"
                            />
                          ) : null}
                          {count ? (
                            <span className="tag record-disc-count" aria-hidden="true">
                              {count}
                            </span>
                          ) : null}
                        </span>
                        <span className="rp-related-title">
                          <StackedName artist={cleanDiscogsName(x.artist)} title={x.title} />
                        </span>
                        <span className="rp-related-meta">
                          <span>${x.price}</span>
                          <span>
                            {year ? `${year} · ` : ""}
                            {itemSpecShort(x)}
                            {count ? <span className="visually-hidden">, {count}</span> : null}
                          </span>
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      </GardenWall>
    </>
  );
}
