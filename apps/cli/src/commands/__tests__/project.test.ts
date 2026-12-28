import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import YAML from "yaml";

// `werkmeister project`: real config.yaml and secrets.env in a temp home; prompts and Jira's /myself stubbed.
// An answer list is used up in order: a re-asked question gets the next one.
const s = vi.hoisted(() => ({
  asked: [] as string[],
  answers: {} as Record<string, string | string[]>,
  offered: {} as Record<string, string[]>,
}));
vi.mock("../../lib/wizard.js", () => {
  const answer = (label: string, dflt: string) => {
    s.asked.push(label);
    const a = s.answers[label];
    return (Array.isArray(a) ? a.shift() : a) ?? dflt;
  };
  return {
    prompt: async (label: string, dflt = "", opts: { secret?: boolean } = {}) => {
      // A token is never echoed: every token question must be a secret prompt.
      if (/token/i.test(label) && !opts.secret) throw new Error(`${label}: not a secret prompt`);
      return answer(label, dflt);
    },
    promptOne: async (field: { label: string }, dflt: string, choices: string[]) => {
      s.offered[field.label] = choices;
      return answer(field.label, dflt);
    },
    confirm: async (_label: string, fallback: boolean) => fallback,
  };
});
const { run } = await import("../project.js");
const { run: configRun } = await import("../config.js");
const { collectingReporter, withReporter } = await import("werkmeister-core/reporter");

let home: string;
let out: string[];
let myself: string[];
let boardsStatus: number;
const prev = { ...process.env };
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "project-cmd-"));
  fs.writeFileSync(
    path.join(home, "config.yaml"),
    `version: 1\npaths:\n  workspaces_root: ${path.join(home, "ws")}\n`,
  );
  process.env.WERKMEISTER_CONFIG_FILE = path.join(home, "config.yaml");
  process.env.HOME = path.join(home, "home");
  for (const k of ["JIRA_BASE_URL", "JIRA_EMAIL", "JIRA_API_TOKEN"]) delete process.env[k];
  Object.assign(s, { asked: [], answers: {}, offered: {} });
  out = [];
  myself = [];
  boardsStatus = 200;
  vi.spyOn(console, "log").mockImplementation((m: string) => out.push(m));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    myself.push(`${url} ${(init.headers as Record<string, string>).Authorization}`);
    const ok = (init.headers as Record<string, string>).Authorization.endsWith(
      Buffer.from("a@acme.com:good").toString("base64"),
    );
    if (!ok) return new Response("Unauthorized", { status: 401 });
    // SW-924's board pick: two boards, and board 9's columns.
    if (url.includes("/rest/agile/1.0/board?"))
      return new Response(
        JSON.stringify({
          values: [
            { id: 7, name: "PS board", type: "kanban" },
            { id: 9, name: "PS sprints", type: "scrum" },
          ],
        }),
        { status: boardsStatus },
      );
    if (url.endsWith("/rest/agile/1.0/board/9/configuration"))
      return new Response(
        JSON.stringify({ columnConfig: { columns: [{ name: "To Do" }, { name: "Ready" }] } }),
      );
    // SW-926: --check compares issue_statuses' defaults with these.
    if (url.endsWith("/rest/api/2/project/PS/statuses"))
      return new Response(
        JSON.stringify([
          {
            name: "Task",
            statuses: ["To Do", "In Progress", "In Review", "Done"].map((name) => ({ name })),
          },
        ]),
      );
    return new Response('{"emailAddress":"a@acme.com"}');
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  process.env = { ...prev };
  fs.rmSync(home, { recursive: true, force: true });
});

const TOKEN_LABEL = /token/i;
const jira = (name: string, key: string, extra: Record<string, unknown> = {}) =>
  run({
    action: "add",
    name,
    jiraSite: "acme.atlassian.net",
    email: "a@acme.com",
    key,
    repo: [],
    ...extra,
  });
const secrets = () => fs.readFileSync(path.join(home, "secrets.env"), "utf8");
const signIns = () => myself.filter((l) => l.includes("/rest/api/3/myself"));

it("asks for a site's token once, checks it live, and a second project on the site doesn't ask", async () => {
  s.answers = { "Jira API token for https://acme.atlassian.net": "good" };
  await jira("acme", "AC");
  expect(s.asked.filter((l) => TOKEN_LABEL.test(l))).toHaveLength(1);
  // The add's --check report reads the project's statuses after the sign-in (SW-926).
  expect(myself).toEqual([
    `https://acme.atlassian.net/rest/api/3/myself Basic ${Buffer.from("a@acme.com:good").toString("base64")}`,
    `https://acme.atlassian.net/rest/api/2/project/AC/statuses Basic ${Buffer.from("a@acme.com:good").toString("base64")}`,
  ]);
  expect(secrets()).toContain("JIRA_API_TOKEN_ACME_ATLASSIAN_NET=good");
  await jira("other", "OT");
  expect(s.asked.filter((l) => TOKEN_LABEL.test(l))).toHaveLength(1);
  expect(signIns()).toHaveLength(1);
});

it("a token Jira refuses saves nothing and names the command", async () => {
  s.answers = { "Jira API token for https://acme.atlassian.net": "bad" };
  await expect(jira("acme", "AC")).rejects.toThrow(/401.*werkmeister project add acme$/s);
  expect(fs.existsSync(path.join(home, "secrets.env"))).toBe(false);
  expect(fs.readFileSync(path.join(home, "config.yaml"), "utf8")).not.toContain("acme:");
});

it("list --json gives each project's shape; --default moves the default", async () => {
  s.answers = { "Jira API token for https://acme.atlassian.net": "good" };
  await jira("acme", "AC");
  await run({
    action: "add",
    name: "web",
    githubOrg: "acme",
    repo: ["acme/web"],
    boardId: "7",
    ready: "Ready",
    default: true,
  });
  out = [];
  await run({ action: "list", json: true });
  expect(JSON.parse(out.join("\n"))).toEqual([
    {
      name: "acme",
      tracker: "jira",
      site: "https://acme.atlassian.net",
      email: "a@acme.com",
      key: "AC",
      default: false,
    },
    {
      name: "web",
      tracker: "github",
      org: "acme",
      repos: ["acme/web"],
      board: { id: "7", ready: "Ready" },
      default: true,
    },
  ]);
});

it("env prints a Jira project's credentials single-quoted, and refuses a GitHub one", async () => {
  s.answers = { "Jira API token for https://acme.atlassian.net": "good" };
  await jira("acme", "AC");
  fs.appendFileSync(path.join(home, "secrets.env"), "JIRA_API_TOKEN_ACME_ATLASSIAN_NET=it's\n");
  await run({ action: "add", name: "web", githubOrg: "acme", repo: [] });
  out = [];
  await run({ action: "env", name: "acme" });
  expect(out).toEqual([
    "export JIRA_BASE_URL='https://acme.atlassian.net'",
    "export JIRA_EMAIL='a@acme.com'",
    "export JIRA_API_TOKEN='it'\\''s'",
  ]);
  await expect(run({ action: "env", name: "web" })).rejects.toThrow(/GitHub/);
});

it("remove refuses while a workspace uses the project and lists it", async () => {
  await run({ action: "add", name: "web", githubOrg: "acme", repo: [] });
  const ws = path.join(home, "ws", "feat-one", ".werkmeister");
  fs.mkdirSync(ws, { recursive: true });
  fs.writeFileSync(path.join(ws, "workspace.yml"), "project: web\n");
  await expect(run({ action: "remove", name: "web" })).rejects.toThrow(/feat-one/);
  fs.rmSync(path.join(home, "ws"), { recursive: true });
  await run({ action: "remove", name: "web" });
  out = [];
  await run({ action: "list", json: true });
  expect(JSON.parse(out.join("\n"))).toEqual([]);
});

const TOKEN = "Jira API token for https://acme.atlassian.net";
const config = () => fs.readFileSync(path.join(home, "config.yaml"), "utf8");

it("add of an existing Jira project whose site has no token asks for the token only, and saves only it", async () => {
  s.answers = { [TOKEN]: "good" };
  await jira("acme", "AC");
  fs.writeFileSync(path.join(home, "secrets.env"), "");
  const before = config();
  s.asked = [];
  s.answers = { [TOKEN]: "bad" };
  await expect(run({ action: "add", name: "acme", repo: [] })).rejects.toThrow(
    /401.*werkmeister project add acme$/s,
  );
  expect(secrets()).toBe("");
  s.answers = { [TOKEN]: "good" };
  await run({ action: "add", name: "acme", repo: [] });
  expect(s.asked).toEqual([TOKEN, TOKEN]);
  expect(secrets()).toContain("JIRA_API_TOKEN_ACME_ATLASSIAN_NET=good");
  expect(config()).toBe(before);
});

it("add of an existing project with a token, or on GitHub, refuses before asking anything", async () => {
  s.answers = { [TOKEN]: "good" };
  await jira("acme", "AC");
  await run({ action: "add", name: "web", githubOrg: "acme", repo: [] });
  s.asked = [];
  for (const name of ["acme", "web"])
    await expect(run({ action: "add", name, repo: [] })).rejects.toThrow(/already exists/);
  expect(s.asked).toEqual([]);
  expect(signIns()).toHaveLength(1);
});

it("add of an incomplete project (a migrated main) asks only what is missing and keeps the rest", async () => {
  fs.appendFileSync(
    path.join(home, "config.yaml"),
    "projects:\n  main:\n    tracker:\n      id: jira\n    issue_statuses:\n      done: Shipped\n    default: true\n",
  );
  s.answers = {
    "Jira site, e.g. acme.atlassian.net": "acme.atlassian.net",
    "Jira account email": "a@acme.com",
    [TOKEN]: "good",
  };
  await run({ action: "add", name: "main", repo: [] });
  expect(s.asked).toEqual([
    "Jira site, e.g. acme.atlassian.net",
    "Jira account email",
    "Jira project key, e.g. SW (blank: the whole site)",
    TOKEN,
  ]);
  expect(myself).toHaveLength(1);
  expect(secrets()).toContain("JIRA_API_TOKEN_ACME_ATLASSIAN_NET=good");
  out = [];
  await run({ action: "list", json: true });
  expect(JSON.parse(out.join("\n"))).toEqual([
    {
      name: "main",
      tracker: "jira",
      site: "https://acme.atlassian.net",
      email: "a@acme.com",
      default: true,
    },
  ]);
  expect(config()).toMatch(/issue_statuses:\n\s+done: Shipped/);
  // Complete now, with a token: a second add refuses.
  await expect(run({ action: "add", name: "main", repo: [] })).rejects.toThrow(/already exists/);
});

it("completing a project keeps its key and asks only for the token when the rest is there", async () => {
  fs.appendFileSync(
    path.join(home, "config.yaml"),
    "projects:\n  main:\n    tracker:\n      id: jira\n      site: acme.atlassian.net\n      project: SW\n",
  );
  s.answers = { "Jira account email": "a@acme.com", [TOKEN]: "good" };
  await run({ action: "add", name: "main", repo: [] });
  expect(s.asked).toEqual(["Jira account email", TOKEN]);
  out = [];
  await run({ action: "list", json: true });
  expect(JSON.parse(out.join("\n"))[0]).toMatchObject({ name: "main", key: "SW" });
});

it("the tracker answer is trimmed and lower-cased", async () => {
  s.answers = {
    "Issue tracker: jira or github": " GitHub ",
    "GitHub org (blank: none)": "acme",
  };
  await run({ action: "add", name: "web", repo: [] });
  out = [];
  await run({ action: "list", json: true });
  expect(JSON.parse(out.join("\n"))[0]).toMatchObject({
    name: "web",
    tracker: "github",
    org: "acme",
  });
});

it("removing the default project warns that none is now, naming the command", async () => {
  await run({ action: "add", name: "api", githubOrg: "acme", repo: [] });
  await run({ action: "add", name: "web", githubOrg: "acme", repo: [] });
  const reporter = collectingReporter();
  await withReporter(reporter, () => run({ action: "remove", name: "api" }));
  expect(reporter.text()).toMatch(/No project is the default now.*werkmeister project default web/);
});

// The incomplete main migration leaves is reachable without editing YAML: remove it, or make another the default.
it("remove and default work on an incomplete project (a migrated main)", async () => {
  fs.appendFileSync(
    path.join(home, "config.yaml"),
    "projects:\n  main:\n    tracker:\n      id: jira\n    default: true\n  web:\n    tracker: { id: github, org: acme }\n",
  );
  const defaults = () =>
    Object.entries(YAML.parse(config()).projects)
      .filter(([, p]) => (p as { default?: boolean }).default)
      .map(([n]) => n);
  await run({ action: "default", name: "web" });
  expect(defaults()).toEqual(["web"]);
  await run({ action: "default", name: "main" });
  expect(defaults()).toEqual(["main"]);
  const reporter = collectingReporter();
  await withReporter(reporter, () => run({ action: "remove", name: "main" }));
  expect(config()).not.toMatch(/main:/);
  expect(reporter.text()).toMatch(/No project is the default now.*werkmeister project default web/);
});

// SW-924: the interactive Jira add picks the board and ready column from what Jira lists.
const PS_ANSWERS = () => ({
  "Jira site, e.g. acme.atlassian.net": "acme.atlassian.net",
  "Jira account email": "a@acme.com",
  "Jira project key, e.g. SW (blank: the whole site)": "PS",
  [TOKEN]: "good",
  "Board id (blank: none)": "9",
  "Board column that means ready to start": ["Doing", "ready"],
});

it("an interactive Jira add offers the project's boards and columns and writes the picks", async () => {
  s.answers = PS_ANSWERS();
  await run({ action: "add", name: "ps", repo: [] });
  expect(s.offered["Board id (blank: none)"]).toEqual(["7", "9", "none"]);
  expect(s.offered["Board column that means ready to start"]).toEqual(["To Do", "Ready"]);
  expect(myself.map((m) => m.split(" ")[0])).toEqual([
    "https://acme.atlassian.net/rest/api/3/myself",
    "https://acme.atlassian.net/rest/agile/1.0/board?maxResults=50&projectKeyOrId=PS",
    "https://acme.atlassian.net/rest/agile/1.0/board/9/configuration",
    // SW-926: the add's --check report compares the statuses and the picked column.
    "https://acme.atlassian.net/rest/api/2/project/PS/statuses",
    "https://acme.atlassian.net/rest/agile/1.0/board/9/configuration",
  ]);
  // "Doing" is no column: refused and asked again; "ready" is stored as Jira spells it.
  expect(s.asked.filter((l) => l === "Board column that means ready to start")).toHaveLength(2);
  const file = process.env.WERKMEISTER_CONFIG_FILE as string;
  expect(file.startsWith(home)).toBe(true);
  expect(YAML.parse(fs.readFileSync(file, "utf8")).projects.ps).toMatchObject({
    tracker: { id: "jira", site: "https://acme.atlassian.net", email: "a@acme.com", project: "PS" },
    board: { id: "9", ready: "Ready" },
  });
});

it("when Jira can't list the boards it warns and asks for the id and column instead", async () => {
  boardsStatus = 500;
  s.answers = {
    ...PS_ANSWERS(),
    "Board id (blank: none)": "12",
    "Board column that means ready to start": "Next",
  };
  const reporter = collectingReporter();
  await withReporter(reporter, () => run({ action: "add", name: "ps", repo: [] }));
  expect(reporter.text()).toMatch(/Could not list the boards on https:\/\/acme.atlassian.net/);
  expect(s.offered).toEqual({});
  expect(YAML.parse(config()).projects.ps.board).toEqual({ id: "12", ready: "Next" });
});

it("a site the JIRA_* variables point at asks no token", async () => {
  Object.assign(process.env, {
    JIRA_BASE_URL: "https://acme.atlassian.net",
    JIRA_EMAIL: "a@acme.com",
    JIRA_API_TOKEN: "good",
  });
  s.answers = PS_ANSWERS();
  await run({ action: "add", name: "ps", repo: [] });
  expect(s.asked.filter((l) => TOKEN_LABEL.test(l))).toEqual([]);
  expect(YAML.parse(config()).projects.ps.board).toEqual({ id: "9", ready: "Ready" });
});

it("the add keeps hand-set sections (SW-852) and its entry passes machine config --check", async () => {
  const dirs = Object.fromEntries(["repos", "ws", "standards"].map((d) => [d, path.join(home, d)]));
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(
    path.join(home, "config.yaml"),
    YAML.stringify({
      version: 1,
      overrides: { standards_dir: dirs.standards },
      ingress: { local_domain: "keep.me.test" },
      custom: { keep: 1 },
    }),
  );
  await configRun({ repos_root: dirs.repos, workspaces_root: dirs.ws });
  s.answers = PS_ANSWERS();
  const added = collectingReporter();
  await withReporter(added, () => run({ action: "add", name: "ps", repo: [] }));
  expect(added.text()).toContain("config.yaml passes `werkmeister machine config --check`");
  const saved = YAML.parse(config());
  expect(saved).toMatchObject({ ingress: { local_domain: "keep.me.test" }, custom: { keep: 1 } });
  expect(saved.projects.ps.board).toEqual({ id: "9", ready: "Ready" });
  const exit = vi.spyOn(process, "exit").mockImplementation(((code: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
  const checked = collectingReporter();
  await withReporter(checked, () => configRun({ check: true }));
  expect(exit).not.toHaveBeenCalled();
  expect(checked.text()).toContain("Global werkmeister config is in order.");
  // SW-926: the check read the project's statuses and board 9's columns, and found them all.
  expect(myself.some((l) => l.includes("/rest/api/2/project/PS/statuses"))).toBe(true);
  expect(checked.text()).not.toContain("not checked");
});

it("a blank ready column saves nothing and names the command", async () => {
  s.answers = { ...PS_ANSWERS(), "Board column that means ready to start": "" };
  await expect(run({ action: "add", name: "ps", repo: [] })).rejects.toThrow(
    /no ready column picked for board 9, nothing saved; run: werkmeister project add ps/,
  );
  expect(config()).not.toContain("ps:");
});

// SW-1597: the organization's projects.yaml, in the default standards dir beside this config.
const NAME = "Project name, e.g. acme (blank to cancel)";
function shareProjects() {
  const dir = path.join(home, "standards", ".werkmeister");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "projects.yaml"),
    YAML.stringify({
      projects: {
        ps: {
          tracker: { id: "jira", site: "acme.atlassian.net", project: "PS" },
          board: { id: 9, ready: "Ready" },
          group_cap: 15,
        },
        web: { tracker: { id: "github", org: "acme" } },
      },
    }),
  );
}
const stored = () => {
  expect((process.env.WERKMEISTER_CONFIG_FILE as string).startsWith(home)).toBe(true);
  return YAML.parse(config()).projects;
};

it("add with no name offers the shared projects to complete, and asks only the email and the token", async () => {
  shareProjects();
  s.answers = { [NAME]: "ps", "Jira account email": "a@acme.com", [TOKEN]: "good" };
  await run({ action: "add", repo: [] });
  expect(s.offered[NAME]).toEqual(["ps"]); // web needs nothing, so it is loaded already
  expect(s.asked).toEqual([NAME, "Jira account email", TOKEN]);
  expect(stored()).toEqual({ ps: { tracker: { email: "a@acme.com" }, default: true } });
  expect(secrets()).toContain("JIRA_API_TOKEN_ACME_ATLASSIAN_NET=good");
  out = [];
  await run({ action: "list", json: true });
  expect(JSON.parse(out.join("\n"))).toEqual([
    {
      name: "ps",
      tracker: "jira",
      site: "https://acme.atlassian.net",
      email: "a@acme.com",
      key: "PS",
      board: { id: "9", ready: "Ready" },
      default: true,
    },
    { name: "web", tracker: "github", org: "acme", default: false },
  ]);
});

it("flags on a shared project store only what differs from it, and --default works", async () => {
  shareProjects();
  await run({ action: "add", name: "mine", githubOrg: "me", repo: [] });
  s.answers = { [TOKEN]: "good" };
  await jira("ps", "OPS", { default: true });
  expect(s.asked).toEqual([TOKEN]);
  expect(stored()).toEqual({
    mine: { tracker: { id: "github", org: "me" } },
    ps: { tracker: { email: "a@acme.com", project: "OPS" }, default: true },
  });
});

it("a refused token stores nothing of a shared project", async () => {
  shareProjects();
  s.answers = { "Jira account email": "a@acme.com", [TOKEN]: "bad" };
  await expect(run({ action: "add", name: "ps", repo: [] })).rejects.toThrow(/Jira refused/);
  expect(stored()).toBeUndefined();
});

it("a shared project whose site the JIRA_* variables point at asks no token", async () => {
  shareProjects();
  Object.assign(process.env, {
    JIRA_BASE_URL: "https://acme.atlassian.net",
    JIRA_EMAIL: "a@acme.com",
    JIRA_API_TOKEN: "good",
  });
  await run({ action: "add", name: "ps", email: "a@acme.com", repo: [] });
  expect(s.asked).toEqual([]);
  expect(stored()).toEqual({ ps: { tracker: { email: "a@acme.com" }, default: true } });
});

it("completing your own project on another tracker still asks its key, though a shared one has the name", async () => {
  shareProjects();
  fs.appendFileSync(
    path.join(home, "config.yaml"),
    "projects:\n  web:\n    tracker: { id: jira, site: acme.atlassian.net }\n",
  );
  s.answers = {
    "Jira account email": "a@acme.com",
    "Jira project key, e.g. SW (blank: the whole site)": "WEB",
    [TOKEN]: "good",
  };
  await run({ action: "add", name: "web", repo: [] });
  expect(stored().web.tracker).toEqual({
    id: "jira",
    site: "https://acme.atlassian.net",
    email: "a@acme.com",
    project: "WEB",
  });
});

it("machine config --write keeps shared fields out of config.yaml", async () => {
  shareProjects();
  const own = { ps: { tracker: { email: "a@acme.com" }, default: true } };
  const dirs = Object.fromEntries(["repos", "ws"].map((d) => [d, path.join(home, d)]));
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  fs.appendFileSync(path.join(home, "config.yaml"), YAML.stringify({ projects: own }));
  await configRun({ repos_root: dirs.repos, workspaces_root: dirs.ws });
  expect(YAML.parse(config()).paths.repos_root).toBe(dirs.repos);
  expect(stored()).toEqual(own);
});
