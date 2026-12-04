// Jira credentials are per project site: the token is JIRA_API_TOKEN_<SITE> in secrets.env, and the
// JIRA_* env override applies only to the site it names. No token fails naming the project, the
// site and `werkmeister project add`; there is no Atlassian MCP fallback.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const { jiraCredsFor, missingJiraAuth } = await import("../dist/jira_auth.js");
const { jiraTracker } = await import("../dist/issue_trackers/jira.js");
const { startFakeJira } = await import("../dist/fixture_fakes.js");
const { normalizeSite } = await import("../dist/projects.js");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jira-auth-"));
process.env.WERKMEISTER_CONFIG_FILE = path.join(dir, "config.yaml");
const secrets = path.join(dir, "secrets.env");
const JORY = { site: "https://jory.atlassian.net", email: "me@jory.dev", project: "SW" };
const clearEnv = () => {
  for (const k of ["JIRA_BASE_URL", "JIRA_EMAIL", "JIRA_API_TOKEN"]) delete process.env[k];
};

test("jiraCredsFor reads the site's token from secrets.env", (t) => {
  clearEnv();
  t.after(() => fs.rmSync(secrets, { force: true }));
  fs.writeFileSync(
    secrets,
    "JIRA_API_TOKEN=machine-tok\nJIRA_API_TOKEN_JORY_ATLASSIAN_NET=jory-tok\n",
  );
  assert.deepEqual(jiraCredsFor(JORY), {
    baseUrl: "https://jory.atlassian.net",
    email: "me@jory.dev",
    token: "jory-tok",
  });
});

test("the env override wins for its own site and is ignored for another", (t) => {
  t.after(clearEnv);
  fs.writeFileSync(secrets, "JIRA_API_TOKEN_JORY_ATLASSIAN_NET=jory-tok\n");
  t.after(() => fs.rmSync(secrets, { force: true }));
  process.env.JIRA_EMAIL = "env@x.dev";
  process.env.JIRA_API_TOKEN = "env-tok";
  process.env.JIRA_BASE_URL = "https://jory.atlassian.net/";
  assert.deepEqual(jiraCredsFor(JORY), {
    baseUrl: "https://jory.atlassian.net",
    email: "env@x.dev",
    token: "env-tok",
  });
  process.env.JIRA_BASE_URL = "https://other.atlassian.net";
  assert.equal(jiraCredsFor(JORY).token, "jory-tok");
  assert.equal(jiraCredsFor({ ...JORY, site: "https://none.atlassian.net" }), null);
});

test("no token: null, and the tracker fails naming the project, site and the fix", async () => {
  clearEnv();
  assert.equal(jiraCredsFor(JORY), null);
  assert.equal(jiraCredsFor({}), null);
  assert.match(missingJiraAuth("jory", JORY.site), /jory/);
  const tracker = jiraTracker(JORY, "jory");
  await assert.rejects(
    tracker.fetchIssue("SW-1"),
    /no Jira API token for https:\/\/jory\.atlassian\.net.*: werkmeister project add jory$/,
  );
  assert.deepEqual(await tracker.checkAuth(), {
    ok: false,
    reason: "no API token for https://jory.atlassian.net",
    fix: "werkmeister project add jory",
  });
});

test("a project on the fake Jira's site fetches an issue over REST", async (t) => {
  const fake = await startFakeJira();
  t.after(() => fake.close());
  t.after(clearEnv);
  process.env.JIRA_BASE_URL = fake.url;
  process.env.JIRA_EMAIL = "a@b.c";
  process.env.JIRA_API_TOKEN = "tok";
  const scope = { site: normalizeSite(fake.url), email: "a@b.c", project: "SW" };
  const issue = await jiraTracker(scope, "fake").fetchIssue("SW-2");
  assert.equal(issue.ref, "SW-2");
  assert.ok(fake.calls.includes("GET /rest/api/2/issue/SW-2"));
});
