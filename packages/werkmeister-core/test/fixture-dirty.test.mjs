// SW-1391: `dirty` leaves the fixture's code worktree with uncommitted changes, whatever the seed commits.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { fixturePreset, seedFixture } from "../dist/fixture_workspace.js";

const FRAGMENT = "services:\n  lib: { path: packages/lib, type: library, test: 'echo new' }\n";

/** `git status --porcelain` in the code repo of a fixture seeded with *opts*, after `applyFragmentChange` if any. */
function status(opts) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fixture-dirty-")));
  try {
    const fx = seedFixture(root, fixturePreset(opts));
    fx.applyFragmentChange?.();
    return execFileSync("git", ["status", "--porcelain", "-uall"], {
      cwd: path.join(fx.workspace, "app"),
      encoding: "utf8",
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("a new file and one the branch committed both stay uncommitted", () => {
  const change = "packages/lib/index.js";
  assert.equal(status({ gate: true }), "");
  assert.equal(
    status({ gate: true, dirty: ["packages/lib/x.ts", change] }),
    ` M ${change}\n?? packages/lib/x.ts\n`,
  );
});

test("the fragment commit --stale-compose makes later leaves them out", () => {
  const change = "packages/lib/y.js";
  const opts = { gate: true, change, fragmentChange: FRAGMENT, staleCompose: true };
  assert.equal(status(opts), "");
  assert.equal(status({ ...opts, dirty: [change] }), ` M ${change}\n`);
});
