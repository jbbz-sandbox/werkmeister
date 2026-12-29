// SW-104: a lookup lands in the recorded or named project, else the project whose scope
// holds the text's ref (specific beats catch-all), else the default, else the only one.
// There is no machine-wide tracker: when none fits, it is a ProjectError.

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { cloneOrigins, withSandboxHome } from "./fixtures.mjs";

const it = await import("../dist/issue_tracker.js");
const { issueStatuses } = await import("../dist/issue_status.js");
const { wizardPrompts } = await import("../dist/workspace_prompts.js");

const TWO = `overrides:
  issue_statuses: { in_review: Peer Review }
projects:
  acme:
    tracker: { id: github, org: acme }
    issue_statuses: { in_review: "status: review" }
  werkmeister:
    tracker: { id: jira, site: "https://x.atlassian.net", email: a@b.c, project: SW }
`;

test("refs resolve to the project whose scope holds them; outside every scope, an error", () =>
  withSandboxHome(
    () => {
      assert.equal(it.resolveProject({ text: "SW-104" }).name, "werkmeister");
      assert.equal(it.issueTracker({ text: "SW-104" }).id, "jira");
      assert.equal(it.resolveProject({ text: "Refs: acme/web#3" }).name, "acme");
      assert.equal(it.issueTracker({ text: "acme/web#3" }).id, "github");
      // Two projects, no default: a ref outside both scopes fits none.
      assert.throws(() => it.issueTracker({ text: "OTHER-1" }), it.ProjectError);
      assert.equal(it.issueTrackerOrNull({ text: "OTHER-1" }), null);
      assert.equal(it.projectFor({ text: "other/web#3" }), null);
      // A named project wins over the text; its org completes a bare repo#n.
      assert.equal(it.issueTracker({ project: "acme" }).parseRef("web#3"), "acme/web#3");
      assert.equal(
        it.issueTracker({ project: "acme", text: "SW-1" }).url("acme/web#3"),
        "https://github.com/acme/web/issues/3",
      );
      assert.equal(it.projectOf({ project: " acme " }), "acme");
      assert.equal(it.projectOf(null), "");
    },
    { config: TWO },
  ));

const site = (name, host, key, more = "") =>
  `  ${name}:\n    tracker: { id: jira, site: "https://${host}.atlassian.net", email: a@b.c${key ? `, project: ${key}` : ""} }\n${more}`;
const KI = "    known_issues: KI\n";
const resolved = (config, text) =>
  withSandboxHome(() => it.resolveProject({ text }).name, { config: `projects:\n${config}` });

test("a known-issues ref resolves to the project that names the key, not the default or a catch-all (SW-1557)", async () => {
  const main = site("main", "a", "MA", "    default: true\n");
  const sw = site("sw", "b", "SW", KI);
  assert.equal(await resolved(main + sw, "KI-5"), "sw");
  assert.equal(await resolved(main + sw + site("wide", "c"), "KI-5"), "sw");
  assert.equal(await resolved(main + sw, "KIX-5"), "main");
  // A project that tracks the key itself wins.
  assert.equal(await resolved(main + sw + site("own", "c", "KI"), "KI-5"), "own");
  // Two projects on one site can share it.
  assert.equal(await resolved(sw + site("app", "b", "AP", KI), "KI-5"), "app");
  const def = site("zed", "b", "ZD", `${KI}    default: true\n`);
  assert.equal(await resolved(sw + site("app", "b", "AP", KI) + def, "KI-5"), "zed");
  await assert.rejects(
    async () => resolved(sw + site("app", "a", "AP", KI), "KI-5"),
    /KI is the known_issues of projects on more than one site \(app, sw\); run this in a workspace of one of them/,
  );
});

test("a project named but not configured is an error naming project add", () =>
  withSandboxHome(
    () => {
      assert.throws(
        () => it.issueTracker({ project: "gone", text: "SW-1" }),
        /project "gone" is not in projects:.*werkmeister project add$/,
      );
      assert.equal(it.issueTrackerOrNull({ project: "gone" }), null);
    },
    { config: TWO },
  ));

test("a specific scope beats a catch-all; a catch-all takes what no key holds", () =>
  withSandboxHome(
    () => {
      assert.equal(it.resolveProject({ text: "AC-3" }).name, "acme");
      assert.equal(it.resolveProject({ text: "ZZ-1" }).name, "main");
      assert.equal(it.resolveProject().name, "main");
    },
    {
      config: `projects:
  acme: { tracker: { id: jira, site: a.atlassian.net, email: a@b.c, project: AC } }
  main: { tracker: { id: jira, site: a.atlassian.net, email: a@b.c }, default: true }
`,
    },
  ));

test("the same key on two sites is ambiguous: --project picks", () =>
  withSandboxHome(
    () => {
      assert.throws(() => it.resolveProject({ text: "SW-1" }), /SW-1.*(sw-a|sw-b).*--project/);
      assert.throws(() => it.resolveProject({ text: "SW-1" }), { ambiguous: true });
      assert.throws(() => it.resolveProject({ text: "OTHER-1", project: "nope" }), {
        ambiguous: false,
      });
      assert.equal(it.resolveProject({ project: "sw-b", text: "SW-1" }).name, "sw-b");
    },
    {
      config: `projects:
  sw-a: { tracker: { id: jira, site: a.atlassian.net, email: a@b.c, project: SW }, default: true }
  sw-b: { tracker: { id: jira, site: b.atlassian.net, email: a@b.c, project: SW } }
`,
    },
  ));

// Two `default: true` is a config problem (projectProblems): no default at all, in resolveProject and defaultProject alike.
test("two default projects: neither is the default, and the error names the problem", () =>
  withSandboxHome(
    () => {
      assert.equal(it.defaultProject(), null);
      assert.throws(
        () => it.resolveProject(),
        /only one project may set default: true \(acme, werkmeister\)/,
      );
      assert.equal(it.projectFor(), null);
      // A ref a scope holds still resolves.
      assert.equal(it.resolveProject({ text: "SW-1" }).name, "werkmeister");
    },
    {
      config: `projects:
  acme:
    tracker: { id: jira, site: "https://a.atlassian.net", email: a@b.c }
    default: true
  werkmeister:
    tracker: { id: jira, site: "https://x.atlassian.net", email: a@b.c, project: SW }
    default: true
`,
    },
  ));

test("no projects: commands fail naming project add; display gets null", () =>
  withSandboxHome(
    () => {
      assert.throws(() => it.issueTracker({ text: "X-1" }), /werkmeister project add$/);
      assert.throws(() => it.issueTracker(), it.ProjectError);
      assert.equal(it.issueTrackerOrNull({ text: "X-1" }), null);
      assert.equal(it.issueLink({ ISSUE_ID: "X-1" })?.[1], null);
      assert.equal(it.projectForIssue(""), null);
      assert.throws(() => it.projectForIssue("X-1"), /werkmeister project add$/);
      assert.throws(() => it.projectForIssue("", "acme"), /werkmeister project add$/);
    },
    { config: "overrides:\n  issue_tracker: github\n" },
  ));

test("statuses come only from the project, never overrides.issue_statuses", () =>
  withSandboxHome(
    () => {
      const acme = issueStatuses({ project: "acme" });
      assert.equal(acme.in_review, "status: review");
      assert.equal(acme.in_progress, "status: in progress");
      assert.equal(acme.done, "closed");
      assert.equal(issueStatuses({ text: "SW-9" }).in_review, "In Review");
    },
    { config: TWO },
  ).then(() =>
    withSandboxHome(() => assert.equal(issueStatuses({ text: "X-1" }).in_review, "In Review"), {
      config: `overrides:
  issue_statuses: { in_review: Peer Review }
  issue_review_status: Peer Review
projects:
  main: { tracker: { id: jira, site: a.atlassian.net, email: a@b.c } }
`,
    }),
  ));

test("projectForIssue: named, else scope, else default; refuses what doesn't fit", () =>
  withSandboxHome(
    () => {
      assert.equal(it.projectForIssue("SW-9")?.name, "werkmeister");
      assert.equal(it.projectForIssue("acme/web#3")?.name, "acme");
      assert.equal(it.projectForIssue("", "acme")?.name, "acme");
      assert.equal(it.projectForIssue(""), null);
      assert.throws(() => it.projectForIssue("OTHER-1"), /OTHER-1.*acme, werkmeister/);
      assert.throws(
        () => it.projectForIssue("SW-9", "acme"),
        /SW-9 isn't a GitHub issue in project acme \(e\.g\. owner\/repo#12\)/,
      );
      assert.throws(() => it.projectForIssue("SW-9", "gone"), /project "gone" is not in projects:/);
    },
    { config: TWO },
  ));

test("projectForIssue: the default project takes a ref no scope holds, if its tracker does", () =>
  withSandboxHome(
    () => {
      assert.equal(it.projectForIssue("OTHER-1")?.name, "werkmeister");
      assert.throws(() => it.projectForIssue("other/web#3"), /isn't a Jira issue in project/);
    },
    {
      config: `projects:
  acme: { tracker: { id: github, org: acme } }
  werkmeister: { tracker: { id: jira, site: "https://x.atlassian.net", email: a@b.c, project: SW }, default: true }
`,
    },
  ));

test("werkmeisterIssuesScope: the project with that key, else the default Jira project", () =>
  withSandboxHome(
    () =>
      assert.deepEqual(it.werkmeisterIssuesScope(), {
        site: "https://b.atlassian.net",
        email: "b@b.c",
        project: "SW",
      }),
    {
      config: `overrides: { werkmeister_issues_project: sw }
projects:
  main: { tracker: { id: jira, site: a.atlassian.net, email: a@b.c }, default: true }
  sw: { tracker: { id: jira, site: b.atlassian.net, email: b@b.c, project: SW } }
`,
    },
  ).then(() =>
    withSandboxHome(
      () =>
        assert.deepEqual(it.werkmeisterIssuesScope(), {
          site: "https://a.atlassian.net",
          email: "a@b.c",
          project: "SW",
        }),
      {
        config: `overrides: { werkmeister_issues_project: SW }
projects:
  main: { tracker: { id: jira, site: a.atlassian.net, email: a@b.c }, default: true }
`,
      },
    ),
  ));

test("githubIssueRepos: an org with no repos is the registry repos that org owns", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "org-repos-"));
  const root = cloneOrigins(path.join(dir, "repos"), { web: "acme/web", api: "other-co/api" });
  const services = path.join(dir, "services.yaml");
  writeFileSync(services, "services: {}\nrepos:\n  web: {}\n  api: {}\n");
  return withSandboxHome(
    () => assert.deepEqual(it.githubIssueRepos({ org: "acme" }), ["acme/web"]),
    { config: `paths:\n  repos_root: ${root}\noverrides:\n  services_yaml: ${services}\n` },
  );
});

test("prompts: a project choice after the issue only when projects exist", async () => {
  await withSandboxHome(
    () => {
      const prompts = wizardPrompts();
      const keys = prompts.map((p) => p.key);
      assert.equal(keys.indexOf("project"), keys.indexOf("issue_id") + 1);
      const project = prompts.find((p) => p.key === "project");
      assert.deepEqual(project.choicesFn(), ["acme", "werkmeister"]);
      assert.equal(project.defaultFn(""), "", "no default: true project");
      const issue = prompts.find((p) => p.key === "issue_id");
      assert.equal(issue.pattern, undefined, "the tracker isn't known before the project");
      assert.equal(issue.placeholder, "owner/repo#12 or PROJ-123");
    },
    { config: TWO },
  );
  await withSandboxHome(
    () => {
      const prompts = wizardPrompts();
      assert.ok(!prompts.some((p) => p.key === "project"));
      assert.match(
        prompts.find((p) => p.key === "issue_id").placeholder,
        /PROJ-123.*owner\/repo#12/,
      );
    },
    { config: "" },
  );
});

// SW-925: `repos:` maps checkouts to a project for a workspace no issue ref decides.
const MAPPED = `projects:
  ps:
    tracker: { id: jira, site: "https://x.atlassian.net", email: a@b.c, project: PS }
    repos: [code-practice-test, demo-repo]
  werkmeister:
    tracker: { id: jira, site: "https://x.atlassian.net", email: a@b.c, project: SW }
    repos: [werkmeister]
    default: true
  twice:
    tracker: { id: github, org: acme }
    repos: [shared]
  also:
    tracker: { id: github, org: other }
    repos: [shared]
`;

test("projectForRepos: the mapped project; none when unmapped; more than one is an error naming each", () =>
  withSandboxHome(
    () => {
      assert.equal(it.projectForRepos([]), null);
      assert.equal(it.projectForRepos(["unmapped"]), null);
      assert.equal(it.projectForRepos(["code-practice-test"]).name, "ps");
      assert.equal(it.projectForRepos(["unmapped", "code-practice-test", "demo-repo"]).name, "ps");
      assert.throws(
        () => it.projectForRepos(["code-practice-test", "werkmeister", "unmapped"]),
        (e) =>
          e instanceof it.ProjectError &&
          e.message ===
            "repos map to more than one project (code-practice-test → ps, werkmeister → werkmeister); pass --project <name>",
      );
      assert.throws(
        () => it.projectForRepos(["shared"]),
        /\(shared → also\/twice\); pass --project/,
      );
    },
    { config: MAPPED },
  ));

test("create spec: project after repos, defaulting to the repos' mapped project unless an issue or project is given", async () => {
  const { workspacePromptSpec, repoProjectDefault } = await import("../dist/workspace_prompts.js");
  await withSandboxHome(
    () => {
      const keyOrder = (r) => workspacePromptSpec(tmpdir(), r).prompts.map((p) => p.key);
      const projectOf = (r) =>
        workspacePromptSpec(tmpdir(), r).prompts.find((p) => p.key === "project").default;
      const keys = keyOrder({});
      const after = keys.includes("repos") ? "repos" : "services";
      assert.equal(keys.indexOf("project"), keys.indexOf(after) + 1);
      assert.equal(projectOf({ repos: "code-practice-test" }), "ps");
      // The services' repos count: frontend lives in demo-repo.
      assert.equal(repoProjectDefault({ services: "frontend" }), "ps");
      assert.equal(projectOf({}), "werkmeister", "unmapped: the default project");
      assert.equal(repoProjectDefault({ repos: "code-practice-test", issue_id: "SW-1" }), "");
      assert.equal(repoProjectDefault({ repos: "code-practice-test", project: "werkmeister" }), "");
      assert.equal(repoProjectDefault({ repos: "shared" }), "", "a conflict is create's to report");
    },
    { config: MAPPED },
  );
});
