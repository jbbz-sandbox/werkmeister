// SW-1079: `werkmeister workflow export` writes a workspace's stages as a workflow folder that loads back.
// Every write goes under withSandboxHome; run-tests.sh refuses a HOME holding the real ~/.werkmeister (SW-662).

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { sandboxHome } from "../dist/config.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import {
  ALLOWED_GRANTS,
  grantsFor,
  loadWorkflow,
  USER_GRANTS,
  WorkflowError,
} from "../dist/strategies/icm_external.js";
import { ICM_TEMPLATES } from "../dist/strategies/icm_templates.js";
import { exportWorkflow, strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const icm = strategyById("icm");

/** Init an icm workspace of *workType* under *home*, with one repo `demo-repo`; returns its root. */
function initWs(home, workType, autonomous) {
  const root = fs.mkdtempSync(path.join(home, "ws-"));
  fs.mkdirSync(path.join(root, "demo-repo", ".git"), { recursive: true });
  fs.mkdirSync(path.join(root, ".werkmeister"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".werkmeister", "workspace.yml"),
    `context_strategy: icm\nwork_type: ${workType}\nfeature: demo\nservices: api\nautonomous: "${autonomous}"\nstarting_prompt: p\nissue_id: SW-1\n`,
  );
  withReporter(collectingReporter(), () =>
    icm.init({
      workspaceRoot: root,
      workspaceName: path.basename(root),
      repos: [["demo-repo", "me/demo"]],
      task: "t",
      meta: { FEATURE: "demo", SERVICES: "api", ISSUE_ID: "SW-1" },
      inputs: { work_type: workType, starting_prompt: "p", autonomous: String(autonomous) },
      hasServiceMap: false,
      configOverride: null,
    }),
  );
  return root;
}

/** Every contract file init renders, the workspace's own name blanked so two workspaces compare. */
function rendered(root) {
  const stages = fs.readdirSync(path.join(root, "stages")).sort();
  const files = ["CONTEXT.md", "CLAUDE.md", ...stages.map((d) => `stages/${d}/CONTEXT.md`)];
  return Object.fromEntries(
    files.map((f) => [
      f,
      fs.readFileSync(path.join(root, f), "utf8").replaceAll(path.basename(root), "<ws>"),
    ]),
  );
}

for (const workType of Object.keys(ICM_TEMPLATES))
  for (const autonomous of [false, true])
    test(`${workType} (autonomous ${autonomous}) exports and loads back byte-identical`, async () => {
      await withSandboxHome(async (home) => {
        assert.equal(sandboxHome(), home);
        const a = initWs(home, workType, autonomous);
        // The person's own folder, where every built-in grant loads (USER_GRANTS).
        const out = path.join(sandboxHome(), "workflows", workType);
        const { stages, warnings } = exportWorkflow(a, out);
        assert.deepEqual(
          stages,
          ICM_TEMPLATES[workType].map((s) => s.name),
        );
        assert.equal(
          warnings.some((w) => w.startsWith("autonomous workspace")),
          autonomous,
        );
        const b = initWs(home, workType, autonomous);
        assert.ok(
          fs.existsSync(path.join(b, ".werkmeister", "workflow.lock")),
          "B rendered from the export",
        );
        assert.deepEqual(rendered(b), rendered(a));
      });
    });

test("the export strips what werkmeister adds and restores the variables", async () => {
  await withSandboxHome(async (home) => {
    const out = path.join(home, "export");
    exportWorkflow(initWs(home, "feature", false), out);
    const research = fs.readFileSync(path.join(out, "stages", "research.md"), "utf8");
    const spec = fs.readFileSync(path.join(out, "stages", "spec.md"), "utf8");
    assert.doesNotMatch(
      research,
      /## Pre-approved|^0\. |Ask anything you need|Reference \(every run\): `\.\.\/\.\.\/_shared\/standards/m,
    );
    assert.match(spec, /\{\{at:research\}\}\/output\/decisions\.md/);
    assert.doesNotMatch(spec, /\.\.\/01_research/);
    const yml = fs.readFileSync(path.join(out, "workflow.yaml"), "utf8");
    assert.match(yml, /^version: 1$/m);
    assert.match(yml, /grants:\n\s+- issue start\n\s+- issue view/);
    assert.match(yml, /gate: spec\.md/);
    assert.match(yml, /- name: implement\n(?:\s+(?!- name:).*\n)*?\s+standards: all\n/);
    // The worktree paths and reload line are this workspace's; the template carries the variables.
    for (const f of fs.readdirSync(path.join(out, "stages")))
      assert.doesNotMatch(
        fs.readFileSync(path.join(out, "stages", f), "utf8"),
        /demo-repo|docker restart demo-api/,
      );
  });
});

test("a jit workspace or a non-empty --to is refused and nothing is written", async () => {
  await withSandboxHome(async (home) => {
    const a = initWs(home, "feature", false);
    const full = path.join(home, "full");
    fs.mkdirSync(full);
    fs.writeFileSync(path.join(full, "keep.md"), "mine");
    assert.throws(() => exportWorkflow(a, full), WorkflowError);
    assert.deepEqual(fs.readdirSync(full), ["keep.md"]);

    const jit = fs.mkdtempSync(path.join(home, "jit-"));
    fs.mkdirSync(path.join(jit, ".werkmeister"));
    fs.writeFileSync(path.join(jit, ".werkmeister", "workspace.yml"), "context_strategy: jit\n");
    assert.throws(() => exportWorkflow(jit, path.join(home, "out")), /not an icm workspace/);
    assert.equal(fs.existsSync(path.join(home, "out")), false);
  });
});

test("a hand-edited contract the loader rejects fails the export and leaves no folder content", async () => {
  await withSandboxHome(async (home) => {
    const a = initWs(home, "feature", false);
    const ctx = path.join(a, "stages", "01_research", "CONTEXT.md");
    fs.appendFileSync(ctx, "\nSee {{nope}}.\n");
    const out = path.join(home, "export");
    assert.throws(() => exportWorkflow(a, out), /unknown variable \{\{nope\}\}/);
    assert.deepEqual(fs.existsSync(out) ? fs.readdirSync(out) : [], []);
  });
});

test("SW-1468: a table, a paragraph, a sub-list and a fence under a list item survive export and load", async () => {
  await withSandboxHome(async (home) => {
    const a = initWs(home, "feature", false);
    const ctx = path.join(a, "stages", "01_research", "CONTEXT.md");
    const under2 = "\n   - sub a\n   ```yaml\n- name: a\n1. not a step\n   ```";
    const text = fs
      .readFileSync(ctx, "utf8")
      .replace(/^(1\. .*)$/m, "$1\n\n| kind | proof |\n|---|---|\n| cli | a run |")
      .replace(/^(2\. .*)$/m, `$1${under2}`)
      .replace(/^(- .*)$/m, "$1\n  An indented continuation line.");
    fs.writeFileSync(ctx, text);
    const out = path.join(sandboxHome(), "workflows", "feature");
    exportWorkflow(a, out);
    const b = initWs(home, "feature", false);
    const got = fs.readFileSync(path.join(b, "stages", "01_research", "CONTEXT.md"), "utf8");
    assert.match(got, /^1\. .*\n\n\| kind \| proof \|\n\|---\|---\|\n\| cli \| a run \|\n2\. /m);
    assert.ok(got.includes(`${under2}\n3. `), "the sub-list and fence stay in step 2");
    assert.match(got, /^- .*\n {2}An indented continuation line\.\n/m);
  });
});

test("SW-1468: a line before a list section's first item is refused with its file and line", async () => {
  await withSandboxHome(async (home) => {
    const dir = path.join(home, "wf");
    fs.mkdirSync(path.join(dir, "stages"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "workflow.yaml"),
      "version: 1\nstages:\n  - name: one\n    job: j\n    writes: w\n    check: c\n",
    );
    const stage = (outputs) =>
      `Job.\n\n## Inputs\n- i\n\n## Do NOT load\nx\n\n## Process\n1. p\n\n## Outputs\n${outputs}\n\n## Human check\nh\n`;
    fs.writeFileSync(path.join(dir, "stages", "one.md"), stage("- o"));
    assert.deepEqual(loadWorkflow(dir, USER_GRANTS)[0].contract({}).outputs, ["o"]);
    fs.writeFileSync(path.join(dir, "stages", "one.md"), stage("None of these is optional.\n- o"));
    assert.throws(
      () => loadWorkflow(dir, USER_GRANTS),
      /stages\/one\.md: line 13: "None of these is optional\." comes before the first item/,
    );
  });
});

test("every built-in grant loads from the user folder, so a built-in exports and loads", () => {
  for (const [type, stages] of Object.entries(ICM_TEMPLATES))
    for (const s of stages)
      for (const g of s.grants ?? []) assert.ok(USER_GRANTS.includes(g), `${type}/${s.name}: ${g}`);
});

test("a repo workflow still may not grant workspace serve or pr autosquash; the export warns", async () => {
  await withSandboxHome(async (home) => {
    const a = initWs(home, "feature", false);
    const repoDir = path.join(a, "demo-repo", ".werkmeister", "workflows", "feature");
    const { warnings } = exportWorkflow(a, repoDir);
    assert.ok(warnings.some((w) => /workspace serve:\*.*~\/\.werkmeister\/workflows/.test(w)));
    assert.ok(!ALLOWED_GRANTS.includes("workspace serve:*"));
    assert.throws(() => loadWorkflow(repoDir), /grants workspace serve:\* not allowed/);
  });
});

test("a grant edited into a contract is dropped with a warning, not exported", async () => {
  await withSandboxHome(async (home) => {
    const a = initWs(home, "feature", false);
    const ctx = path.join(a, "stages", "01_research", "CONTEXT.md");
    const text = fs.readFileSync(ctx, "utf8");
    fs.writeFileSync(
      ctx,
      text.replace("## Pre-approved\n", "## Pre-approved\n- `werkmeister workspace serve …`\n"),
    );
    const out = path.join(sandboxHome(), "workflows", "feature");
    const { warnings } = exportWorkflow(a, out);
    assert.ok(warnings.some((w) => /dropped grants workspace serve:\*/.test(w)));
    // research keeps only its template's grants; implement's own workspace serve is untouched.
    const yml = fs.readFileSync(path.join(out, "workflow.yaml"), "utf8");
    const research = yml.slice(yml.indexOf("- name: research"), yml.indexOf("- name: spec"));
    assert.doesNotMatch(research, /workspace serve/);
    assert.match(yml, /- name: implement[\s\S]*workspace serve:\*/);
  });
});

test("grantsFor gives the user grants only inside ~/.werkmeister/workflows/<type>", async () => {
  await withSandboxHome(async () => {
    const root = path.join(sandboxHome(), "workflows");
    assert.equal(grantsFor(path.join(root, "feature")), USER_GRANTS);
    for (const dir of [
      root,
      `${root}-x/feature`,
      path.join(root, "..", "x"),
      "/tmp/workflows/feature",
    ])
      assert.equal(grantsFor(dir), ALLOWED_GRANTS, dir);
  });
});

test("SW-1122: a symlink from ~/.werkmeister/workflows into a repo gets a repo's grants", async () => {
  await withSandboxHome(async () => {
    const root = path.join(sandboxHome(), "workflows");
    const repo = path.join(sandboxHome(), "repo", ".werkmeister", "workflows");
    fs.mkdirSync(path.join(root, "feature"), { recursive: true });
    fs.mkdirSync(path.join(repo, "feature"), { recursive: true });
    assert.equal(grantsFor(path.join(root, "feature")), USER_GRANTS);
    fs.symlinkSync(path.join(repo, "feature"), path.join(root, "linked"));
    assert.equal(grantsFor(path.join(root, "linked")), ALLOWED_GRANTS, "linked type");
    // The whole folder linked into a repo: its types are the repo's too.
    fs.rmSync(root, { recursive: true });
    fs.symlinkSync(repo, root);
    assert.equal(grantsFor(path.join(root, "feature")), ALLOWED_GRANTS, "linked root");
  });
});

test("SW-1121: a non-autonomous export keeps the built-in self-checks, so it renders autonomously the same", async () => {
  await withSandboxHome(async (home) => {
    // The built-in's autonomous rendering, before the export replaces it.
    const builtIn = rendered(initWs(home, "feature", true));
    const out = path.join(sandboxHome(), "workflows", "feature");
    const { warnings } = exportWorkflow(initWs(home, "feature", false), out);
    assert.ok(!warnings.some((w) => /self-check/.test(w)), warnings);
    assert.match(fs.readFileSync(path.join(out, "stages", "propose.md"), "utf8"), /## Self-check/);
    assert.deepEqual(rendered(initWs(home, "feature", true)), builtIn);
  });
});

test("SW-1121: a non-autonomous export whose human check was edited warns, not recovers", async () => {
  await withSandboxHome(async (home) => {
    const a = initWs(home, "feature", false);
    const dir = fs.readdirSync(path.join(a, "stages")).find((d) => d.endsWith("_propose"));
    const ctx = path.join(a, "stages", dir, "CONTEXT.md");
    fs.writeFileSync(
      ctx,
      fs.readFileSync(ctx, "utf8").replace("## Human check\n", "## Human check\nMine.\n"),
    );
    const out = path.join(home, "export");
    const { warnings } = exportWorkflow(a, out);
    assert.ok(
      warnings.some((w) => /^self-check not recovered for propose:/.test(w)),
      warnings,
    );
    assert.doesNotMatch(
      fs.readFileSync(path.join(out, "stages", "propose.md"), "utf8"),
      /## Self-check/,
    );
  });
});

test("SW-1708: a custom self-check before the build exports without a sentence of ours", async () => {
  await withSandboxHome(async (home) => {
    const demo = path.join(sandboxHome(), "workflows", "demo");
    exportWorkflow(initWs(home, "feature", false), demo);
    const md = path.join(demo, "stages", "spec.md");
    const own = "## Self-check\nRead the spec once more.\n";
    const exported = fs.readFileSync(md, "utf8");
    assert.doesNotMatch(exported, /## Self-check/);
    fs.writeFileSync(md, `${exported.trimEnd()}\n\n${own}`);

    const ws = initWs(home, "demo", true);
    assert.match(
      fs.readFileSync(path.join(ws, "stages", "02_spec", "CONTEXT.md"), "utf8"),
      /Read the spec once more\. Then commit/,
      "the handover sentence was rendered after it",
    );
    const out = path.join(home, "export");
    exportWorkflow(ws, out);
    const spec = fs.readFileSync(path.join(out, "stages", "spec.md"), "utf8");
    assert.match(spec, /## Self-check\nRead the spec once more\.\n/);
    assert.doesNotMatch(spec, /start the next stage|in a new session/);
  });
});

test("SW-1121: a self-check recovered from an external workflow keeps its {{at:…}} variables", async () => {
  await withSandboxHome(async (home) => {
    // A user workflow `demo`: the feature export, its propose self-check pointing at research.
    const demo = path.join(sandboxHome(), "workflows", "demo");
    exportWorkflow(initWs(home, "feature", false), demo);
    const md = path.join(demo, "stages", "propose.md");
    fs.writeFileSync(
      md,
      fs
        .readFileSync(md, "utf8")
        .replace(
          "## Self-check\n",
          "## Self-check\nRe-read {{at:research}}/output/decisions.md.\n",
        ),
    );
    const out = path.join(home, "export");
    const { warnings } = exportWorkflow(initWs(home, "demo", false), out);
    assert.ok(!warnings.some((w) => /self-check/.test(w)), warnings);
    const propose = fs.readFileSync(path.join(out, "stages", "propose.md"), "utf8");
    assert.match(propose, /## Self-check\nRe-read \{\{at:research\}\}\/output\/decisions\.md\./);
    assert.doesNotMatch(propose, /undefined/);
  });
});
