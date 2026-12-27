// SW-1152: CI fails a PR on the exit code of `coverage-summary.mjs --max-drop <n> --fail`.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./coverage-summary.mjs", import.meta.url));

/** Runs a copy of the script in a temp repo whose one package is at *now* % lines: it writes beside itself. */
async function dropCheck({ now, was, args }) {
  // The real path: the script compares its own with argv, and macOS's temp folder is a symlink.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cov-cli-")));
  try {
    const coverage = join(root, "packages", "core", "coverage");
    mkdirSync(coverage, { recursive: true });
    mkdirSync(join(root, "scripts"));
    copyFileSync(SCRIPT, join(root, "scripts", "coverage-summary.mjs"));
    writeFileSync(
      join(root, "packages", "core", "package.json"),
      JSON.stringify({ name: "core", version: "1.0.0" }),
    );
    const m = { covered: now, total: 100, pct: now };
    const total = { lines: m, branches: m, functions: m, statements: m };
    writeFileSync(join(coverage, "coverage-summary.json"), JSON.stringify({ total }));
    const base = join(root, "base.json");
    if (was !== undefined)
      writeFileSync(
        base,
        JSON.stringify({ commit: "0123456789", packages: { core: { lines: was } } }),
      );
    return await new Promise((resolve) =>
      execFile(
        process.execPath,
        [join(root, "scripts", "coverage-summary.mjs"), "--base", base, ...args],
        { env: { ...process.env, COVERAGE_COMMIT: "abc" } },
        (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }),
      ),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a drop over the limit exits 1 with --fail, and only warns without it", async () => {
  const drop = { now: 58, was: 60 };
  const [fails, warns] = await Promise.all([
    dropCheck({ ...drop, args: ["--max-drop", "1", "--fail"] }),
    dropCheck({ ...drop, args: ["--max-drop", "1"] }),
  ]);
  assert.equal(fails.code, 1, fails.stderr);
  assert.match(
    fails.stdout,
    /^::error title=Coverage drop::core lines 58 % \(was 60 %, -2 points/m,
  );
  assert.equal(warns.code, 0, warns.stderr);
  assert.match(warns.stdout, /^::warning title=Coverage drop::core /m);
});

test("a drop of exactly the limit passes, and the all-clear line counts its points", async () => {
  const [one, two] = await Promise.all([
    dropCheck({ now: 59, was: 60, args: ["--max-drop", "1", "--fail"] }),
    dropCheck({ now: 59, was: 60, args: ["--max-drop", "2", "--fail"] }),
  ]);
  assert.equal(one.code, 0, one.stderr);
  assert.match(one.stdout, /dropped more than 1 point against 01234567\./);
  assert.equal(two.code, 0, two.stderr);
  assert.match(two.stdout, /dropped more than 2 points against 01234567\./);
});

test("no baseline passes with --fail; a bad limit exits 2", async () => {
  const [none, bad] = await Promise.all([
    dropCheck({ now: 10, args: ["--max-drop", "1", "--fail"] }),
    dropCheck({ now: 59, was: 60, args: ["--max-drop", "x", "--fail"] }),
  ]);
  assert.equal(none.code, 0, none.stderr);
  assert.match(none.stdout, /No baseline/);
  assert.equal(bad.code, 2);
});
