// SW-1304: assignIssue gives an issue to the signed-in user, leaves one someone else holds, and
// reads the assignee back (never a search). Jira runs against the fixture's fake Jira, GitHub
// against its fake gh: no real tracker is called.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { withFakeGh } from "./fixtures.mjs";

const { startFakeJira } = await import("../dist/fixture_fakes.js");
const { jiraTracker } = await import("../dist/issue_trackers/jira.js");
const { githubTracker } = await import("../dist/issue_trackers/github.js");

const fake = await startFakeJira();
process.env.JIRA_BASE_URL = fake.url;
process.env.JIRA_EMAIL = "a@b.c";
process.env.JIRA_API_TOKEN = "tok";
const { normalizeSite } = await import("../dist/projects.js");
const jira = jiraTracker({ site: normalizeSite(fake.url) }, "test");
const writes = () => fake.calls.filter((c) => c.startsWith("PUT "));

test("Jira: an unassigned issue is assigned and read back", async () => {
  fake.calls.length = 0;
  assert.deepEqual(await jira.assignIssue("SW-700"), {
    ref: "SW-700",
    outcome: "assigned",
    assignee: "Fixture Me",
  });
  assert.equal(fake.calls[0], "GET /rest/api/3/myself");
  assert.deepEqual(writes(), ['PUT /rest/api/3/issue/SW-700/assignee {"accountId":"acct-me"}']);
  assert.ok(
    !fake.calls.some((c) => c.includes("search")),
    "verified by reading the issue, not a search",
  );
  assert.equal(fake.calls.at(-1), "GET /rest/api/2/issue/SW-700");
});

test("Jira: an issue already yours is not written again", async () => {
  fake.calls.length = 0;
  assert.equal((await jira.assignIssue("SW-700")).outcome, "already");
  assert.deepEqual(writes(), []);
});

test("Jira: an issue held by someone else is reported, not reassigned", async () => {
  fake.calls.length = 0;
  assert.deepEqual(await jira.assignIssue("SW-598"), {
    ref: "SW-598",
    outcome: "kept",
    assignee: "Someone Else",
  });
  assert.deepEqual(writes(), []);
});

test("Jira: a write that does not land is an error, not a success", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const p = new URL(String(url)).pathname;
    if (p.endsWith("/myself"))
      return Response.json({ accountId: "acct-me", displayName: "Fixture Me" });
    if (init.method === "PUT") return new Response(null, { status: 204 });
    return Response.json({ key: "SW-701", fields: { assignee: null } });
  };
  try {
    await assert.rejects(jira.assignIssue("SW-701"), /not assigned to you after the write/);
  } finally {
    globalThis.fetch = real;
  }
});

const ghCalls = (bin) =>
  fs
    .readFileSync(path.join(path.dirname(bin), "calls"), "utf8")
    .trim()
    .split("\n");

test("GitHub: an unassigned issue is assigned with --add-assignee and read back", async () => {
  await withFakeGh({ issue: { assignees: [] } }, async (bin) => {
    assert.deepEqual(await githubTracker().assignIssue("o/app#1"), {
      ref: "o/app#1",
      outcome: "assigned",
      assignee: "octo",
    });
    const calls = ghCalls(bin);
    assert.ok(calls.includes("api user --jq .login"));
    assert.ok(calls.includes("issue edit 1 -R o/app --add-assignee octo"));
    assert.equal(calls.at(-1), "issue view 1 -R o/app --json assignees");
  });
});

test("GitHub: an issue already yours is not edited", async () => {
  await withFakeGh({ issue: { assignees: [{ login: "octo" }] } }, async (bin) => {
    assert.equal((await githubTracker().assignIssue("o/app#1")).outcome, "already");
    assert.ok(!ghCalls(bin).some((c) => c.startsWith("issue edit")));
  });
});

test("GitHub: an issue held by someone else is reported, not reassigned", async () => {
  await withFakeGh({ issue: { assignees: [{ login: "alice" }] } }, async (bin) => {
    assert.deepEqual(await githubTracker().assignIssue("o/app#1"), {
      ref: "o/app#1",
      outcome: "kept",
      assignee: "alice",
    });
    assert.ok(!ghCalls(bin).some((c) => c.startsWith("issue edit")));
  });
});

test.after(() => fake.close());
