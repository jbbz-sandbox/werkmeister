// Per-site Jira projects, optional scopes, and the token name a site's credential is filed under.

import assert from "node:assert/strict";
import { test } from "node:test";
import { withSandboxHome } from "./fixtures.mjs";

const { loadProjects, projectProblems, normalizeSite, jiraTokenName, isCatchAll } = await import(
  "../dist/projects.js"
);

const yaml = (await import("yaml")).default;
const cfg = (text) => yaml.parse(text);

test("jira projects need site and email; the key is optional", () =>
  withSandboxHome(
    () => {
      assert.deepEqual(projectProblems(), [
        "projects.noemail: tracker.email must be the Jira account email",
        "projects.nosite: tracker.site must be the Jira site URL",
      ]);
      const [p] = loadProjects();
      assert.equal(p.name, "ok");
      assert.deepEqual(p.scope, { site: "https://x.atlassian.net", email: "a@b.c" });
      assert.equal(isCatchAll(p), true);
    },
    {
      config: `projects:
  nosite: { tracker: { id: jira, project: SW } }
  noemail: { tracker: { id: jira, site: "https://x.atlassian.net", project: SW } }
  ok: { tracker: { id: jira, site: "https://X.atlassian.net/", email: a@b.c } }
`,
    },
  ));

test("github projects take org, repos, both or neither; a board needs org", () => {
  const c = cfg(`
projects:
  all: { tracker: { id: github } }
  some: { tracker: { id: github, repos: [a/b] } }
  board: { tracker: { id: github }, board: { id: 3, ready: Ready } }
`);
  assert.deepEqual(projectProblems(c), ["projects.board: board needs tracker.org"]);
  const [all, some] = loadProjects(c);
  assert.equal(isCatchAll(all), true);
  assert.equal(isCatchAll(some), false);
});

test("a keyed jira project is not a catch-all", () => {
  const [p] = loadProjects(
    cfg(`
projects:
  sw: { tracker: { id: jira, site: x.atlassian.net, email: a@b.c, project: sw } }
`),
  );
  assert.equal(p.scope.project, "SW");
  assert.equal(isCatchAll(p), false);
});

test("normalizeSite and jiraTokenName", () => {
  assert.equal(normalizeSite("jory.atlassian.net"), "https://jory.atlassian.net");
  assert.equal(normalizeSite("https://Jory.atlassian.net/"), "https://jory.atlassian.net");
  assert.equal(normalizeSite("http://jory.atlassian.net"), "https://jory.atlassian.net");
  assert.equal(normalizeSite("not a url"), null);
  assert.equal(
    jiraTokenName("https://jory-group.atlassian.net"),
    "JIRA_API_TOKEN_JORY_GROUP_ATLASSIAN_NET",
  );
});
