// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import { discCount } from "./disc-count.ts";
import type { DiscFormat } from "./disc-style.ts";

const f = (qty: string, ...descriptions: string[]): DiscFormat => ({ qty, text: "", descriptions });
const tracks = (positions: string) =>
  positions.split(" ").map((position) => ({ position, title: "x", duration: "" }));
const label = (formats: DiscFormat[] | null, positions = "") =>
  discCount(formats, positions ? tracks(positions) : null)?.label ?? null;

test("Discogs' qty gives the count", () => {
  assert.equal(label([f("1", "LP", "Album", "Reissue")]), "LP"); // Rumours
  assert.equal(label([f("2", "LP", "Album", "Reissue")]), "2×LP"); // Mer De Noms
  assert.equal(label([f("4", "LP", "Album")]), "4×LP"); // Pulse
  assert.equal(discCount([f("3", "LP")], null)?.count, 3);
});

test("a set listed one disc per entry adds up", () => {
  assert.equal(label([f("1", "LP", "Reissue"), f("1", "LP")]), "2×LP"); // From Zero
  assert.equal(label([f("1", "LP", "Stereo"), f("1", "LP", "Single Sided")]), "2×LP"); // Honora
  assert.equal(label([f("1", "LP", "Album"), f("1", '12"', "33 ⅓ RPM")]), "2×LP"); // Maggot Brain
  assert.equal(label([f("6", "LP"), f("1", "LP", "Single Sided", "Etched")]), "7×LP"); // Road Trips
  assert.equal(label([f("1", "LP", "Album"), f("2", "LP", "Compilation")]), "3×LP"); // Rory Gallagher
});

test("a bonus 7-inch is named apart from the LPs", () => {
  assert.equal(label([f("2", "LP", "Album"), f("1", '7"', "45 RPM", "Single")]), "2×LP + 7″"); // Brand New
  assert.equal(discCount([f("2", "LP"), f("1", '7"')], null)?.count, 3);
  assert.equal(label([f("2", '7"')]), "2×7″");
});

test("one disc that is an EP or a single says so", () => {
  assert.equal(label([f("1", '12"', "45 RPM", "EP", "Limited Edition")]), "12″ EP"); // The Last Of Us
  assert.equal(label([f("1", '12"', "45 RPM", "Record Store Day", "Single")]), "12″ single"); // Imminent
  assert.equal(label([f("1", '7"', "45 RPM", "Single")]), "7″ single");
  assert.equal(label([f("1", '10"')]), "10″");
  assert.equal(label([f("1", '12"', "33 ⅓ RPM")]), "LP");
});

test("Discogs wins over the side letters", () => {
  assert.equal(label([f("1", "LP")], "A1 B1 C1 D1"), "LP");
});

test("with no Discogs entry, two sides make a disc", () => {
  assert.equal(label(null, "A1 A2 B1 B2 C1 C2 D1 D2"), "2×LP"); // Free 6lack
  assert.equal(label([], "A1 B1"), "LP");
  assert.equal(label(null, "A1 B1 C1"), "2×LP"); // a single-sided third side still needs a disc
  assert.equal(label(null, "A1 B1 C1 D1 E1 F1"), "3×LP");
  assert.equal(label(null, "A B"), "LP");
});

test("nothing to go on gives no count", () => {
  assert.equal(label([], "1 2 3 4 5"), null); // Midnights
  assert.equal(label(null), null);
  assert.equal(discCount(undefined, undefined), null);
  assert.equal(label(null, "LP-A1 CD-1"), null);
});
