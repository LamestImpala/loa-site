// node --test lib/
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadPaged } from "./paged.ts";

const table = (n: number) => Array.from({ length: n }, (_, i) => i);

test("paged load reads past the 1,000-row answer and stops at the end or the cap", async () => {
  const cases = [
    { rows: 0, max: 5000, got: 0, calls: 1 },
    { rows: 999, max: 5000, got: 999, calls: 1 },
    { rows: 1970, max: 5000, got: 1970, calls: 2 },
    { rows: 2000, max: 5000, got: 2000, calls: 3 }, // the last page may be exactly full
    { rows: 9000, max: 2500, got: 2500, calls: 3 },
  ];
  for (const c of cases) {
    let calls = 0;
    const res = await loadPaged<number>(async (from, to) => {
      calls++;
      return { data: table(c.rows).slice(from, Math.min(to + 1, from + 1000)), error: null };
    }, c.max);
    assert.equal(res.error, null);
    assert.deepEqual(res.data, table(c.got), `${c.rows} rows`);
    assert.equal(calls, c.calls, `${c.rows} rows`);
  }
});

test("paged load: a failing page fails the load rather than answer with part of it", async () => {
  const res = await loadPaged<number>(
    async (from) =>
      from === 0
        ? { data: table(1000), error: null }
        : { data: null, error: { message: "timeout" } },
    5000
  );
  assert.deepEqual(res, { data: [], error: { message: "timeout" } });
});
