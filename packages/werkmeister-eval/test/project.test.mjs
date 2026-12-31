// Each harness × arm's trial project is built from this repo's own skills, manifest, ICM generator and gate hook.
// Run: pnpm run build && node --test test/project.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const { buildProject, projectProblems, ENTRY_SKILLS_DIR, OPENCODE_CONFIG } = await import(
  "../dist/standards-delivery/project.js"
);
const { ARMS, HARNESSES, NOT_AVAILABLE, armSkills, armsFor } = await import(
  "../dist/standards-delivery/arms.js"
);
const { caseFor, loadCases } = await import("../dist/standards-delivery/tasks.js");
const { generateSkills } = await import("werkmeister-core/skill_gen");
const { buildStandardsManifest, loadStandardsModules } = await import("werkmeister-core/standards");
const { buildPreToolUseGateEntry } = await import("werkmeister-core/hooks_gen");
const { strategyById } = await import("werkmeister-core/strategies");

const STANDARDS = fileURLToPath(new URL("fixtures/standards", import.meta.url));
const CLI_ROOT = fileURLToPath(new URL("../../../apps/cli", import.meta.url));
const CASES = loadCases(STANDARDS);
const ACTIVE = ["service", "observability", "data"];
const ICM_HARNESSES = ["claude", "codex", "grok"];
process.env.WERKMEISTER_ROOT_PINNED = "1"; // arm J sets WERKMEISTER_ROOT itself

const SKILLS_DIR = {
  claude: ".claude/skills",
  codex: ".agents/skills",
  grok: ".agents/skills",
  opencode: ".agents/skills",
};
const HOOK_FILE = {
  claude: ".claude/settings.json",
  codex: ".codex/hooks.json",
  grok: ".cursor/hooks.json",
};
const read = (p) => fs.readFileSync(p, "utf8");
const build = (harness, arm, active = ACTIVE) =>
  buildProject(harness, arm, caseFor(CASES, 4, "conflict"), "conflict", {
    standardsDir: STANDARDS,
    active,
  });

function withProject(harness, arm, fn) {
  const proj = build(harness, arm);
  try {
    fn(proj);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
  }
}

/** Each skill the arm installs equals the generator's output (the entry skill: its file), byte for byte. */
function assertSkills(harness, arm, proj, bundles) {
  for (const name of armSkills(arm, ACTIVE)) {
    const want =
      name === "w9r-implement"
        ? { "SKILL.md": read(path.join(ENTRY_SKILLS_DIR, name, "SKILL.md")) }
        : bundles[name];
    for (const [rel, text] of Object.entries(want))
      assert.equal(
        read(path.join(proj, SKILLS_DIR[harness], name, rel)),
        text,
        `${harness} ${arm} ${name}/${rel}`,
      );
  }
}

/** Core's matcher, running this build's gate. */
function assertHook(harness, arm, proj) {
  const hooks = JSON.parse(read(path.join(proj, HOOK_FILE[harness])));
  const [entry] = hooks.hooks.PreToolUse;
  assert.equal(entry.matcher, buildPreToolUseGateEntry(harness === "codex").matcher);
  assert.match(
    entry.hooks[0].command,
    arm === "G" ? /^node ".*\/dist\/gate-g\.mjs"$/ : /^node ".*\/dist\/gate\.mjs"$/,
  );
  if (harness === "grok") assert.equal(hooks.version, 1);
}

for (const harness of HARNESSES) {
  test(`${harness}: every available arm's project matches its definition`, () => {
    const modules = loadStandardsModules(STANDARDS);
    const bundles = generateSkills(STANDARDS, modules);
    for (const arm of armsFor(harness)) {
      withProject(harness, arm, (proj) => {
        assert.deepEqual(projectProblems(harness, arm, proj), [], `${harness} ${arm}`);
        assertSkills(harness, arm, proj, bundles);
        if ("EFG".includes(arm)) {
          assertHook(harness, arm, proj);
          assert.deepEqual(
            JSON.parse(read(path.join(proj, ".werkmeister", "standards.json"))),
            buildStandardsManifest(ACTIVE, modules),
          );
        }
        if (arm === "A")
          assert.deepEqual(
            fs.readdirSync(proj, { recursive: true }).sort(),
            [
              ...(harness === "opencode" ? [".opencode", ".opencode/opencode.json"] : []),
              "src",
              "src/categories.controller.ts",
            ],
            "the case's own seed files and nothing else",
          );
        if (harness === "opencode")
          assert.deepEqual(JSON.parse(read(path.join(proj, OPENCODE_CONFIG))).permissions, [
            { action: "shell", resource: "*", effect: "deny" },
            { action: "external_directory", resource: "*", effect: "deny" },
          ]);
      });
    }
  });
}

/** The stage contracts `strategy.init` writes for the same workspace, called here without the suite. */
function generatedContracts(harness, task) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "w9r-sd-want-")));
  const vars = {
    WERKMEISTER_CONFIG_FILE: path.join(root, "home", "config.yaml"),
    WERKMEISTER_ROOT: CLI_ROOT,
  };
  const before = Object.keys(vars).map((k) => [k, process.env[k]]);
  const proj = path.join(root, "proj");
  try {
    fs.mkdirSync(path.join(root, "home"));
    fs.mkdirSync(path.join(proj, ".werkmeister"), { recursive: true });
    fs.writeFileSync(path.join(root, "home", "services.yaml"), "services: {}\n");
    fs.writeFileSync(
      vars.WERKMEISTER_CONFIG_FILE,
      `overrides:\n  standards_dir: ${STANDARDS}\n  services_yaml: ${root}/home/services.yaml\n`,
    );
    fs.writeFileSync(
      path.join(proj, ".werkmeister", "workspace.yml"),
      `feature: trial\ncontext_strategy: icm\nwork_type: feature\nharness: ${harness === "grok" ? "cursor" : harness}\n` +
        "standards_override:\n  add: [service, observability, data, comments, engineering]\n",
    );
    Object.assign(process.env, vars);
    strategyById("icm").init({
      workspaceRoot: proj,
      workspaceName: "trial",
      repos: [],
      task,
      meta: { FEATURE: "trial" },
      inputs: { work_type: "feature", starting_prompt: task },
      configOverride: null,
    });
    return contracts(proj);
  } finally {
    for (const [k, v] of before) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const contracts = (proj) =>
  Object.fromEntries(
    fs
      .readdirSync(path.join(proj, "stages"))
      .map((s) => [s, read(path.join(proj, "stages", s, "CONTEXT.md"))]),
  );

test("arm J's stage contracts are the generator's, byte for byte", () => {
  for (const harness of ICM_HARNESSES)
    withProject(harness, "J", (proj) => {
      const got = contracts(proj);
      assert.ok(got["03_implement"].length > 5000, "the generated contract, not a stand-in");
      assert.deepEqual(
        got,
        generatedContracts(harness, caseFor(CASES, 4, "conflict").task.conflict),
      );
    });
});

test("arm J's project holds no eval folder, no generated permissions, and this build's gate and skills", () => {
  for (const harness of ICM_HARNESSES)
    withProject(harness, "J", (proj) => {
      assert.deepEqual(projectProblems(harness, "J", proj), [], harness);
      const files = fs.readdirSync(proj, { recursive: true });
      assert.ok(files.includes("standards/service/STANDARD.md"));
      assert.deepEqual(
        files.filter((f) => f.split(path.sep).includes("eval")),
        [],
      );
      assertHook(harness, "J", proj);
      assert.deepEqual(
        fs.readdirSync(path.join(proj, path.dirname(HOOK_FILE[harness]))).sort(),
        harness === "claude" ? ["settings.json", "skills"] : ["hooks.json"],
        "no MCP server or permissions beside the hook",
      );
      assert.deepEqual(
        Object.keys(JSON.parse(read(path.join(proj, HOOK_FILE[harness])))).sort(),
        harness === "grok" ? ["hooks", "version"] : ["hooks"],
      );
      for (const file of [".mcp.json", ".werkmeister/claude-permissions.json"])
        assert.ok(!files.includes(file), file);
      assert.equal(
        read(path.join(proj, SKILLS_DIR[harness], "w9r-ponytail", "SKILL.md")),
        read(path.join(ENTRY_SKILLS_DIR, "w9r-ponytail", "SKILL.md")),
      );
      const manifest = JSON.parse(read(path.join(proj, ".werkmeister", "standards.json")));
      assert.equal(manifest.strategy, "icm");
      assert.equal(
        manifest.domains.service.path,
        path.join(proj, "standards", "service", "STANDARD.md"),
      );
      assert.match(
        read(path.join(proj, "_shared", "standards.md")),
        /standards tree: `standards\/` at the workspace root\.$/m,
      );
      assert.match(
        read(path.join(proj, "stages", "02_spec", "output", "spec.md")),
        /^status: decided\n/,
      );
    });
});

test("building arm J restores the environment and removes its config, also when it fails", () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "w9r-sd-tmp-")));
  // unset, so a value an earlier test leaked can't pass for the restored one
  for (const k of ["WERKMEISTER_CONFIG_FILE", "WERKMEISTER_ROOT"]) delete process.env[k];
  const before = { ...process.env };
  process.env.TMPDIR = tmp;
  try {
    const proj = build("claude", "J");
    assert.deepEqual(fs.readdirSync(tmp), [path.basename(proj)]);
    assert.deepEqual({ ...process.env, TMPDIR: before.TMPDIR }, { TMPDIR: undefined, ...before });
    fs.rmSync(proj, { recursive: true });
    // core refuses an unpinned root under node --test, which fails the generator partway
    delete process.env.WERKMEISTER_ROOT_PINNED;
    assert.throws(() => build("claude", "J"), /sandboxRoot\(\) reached in a test/);
    assert.deepEqual(fs.readdirSync(tmp), []);
    for (const k of ["WERKMEISTER_CONFIG_FILE", "WERKMEISTER_ROOT"])
      assert.equal(process.env[k], before[k], k);
  } finally {
    process.env.WERKMEISTER_ROOT_PINNED = "1";
    if (before.TMPDIR === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before.TMPDIR;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("arm C is a path-scoped rule per active domain", () => {
  withProject("claude", "C", (proj) => {
    const rule = read(path.join(proj, ".claude", "rules", "service.md"));
    assert.match(rule, /^---\npaths:\n {2}- "\*\*\/\*\.controller\.ts"\n/);
    assert.ok(!rule.includes("name: w9r-service-standard"), "the skill's frontmatter is cut");
  });
  withProject("grok", "C", (proj) => {
    assert.match(
      read(path.join(proj, ".cursor", "rules", "data.mdc")),
      /^---\nglobs: \*\*\/pipelines\/\*\*,\*\*\/\*\.py\nalwaysApply: false\n---\n/,
    );
  });
});

test("arm J's copy of the tree holds a flat standard too", () => {
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "w9r-sd-flat-"));
  try {
    fs.cpSync(STANDARDS, tree, { recursive: true });
    const flat = "---\ndomain: flat\nsummary: Flat.\napplies_to:\n  - '**/*.flat'\n---\n\n# Flat\n";
    fs.writeFileSync(path.join(tree, "flat.md"), flat);
    const task = caseFor(CASES, 4, "conflict");
    const opts = { standardsDir: tree, active: ACTIVE };
    const proj = buildProject("claude", "J", task, "conflict", opts);
    try {
      assert.equal(read(path.join(proj, "standards", "flat.md")), flat);
    } finally {
      fs.rmSync(proj, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tree, { recursive: true, force: true });
  }
});

test("an arm a harness can't express throws, naming why, and so does a retired one", () => {
  for (const harness of HARNESSES)
    for (const arm of [...ARMS, "J"].filter((a) => NOT_AVAILABLE[harness][a] && a !== "I"))
      assert.throws(() => build(harness, arm), new RegExp(`not available on ${harness}`));
  for (const arm of ["H", "I"]) assert.throws(() => build("claude", arm), /no longer runs/);
});
