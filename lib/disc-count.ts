// How many discs is this record? "LP", "2×LP", "2×LP + 7″", "12″ EP".
// Discogs says it in each vinyl entry's qty (records.disc_formats); a
// record not looked up yet falls back to its side letters, two sides to a
// disc (A–B = 1, C–D = 2, E–F = 3). Nothing to go on → null, no tag.

import type { DiscFormat } from "./disc-style.ts";
import type { Track } from "./supabase";
import { trackSide } from "./record-info.ts";

export type DiscCount = { count: number; label: string };

type Size = "LP" | "7″" | "10″";

function sizeOf(descriptions: string[]): Size {
  if (descriptions.includes('7"')) return "7″";
  if (descriptions.includes('10"')) return "10″";
  return "LP"; // LP, 12", or nothing said
}

function fromFormats(formats: DiscFormat[]): DiscCount | null {
  const sizes = new Map<Size, number>();
  let count = 0;
  for (const f of formats) {
    const n = Math.max(1, Math.floor(Number(f?.qty)) || 1);
    const size = sizeOf(f?.descriptions ?? []);
    sizes.set(size, (sizes.get(size) ?? 0) + n);
    count += n;
  }
  if (!count) return null;
  if (count === 1) {
    const [size] = sizes.keys();
    const d = formats[0]?.descriptions ?? [];
    const inches = size === "LP" ? "12″" : size;
    if (d.includes("EP")) return { count, label: `${inches} EP` };
    if (d.includes("Single")) return { count, label: `${inches} single` };
    return { count, label: size === "LP" ? "LP" : inches };
  }
  const label = [...sizes].map(([size, n]) => (n > 1 ? `${n}×${size}` : size)).join(" + ");
  return { count, label };
}

function fromSides(tracklist: Track[]): DiscCount | null {
  let furthest = 0;
  for (const t of tracklist) {
    const side = trackSide(t?.position ?? "");
    if (side) furthest = Math.max(furthest, side.charCodeAt(0) - 64);
  }
  if (!furthest) return null;
  const count = Math.ceil(furthest / 2);
  return { count, label: count > 1 ? `${count}×LP` : "LP" };
}

export function discCount(
  formats: DiscFormat[] | null | undefined,
  tracklist: Track[] | null | undefined
): DiscCount | null {
  if (Array.isArray(formats) && formats.length) {
    const counted = fromFormats(formats);
    if (counted) return counted;
  }
  return Array.isArray(tracklist) ? fromSides(tracklist) : null;
}
