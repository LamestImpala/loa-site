---
paths:
  - "app/?shop?/**"
  - "lib/disc-*.ts"
  - "lib/items.ts"
---

# Storefront rules

- Styling is hand-written CSS in `app/(shop)/shop.css`, scoped under `.shop`. No Tailwind classes in shop components. Use the custom-property tokens declared on `.shop`.
- Specificity: `.shop a`, `.shop dialog`, `.shop p`, `.shop img`, `.shop .card`, `.shop .tag`, `.shop .btn` and `.shop .input` outrank a bare class. Write `.shop a.foo`, `.shop dialog.foo` or `.shop .foo` when a rule must win.
- Sold items never show a price. There is no central gate: every place that prints a price checks `r.sold` (cards, crate, buy box, metadata, JSON-LD, feed). Add the same check to any new price display.
- A dynamic shop route that should be cached needs both `revalidate` and `generateStaticParams()` (returning `[]` is enough). Without the second it renders on every request.
- Columns added to `LIST_COLUMNS` or `PAGE_COLUMNS` in `records/data.ts` must be granted to the anon role, or the query fails. Do not load the shelf pool with `PAGE_COLUMNS`.
- Disc colour order: non-blank `records.disc_colors` decides the drawing; otherwise the first `records.disc_formats` entry that names a colour. No style means a plain black disc. Picture discs are never drawn.
- The disc recipe exists twice: GLSL in `records/crate-scene.ts` and TypeScript in `lib/disc-paint.ts`. Change both, and keep the mode numbers in step. GLSL reserves `half` and `patch`.
- WebGL covers must be same-origin: pass the `/_next/image` URL from `getImageProps()`, never a raw remote URL. Only `crate-scene.ts` imports three.
- Prices, disc counts and digits in headings use `--font-figures` (`.record-price`, `.fig` via `withFigures()`); the display fonts' old-style figures misread.
- Phones: the main break is 640px (641px for min-width), repeated in a few `matchMedia` calls; 44px touch targets; hover effects inside `@media (hover: hover)`; touch disc lift is 30px.
- Layout: a grid wrapper around a sideways-scrolling row needs `grid-template-columns: minmax(0, 1fr)` or `min-width: 0`. `.shop-garden` is a stacking context (`z-index: 1`); use `overflow: clip`, not `hidden`, and no `background-attachment: fixed`. The wall is the garden engraving below 1024px and plain warm paper from 1024px up (one media block in `shop.css`; the garden preload in `shop-hero.tsx` stops at the same width).
- Shop links are root-relative shop paths; test on `shop.localhost:<port>` under `next dev`, not `/records` on plain localhost.
- No third-party origins. The content security policy (`contentSecurityPolicy()` in `lib/security-headers.ts`) allows scripts, styles, fonts and connections from the site itself (plus the database host for connections), and images only from the listed hosts. Do not load a script, stylesheet, font, embed or tracker from another site; fonts come through `next/font` and covers through `/_next/image`.
- Buyer-facing text uses no long dashes, except the itemized request lines, which keep ` — ` because `lib/order-parse.ts` splits on it. Do not change that separator or the `Media:` / `Sleeve:` / `Cond:` wording without changing the parser and its tests.
- A card stacks artist over title (`StackedName`); every other shop text writes the name with `itemName()` from `lib/items.ts`.
- Keep the established look (ivory page, indigo ink, burgundy actions, gold rules; IM Fell, Alice and Caslon figures) and the themed wording already in use ("Drink me" for a price drop, "Sold: gone down the rabbit hole"). Use the existing tokens; do not add colours or typefaces. The one exception is the home page hero (`.shop-keyhole`), which has its own navy, ivory and gold and a system sans-serif for small text.
- Before opening a pull request, check the page at 1440px and 390px wide and with reduced motion on; measure speed on a production build, not `next dev` (`docs/testing-and-deploy.md`).

Full detail: `docs/shop.md`.
