// SW-1641: the first stage's contract says in a line of its own that ~/.werkmeister is off limits, and what to use.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const RULE =
  /^Never read the person's real `~\/\.werkmeister`.*repo's own `\.werkmeister\/services\.yaml`.*`werkmeister project list`.*`werkmeister machine config` \(.*`--show` included\).*ask the person\.$/m;

for (const [workType, first] of [
  ["feature", "01_research"],
  ["bugfix", "01_reproduce"],
])
  test(`${workType}: ${first} alone carries the home-read rule`, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-home-"));
    try {
      await withSandboxHome(
        () =>
          withReporter(collectingReporter(), async () =>
            strategyById("icm").init({
              workspaceRoot: root,
              workspaceName: "demo",
              repos: [["repo", "me/demo"]],
              task: "t",
              meta: { FEATURE: "demo", SERVICES: "api" },
              inputs: { work_type: workType, starting_prompt: "p", autonomous: "false" },
              configOverride: null,
            }),
          ),
        { config: `overrides:\n  standards_dir: ${path.join(root, "standards")}\n` },
      );
      for (const d of fs.readdirSync(path.join(root, "stages"))) {
        const c = fs.readFileSync(path.join(root, "stages", d, "CONTEXT.md"), "utf8");
        if (d === first) assert.match(c, RULE, d);
        else assert.doesNotMatch(c, RULE, d);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
