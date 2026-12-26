// SW-1510: the fake gh answered neither `run list` nor the pulls comments API, so every fixture pr watch run printed
// "merge queue runs unread" and "inline review comments unread".

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { claimCallbacks, openPrs } from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

test("a fixture pr watch pass reads clean: the fake gh answers every call it makes (SW-1510)", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      const open = await openPrs(fx.workspace, undefined, undefined, { wait: false });
      assert.equal(open.ok, true, open.lines.join("\n"));
      const { lines } = await claimCallbacks(
        [fx.workspace],
        { desktop: false },
        undefined,
        path.join(fx.root, "watch.lock"),
      );
      assert.doesNotMatch(lines.join("\n"), /unhandled|unread/);
      // The pass reached both reads: a skipped one would read clean too.
      const log = path.join(path.dirname(fx.env.WERKMEISTER_GH_BIN), "calls");
      const calls = fs.readFileSync(log, "utf8");
      assert.match(calls, /^run list --repo o\/app --event merge_group /m);
      assert.match(calls, /^api repos\/o\/app\/pulls\/1\/comments --paginate$/m);
    },
    { gate: true, worktrees: true, session: true },
  );
});
