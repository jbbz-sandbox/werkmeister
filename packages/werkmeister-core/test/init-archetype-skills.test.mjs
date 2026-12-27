// SW-1428: init projects the present archetypes' `skills:` in either strategy, and a re-init
// without them removes the bundle. SW-1596: the same for a skill in the organization repo.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { archetypeSkillsSourceDir } from "../dist/workspace_skills.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const BUILT_IN = "vercel-react-best-practices";
const ARCHETYPES =
  "archetypes:\n  node-web:\n    test: npm test\n" +
  `  react-19:\n    test: npm test\n    skills: [${BUILT_IN}]\n` +
  "  org-web:\n    test: npm test\n    skills: [our-skill]\n";

/** Runs init, writes the skills *orgSkills* names into the organization repo first, returns what it printed. */
async function init(tmp, strategy, archetype, orgSkills = ["our-skill"]) {
  const ws = path.join(tmp, "features", "demo-ws");
  const standards = path.join(tmp, "standards");
  fs.mkdirSync(path.join(ws, "demo-repo", ".git"), { recursive: true });
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.writeFileSync(
    path.join(ws, ".werkmeister", "workspace.yml"),
    `task: t\nwork_type: feature\nfeature: demo\nrepos: demo-repo\nservices: web\ncontext_strategy: ${strategy}\n`,
  );
  for (const name of orgSkills) {
    const dir = path.join(standards, ".werkmeister", "skills", name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "SKILL.md"),
      `---\nname: ${name}\n---\nfrom the organization\n`,
    );
  }
  const reporter = collectingReporter();
  await withSandboxHome(
    () => withReporter(reporter, () => initWorkspace({}, ws, { build: false })),
    {
      services:
        `services:\n  web:\n    repo: demo-repo\n    type: web\n    port_offset: 1\n    command: node web.js\n` +
        `    archetype: ${archetype}\nrepos:\n  demo-repo:\n    services: [web]\n${ARCHETYPES}`,
      config:
        `paths:\n  repos_root: ${path.join(tmp, "repos")}\n  workspaces_root: ${path.dirname(ws)}\n` +
        `overrides:\n  standards_dir: ${standards}\n`,
    },
  );
  return { ws, standards, out: reporter.text() };
}

async function withTmp(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "init-archetype-skills-"));
  try {
    await fn(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const CASES = [
  ["react-19", BUILT_IN],
  ["org-web", "our-skill"],
];
for (const strategy of ["icm", "jit"]) {
  for (const [archetype, name] of CASES) {
    test(`${strategy}: a ${archetype} service gets ${name}; on node-web it is removed`, () =>
      withTmp(async (tmp) => {
        const { ws, out } = await init(tmp, strategy, archetype);
        const skill = path.join(ws, ".claude", "skills", name, "SKILL.md");
        assert.ok(skill.startsWith(tmp + path.sep));
        assert.match(fs.readFileSync(skill, "utf8"), new RegExp(`^name: ${name}$`, "m"));
        assert.doesNotMatch(out, /lists skill/);

        await init(tmp, strategy, "node-web");
        assert.equal(fs.existsSync(path.dirname(skill)), false);
        assert.ok(fs.existsSync(path.join(ws, ".werkmeister", "workspace.yml")));
      }));
  }
}

test("an organization skill with a built-in's name is an error naming both; init finishes without it", () =>
  withTmp(async (tmp) => {
    const { ws, standards, out } = await init(tmp, "icm", "react-19", ["our-skill", BUILT_IN]);
    const line = out.split("\n").find((l) => l.includes(`lists skill '${BUILT_IN}'`));
    assert.match(line, /\[err\]/);
    assert.ok(line.includes(path.join(archetypeSkillsSourceDir(), BUILT_IN)), line);
    assert.ok(line.includes(path.join(standards, ".werkmeister", "skills", BUILT_IN)), line);
    assert.equal(fs.existsSync(path.join(ws, ".claude", "skills", BUILT_IN)), false);
    // Written after the skills step, so init did not stop at the error.
    assert.ok(fs.existsSync(path.join(ws, ".werkmeister", "werkmeister-context.md")));
  }));
