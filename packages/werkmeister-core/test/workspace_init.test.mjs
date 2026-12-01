// `workspace.ts` and `init_workspace.ts` ended their fatal paths on
// `error(msg); process.exit(1)`. A library cannot exit, so those became
// `fail()`: emit the same `[err]` line, then throw. Two things have to hold or
// the CLI's output changes — the line still goes out exactly once, and the
// throw is the silent kind the argv adapters turn into exit 1 without
// reprinting (note 086 row 5).

import "./force-color.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { dotDir } from "../dist/config.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { createWorkspace } from "../dist/sandbox.js";
import { provisionWorkspace, WorkspaceInitError } from "../dist/workspace_init.js";
import {
  dockerAvailable,
  pinWerkmeisterRoot,
  useDockerEngine,
  withSandboxHome,
} from "./fixtures.mjs";

pinWerkmeisterRoot();
useDockerEngine();

/** Run `fn`, returning its rejection and everything it printed. */
async function abort(fn) {
  const collector = collectingReporter();
  const err = await withReporter(collector, () =>
    fn().then(
      () => null,
      (e) => e,
    ),
  );
  return { err, text: collector.text() };
}

test("a missing feature aborts before touching the filesystem", async () => {
  const { err, text } = await abort(() => provisionWorkspace({}));
  assert.ok(err instanceof WorkspaceInitError, `got ${err}`);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: asserts the raw ANSI colour code
  assert.match(text, /^\x1b\[31m\[err\] {2}A feature name is required/);
  // Exactly one line: the adapters exit on this without printing it again.
  assert.equal(text.trimEnd().split("\n").length, 1);
  assert.match(err.message, /^A feature name is required/);
});

test("a feature that is not a slug aborts with the name it rejected", async () => {
  const { err, text } = await abort(() => provisionWorkspace({ feature: "Not A Slug" }));
  assert.ok(err instanceof WorkspaceInitError, `got ${err}`);
  assert.match(text, /Workspace name 'not a slug' is not a valid slug/);
  assert.equal(text.trimEnd().split("\n").length, 1);
});

test("an unknown context_strategy aborts before the workspace dir is created", async () => {
  const { err, text } = await abort(() =>
    provisionWorkspace({ feature: "demo", context_strategy: "bogus" }),
  );
  assert.equal(err.code, "UNKNOWN_CONTEXT_STRATEGY");
  assert.match(err.message, /'bogus'.*icm, jit/);
  // Rejected before touching the filesystem — nothing to print.
  assert.equal(text, "");
});

test("a non-interactive create with no strategy writes context_strategy: icm (#190)", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "create-default-"));
  const repos = path.join(tmp, "repos");
  // demo-repo needs an origin: worktrees branch from origin's default branch.
  const seed = path.join(tmp, "seed");
  fs.mkdirSync(seed);
  execFileSync("git", ["-C", seed, "init", "-q", "-b", "main"]);
  execFileSync("git", [
    "-C",
    seed,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  ]);
  execFileSync("git", ["clone", "-q", seed, path.join(repos, "demo-repo")]);
  // The record repo too (SW-1309); its origin slug, <tmp>/seed, is the configured workspace_repo.
  execFileSync("git", ["clone", "-q", seed, path.join(repos, "sandbox-workspace")]);
  const prevRoot = process.env.WERKMEISTER_ROOT;
  process.env.WERKMEISTER_ROOT = path.resolve(import.meta.dirname, "..", "..", "..", "apps", "cli");
  try {
    await withSandboxHome(
      async () => {
        const { workspacePath } = await createWorkspace(
          { feature: "demo", services: "backend", work_type: "feature" },
          { open: false, cwd: tmp, distill: false, build: false },
        );
        const yml = fs.readFileSync(path.join(dotDir(workspacePath), "workspace.yml"), "utf8");
        assert.match(yml, /^context_strategy: icm$/m);
        // SW-577: no --model records the frontier model in workspace.yml and settings.json.
        assert.match(yml, /^model: opus$/m);
        const settings = path.join(workspacePath, ".claude", "settings.json");
        assert.equal(JSON.parse(fs.readFileSync(settings, "utf8")).model, "opus");
        assert.ok(fs.existsSync(path.join(workspacePath, "stages")), "ICM layout");
        // SW-124: the generated workspace ships its temp-HOME wrapper, executable.
        const wrapper = path.join(dotDir(workspacePath), "bin", "with-temp-home");
        assert.ok(fs.statSync(wrapper).mode & 0o100, "with-temp-home is executable");
        // SW-66: a container built here outlives the tmp dir and crash-loops on the real daemon.
        if (await dockerAvailable()) {
          const { docker } = await import("../dist/docker.js");
          const made = (await docker().listContainers({ all: true })).filter((c) =>
            c.Labels["com.docker.compose.project.working_dir"]?.includes(path.basename(tmp)),
          );
          assert.deepEqual(
            made.map((c) => c.Names[0]),
            [],
          );
        }
      },
      {
        config: `paths:\n  repos_root: ${repos}\n  workspaces_root: ${path.join(tmp, "ws")}\noverrides:\n  workspace_repo: ${path.basename(tmp)}/seed\n`,
      },
    );
  } finally {
    if (prevRoot === undefined) delete process.env.WERKMEISTER_ROOT;
    else process.env.WERKMEISTER_ROOT = prevRoot;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("create refuses a record worktree when sandbox-workspace's origin is not overrides.workspace_repo (SW-205)", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "create-origin-"));
  const repos = path.join(tmp, "repos");
  const git = (...args) => execFileSync("git", args);
  const seed = path.join(tmp, "seed");
  fs.mkdirSync(seed);
  git("-C", seed, "init", "-q", "-b", "main");
  git(
    "-C",
    seed,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  );
  git("clone", "-q", seed, path.join(repos, "demo-repo"));
  const record = path.join(repos, "sandbox-workspace");
  git("clone", "-q", seed, record);
  git(
    "-C",
    record,
    "remote",
    "set-url",
    "origin",
    "https://github.com/JayAndCory/sandbox-workspace.git",
  );
  const prevRoot = process.env.WERKMEISTER_ROOT;
  process.env.WERKMEISTER_ROOT = path.resolve(import.meta.dirname, "..", "..", "..", "apps", "cli");
  try {
    await withSandboxHome(
      async () => {
        const { err } = await abort(() =>
          createWorkspace(
            { feature: "demo", services: "backend", work_type: "feature" },
            { open: false, cwd: tmp, distill: false, build: false },
          ),
        );
        assert.ok(err, "create must fail");
        assert.match(err.message, /JayAndCory\/sandbox-workspace/);
        assert.match(err.message, /jbbz-sandbox\/sandbox-workspace/);
        assert.ok(!fs.existsSync(path.join(tmp, "ws", "demo")), "no workspace root made");
      },
      {
        config:
          `paths:\n  repos_root: ${repos}\n  workspaces_root: ${path.join(tmp, "ws")}\n` +
          "overrides:\n  workspace_repo: jbbz-sandbox/sandbox-workspace\n",
      },
    );
  } finally {
    if (prevRoot === undefined) delete process.env.WERKMEISTER_ROOT;
    else process.env.WERKMEISTER_ROOT = prevRoot;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("SW-577: a tier with no model for the harness fails create before the workspace dir exists", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "create-codex-"));
  try {
    await withSandboxHome(
      async () => {
        const { err } = await abort(() =>
          createWorkspace(
            { feature: "cx", services: "backend", harness: "codex" },
            { open: false, cwd: tmp, distill: false, build: false },
          ),
        );
        assert.match(String(err?.message), /set models\.codex\.frontier/);
        assert.ok(!fs.existsSync(path.join(tmp, "ws", "cx")));
      },
      { config: `paths:\n  repos_root: ${tmp}\n  workspaces_root: ${path.join(tmp, "ws")}\n` },
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// SW-927: each repo is checked before the workspace root exists, so a bad one leaves nothing behind.
for (const [label, setup, want] of [
  [
    "a repo with no origin remote",
    (git, dir) => {
      git("init", "-q", "-b", "main", dir);
      git(
        "-C",
        dir,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "init",
      );
    },
    /demo-repo.*has no `origin` remote.*git -C \S+demo-repo remote add origin <url>.*push -u origin main/s,
  ],
  [
    "a folder that is not a git repo",
    (_git, dir) => fs.mkdirSync(dir),
    /demo-repo.*is not a git repository/s,
  ],
  [
    "an origin with no default branch",
    (git, dir, tmp) => {
      const empty = path.join(tmp, "empty.git");
      git("init", "-q", "--bare", empty);
      git("init", "-q", "-b", "main", dir);
      git("-C", dir, "remote", "add", "origin", empty);
    },
    /Could not determine default branch for \S+demo-repo/,
  ],
]) {
  test(`SW-927: create refuses ${label} before the workspace root is created`, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "create-preflight-"));
    const repos = path.join(tmp, "repos");
    fs.mkdirSync(repos);
    setup(
      (...args) => execFileSync("git", args, { stdio: "pipe" }),
      path.join(repos, "demo-repo"),
      tmp,
    );
    try {
      await withSandboxHome(
        async () => {
          const { err } = await abort(() =>
            createWorkspace(
              { feature: "demo", services: "backend", work_type: "feature" },
              { open: false, cwd: tmp, distill: false, build: false },
            ),
          );
          assert.ok(err, "create must fail");
          assert.match(err.message, want);
          assert.ok(!fs.existsSync(path.join(tmp, "ws", "demo")), "no workspace root made");
        },
        { config: `paths:\n  repos_root: ${repos}\n  workspaces_root: ${path.join(tmp, "ws")}\n` },
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}
