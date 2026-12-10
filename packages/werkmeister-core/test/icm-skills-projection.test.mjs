// SW-1457: icm contracts name the vendored w9r-ponytail skills, so icm init projects them,
// skills check names them when they are gone, and skills sync puts them back.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const icm = strategyById("icm");
const ICM_SKILLS = ["w9r-ponytail", "w9r-ponytail-review"];

/** An icm workspace whose standards dir is empty, or holds one module when *withModule*. */
async function withIcmWorkspace(fn, { withModule = false } = {}) {
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-skills-std-"));
  if (withModule) {
    fs.mkdirSync(path.join(std, "comments"));
    fs.writeFileSync(
      path.join(std, "comments", "STANDARD.md"),
      '---\ndomain: comments\nuniversal: 1\napplies_to:\n  - "**/*"\nsummary: why\n---\n\n# Comments\n',
    );
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-skills-ws-"));
  fs.mkdirSync(path.join(root, "demo-repo", ".git"), { recursive: true });
  fs.mkdirSync(path.join(root, ".werkmeister"));
  const inputs = { context_strategy: "icm", work_type: "bugfix" };
  fs.writeFileSync(
    path.join(root, ".werkmeister", "workspace.yml"),
    "context_strategy: icm\nwork_type: bugfix\n",
  );
  const ctx = {
    workspaceRoot: root,
    workspaceName: path.basename(root),
    repos: [["demo-repo", "me/demo"]],
    task: "t",
    meta: {},
    inputs,
    hasServiceMap: false,
    configOverride: null,
  };
  try {
    return await withSandboxHome(
      () => withReporter(collectingReporter(), async () => fn(root, ctx)),
      { config: `overrides:\n  standards_dir: ${std}\n` },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
}

const skillsDir = (root) => path.join(root, ".claude", "skills");

function assertProjected(root) {
  assert.ok(root.startsWith(os.tmpdir()), "the workspace is under the test's temp dir");
  for (const name of ICM_SKILLS)
    for (const file of ["SKILL.md", "LICENSE"])
      assert.ok(fs.existsSync(path.join(skillsDir(root), name, file)), `${name}/${file}`);
}

test("icm init projects the vendored ponytail skills when the standards dir has no modules", async () => {
  await withIcmWorkspace(async (root, ctx) => {
    icm.init(ctx);
    assertProjected(root);
  });
});

test("icm init projects them with standards modules present, and only the skills icm names", async () => {
  await withIcmWorkspace(
    async (root, ctx) => {
      icm.init(ctx);
      assertProjected(root);
      // jit's phase skills route to .werkmeister/notes/, which an icm run does not use.
      assert.deepEqual(fs.readdirSync(skillsDir(root)).sort(), ICM_SKILLS);
    },
    { withModule: true },
  );
});

test("skills check names missing icm skills; skills sync restores them", async () => {
  await withIcmWorkspace(async (root, ctx) => {
    icm.init(ctx);
    assert.deepEqual(icm.check(root), []);
    fs.rmSync(skillsDir(root), { recursive: true, force: true });
    const drift = icm.check(root);
    // icm drift entries are paths from the workspace root, like its contracts'.
    assert.deepEqual(
      drift.sort(),
      ICM_SKILLS.flatMap((n) => [
        `.claude/skills/${n}/LICENSE`,
        `.claude/skills/${n}/SKILL.md`,
      ]).sort(),
    );
    icm.sync(root);
    assertProjected(root);
    assert.deepEqual(icm.check(root), []);
  });
});

test("a skill whose source has no SKILL.md is named by check, not skipped", async () => {
  const cli = fs.mkdtempSync(path.join(os.tmpdir(), "icm-skills-cli-"));
  const prev = process.env.WERKMEISTER_ROOT;
  fs.mkdirSync(path.join(cli, "infra", "skills", "w9r-ponytail"), { recursive: true });
  fs.writeFileSync(path.join(cli, "infra", "skills", "w9r-ponytail", "SKILL.md"), "x\n");
  process.env.WERKMEISTER_ROOT = cli;
  try {
    await withIcmWorkspace(async (root, ctx) => {
      icm.init(ctx);
      assert.deepEqual(icm.check(root), [
        `missing skill source: ${path.join(cli, "infra", "skills", "w9r-ponytail-review", "SKILL.md")}`,
      ]);
    });
  } finally {
    process.env.WERKMEISTER_ROOT = prev;
    fs.rmSync(cli, { recursive: true, force: true });
  }
});
