// SW-1555: the record clone is named after overrides.workspace_repo. An older machine's
// `sandbox-workspace` clone stays in use, and no folder is ever moved, repointed or overwritten.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import * as setup from "../dist/machine_setup.js";
import { rebuildMetrics } from "../dist/metrics_rebuild.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { createWorkspace } from "../dist/sandbox.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const SLUG = "acme/werkmeister-workspace";
const OLD = "sandbox-workspace";
const NAMED = "werkmeister-workspace";
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });

/** A bare origin per slug under *root*, each ending in owner/repo.git as a GitHub URL does. */
function seedOrigin(root, slug) {
  const bare = path.join(root, "github.com", `${slug}.git`);
  fs.mkdirSync(bare, { recursive: true });
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  const seed = fs.mkdtempSync(path.join(root, "seed-"));
  git(seed, "init", "-q", "-b", "main");
  git(
    seed,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "i",
  );
  git(seed, "push", "-q", bare, "main");
  return bare;
}

/** gh sees every repo; a GitHub URL is served by the local origin of the same slug. */
const localRunner = (root) => (cmd) => {
  if (cmd[0] === "gh") return cmd[1] === "api" ? [0, "octocat"] : [0, "{}"];
  if (cmd[0] !== "git") return [127, `${cmd[0]}: command not found`];
  const args = cmd
    .slice(1)
    .map((a) => a.replace(/^https:\/\/github\.com\//, `${path.join(root, "github.com")}/`));
  const r = spawnSync("git", args, { encoding: "utf8" });
  return [r.status ?? 1, r.stdout + r.stderr];
};

/** A machine: a temp HOME whose config names *workspaceRepo*, and *clones* ({ folder: slug }) on disk. */
async function machine({ clones = {}, workspaceRepo = SLUG }, fn) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "record-clone-")));
  const repos = path.join(root, "repos");
  try {
    fs.mkdirSync(repos);
    for (const slug of new Set([SLUG, "acme/app", "acme/other", ...Object.values(clones)]))
      seedOrigin(root, slug);
    const clone = (folder, slug) =>
      git(
        root,
        "clone",
        "-q",
        path.join(root, "github.com", `${slug}.git`),
        path.join(repos, folder),
      );
    clone("demo-repo", "acme/app");
    for (const [folder, slug] of Object.entries(clones)) clone(folder, slug);
    await withSandboxHome(
      () => {
        const runner = localRunner(root);
        const recordSteps = async (checkOnly) =>
          (
            await withReporter(collectingReporter(), () =>
              setup.runSetup({ checkOnly, reposRoot: repos, runner, hostnames: [], pathDirs: {} }),
            )
          ).filter((s) => s.label.startsWith("repo ") && s.label !== "repo demo-services");
        const create = (feature) =>
          withReporter(collectingReporter(), () =>
            createWorkspace(
              { feature, services: "backend", work_type: "feature" },
              { open: false, cwd: root, distill: false, build: false },
            ),
          );
        return fn({ root, repos, runner, recordSteps, create, ws: path.join(root, "ws") });
      },
      {
        config:
          `paths:\n  repos_root: ${repos}\n  workspaces_root: ${path.join(root, "ws")}\n` +
          (workspaceRepo ? `overrides:\n  workspace_repo: ${workspaceRepo}\n` : ""),
      },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** The main checkout a workspace root is a worktree of. */
const checkoutOf = (workspace) =>
  path.dirname(git(workspace, "rev-parse", "--path-format=absolute", "--git-common-dir").trim());

/** Everything that would change if a folder were fetched, repointed or written to. */
const fingerprint = (dir) => [
  fs.readdirSync(dir).sort(),
  git(dir, "remote", "-v"),
  git(dir, "for-each-ref"),
  git(dir, "status", "--porcelain"),
  fs.existsSync(path.join(dir, ".git", "FETCH_HEAD")),
];

test("a new machine clones to <repos_root>/<name>, and every reader uses that folder", () =>
  machine({}, async ({ root, repos, runner, recordSteps, create, ws }) => {
    const named = path.join(repos, NAMED);
    const [step] = await recordSteps(false);
    assert.equal(step.ok, true, step.detail);
    assert.equal(step.label, `repo ${NAMED}`);
    assert.ok(named.startsWith(root + path.sep));
    assert.ok(fs.existsSync(path.join(named, ".git")));
    assert.ok(!fs.existsSync(path.join(repos, OLD)));

    assert.deepEqual(setup.workspaceRepoProblems(repos, SLUG, runner), []);
    await create("fresh");
    assert.equal(checkoutOf(path.join(ws, "fresh")), named);
    // Its origin is a local path, so a rebuild that finished read this clone and not github.com.
    await withReporter(collectingReporter(), () => rebuildMetrics());
  }));

test("a missing clone is reported at the new path", () =>
  machine({}, async ({ repos, runner }) => {
    const [problem] = setup.workspaceRepoProblems(repos, SLUG, runner);
    assert.ok(
      problem.includes(`git clone https://github.com/${SLUG}.git ${path.join(repos, NAMED)}`),
    );
  }));

test("an existing sandbox-workspace clone stays in use, and its open worktree keeps working", () =>
  machine({ clones: { [OLD]: SLUG } }, async ({ repos, runner, recordSteps, create, ws }) => {
    const old = path.join(repos, OLD);
    const open = path.join(ws, "open");
    git(old, "worktree", "add", "-q", "-b", "me/open", open);
    const [step] = await recordSteps(false);
    assert.equal(step.ok, true, step.detail);
    assert.deepEqual(setup.workspaceRepoProblems(repos, SLUG, runner), []);
    await create("next");
    assert.equal(checkoutOf(path.join(ws, "next")), old);
    assert.equal(git(open, "status", "--porcelain"), "");
    assert.ok(!fs.existsSync(path.join(repos, NAMED)));
  }));

test("both folders, the old one matching: it is used, with a warning, and the other is untouched", () =>
  machine(
    { clones: { [OLD]: SLUG, [NAMED]: "acme/other" } },
    async ({ repos, runner, recordSteps, create, ws }) => {
      const named = path.join(repos, NAMED);
      const before = fingerprint(named);
      const steps = await recordSteps(false);
      assert.deepEqual(
        steps.map((s) => [s.ok, s.optional ?? false]),
        [
          [true, false],
          [false, true],
        ],
      );
      assert.ok(steps[1].detail.includes(named), steps[1].detail);
      assert.deepEqual(setup.workspaceRepoProblems(repos, SLUG, runner), []);
      await create("next");
      assert.equal(checkoutOf(path.join(ws, "next")), path.join(repos, OLD));
      assert.deepEqual(fingerprint(named), before);
    },
  ));

test("<name> with another origin and no match: a clear error, and nothing is changed", () =>
  machine({ clones: { [NAMED]: "acme/other" } }, async (m) => {
    const { repos, runner, recordSteps, create, ws } = m;
    const named = path.join(repos, NAMED);
    const before = fingerprint(named);
    const [problem] = setup.workspaceRepoProblems(repos, SLUG, runner);
    // Moving a clone breaks the workspaces that are worktrees of it: repointing is named first.
    assert.match(problem, /acme\/other[\s\S]*worktree list[\s\S]*set-url[\s\S]*move that folder/);
    // Reading the other repo would find no usage and empty the metrics cache.
    await assert.rejects(rebuildMetrics(), /acme\/other[\s\S]*acme\/werkmeister-workspace/);
    const [step] = await recordSteps(false);
    assert.deepEqual([step.ok, step.optional ?? false], [false, false]);
    for (const part of [named, "acme/other", SLUG, "remote set-url origin"])
      assert.ok(step.detail.includes(part), `${part} in: ${step.detail}`);
    assert.doesNotMatch(step.detail, /and accept/);
    await assert.rejects(create("next"), /acme\/other[\s\S]*acme\/werkmeister-workspace/);
    assert.ok(!fs.existsSync(path.join(ws, "next")));
    assert.deepEqual(fingerprint(named), before);
  }));

test("sandbox-workspace as a symlink to <name>: one working clone, no warning", () =>
  machine({ clones: { [NAMED]: SLUG } }, async ({ repos, recordSteps, create, ws }) => {
    fs.symlinkSync(NAMED, path.join(repos, OLD));
    const steps = await recordSteps(false);
    assert.deepEqual(
      steps.map((s) => s.ok),
      [true],
    );
    await create("next");
    assert.equal(checkoutOf(path.join(ws, "next")), path.join(repos, NAMED));
    assert.ok(fs.lstatSync(path.join(repos, OLD)).isSymbolicLink());
  }));

test("no repo configured: an old clone names it, else the login's werkmeister-workspace", async () => {
  await machine(
    { clones: { [OLD]: "acme/other" }, workspaceRepo: "" },
    async ({ repos, runner, recordSteps }) => {
      assert.equal(setup.recordRepoSlug(repos, runner), "acme/other");
      const [step] = await recordSteps(false);
      assert.equal(step.ok, true, step.detail);
    },
  );
  await machine({ workspaceRepo: "" }, async ({ repos, runner }) => {
    assert.equal(setup.recordRepoSlug(repos, runner), `octocat/${NAMED}`);
  });
});
