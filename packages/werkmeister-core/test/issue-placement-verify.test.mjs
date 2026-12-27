// SW-1588: what `issue create` does to a board, judged by triage's own checker, the real report.py,
// against the fixture's fake Jira: no real tracker is called.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const { startFakeJira } = await import("../dist/fixture_fakes.js");
const { fakeCard } = await import("../dist/fixture_fake_board.js");
const { jiraTracker } = await import("../dist/issue_trackers/jira.js");
const { normalizeSite } = await import("../dist/projects.js");
const { placeIssue } = await import("../dist/issue_placement.js");

const fake = await startFakeJira();
const home = fs.mkdtempSync(path.join(os.tmpdir(), "issue-placement-"));
after(async () => {
  await fake.close();
  fs.rmSync(home, { recursive: true, force: true });
});
Object.assign(process.env, {
  JIRA_BASE_URL: fake.url,
  JIRA_EMAIL: "a@b.c",
  JIRA_API_TOKEN: "tok",
});
const jira = jiraTracker({ site: normalizeSite(fake.url), project: "SW" }, "sw");

const REPORT = path.resolve(
  import.meta.dirname,
  "../../../plugins/werkmeister/skills/triage/report.py",
);
/** Async: the fake Jira answers from this process. */
const report = (...args) =>
  new Promise((resolve) => {
    execFile(
      "python3",
      ["-I", REPORT, "--project", "SW", "--board", "7", ...args],
      { env: { PATH: process.env.PATH, HOME: home, ...jiraEnv() } },
      (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, out: stdout + stderr }),
    );
  });
const jiraEnv = () =>
  Object.fromEntries(
    ["JIRA_BASE_URL", "JIRA_EMAIL", "JIRA_API_TOKEN"].map((k) => [k, process.env[k]]),
  );
const problems = (out) =>
  out
    .split("## Order problems")[1]
    .split("\n## ")[0]
    .split("\n")
    .filter((l) => l.startsWith("- "));

const GROUP =
  "Grouped PR (triage 2026-01-02): SW-2 leads one workspace and one PR for SW-3. One commit per ticket so each can be reverted alone. Close each member when the PR ships.";
const clean = () => [
  fakeCard("SW-1", { status: "In Progress" }),
  fakeCard("SW-2", {
    type: "Bug",
    components: ["contracts"],
    description: "{{renderStage}} drops a line.",
    comments: [GROUP],
  }),
  fakeCard("SW-3", { type: "Bug", components: ["contracts"] }),
  fakeCard("SW-4", { priority: "Low" }),
  fakeCard("SW-5", { type: "Epic" }),
];
const at = (key) => fake.board.find((c) => c.key === key);

async function file(cards, over = {}, tracker = jira) {
  fake.board.splice(0, fake.board.length, ...cards);
  const body = over.body ?? "`renderStage` drops a second line.";
  const { ref } = await jira.createIssue({ project: "SW", type: "bug", title: "new", body });
  for (const b of over.blockedBy ?? []) await jira.linkIssue(b, ref, "blocks");
  const lines = await placeIssue(tracker, {
    ref,
    body,
    component: { component: "contracts" },
    relates: [],
    blocks: [],
    blockedBy: [],
    project: "sw",
    board: { id: "7", ready: "Ready" },
    group: true,
    ...over,
  });
  return { ref, lines: lines.map((l) => l.text) };
}

test("a clean board stays clean: --verify exits 0 on the filed ticket, and its group has it", async () => {
  const { ref, lines } = await file(clean());
  assert.deepEqual(lines, [
    "Component: contracts.",
    `Ranked ${ref} just below SW-3.`,
    `Added ${ref} to SW-2's group (both name \`renderStage\`).`,
  ]);
  assert.deepEqual(at(ref).components, ["contracts"]);
  assert.deepEqual(
    fake.board.map((c) => c.key),
    ["SW-1", "SW-2", "SW-3", ref, "SW-4", "SW-5"],
  );
  assert.deepEqual(at(ref).links, [{ type: "Relates", outward: "SW-2" }]);

  const details = await report("--details");
  const group = details.out.split("## Open groups")[1].split("\n## ")[0];
  assert.match(group, new RegExp(`- SW-2 \\(contracts, 3 tickets\\) ← SW-3, ${ref}\\n`));
  const verified = await report("--verify");
  assert.equal(verified.code, 0, verified.out);
  assert.match(verified.out, /clean; triage marked done/);
});

test("a blocked ticket lands below its blocker, and --verify accepts the link", async () => {
  const { ref, lines } = await file(clean(), {
    body: "Depends on SW-2. `renderStage` drops a second line.",
    blockedBy: ["SW-2"],
  });
  assert.equal(lines.at(-1), "Not grouped: SW-2 blocks it.");
  assert.ok(fake.board.indexOf(at(ref)) > fake.board.indexOf(at("SW-2")));
  const verified = await report("--verify");
  assert.equal(verified.code, 0, verified.out);
});

test("on a board with old problems the count doesn't rise and none names the new ticket", async () => {
  const cards = [
    fakeCard("SW-1", { priority: "Low" }),
    fakeCard("SW-2", { priority: "High" }),
    fakeCard("SW-3"),
    fakeCard("SW-5", { type: "Epic" }),
    fakeCard("SW-4", { status: "In Progress" }),
    fakeCard("SW-6", { status: "In Review", priority: "High" }),
  ];
  fake.board.splice(0, fake.board.length, ...structuredClone(cards));
  const before = problems((await report()).out);
  assert.ok(before.length >= 3, before.join("\n"));
  const { ref } = await file(cards);
  const now = problems((await report()).out);
  assert.equal(now.length, before.length, now.join("\n"));
  assert.ok(!now.join("\n").includes(ref), now.join("\n"));
});

test("a lead that starts while the ticket is filed keeps its group", async () => {
  const racing = {
    ...jira,
    updateIssue: async (ref, update) => {
      await jira.updateIssue(ref, update);
      if (update.comment) at("SW-2").status = "In Progress";
    },
  };
  const { lines } = await file(clean(), {}, racing);
  assert.equal(
    lines.at(-1),
    "Not grouped: SW-2 started while this was filed; it waits for the next group.",
  );
});

test("a group that triage ends while the ticket is filed stays ended", async () => {
  const racing = {
    ...jira,
    updateIssue: async (ref, update) => {
      await jira.updateIssue(ref, update);
      if (update.comment) at("SW-2").comments.push("Superseded (triage 2026-01-03): see SW-4.");
    },
  };
  const { lines } = await file(clean(), {}, racing);
  assert.equal(lines.at(-1), "Not grouped: SW-2's group ended while this was filed.");
  assert.match(at("SW-2").comments.at(-1), /^Superseded/);
});

test("a member the board's list lacks stays in the group while it is open", async () => {
  const lagging = {
    ...jira,
    listOpen: async (board) => (await jira.listOpen(board)).filter((i) => i.ref !== "SW-3"),
  };
  const { ref } = await file(clean(), {}, lagging);
  assert.match(at("SW-2").comments.at(-1), new RegExp(`SW-3.*${ref}`));

  const done = clean();
  done[2].status = "Done";
  await file(done);
  assert.doesNotMatch(at("SW-2").comments.at(-1), /SW-3/);
});

test("a newer group comment that dropped the ticket is merged once", async () => {
  let raced = false;
  const racing = {
    ...jira,
    updateIssue: async (ref, update) => {
      await jira.updateIssue(ref, update);
      if (update.comment && !raced) {
        raced = true;
        at("SW-2").comments.push(GROUP.replace("SW-3", "SW-3, SW-4"));
      }
    },
  };
  const { ref, lines } = await file(clean(), {}, racing);
  assert.match(lines.at(-1), new RegExp(`^Added ${ref} to SW-2's group`));
  assert.match((await report("--details")).out, new RegExp(`← SW-3, SW-4, ${ref}`));
});
