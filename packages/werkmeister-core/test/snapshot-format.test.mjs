// SW-1224: a union-merged snapshot whose last array line both sides edited threw a bare
// SyntaxError, hiding the "rerun with UPDATE_SNAPSHOT=1" hint.

import assert from "node:assert/strict";
import { test } from "node:test";

import { assertRegenerated, NOT_REGENERATED } from "./snapshot-format.mjs";

const regenerated = (v) => JSON.stringify(v, null, 2) + "\n";
const hinted = (e) => e instanceof assert.AssertionError && e.message.startsWith(NOT_REGENERATED);

test("a union-mangled last array line fails with the regenerate hint, not a SyntaxError", () => {
  // What union keeps when both sides change `"b"`, the array's last (comma-less) line.
  const mangled = regenerated({ f: ["a", "b"] }).replace('    "b"\n', '    "b1"\n    "b2"\n');
  assert.throws(() => JSON.parse(mangled), SyntaxError);
  assert.throws(() => assertRegenerated(mangled), hinted);
});

test("a reformatted or duplicated-key snapshot still gets the hint; a regenerated one passes", () => {
  assert.throws(() => assertRegenerated(JSON.stringify({ f: 1 })), hinted);
  assert.throws(() => assertRegenerated('{\n  "f": 1,\n  "f": 1\n}\n'), hinted);
  assert.deepEqual(assertRegenerated(regenerated({ f: [1] })), { f: [1] });
});
