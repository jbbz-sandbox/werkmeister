// SW-1597: <standards_dir>/.werkmeister/projects.yaml under each person's config.yaml, and no writer copies it there.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import YAML from "yaml";
import { withSandboxHome } from "./fixtures.mjs";

const { incompleteNames, loadProjects, projectProblems } = await import("../dist/projects.js");
const {
  addProject,
  completeProject,
  incompleteProject,
  projectRaw,
  removeProject,
  setDefaultProject,
} = await import("../dist/projects_write.js");
const { syncProjectSignIns } = await import("../dist/machine_setup.js");
const { projectsStep } = await import("../dist/migrate.js");
const { configPath } = await import("../dist/config.js");
const { collectingReporter, withReporter } = await import("../dist/reporter.js");

const SITE = "https://acme.atlassian.net";
const SW = `projects:
  sw:
    tracker: { id: jira, site: acme.atlassian.net, project: SW }
    board: { id: 42, ready: Selected }
    issue_statuses: { in_review: Reviewing, done: Shipped }
    repos: [werkmeister, standards]
    group_cap: 15
`;
const GH = "projects:\n  web:\n    tracker: { id: github, org: acme }\n";

/** Run *fn* with *shared* as the organization's projects.yaml (null: no file) and *own* as the rest of config.yaml. */
const withShared = (shared, own, fn) =>
  withSandboxHome((home) => {
    const org = path.join(home, "org");
    const file = path.join(org, ".werkmeister", "projects.yaml");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (shared !== null) fs.writeFileSync(file, shared);
    fs.writeFileSync(
      path.join(home, "config.yaml"),
      `version: 1\npaths:\n  workspaces_root: ${home}/ws\noverrides:\n  standards_dir: ${org}\n${own}`,
    );
    return fn({ home, file });
  });

/** The projects: a writer left in config.yaml, which must be the temp home's. */
const stored = (home) => {
  assert.ok(configPath().startsWith(home + path.sep), configPath());
  return YAML.parse(fs.readFileSync(configPath(), "utf8")).projects;
};

test("an email is all a shared Jira project needs", () =>
  withShared(SW, "projects:\n  sw: { tracker: { email: a@b.c } }\n", () => {
    assert.deepEqual(projectProblems(), []);
    assert.deepEqual(loadProjects(), [
      {
        name: "sw",
        tracker: "jira",
        scope: { site: SITE, email: "a@b.c", project: "SW" },
        board: { id: "42", ready: "Selected" },
        issueStatuses: { in_review: "Reviewing", done: "Shipped" },
        default: false,
        repos: ["werkmeister", "standards"],
        groupCap: 15,
      },
    ]);
  }));

test("known_issues is read from the shared file, and a write to config.yaml doesn't copy it (SW-1557)", () =>
  withShared(
    `${SW}    known_issues: KI\n`,
    "projects:\n  sw: { tracker: { email: a@b.c } }\n",
    ({ home }) => {
      assert.equal(loadProjects()[0].knownIssues, "KI");
      setDefaultProject("sw");
      assert.deepEqual(stored(home), { sw: { tracker: { email: "a@b.c" }, default: true } });
      assert.equal(loadProjects()[0].knownIssues, "KI");
    },
  ));

test("a field in config.yaml wins; the other shared fields stay; a list replaces, a null status counts as set", () =>
  withShared(
    SW,
    `projects:
  sw:
    tracker: { email: a@b.c, project: OPS }
    board: { ready: Next }
    issue_statuses: { in_review: null }
    repos: [mine]
    default: true
`,
    () => {
      const [p] = loadProjects();
      assert.deepEqual(p.scope, { site: SITE, email: "a@b.c", project: "OPS" });
      assert.deepEqual(p.board, { id: "42", ready: "Next" });
      assert.deepEqual(p.issueStatuses, { in_review: null, done: "Shipped" });
      assert.deepEqual(p.repos, ["mine"]);
      assert.equal(p.groupCap, 15);
      assert.equal(p.default, true);
    },
  ));

test("a person's project of the same name on another tracker is left alone", () =>
  withShared(SW, "projects:\n  sw: { tracker: { id: github } }\n", () => {
    assert.deepEqual(projectProblems(), []);
    const [p] = loadProjects();
    assert.equal(p.tracker, "github");
    assert.equal(p.board, undefined);
  }));

const refused = (shared, key) =>
  withShared(shared, "projects:\n  mine: { tracker: { id: github } }\n", ({ file }) => {
    assert.deepEqual(projectProblems(), [
      `shared projects refused: ${file}: ${key} is not allowed there (no emails, default or secrets)`,
    ]);
    // The person's own projects still load, and nothing shared does.
    assert.deepEqual(
      loadProjects().map((p) => p.name),
      ["mine"],
    );
  });

test("projects.yaml with an email key is refused, naming the key", () =>
  refused(
    "projects:\n  sw: { tracker: { id: jira, site: a.atlassian.net, email: a@b.c } }\n",
    "projects.sw.tracker.email",
  ));

test("projects.yaml with an email as a value is refused, and the value is not printed", () =>
  refused(
    "projects:\n  sw: { tracker: { id: jira, site: 'https://me@acme.com:pw@a.atlassian.net' } }\n",
    "projects.sw.tracker.site",
  ));

test("projects.yaml with a default is refused, naming the key", () =>
  refused(
    "projects:\n  web: { tracker: { id: github }, default: true }\n",
    "projects.web.default",
  ));

test("projects.yaml with a secret-looking key is refused at any depth, naming the key", async () => {
  await refused(
    "projects:\n  sw: { tracker: { id: jira, api_token: hunter2 } }\n",
    "projects.sw.tracker.api_token",
  );
  await refused(`jira:\n  password: hunter2\n${GH}`, "jira.password");
});

test("a project may be called auth-service: only its fields are checked", () =>
  withShared("projects:\n  auth-service: { tracker: { id: github } }\n", "", () => {
    assert.deepEqual(projectProblems(), []);
    assert.equal(loadProjects()[0].name, "auth-service");
  }));

test("a file that doesn't parse is refused without quoting it; one with no projects: says so", async () => {
  // The parser quotes the value of the last two in the first line of its message.
  for (const [line, where] of [
    ["  sw: { token: hunter2", " (line 3)"],
    ["  token: |hunter2", " (line 2)"],
    ["  token: *hunter2", ""],
  ])
    await withShared(`projects:\n${line}\n`, "", ({ file }) =>
      assert.deepEqual(projectProblems(), [
        `shared projects refused: ${file}: not valid YAML${where}`,
      ]),
    );
  await withShared("sw: { tracker: { id: github } }\n", "", () =>
    assert.match(projectProblems()[0], /needs a top-level projects: map$/),
  );
});

test("a shared project the person has not completed names what is missing and the command", () =>
  withShared(SW, "", async ({ file }) => {
    const why = `tracker.email must be the Jira account email (shared in ${file}; run: werkmeister project add sw)`;
    assert.deepEqual(projectProblems(), [`projects.sw: ${why}`]);
    assert.deepEqual(loadProjects(), []);
    assert.deepEqual(incompleteNames(), ["sw"]);
    // Setup's step gives the command once.
    assert.deepEqual(await syncProjectSignIns(), [
      { label: "project sw", ok: false, optional: true, detail: why },
    ]);
  }));

test("no projects.yaml, or one with everything commented out, changes nothing", async () => {
  const own =
    "projects:\n  web: { tracker: { id: github, org: acme } }\n  bad: { tracker: { id: jira } }\n";
  for (const shared of [null, "# projects:\n", "projects:\n"])
    await withShared(shared, own, () => {
      assert.deepEqual(projectProblems(), ["projects.bad: tracker.site must be the Jira site URL"]);
      assert.deepEqual(
        loadProjects().map((p) => p.name),
        ["web"],
      );
    });
});

test("add stores only what the shared entry lacks, however the shared value is spelled", () =>
  withShared(SW, "", ({ home }) => {
    const p = addProject(
      "sw",
      projectRaw({ jiraSite: SITE, email: "a@b.c", key: "sw", boardId: "42", ready: "Next" }, true),
      { token: "tok1" },
    );
    assert.equal(p.scope.site, SITE);
    assert.deepEqual(stored(home), {
      sw: { tracker: { email: "a@b.c" }, board: { ready: "Next" }, default: true },
    });
    assert.match(
      fs.readFileSync(path.join(home, "secrets.env"), "utf8"),
      /JIRA_API_TOKEN_ACME_ATLASSIAN_NET=tok1/,
    );
    assert.throws(() => addProject("sw", projectRaw({ email: "a@b.c" }, true)), /already exists/);
  }));

test("complete stores only the email", () =>
  withShared(SW, "", ({ home }) => {
    assert.deepEqual(incompleteProject("sw"), {});
    completeProject("sw", { tracker: { email: "a@b.c" } });
    assert.deepEqual(stored(home), { sw: { tracker: { email: "a@b.c" }, default: true } });
    assert.equal(incompleteProject("sw"), null);
  }));

test("default on a shared project stores the default alone", () =>
  withShared(GH, "projects:\n  mine: { tracker: { id: github }, default: true }\n", ({ home }) => {
    setDefaultProject("web");
    assert.deepEqual(stored(home), { mine: { tracker: { id: "github" } }, web: { default: true } });
    assert.equal(loadProjects().find((p) => p.name === "web").default, true);
    assert.throws(() => setDefaultProject("nope"), /no project nope/);
  }));

test("a bare `web:` in config.yaml sets nothing: the shared project loads and can be the default", () =>
  withShared(GH, "projects:\n  web:\n", ({ home }) => {
    assert.deepEqual(projectProblems(), []);
    assert.equal(loadProjects()[0].scope.org, "acme");
    setDefaultProject("web");
    assert.deepEqual(stored(home), { web: { default: true } });
  }));

test("remove drops the person's settings only, and names the shared file for a project they hold nothing of", () =>
  withShared(SW, "projects:\n  sw: { tracker: { email: a@b.c } }\n", async ({ home, file }) => {
    const reporter = collectingReporter();
    await withReporter(reporter, async () => removeProject("sw"));
    assert.ok(reporter.text().includes(`still shared in ${file}`), reporter.text());
    assert.deepEqual(stored(home), {});
    assert.throws(
      () => removeProject("sw"),
      (e) => e.message === `project sw comes from ${file}, not config.yaml; remove it there`,
    );
  }));

test("migration takes the shared site over jira:'s, files the token under it, and stores neither", () =>
  withShared(
    SW,
    "projects:\n  sw: { tracker: { id: jira, email: a@b.c }, default: true }\njira:\n  email: old@b.c\n  api_token: tok1\n",
    ({ home }) => {
      const step = projectsStep(false);
      assert.equal(step.ok, true, step.detail);
      assert.deepEqual(stored(home), {
        sw: { tracker: { id: "jira", email: "a@b.c" }, default: true },
      });
      assert.match(
        fs.readFileSync(path.join(home, "secrets.env"), "utf8"),
        /JIRA_API_TOKEN_ACME_ATLASSIAN_NET=tok1/,
      );
    },
  ));

test("migration makes no main for a machine whose projects are all shared, or whose shared file is refused", async () => {
  for (const shared of [GH, "projects:\n  web: { tracker: { id: github }, default: true }\n"])
    await withShared(shared, "", ({ home }) => {
      const ws = path.join(home, "ws", "feat", ".werkmeister");
      fs.mkdirSync(ws, { recursive: true });
      fs.writeFileSync(path.join(ws, "workspace.yml"), "feature: feat\nproject: web\n");
      assert.equal(projectsStep(false).changed, false);
      assert.equal(stored(home), undefined);
    });
});
