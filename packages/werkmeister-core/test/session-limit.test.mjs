// SW-1485: budget.sessions, and which sessions count toward it.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, before, test } from "node:test";
import { withSandboxHome } from "./fixtures.mjs";

const { budgetStatus, sessionsFull } = await import("../dist/budget_status.js");
const { slotFreedBy } = await import("../dist/check_in.js");
const { sessionsLimit } = await import("../dist/scheduler_state.js");

// A process named claude, which is how a live session is told from a reused pid; its cwd is in no workspace.
let claude;
before(async () => {
  claude = spawn(
    process.execPath,
    ["-e", 'process.title = "claude"; console.log("named"); setTimeout(() => {}, 300_000)'],
    { argv0: "claude", cwd: "/", stdio: ["ignore", "pipe", "inherit"] },
  );
  await new Promise((resolve, reject) => {
    claude.stdout.once("data", resolve);
    claude.once("exit", (code) => reject(new Error(`the stand-in claude exited (${code})`)));
  });
});
after(() => claude.kill());

/** A workspace under *home*'s root: `live` gives it a running session, `pr` a PR file with that status. */
function workspace(home, name, { labels = "focus", live = false, pr } = {}) {
  const dir = path.join(home, "home", "workspace", name);
  fs.mkdirSync(path.join(dir, ".werkmeister", "sessions"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".werkmeister", "workspace.yml"), `labels: [${labels}]\n`);
  const at = new Date().toISOString();
  if (live)
    fs.writeFileSync(
      path.join(dir, ".werkmeister", "sessions", "s1.json"),
      JSON.stringify({ status: "idle", at, last: at, pid: claude.pid }),
    );
  if (pr) {
    const out = path.join(dir, "stages", "04_propose", "output");
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(
      path.join(out, "pr-app.md"),
      `---\nrepo: o/app\nbranch: me/x\nbase: main\nstatus: ${pr}\nurl: https://x/pr/1\n---\n# x\n`,
    );
  }
  return dir;
}

test("sessionsLimit is budget.sessions, 4 unless it is a whole number of 0 or more", () => {
  assert.equal(sessionsLimit({}), 4);
  for (const [sessions, want] of [
    [3, 3],
    [0, 0],
    [3.5, 4],
    [-1, 4],
    ["many", 4],
    [null, 4],
  ])
    assert.equal(sessionsLimit({ budget: { sessions } }), want, `sessions: ${sessions}`);
});

test("only a focus workspace's live session counts, and not once its PRs are open or merged", () =>
  withSandboxHome(
    async (home) => {
      workspace(home, "working", { live: true });
      workspace(home, "no-session");
      workspace(home, "unlabelled", { labels: "", live: true });
      workspace(home, "in-review", { live: true, pr: "open" });
      workspace(home, "merged", { live: true, pr: "merged" });
      assert.deepEqual((await budgetStatus()).json.sessions, { live: 1, limit: 3 });
      workspace(home, "pr-not-opened", { live: true, pr: "draft" });
      assert.equal((await budgetStatus()).json.sessions.live, 2);
    },
    { config: "budget: { sessions: 3 }\n" },
  ));

test("a live session fixing a PR on hold counts; one that ended with the hold still set doesn't (SW-1726)", () =>
  withSandboxHome(
    async (home) => {
      const held = { pr: "open\nfixing: the race ann found" };
      const next = workspace(home, "next");
      const ended = workspace(home, "ended", held);
      assert.equal(await slotFreedBy(ended), null);
      assert.equal((await budgetStatus()).json.sessions.live, 0);
      assert.equal(await sessionsFull(next), null, "0 of 1: room");
      const fixing = workspace(home, "fixing", { ...held, live: true });
      assert.equal(await slotFreedBy(fixing), null);
      assert.equal((await budgetStatus()).json.sessions.live, 1);
      assert.deepEqual(await sessionsFull(next), { live: 1, limit: 1 });
      assert.deepEqual(await sessionsFull(ended), { live: 1, limit: 1 }, "resuming the fix counts");
    },
    { config: "budget: { sessions: 1 }\n" },
  ));

test("sessionsFull holds only a start that adds a counted session past the limit", () =>
  withSandboxHome(
    async (home) => {
      const live = workspace(home, "a", { live: true });
      const next = workspace(home, "c");
      const unlabelled = workspace(home, "d", { labels: "" });
      assert.equal(await sessionsFull(next), null, "1 of 2: room");
      workspace(home, "b", { live: true });
      assert.deepEqual(await sessionsFull(next), { live: 2, limit: 2 });
      assert.equal(await sessionsFull(live), null, "it already has its session");
      assert.equal(await sessionsFull(unlabelled), null, "its session is never counted");
      const inReview = workspace(home, "e", { pr: "open" });
      assert.equal(await sessionsFull(inReview), null, "its PRs are open: its session won't count");
      assert.equal(await sessionsFull(next, 3), null, "the caller's limit replaces the setting");
      assert.equal(await sessionsFull(next, 0), null, "0 is no limit");
    },
    { config: "budget: { sessions: 2 }\n" },
  ));

test("with no workspaces root yet, no session runs", () =>
  withSandboxHome(async () => {
    assert.deepEqual((await budgetStatus()).json.sessions, { live: 0, limit: 4 });
  }));
