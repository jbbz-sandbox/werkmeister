// SW-1455: the spec checks each literal value and condition its new text states against the code line that defines it.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const SENTENCE =
  "When the change adds or edits generated or user-facing text, cite beside that text in `spec.md` the code line (file and line) that defines each literal value it states (a cookie name, a flag, a path) and each condition it states. A value copied from the ticket is checked there too, not taken as given. Read each defining line in the source even when `inventory.md` summarises its file: the do-not-load rule above does not cover it. A value the change itself introduces has no line yet: name the file and symbol in `spec.md` that will define it, and cite that instead.";

test("feature 02_spec has a step that checks new text's literal values and conditions against the code", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-literal-"));
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-literal-standards-"));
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
            inputs: { work_type: "feature", starting_prompt: "p", autonomous: "false" },
            configOverride: null,
          }),
        ),
      { config: `overrides:\n  standards_dir: ${std}\n` },
    );
    const steps = fs
      .readFileSync(path.join(root, "stages", "02_spec", "CONTEXT.md"), "utf8")
      .split("\n")
      .filter((l) => /^\d+\. /.test(l));
    const at = steps.findIndex((l) => l.endsWith(SENTENCE));
    assert.ok(at > 0, steps.join("\n"));
    assert.match(steps[at - 1], /how does an existing user turn this on\?/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
});
