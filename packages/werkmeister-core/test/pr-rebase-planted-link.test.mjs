// SW-1732: `pr rebase` ran every commit's regenerate: and amend as one git step with no check in between, so a folder of
// its copy that became a link during one build sent the next build, or the amend, into another repo.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { rebasePrs } from "../dist/pr_lifecycle.js";
import { withSandboxHome } from "./fixtures.mjs";

const env = {
  ...process.env,
  ...{ GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t" },
  ...{ GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
};
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe", env }).trim();
const COUNT = "ls src | wc -l | tr -d ' ' > gen.txt";

/** Every file under *dir* with its content. */
const snapshot = (dir) =>
  Object.fromEntries(
    fs
      .readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => path.join(e.parentPath, e.name))
      .sort()
      .map((f) => [path.relative(dir, f), fs.readFileSync(f, "base64")]),
  );

/**
 * `pr rebase` on two commits behind main. The copy's *linked* folder is swapped for a link by the first docker run,
 * or with *between* after its amend, as git checks out the second commit's file.
 */
async function rebase(linked, between = false) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pr-rebase-link-")));
  const at = (...p) => path.join(tmp, ...p);
  const [src, ws, outside, bin] = [at("repos", "app"), at("ws", "demo"), at("outside"), at("bin")];
  const wt = path.join(ws, "app");
  const add = (dir, file, msg) => {
    fs.writeFileSync(path.join(dir, "src", file), file);
    execFileSync("sh", ["-c", COUNT], { cwd: dir });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", msg);
  };
  try {
    git(tmp, "init", "-q", "--bare", "-b", "main", at("origin.git"));
    git(tmp, "clone", "-q", at("origin.git"), src);
    fs.mkdirSync(path.join(src, "src"));
    fs.writeFileSync(
      path.join(src, ".gitattributes"),
      "gen.txt linguist-generated merge=union\nsrc/b filter=plant\n",
    );
    add(src, "m0", "base");
    git(src, "push", "-q", "origin", "main");
    fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
    fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "feature: demo\n");
    git(src, "worktree", "add", "-q", "-b", `${os.userInfo().username}/demo`, wt, "origin/main");
    add(wt, "a", "SW-1 adds a");
    add(wt, "b", "SW-2 adds b");
    add(src, "m1", "main moves");
    git(src, "push", "-q", "origin", "main");

    // Someone else's repo, laid out as the copy is: files in app, git folder in git.
    fs.mkdirSync(outside);
    git(
      tmp,
      "clone",
      "-q",
      `--separate-git-dir=${at("outside", "git")}`,
      src,
      at("outside", "app"),
    );
    fs.writeFileSync(at("outside", "app", "gen.txt"), "theirs\n");
    const theirs = snapshot(outside);
    const before = git(wt, "rev-parse", "HEAD");

    fs.mkdirSync(bin);
    const plant = [
      `[ ! -e '${at("away")}' ] || exit 0`,
      `at=$(dirname "$app")${linked && `/${linked}`}`,
      `mv "$at" '${at("away")}' && ln -s '${path.join(outside, linked ?? "")}' "$at"`,
    ];
    if (between) {
      const smudge = ["#!/bin/sh", "cat", "app=$(pwd -P)", ...plant, ""].join("\n");
      fs.writeFileSync(at("smudge"), smudge, { mode: 0o755 });
      git(src, "config", "filter.plant.smudge", at("smudge"));
    }
    const inspect = JSON.stringify([
      { Config: { Image: "img" }, Mounts: [{ Type: "bind", Source: wt, Destination: "/app" }] },
    ]);
    fs.writeFileSync(
      path.join(bin, "docker"),
      [
        "#!/bin/sh",
        `[ "$1" != inspect ] || { printf '%s' '${inspect}'; exit 0; }`,
        "app=",
        'for a; do case "$a" in *:/app) app=${a%:/app} ;; esac; done',
        '[ -n "$app" ] || exit 0', // the cleanup's chown
        `echo "$app" >> '${at("runs")}'`,
        "unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE",
        // As a container does: it works in the mounted folder, wherever git's own folder is.
        'cd "$app" || exit 9',
        'while [ "$1" != img ]; do shift; done; shift',
        'sh "$@" || exit',
        ...(linked === undefined || between ? [] : plant),
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    const run = async (cmd, args, cwd) => {
      const PATH = `${bin}:${process.env.PATH}`;
      const r = spawnSync(cmd, args, { encoding: "utf8", cwd, env: { ...env, PATH } });
      return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
    };
    const services = { api: { repo: "app", regenerate: COUNT } };
    let left = [];
    const r = await withSandboxHome(
      async () => {
        const done = await rebasePrs(ws, "app", { services, run });
        const roots = fs.readFileSync(at("runs"), "utf8").trim().split("\n").map(path.dirname);
        left = roots.filter((d) => fs.existsSync(d));
        return done;
      },
      { config: `paths:\n  repos_root: ${at("repos")}\n  workspaces_root: ${at("ws")}\n` },
    );
    return {
      ...{ ok: r.ok, out: r.lines.join("\n"), theirs, left, ws },
      now: snapshot(outside),
      planted: fs.existsSync(at("away")),
      moved: git(wt, "rev-parse", "HEAD") !== before,
      runs: fs.readFileSync(at("runs"), "utf8").trim().split("\n"),
      gen: git(wt, "show", "HEAD:gen.txt"),
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

for (const [linked, between] of [["app"], ["git"], [""], ["app", true]])
  test(`a link planted for the copy's ${linked || "own"} folder ${between ? "between two commits' regenerate:" : "during a commit's regenerate:"} changes nothing outside (SW-1732)`, async () => {
    const r = await rebase(linked, between);
    assert.ok(r.planted, `the link was planted:\n${r.out}`);
    assert.deepEqual(r.now, r.theirs, r.out);
    assert.equal(r.runs.length, 1, "no build after the link");
    assert.equal(r.ok, false, r.out);
    assert.equal(r.moved, false);
    assert.match(r.out, /link/);
  });

test("pr rebase's copy is outside the workspace, regenerates at each commit, and goes afterwards (SW-1732)", async () => {
  const r = await rebase();
  assert.equal(r.ok, true, r.out);
  assert.equal(r.runs.length, 2);
  for (const app of r.runs) assert.ok(!app.startsWith(`${r.ws}/`), app);
  assert.equal(r.gen, "4");
  assert.deepEqual(r.left, []);
});
