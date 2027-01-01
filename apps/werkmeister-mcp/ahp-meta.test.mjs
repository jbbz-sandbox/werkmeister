// SW-1645: what /ahp says about a session's branch and pull requests. The workspace name comes from a
// posted entry and a container can write the workspace's files, so neither may reach outside or hang.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";

import { metaOf } from "./dist/ahp_meta.js";

const mkfifo = (file) => promisify(execFile)("mkfifo", [file]);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ahp-meta-"));
const root = path.join(tmp, "workspaces");
const prevConfig = process.env.WERKMEISTER_CONFIG_FILE;

/** A checkout in *dir* whose HEAD file holds *head*. */
function checkout(dir, head) {
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".git", "HEAD"), head);
}

before(() => {
  fs.mkdirSync(root);
  const config = path.join(tmp, "config.yaml");
  fs.writeFileSync(config, `version: 1\npaths:\n  workspaces_root: ${root}\n`);
  process.env.WERKMEISTER_CONFIG_FILE = config;
});
after(() => {
  if (prevConfig === undefined) delete process.env.WERKMEISTER_CONFIG_FILE;
  else process.env.WERKMEISTER_CONFIG_FILE = prevConfig;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("metaOf reads the branch of a checkout and of a worktree", () => {
  checkout(path.join(root, "plain"), "ref: refs/heads/me/plain\n");
  const gitdir = path.join(tmp, "main", ".git", "worktrees", "tree");
  fs.mkdirSync(gitdir, { recursive: true });
  fs.writeFileSync(path.join(gitdir, "HEAD"), "ref: refs/heads/me/tree\n");
  fs.mkdirSync(path.join(root, "tree"));
  fs.writeFileSync(path.join(root, "tree", ".git"), `gitdir: ${gitdir}\n`);
  assert.deepEqual(metaOf("plain"), { git: { branchName: "me/plain" } });
  assert.deepEqual(metaOf("tree"), { git: { branchName: "me/tree" } });
});

test("metaOf gives at most 10 https PR URLs, and merged or closed once none is open", () => {
  const ws = path.join(root, "prs");
  const out = path.join(ws, "stages", "04_propose", "output");
  fs.mkdirSync(out, { recursive: true });
  const pr = (dir, status, url = `https://x/${dir}`) => {
    fs.mkdirSync(path.join(ws, dir, ".git"), { recursive: true });
    const head = `repo: o/${dir}\nbranch: me/prs\nbase: main\nstatus: ${status}\nurl: ${url}`;
    fs.writeFileSync(path.join(out, `pr-${dir}.md`), `---\n${head}\n---\n# t\n\nbody\n`);
  };
  pr("bad", "open", "http://x/bad");
  assert.deepEqual(metaOf("prs"), {});
  pr("one", "closed");
  assert.deepEqual(metaOf("prs").github, {
    pullRequestUrls: ["https://x/one"],
    pullRequestState: "closed",
  });
  pr("two", "shipped");
  assert.equal(metaOf("prs").github.pullRequestState, "merged");
  for (let i = 0; i < 12; i++) pr(`n${i}`, "merged");
  assert.equal(metaOf("prs").github.pullRequestUrls.length, 10);
});

test("metaOf reads nothing outside the workspaces root", () => {
  checkout(path.join(tmp, "outside"), "ref: refs/heads/secret\n");
  checkout(root, "ref: refs/heads/root\n");
  fs.symlinkSync(path.join(tmp, "outside"), path.join(root, "link"));
  for (const name of ["../outside", "link", ".", "..", "", "no-such", "a/b", "x\0y"])
    assert.deepEqual(metaOf(name), {}, JSON.stringify(name));
});

test("metaOf takes no HEAD that is a pipe, is large, or is not a branch", {
  timeout: 20_000,
}, async () => {
  for (const [name, head] of [
    ["detached", `${"a".repeat(40)}\n`],
    ["text", "password: hunter2\n"],
    ["tag", "ref: refs/tags/v1\n"],
    ["large", `ref: refs/heads/${"x".repeat(5000)}\n`],
  ]) {
    checkout(path.join(root, name), head);
    assert.deepEqual(metaOf(name), {}, name);
  }
  const pipe = path.join(root, "pipe");
  fs.mkdirSync(path.join(pipe, ".git"), { recursive: true });
  await mkfifo(path.join(pipe, ".git", "HEAD"));
  assert.deepEqual(metaOf("pipe"), {});
  const pipedGit = path.join(root, "piped-git");
  fs.mkdirSync(pipedGit);
  await mkfifo(path.join(pipedGit, ".git"));
  assert.deepEqual(metaOf("piped-git"), {});
});

test("a PR file that is a pipe or is huge hangs nothing, and the workspace does not read as shipped", async () => {
  const ws = path.join(root, "odd-pr");
  const out = path.join(ws, "stages", "04_propose", "output");
  fs.mkdirSync(out, { recursive: true });
  const head = "repo: o/r\nbranch: me/b\nbase: main\nstatus: shipped\nurl: https://x/1";
  const file = (extra = "") => `---\n${head}\n${extra}---\n# t\n\nbody\n`;
  fs.writeFileSync(path.join(out, "pr-real.md"), file());
  // In a child: a read that waits on the pipe would block this process, test timeout included.
  const script = `import { lifecycleOf } from "werkmeister-core";
import { metaOf } from "./dist/ahp_meta.js";
console.log(JSON.stringify([lifecycleOf(${JSON.stringify(ws)}).state, metaOf("odd-pr")]));`;
  const read = async () => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--input-type=module", "-e", script],
      { cwd: import.meta.dirname, timeout: 15_000, killSignal: "SIGKILL" },
    );
    return JSON.parse(stdout);
  };
  assert.deepEqual(await read(), [
    "shipped",
    { github: { pullRequestUrls: ["https://x/1"], pullRequestState: "merged" } },
  ]);
  const odd = path.join(out, "pr-odd.md");
  await mkfifo(odd);
  assert.deepEqual(await read(), ["working", {}]);
  fs.rmSync(odd);
  fs.writeFileSync(odd, file(`x:\n${"- a\n".repeat(70_000)}`));
  assert.deepEqual(await read(), ["working", {}]);
});
