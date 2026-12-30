// SW-1673: a stage's check named BRIEF.md, which the same contract says not to load.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { ICM_TEMPLATES } from "../dist/strategies/icm_templates.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

/** The files a contract's do-not-load line excludes; its parentheses name what to read instead. */
const excluded = (text) => {
  const line = /^Do NOT load: (.*)$/m.exec(text)[1].replace(/\([^)]*\)/g, "");
  return [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
};

for (const workType of Object.keys(ICM_TEMPLATES))
  for (const autonomous of ["true", "false"])
    test(`${workType}, autonomous ${autonomous}: no check names a file its stage must not load`, async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-check-loads-"));
      const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-check-loads-standards-"));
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
                inputs: { work_type: workType, starting_prompt: "p", autonomous },
                configOverride: null,
              }),
            ),
          { config: `overrides:\n  standards_dir: ${std}\n` },
        );
        const heading = autonomous === "true" ? "## Self-check" : "## Human check";
        for (const dir of fs.readdirSync(path.join(root, "stages"))) {
          const text = fs.readFileSync(path.join(root, "stages", dir, "CONTEXT.md"), "utf8");
          const check = text.split(`\n${heading}\n`)[1];
          assert.ok(check, `${dir} has ${heading}`);
          for (const name of excluded(text)) assert.ok(!check.includes(name), `${dir}: ${name}`);
        }
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
        fs.rmSync(std, { recursive: true, force: true });
      }
    });
