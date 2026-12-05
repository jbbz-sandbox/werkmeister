// projectsStep: the old machine-wide tracker (`overrides.issue_tracker`, `jira:`, `JIRA_API_TOKEN`,
// `overrides.issue_statuses`) becomes per-project config, and every workspace records its project.
// Each test seeds a temp home: config.yaml, secrets.env and workspaces under its workspaces_root.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import YAML from "yaml";
import { withSandboxHome } from "./fixtures.mjs";

const { projectsStep } = await import("../dist/migrate.js");

for (const k of Object.keys(process.env))
  if (/^(JIRA_|WERKMEISTER_WORKSPACES)/.test(k)) delete process.env[k];

const SITE = "https://jory-group.atlassian.net";
const SITE_TOKEN = "JIRA_API_TOKEN_JORY_GROUP_ATLASSIAN_NET";

/** Seed *home*: config.yaml (with workspaces_root), secrets.env, and each workspace → its workspace.yml body. */
function seed(home, { config, secrets = "", workspaces = {} }) {
  const root = path.join(home, "ws");
  fs.writeFileSync(
    path.join(home, "config.yaml"),
    `version: 1\npaths:\n  workspaces_root: ${root}\n${config}`,
  );
  if (secrets) fs.writeFileSync(path.join(home, "secrets.env"), secrets);
  for (const [name, yml] of Object.entries(workspaces)) {
    fs.mkdirSync(path.join(root, name, ".werkmeister"), { recursive: true });
    fs.writeFileSync(
      path.join(root, name, ".werkmeister", "workspace.yml"),
      `feature: ${name}\n${yml}`,
    );
  }
}

const cfgOf = (home) => YAML.parse(fs.readFileSync(path.join(home, "config.yaml"), "utf8"));
const secretsOf = (home) => fs.readFileSync(path.join(home, "secrets.env"), "utf8");
const wsOf = (home, name) =>
  YAML.parse(fs.readFileSync(path.join(home, "ws", name, ".werkmeister", "workspace.yml"), "utf8"));

/** Every file under *dir* → its bytes, for "nothing written" checks. */
function snapshot(dir) {
  const out = {};
  for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (e.isFile())
      out[path.relative(dir, path.join(e.parentPath, e.name))] = fs.readFileSync(
        path.join(e.parentPath, e.name),
        "utf8",
      );
  }
  return out;
}

const AUTHOR = {
  config: `jira:
  base_url: ${SITE}/
  email: jay@example.com
overrides:
  issue_tracker: jira
  werkmeister_issues_project: SW
projects:
  werkmeister:
    tracker: { id: jira, project: SW }
    default: true
`,
  secrets: "OTHER=1\nJIRA_API_TOKEN=tok-old\n",
  workspaces: { a: "issue_id: SW-1\n" },
};

test("the author's machine: site, email and token move to the project; the workspace is stamped; no main", () =>
  withSandboxHome((home) => {
    seed(home, AUTHOR);
    const step = projectsStep(false);
    assert.equal(step.label, "config projects");
    assert.equal(step.ok, true);
    const cfg = cfgOf(home);
    assert.deepEqual(cfg.projects.werkmeister.tracker, {
      id: "jira",
      project: "SW",
      site: SITE,
      email: "jay@example.com",
    });
    assert.equal(cfg.projects.main, undefined);
    assert.equal(cfg.jira, undefined);
    assert.equal(cfg.overrides.issue_tracker, undefined);
    assert.equal(cfg.overrides.werkmeister_issues_project, "SW");
    const secrets = secretsOf(home);
    assert.match(secrets, new RegExp(`^${SITE_TOKEN}=tok-old$`, "m"));
    assert.doesNotMatch(secrets, /^JIRA_API_TOKEN=/m);
    assert.match(secrets, /^OTHER=1$/m);
    assert.equal(wsOf(home, "a").project, "werkmeister");
    assert.doesNotMatch(step.detail, /tok-old/);
  }));

test("idempotent: a second run reports no change and writes nothing; checkOnly writes nothing", () =>
  withSandboxHome((home) => {
    seed(home, AUTHOR);
    const before = snapshot(home);
    const check = projectsStep(true);
    assert.match(check.detail, /would/);
    assert.deepEqual(snapshot(home), before, "checkOnly wrote something");
    projectsStep(false);
    const after = snapshot(home);
    const again = projectsStep(false);
    assert.equal(again.ok, true);
    assert.equal(again.detail, "nothing to migrate");
    assert.equal(projectsStep(true).detail, "nothing to migrate");
    assert.deepEqual(snapshot(home), after);
  }));

test("no projects: (GitHub): creates main, the default, with the old statuses; every workspace is stamped main", () =>
  withSandboxHome((home) => {
    seed(home, {
      config: `overrides:
  issue_tracker: github
  issue_statuses: { in_review: Review }
  issue_done_status: Shipped
`,
      workspaces: { a: "issue_id: acme/web#3\n", b: "", c: "project: gone\n" },
    });
    const step = projectsStep(false);
    assert.equal(step.ok, true);
    const cfg = cfgOf(home);
    assert.deepEqual(cfg.projects.main, {
      tracker: { id: "github" },
      issue_statuses: { in_review: "Review", done: "Shipped" },
      default: true,
    });
    assert.deepEqual(cfg.overrides, {});
    assert.equal(wsOf(home, "a").project, "main");
    assert.equal(wsOf(home, "b").project, "main");
    // A workspace that names a project is never changed, even one no longer in projects:.
    assert.equal(wsOf(home, "c").project, "gone");
  }));

test("a workspace outside every scope, with a default: main is created (not default) and stamped", () =>
  withSandboxHome((home) => {
    seed(home, {
      config: `overrides:
  issue_tracker: github
projects:
  acme:
    tracker: { id: github, org: acme }
    default: true
`,
      workspaces: { in: "issue_id: acme/web#3\n", out: "issue_id: other/x#1\n", none: "" },
    });
    projectsStep(false);
    const cfg = cfgOf(home);
    assert.deepEqual(cfg.projects.main, { tracker: { id: "github" } });
    assert.equal(cfg.projects.acme.default, true);
    assert.equal(wsOf(home, "in").project, "acme");
    assert.equal(wsOf(home, "out").project, "main");
    // No issue ref: the default project.
    assert.equal(wsOf(home, "none").project, "acme");
  }));

test("a Jira machine with no jira: block: main is created and stamped, and the detail names project add", () =>
  withSandboxHome((home) => {
    seed(home, {
      config: "overrides:\n  issue_tracker: jira\n",
      workspaces: { a: "issue_id: AB-1\n" },
    });
    const step = projectsStep(false);
    assert.equal(step.ok, true);
    assert.deepEqual(cfgOf(home).projects.main, { tracker: { id: "jira" }, default: true });
    assert.equal(wsOf(home, "a").project, "main");
    assert.match(step.detail, /`werkmeister project add main`/);
  }));

test("projects already complete, both tokens equal: only the old keys and the old token go", () =>
  withSandboxHome((home) => {
    const projects = `projects:
  personal-stuff:
    tracker: { id: jira, site: "${SITE}", email: jay@example.com, project: PS }
    issue_statuses: { in_review: null }
  werkmeister:
    tracker: { id: jira, site: "${SITE}", email: jay@example.com, project: SW }
    default: true
`;
    seed(home, {
      config: `jira:\n  base_url: ${SITE}\n  email: jay@example.com\noverrides:\n  issue_tracker: jira\n  werkmeister_issues_project: SW\n${projects}`,
      secrets: `JIRA_API_TOKEN=tok-same\n${SITE_TOKEN}=tok-same\n`,
      workspaces: { sw: "issue_id: SW-9\nproject: werkmeister\n", ps: "issue_id: PS-2\n" },
    });
    const step = projectsStep(false);
    const cfg = cfgOf(home);
    assert.deepEqual(cfg.projects, YAML.parse(projects).projects);
    assert.deepEqual(cfg.overrides, { werkmeister_issues_project: "SW" });
    assert.equal(cfg.jira, undefined);
    assert.equal(secretsOf(home), `${SITE_TOKEN}=tok-same\n`);
    assert.equal(wsOf(home, "ps").project, "personal-stuff");
    assert.doesNotMatch(step.detail, /tok-same/);
  }));

test("a site token that differs from JIRA_API_TOKEN: both are kept and the detail says so", () =>
  withSandboxHome((home) => {
    seed(home, {
      config: `jira:\n  base_url: ${SITE}\n  email: jay@example.com\nprojects:\n  werkmeister:\n    tracker: { id: jira, site: "${SITE}", email: jay@example.com, project: SW }\n    default: true\n`,
      secrets: `JIRA_API_TOKEN=old\n${SITE_TOKEN}=new\n`,
    });
    const step = projectsStep(false);
    assert.equal(secretsOf(home), `JIRA_API_TOKEN=old\n${SITE_TOKEN}=new\n`);
    assert.match(step.detail, new RegExp(`kept JIRA_API_TOKEN.*differs from ${SITE_TOKEN}`));
    assert.doesNotMatch(step.detail, /\bold\b|\bnew\b/);
  }));

test("a token still in config.yaml's jira: block moves to the site's name", () =>
  withSandboxHome((home) => {
    seed(home, {
      config: `jira:\n  base_url: ${SITE}\n  email: jay@example.com\n  api_token: in-yaml\n`,
      workspaces: { a: "issue_id: AB-1\n" },
    });
    projectsStep(false);
    assert.equal(secretsOf(home), `${SITE_TOKEN}=in-yaml\n`);
    assert.deepEqual(cfgOf(home).projects.main, {
      tracker: { id: "jira", site: SITE, email: "jay@example.com" },
      default: true,
    });
    assert.doesNotMatch(fs.readFileSync(path.join(home, "config.yaml"), "utf8"), /in-yaml/);
  }));

test("a ref two specific scopes hold is not stamped; the detail names the workspace and the fix", () =>
  withSandboxHome((home) => {
    seed(home, {
      config: `overrides:
  issue_tracker: github
projects:
  acme:
    tracker: { id: github, org: acme }
    default: true
  web:
    tracker: { id: github, repos: [acme/web] }
`,
      workspaces: { both: "issue_id: acme/web#3\n" },
    });
    const step = projectsStep(false);
    assert.equal(wsOf(home, "both").project, undefined);
    assert.match(step.detail, /both/);
    assert.match(step.detail, /project: in its workspace\.yml or pass --project/);
  }));

test("a jira: api_token that differs from the site's token is kept as JIRA_API_TOKEN, not dropped", () =>
  withSandboxHome((home) => {
    seed(home, {
      config: `jira:\n  base_url: ${SITE}\n  email: jay@example.com\n  api_token: in-yaml\nprojects:\n  werkmeister:\n    tracker: { id: jira, site: "${SITE}", email: jay@example.com, project: SW }\n    default: true\n`,
      secrets: `${SITE_TOKEN}=new\n`,
    });
    projectsStep(false);
    assert.equal(secretsOf(home), `${SITE_TOKEN}=new\nJIRA_API_TOKEN=in-yaml\n`);
    assert.equal(cfgOf(home).jira, undefined);
  }));

test("an existing main (from an earlier run) is stamped to and left as it is; old keys still go", () =>
  withSandboxHome((home) => {
    const main = "projects:\n  main:\n    tracker: { id: jira }\n    default: true\n";
    seed(home, {
      config: `overrides:\n  issue_tracker: jira\n${main}`,
      workspaces: { a: "issue_id: AB-1\n" },
    });
    const step = projectsStep(false);
    assert.equal(step.ok, true, step.detail);
    assert.equal(wsOf(home, "a").project, "main");
    assert.deepEqual(cfgOf(home).projects, YAML.parse(main).projects);
    assert.deepEqual(cfgOf(home).overrides, {});
  }));

test("an existing main on another tracker is refused, and nothing is written", () =>
  withSandboxHome((home) => {
    seed(home, {
      config:
        "overrides:\n  issue_tracker: jira\nprojects:\n  main:\n    tracker: { id: github }\n",
      workspaces: { a: "issue_id: AB-1\n" },
    });
    const before = snapshot(home);
    const step = projectsStep(false);
    assert.equal(step.ok, false);
    assert.match(step.detail, /main/);
    assert.deepEqual(snapshot(home), before);
  }));

test("notes for the person (differing tokens) are not changes: changed is false and they repeat", () =>
  withSandboxHome((home) => {
    seed(home, {
      config: `projects:\n  werkmeister:\n    tracker: { id: jira, site: "${SITE}", email: jay@example.com, project: SW }\n    default: true\n`,
      secrets: `JIRA_API_TOKEN=old\n${SITE_TOKEN}=new\n`,
    });
    const step = projectsStep(true);
    assert.equal(step.changed, false);
    assert.match(step.detail, /kept JIRA_API_TOKEN/);
    assert.equal(projectsStep(false).changed, false);
  }));

test(
  "a stamp that fails is named (ok:false), the old keys stay, and the next run retries it",
  // SW-1450: the failure comes from chmod, which root ignores (the workspace container runs as root).
  {
    skip: process.getuid?.() === 0 && "root ignores file modes, so the stamp can't be made to fail",
  },
  () =>
    withSandboxHome((home) => {
      seed(home, {
        config: "overrides:\n  issue_tracker: github\n",
        workspaces: { bad: "issue_id: acme/web#1\n", good: "issue_id: acme/web#2\n" },
      });
      const dot = path.join(home, "ws", "bad", ".werkmeister");
      fs.chmodSync(path.join(dot, "workspace.yml"), 0o400);
      fs.chmodSync(dot, 0o500);
      let step;
      try {
        step = projectsStep(false);
      } finally {
        fs.chmodSync(dot, 0o700);
        fs.chmodSync(path.join(dot, "workspace.yml"), 0o600);
      }
      assert.equal(step.ok, false);
      assert.match(step.detail, /bad/);
      assert.equal(cfgOf(home).overrides.issue_tracker, "github");
      assert.equal(cfgOf(home).projects.main.tracker.id, "github");
      assert.equal(wsOf(home, "good").project, "main");
      const retry = projectsStep(false);
      assert.equal(retry.ok, true, retry.detail);
      assert.equal(wsOf(home, "bad").project, "main");
      assert.equal(cfgOf(home).overrides.issue_tracker, undefined);
    }),
);

test("an unreadable workspace.yml is named in the detail", () =>
  withSandboxHome((home) => {
    seed(home, {
      config: "overrides:\n  issue_tracker: github\n",
      workspaces: { broken: "issue_id: [\n" },
    });
    const step = projectsStep(false);
    assert.match(step.detail, /broken/);
  }));
