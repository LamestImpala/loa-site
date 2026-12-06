"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import Image from "next/image";
import Link from "next/link";
import { COVER_LIFT, CoverTransition } from "../page-transitions";
import {
  LETTERS,
  SELLER_INFO,
  artistLetter,
} from "@/lib/records";
import {
  cleanDiscogsName,
  GRADE_FLOORS,
  PRICE_BANDS,
  dropPct,
  gradeInfo,
  inPriceBand,
  isNew,
  isOnHold,
  isReduced,
  meetsGrade,
  pressingDecade,
  recordPath,
  TOP_SHELF_LABEL,
  TOP_SHELF_NOTE,
} from "@/lib/record-info";
import { itemName } from "@/lib/items";
import type { DbRecord } from "@/lib/supabase";
import type { DiscStyle } from "@/lib/disc-style";
import { DiscPeek } from "./disc-peek";
import { StackedName } from "./stacked-name";
import {
  BundleBar,
  BundleToggle,
  BuyDialog,
  PhotoLightbox,
  initials,
  prefersReducedMotion,
  tintFor,
  track,
  trackView,
  buyAction,
  useBundle,
  type BuySheet,
  type LightboxState,
} from "./shop-ui";
import Crate from "./crate";

type SortOption = "artist" | "price-asc" | "price-desc" | "discount" | "newest";
type AvailOption = "all" | "open" | "sold";
// Grid density: full cards or a compact covers grid. `null` = no stored
// choice, which is the covers grid on every screen: it is what the server
// sends, and it puts a few rows of records on the first screen. "full" and
// "crate" (a flip-through bin, crate.tsx) are only ever chosen.
type ViewOption = "full" | "compact" | "crate";

const SORT_OPTIONS: SortOption[] = [
  "artist",
  "price-asc",
  "price-desc",
  "discount",
  "newest",
];
const AVAIL_OPTIONS: AvailOption[] = ["all", "open", "sold"];

// What a covers-view card shows as badges over the cover, said after its
// visible text for screen readers (the badges themselves are aria-hidden).
// A sold record's name never carries a price.
function compactFacts(
  r: DbRecord,
  held: boolean,
  reduced: boolean,
  disc: DiscStyle | undefined,
  discs: string | undefined,
) {
  const facts: string[] = [];
  if (discs) facts.push(discs);
  if (r.sold) facts.push("sold");
  else if (held) facts.push("on hold");
  else if (reduced) facts.push(`price cut ${dropPct(r)}%`);
  else if (r.top_shelf) facts.push(TOP_SHELF_LABEL);
  if (disc && disc.mode !== "picture") facts.push(`${disc.label} vinyl`);
  if (r.photo_urls?.length && !r.sold) facts.push("actual copy pictured");
  return facts.length ? `, ${facts.join(", ")}` : "";
}

export default function RecordsClient({
  records,
  discStyles,
  discCounts,
  bundlePool,
  redditPostUrl,
}: {
  records: DbRecord[];
  // Disc colour by record id, for the crate view.
  discStyles?: Record<number, DiscStyle>;
  // How many discs by record id ("2×LP"), tagged on the covers.
  discCounts?: Record<number, string>;
  // Everything listed, of every kind: the bundle lives in localStorage
  // across pages, so a poster added on /posters must still count here.
  bundlePool?: DbRecord[];
  redditPostUrl: string;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortOption>("artist");
  // Sold records stay a click away but don't crowd the default view.
  const [avail, setAvail] = useState<AvailOption>("open");
  const [genre, setGenre] = useState<string>("all");
  const [grade, setGrade] = useState<string>("any");
  const [priceBand, setPriceBand] = useState<string>("any");
  const [decade, setDecade] = useState<string>("all");
  const [collection, setCollection] = useState<string | null>(null);
  const [letter, setLetter] = useState<string | null>(null);
  const [buySheet, setBuySheet] = useState<BuySheet | null>(null);
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);
  const [view, setView] = useState<ViewOption | null>(null);
  // Phones fold every control but the search box behind a "Filters" button;
  // wider screens fold condition, price, decade and the letters behind
  // "More filters". One switch for both, so a resize keeps it.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [highlightId, setHighlightId] = useState<number | null>(null);
  const [stuck, setStuck] = useState(false);
  // Height of the condensed bar, so a pinned letter heading sits just under
  // it rather than a pixel or two beneath its edge (the bar grows with text
  // size and on phones).
  const [barH, setBarH] = useState(56);
  const barObserver = useRef<ResizeObserver | null>(null);
  const barRef = useCallback((el: HTMLDivElement | null) => {
    barObserver.current?.disconnect();
    barObserver.current = null;
    if (!el) return;
    const ro = new ResizeObserver(() =>
      setBarH(Math.floor(el.getBoundingClientRect().height))
    );
    ro.observe(el);
    barObserver.current = ro;
  }, []);
  const [liveMessage, setLiveMessage] = useState("");

  const controlsRef = useRef<HTMLElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const highlightTimer = useRef<number | undefined>(undefined);
  const urlSynced = useRef(false);

  // Derived from the full pool (not `visible`) so filters never drop a selection.
  const bundle = useBundle(bundlePool ?? records);
  const selectedRecords = bundle.selectedRecords;

  function clearFilters() {
    setQuery("");
    setSort("artist");
    setAvail("open");
    setGenre("all");
    setGrade("any");
    setPriceBand("any");
    setDecade("all");
    setCollection(null);
    setLetter(null);
  }

  // Closing the sheet after a sent bundle request also empties the bundle:
  // those records are spoken for.
  const closeBuySheet = useCallback(
    (sentBundle: boolean) => {
      if (sentBundle) bundle.clear();
      setBuySheet(null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  // A sort that would leave the list exactly as it was is not offered:
  // "Biggest discount" needs a record marked down right now, "Newest
  // arrivals" needs listing dates that differ. A link that asks for one
  // anyway (?sort=newest) gets the alphabetical list.
  const canSortByDiscount = useMemo(
    () => records.some((r) => !r.sold && isReduced(r)),
    [records]
  );
  const canSortByNewest = useMemo(
    () =>
      new Set(
        records.filter((r) => !r.sold).map((r) => (r.created_at ?? "").slice(0, 10))
      ).size > 1,
    [records]
  );
  const activeSort: SortOption =
    (sort === "discount" && !canSortByDiscount) ||
    (sort === "newest" && !canSortByNewest)
      ? "artist"
      : sort;

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = records.filter((r) => {
      if (avail === "open" && r.sold) return false;
      if (avail === "sold" && !r.sold) return false;
      if (genre !== "all" && !(r.genres ?? []).includes(genre)) return false;
      if (grade !== "any" && !meetsGrade(r.media, grade)) return false;
      if (priceBand !== "any" && !inPriceBand(r.price, priceBand)) return false;
      if (decade !== "all" && pressingDecade(r.pressing) !== decade) return false;
      if (collection === TOP_SHELF_LABEL) {
        if (!r.top_shelf) return false;
      } else if (collection && r.collection !== collection) return false;
      if (letter && artistLetter(r.artist) !== letter) return false;
      if (!q) return true;
      return `${r.artist} ${r.title} ${r.pressing}`.toLowerCase().includes(q);
    });
    list.sort((a, b) =>
      activeSort === "price-asc"
        ? a.price - b.price
        : activeSort === "price-desc"
          ? b.price - a.price
          : activeSort === "discount"
            ? (isReduced(b) ? dropPct(b) : 0) - (isReduced(a) ? dropPct(a) : 0)
            : activeSort === "newest"
              ? new Date(b.created_at ?? 0).getTime() -
                new Date(a.created_at ?? 0).getTime()
              : (a.artist + a.title).localeCompare(b.artist + b.title)
    );
    return list;
  }, [records, query, activeSort, avail, genre, grade, priceBand, decade, collection, letter]);

  // The rail only features drops worth a look (≥5% or ≥$5); smaller overnight
  // ticks still get the per-card "Drink me" tag but don't headline a section.
  const drops = useMemo(
    () =>
      records.filter((r) => {
        if (r.sold || !isReduced(r)) return false;
        const delta = Number(r.prev_price) - r.price;
        return delta >= 5 || dropPct(r) >= 5;
      }),
    [records]
  );

  // Listed in the last NEW_WINDOW_DAYS and still for sale, newest first.
  const justIn = useMemo(
    () =>
      records
        .filter((r) => !r.sold && isNew(r))
        .sort(
          (a, b) =>
            new Date(b.created_at ?? 0).getTime() -
            new Date(a.created_at ?? 0).getTime()
        ),
    [records]
  );

  const decades = useMemo(
    () =>
      [
        ...new Set(
          records
            .map((r) => pressingDecade(r.pressing))
            .filter((d): d is string => d !== null)
        ),
      ].sort(),
    [records]
  );

  const genres = useMemo(
    () =>
      [...new Set(records.flatMap((r) => r.genres ?? []))].sort((a, b) =>
        a.localeCompare(b)
      ),
    [records]
  );

  // Curated series, with Top Shelf first while any record wears the tag:
  // it filters on records.top_shelf rather than records.collection.
  const collections = useMemo(() => {
    const series = [
      ...new Set(records.map((r) => r.collection).filter(Boolean)),
    ].sort() as string[];
    return records.some((r) => r.top_shelf)
      ? [TOP_SHELF_LABEL, ...series.filter((c) => c !== TOP_SHELF_LABEL)]
      : series;
  }, [records]);

  const activeLetters = useMemo(
    () => new Set(records.map((r) => artistLetter(r.artist))),
    [records]
  );

  const available = records.filter((r) => !r.sold).length;
  const hasFilters =
    query.trim() !== "" ||
    avail !== "open" ||
    genre !== "all" ||
    grade !== "any" ||
    priceBand !== "any" ||
    decade !== "all" ||
    collection !== null ||
    letter !== null;

  // What narrows the list besides the search box, for the phone's
  // "Filters (2)" button.
  const activeFilters =
    Number(avail !== "open") +
    Number(genre !== "all") +
    Number(grade !== "any") +
    Number(priceBand !== "any") +
    Number(decade !== "all") +
    Number(collection !== null) +
    Number(letter !== null);

  // The ones folded behind "More filters" on wider screens, for its
  // "More filters · 2" label.
  const moreFilters =
    Number(grade !== "any") +
    Number(priceBand !== "any") +
    Number(decade !== "all") +
    Number(letter !== null);

  // An explicit choice wins; otherwise the covers grid.
  const effectiveView: ViewOption = view ?? "compact";

  function chooseView(v: ViewOption) {
    setView(v);
    try {
      localStorage.setItem("cr_view", v);
    } catch {
      // The toggle still works for this visit.
    }
  }

  // "178 records" when nothing narrows the list; the fuller breakdown only
  // when it would differ.
  const countLabel = hasFilters
    ? `${visible.length} of ${records.length} records`
    : available === records.length
      ? `${records.length} records`
      : `${available} available · ${records.length - available} sold`;

  function scrollToRecord(id: number) {
    const behavior: ScrollBehavior = prefersReducedMotion() ? "auto" : "smooth";
    const go = () => {
      const el = document.getElementById(`r-${id}`);
      if (!el) return;
      el.scrollIntoView({ behavior, block: "center" });
      setHighlightId(id);
      window.clearTimeout(highlightTimer.current);
      highlightTimer.current = window.setTimeout(
        () => setHighlightId(null),
        2400
      );
    };
    if (document.getElementById(`r-${id}`)) {
      go();
    } else {
      // The card is filtered out — reset filters (sold included, since a
      // deep link may point at one), then jump after re-render.
      clearFilters();
      setAvail("all");
      window.setTimeout(go, 80);
    }
  }

  function scrollToTop() {
    window.scrollTo({
      top: 0,
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
  }

  // ── URL state: read once on mount (?q=&sort=&genre=&avail=&cond=&price=
  // &decade=&coll=&letter=
  // plus #r-<id> deep links) …
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const q = params.get("q");
    if (q) setQuery(q);
    const s = params.get("sort") as SortOption | null;
    if (s && SORT_OPTIONS.includes(s)) setSort(s);
    const a = params.get("avail") as AvailOption | null;
    if (a && AVAIL_OPTIONS.includes(a)) setAvail(a);
    const g = params.get("genre");
    if (g) setGenre(g);
    const cond = params.get("cond");
    if (cond && (GRADE_FLOORS as readonly string[]).includes(cond)) setGrade(cond);
    const pr = params.get("price");
    if (pr && PRICE_BANDS.some((b) => b.key === pr)) setPriceBand(pr);
    const dec = params.get("decade");
    if (dec && /^\d{4}s$/.test(dec)) setDecade(dec);
    const c = params.get("coll");
    if (c) setCollection(c);
    const l = params.get("letter");
    if (l && LETTERS.includes(l)) setLetter(l);
    // A link that sets a folded filter opens "More filters", so what
    // narrows the list is in sight. Not on phones: their summary line says
    // so already, and the opened panel would push the covers off screen.
    const setsFolded =
      (cond && (GRADE_FLOORS as readonly string[]).includes(cond)) ||
      (pr && PRICE_BANDS.some((b) => b.key === pr)) ||
      (dec && /^\d{4}s$/.test(dec)) ||
      (l && LETTERS.includes(l));
    if (setsFolded && window.matchMedia("(min-width: 641px)").matches) {
      setFiltersOpen(true);
    }
    const m = window.location.hash.match(/^#r-(\d+)$/);
    if (m) {
      const id = Number(m[1]);
      window.setTimeout(() => scrollToRecord(id), 120);
    }
    urlSynced.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // … and write back (debounced — Safari rate-limits replaceState).
  useEffect(() => {
    if (!urlSynced.current) return;
    const t = window.setTimeout(() => {
      const p = new URLSearchParams();
      if (query.trim()) p.set("q", query.trim());
      if (activeSort !== "artist") p.set("sort", activeSort);
      if (genre !== "all") p.set("genre", genre);
      if (avail !== "open") p.set("avail", avail);
      if (grade !== "any") p.set("cond", grade);
      if (priceBand !== "any") p.set("price", priceBand);
      if (decade !== "all") p.set("decade", decade);
      if (collection) p.set("coll", collection);
      if (letter) p.set("letter", letter);
      const qs = p.toString();
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`
      );
    }, 300);
    return () => window.clearTimeout(t);
  }, [query, activeSort, genre, avail, grade, priceBand, decade, collection, letter]);

  // A stored view choice wins over the default.
  useEffect(() => {
    try {
      const stored = localStorage.getItem("cr_view");
      if (stored === "full" || stored === "compact" || stored === "crate") {
        setView(stored);
      }
    } catch {
      // Private mode etc. — fall back to auto.
    }
  }, []);

  // Count shoppers who browse as cards or in the crate (chosen now, or kept
  // from an earlier visit).
  useEffect(() => {
    if (view === "full" || view === "crate") trackView(view);
  }, [view]);

  // Condensed sticky bar once the full controls scroll out of view.
  useEffect(() => {
    const el = controlsRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([entry]) =>
        setStuck(!entry.isIntersecting && entry.boundingClientRect.top < 0),
      { threshold: 0 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // A letter heading pinned to the top of the window has to cover the cards
  // sliding under it; one still in its place lets a lifted disc reach over it
  // (shop.css, .disc-peek). Its top edge leaves the band below the pin line by
  // a pixel the moment it pins.
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const seps = grid.querySelectorAll(".shop-letter-sep");
    if (!seps.length) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          e.target.classList.toggle(
            "is-pinned",
            e.intersectionRatio < 1 &&
              e.boundingClientRect.top < window.innerHeight / 2
          );
        }
      },
      { threshold: 1, rootMargin: `-${(stuck ? barH : 0) + 1}px 0px 0px 0px` }
    );
    seps.forEach((s) => io.observe(s));
    return () => io.disconnect();
  }, [stuck, barH, activeSort, effectiveView, visible]);

  function openLightbox(r: DbRecord, index: number) {
    track(r.id, "photo_open");
    setLightbox({ record: r, index });
  }

  // Tags, notes, price row, and buy actions on a full record card.
  function recordDetails(r: DbRecord) {
    const held = isOnHold(r) && !r.sold;
    const reduced = isReduced(r) && !r.sold;
    return (
      <>
        <div className="record-tags">
          <span className="tag tag-outline" title={gradeInfo(r.media)?.meaning}>
            Media: {r.media}
          </span>
          <span className="tag tag-outline" title={gradeInfo(r.sleeve)?.name}>
            Sleeve: {r.sleeve}
          </span>
          {r.photo_urls?.length ? (
            <span className="tag tag-neutral">Actual copy pictured</span>
          ) : null}
          {reduced ? (
            <span className="tag tag-accent-2">Drink me · ↓ {dropPct(r)}%</span>
          ) : null}
          {r.top_shelf && !r.sold ? (
            <span className="tag tag-top-shelf" title={TOP_SHELF_NOTE}>
              {TOP_SHELF_LABEL}
            </span>
          ) : null}
        </div>

        {r.notes ? <p className="record-notes">{r.notes}</p> : null}

        <div className="record-price-row">
          {reduced ? (
            <span className="record-prev-price">${r.prev_price}</span>
          ) : null}
          {r.sold ? null : <span className="record-price">${r.price}</span>}
          <Link href={recordPath(r)}>
            Details<span className="visually-hidden"> for {itemName(r.artist, r.title)}</span> →
          </Link>
        </div>

        {r.sold ? (
          <button className="btn btn-secondary btn-block" disabled>
            Sold: gone down the rabbit hole
          </button>
        ) : held ? (
          <p className="record-hold-note">
            On hold. The White Rabbit&rsquo;s watch is ticking. Check back in
            case it falls through.
          </p>
        ) : SELLER_INFO.redditUsername ? (
          <>
            <BundleToggle
              inBundle={bundle.has(r.id)}
              onToggle={() => bundle.toggle(r.id)}
            />
            <button
              type="button"
              className="btn btn-primary btn-block"
              onClick={() => setBuySheet(buyAction(r, selectedRecords).sheet)}
            >
              {buyAction(r, selectedRecords).label}
            </button>
          </>
        ) : null}
      </>
    );
  }

  function recordCard(r: DbRecord) {
    const cover = r.photo_urls?.[0] || r.cover_image;
    const held = isOnHold(r) && !r.sold;
    const reduced = isReduced(r) && !r.sold;
    const tint = tintFor(r.artist);
    const href = recordPath(r);
    const inBundle = bundle.has(r.id) && !r.sold && !held;
    // A coloured pressing peeks out of its sleeve; a sold one stays put.
    const disc = r.sold ? undefined : discStyles?.[r.id];
    // "LP", "2×LP", "2×LP + 7″": how many discs are in the sleeve.
    const discs = r.sold ? undefined : discCounts?.[r.id];
    if (effectiveView === "compact") {
      // The card is a link to the record page, with the bundle button as its
      // sibling (a button can't sit inside a link) laid over the cover's
      // corner, so the default view keeps the way into a bundle.
      return (
        <div
          key={r.id}
          id={`r-${r.id}`}
          className={`card elev-sm record-compact ${r.sold ? "is-sold" : ""} ${
            inBundle ? "is-selected" : ""
          } ${highlightId === r.id ? "is-highlighted" : ""}`}
        >
        {/* No aria-label: the link's name is its visible text (artist,
            title, price, grade), so voice control users can say what they
            see. The cover badges are hidden from assistive tech; their facts
            follow the visible text in a hidden span instead. */}
        <Link
          href={href}
          transitionTypes={COVER_LIFT}
          className="record-compact-link"
        >
          <span className="record-compact-cover-wrap">
            <DiscPeek id={r.id} style={disc} />
            <span
              className="record-compact-cover"
              style={cover ? undefined : { background: tint.bg }}
            >
            {cover ? (
              <CoverTransition id={r.id}>
                <Image
                  src={cover}
                  alt=""
                  width={300}
                  height={300}
                  // Phones show two covers a row, each about 40% of the
                  // screen. 33vw under-asked, so a 3x phone jumped to the
                  // 640w file; 40vw lands on the 480w one (next.config.ts).
                  sizes="(min-width: 640px) 160px, 40vw"
                />
              </CoverTransition>
            ) : (
              <span className="initials" style={{ color: tint.text }} aria-hidden="true">
                {initials(r.artist)}
              </span>
            )}
            {/* Status top-left, disc count top-right, in one row that wraps:
                a wide pair ("TOP SHELF" + "2×LP + 7″") puts the count on a
                second line instead of on top of the badge. */}
            <span className="record-cover-tags">
            {r.sold ? (
              <span
                className="tag record-mini-badge"
                aria-hidden="true"
                style={{
                  background: "var(--color-neutral-800)",
                  color: "var(--color-neutral-100)",
                }}
              >
                SOLD
              </span>
            ) : held ? (
              <span className="tag tag-accent record-mini-badge" aria-hidden="true">
                HOLD
              </span>
            ) : reduced ? (
              <span className="tag tag-accent-2 record-mini-badge" aria-hidden="true">
                ↓ {dropPct(r)}%
              </span>
            ) : r.top_shelf ? (
              <span className="tag tag-top-shelf record-mini-badge" aria-hidden="true">
                TOP SHELF
              </span>
            ) : null}
            {discs ? (
              <span className="tag record-disc-count" aria-hidden="true">
                {discs}
              </span>
            ) : null}
            </span>
            {/* The cover shown is this very copy, not Discogs' stock image. */}
            {r.photo_urls?.length && !r.sold ? (
              <span className="tag record-photo-badge" aria-hidden="true">
                <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
                  <path
                    fill="currentColor"
                    fillRule="evenodd"
                    d="M5.6 2.5 4.7 4H2.5A1.5 1.5 0 0 0 1 5.5v6A1.5 1.5 0 0 0 2.5 13h11a1.5 1.5 0 0 0 1.5-1.5v-6A1.5 1.5 0 0 0 13.5 4h-2.2l-.9-1.5zM8 6a2.75 2.75 0 1 1 0 5.5A2.75 2.75 0 0 1 8 6"
                  />
                </svg>
                Actual copy
              </span>
            ) : null}
          </span>
          </span>
          {/* Artist and album on their own lines: on one line, two records
              by the same artist both read "Fleetwood Ma…" on a phone. */}
          <span className="record-compact-names">
            <span className="record-compact-artist">{r.artist}</span>
            <span className="visually-hidden">, </span>
            <span className="record-compact-album">{r.title}</span>
          </span>
          {/* Hidden commas and "graded" so a screen reader says "Artist,
              Title, $25, graded VG+/VG+" rather than "$25VG+/VG+". */}
          <span className="record-compact-price">
            <span className="visually-hidden">, </span>
            {r.sold ? null : `$${r.price}`}
            <span className="visually-hidden">{r.sold ? "graded " : ", graded "}</span>
            <span className="record-compact-grade">
              {r.media}/{r.sleeve}
            </span>
          </span>
          <span className="visually-hidden">
            {compactFacts(r, held, reduced, disc, discs)}
          </span>
        </Link>
        {r.sold || held ? null : (
          <span className="record-compact-actions">
            <button
              type="button"
              className={`record-compact-add ${inBundle ? "is-selected" : ""}`}
              aria-pressed={inBundle}
              aria-label={`${inBundle ? "Remove" : "Add"} ${itemName(r.artist, r.title)} ${
                inBundle ? "from" : "to"
              } your bundle`}
              title={inBundle ? "In your bundle" : "Add to bundle"}
              onClick={() => bundle.toggle(r.id)}
            >
              <span aria-hidden="true">{inBundle ? "✓" : "+"}</span>
            </button>
          </span>
        )}
        </div>
      );
    }
    return (
      <article
        key={r.id}
        id={`r-${r.id}`}
        className={`card elev-sm record-card ${r.sold ? "is-sold" : ""} ${
          inBundle ? "is-selected" : ""
        } ${highlightId === r.id ? "is-highlighted" : ""}`}
      >
        <div className="record-cover-wrap">
          <DiscPeek id={r.id} style={disc} />
          <Link
            href={href}
            transitionTypes={COVER_LIFT}
            className="record-cover"
            style={cover ? undefined : { background: tint.bg }}
            tabIndex={-1}
            aria-hidden="true"
          >
            {cover ? (
              <CoverTransition id={r.id}>
                <Image
                  src={cover}
                  alt=""
                  width={600}
                  height={600}
                  sizes="(min-width: 1024px) 25vw, (min-width: 640px) 33vw, 100vw"
                />
              </CoverTransition>
            ) : (
              <span className="initials" style={{ color: tint.text }}>
                {initials(r.artist)}
              </span>
            )}
          </Link>
          {r.sold ? (
            <span
              className="tag record-badge-tl"
              style={{
                background: "var(--color-neutral-800)",
                color: "var(--color-neutral-100)",
              }}
            >
              SOLD
            </span>
          ) : held ? (
            <span className="tag tag-accent record-badge-tl">ON HOLD</span>
          ) : null}
          {isNew(r) && !r.sold ? (
            <span className="tag tag-accent record-badge-tr">New arrival</span>
          ) : null}
          {discs ? (
            <span className="tag record-disc-count record-badge-bl">
              <span className="visually-hidden">Discs: </span>
              {discs}
            </span>
          ) : null}
        </div>

        {r.photo_urls?.length > 1 ? (
          <div className="record-thumbs">
            {r.photo_urls.slice(1, 5).map((url, i) => (
              <button
                key={url}
                type="button"
                onClick={() => openLightbox(r, i + 1)}
                aria-label={`View photo ${i + 2} of ${itemName(r.artist, r.title)}`}
              >
                <Image
                  src={url}
                  alt=""
                  width={150}
                  height={150}
                  sizes="(min-width: 640px) 90px, 25vw"
                />
              </button>
            ))}
          </div>
        ) : null}

        <div>
          <div className="record-title">
            <Link href={href} transitionTypes={COVER_LIFT}>
              <StackedName artist={r.artist} title={r.title} />
            </Link>
          </div>
          <div className="record-meta">
            {cleanDiscogsName(r.pressing)}
            {r.collection ? ` · ${r.collection}` : ""}
          </div>
        </div>

        {recordDetails(r)}
      </article>
    );
  }

  // Rendered in the controls row and again in the sticky bar.
  function sortOptions() {
    return (
      <>
        <option value="artist">Sort: Artist A to Z</option>
        <option value="price-asc">Price: low → high</option>
        <option value="price-desc">Price: high → low</option>
        {canSortByDiscount ? (
          <option value="discount">Biggest discount</option>
        ) : null}
        {canSortByNewest ? (
          <option value="newest">Newest arrivals</option>
        ) : null}
      </>
    );
  }

  function viewToggle() {
    return (
      <div className="seg" role="group" aria-label="View density">
        {(
          [
            ["full", "Cards"],
            ["compact", "Covers"],
            ["crate", "Crate"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            className="seg-opt"
            aria-pressed={effectiveView === value}
            onClick={() => chooseView(value)}
          >
            {label}
          </button>
        ))}
      </div>
    );
  }

  return (
    <>
      {drops.length > 0 ? (
        <section className="shop-shell shop-section">
          <div className="shop-section-head">
            <h2>Drink me: overnight price drops</h2>
            <span className="shop-muted">
              prices track Discogs daily, and these fell overnight
            </span>
          </div>
          <div className="shop-drops">
            {drops.map((r) => {
              const tint = tintFor(r.artist);
              const cover = r.photo_urls?.[0] || r.cover_image;
              return (
                <Link
                  key={r.id}
                  href={recordPath(r)}
                  className="shop-drop-chip"
                >
                  <span
                    className="thumb"
                    style={cover ? undefined : { background: tint.bg }}
                  >
                    {cover ? (
                      <Image
                        src={cover}
                        alt=""
                        width={68}
                        height={68}
                        sizes="34px"
                      />
                    ) : (
                      initials(r.artist)
                    )}
                  </span>
                  <span className="name">
                    <StackedName artist={r.artist} title={r.title} />
                  </span>
                  <span className="tag tag-accent-2">↓ {dropPct(r)}%</span>
                </Link>
              );
            })}
          </div>
        </section>
      ) : null}

      {justIn.length > 0 ? (
        <section className="shop-shell shop-section shop-just-in">
          <div className="shop-section-head">
            <h2>Just in</h2>
            <span className="shop-muted">
              new to the shelves in the last two weeks
            </span>
          </div>
          <div className="shop-drops">
            {justIn.map((r) => {
              const tint = tintFor(r.artist);
              const cover = r.photo_urls?.[0] || r.cover_image;
              return (
                <Link
                  key={r.id}
                  href={recordPath(r)}
                  className="shop-drop-chip shop-new-chip"
                >
                  <span
                    className="thumb"
                    style={cover ? undefined : { background: tint.bg }}
                  >
                    {cover ? (
                      <Image src={cover} alt="" width={68} height={68} sizes="34px" />
                    ) : (
                      initials(r.artist)
                    )}
                  </span>
                  <span className="name">
                    <StackedName artist={r.artist} title={r.title} />
                  </span>
                  <span className="tag tag-outline">${r.price}</span>
                </Link>
              );
            })}
          </div>
        </section>
      ) : null}

      <section
        id="records"
        ref={controlsRef}
        className={`shop-shell shop-section shop-controls has-filter-toggle ${
          filtersOpen ? "is-filters-open" : ""
        }`}
      >
        <div className="shop-controls-row">
          <input
            type="search"
            className="input search"
            aria-label="Search records"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="What are you curious about? Artist, title, label…"
          />
          {/* Phones only (shop.css): everything after this button, and the
              rows below, stay folded away until it is opened. */}
          <button
            type="button"
            className="btn btn-secondary shop-filters-toggle"
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen((open) => !open)}
          >
            Filters{activeFilters > 0 ? ` (${activeFilters})` : ""}
          </button>
          <select
            className="input"
            aria-label="Sort records"
            value={activeSort}
            onChange={(e) => setSort(e.target.value as SortOption)}
            style={{ width: "auto" }}
          >
            {sortOptions()}
          </select>
          {genres.length > 0 ? (
            <select
              className="input"
              aria-label="Filter by genre"
              value={genre}
              onChange={(e) => setGenre(e.target.value)}
              style={{ width: "auto" }}
            >
              <option value="all">Genre: All</option>
              {genres.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          ) : null}
          <div className="seg" role="group" aria-label="Availability">
            {(
              [
                ["all", "All"],
                ["open", "Available"],
                ["sold", "Sold"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className="seg-opt"
                aria-pressed={avail === value}
                onClick={() => setAvail(value)}
              >
                {label}
              </button>
            ))}
          </div>
          {viewToggle()}
        </div>

        {/* Phones (shop.css): this row stays out while the filters are
            folded, as one line: the way into the crate, then the collections
            as a strip to swipe along. On wider screens the view switch above
            does the crate's job, and the collections share their line with
            the count and the "More filters" switch. */}
        <div className="shop-quick-row">
          <button
            type="button"
            className="btn btn-secondary shop-crate-entry"
            onClick={() => chooseView(effectiveView === "crate" ? "compact" : "crate")}
          >
            {effectiveView === "crate" ? (
              "← Back to covers"
            ) : (
              <>
                <span className="shop-crate-entry-disc" aria-hidden="true" />
                Dig the crate
              </>
            )}
          </button>
        {collections.length > 0 ? (
          <div className="shop-chip-row" role="group" aria-label="Collections">
            <span className="shop-muted">Collections:</span>
            <button
              type="button"
              className={collection === null ? "tag tag-accent" : "tag tag-outline"}
              onClick={() => setCollection(null)}
            >
              All
            </button>
            {collections.map((c) => (
              <button
                key={c}
                type="button"
                className={
                  collection === c
                    ? "tag tag-accent"
                    : c === TOP_SHELF_LABEL
                      ? "tag tag-top-shelf"
                      : "tag tag-outline"
                }
                title={c === TOP_SHELF_LABEL ? TOP_SHELF_NOTE : undefined}
                aria-pressed={collection === c}
                onClick={() => setCollection(collection === c ? null : c)}
              >
                {c}
              </button>
            ))}
          </div>
        ) : null}
          <div className="shop-more-bar">
            <span className="shop-muted">{countLabel}</span>
            {hasFilters ? (
              <button type="button" className="btn btn-ghost" onClick={clearFilters}>
                Clear filters
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-secondary shop-more-toggle"
              aria-expanded={filtersOpen}
              aria-controls="shop-more-filters"
              onClick={() => setFiltersOpen((open) => !open)}
            >
              More filters{moreFilters > 0 ? ` · ${moreFilters}` : ""}
              <span className="shop-more-caret" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Wider screens: condition, price, decade and the letters, folded
            until "More filters" opens them (phones: until "Filters" does).
            Folding only hides them: what they are set to still applies,
            and the switch counts it. */}
        <div
          id="shop-more-filters"
          className="shop-more-panel"
          hidden={!filtersOpen}
        >
          <div className="shop-filter-row" role="group" aria-label="Condition, price and pressing">
            <select
              className="input"
              aria-label="Filter by condition"
              value={grade}
              onChange={(e) => setGrade(e.target.value)}
            >
              <option value="any">Condition: Any</option>
              {GRADE_FLOORS.map((g) => (
                <option key={g} value={g}>
                  {g} or better
                </option>
              ))}
            </select>
            <select
              className="input"
              aria-label="Filter by price"
              value={priceBand}
              onChange={(e) => setPriceBand(e.target.value)}
            >
              <option value="any">Price: Any</option>
              {PRICE_BANDS.map((b) => (
                <option key={b.key} value={b.key}>
                  {b.label}
                </option>
              ))}
            </select>
            {decades.length > 1 ? (
              <select
                className="input"
                aria-label="Filter by pressing decade"
                value={decade}
                onChange={(e) => setDecade(e.target.value)}
              >
                <option value="all">Pressed: Any decade</option>
                {decades.map((d) => (
                  <option key={d} value={d}>
                    Pressed in the {d}
                  </option>
                ))}
              </select>
            ) : null}
          </div>

          <div className="shop-letter-row">
            <div
              className="shop-letters"
              role="group"
              aria-label="Browse by artist letter"
            >
              <button
                type="button"
                className="shop-letter"
                aria-pressed={letter === null}
                onClick={() => setLetter(null)}
              >
                All
              </button>
              {LETTERS.map((l) => (
                <button
                  key={l}
                  type="button"
                  className="shop-letter"
                  aria-pressed={letter === l}
                  disabled={!activeLetters.has(l)}
                  onClick={() => setLetter(letter === l ? null : l)}
                >
                  {l}
                </button>
              ))}
            </div>
            <span className="shop-muted">{countLabel}</span>
            {hasFilters ? (
              <button type="button" className="btn btn-ghost" onClick={clearFilters}>
                Clear filters
              </button>
            ) : null}
          </div>
        </div>

        {/* Phones, filters folded: what the list is narrowed to, and the way
            back, without opening the panel. */}
        {hasFilters ? (
          <p className="shop-filter-summary">
            <span className="shop-muted">{countLabel}</span>
            <button type="button" className="btn btn-ghost" onClick={clearFilters}>
              Clear filters
            </button>
          </p>
        ) : null}
      </section>

      {stuck ? (
        <div className="shop-sticky-bar" ref={barRef}>
          <div className="shop-shell shop-sticky-inner">
            <input
              type="search"
              className="input search"
              aria-label="Search records"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search records…"
            />
            <select
              className="input shop-sticky-sort"
              aria-label="Sort records"
              value={activeSort}
              onChange={(e) => setSort(e.target.value as SortOption)}
            >
              {sortOptions()}
            </select>
            <span className="shop-muted shop-sticky-count">{countLabel}</span>
            <button
              type="button"
              className="btn btn-ghost shop-sticky-filters"
              onClick={() => {
                setFiltersOpen(true);
                controlsRef.current?.scrollIntoView({
                  behavior: prefersReducedMotion() ? "auto" : "smooth",
                });
              }}
            >
              Filters{hasFilters ? " •" : ""}
            </button>
            {viewToggle()}
            <button type="button" className="btn btn-ghost" onClick={scrollToTop}>
              ↑ Top
            </button>
          </div>
        </div>
      ) : null}

      <div className="shop-shell shop-main">
        {/* Top Shelf prices are above market on purpose; say why before the
            first one, in words, not only in the chip's hover title. */}
        {collection === TOP_SHELF_LABEL ? (
          <div className="shop-top-shelf-note" role="note">
            <div className="shop-top-shelf-note-head">
              <span className="tag tag-top-shelf">{TOP_SHELF_LABEL}</span>
            </div>
            <p>{TOP_SHELF_NOTE}</p>
          </div>
        ) : null}
        {visible.length > 0 && effectiveView === "crate" ? (
          <Crate
            records={visible}
            discStyles={discStyles}
            discCounts={discCounts}
            showTabs={activeSort === "artist"}
            paused={buySheet !== null || lightbox !== null}
            inBundle={bundle.has}
            onToggleBundle={bundle.toggle}
            onBuy={(record) => setBuySheet(buyAction(record, selectedRecords).sheet)}
            buyLabel={(record) => buyAction(record, selectedRecords).label}
          />
        ) : visible.length > 0 ? (
          <div
            ref={gridRef}
            className={`shop-grid view-${effectiveView} ${stuck ? "has-sticky-bar" : ""}`}
            style={
              stuck
                ? ({ "--shop-bar-h": `${barH}px` } as CSSProperties)
                : undefined
            }
          >
            {activeSort === "artist"
              ? // Letter separators only make sense alphabetically; they stick
                // below the condensed bar so the current letter stays visible.
                visible.flatMap((r, i) => {
                  const l = artistLetter(r.artist);
                  const prev =
                    i > 0 ? artistLetter(visible[i - 1].artist) : null;
                  const nodes =
                    l !== prev
                      ? [
                          <h3 key={`sep-${l}`} className="shop-letter-sep">
                            {l}
                          </h3>,
                        ]
                      : [];
                  nodes.push(recordCard(r));
                  return nodes;
                })
              : visible.map(recordCard)}
          </div>
        ) : (
          <div className="card shop-empty">
            <div className="shop-empty-title">
              Nothing on the shelf matches that.
            </div>
            <button type="button" className="btn btn-ghost" onClick={clearFilters}>
              Clear filters
            </button>
          </div>
        )}
      </div>

      <BundleBar
        records={selectedRecords}
        onRequest={() => setBuySheet({ kind: "bundle" })}
        onClear={bundle.clear}
      />

      <BuyDialog
        sheet={buySheet}
        bundleRecords={selectedRecords}
        redditPostUrl={redditPostUrl}
        onClose={closeBuySheet}
        onRemove={bundle.remove}
        announce={setLiveMessage}
      />

      <PhotoLightbox state={lightbox} onChange={setLightbox} />

      <span className="visually-hidden" aria-live="polite">
        {liveMessage}
      </span>
    </>
  );
}
