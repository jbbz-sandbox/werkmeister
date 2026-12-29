import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./coverage-site.mjs", import.meta.url));

test("lays out each package's report, an index with the summed total, and the badge", (t) => {
  const root = mkdtempSync(join(tmpdir(), "cov-site-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pkg = (path, covered, total) => {
    const dir = join(root, "in", path, "coverage");
    mkdirSync(join(dir, "lcov-report"), { recursive: true });
    const m = { covered, total };
    writeFileSync(
      join(dir, "coverage-summary.json"),
      JSON.stringify({ total: { lines: m, branches: m, functions: m, statements: m } }),
    );
    writeFileSync(join(dir, "index.html"), path);
  };
  pkg("apps/cli", 10, 10);
  pkg("packages/core", 50, 90);
  const out = join(root, "dist", "coverage");
  const r = spawnSync(process.execPath, [SCRIPT, join(root, "in"), out], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(out, "packages/core/index.html"), "utf8"), "packages/core");
  assert.ok(!existsSync(join(out, "packages/core/lcov-report")));
  assert.match(readFileSync(join(out, "index.html"), "utf8"), /href="apps\/cli\/index.html"/);
  assert.deepEqual(JSON.parse(readFileSync(join(out, "badge.json"), "utf8")), {
    schemaVersion: 1,
    label: "coverage",
    message: "60%",
    color: "yellow",
  });
});

test("an artifact with no reports fails instead of publishing 100 %", (t) => {
  const root = mkdtempSync(join(tmpdir(), "cov-site-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const r = spawnSync(process.execPath, [SCRIPT, root, join(root, "out")], { encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no coverage reports/);
});
