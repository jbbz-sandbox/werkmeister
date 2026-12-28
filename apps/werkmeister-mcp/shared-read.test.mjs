// SW-1305: pollers share one read; a caller that names no age gets one that began after it asked.
import assert from "node:assert/strict";
import { test } from "node:test";
import { sharedRead } from "./dist/shared_read.js";

/** A shared read whose underlying reads the test ends one by one, on a fake clock. */
function setup(t) {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const reads = [];
  const get = sharedRead(
    () => new Promise((resolve, reject) => reads.push({ land: resolve, fail: reject })),
  );
  return { get, reads, later: (ms) => t.mock.timers.tick(ms) };
}

test("pollers join the read in flight, then share its result until it is too old", async (t) => {
  const { get, reads, later } = setup(t);
  const seven = Array.from({ length: 7 }, () => get(4000));
  assert.equal(reads.length, 1);
  reads[0].land("a");
  assert.deepEqual(await Promise.all(seven), Array(7).fill("a"));
  later(4000);
  assert.equal(await get(4000), "a");
  assert.equal(reads.length, 1);
  later(1);
  const next = get(4000);
  assert.equal(reads.length, 2);
  reads[1].land("b");
  assert.equal(await next, "b");
});

test("a caller with no age never gets a read that began before it asked", async (t) => {
  const { get, reads } = setup(t);
  const poll = get(4000);
  const press = get();
  assert.equal(reads.length, 2);
  reads[1].land("after the press");
  assert.equal(await press, "after the press");
  // The older read lands last; it must not come back to the pollers.
  reads[0].land("before the press");
  assert.equal(await poll, "before the press");
  assert.equal(await get(4000), "after the press");
  void get();
  assert.equal(reads.length, 3, "a kept result does not serve it either");
});

test("a failed read is not kept: whoever waited hears it, the next caller reads again", async (t) => {
  const { get, reads } = setup(t);
  const [a, b] = [get(4000), get(4000)];
  reads[0].fail(new Error("docker"));
  await assert.rejects(a, /docker/);
  await assert.rejects(b, /docker/);
  const next = get(4000);
  assert.equal(reads.length, 2);
  reads[1].land("ok");
  assert.equal(await next, "ok");
});
