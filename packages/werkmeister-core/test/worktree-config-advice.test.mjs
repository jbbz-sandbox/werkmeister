// SW-1751: `pr hold`, `pr push` and `pr thread` refused on extensions.worktreeConfig without saying how to turn it off,
// behind an opening about something else, and nothing said so before a PR needed one of them.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { test } from "node:test";
import { holdPr } from "../dist/pr_hold.js";
import {
  autosquash,
  gatePrs,
  gateTests,
  openPrs,
  pushPrs,
  readPrFiles,
  rebasePrs,
  threadVerdict,
} from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const init = (fx) =>
  withReporter(collectingReporter(), () => initWorkspace({}, fx.workspace, { build: false }));

test("each refusal for extensions.worktreeConfig says how to turn it off, and what to check first (SW-1751)", () =>
  withFixtureWorkspace(
    async (fx) => {
      await init(fx);
      git(fx.repo, "commit", "-q", "--allow-empty", "-m", "SW-1 first");
      const open = await openPrs(fx.workspace, undefined, undefined, { wait: false });
      assert.equal(open.ok, true, open.lines.join("\n"));
      git(fx.repo, "config", "extensions.worktreeConfig", "true");
      const src = path.dirname(
        git(fx.repo, "rev-parse", "--path-format=absolute", "--git-common-dir"),
      );
      const refusals = {
        hold: await holdPr(fx.workspace, "app", { reason: "a race" }),
        push: await pushPrs(fx.workspace, "app"),
        thread: await threadVerdict(fx.workspace, "app", "PRRT_1", { declined: "no" }),
        autosquash: await autosquash(fx.workspace, "app"),
        rebase: await rebasePrs(fx.workspace, "app"),
      };
      for (const [name, r] of Object.entries(refusals)) {
        const out = r.lines.join("\n");
        assert.equal(r.ok, false, name);
        assert.match(out, /refused: .*sets extensions\.worktreeConfig/, name);
        assert.ok(out.includes(`git -C ${src} config --unset extensions.worktreeConfig`), out);
        assert.match(out, /no config\.worktree file is in use/, name);
        assert.doesNotMatch(out, /not one of this workspace's worktrees/, name);
      }
      assert.equal(readPrFiles(fx.workspace)[0].fm.fixing, undefined, "no hold recorded");
    },
    { gate: true, worktrees: true },
  ));

for (const testsOnly of [false, true])
  test(`pr gate${testsOnly ? " --tests" : ""} warns while extensions.worktreeConfig is on, and still passes (SW-1751)`, () =>
    withFixtureWorkspace(
      async (fx) => {
        await init(fx);
        const row = async () => {
          const r = await (testsOnly ? gateTests : gatePrs)(fx.workspace);
          assert.equal(r.ok, true, r.lines.join("\n"));
          return r.lines.filter((l) => l.includes("extensions.worktreeConfig")).join("\n");
        };
        assert.equal(await row(), "");
        git(fx.repo, "config", "extensions.worktreeConfig", "true");
        assert.match(
          await row(),
          /pr hold, pr push and pr thread refuse.*config --unset extensions\.worktreeConfig/,
        );
      },
      { gate: true, worktrees: true },
    ));
