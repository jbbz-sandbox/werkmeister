// SW-1649: the base row's hand-rebase steps said nothing of generated files, so a union-merged one, which git
// never names as a conflict, was committed with main's lines and the branch's stale ones both in it.

import assert from "node:assert/strict";
import { test } from "node:test";

import { gatePrs, wakeMessage } from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const NEVER = /Never hand-merge a generated file: take main's copy and regenerate it\./g;
const UNION =
  /merge=union\S* .*never named as a conflict.*check every `linguist-generated` file in `git -C \S+ diff --cached --stat`/;

test("the base row's hand-rebase steps cover generated files, a union-merged one too (SW-1649)", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      const out = (await gatePrs(fx.workspace)).lines.join("\n");
      assert.match(out, /✗ base: [\s\S]+Finish by hand from the workspace root/);
      assert.equal(out.match(NEVER)?.length, 1, out);
      assert.match(out, UNION);
    },
    { gate: true, behind: true, change: "x.txt" }, // both sides change x.txt
  );
});

test("the pr watch conflict message prints the generated-file instruction exactly once (SW-1649)", () => {
  const event = {
    kind: "conflict",
    base: "main",
    moved: "",
    dir: "/w/app",
    branch: "b",
    head: "a",
  };
  const m = wakeMessage("https://github.com/o/app/pull/1", [event]);
  assert.equal(m.match(NEVER)?.length, 1, m);
  assert.match(m, UNION);
});
