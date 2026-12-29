// SW-104 acceptance: a project with a board lists that board's ready items in
// board order; without a board, the scope's open issues. Jira is a stubbed
// fetch, GitHub a fake gh: nothing leaves the machine.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { githubTracker } from "../dist/issue_trackers/github.js";
import { jiraTracker } from "../dist/issue_trackers/jira.js";
import { withFakeGh, withSandboxHome } from "./fixtures.mjs";

// Credentials come from the temp home's secrets.env, never the developer's shell.
for (const k of ["JIRA_BASE_URL", "JIRA_EMAIL", "JIRA_API_TOKEN"]) delete process.env[k];

const SCOPE = { site: "https://x.atlassian.net", email: "a@b.c", project: "SW" };
const withJiraToken = (fn) =>
  withSandboxHome(async (home) => {
    fs.writeFileSync(path.join(home, "secrets.env"), "JIRA_API_TOKEN_X_ATLASSIAN_NET=tok\n");
    return fn();
  });

const issue = (key, status) => ({ key, fields: { summary: `t ${key}`, status: { name: status } } });

/** Jira REST stub: a board with To Do / Ready / Done, issues in a non-alphabetical rank; records each URL. */
function stubJira() {
  const calls = [];
  globalThis.fetch = async (url) => {
    const u = decodeURIComponent(String(url).replace("https://x.atlassian.net", ""));
    calls.push(u);
    if (u.includes("/configuration"))
      return Response.json({
        columnConfig: {
          columns: [
            { name: "To Do", statuses: [{ id: "1" }] },
            { name: "Ready", statuses: [{ id: "10" }, { id: "11" }] },
            { name: "Done", statuses: [{ id: "3" }] },
          ],
        },
      });
    return Response.json({
      issues: [issue("SW-7", "Ready"), issue("SW-2", "Ready"), issue("SW-5", "Selected")],
    });
  };
  return calls;
}

const ghCalls = (bin) => {
  const f = path.join(path.dirname(bin), "calls");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n") : [];
};

test("Jira board: the ready column's issues in board rank", () =>
  withJiraToken(async () => {
    const calls = stubJira();
    const ready = await jiraTracker(SCOPE, "sw").listReady({ id: "42", ready: "ready" });
    assert.deepEqual(
      ready.map((i) => i.ref),
      ["SW-7", "SW-2", "SW-5"],
    );
    assert.equal(ready[0].url, "https://x.atlassian.net/browse/SW-7");
    assert.equal(calls[0], "/rest/agile/1.0/board/42/configuration");
    assert.ok(
      calls[1].startsWith("/rest/agile/1.0/board/42/issue?jql=status in (10,11)&"),
      calls[1],
    );
  }));

test("Jira board without the ready column: the error names its columns", () =>
  withJiraToken(async () => {
    stubJira();
    await assert.rejects(
      jiraTracker(SCOPE, "sw").listReady({ id: "42", ready: "Next" }),
      /board 42 has no "Next" column \(it has: To Do, Ready, Done\)/,
    );
  }));

test("Jira, no board: next-wave's JQL over the project", () =>
  withJiraToken(async () => {
    const calls = stubJira();
    await jiraTracker(SCOPE, "sw").listReady();
    assert.ok(
      calls[0].startsWith(
        '/rest/api/2/search/jql?jql=project = SW AND statusCategory = "To Do" ORDER BY priority DESC, rank ASC&',
      ),
      calls[0],
    );
  }));

test("Jira search: open issues only, or closed ones too for known issues (SW-1557)", () =>
  withJiraToken(async () => {
    const calls = stubJira();
    const tracker = jiraTracker(SCOPE, "sw");
    await tracker.searchOpen("a OR b");
    await tracker.searchOpen("a OR b", { closed: true });
    const jql = calls.map((c) => c.replace(/^.*\?jql=|&.*$/g, ""));
    assert.deepEqual(jql, [
      'project = SW AND statusCategory != Done AND text ~ "a OR b" ORDER BY updated DESC',
      'project = SW AND text ~ "a OR b" ORDER BY updated DESC',
    ]);
  }));

// SW-1577: SW's board held 119 To Do issues, so a lead labelled for a machine sat past the first 100.
test("Jira: ready work past the first page is listed, with a board and without; search stays at one page", () =>
  withJiraToken(async () => {
    const calls = [];
    globalThis.fetch = async (url) => {
      const u = new URL(String(url));
      calls.push(u.pathname);
      if (u.pathname.endsWith("/configuration"))
        return Response.json({
          columnConfig: { columns: [{ name: "Ready", statuses: [{ id: "10" }] }] },
        });
      const second = u.searchParams.get("startAt") === "2" || u.searchParams.has("nextPageToken");
      return Response.json({
        total: 3,
        ...(second ? {} : { nextPageToken: "p=2" }),
        issues: second
          ? [issue("SW-3", "Ready")]
          : [issue("SW-1", "Ready"), issue("SW-2", "Ready")],
      });
    };
    const tracker = jiraTracker(SCOPE, "sw");
    const refs = (issues) => issues.map((i) => i.ref);
    assert.deepEqual(refs(await tracker.listReady({ id: "42", ready: "Ready" })), [
      "SW-1",
      "SW-2",
      "SW-3",
    ]);
    assert.deepEqual(refs(await tracker.listReady()), ["SW-1", "SW-2", "SW-3"]);
    calls.length = 0;
    assert.deepEqual(refs(await tracker.searchOpen("x")), ["SW-1", "SW-2"]);
    assert.equal(calls.length, 1);
  }));

test("Jira without a token for its site: listing ready work names the fix", () =>
  withSandboxHome(async () => {
    await assert.rejects(
      jiraTracker(SCOPE, "sw").listReady(),
      /project sw: no Jira API token for https:\/\/x\.atlassian\.net.*werkmeister project add sw/,
    );
  }));

const item = (number, status, type = "Issue") => ({
  status,
  content: {
    type,
    number,
    repository: "acme/web",
    title: `t ${number}`,
    url: `https://github.com/acme/web/issues/${number}`,
  },
});

test("GitHub board: only Ready issues, in the order the board returns", () =>
  withSandboxHome(() =>
    withFakeGh(
      {
        items: [
          item(9, "Ready"),
          item(4, "In progress"),
          item(2, "Ready"),
          item(5, "Ready", "PullRequest"),
        ],
      },
      async (bin) => {
        const ready = await githubTracker({ org: "acme" }).listReady({ id: "3", ready: "ready" });
        assert.deepEqual(
          ready.map((i) => i.ref),
          ["acme/web#9", "acme/web#2"],
        );
        assert.deepEqual(ghCalls(bin), [
          'project item-list 3 --owner acme --format json --limit 200 --query status:"ready"',
        ]);
      },
    ),
  ));

test("GitHub, no board: open issues of each scoped repo, sorted by repo", () =>
  withSandboxHome(() =>
    withFakeGh({ issues: [{ number: 1, title: "a", url: "u", labels: [] }] }, async (bin) => {
      const ready = await githubTracker({
        org: "acme",
        repos: ["acme/web", "acme/api"],
      }).listReady();
      assert.deepEqual(
        ready.map((i) => i.ref),
        ["acme/api#1", "acme/web#1"],
      );
      assert.deepEqual(
        ghCalls(bin)
          .map((c) => c.split(" ").slice(0, 4).join(" "))
          .sort(),
        ["issue list -R acme/api", "issue list -R acme/web"],
      );
    }),
  ));
