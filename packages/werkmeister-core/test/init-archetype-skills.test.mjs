// SW-1428: init projects the present archetypes' `skills:` in either strategy, and a re-init
// without them removes the bundle.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const ARCHETYPES =
  "archetypes:\n  node-web:\n    test: npm test\n" +
  "  react-19:\n    test: npm test\n    skills: [vercel-react-best-practices]\n";
const SKILL = path.join(".claude", "skills", "vercel-react-best-practices", "SKILL.md");

async function init(tmp, strategy, archetype) {
  const ws = path.join(tmp, "features", "demo-ws");
  fs.mkdirSync(path.join(ws, "demo-repo", ".git"), { recursive: true });
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.writeFileSync(
    path.join(ws, ".werkmeister", "workspace.yml"),
    `task: t\nwork_type: feature\nfeature: demo\nrepos: demo-repo\nservices: web\ncontext_strategy: ${strategy}\n`,
  );
  await withSandboxHome(
    () => withReporter(collectingReporter(), () => initWorkspace({}, ws, { build: false })),
    {
      services:
        `services:\n  web:\n    repo: demo-repo\n    type: web\n    port_offset: 1\n    command: node web.js\n` +
        `    archetype: ${archetype}\nrepos:\n  demo-repo:\n    services: [web]\n${ARCHETYPES}`,
      config: `paths:\n  repos_root: ${path.join(tmp, "repos")}\n  workspaces_root: ${path.dirname(ws)}\n`,
    },
  );
  return ws;
}

for (const strategy of ["icm", "jit"]) {
  test(`${strategy}: a react-19 service gets the archetype's skill; on node-web it is removed`, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "init-archetype-skills-"));
    try {
      const ws = await init(tmp, strategy, "react-19");
      const skill = path.join(ws, SKILL);
      assert.ok(skill.startsWith(tmp + path.sep));
      assert.match(fs.readFileSync(skill, "utf8"), /^name: vercel-react-best-practices$/m);

      await init(tmp, strategy, "node-web");
      assert.equal(fs.existsSync(path.dirname(skill)), false);
      assert.ok(fs.existsSync(path.join(ws, ".werkmeister", "workspace.yml")));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}
