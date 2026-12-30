// Each harness × arm's trial project is built from this repo's own skills, manifest and gate hook.
// Run: pnpm run build && node --test test/project.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const { buildProject, projectProblems, ENTRY_SKILLS_DIR, OPENCODE_CONFIG } = await import(
  "../dist/standards-delivery/project.js"
);
const { ARMS, ARM_SKILLS, HARNESSES, NOT_AVAILABLE, armsFor } = await import(
  "../dist/standards-delivery/arms.js"
);
const { generateSkills } = await import("werkmeister-core/skill_gen");
const { buildStandardsManifest, loadStandardsModules } = await import("werkmeister-core/standards");
const { buildPreToolUseGateEntry } = await import("werkmeister-core/hooks_gen");

const STANDARDS = fileURLToPath(new URL("fixtures/standards", import.meta.url));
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

function withProject(harness, arm, fn) {
  const proj = buildProject(harness, arm, 4, { standardsDir: STANDARDS });
  try {
    fn(proj);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
  }
}

/** Each skill the arm installs equals the generator's output (the entry skill: its file), byte for byte. */
function assertSkills(harness, arm, proj, bundles) {
  for (const name of ARM_SKILLS[arm]) {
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

/** Arms E–G and I: core's manifest for the active domains, and core's matcher running this build's gate. */
function assertGate(harness, arm, proj, modules) {
  const manifest = JSON.parse(read(path.join(proj, ".werkmeister", "standards.json")));
  if (arm === "I") {
    assert.equal(manifest.strategy, "icm");
    assert.deepEqual(manifest.universal, ["comments", "engineering"]);
    assert.deepEqual(
      Object.entries(manifest.domains).map(([d, m]) => [d, m.path]),
      ["service", "observability", "data", "comments", "engineering"].map((d) => [
        d,
        path.join(proj, "standards", d, "STANDARD.md"),
      ]),
    );
  } else
    assert.deepEqual(
      manifest,
      buildStandardsManifest(["service", "observability", "data"], modules),
    );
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
        if ("EFGI".includes(arm)) assertGate(harness, arm, proj, modules);
        if (arm === "A")
          assert.deepEqual(
            fs.readdirSync(proj).sort(),
            harness === "opencode" ? [".opencode", "pipelines", "src"] : ["pipelines", "src"],
          );
        if (harness === "opencode")
          assert.deepEqual(JSON.parse(read(path.join(proj, OPENCODE_CONFIG))).permissions, [
            { action: "shell", resource: "*", effect: "deny" },
            { action: "external_directory", resource: "*", effect: "deny" },
          ]);
        if ("HI".includes(arm)) assert.equal(read(path.join(proj, "CLAUDE.md")), "@AGENTS.md\n");
      });
    }
  });
}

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

test("an arm a harness can't express throws, naming why", () => {
  for (const harness of HARNESSES)
    for (const arm of ARMS.filter((a) => NOT_AVAILABLE[harness][a]))
      assert.throws(
        () => buildProject(harness, arm, 1, { standardsDir: STANDARDS }),
        new RegExp(`not available on ${harness}`),
      );
});
