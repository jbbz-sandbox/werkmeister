// SW-1444: a worktree of the standards tree holds docs, so its PR needs no `skip_tests`.
// Real git worktrees and bare origins; only gh and docker are fakes.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { gateTests, openPrs } from "../dist/pr_lifecycle.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const DOCS_ONLY = /✓ tests: docs only: std is a worktree of the standards tree, no tests to run/;
const UNMAPPED = /✗ tests: no service maps to /;

/** *fn* in a workspace whose `std` worktree, a repo no registry entry names, changes *change*. */
const withStandards = (change, standardsDir, fn) =>
  withFixtureWorkspace(
    async (fx) => {
      const dir = path.join(fx.root, "repos", standardsDir);
      fs.mkdirSync(dir, { recursive: true });
      const config = fs.readFileSync(fx.configFile, "utf8");
      fs.writeFileSync(
        fx.configFile,
        config.replace("overrides:\n", `overrides:\n  standards_dir: ${dir}\n`),
      );
      return await fn(fx);
    },
    { repos: [{ name: "std", change }], prFile: true, worktrees: true },
  );

test("pr gate --tests passes a standards worktree as docs-only (SW-1444)", async () => {
  await withStandards("rules/testing.md", "std", async (fx) => {
    const g = await gateTests(fx.workspace);
    const out = g.lines.join("\n");
    assert.equal(g.ok, true, out);
    assert.match(out, DOCS_ONLY);
  });
});

test("pr open opens a standards PR whose file has no skip_tests (SW-1444)", async () => {
  await withStandards("rules/testing.md", "std", async (fx) => {
    const open = await openPrs(fx.workspace, undefined, undefined, { wait: false });
    const out = open.lines.join("\n");
    assert.equal(open.ok, true, out);
    assert.match(out, DOCS_ONLY);
    assert.match(fs.readFileSync(fx.ghLog, "utf8"), /^pr create /m);
  });
});

test("another repo with no services still needs skip_tests (SW-1444)", async () => {
  await withStandards("rules/testing.md", "elsewhere", async (fx) => {
    const g = await gateTests(fx.workspace);
    assert.equal(g.ok, false);
    assert.match(g.lines.join("\n"), UNMAPPED);
  });
});

test("with standards in a subfolder, a file outside it still needs skip_tests (SW-1444)", async () => {
  await withStandards("standards/testing.md", path.join("std", "standards"), async (fx) => {
    const inside = await gateTests(fx.workspace);
    assert.equal(inside.ok, true, inside.lines.join("\n"));
    assert.match(inside.lines.join("\n"), DOCS_ONLY);
  });
  await withStandards("src/x.ts", path.join("std", "standards"), async (fx) => {
    const outside = await gateTests(fx.workspace);
    assert.equal(outside.ok, false);
    assert.match(outside.lines.join("\n"), UNMAPPED);
  });
});
