// SW-1438: person-run browser checks go through the routed https host with the X-Feature cookie;
// `localhost:<port>` skips Caddy, routing and TLS, so it is only a recorded deviation.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const MUST = [
  "The URL is the routed host, `https://<service>.<local domain>/` (name https: Caddy answers http with a redirect to it)",
  "with this workspace's `X-Feature=<feature>` cookie (the `feature:` in `workspace.yml`, not the folder name), set by the werkmeister `open-feature` tool called with an explicit `url:` or by the `/__werkmeister` selector on that host",
  "Use the container's published port, `localhost:<port>` from `werkmeister-context.md`, only as a deviation recorded in `exercise.md` with its reason.",
];

async function render(workType) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-manual-host-"));
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-manual-host-standards-"));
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
      { config: `overrides:\n  standards_dir: ${std}\n` },
    );
    const stages = fs.readdirSync(path.join(root, "stages")).sort();
    return Object.fromEntries(
      stages.map((d) => [d, fs.readFileSync(path.join(root, "stages", d, "CONTEXT.md"), "utf8")]),
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
}

test("every stage with person-run checks names the routed https host and the cookie", async () => {
  const stages = [
    ["feature", "03_implement"],
    ["bugfix", "03_exercise"],
    ["refactor", "02_implement"],
  ];
  for (const [wt, d] of stages) {
    const c = (await render(wt))[d];
    for (const s of MUST) assert.ok(c.includes(s), `${wt}/${d}: ${s}`);
    assert.ok(!c.includes("or the container's direct published port"), `${wt}/${d}: old option`);
  }
});
