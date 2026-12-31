// SW-1571: a repo's containers run as root, so on a Linux host what they write in its worktree is root's.
// `workspace init` dropping the repo ran `git worktree remove --force`, which stopped there with "Permission
// denied" and still unregistered the worktree, so no rerun could finish it.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { readLastStop } from "../dist/agent_state.js";
import { FIXTURE_RECORD_BRANCH } from "../dist/fixture_workspace.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const GIT = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const UID = 4242;
const root = process.getuid() === 0;
const skip = root ? false : "a real chown needs root";

const git = (cwd, ...args) => execFileSync(GIT, args, { cwd, encoding: "utf8" }).trim();

function script(file, lines) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, ["#!/bin/sh", ...lines, ""].join("\n"), { mode: 0o755 });
}

/**
 * Give *fn* a workspace with code/<repo> for each of *repos*. *foreign*: init runs as (faked) user 4242, so every
 * file there is another user's until a container chowns it, and git can't delete it, as the kernel would have it.
 * *running*: a container that mounts part of code/b and writes there again unless it is stopped first.
 * *ps*, *inspect*: what that docker command runs instead.
 */
const withRepos = (repos, { foreign = true, running = false, ps, inspect } = {}, fn) =>
  withFixtureWorkspace(
    async (fx) => {
      const dir = (r) => path.join(fx.workspace, "code", r);
      const log = path.join(fx.root, "docker-calls");
      const chownFails = path.join(fx.root, "chown-fails");
      const yml = path.join(fx.workspace, ".werkmeister", "workspace.yml");
      const seeded = fs.readFileSync(yml, "utf8");
      fs.writeFileSync(
        path.join(fx.workspace, "compose.yml"),
        "services:\n  b:\n    image: fixture-img\n",
      );
      const inspected = [
        `/demo-b\t/var/run/docker.sock\t${dir("b")}/packages/lib/src`,
        `/demo-app\t${dir("app")}`,
      ].join("\\n");
      script(path.join(fx.root, "docker"), [
        `echo "$*" >> '${log}'`,
        'case "$1" in',
        `  ps) ${ps ?? (running ? "echo c1; echo c2" : ":")} ;;`,
        // As when a third one has just exited: exit 1, the rest printed.
        `  inspect) ${inspect ?? `printf '${inspected}\\n'; echo 'Error: No such object: c3' >&2; exit 1`} ;;`,
        `  stop) touch '${log}.stopped' ;;`,
        "  run)",
        `    [ ! -e '${chownFails}' ] || { echo 'fake docker: no' >&2; exit 1; }`,
        '    while [ "$1" != fixture-img ]; do shift; done; shift',
        '    chown "$@"',
        running ? `    [ -e '${log}.stopped' ] || touch '${dir("b")}/late' ;;` : "    ;;",
        "esac",
      ]);
      // As on a real EACCES, git fails and unregisters the worktree anyway.
      if (foreign)
        script(path.join(fx.root, "bin", "git"), [
          'case " $* " in *" worktree remove "*)',
          "  for dest; do :; done",
          `  if [ -n "$(find "$dest" ! -uid ${UID} -print -quit)" ]; then`,
          '    rm -rf "$(sed "s/^gitdir: //" "$dest/.git")"; echo "error: failed to delete \'$dest\': Permission denied" >&2; exit 255',
          "  fi ;;",
          "esac",
          `exec '${GIT}' "$@"`,
        ]);
      process.env.WERKMEISTER_DOCKER_BIN = path.join(fx.root, "docker");
      const { getuid } = process;
      const { PATH } = process.env;
      const init = async (names) => {
        fs.writeFileSync(yml, `${seeded}repos: ${names}\n`);
        const reporter = collectingReporter();
        if (foreign) process.getuid = () => UID;
        process.env.PATH = `${path.join(fx.root, "bin")}:${PATH}`;
        let error = null;
        try {
          await withReporter(reporter, () => initWorkspace({}, fx.workspace, { build: false }));
        } catch (e) {
          error = e;
        } finally {
          process.getuid = getuid;
          process.env.PATH = PATH;
        }
        const docker = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [];
        return { error, docker, out: reporter.text() };
      };
      await fn({ fx, dir, init, chownFails });
    },
    { repos: repos.map((name) => ({ name })), codeDir: true, worktrees: true },
  );

const registered = (fx, repo) =>
  git(path.join(fx.root, "repos", repo), "worktree", "list").split("\n").length > 1;

test("dropping a repo removes a worktree that holds a container's files", { skip }, async () => {
  await withRepos(["app", "b"], {}, async ({ fx, dir, init }) => {
    const r = await init("app");
    assert.equal(r.error, null, `${r.error}`);
    assert.ok(!fs.existsSync(dir("b")), r.out);
    assert.ok(fs.existsSync(path.join(dir("app"), ".git")));
    assert.equal(registered(fx, "b"), false);
    const run = r.docker.filter((l) => l.startsWith("run "));
    assert.equal(run.length, 1, r.docker.join("\n"));
    // That worktree and nothing else, no network, no pull.
    assert.deepEqual(run[0].match(/(?:-v|--volume|--mount) \S+/g), [`-v ${dir("b")}:${dir("b")}`]);
    assert.match(run[0], /--network none .*--pull never/);
  });
});

test("a container still running on the dropped worktree is stopped before the chown", {
  skip,
}, async () => {
  await withRepos(["app", "b"], { running: true }, async ({ fx, dir, init }) => {
    const r = await init("app");
    // SW-1603: a gate row running in it names this stop.
    const last = readLastStop(fx.workspace);
    assert.equal(last?.why, "removing the worktree b");
    assert.deepEqual(last.containers, ["demo-b"]);
    assert.equal(r.error, null, `${r.error}`);
    assert.ok(!fs.existsSync(dir("b")), r.out);
    // Not the container of the repo that stays.
    assert.deepEqual(
      r.docker.filter((l) => l.startsWith("stop ")),
      ["stop demo-b"],
    );
  });
});

test("a chown that fails stops init with the worktree whole, so a rerun can finish", {
  skip,
}, async () => {
  await withRepos(["app", "b"], {}, async ({ dir, init, chownFails }) => {
    fs.writeFileSync(chownFails, "");
    const r = await init("app");
    assert.match(`${r.error}`, /Could not remove worktree 'b'/);
    assert.match(`${r.error}`, /fake docker: no/);
    assert.match(`${r.error}`, new RegExp(`sudo chown -Rh ${UID}:\\d+ ${dir("b")}`));
    assert.ok(fs.existsSync(path.join(dir("b"), ".git")));
    fs.rmSync(chownFails);
    const again = await init("app");
    assert.equal(again.error, null, `${again.error}`);
    assert.ok(!fs.existsSync(dir("b")));
  });
});

const DAEMON_ERROR = "echo 'Error response from daemon: context canceled' >&2; exit 1";
const DENIED =
  "echo 'permission denied while trying to connect to the docker API at unix:///x.sock' >&2; exit 1";
for (const [what, ps, inspect] of [
  ["docker ps that errors", DAEMON_ERROR],
  ["docker ps that may not use the socket", DENIED],
  ["docker ps that does not answer in time", "exec sleep 12"],
  ["docker inspect that errors", "echo c1", DAEMON_ERROR],
])
  test(`a ${what} does not read as "nothing runs"`, { skip }, async () => {
    const scale = process.env.WERKMEISTER_TIMEOUT_SCALE;
    process.env.WERKMEISTER_TIMEOUT_SCALE = "0.05"; // its 20 s limit is 1 s
    try {
      await withRepos(["app", "b"], { ps, inspect }, async ({ dir, init }) => {
        const r = await init("app");
        assert.match(`${r.error}`, /nothing was deleted.*could not ask Docker/);
        assert.ok(fs.existsSync(path.join(dir("b"), ".git")));
      });
    } finally {
      if (scale === undefined) delete process.env.WERKMEISTER_TIMEOUT_SCALE;
      else process.env.WERKMEISTER_TIMEOUT_SCALE = scale;
    }
  });

test("a Docker that is down runs nothing, so the worktree goes", async () => {
  const ps = "echo 'Cannot connect to the Docker daemon at unix:///x.sock.' >&2; exit 1";
  await withRepos(["app", "b"], { foreign: false, ps }, async ({ dir, init }) => {
    const r = await init("app");
    assert.equal(r.error, null, `${r.error}`);
    assert.ok(!fs.existsSync(dir("b")), r.out);
  });
});

/** Take b's and c's worktrees away, and make c's creation fail: its branch is on origin only. */
function failSecondCreate(fx, dir) {
  for (const r of ["b", "c"])
    git(path.join(fx.root, "repos", r), "worktree", "remove", "--force", dir(r));
  const c = path.join(fx.root, "repos", "c");
  git(c, "push", "-q", "origin", `HEAD:refs/heads/${FIXTURE_RECORD_BRANCH}`);
  git(c, "branch", "-q", "-D", FIXTURE_RECORD_BRANCH);
}

test("the rollback of a failed create removes a worktree that holds a container's files", {
  skip,
}, async () => {
  await withRepos(["app", "b", "c"], {}, async ({ fx, dir, init }) => {
    failSecondCreate(fx, dir);
    const r = await init("app,b,c");
    assert.match(`${r.error}`, /already exists on origin/);
    assert.ok(!fs.existsSync(dir("b")), r.out);
    assert.equal(registered(fx, "b"), false);
  });
});

test("a rollback that can't remove a worktree says so", { skip }, async () => {
  await withRepos(["app", "b", "c"], {}, async ({ fx, dir, init, chownFails }) => {
    failSecondCreate(fx, dir);
    fs.writeFileSync(chownFails, "");
    const r = await init("app,b,c");
    assert.match(`${r.error}`, /already exists on origin/);
    assert.match(r.out, /Could not remove worktree 'b'.*sudo chown/);
  });
});

test("dropping a repo whose files are all the user's starts no container", async () => {
  await withRepos(["app", "b"], { foreign: false }, async ({ fx, dir, init }) => {
    const r = await init("app");
    assert.equal(r.error, null, `${r.error}`);
    assert.ok(!fs.existsSync(dir("b")), r.out);
    assert.equal(registered(fx, "b"), false);
    assert.deepEqual(
      r.docker.filter((l) => l.startsWith("run ")),
      [],
    );
  });
});
