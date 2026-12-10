// SW-1297: a grouped member verified with no code change shipped as an empty commit, which GitHub's
// Rebase and merge dropped. It ships no commit; the PR body lists it under "verified, no change".

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

async function contracts(extra) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-verified-"));
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-verified-standards-"));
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
            inputs: { work_type: "feature", starting_prompt: "p", autonomous: "false", ...extra },
            configOverride: null,
          }),
        ),
      { config: `overrides:\n  standards_dir: ${std}\n` },
    );
    const stages = fs.readdirSync(path.join(root, "stages"));
    const read = (re) =>
      fs.readFileSync(
        path.join(
          root,
          "stages",
          stages.find((s) => re.test(s)),
          "CONTEXT.md",
        ),
        "utf8",
      );
    return { spec: read(/_spec$/), propose: read(/_propose$/) };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
}

test("a grouped run's spec and propose say a verify-only member ships no commit", async () => {
  const { spec, propose } = await contracts({ group: "SW-2,SW-3" });
  for (const c of [spec, propose]) {
    assert.match(c, /verified with no code change ships no commit/);
    assert.match(c, /verified, no change/);
  }
});

test("an ungrouped run says nothing about verify-only members", async () => {
  const { spec, propose } = await contracts({});
  for (const c of [spec, propose]) assert.doesNotMatch(c, /verified, no change/);
});
