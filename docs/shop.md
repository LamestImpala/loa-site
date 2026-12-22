# Curiouser Records storefront

How the public shop (catalog, item pages, disc artwork, 3D crate, styling, caching, feed) is built, for anyone editing `app/(shop)/`.

Last checked against the code: 2026-12-22 (the crate is seen square on, with free dragging and a letter row)

## 1. What the storefront is

One Next.js app serves two sites. `proxy.ts` routes by host, using the constants in `lib/hosts.ts`.

- On the shop host (`SHOP_HOST`, and `shop.localhost` under `next dev` only) every path is rewritten into `app/(shop)/records/`. The catalog is `/`, a record is `/r/<id>-<slug>`.
- On any other host (plain `localhost`, preview deployments) the same pages answer under `/records/...` (`SHOP_PATH_PREFIX`). `proxy.ts` tags those requests with `SHOP_REQUEST_HEADER` so an unknown address still gets the shop's 404.
- On the shop host `/records/...` redirects (308) to the root path, `www` redirects to the apex, and the old shop domain redirects to the new one.
- Shop links are root-relative shop paths (`itemPath()` in `lib/items.ts`, `recordPath()` in `lib/record-info.ts`). They only resolve on the shop host or `shop.localhost`. Browsing under `/records` on plain localhost or a preview, a click on a card leaves the shop. For local work use `shop.localhost:<port>` with `next dev`; a production build does not honour `shop.localhost`.

| Shop host path | Route file under `app/(shop)/records/` | Page |
| --- | --- | --- |
| `/` | `(catalog)/page.tsx` | Records catalog |
| `/r/<id>-<slug>` | `r/[slug]/page.tsx` | Record page |
| `/p/<id>-<slug>`, `/e/<id>-<slug>` | `p/[slug]/page.tsx`, `e/[slug]/page.tsx` | Poster page, equipment page |
| `/posters`, `/equipment` | `posters/page.tsx`, `equipment/page.tsx` | List pages for the other two kinds |
| `/reviews`, `/returns` | `reviews/page.tsx`, `returns/page.tsx` | Published reviews, return policy |
| `/review/<token>` | `review/[token]/page.tsx` | Private review form (`force-dynamic`, noindex) |
| anything else | `app/global-not-found.tsx` | Server-rendered 404 in the shop frame |

The 404, and why it is a global file:

- `app/global-not-found.tsx` is switched on by `experimental.globalNotFound` in `next.config.ts`. Next renders it on the server with a 404 status in place of the layouts, so it brings its own `<html>`, styles and analytics, and asks `isShopRequest()` (`app/(shop)/shop-request.ts`) which site's page to draw.
- It replaced a catch-all page under the shop that called `notFound()`. The comment at the top of the file records the reason: in Next 16 a 404 thrown from a page is drawn in the browser only, so the HTML a crawler or a slow phone received had an empty `<body>` and the home page's title. Do not bring the catch-all route back.
- Known gap: an item page whose listing has come down still calls `notFound()` and lands on `records/not-found.tsx`. That is a 404 thrown from a page, so by the same comment it is drawn in the browser, not in the server HTML. Both files draw the same `ShopNotFound` page.

Item kinds: records, posters and equipment are all rows of the `records` table with `kind` = `record`, `poster` or `gear` (null means record). `lib/items.ts` is the one place that knows the differences (`kindOf`, `KIND_PREFIX`, `itemPath`, `itemName`, `itemSubtitle`, shipping rules). Posters and Equipment drop out of the nav and footer while they have nothing for sale (`ShopFrame` in `app/(shop)/shop-frame.tsx`); their pages still answer.

Adding a kind touches these places:

- `ItemKind` in `lib/supabase.ts`, then `KINDS` and every map typed `Record<ItemKind, ...>` in `lib/items.ts` (`KIND_LABELS`, `KIND_PLURALS`, `KIND_PREFIX`, `KIND_ORDER`), plus the `switch` in `itemSubtitle()` and `itemSpecLine()` and the rate in `shippingFor()`. The build fails on a map that misses a kind.
- `CONFIG` in `records/items-client.tsx` (search, filters, sorts, tags and wording of the list page for every kind except records).
- `records/_item/item-page.tsx`: `LIST_PATH` and the branches on `kind` in the metadata, the JSON-LD and the page.
- A route folder for the item page (like `p/[slug]`) and a list page (like `posters/page.tsx`), the tab in `shop-nav-links.tsx`, and `SHIPPING_SHORT` and `SHIPPING` in `records/buying-terms.tsx`.
- The database: the `records_kind_check` constraint (`supabase/migrations/20261105_item_kinds.sql`) and the shipping rule inside `validate_order_request()`, which must match `shippingFor()`.

## 2. File map

Paths are relative to `app/(shop)/` unless they start with `lib/`, `app/` or `scripts/`.

- `layout.tsx`: shop metadata, share card, viewport colour; wraps pages in `ShopFrame`.
- `shop-frame.tsx`: fonts (next/font), nav, away notice, footer; imports `shop.css` and `celestial-motion.css`.
- `shop.css`: the whole shop design system and every component style. `celestial-motion.css`: hero animation only.
- `shop-request.ts`: `isShopRequest()`, used only by the 404. `shop-nav-links.tsx`, `skip-link.tsx`: nav tabs and skip link, both strip the `/records` prefix.
- `page-transitions.tsx`: `PageLayer`, `CoverTransition`, `COVER_LIFT` (React View Transitions between shop pages).
- `shipping-pause.tsx`: away notice banner and context. `bundle-deal.tsx`: the weekend bundle deal's context and `useBundleDealOn()`. `visit-tracker.tsx`: logs page visits.
- `records/data.ts`: every server query (`getListedItems`, `getListedItem`, `getDiscStyles`, `getDiscColors`, `getDiscCounts`, `discCountsFor`, `getTopShelfIds`, reviews, stats) and the column lists.
- `records/(catalog)/page.tsx`: catalog server page. `records/(catalog)/loading.tsx`: skeleton.
- `records/records-client.tsx`: records catalog UI (filters, views, cards, URL state).
- `records/items-client.tsx`: trimmed sibling for posters and equipment.
- `records/shop-ui.tsx`: shared client pieces: bundle (`useBundle`), `BuyDialog`, `BundleBar`, `PhotoLightbox`, tracking helpers.
- `records/crate.tsx`: Crate view, flat CSS fallback, chooses 3D. `records/crate-3d.tsx`: loads the scene on demand. `records/crate-scene.ts`: the three.js scene.
- `records/disc-peek.tsx`: disc sliver above catalog covers.
- `records/_item/item-page.tsx`: shared server page for all three kinds, metadata, JSON-LD. `records/_item/item-client.tsx`: gallery, buy box, buy bar.
- `records/keyhole-hero.tsx`: `KeyholeHero`, the Records home page's title page (section 8).
- `records/shop-hero.tsx`: `ShopHero` (the title band on Posters and Equipment), `CelestialBand`, `GardenWall`. `records/celestial-art.tsx`: the band's animated image. `records/warm-band-art.tsx`: prefetches the strip art. `records/logo-zoom.tsx`: emblem viewer.
- `records/buying-terms.tsx`: buying strip and full terms. `records/figures.tsx`, `records/stacked-name.tsx`: digit and name helpers.
- `records/review-quote.tsx`, `review-body.tsx`, `review-masonry.tsx`: review cards and the `/reviews` masonry (`lib/review-rows.ts` estimates rows on the server).
- `records/shop-not-found.tsx`, `records/not-found.tsx`, `app/global-not-found.tsx`: the 404.
- `lib/items.ts`: kinds, paths, names, shipping. `lib/records.ts`: `SELLER_INFO`, `LETTERS`, `artistLetter`, return-policy numbers.
- `lib/record-info.ts`: display helpers and catalog filter logic (`isReduced`, `isOnHold`, `relatedGroups`, `GRADE_FLOORS`, `PRICE_BANDS`, `pressingDecade`, `TOP_SHELF_LABEL`).
- `lib/disc-style.ts`: words to disc style. `lib/disc-paint.ts`: 2D painter. `lib/disc-count.ts`: disc count labels.
- `lib/celestial-motion.mjs`: hero motion controller.
- `lib/google-feed.ts`, `app/google-feed.xml/route.ts`, `app/sitemap.ts`, `app/robots.ts`: feed and SEO files.
- `scripts/brand-images.mjs`, `garden-tone.mjs`, `share-card.mjs`, `shop-icons.mjs`: asset generators (section 8).

The storefront's own filtering lives in `lib/record-info.ts` and `records/records-client.tsx`. Two similarly named files belong to the admin, not the storefront: `lib/admin/catalog-filter.ts` (the admin catalog table's filter and sort) and `lib/admin/collection.ts` (matches a record to a curated series such as UHQR or Tone Poet from its Discogs details; that series name is what the shop's collection filter shows).

## 3. Catalog

- The server page sends every listed record (sold ones included) plus disc styles, disc counts and the full bundle pool. All filtering and sorting happens in the browser in `RecordsClient`.
- Views: Cards (`full`), Covers (`compact`) and Crate (`crate`). With no stored choice the view is Covers, which is what the server renders. A choice is kept in `localStorage` under `cr_view`. Phones get a "Dig the crate" button that is never folded away.
- Filters and their query parameters: `q` (search), `sort`, `genre`, `avail` (`all`, `open`, `sold`; default `open`), `cond` (media grade floor), `price` (band key), `decade`, `coll` (collection), `letter`. They are read once on mount and written back with a debounced `history.replaceState`. `#r-<id>` scrolls to a card and resets filters if the card is hidden.
- "Biggest discount" and "Newest arrivals" are only offered when they would change the order (`canSortByDiscount`, `canSortByNewest`).
- Collection filter: `?coll=<name>` matches `records.collection`. `?coll=Top+Shelf` is special: it filters on `records.top_shelf`, and its chip is listed first while any record carries the flag. The parameter is `coll`, not `collection`.
- Letter strip: the letter buttons (`LETTERS`, `artistLetter` in `lib/records.ts`) sit in `.shop-more-panel`, folded behind "More filters" on wide screens and behind "Filters" on phones, where they become one sideways-scrolling row. Letter headings in the grid appear only for the artist sort; they are sticky, and an IntersectionObserver in `RecordsClient` toggles `.is-pinned` and feeds the sticky bar height through `--shop-bar-h`.
- Top Shelf display: `top_shelf` is not in `LIST_COLUMNS`; `getTopShelfIds()` is a separate query (empty on error) merged in the catalog page. It shows as a brass `.tag-top-shelf` tag on Cards, a badge on Covers (after sold, hold and price-drop, which take precedence), a note above the list when its chip is picked (`.shop-top-shelf-note`), and a line on the record page. Wording is `TOP_SHELF_LABEL` and `TOP_SHELF_NOTE` in `lib/record-info.ts`. Sold records never show it.
- Sold records show no price. There is no single gate; each place that prints a price checks `r.sold`:
  - `records-client.tsx` (`recordDetails`, the Covers card, `compactFacts`) and `items-client.tsx`
  - `crate.tsx` (sticker and price card, plate, live region)
  - `_item/item-client.tsx` (`RecordBuyBox` price row; the buy bar needs `canBuy`)
  - `_item/item-page.tsx` (`describe`, the Open Graph title, `jsonLd` leaves out `offers`)
  - `lib/record-info.ts` (`relatedGroups` heading), `lib/google-feed.ts` (`feedEntry` returns null), `app/sitemap.ts` (sold pages left out)
- The price is still in the page data (sorting and price filters use it). Any new price display must add the same `!r.sold` check.

## 4. Record and item pages

- `r/`, `p/` and `e/` route files only name the kind; `ItemPage` and `itemMetadata` in `_item/item-page.tsx` do the work.
- Caching rule: each of the three exports `revalidate = 60` and `generateStaticParams()` returning `[]`. A dynamic segment with a route-level `revalidate` is only cached when it also exports `generateStaticParams`; an empty array means "build nothing ahead, cache each page on first visit". Without it the page renders on every request. Any new dynamic shop route that should be cached needs both. `review/[token]` is the deliberate exception (`dynamic = "force-dynamic"`).
- List pages (`/`, `/posters`, `/equipment`, `/reviews`) use `revalidate = 60` alone.
- Data loading (`loadItem`): `getListedItem(id)` fetches the one item with `PAGE_COLUMNS`; the rest of the shelf comes from `getListedItems(POOL_COLUMNS)`. Do not fetch the pool with `PAGE_COLUMNS`: every tracklist in the shop is most of that query's weight. The loaders are wrapped in React `cache()`, so `generateMetadata` and the page share one query.
- Bundle candidates go to the browser inside the page, so `forBundle()` trims them to `BUNDLE_FIELDS`. Add a field there only if the bundle UI reads it.
- Every column in `LIST_COLUMNS` or `PAGE_COLUMNS` must be granted to the anon role in a migration or the whole query fails. Newer optional columns (`disc_colors`, `top_shelf`, and `disc_formats` for the catalog) are read in their own queries that return empty on error.
- One URL per item: `idFromSlug` reads the leading id; a stale slug or the wrong kind prefix gets `permanentRedirect` to `itemPath(r)`. A missing or unlisted item calls `notFound()` (`records/not-found.tsx`).
- Layout (`.rp-top`): three grid cells, the name (`.rp-head`), the cover (`.rp-gallery`) and everything else (`.rp-info`). On wide screens the cover is a sticky left column beside the other two. At 760px and under they stack name, cover, rest, so the first screen of a phone says which record it is. The name comes first in the HTML at every width.
- Buy box (`RecordBuyBox`): three states, sold, on hold (`HeldRequest`), or buyable. The bundle lives in `localStorage` (`cr_bundle`, `useBundle` in `shop-ui.tsx`) and is shared across pages and tabs; sold and held items fall out of it.
- Weekend bundle deal (rules in `docs/orders-and-shipping.md`): the shop frame reads `settings.bundle_deal` and hands it down by context (`bundle-deal.tsx`). Whether it is on is decided in the browser from today's date in Phoenix, checked once a minute, so a cached page stops offering it at midnight; the server render never shows it. The bundle bar's total and note, and the bundle buy sheet's total, deal line and nudge, come from `bundleBreakdown(items, 0, dealOn)` and `bundleBarNote()`. A single-record sheet never gets it.
- Buy bar (`.rp-buybar`): one component for both widths. On phones (760px and under) it shows whenever the in-page button is out of view, and "out of view" is the starting assumption so the server HTML already has it. On wider screens it gets `.is-desk` only after the observer's first answer, and steps aside when a `.rp-related` section or the footer is within 96px of the bottom of the screen. It hides while the bundle has items (`BundleBar` takes the slot). The end check watches what is on screen rather than "scrolled past", because an IntersectionObserver gets no callback when a target jumps past the viewport without crossing it.
- Related records (`relatedGroups` in `lib/record-info.ts`): up to three groups of four (same artist, same collection, same first genre ranked by shared styles then price gap), no record repeated, sold and held records excluded. Posters and equipment get one group of up to eight. Related covers carry the disc count (`discCountsFor(ids)`, only the ids shown) and the pressing year.
- Structured data (`jsonLd`): a `Product` per item (`sku` is `CR-<id>`, `gtin` from the barcode when it passes `validGtin()`, section 10), plus a `MusicAlbum` with tracks for records. The `Offer` is left out when sold, says `OutOfStock` while on hold (this must agree with the feed, section 10), and has no shipping rate for equipment. `<` is escaped before the JSON goes into the script tag.
- Deliberately absent: no `aggregateRating` and no `Review` markup anywhere in the app. The shop's reviews are collected by the shop itself; do not add rating markup without revisiting that decision.
- Metadata: titles are held to about 65 characters (`pageTitle`) and descriptions to 155 (`fitDescription`). An item page's Open Graph image is its own cover; other pages use the share card.

## 5. Disc artwork

Data model:

- `records.disc_formats` (jsonb): the Vinyl entries of the Discogs release, as written: `{ qty, text, descriptions }[]` (`DiscFormat`). Filled by `backfillDiscFormats()` in `scripts/price-run.mjs`; its `discFormats()` must stay in step with `discFormatsFromDiscogs()` in `lib/disc-style.ts`.
- `records.disc_colors` (text): the owner's own words for the disc, typed in admin (`app/admin/_catalog/disc-colors-field.tsx`).
- Override order (`discStyle(formats, own)`): non-blank `disc_colors` decides how the disc is drawn. The label shown to buyers stays Discogs' wording when Discogs has one, otherwise the typed words. Only when `disc_colors` is blank does the first `disc_formats` entry that names a colour decide. Typed words that the parser reads as plain black, or cannot read at all, give no style (a black disc); they do not fall back to Discogs.
- No style means a plain black disc with no tag. A picture disc (`mode: "picture"`) is never drawn: it stays in its sleeve.

Vocabulary (`lib/disc-style.ts`):

- `COLOURS` maps regex phrases to hex values, longest phrases first, so "baby blue" wins over "blue". Some names are see-through by name; "translucent" or "transparent" gives alpha 0.8, clear gives 0.3, "opaque" or "solid" cancels it.
- `EFFECTS` maps words to a mode in priority order: `splatter`, `inner`, `wedges`, `split`, `stripes`, `marble`. Two colours with no effect word become a marble, or `inner` when joined by "in", or one see-through colour for "Clear Blue".
- `NOT_THE_DISC` skips packaging notes ("Purple Label"). A nickname in brackets or quotes is read only if the plain words name no colour.
- To teach it a new word, add to `COLOURS` or `EFFECTS` and add a case to `lib/disc-style.test.ts`.

Drawing:

- One recipe, two painters. The crate draws discs in GLSL (`DISC_PARS`, `DISC_COLOR` in `crate-scene.ts`); `discPixels()` in `lib/disc-paint.ts` is the same recipe in TypeScript for the catalog. Keep them in step, including the mode numbers (`DISC_MODES` and `MODES`) and the seed (`discSeed(id)`).
- Splatter (`inkSplatter`): three seeded fans of streaky ink, not dots. One colour means a black base with that ink. With three colours, `parts` says how many are ink (1 or 2), decided by how many colours come before "with" or "w/"; the shader reads it as `uParts`.
- Colour-in-colour (`inner`): `colors[0]` inside `colors[1]`. Colour-in-colour plus a splatter with three or more colours becomes `sunburst`: the first two colours in patches, the last streaking out from the label.
- Record page: `discColourLines()` lists every disc of a set (the crate and catalog draw only the first), with a `DiscSwatch` filled by `discFill()`.
- Catalog sliver (`DiscPeek`): starts as a flat CSS gradient (`discFace`), then a 320px canvas is painted when the card is within about a screen of the viewport and the browser is idle. Painted pixels are cached per style key. Sold records get no disc.

Disc count tags (`lib/disc-count.ts`): "LP", "2×LP", "2×LP + 7″", "12″ EP". The count comes from `disc_formats` quantities, with a fallback to tracklist side letters (two sides per disc); nothing to go on means no tag. They show on Covers (top-right, in the wrapping `.record-cover-tags` row), on Cards (bottom-left), in the crate plate, on the record page Format row and on related covers. Catalog and related covers skip sold records. The "Just in" and price-drop rows and the 404 covers carry no tag.

Touch devices: Cards and Covers lift and turn the disc on hover. Where `(hover: none)` matches, `disc-peek.tsx` watches each cover with one shared IntersectionObserver (the middle 12% of the screen) and sets `.is-turning`. The touch lift is 30px rather than the hover lift of 36%, so the disc stops short of the card above. Under reduced motion the observer is not started and the CSS turn is off. The crate spins coloured discs on every device.

Colour-space rule: the hex values are sRGB. The 2D painter writes them as bytes. The crate runs with three's colour management on: lit materials take `new THREE.Color(hex)`, unlit shaders that write straight to the screen use the `raw()` helper, and every colour texture (covers, lettering canvases) is tagged `SRGBColorSpace`. Output is sRGB through `NeutralToneMapping`. The two painters share a recipe, not pixels.

## 6. 3D crate

- `crate.tsx` picks 3D when `WebGL2RenderingContext` exists and the shopper has not asked for reduced motion; otherwise, or if the scene throws (`onUnavailable`), the flat CSS crate stays. Because of that check, `createCrateScene` is always called with `reduceMotion: false` today.
- `crate-3d.tsx` loads the scene with `import("./crate-scene")`, so three.js (`three` 0.170) is downloaded only when the Crate view opens. `crate-scene.ts` is the only file that imports three.
- Scene API: `createCrateScene(stage, opts)` returns `update(items, index, fall)`, `position()`, `hold(position | null)`, `pick(clientX, clientY)` and `dispose()`; `opts.onHover` reports the record under the mouse. `CrateItem` is what a sleeve needs (cover URL, initials, price card lines, tab letter, disc style).
- Position: the whole pose comes from one number, `pos` (records, with fractions). A drag or a sideways trackpad scroll moves it through `hold()`; letting go springs it to `index`. `poseFor()` turns the distance from `pos` into a place: the front record, the fan behind it (`FAN`: how much of each cover shows), or the pile tipped onto the front rail. Jumps longer than `RIFFLE` skip the middle and flip through the last few.
- Structure: an alpha WebGL renderer with soft shadows, a camera square to the bin and looking down at `EL` that leans with the pointer, image light from `RoomEnvironment` plus a shadow-casting key light, a fill and a rim. The front record leans back by the same `EL`, so its cover is undistorted. The crate is built from boards and rails with procedural wood, leather, gold and brass added to three's own materials through `onBeforeCompile`; there are no texture files. The price and grades are on a card in a brass holder on the front board ("Sold" and no price for a sold record), never over the cover. Each record is a `Sleeve` (cover, back, edge, optional tab, a disc mesh). `sync()` keeps `FLIPPED` (5) sleeves in front and `BEHIND` (16) behind.
- Colour: `TRUE_TONE` scales covers and discs so the warm key light does not wash them out. It was set by comparing rendered covers with their source images; measure again after changing a light, the camera angle or the tone mapping. Disc shine is kept low because the disc faces the light and more of it turned black vinyl silver.
- Side rails are low and `LIFT` is high enough that the disc clears the right rail. Change `H_BACK`, `LIFT` and the disc's reach (`discOut`) together.
- Cover images: WebGL can only read same-origin (or CORS-enabled) images and the cover host sends no CORS headers. `coverTexture()` in `crate.tsx` therefore asks `getImageProps()` for the `/_next/image` URL and passes that. Never hand the scene a raw remote URL.
- Texture handling: covers are decoded off the main thread and uploaded with `renderer.initTexture` before first use, fetched a few sleeves ahead (`WARM_AHEAD`, `WARM_BACK`), reference counted, and evicted past `COVER_CACHE_MAX`. A cover that fails falls back to initials.
- Shader gotchas:
  - GLSL ES reserves words such as `half` and `patch`. The TypeScript twin uses `half` in `inkSplatter`; the shader names the same value `spread`. Check new variable names when porting from `lib/disc-paint.ts`.
  - The disc and wood shaders are spliced in with string replaces on three's shader chunks (for example `#include <color_fragment>` and a line inside `lights_physical_fragment`). A replace that finds nothing fails silently, so re-check the crate after any three upgrade.
  - Disc materials share one program (`customProgramCacheKey`), and there is one material per distinct disc; plain black is shared by all.
- Performance: the frame loop skips rendering while the stage is off screen or empty; pixel ratio is capped at 2; the shadow map is 1024 on small stages and 2048 otherwise; a new filter or sort restocks the bin instead of animating the shuffle; `dispose()` frees everything and drops the GL context.
- Keyboard: `crate.tsx` listens for arrow keys, Home and End on `window` while the bin is on screen and no dialog is open. The handler calls `closest` on the event target, so a synthetic key event in a test must be dispatched on an element, not on `window`.
- Controls (`crate.tsx`, `crate-3d.tsx`): drag or swipe to flip, fling for up to seven, tap the front record to open its page, tap any other to go to it. Vertical swipes and wheel scrolls still move the page. Filed A–Z, a row of letters jumps to each letter's first record; on a phone it replaces the slider so the price and Request button stay on the first screen. The place is kept in `sessionStorage` under `cr_crate_at`.
- `.crate-disc-note` under the 3D bin tells buyers the drawn disc is an approximation and links to the pressing.

## 7. Styling rules

- `app/(shop)/shop.css` is hand-written CSS. Shop components do not use Tailwind utility classes (Tailwind is loaded by `app/globals.css` for the rest of the app). The file is bundled globally, so everything is scoped under `.shop`, the class `ShopFrame` puts on the page root.
- Design tokens are custom properties declared on `.shop`: colours (`--color-bg`, `--color-text`, `--color-accent`, `--color-accent-2`, the `-100` to `-900` ramps, night surfaces `--color-ink`, `--color-garden`, `--color-sky`, the desktop wall's `--color-paper`), fonts (`--font-heading`, `--font-caps`, `--font-body`, `--font-figures`), spacing (`--space-1` to `--space-8`), radii, shadows, and the wallpaper URLs (`--garden-art`, `--band-art`). Use tokens, not literal values. Canvas code reads the font tokens with `getComputedStyle` (`stageFonts` in `crate-scene.ts`).
- Specificity gotcha: base rules are written as `.shop <element>` or `.shop .<class>`, which outrank a bare class. The ones that bite: `.shop a` (colour), `.shop dialog` (max-width and max-height reset), `.shop p` and `.shop h1` to `h4` (margins, font), `.shop img`, `.shop .card` (column flex, padding), `.shop .tag` (13px, padding), `.shop .btn`, `.shop .input`.
  - To win, match or beat them: `.shop a.my-link`, `.shop dialog.my-dialog`, `.shop .my-thing`.
  - Example in the file: `.record-mini-badge` sets a 10px font size that `.shop .tag` overrides. `.shop-top-shelf-note` is not a `.card` because `.shop .card` would restack it.
- Fonts (set in `shop-frame.tsx`): IM Fell English for headings (the italic is not preloaded), IM Fell English SC for labels, Alice for body, Libre Caslon Text for figures.
- Figures: IM Fell and Alice have old-style figures only, so "$15" reads like "$I5". Every dollar amount and disc count uses `--font-figures` (`.record-price`, `.record-prev-price`, `.record-compact-price`, `.record-disc-count`). Digits inside a title set in the heading font go through `withFigures()` (`records/figures.tsx`), which wraps them in `.fig`.
- Phone rules:
  - The main break is 640px (`max-width: 640px` and `min-width: 641px`). The buy bar breaks at 760px, the home page hero at 800px (also in the `sizes` hint in `keyhole-hero.tsx`) and the title band at 900px. The wall turns from garden to paper at 1024px. The same numbers appear in JavaScript (`matchMedia` in `records-client.tsx`, `warm-band-art.tsx`, the garden preload in `shop-hero.tsx`, which carries both 641px and 1024px); change them together.
  - Covers are two to a row; the cover `sizes` hint is `40vw`, matched to the 480 step in `images.imageSizes` (`next.config.ts`).
  - Touch targets are 44px. Catalog prices go from 19px to 21px.
  - The phone "reading text" block near the end of the file raises body passages to 15 or 16px. It must stay after the base rules it restates.
  - The buying strip under the hero (`.shop-buying-strip-line`) goes the other way: 14.5px on wide screens, 14px at 640px and under, and it is not in the reading-text block. Each fact is `white-space: nowrap` and the last fact shares its line with the link, so a larger size can push that line past the edge of a narrow phone. Check a narrow phone before raising it.
  - The base size on `.shop` (15px, 16px on phones) reaches very little text: nearly every component rule sets its own `font-size`. Changing the base does not resize the shop; change the rule for the passage.
  - Hover effects sit inside `@media (hover: hover)` so a tap leaves nothing stuck.
- Stacking and overflow:
  - `.shop-garden` is its own stacking context with `z-index: 1`. Without that z-index the fixed bars inside it (buy bar, bundle bar) would sit under the footer. The home page hero, the title band and the celestial strip are `z-index: 2` so their shadows fall on the wall.
  - Inside the sheet: letter headings 5, a lifted card 6, a pinned heading 7, fixed bars 40, the sticky filter bar 45, the skip link 60.
  - Use `overflow: clip`, not `hidden`, on `.shop-garden`; `hidden` breaks the sticky layers.
  - The garden art is an absolutely positioned track (`.shop-garden-art`) whose sticky `::before` is capped at `min(100vh, 100%)`. Do not pin art to the wall with a negative margin and rely on clipping: iOS Safari drops the clip briefly during a fling. Do not use `background-attachment: fixed` (iOS ignores it).
  - From 1024px up the wall is paper, not garden: one `@media (min-width: 1024px)` block in `shop.css` gives `.shop-garden` the paper background, takes `.shop-garden-art` and the dark fade (`.shop-garden::before`) out with `display: none`, and gives the sheet a lighter, warm shadow. Nothing else about the wall or the sheet changes there (same width, gaps, frame and stacking). Below 1024px the garden rules apply untouched.
- Grid wrapper rule: a grid item defaults to `min-width: auto`, so a `nowrap` row inside it widens the column instead of scrolling. Any grid wrapper around a sideways-scrolling row needs `grid-template-columns: minmax(0, 1fr)` (see `.shop-more-panel`) or `min-width: 0` on the item (see `.shop-controls > *`).
- Reduced motion is handled in three `prefers-reduced-motion` blocks in `shop.css` plus one in `celestial-motion.css`; new animation needs an entry.

### Look and wording

- The theme is Alice in Wonderland ("curiouser and curiouser"), set like an illustrated Victorian book. The header comment of `shop.css` calls it the "Wonderland" design system.
- The look, as the tokens on `.shop` and their comments define it: a warm ivory page (`--color-bg`), midnight-indigo ink (`--color-text`, `--color-ink`), burgundy for actions (`--color-accent`), and antique gold (`--color-accent-2`) for rules and borders only, because it is too light for small text. Night surfaces (`--color-ink`, `--color-garden`, `--color-sky`) carry the hero, the garden wall and the footer. From 1024px up the wall behind the sheet is warm paper (`--color-paper`) with a faint grain; the footer keeps its garden crop at every width. The sheet has a double gold rule just inside its edge, and controls are square-cornered plates, not pills.
- The art is the engraved White Rabbit emblem, the keyhole illustration on the home page, the celestial engraving in the title band and strip, and the midnight-garden engraving (the wall below 1024px, and the footer's crop at every width; section 8). Type is IM Fell and Alice with Caslon figures (Fonts, above).
- The home page hero (`.shop-keyhole`) is the one place with colours and type of its own: navy `#030a1a` (the illustration's own ground), ivory `#fff7e9` and gold `#ffd276`, declared as `--keyhole-*` properties on the hero and used nowhere else, with the headline in IM Fell and the small text in the system sans-serif. Its gold button is not one of the buying buttons below.
- Themed wording is used for a few states and kept the same everywhere it appears:
  - a price drop is "Drink me" (the tag on cards, the crate and the item page, the "Drink me: overnight price drops" row, and the footer and terms lines that explain it);
  - a sold item reads "Sold: gone down the rabbit hole" (`records-client.tsx`, `items-client.tsx`, `crate.tsx`, `_item/item-client.tsx`);
  - the crate's random related pick is "Down the rabbit hole" (`crate.tsx`);
  - stock is "on the shelf": "Just in", "Newest on the shelves", "More from the shelves", and the 404's "That one isn't on the shelf." (`shop-not-found.tsx`).
- Buying buttons are one family of three levels, the same on cards, the crate, the item page and both fixed bars (comment above `.record-select` in `shop.css`): Request is the filled burgundy `.btn-primary`; Add to bundle (`.record-select`, `BundleToggle`) is the same plate and type with a burgundy outline; Clear and Remove are underlined text (`.btn-ghost`, `.record-select-remove`). Stacked, Request comes first; in a row it sits at the right. The Covers card keeps its round plus.
- The two bars fixed to the bottom of the screen, the item page's buy bar (`.rp-buybar`) and the bundle bar (`.shop-bundle-bar`), share one plate (paper, gold top rule, shadow, padding) in a single rule, because one replaces the other. Request stays at the right in both, so a thumb resting on "Request to buy" does not land on Clear after the swap.
- Shipping and deal thresholds are written as totals, in the "N or more" form wherever a rule is offered: "free on 3 or more" in the strip and terms, "Free record shipping on 3 or more records" in the bundle bar (`freeShippingRule()`, `bundleBarNote()` in `lib/bundle-deal.ts`), "Shipping is free on 3 or more records." on the item page, "10% off 4 or more records" for the deal in the bar (`bundleDealNudge()`) and "10% off when you bundle 4 or more records" in the buy sheet (`bundleDealHint()`). Itemized lines keep the short "3+" and "4+" (`shippingDetail()` in `lib/items.ts`, `bundleDealLine()`); those are totals too. No shop text counts what is left to add.
- Plain wording is used where a buyer must not misread: the hold note is "On hold: pending sale to another buyer" (`HeldRequest` in `shop-ui.tsx`), and prices, grades, shipping and returns are stated literally.
- Names: a card writes artist over title on two lines (`StackedName` in `records/stacked-name.tsx`). Everywhere else in shop text (page titles, alt text, captions, labels read by screen readers, email subjects) the name is one line from `itemName()` in `lib/items.ts`, joined with ` · `.
- Text shown to buyers uses no long dashes. The one exception is the itemized item lines (`bundleBreakdown()` in `lib/records.ts`, and the single-item request message in `shop-ui.tsx`), which keep ` — ` between fields because the admin's parser splits on it (`lib/order-parse.ts`; see "Message line format" in `docs/email.md`).

## 8. Brand assets and generators

Source art is in `assets/brand-source/`: `curiouser-engraved-logo.png`, `celestial-observatory.png` (1536 by 1024), `midnight-garden.png`, `curiouser-keyhole.png` (1254 by 1254). Outputs are committed. All scripts run with plain `node` from the repo root and use `sharp`, which is not a direct dependency (it resolves through Next's install).

| Script | Output |
| --- | --- |
| `scripts/brand-images.mjs` | `public/images/brand/logo-*.webp`, `celestial-*.webp` and `.avif`, `keyhole-1254.webp`, `garden-*.webp`, `garden-indigo-*.webp` and `.avif`, `logo-share.png`. An optional argument runs only outputs whose name contains it. |
| `scripts/garden-tone.mjs` | No file of its own: `toneGarden()` re-tones the garden into the hero's indigo for the `garden-indigo-*` outputs. |
| `scripts/share-card.mjs` | `public/images/brand/share-card.jpg` (1200 by 630), the default link preview set in `layout.tsx`. |
| `scripts/shop-icons.mjs` | `app/(shop)/icon.png`, `app/(shop)/apple-icon.png`, `public/images/curiouser-invoice-logo.png`. |

- Home page hero (`records/keyhole-hero.tsx`): one approved square illustration, the White Rabbit climbing through a keyhole at the centre of a record. It is always shown whole (`object-fit: contain`): never cropped, recoloured, rotated, animated or written over. `keyhole-1254.webp` is a near-lossless copy of the master at its own size, and `next/image` cuts the AVIF and WebP sizes from it at quality 90 (the only image above the default 75, allowed by `images.qualities` in `next.config.ts`, because 75 blurred the grooves); the image is preloaded at high priority and is a plain `<img>` in the server HTML. A radial mask in `shop.css` fades only the plain navy surround, so no square shows against the hero. Its `sizes` hint repeats the widths `.shop-keyhole-art` draws at; change them together.
- Title band `sizes` rule (`records/celestial-art.tsx`): the hint is `(max-width: 900px) 100vw, 1200px`, not the column width. The column is tall and narrow, so the engraving is scaled by height and drawn about 1,200px wide; a narrower hint serves a file that gets stretched and looks grainy. The source for the hero is `celestial-2304.webp`, enlarged once with Lanczos in `brand-images.mjs`.
- The garden wall and celestial strip are CSS backgrounds chosen with `image-set()` (AVIF first, WebP fallback), with smaller cuts under 640px. `GardenWall` preloads the wide AVIF only where the wall draws it at that size (641px to 1023px); keep its path and media query in step with `shop.css`. From 1024px up the wall is drawn in CSS alone (a colour, a gradient and two inline SVG noise tiles, which the content security policy's `data:` image rule allows), so the wall fetches nothing there. The footer still draws the garden file at every width, so a desktop page still downloads it once, without a preload.
- Share card: the words are set with Satori (`ImageResponse` imported from Next's compiled `@vercel/og`), because sharp's text rendering only sees installed system fonts. Fonts are fetched once and cached under `node_modules/.cache/`.
- sharp runs chained operations in a fixed order (extract, extend, composite, flatten) whatever order they are written in; `shop-icons.mjs` splits its steps into separate pipelines for that reason. Two more details from the same script: the soft mask is blurred as a one-channel raw image and then cut back to one channel with `extractChannel(0)` before `joinChannel()`, and `removeAlpha()` runs in a pipeline of its own ahead of `joinChannel()`, because sharp would otherwise drop the alpha it had just joined.
- Some outputs are generated but not referenced by app code today: the un-toned `garden-1000.webp` and `garden-1536.webp`, `celestial-960.webp`, `logo-720.webp`, `logo-share.png`.
- Do not overwrite repo assets, `lib/celestial-motion.mjs` or `celestial-motion.css` with files from an outside design handoff. The repo copies were adapted to this layout (crops, star coordinates, timings). Change the source in `assets/brand-source/` and re-run the script.

## 9. Motion

- The home page hero is still: no animation and no motion control.
- Title band animation (Posters and Equipment): `records/celestial-art.tsx` mounts `mountCelestialMotion()` from `lib/celestial-motion.mjs` on the band's image; keyframes are in `celestial-motion.css`. It is a slow drift, six star glints and a shooting star, drawn as an SVG overlay in artwork coordinates (1536 by 1024).
- The overlay stays registered with the image by reading the image's `object-position`. Set the crop only through `--cr-art-position` (in `shop.css`), as two percentages.
- The controller sets `data-motion` to `running` or `paused`. It pauses when the hero is off screen, the tab is hidden, the shopper pressed the pause button (kept in `localStorage`), or reduced motion is on. It has no timers or render loop.
- Reduced motion: the CSS turns the drift off and hides the overlay even if JavaScript never runs; the button reads "Motion reduced" and is disabled.
- Page transitions (`page-transitions.tsx`, "page transitions" block in `shop.css`): each page fades as two layers (`PageLayer`), and a cover lifts between a catalog card and its item page (`CoverTransition`, only for links passing `COVER_LIFT`). A transition name must be unique on a page, so only grid cards and the item page's main image carry it. Reduced motion gets a plain cut.
- The crate's motion is described in section 6; the disc turn in section 5.

## 10. Google product feed and SEO files

- `/google-feed.xml` (`app/google-feed.xml/route.ts`, pure builders in `lib/google-feed.ts`) is an RSS 2.0 feed with Google's `g:` fields. The path has a dot, so `proxy.ts` leaves it alone and it answers on every host; links inside always point at the shop host.
- Covers records and posters that are listed, unsold, priced and have an image. Equipment is left out because its shipping is quoted per order and the feed needs a price up front.
- An item on hold is `out_of_stock` in the feed and `OutOfStock` in the page's JSON-LD (`offer()` in `_item/item-page.tsx`). The feed id is the page's `sku`. Keep the two in agreement.
- Images: the cover host refuses crawlers that fetch covers directly, so `feedImage()` sends those through the shop's own `/_next/image` route. Photos in storage are linked directly.
- `validGtin()` drops any barcode that is the wrong length or fails the check digit; the feed item then says `identifier_exists: no`, and the page's JSON-LD leaves `gtin` out. Both use the same function, so they cannot disagree.
- Shipping block: service, price, packing days and transit days per item. While an away notice is set (`lib/shipping-pause.ts`), `handlingDays()` stretches packing time to the notice's ship day.
- When the catalog cannot be read the route answers 503 with `Retry-After`, never an empty feed: a product missing from a fetch is removed from Google. Success responses are cached at the CDN for ten minutes.
- `app/sitemap.ts` and `app/robots.ts` read the request host, so each site serves its own. The shop sitemap lists the five fixed pages and one URL per unsold item (sold items keep their pages but leave the sitemap). `robots.txt` allows everything and points at that host's sitemap.
- The return-policy numbers (`RETURN_WINDOW_DAYS`, `REFUND_BUSINESS_DAYS` in `lib/records.ts`) feed `/returns`, the footer and item pages; the merchant account's return settings must say the same thing.

## 11. Decisions

- Use `SectionLink` for jumps within a shop page. It scrolls without adding a hash entry so Back can restore the catalog where the buyer left it. The href still works in a new tab or before hydration. Give each target `tabIndex={-1}` so tabbing continues there after the jump.
- The footer reserves the bundle bar's measured height because shipping text and actions can wrap. This replaces the space for the item buy bar while a bundle is present.

- One table for all item kinds: a poster or amplifier flows through the same bundle, request and page code as a record.
- Client-side filtering over the full list: the server sends the listed catalog once, so filters are instant and live in the URL.
- Covers is the default view: it is what the server sends and puts several rows on the first screen.
- On-demand caching for item pages (empty `generateStaticParams`): nothing is built ahead, and repeat visits are served from cache.
- Sold records keep their pages but never show a price.
- Disc colours are parsed from pressing notes, with a typed override, rather than stored as colour values: the words are also what the buyer reads.
- The disc recipe exists twice (GLSL and TypeScript) so the catalog can show discs without loading WebGL.
- The crate is seen square on, not at an angle: the angled view hid the records still to come behind the front one and showed off the ones already passed.
- Tapping the front record opens its page, as a cover does in the other views. Flipping has the drag, the buttons and the keys.
- three.js loads only for the Crate view, and only where WebGL 2 and motion are available; everyone else keeps the flat crate.
- Covers reach WebGL and the product feed through the Next image route, because the cover host allows neither cross-origin reads nor crawlers.
- Hand-written CSS scoped under `.shop`: the shop has its own look and shares a bundle with a differently themed site.
- On desktop widths (1024px and up) the wall behind the sheet is warm paper, not the garden engraving. Phones and tablets keep the garden, and so does the footer. The paper is drawn in CSS so it costs no download.
- The home page opens on a full title page, not the short title band: the shop's name as the headline beside the keyhole illustration. It fills most of the first screen on purpose; on a phone the art is sized so "Browse the records" stays on the first screen. Posters and Equipment keep the short band, so their listings still start on the first screen.
- The home page hero has its own navy, ivory and gold, matched to the illustration, and sets its small text in the system sans-serif. That is the one exception to the next line.
- The home hero's rating is one link (stars and the rating line together), to `/reviews` when some reviews are not quoted on the page and to `#reviews` otherwise; it is left out while nothing is published.
- The emblem's full-size viewer (`records/logo-zoom.tsx`) opens from the title band only, so it is reached from Posters and Equipment on wide screens and not from the home page.
- One established look: the engraved emblem and the two engravings, IM Fell and Alice with Caslon figures, the ivory sheet with its double gold rule, and the ivory, indigo, burgundy and gold palette in `shop.css` ("Look and wording" in section 7). New shop work keeps it and uses the existing tokens instead of adding colours or typefaces.
- Names are stacked on cards and written on one line with ` · ` elsewhere (`StackedName`, `itemName()`); the only shop text that joins artist and title with a long dash is the itemized item lines the parser reads.
- The 404 for an unknown address is a global file rendered on the server, not a catch-all route (section 1).
- On a phone the item's name sits above its cover: a buyer arriving from a shared link could see the cover and the buy bar but not which pressing it was.
- Thresholds are stated as totals, not as what is left to add: "Add 2 more records for free record shipping", shown beside a bundle of one, was read as "2 or more ship free".
- Add to bundle is a solid outlined button, not a dashed one: the dashed border read as switched off.
- A separate figures font for prices: the display fonts' old-style figures misread at small sizes.
- Brand images are generated by scripts and committed, including a static share card: nothing is rendered per request.
- The feed fails loudly (503) rather than sending an empty list.
- No rating markup for the shop's own reviews.

## 12. Open questions

- `content-visibility` on catalog cards: a note says grid cards use it (so off-screen cards measure zero). No such rule exists in `shop.css` today. It may have been removed on purpose or lost.
- "Last in the file": the comment on the phone reading-text block in `shop.css` says it is last so that it outranks the base rules, but the page-transition rules now follow it. Nothing conflicts today; either the comment or the order could be tidied.
- Solid-colour discs on touch screens: a build note observes that at the 30px touch lift a solid-colour disc's label stays hidden behind the cover, so its turn is hard to see. The CSS confirms the lift (`.disc-peek.is-turning` moves up 30px); how much of the disc and label that exposes was not measured here, and no one has asked for a change.
- Buying strip size on narrow phones: a build note says the strip stays at 14px on phones because its last line stops fitting a 360px-wide screen at anything larger. The 14px rule and the `nowrap` facts are in `shop.css`; the 360px limit was not re-measured.
- Themed hold wording: an early design note lists themed hold notes (a White Rabbit line) beside "Drink me" and the rabbit-hole sold state. The hold note in the code today is plain ("On hold: pending sale to another buyer"). Whether the plain wording is the intended final form is not recorded.
- Server HTML of a removed item's 404: the comment in `app/global-not-found.tsx` says a `notFound()` thrown from a page is drawn in the browser only, and item pages still use that path. The response a crawler gets for a removed item (status code and body) was not fetched for this doc.
