// SW-1776: the local review missed a dependency being down, overlapping calls and a test that could not fail;
// the PR's reviewers found them after it opened.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const ASKS = [
  /for each changed path, say what the person sees when something it depends on is down, and whether that worked before the change/,
  /what happens when two calls overlap, and whether a request is lost/,
  /which state files it writes/,
  /for each new test, say whether it fails when the code it covers is taken out/,
  /After a second finding of the same kind, .*the whole kind, not only the reported case/,
];

for (const workType of ["feature", "bugfix", "incident", "refactor"])
  test(`${workType}: the one review step asks for failure states, overlaps, state files and tests that can fail`, async () => {
    await withSandboxHome(async (home) => {
      const root = fs.mkdtempSync(path.join(home, "ws-"));
      withReporter(collectingReporter(), () =>
        strategyById("icm").init({
          workspaceRoot: root,
          workspaceName: "demo",
          repos: [["repo", "me/demo"]],
          task: "t",
          meta: { FEATURE: "demo", SERVICES: "api" },
          inputs: { work_type: workType, starting_prompt: "p", autonomous: "false" },
          hasServiceMap: false,
          configOverride: null,
        }),
      );
      const steps = fs
        .readdirSync(path.join(root, "stages"))
        .flatMap((d) =>
          fs.readFileSync(path.join(root, "stages", d, "CONTEXT.md"), "utf8").split("\n"),
        )
        .filter((l) => /^\d+\. Review the diff: /.test(l));
      assert.equal(steps.length, 1, "no second review step");
      for (const ask of ASKS) assert.match(steps[0], ask);
    });
  });
