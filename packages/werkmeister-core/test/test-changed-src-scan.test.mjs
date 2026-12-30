// SW-1639: tests that scan the src folders have no import edge from a changed file, so test-changed.mjs adds them.
import assert from "node:assert/strict";
import * as path from "node:path";
import { test } from "node:test";
import { selectTests } from "../test-changed.mjs";

const pkgDir = path.resolve(import.meta.dirname, "..");
const pick = (...changed) => selectTests({ changed, pkg: "packages/werkmeister-core", pkgDir });
const ENV_SCANS = [
  "test/fixture-env.test.mjs",
  "test/temp-home-path-overrides.test.mjs",
  "test/exported-path-overrides.test.mjs",
];

test("a core src change picks every test that scans src", () => {
  const file = "packages/werkmeister-core/src/harness/cursor/sessions.ts";
  const { mode, files, why } = pick(file);
  assert.equal(mode, "some");
  for (const t of [...ENV_SCANS, "test/state-home.test.mjs", "test/sdk-examples.test.mjs"])
    assert.ok(files.includes(t), `${t} not picked`);
  assert.equal(why[ENV_SCANS[0]], file);
});

test("a CLI src change picks the tests that scan apps/cli/src, and no other scan", () => {
  const { mode, files } = pick("apps/cli/src/commands/standards.ts");
  assert.equal(mode, "some");
  for (const t of [...ENV_SCANS, "test/state-home.test.mjs", "test/create-entry-guard.test.mjs"])
    assert.ok(files.includes(t), `${t} not picked`);
  assert.ok(!files.includes("test/sdk-examples.test.mjs"));
});

// Joined, so no path stands whole in this file's text, which would pick this test.
const unnamed = (dir, ext) => [dir, `unnamed.${ext}`].join("/");

test("a file no scan reads adds none", () => {
  for (const f of [unnamed("apps/cli/src/lib/__tests__", "test.ts"), unnamed("docs", "md")])
    assert.equal(pick(f).mode, "none", f);
});

test("a core src file only a scan reaches still runs the full suite", () => {
  const f = unnamed("packages/werkmeister-core/src", "ts");
  assert.deepEqual(pick(f), { mode: "full", reason: "src/unnamed.ts reached no test" });
});
