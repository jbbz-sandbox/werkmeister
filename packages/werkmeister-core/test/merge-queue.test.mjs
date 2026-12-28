// SW-1507: a PR's place in GitHub's merge queue, on each reader that reports it.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { useDockerEngine, withSandboxHome } from "./fixtures.mjs";
import { deps, icmWorkspace, prFile } from "./gate-helpers.mjs";

useDockerEngine();

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "merge-queue-"));
const root = path.join(tmp, "ws");
fs.mkdirSync(root);
process.env.WERKMEISTER_WORKSPACES_ROOT = root;
process.env.DOCKER_HOST = `unix://${path.join(tmp, "no-docker.sock")}`;
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const { checkInTriage } = await import("../dist/check_in.js");
const { writeFakes } = await import("../dist/fixture_fakes.js");
const { queuePositions } = await import("../dist/merge_queue.js");
const { refreshPrStatus } = await import("../dist/pr_lifecycle.js");
const { getWorkspacePRs } = await import("../dist/sandbox.js");
const { prNeeds } = await import("../dist/workspace_state.js");

const URLS = ["https://github.com/o/app/pull/1", "https://github.com/o/lib/pull/2"];
const at = (position) => ({ mergeQueueEntry: position ? { position } : null });
const reply = (data, code = 0) => ({ code, stderr: "", stdout: JSON.stringify({ data }) });

test("one call asks about every PR; one in no queue has no entry", async () => {
  const calls = [];
  const run = async (...a) => {
    calls.push(a);
    return reply({ p0: at(2), p1: at(null) });
  };
  assert.deepEqual([...(await queuePositions(URLS, run))], [[URLS[0], 2]]);
  assert.equal(calls.length, 1);
  for (const url of URLS) assert.ok(calls[0][1].at(-1).includes(`resource(url:"${url}")`));
  await queuePositions([], run);
  assert.equal(calls.length, 1, "nothing to ask");
});

test("a failed call says nothing; one PR gh can't see does not hide the rest", async () => {
  const none = async (run) => assert.equal((await queuePositions(URLS, run)).size, 0);
  await none(async () => ({ code: 1, stdout: "", stderr: "HTTP 401" }));
  await none(async () => ({ code: 0, stdout: '{"message":"rate limited"}', stderr: "" }));
  await none(async () => {
    throw new Error("spawn gh ENOENT");
  });
  const partly = await queuePositions(URLS, async () => reply({ p0: null, p1: at(1) }, 1));
  assert.deepEqual([...partly], [[URLS[1], 1]]);
});

test("a queued PR asks for no merge and no rebase; the phase line gives its place", () => {
  const pr = {
    repo: "app",
    url: URLS[0],
    state: "OPEN",
    ci: "pass",
    review: "APPROVED",
    mergeable: "MERGEABLE",
    behind: true,
  };
  const open = prNeeds([pr]);
  assert.deepEqual([open.needs.map((n) => n.kind), open.phaseDetail], [["merge"], "behind main"]);
  assert.deepEqual(prNeeds([{ ...pr, queuePosition: 2 }]), {
    needs: [],
    phaseDetail: "queued (#2)",
  });
});

test("getWorkspacePRs gives an open PR its place", async (t) => {
  const dir = path.join(root, "prs", "app");
  execFileSync("git", ["init", "-q", "-b", "me/prs", dir]);
  const git = ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com"];
  execFileSync("git", [...git, "commit", "-q", "--allow-empty", "-m", "x"]);
  const row = JSON.stringify([{ url: URLS[0], state: "OPEN", title: "t" }]);
  const gh = path.join(tmp, "gh");
  const answer = (position) =>
    fs.writeFileSync(
      gh,
      `#!/bin/sh\ncase "$1" in pr) echo '${row}' ;; *) echo '${reply({ p0: at(position) }).stdout}' ;; esac\n`,
      { mode: 0o755 },
    );
  const before = process.env.WERKMEISTER_GH_BIN;
  process.env.WERKMEISTER_GH_BIN = gh;
  t.after(() => {
    if (before === undefined) delete process.env.WERKMEISTER_GH_BIN;
    else process.env.WERKMEISTER_GH_BIN = before;
    fs.rmSync(path.join(root, "prs"), { recursive: true });
  });
  answer(3);
  const [queued] = await getWorkspacePRs();
  assert.equal(queued.repos[0].state, "OPEN");
  assert.equal(queued.repos[0].queuePosition, 3);
  assert.equal(queued.phaseDetail, "queued (#3)");
  answer(null);
  const [open] = await getWorkspacePRs();
  assert.equal(open.repos[0].queuePosition, undefined);
  assert.equal(open.phaseDetail, null);
});

/** A workspace in *root* whose PR file says open, and `gh` answering with *position*. */
function openPr(t, position) {
  const ws = path.join(root, "alpha");
  fs.cpSync(
    icmWorkspace({ files: { app: prFile({ status: "open", extra: `url: ${URLS[0]}\n` }) } }),
    ws,
    { recursive: true },
  );
  t.after(() => fs.rmSync(ws, { recursive: true, force: true }));
  const d = deps([
    [/^gh pr view/, { stdout: JSON.stringify({ state: "OPEN", headRefOid: "abc" }) }],
    [/mergeQueueEntry/, reply({ p0: at(position) })],
  ]);
  return { ws, d, asked: () => d.calls.filter((c) => c.includes("mergeQueueEntry")).length };
}

test("pr status says queued; pr watch's read does not ask; the PR file stays open", async (t) => {
  const { ws, d, asked } = openPr(t, 2);
  await refreshPrStatus(ws, d);
  assert.equal(asked(), 0);
  const { lines } = await refreshPrStatus(ws, d, { threads: true });
  assert.ok(lines.includes(`app: open, queued (#2) ${URLS[0]}`), lines.join("\n"));
  const file = path.join(ws, "stages", "03_propose", "output", "pr-app.md");
  assert.match(fs.readFileSync(file, "utf8"), /^status: open$/m);
});

test("pr status on a PR in no queue reads as before", async (t) => {
  const { ws, d } = openPr(t, null);
  const { lines } = await refreshPrStatus(ws, d, { threads: true });
  assert.ok(lines.includes(`app: open ${URLS[0]}`), lines.join("\n"));
});

test("check-in gives an open PR its place, in one call", async (t) => {
  const { d, asked } = openPr(t, 2);
  const { workspaces } = await withSandboxHome(() => checkInTriage(d));
  assert.equal(workspaces[0].prs[0].queuePosition, 2);
  assert.equal(asked(), 1);
});

test("the fixture's fake gh answers the query", async () => {
  const ask = (gh) =>
    queuePositions(
      [URLS[0]],
      (_, args) =>
        new Promise((resolve) => execFile(gh, args, (_e, stdout) => resolve({ stdout }))),
    );
  const fake = (name, world) => {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir);
    return writeFakes(dir, world).gh;
  };
  assert.deepEqual([...(await ask(fake("in", { queuePosition: 4 })))], [[URLS[0], 4]]);
  assert.equal((await ask(fake("out", {}))).size, 0);
});
