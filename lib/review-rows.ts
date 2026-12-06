// How many 4px grid rows a review card on /reviews takes at full desktop
// width, worked out on the server so the masonry is already in place on
// first paint. review-masonry.tsx then measures the real cards and corrects
// any row the estimate missed; when the estimate is right nothing moves, so
// the page has no layout shift while it loads.
//
// The numbers are measured from shop.css at a viewport of 1320px or more,
// where the sheet stops growing and each of the three columns is 364px wide
// (a 326px text measure). shop.css applies the estimate only from that
// width; narrower screens wait for the measure as before. Change the card's
// type or spacing and these need measuring again.

export const REVIEW_ROW_PX = 4;

// Characters per line of a review (15.5px Alice, 1.55 line height) and of
// the seller's reply (13.5px, set in a little from its rule). Wrapping at
// anything from 45 to 50 matched every review on the page in Dec 2026.
const BODY_CHARS = 47;
const BODY_LINE_PX = 24.025;
const REPLY_CHARS = 51;
const REPLY_LINE_PX = 20.925;

// Card padding (2 × 17.6), the stars (23.3), the footer (22.5) and the two
// 8.8px gaps around the review.
const CARD_BASE_PX = 98.6;
// The reply's gap above (8.8) and its paragraph margin below (13.2).
const REPLY_EXTRA_PX = 22;
// The space under each card in the masonry (--space-4).
const CARD_GAP_PX = 17.6;

// Lines a text takes when wrapped word by word at `perLine` characters. The
// text keeps its line breaks (white-space: pre-line), and an empty line
// still takes a line.
export function wrappedLines(text: string, perLine: number): number {
  let lines = 0;
  for (const para of text.split("\n")) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines += 1;
      continue;
    }
    let used = 0;
    lines += 1;
    for (const word of words) {
      const add = (used ? 1 : 0) + word.length;
      if (used > 0 && used + add > perLine) {
        lines += 1;
        used = word.length;
      } else {
        used += add;
      }
    }
  }
  return lines;
}

export function reviewCardRows(body: string, reply?: string | null): number {
  let height = CARD_BASE_PX + wrappedLines(body, BODY_CHARS) * BODY_LINE_PX;
  if (reply) {
    height += REPLY_EXTRA_PX + wrappedLines(`Reply: ${reply}`, REPLY_CHARS) * REPLY_LINE_PX;
  }
  return Math.ceil((height + CARD_GAP_PX) / REVIEW_ROW_PX);
}
