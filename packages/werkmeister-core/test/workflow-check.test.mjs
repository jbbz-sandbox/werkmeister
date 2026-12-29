// SW-926: workflowProblems names each issue_statuses value and board.ready column the Jira
// project lacks, with the ones it has and the fix; no token or a failed read is a note, not a problem.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "workflow-check-"));
process.env.WERKMEISTER_CONFIG_FILE = path.join(dir, "config.yaml");
const { startFakeJira } = await import("../dist/fixture_fakes.js");
const { workflowProblems } = await import("../dist/workflow_check.js");
const { normalizeSite } = await import("../dist/projects.js");

// A default team-managed project: no In Review.
const jira = await startFakeJira(["To Do", "In Progress", "Done"]);
process.env.JIRA_BASE_URL = jira.url;
process.env.JIRA_EMAIL = "fixture@example.invalid";
process.env.JIRA_API_TOKEN = "fixture";
// The site as a parsed project holds it; jiraCredsFor matches it to JIRA_BASE_URL.
const site = normalizeSite(jira.url);
after(async () => {
  await jira.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const ps = (over = {}) => ({
  name: "ps",
  tracker: "jira",
  scope: { site, email: "fixture@example.invalid", project: "PS" },
  issueStatuses: {},
  default: false,
  repos: [],
  ...over,
});

test("a default status the workflow lacks is a problem naming it, the statuses there and the fix", async () => {
  const r = await workflowProblems(ps());
  assert.deepEqual(r.problems, [
    'projects.ps: issue_statuses.in_review "In Review" is not a status in Jira project PS ' +
      "(it has: To Do, In Progress, Done) — set it to one of those, or to null to skip that point",
  ]);
  assert.deepEqual(r.notes, []);
  assert.ok(jira.calls.includes("GET /rest/api/2/project/PS/statuses"));
});

test("a point set to null is not checked, and names match case-insensitively", async () => {
  const r = await workflowProblems(ps({ issueStatuses: { in_review: null, done: "done" } }));
  assert.deepEqual(r, { problems: [], notes: [] });
});

test("a board.ready column the board lacks is a problem naming the columns", async () => {
  const r = await workflowProblems(
    ps({ issueStatuses: { in_review: null }, board: { id: "7", ready: "Selected" } }),
  );
  assert.deepEqual(r.problems, [
    'projects.ps: board.ready "Selected" is not a column on board 7 ' +
      "(it has: Backlog, Ready, In Progress, Done) — set it to one of those",
  ]);
  const ok = await workflowProblems(
    ps({ issueStatuses: { in_review: null }, board: { id: "7", ready: "ready" } }),
  );
  assert.deepEqual(ok, { problems: [], notes: [] });
});

test("a board Jira can't read is a note, not a problem", async () => {
  const r = await workflowProblems(
    ps({ issueStatuses: { in_review: null }, board: { id: "8", ready: "Ready" } }),
  );
  assert.deepEqual(r.problems, []);
  assert.equal(r.notes.length, 1);
  assert.match(r.notes[0], /^projects\.ps: board not checked: Jira REST .* HTTP 404/);
});

test("no token for the site: skipped with a note, no call", async () => {
  const before = jira.calls.length;
  const r = await workflowProblems(
    ps({ scope: { site: "https://other.atlassian.net", email: "a@b.c", project: "PS" } }),
  );
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.notes, [
    "projects.ps: workflow not checked: no Jira API token for https://other.atlassian.net (werkmeister project add ps)",
  ]);
  assert.equal(jira.calls.length, before);
});

test("no project key: statuses skipped with a note", async () => {
  const r = await workflowProblems(ps({ scope: { site, email: "a@b.c" } }));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.notes, [
    "projects.ps: issue_statuses not checked: no Jira project key (tracker.project)",
  ]);
});

test("known_issues: a project Jira doesn't show, or one with no Done, is a problem; a failed read is a note (SW-1557)", async (t) => {
  const p = ps({ issueStatuses: { in_review: null }, knownIssues: "KI" });
  assert.deepEqual(await workflowProblems(p), { problems: [], notes: [] });
  assert.ok(jira.calls.includes("GET /rest/api/2/project/KI/statuses"));

  const real = globalThis.fetch;
  let answer;
  t.mock.method(globalThis, "fetch", (url, init) =>
    String(url).includes("/project/KI/") ? answer() : real(url, init),
  );
  answer = () => Response.json({ errorMessages: ["not found"] }, { status: 404 });
  assert.deepEqual(await workflowProblems(p), {
    problems: [`projects.ps: known_issues "KI" is not a Jira project you can see on ${site}`],
    notes: [],
  });
  answer = () => Response.json([{ statuses: [{ name: "Open" }, { name: "Closed" }] }]);
  assert.deepEqual((await workflowProblems(p)).problems, [
    'projects.ps: known_issues "KI" has no Done status (it has: Open, Closed) — add one to its workflow',
  ]);
  answer = () => Response.json({}, { status: 500 });
  const failed = await workflowProblems(p);
  assert.deepEqual(failed.problems, []);
  assert.match(
    failed.notes.join(),
    /^projects\.ps: known_issues not checked: Jira REST .* HTTP 500/,
  );
});

test("a GitHub project is not checked", async () => {
  const r = await workflowProblems({ ...ps(), tracker: "github", scope: { org: "acme" } });
  assert.deepEqual(r, { problems: [], notes: [] });
});
