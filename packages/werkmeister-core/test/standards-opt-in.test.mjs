// SW-937: a repo chooses its standards on its fragment's `repo:` block. No key
// keeps the default (`universal:`) set, `standards` replaces it, and
// `standards_remove` drops a name whatever asked for it.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { collectingReporter, withReporter } from "../dist/reporter.js";
import { repoStandardsProblems, resolveStandards } from "../dist/standards.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const MODULES = {
  comments: { universal: 1 },
  engineering: { universal: 2 },
  testing: {},
  config: { task_signatures: ["config"] },
  smart: { repo: "a" },
};
const ARCHETYPES = { tool: { standards: ["engineering", "testing"] } };
const SERVICES = {
  "a-cli": { repo: "a", archetype: "tool" },
  "b-cli": { repo: "b", archetype: "tool" },
};

/** Resolve a workspace over *repos* (name → its `repos.<name>` entry). */
const resolve = (repos, { wc = {}, services = [], modules = MODULES } = {}) =>
  resolveStandards(Object.keys(repos), SERVICES, repos, wc, modules, services, ARCHETYPES);
const active = (...args) => resolve(...args).active;

test("a repo with neither key keeps the default set, its archetypes and its own modules", () => {
  assert.deepEqual(active({ b: {} }), ["comments", "engineering", "smart"]);
  assert.deepEqual(active({ a: { services: ["a-cli"] } }), [
    "comments",
    "engineering",
    "smart",
    "testing",
  ]);
  const { smart: _, ...global } = MODULES;
  assert.deepEqual(active({ b: {} }, { modules: global }), ["comments", "engineering"]);
});

test("standards replaces the default set, [] included, and archetypes still add theirs", () => {
  const { smart: _, ...modules } = MODULES;
  assert.deepEqual(active({ b: { standards: [] } }, { modules }), []);
  assert.deepEqual(active({ b: { standards: ["testing"] } }, { modules }), ["testing"]);
  assert.deepEqual(active({ b: { standards: [], services: ["b-cli"] } }, { modules }), [
    "engineering",
    "testing",
  ]);
});

test("standards_remove drops a name whether a default, an archetype or the repo itself brought it", () => {
  assert.deepEqual(active({ a: { standards_remove: ["comments"] } }), ["engineering", "smart"]);
  assert.deepEqual(
    active({ a: { standards_remove: ["engineering", "smart"], services: ["a-cli"] } }),
    ["comments", "testing"],
  );
});

test("task text adds a standard only for a repo that has not set standards", () => {
  const { smart: _, ...modules } = MODULES;
  const wc = { task: "edit the config" };
  assert.deepEqual(active({ b: {} }, { wc, modules }), ["comments", "engineering", "config"]);
  assert.deepEqual(active({ b: { standards_remove: ["config"] } }, { wc, modules }), [
    "comments",
    "engineering",
  ]);
  assert.deepEqual(active({ b: { standards: [] } }, { wc, modules }), []);
});

test("the workspace has the last word: add beats a repo's opt-out, remove beats everything", () => {
  const repos = { a: { standards_remove: ["comments"] } };
  const added = resolve(repos, { wc: { standards_override: { add: ["comments"] } } });
  assert.deepEqual(added.active, ["comments", "engineering", "smart"]);
  assert.deepEqual(added.exceptRepos, {});
  const wc = { standards_override: { add: ["comments"], remove: ["comments", "engineering"] } };
  assert.deepEqual(active(repos, { wc }), ["smart"]);
});

test("one repo's opt-out leaves the other repo's standards, and is named", () => {
  const removed = resolve({ a: { standards_remove: ["comments"] }, b: {} });
  assert.deepEqual(removed.active, ["comments", "engineering", "smart"]);
  assert.deepEqual(removed.exceptRepos, { comments: ["a"] });
  // b never asked for a's `smart`, which is not an opt-out.
  const replaced = resolve({ a: {}, b: { standards: ["engineering"] } });
  assert.deepEqual(replaced.exceptRepos, { comments: ["b"] });
  const both = resolve({
    a: { standards_remove: ["comments"] },
    b: { standards_remove: ["comments"] },
  });
  assert.deepEqual(both.active, ["engineering", "smart"]);
  assert.deepEqual(both.exceptRepos, {});
});

test("a selected service counts for its own repo only", () => {
  const repos = { a: { standards: [], standards_remove: ["testing"] }, b: { standards: [] } };
  assert.deepEqual(active(repos, { services: ["a-cli"] }), ["engineering", "smart"]);
  assert.deepEqual(active(repos, { services: ["b-cli"] }), ["engineering", "smart", "testing"]);
  // A selected service of a repo that is not checked out still brings its archetype's.
  assert.deepEqual(active({ a: { standards: [] } }, { services: ["b-cli"] }), [
    "engineering",
    "smart",
    "testing",
  ]);
});

test("an unknown name in either key is a problem; a repo may name its own module, not another's", () => {
  const { smart, ...global } = MODULES;
  const own = { a: { smart } };
  assert.deepEqual(
    repoStandardsProblems(
      { a: { standards: ["comments", "smart"], standards_remove: ["testing"] }, b: {} },
      global,
      own,
    ),
    [],
  );
  const errors = repoStandardsProblems(
    { a: { standards_remove: ["coments"] }, b: { standards: ["smart"] } },
    global,
    own,
  );
  assert.equal(errors.length, 2);
  assert.match(errors[0], /repo 'a' lists unknown standard 'coments' under `standards_remove:`/);
  assert.match(errors[1], /repo 'b' lists unknown standard 'smart' under `standards:`/);
});

/** `workspace init` (jit) over one repo whose branch fragment holds *repoBlock*, plus *others* with no fragment. */
async function initJit(repoBlock, fn, others = []) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opt-in-"));
  const std = path.join(tmp, "standards");
  fs.mkdirSync(std);
  for (const [i, domain] of ["comments", "engineering"].entries())
    fs.writeFileSync(
      path.join(std, `${domain}.md`),
      `---\ndomain: ${domain}\nuniversal: ${i + 1}\nsummary: ${domain}\napplies_to: ["**/*"]\n---\n\n# ${domain}\n`,
    );
  const ws = path.join(tmp, "ws");
  const repo = path.join(ws, "code", "app");
  fs.mkdirSync(path.join(repo, ".werkmeister"), { recursive: true });
  fs.mkdirSync(path.join(ws, ".werkmeister"));
  fs.writeFileSync(
    path.join(ws, ".werkmeister", "workspace.yml"),
    "context_strategy: jit\ntask: t\nwork_type: feature\n",
  );
  for (const name of ["app", ...others])
    execFileSync("git", ["init", "-q", path.join(ws, "code", name)]);
  fs.writeFileSync(
    path.join(repo, ".werkmeister", "services.yaml"),
    `services:\n  app:\n    path: .\n${repoBlock}`,
  );
  try {
    await withSandboxHome(
      async () => {
        await withReporter(collectingReporter(), () => initWorkspace({}, ws));
        const read = (rel) => fs.readFileSync(path.join(ws, rel), "utf8");
        const skills = fs
          .readdirSync(path.join(ws, ".claude", "skills"))
          .filter((n) => n.endsWith("-standard"));
        await fn({ read, skills });
      },
      {
        config: `paths:\n  repos_root: ${path.join(tmp, "repos")}\noverrides:\n  standards_dir: ${std}\n`,
      },
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test("jit init over a repo with standards: [] has an empty table and manifest and no standard skill", async () => {
  await initJit("repo:\n  standards: []\n", ({ read, skills }) => {
    assert.deepEqual(skills, []);
    assert.match(read("AGENTS.md"), /\| Standard \| Skill \| Loads on \|\n\|[-|]+\|\n\n/);
    assert.match(read("AGENTS.md"), /universal base \(`w9r-ponytail`\) \+/);
    const manifest = JSON.parse(read(".werkmeister/standards.json"));
    assert.deepEqual(manifest.universal, []);
    assert.deepEqual(manifest.domains, {});
  });
});

test("jit init over a repo that removes comments keeps engineering", async () => {
  await initJit("repo:\n  standards_remove: [comments]\n", ({ read, skills }) => {
    assert.deepEqual(skills, ["w9r-engineering-standard"]);
    assert.doesNotMatch(read("AGENTS.md"), /w9r-comments-standard/);
  });
});

test("jit init over two repos keeps the standard one of them removed, and its row names that repo", async () => {
  await initJit(
    "repo:\n  standards_remove: [comments]\n",
    ({ read, skills }) => {
      assert.deepEqual(skills.sort(), ["w9r-comments-standard", "w9r-engineering-standard"]);
      assert.match(read("AGENTS.md"), /\| comments \|.*, except in `app` \|/);
      assert.doesNotMatch(read("AGENTS.md"), /\| engineering \|.*except in/);
    },
    ["lib"],
  );
});
