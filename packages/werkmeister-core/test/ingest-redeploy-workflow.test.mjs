// SW-1700: a merged change to the github-ingest stack sat undeployed because nothing told its owner.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { parse } from "yaml";

const exec = promisify(execFile);
const read = (rel) => fs.readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8");
const workflow = parse(read(".github/workflows/ingest-redeploy.yml"));
const { run, env } = workflow.jobs.notify.steps.find((s) => s.run);

const SRC = "apps/github-ingest/src/stack.mjs";
const LAMBDA = "apps/github-ingest/lambda/broker.mjs";

/** Runs the workflow's script over a push of `commits`; a commit without a `pr` fails its lookup. */
async function notify(t, commits) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ingest-redeploy-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repo = path.join(tmp, "repo");
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(repo);
  fs.mkdirSync(bin);

  const git = async (...args) => {
    const id = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
    return (await exec("git", [...id, ...args], { cwd: repo })).stdout.trim();
  };
  await git("init", "-q", "-b", "main");
  await git("commit", "-q", "--allow-empty", "-m", "before");
  const before = await git("rev-parse", "HEAD");
  for (const [i, { file, pr }] of commits.entries()) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), String(i));
    await git("add", ".");
    await git("commit", "-q", "-m", file);
    if (pr) fs.writeFileSync(path.join(tmp, await git("rev-parse", "HEAD")), `${pr}\n`);
  }

  // The script's whole PATH, so it can't reach the real gh.
  for (const tool of ["bash", "git", "mktemp", "sort"]) {
    const { stdout } = await exec("/bin/sh", ["-c", `command -v ${tool}`]);
    fs.symlinkSync(stdout.trim(), path.join(bin, tool));
  }
  fs.writeFileSync(
    path.join(bin, "gh"),
    `#!/bin/sh
if [ "$1" = api ]; then
  sha=\${2%/pulls}
  echo "\${sha##*/}" >> "${tmp}/lookups"
  read -r pr < "${tmp}/\${sha##*/}" || exit 1
  echo "$pr"
else
  echo "$3 $5" >> "${tmp}/comments"
  [ "$3" != refused ]
fi
`,
    { mode: 0o755 },
  );

  const lines = (name) => {
    const file = path.join(tmp, name);
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n") : [];
  };
  const RANGE = `${before}..${await git("rev-parse", "HEAD")}`;
  // `bash -e` is how Actions runs a step.
  const failed = await exec("bash", ["-e", "-c", run], {
    cwd: repo,
    env: { PATH: bin, HOME: tmp, TMPDIR: tmp, GH_REPO: "o/r", OWNER: env.OWNER, RANGE },
  }).then(
    () => false,
    () => true,
  );
  return { failed, lookups: lines("lookups"), comments: lines("comments") };
}

test("only a change under src or lambda starts the workflow", () => {
  const { branches, paths } = workflow.on.push;
  assert.deepEqual(branches, ["main"]);
  const starts = (file) => paths.some((glob) => path.matchesGlob(file, glob));
  for (const file of [SRC, LAMBDA]) assert.ok(starts(file), file);
  for (const file of [
    "apps/github-ingest/package.json",
    "apps/github-ingest/CHANGELOG.md",
    "apps/github-ingest/stack.test.mjs",
    "docs/github-ingest.md",
    "apps/cli/src/main.ts",
  ])
    assert.ok(!starts(file), file);
});

test("each PR that changed the stack gets one comment", async (t) => {
  const { failed, comments } = await notify(t, [
    { file: SRC, pr: 1 },
    { file: LAMBDA, pr: 1 },
    { file: LAMBDA, pr: 2 },
    { file: "docs/github-ingest.md", pr: 3 },
  ]);
  assert.equal(failed, false);
  assert.deepEqual(
    comments.map((c) => c.split(" ", 2)),
    [
      ["1", `@${env.OWNER}`],
      ["2", `@${env.OWNER}`],
    ],
  );
});

test("a failed PR lookup fails the run", async (t) => {
  const { failed, lookups, comments } = await notify(t, [{ file: SRC }]);
  assert.equal(failed, true);
  assert.equal(lookups.length, 1);
  assert.deepEqual(comments, []);
});

test("a refused comment fails the run", async (t) => {
  const { failed, comments } = await notify(t, [{ file: SRC, pr: "refused" }]);
  assert.equal(failed, true);
  assert.equal(comments.length, 1);
});

// GitHub expands a mistyped name to nothing, and the script then finds no commits and passes.
test("the script reads the whole push", () => {
  assert.equal(env.RANGE, "$" + "{{ github.event.before }}..$" + "{{ github.sha }}");
});

test("the comment links to a heading the docs have", () => {
  assert.match(run, /docs\/github-ingest\.md#redeploy-after-a-change"/);
  assert.match(read("docs/github-ingest.md"), /^#### Redeploy after a change$/m);
});
