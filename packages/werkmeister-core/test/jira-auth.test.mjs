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
  // A read is display-safe: null, with the reason on `why`; a write throws.
  const why = [];
  assert.equal(await tracker.fetchIssue("SW-1", why), null);
  assert.match(
    why.join("; "),
    /no Jira API token for https:\/\/jory\.atlassian\.net.*: werkmeister project add jory$/,
  );
  await assert.rejects(
    tracker.updateIssue("SW-1", { comment: "x" }),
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

test("a placeholder env token falls through to the site's own token", (t) => {
  t.after(clearEnv);
  t.after(() => fs.rmSync(secrets, { force: true }));
  fs.writeFileSync(secrets, "JIRA_API_TOKEN_JORY_ATLASSIAN_NET=jory-tok\n");
  process.env.JIRA_BASE_URL = JORY.site;
  process.env.JIRA_EMAIL = "env@x.dev";
  process.env.JIRA_API_TOKEN = "PASTE_TOKEN_HERE";
  assert.deepEqual(jiraCredsFor(JORY), {
    baseUrl: JORY.site,
    email: JORY.email,
    token: "jory-tok",
  });
});

test("display callers degrade on a Jira project with no token", async (t) => {
  clearEnv();
  const cfg = process.env.WERKMEISTER_CONFIG_FILE;
  t.after(() => fs.rmSync(cfg, { force: true }));
  fs.writeFileSync(
    cfg,
    "projects:\n  acme:\n    tracker: { id: jira, site: acme.atlassian.net, email: me@acme.dev, project: AC }\n    default: true\n",
  );
  const { fetchIssueCard, buildIssueFormRequest } = await import("../dist/sandbox.js");
  assert.deepEqual(await fetchIssueCard("AC-1"), {
    ref: "AC-1",
    url: "https://acme.atlassian.net/browse/AC-1",
  });
  assert.deepEqual(await buildIssueFormRequest("AC-1"), {
    base: { issue_id: "AC-1" },
    prompt: null,
  });
});

// Persisted display caches name the project: the same key on another site is another issue.
test("issue cards and briefings are cached per project, not per ref alone", async (t) => {
  clearEnv();
  const cfg = process.env.WERKMEISTER_CONFIG_FILE;
  t.after(() => fs.rmSync(cfg, { force: true }));
  fs.writeFileSync(
    cfg,
    "projects:\n  acme:\n    tracker: { id: jira, site: acme.atlassian.net, email: me@acme.dev, project: AC }\n",
  );
  const { cacheSet } = await import("../dist/cache.js");
  const { fetchIssueCard } = await import("../dist/sandbox.js");
  await cacheSet("issue-card:AC-7", { ref: "AC-7", title: "another site's AC-7" });
  await cacheSet("issue-card:acme:AC-8", { ref: "AC-8", title: "acme's AC-8" });
  assert.equal((await fetchIssueCard("AC-7")).title, undefined);
  assert.equal((await fetchIssueCard("AC-8")).title, "acme's AC-8");
});
