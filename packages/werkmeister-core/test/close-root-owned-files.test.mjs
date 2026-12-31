// SW-1559: a workspace's containers run as root, so on a Linux host what they write in the mounted worktree is
// root's. Close-out's delete hit EACCES partway, with .git already gone, so no rerun could finish it.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { collectingReporter, withReporter } from "../dist/reporter.js";
import { asRecordWorktree, pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();
Object.assign(process.env, {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
});

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const root = process.getuid() === 0;

/**
 * Remove a fixture workspace and return the error, the docker calls and what is left. *foreign*: its files belong
 * to another user than the process's (faked) uid. The fake docker runs the chown it is given for real, which
 * takes root: the tests' container has it.
 */
async function close({ foreign, runExit = 0 }) {
  const { removeWorkspace } = await import("../dist/sandbox.js");
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "close-root-owned-")));
  const ws = path.join(tmp, "ws", "stuck");
  const bin = path.join(tmp, "bin");
  const log = path.join(tmp, "docker.log");
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.mkdirSync(path.join(ws, "code", "app", ".turbo"), { recursive: true });
  fs.writeFileSync(path.join(ws, "code", "app", ".turbo", ".werkmeister-install-hash"), "h\n");
  fs.writeFileSync(path.join(ws, ".env"), "FEATURE=stuck\n");
  fs.writeFileSync(path.join(ws, "compose.yml"), "services:\n  app:\n    image: fixture-img\n");
  git(tmp, "init", "-q", "--bare", "record.git");
  git(ws, "init", "-q", "-b", "u/stuck");
  git(ws, "remote", "add", "origin", path.join(tmp, "record.git"));
  git(ws, "add", "compose.yml");
  git(ws, "commit", "-qm", "record");
  asRecordWorktree(ws, path.join(tmp, "repos"));
  fs.writeFileSync(
    path.join(bin, "docker"),
    [
      "#!/bin/sh",
      `echo "$*" >> '${log}'`,
      `[ "$1" = run ] || exit 0`,
      ...(runExit
        ? ["echo 'fake docker: no' >&2", `exit ${runExit}`]
        : ['while [ "$1" != fixture-img ]; do shift; done; shift', 'exec chown "$@"']),
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  // Not PATH: a child's PATH has /usr/bin first, so a host's real docker would win.
  const real = { docker: process.env.WERKMEISTER_DOCKER_BIN, getuid: process.getuid };
  process.env.WERKMEISTER_DOCKER_BIN = path.join(bin, "docker");
  if (foreign) process.getuid = () => real.getuid.call(process) + 4242;
  try {
    let error = null;
    await withSandboxHome(
      () =>
        withReporter(collectingReporter(), () =>
          removeWorkspace("stuck", { closedOut: true }),
        ).catch((e) => {
          error = e;
        }),
      {
        config: `paths:\n  workspaces_root: ${path.join(tmp, "ws")}\n  repos_root: ${path.join(tmp, "repos")}\n`,
      },
    );
    return {
      ws,
      error,
      docker: fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [],
      left: fs.existsSync(ws) ? fs.readdirSync(ws).sort() : null,
    };
  } finally {
    if (real.docker === undefined) delete process.env.WERKMEISTER_DOCKER_BIN;
    else process.env.WERKMEISTER_DOCKER_BIN = real.docker;
    process.getuid = real.getuid;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const skip = root ? false : "a real chown needs root";
test("files a container wrote as another user are chowned from a container, then the folder goes", {
  skip,
}, async () => {
  const r = await close({ foreign: true });
  assert.equal(r.error, null, String(r.error));
  const down = r.docker.findIndex((l) => / down /.test(l));
  const run = r.docker.findIndex((l) => l.startsWith("run "));
  assert.ok(down >= 0 && run > down, `chown after the teardown:\n${r.docker.join("\n")}`);
  // The workspace folder and nothing else, no network, no pull.
  assert.deepEqual(r.docker[run].match(/(?:-v|--volume|--mount) \S+/g), [`-v ${r.ws}:${r.ws}`]);
  assert.match(r.docker[run], /--network none/);
  assert.match(r.docker[run], /--pull never/);
  assert.match(r.docker[run], /fixture-img -Rh 4242:/);
  assert.equal(r.left, null, "the folder is gone");
});

test("a chown that fails stops before anything is deleted, so a rerun can finish", async () => {
  const r = await close({ foreign: true, runExit: 1 });
  assert.match(String(r.error), /NOT deleted/);
  assert.match(String(r.error), /fake docker: no/);
  assert.match(String(r.error), new RegExp(`sudo chown -Rh \\S+ ${r.ws}`));
  assert.deepEqual(r.left, [".env", ".git", ".werkmeister", "code", "compose.yml"]);
});

test("a workspace whose files are all the user's starts no container", async () => {
  const r = await close({ foreign: false });
  assert.equal(r.error, null, String(r.error));
  assert.deepEqual(
    r.docker.filter((l) => l.startsWith("run ")),
    [],
  );
  assert.equal(r.left, null);
});
