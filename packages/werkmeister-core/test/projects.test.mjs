// `projects:` in config.yaml (SW-104): each valid project loads; each invalid one is
// named with why, for `sandbox config --check`, and left out.

import assert from "node:assert/strict";
import { test } from "node:test";

const { loadProjects, projectProblems, projectRow } = await import("../dist/projects.js");

const yaml = (await import("yaml")).default;
const cfg = (text) => yaml.parse(text);

test("the documented example loads, sorted by name, keys upper-cased", () => {
  const c = cfg(`
projects:
  werkmeister:
    tracker: { id: jira, site: "https://x.atlassian.net", email: a@b.c, project: sw }
    board: { id: 42, ready: Selected for Development }
    issue_statuses: { in_review: In Review }
    repos: [werkmeister]
    default: true
  acme:
    tracker: { id: github, org: acme, repos: [acme/web, acme/api] }
`);
  assert.deepEqual(projectProblems(c), []);
  assert.deepEqual(loadProjects(c), [
    {
      name: "acme",
      tracker: "github",
      scope: { org: "acme", repos: ["acme/web", "acme/api"] },
      issueStatuses: {},
      default: false,
      repos: [],
    },
    {
      name: "werkmeister",
      tracker: "jira",
      scope: { site: "https://x.atlassian.net", email: "a@b.c", project: "SW" },
      board: { id: "42", ready: "Selected for Development" },
      issueStatuses: { in_review: "In Review" },
      default: true,
      repos: ["werkmeister"],
    },
  ]);
});

test("no projects: is no projects and no problems", () => {
  assert.deepEqual(loadProjects({}), []);
  assert.deepEqual(projectProblems({ overrides: { issue_tracker: "github" } }), []);
});

test("known_issues: a Jira key of another project, upper-cased; each other value is refused (SW-1557)", () => {
  const jira = (known, key = ", project: SW") =>
    cfg(
      `projects:\n  p: { tracker: { id: jira, site: "https://x.atlassian.net", email: a@b.c${key} }, known_issues: ${known} }`,
    );
  assert.deepEqual(projectProblems(jira("ki")), []);
  const [p] = loadProjects(jira("ki"));
  assert.equal(p.knownIssues, "KI");
  assert.equal(projectRow(p).knownIssues, "KI");
  // A project with no key of its own can have one too.
  assert.equal(loadProjects(jira("KI", ""))[0].knownIssues, "KI");
  for (const [c, why] of [
    [jira("sw"), "known_issues must be another project than tracker.project"],
    [jira("KI-1"), "known_issues must be a Jira project key (e.g. KI)"],
    [jira('""'), "known_issues must be a Jira project key (e.g. KI)"],
    [
      cfg("projects:\n  p: { tracker: { id: github, org: o }, known_issues: KI }"),
      "known_issues works only on a Jira project",
    ],
  ]) {
    assert.deepEqual(projectProblems(c), [`projects.p: ${why}`]);
    assert.deepEqual(loadProjects(c), []);
  }
});

test("each fault is named; only the valid project loads", () => {
  const c = cfg(`
projects:
  Bad_Name: { tracker: { id: jira, site: "https://x.atlassian.net", email: a@b.c, project: SW } }
  unknown: { tracker: { id: linear } }
  nokey: { tracker: { id: jira, site: "https://x.atlassian.net", email: a@b.c, project: "1" } }
  noorg: { tracker: { id: github }, board: { id: 1, ready: R } }
  badrepos: { tracker: { id: github, org: o, repos: [web] } }
  noready: { tracker: { id: jira, site: "https://x.atlassian.net", email: a@b.c, project: SW }, board: { id: 1 } }
  ok: { tracker: { id: jira, site: "https://x.atlassian.net", email: a@b.c, project: SW }, default: true }
  ok2: { tracker: { id: github, org: o }, default: true }
`);
  assert.deepEqual(projectProblems(c), [
    "projects.Bad_Name: name must be lowercase letters, digits and single hyphens",
    "projects.badrepos: tracker.repos must be a list of owner/repo",
    "projects.nokey: tracker.project must be a Jira project key (e.g. SW)",
    "projects.noorg: board needs tracker.org",
    "projects.noready: board needs both id and ready",
    "projects.unknown: tracker.id must be one of jira, github",
    "projects: only one project may set default: true (ok, ok2)",
  ]);
  assert.deepEqual(
    loadProjects(c).map((p) => p.name),
    ["ok", "ok2"],
  );
});

// SW-925: `repos:` on a project (not tracker.repos) names checkouts, on any tracker.
test("repos: a list of checkout names on Jira and GitHub; anything else is named", () => {
  const c = cfg(`
projects:
  ps:
    tracker: { id: jira, site: "https://x.atlassian.net", email: a@b.c, project: PS }
    repos: [code-practice-test, a.b_c]
  gh:
    tracker: { id: github, org: acme }
    repos: [web]
  none:
    tracker: { id: github }
  empty: { tracker: { id: github }, repos: [] }
  scalar: { tracker: { id: github }, repos: web }
  slash: { tracker: { id: github }, repos: [acme/web] }
  dots: { tracker: { id: github }, repos: [".."] }
`);
  const byName = Object.fromEntries(loadProjects(c).map((p) => [p.name, p.repos]));
  assert.deepEqual(byName, {
    empty: [],
    gh: ["web"],
    none: [],
    ps: ["code-practice-test", "a.b_c"],
  });
  const why = "repos must be a list of repo names (checkouts under repos_root)";
  assert.deepEqual(projectProblems(c), [
    `projects.dots: ${why}`,
    `projects.scalar: ${why}`,
    `projects.slash: ${why}`,
  ]);
});

test("group_cap: a positive integer sets groupCap; absent sets no key; anything else is named", () => {
  const c = cfg(`
projects:
  six: { tracker: { id: github }, group_cap: 6 }
  unset: { tracker: { id: github } }
  zero: { tracker: { id: github }, group_cap: 0 }
  word: { tracker: { id: github }, group_cap: x }
  half: { tracker: { id: github }, group_cap: 1.5 }
`);
  const byName = Object.fromEntries(loadProjects(c).map((p) => [p.name, p]));
  assert.equal(byName.six.groupCap, 6);
  assert.equal("groupCap" in byName.unset, false);
  const why = "group_cap must be a positive integer";
  assert.deepEqual(projectProblems(c), [
    `projects.half: ${why}`,
    `projects.word: ${why}`,
    `projects.zero: ${why}`,
  ]);
});
