import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import YAML from "yaml";

// `werkmeister project`: real config.yaml and secrets.env in a temp home; prompts and Jira's /myself stubbed.
const s = vi.hoisted(() => ({ asked: [] as string[], answers: {} as Record<string, string> }));
vi.mock("../../lib/wizard.js", () => ({
  prompt: async (label: string, dflt = "", opts: { secret?: boolean } = {}) => {
    s.asked.push(label);
    // A token is never echoed: every token question must be a secret prompt.
    if (/token/i.test(label) && !opts.secret) throw new Error(`${label}: not a secret prompt`);
    return s.answers[label] ?? dflt;
  },
  confirm: async (_label: string, fallback: boolean) => fallback,
}));
const { run } = await import("../project.js");
const { collectingReporter, withReporter } = await import("werkmeister-core/reporter");

let home: string;
let out: string[];
let myself: string[];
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
  Object.assign(s, { asked: [], answers: {} });
  out = [];
  myself = [];
  vi.spyOn(console, "log").mockImplementation((m: string) => out.push(m));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    myself.push(`${url} ${(init.headers as Record<string, string>).Authorization}`);
    const ok = (init.headers as Record<string, string>).Authorization.endsWith(
      Buffer.from("a@acme.com:good").toString("base64"),
    );
    return new Response(ok ? '{"emailAddress":"a@acme.com"}' : "Unauthorized", {
      status: ok ? 200 : 401,
    });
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

it("asks for a site's token once, checks it live, and a second project on the site doesn't ask", async () => {
  s.answers = { "Jira API token for https://acme.atlassian.net": "good" };
  await jira("acme", "AC");
  expect(s.asked.filter((l) => TOKEN_LABEL.test(l))).toHaveLength(1);
  expect(myself).toEqual([
    `https://acme.atlassian.net/rest/api/3/myself Basic ${Buffer.from("a@acme.com:good").toString("base64")}`,
  ]);
  expect(secrets()).toContain("JIRA_API_TOKEN_ACME_ATLASSIAN_NET=good");
  await jira("other", "OT");
  expect(s.asked.filter((l) => TOKEN_LABEL.test(l))).toHaveLength(1);
  expect(myself).toHaveLength(1);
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
  expect(myself).toHaveLength(1);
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
