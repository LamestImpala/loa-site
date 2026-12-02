// Web derivatives of the engraved brand art (sources in assets/brand-source).
// Re-run after replacing a source: node scripts/brand-images.mjs
import sharp from "sharp";
import { statSync } from "node:fs";
import { toneGarden } from "./garden-tone.mjs";

const src = (f) => `assets/brand-source/${f}`;
const out = (f) => `public/images/brand/${f}`;

const jobs = [
  // Logo keeps its alpha; never cropped or recoloured.
  ...[96, 192, 360, 720].map((w) => ({
    in: "curiouser-engraved-logo.png", out: `logo-${w}.webp`, w, q: 86, alpha: true,
  })),
  // Full resolution, for the click-to-zoom viewer on the hero emblem.
  { in: "curiouser-engraved-logo.png", out: "logo-1254.webp", w: 1254, q: 90, alpha: true },
  { in: "curiouser-engraved-logo.png", out: "logo-share.png", w: 800, png: true },
  ...[960, 1536].map((w) => ({ in: "celestial-observatory.png", out: `celestial-${w}.webp`, w, q: 78 })),
  // The shop hero. The column is tall and narrow, so the engraving is drawn
  // far wider than the column (about 1,300px, twice that on Retina) and the
  // 1536px original was being stretched. Enlarged once here, with Lanczos and
  // a light sharpen, which holds the engraved lines better than the browser's
  // own stretch. Saved near-lossless: next/image compresses it again.
  { in: "celestial-observatory.png", out: "celestial-2304.webp", w: 2304, q: 92, enlarge: true },
  ...[1000, 1536].map((w) => ({ in: "midnight-garden.png", out: `garden-${w}.webp`, w, q: 74 })),
  // The garden wall as the shop uses it, re-toned into the hero's palette
  // (garden-tone.mjs): indigo ground, burgundy flowers, gold left alone.
  // The plain garden-*.webp above is the engraving's own colouring.
  ...[1000, 1536].map((w) => ({
    in: "midnight-garden.png", out: `garden-indigo-${w}.webp`, w, q: 74, tone: toneGarden,
  })),
];

// Optional filter: `node scripts/brand-images.mjs garden` runs only the
// jobs whose output name contains that word.
const only = process.argv[2];

for (const j of jobs) {
  if (only && !j.out.includes(only)) continue;
  let img = sharp(src(j.in)).resize({ width: j.w, kernel: "lanczos3" });
  if (j.tone) {
    const { data, info } = await img.removeAlpha().raw().toBuffer({ resolveWithObject: true });
    img = sharp(j.tone(data, info.channels), { raw: info });
  }
  if (j.enlarge) img = img.sharpen({ sigma: 0.7 });
  img = j.png
    ? img.png({ compressionLevel: 9, palette: true, quality: 90 })
    : img.webp({ quality: j.q, alphaQuality: 90, effort: 6 });
  await img.toFile(out(j.out));
  console.log(j.out, Math.round(statSync(out(j.out)).size / 1024) + " KB");
}
