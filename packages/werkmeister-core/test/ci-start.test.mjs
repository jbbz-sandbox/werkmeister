// SW-1420: GitHub can drop a push's event, so no workflow run ever starts on the PR's head. pr watch and
// pr status say so, with commands that push a new head.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import {
  claimCallbacks,
  openPrs,
  pushPrs,
  readPrFiles,
  refreshPrStatus,
} from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";
import { clean, deps, icmWorkspace, prFile } from "./gate-helpers.mjs";

pinWerkmeisterRoot();

const HEAD = "1111111111111111111111111111111111111111";
const URL = "https://github.com/o/app/pull/9";
const CI = "on:\n  push:\n    branches: [main]\n  pull_request:\n";
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();

/** A workspace with one open PR whose repo has *workflow*; null for none. */
function workspace(workflow = CI) {
  const ws = icmWorkspace({
    files: {
      app: prFile({
        status: "open",
        extra: `url: ${URL}\nsession: s-1\nnotified_review: "2026-10-31T09:00:00Z"\n`,
      }),
    },
  });
  if (workflow !== null) {
    const dir = path.join(ws, "app", ".github", "workflows");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "ci.yml"), workflow);
  }
  return ws;
}

/** GitHub's answers for a head pushed *pushed* minutes ago on a PR opened *opened* minutes ago. */
function github({ view = {}, head = HEAD, pushed = 12, opened = 600, runs = [], activity } = {}) {
  const json = (v) => ({ stdout: JSON.stringify(v) });
  return deps([
    [
      /^gh pr view/,
      json({
        state: "OPEN",
        number: 9,
        headRefOid: head,
        baseRefName: "main",
        mergeable: "MERGEABLE",
        createdAt: ago(opened),
        statusCheckRollup: [],
        reviews: [],
        comments: [],
        ...view,
      }),
    ],
    [new RegExp(`^gh run list .*--commit ${head} `), json(runs)],
    [
      /^gh api repos\/o\/app\/activity\?ref=refs%2Fheads%2Fme%2Fws&/,
      activity ?? json([{ after: "0000" }, { after: head, timestamp: ago(pushed) }]),
    ],
  ]);
}

const watch = async (ws, d) => {
  const { claimed, lines } = await claimCallbacks(
    [ws],
    { desktop: false },
    d,
    path.join(ws, "watch.lock"),
  );
  return { messages: claimed.map((c) => c.message), lines: lines.join("\n") };
};
const status = async (ws, d) => (await refreshPrStatus(ws, d)).lines.join("\n");

test("pr watch says once per head that CI never started, and how to start it", async () => {
  const ws = workspace();
  try {
    const wt = path.join(ws, "app");
    const { messages } = await watch(ws, github());
    assert.deepEqual(messages, [
      [
        `CI never started on ${HEAD} (PR ${URL}): 12 min after the push GitHub has no workflow run, check or status for it.`,
        "  Start it by pushing a new head; pushing the same commit again starts nothing:",
        `    git -C ${wt} fetch origin main`,
        "    werkmeister pr rebase app",
        '  If it says "not clean", commit that work first: the amend below would fold staged edits into the last commit.',
        '  If it says "nothing to rebase", or you can\'t run it, make the new head this way instead:',
        `    git -C ${wt} commit --amend --no-edit`,
        "  Then push it, from the workspace root, exactly as written (no cd, && or pipe):",
        "    werkmeister pr push app",
        "",
        "Follow the workspace router; push the fix to the PR's branch.",
      ].join("\n"),
    ]);
    assert.equal(readPrFiles(ws)[0].fm.notified_no_ci, HEAD);
    assert.deepEqual((await watch(ws, github())).messages, [], "told once");

    // A new head that gets no CI either (Actions off or down, [skip ci]): the person's, never a push loop.
    const [second, third, fourth] = ["2", "3", "4"].map((c) => c.repeat(40));
    const again = (await watch(ws, github({ head: second }))).messages;
    assert.equal(again.length, 1);
    assert.match(again[0], new RegExp(`^CI never started on ${second} .*a new head did not help`));
    assert.match(again[0], /Ask the person/);
    assert.doesNotMatch(again[0], /pr push|--amend|push the fix/);
    assert.deepEqual((await watch(ws, github({ head: third }))).messages, [], "then quiet");

    const started = { statusCheckRollup: [{ __typename: "CheckRun", name: "test" }] };
    await watch(ws, github({ head: third, view: started }));
    assert.ok(!("notified_no_ci" in readPrFiles(ws)[0].fm), "CI ran: the count starts over");
    assert.match(
      (await watch(ws, github({ head: fourth }))).messages[0],
      /werkmeister pr push app/,
    );

    await watch(ws, github({ view: { state: "CLOSED" } }));
    assert.ok(!("notified_no_ci" in readPrFiles(ws)[0].fm), "settled: the mark is gone");
  } finally {
    clean(ws);
  }
});

test("pr status says it on every run, with the commands", async () => {
  const ws = workspace();
  try {
    for (let i = 0; i < 2; i++)
      assert.ok(
        (await status(ws, github())).includes(
          `app: CI never started on ${HEAD} (12 min after the push, no workflow run). Push a new head: git -C app fetch origin main, then werkmeister pr rebase app (or, if there is nothing to rebase, git -C app commit --amend --no-edit), then werkmeister pr push app`,
        ),
      );
  } finally {
    clean(ws);
  }
});

// Each stops at a different check; `asks` is the last GitHub read it makes, so quiet can't mean "stopped earlier".
for (const [name, answers, workflow, asks] of [
  ["the head was pushed under 5 minutes ago", { pushed: 4 }, CI, /activity/],
  ["the PR opened under 5 minutes ago on an older push", { opened: 4 }, CI, /pr view/],
  [
    "a workflow run exists with no job yet",
    { runs: [{ databaseId: 5 }] },
    CI,
    /run list .*--commit/,
  ],
  [
    "the head has a check run",
    { view: { statusCheckRollup: [{ __typename: "CheckRun", name: "test" }] } },
    CI,
    /pr view/,
  ],
  [
    "the head has a commit status",
    { view: { statusCheckRollup: [{ __typename: "StatusContext", state: "PENDING" }] } },
    CI,
    /pr view/,
  ],
  ["the PR conflicts", { view: { mergeable: "CONFLICTING" } }, CI, /pr view/],
  ["the repo has no workflow", {}, null, /pr view/],
  ["no workflow runs on a PR", {}, "on: push\n", /pr view/],
  ["the workflow filters paths", {}, "on:\n  pull_request:\n    paths: [src/**]\n", /pr view/],
  ["the workflow is for another base", {}, "on:\n  pull_request:\n    branches: [v1]\n", /pr view/],
  ["the workflow runs on labels", {}, "on:\n  pull_request:\n    types: [labeled]\n", /pr view/],
  ["the workflow is not YAML", {}, "on: [", /pr view/],
])
  test(`quiet when ${name}`, async () => {
    const ws = workspace(workflow);
    try {
      const d = github(answers);
      const text = await status(ws, d);
      assert.match(text, /app: open/);
      assert.doesNotMatch(text, /CI never started|unread/);
      // Every pass reads the PR's timeline too (SW-1211).
      const gh = d.calls.filter((c) => c.startsWith("gh ") && !c.includes("timelineItems"));
      assert.match(gh.at(-1), asks);
    } finally {
      clean(ws);
    }
  });

for (const [name, workflow] of [
  ["a string", "on: pull_request\n"],
  ["a list", "on: [push, pull_request]\n"],
  ["a branch filter naming the base", "on:\n  pull_request:\n    branches: [main]\n"],
  ["the push types", "on:\n  pull_request:\n    types: [opened, synchronize, reopened]\n"],
])
  test(`says it when the workflow's trigger is ${name}`, async () => {
    const ws = workspace(workflow);
    try {
      assert.match(await status(ws, github()), /CI never started/);
    } finally {
      clean(ws);
    }
  });

test("a failed read is said, wakes nobody and is asked again", async () => {
  const ws = workspace();
  try {
    const down = await watch(ws, github({ activity: { code: 1, stderr: "HTTP 502\n" } }));
    assert.deepEqual(down.messages, []);
    assert.match(down.lines, /app: push time unread — HTTP 502/);
    const unlisted = await watch(ws, github({ activity: { stdout: "[]" } }));
    assert.match(unlisted.lines, /app: push time unread — GitHub lists no push of 1111/);
    assert.equal((await watch(ws, github())).messages.length, 1);
  } finally {
    clean(ws);
  }
});

test("the suggested amend makes a new head that pr push takes, with real git", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      const git = (...args) =>
        execFileSync("git", ["-C", fx.repo, ...args], { encoding: "utf8" }).trim();
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      const opened = await openPrs(fx.workspace, undefined, undefined, { wait: false });
      assert.equal(opened.ok, true, opened.lines.join("\n"));
      const head = git("rev-parse", "HEAD");
      assert.match(await status(fx.workspace), new RegExp(`CI never started on ${head} `));

      // Git dates to the second: the amend must land in a later one to change the SHA.
      execFileSync("git", ["-C", fx.repo, "commit", "-q", "--amend", "--no-edit"], {
        env: { ...process.env, GIT_COMMITTER_DATE: ago(-1) },
      });
      const amended = git("rev-parse", "HEAD");
      assert.notEqual(amended, head);
      const pushed = await pushPrs(fx.workspace);
      assert.equal(pushed.ok, true, pushed.lines.join("\n"));
      const branch = git("rev-parse", "--abbrev-ref", "HEAD");
      assert.match(git("ls-remote", "origin", branch), new RegExp(`^${amended}`));
    },
    {
      gate: true,
      worktrees: true,
      ghHead: "origin",
      change: ".github/workflows/ci.yml",
      changeBranch: CI,
    },
  );
});
