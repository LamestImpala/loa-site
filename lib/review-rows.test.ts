import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewCardRows, wrappedLines } from "./review-rows.ts";

test("wrappedLines wraps on words and keeps line breaks", () => {
  assert.equal(wrappedLines("Grading was spot on. Shipping was prompt.", 47), 1);
  assert.equal(wrappedLines("Grading was spot on. Shipping was prompt. Thank you!", 47), 2);
  // A blank line between paragraphs still takes a line.
  assert.equal(wrappedLines("Perfecto!!! Packaged and shipped with care!\n\nAppreciate it", 47), 3);
  // A word longer than the line gets a line of its own.
  assert.equal(wrappedLines(`a ${"x".repeat(60)} b`, 47), 3);
});

test("reviewCardRows matches the cards measured at full desktop width", () => {
  // Spans the masonry measured on /reviews at 1440px, Dec 2026.
  assert.equal(reviewCardRows("Grading was spot on. Shipping was prompt. Thank you!"), 42);
  assert.equal(reviewCardRows("Perfecto!!! Packaged and shipped with care!\n\nAppreciate it"), 48);
  assert.equal(
    reviewCardRows(
      "By far the best online seller I've come across! Communication was great, grading was honest and spot on, and the packing/shipping was an A+. Bookmarked at the top of my list!"
    ),
    54
  );
});

test("a reply adds its own lines", () => {
  const body = "Grading was spot on. Shipping was prompt. Thank you!";
  assert.ok(reviewCardRows(body, "Thanks so much, enjoy the record!") > reviewCardRows(body));
});
