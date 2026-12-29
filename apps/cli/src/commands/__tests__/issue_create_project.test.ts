import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// `issue create --project <KEY>` files on the site of the project that holds the key: the workspace's own
// project when it holds it, else the specific > catch-all > default rule; two sites holding it is an error.
// Real projects from a temp config; only the tracker's create is a stub, recording where it filed.
const s = vi.hoisted(() => ({
  ws: null as string | null,
  wsProject: "",
  filed: [] as Array<{ project: string; site?: string; key: string }>,
  /** The links made, and each step that places an issue. */
  placed: [] as string[],
  /** Each issue read, updated or assigned, with its site. */
  reached: [] as string[],
  errors: [] as string[],
}));
vi.mock("../../lib/config.js", () => ({
  error: (m: string) => s.errors.push(m),
  success: () => {},
  info: () => {},
  warn: () => {},
}));
vi.mock("werkmeister-core/gate", () => ({ findWorkspaceRoot: () => s.ws }));
vi.mock("werkmeister-core/workspace_prompts", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/workspace_prompts")>()),
  loadConfigFile: () => ({ project: s.wsProject }),
}));
vi.mock("werkmeister-core/issue_tracker", async (orig) => {
  const real = await orig<typeof import("werkmeister-core/issue_tracker")>();
  return {
    ...real,
    projectTracker: (p: import("werkmeister-core/issue_tracker").Project) => ({
      ...real.projectTracker(p),
      createIssue: async (i: { project: string }) => {
        s.filed.push({ project: p.name, site: p.scope.site, key: i.project });
        return { ref: `${i.project}-1`, type: "Task", url: "u" };
      },
      linkIssue: async (from: string, to: string) => void s.placed.push(`link ${from} ${to}`),
      updateIssue: async (ref: string) => {
        s.placed.push(`update ${ref}`);
        s.reached.push(`update ${ref} ${p.scope.site}`);
      },
      fetchIssue: async (ref: string) => {
        s.reached.push(`view ${ref} ${p.scope.site}`);
        return { ref, priority: "Medium", type: "Task" };
      },
      assignIssue: async (ref: string) => {
        s.reached.push(`assign ${ref} ${p.scope.site}`);
        return { ref, outcome: "assigned" };
      },
      listOpen: async () => (s.placed.push("board"), []),
      rankIssue: async (ref: string) => void s.placed.push(`rank ${ref}`),
    }),
  };
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "issue-create-project-"));
const CONFIG = path.join(dir, "config.yaml");
process.env.WERKMEISTER_CONFIG_FILE = CONFIG;
const body = path.join(dir, "body.md");
fs.writeFileSync(body, "body");
const config = (projects: string) => fs.writeFileSync(CONFIG, `projects:\n${projects}`);
const jira = (name: string, site: string, key = "", def = false) =>
  `  ${name}:\n    tracker: { id: jira, site: ${site}, email: me@x.dev${key ? `, project: ${key}` : ""} }\n${def ? "    default: true\n" : ""}`;
const SW_DEFAULT = jira("werkmeister", "a.atlassian.net", "SW", true);
const CLIENT = jira("client", "b.atlassian.net");

const { run } = await import("../issue.js");
const create = (project: string, more = {}) =>
  run({ action: "create", project, type: "task", title: "t", bodyFile: body, ...more });

beforeEach(() => {
  Object.assign(s, { ws: null, wsProject: "", filed: [], placed: [], reached: [], errors: [] });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
});
afterEach(() => vi.restoreAllMocks());

it("in a workspace whose catch-all project holds the key, files on that project's site", async () => {
  config(SW_DEFAULT + CLIENT);
  Object.assign(s, { ws: "/ws", wsProject: "client" });
  await create("CL");
  expect(s.filed).toEqual([{ project: "client", site: "https://b.atlassian.net", key: "CL" }]);
});

// Re-review: the workspace's catch-all must not beat a project that names the key (werkmeister issues filed from a client workspace).
it("in a catch-all workspace, a key another project names files on that project's site", async () => {
  config(SW_DEFAULT + CLIENT);
  Object.assign(s, { ws: "/ws", wsProject: "client" });
  await create("SW");
  expect(s.filed).toEqual([{ project: "werkmeister", site: "https://a.atlassian.net", key: "SW" }]);
});

it("outside a workspace, a catch-all on a second site beats the default for a key no project names", async () => {
  config(SW_DEFAULT + CLIENT);
  await create("CL");
  expect(s.filed).toEqual([{ project: "client", site: "https://b.atlassian.net", key: "CL" }]);
});

it("the same key on two sites is an error asking for --project <name>; the name then files there", async () => {
  config(jira("alpha", "a.atlassian.net", "CL") + jira("beta", "b.atlassian.net", "CL"));
  await expect(create("CL")).rejects.toThrow(
    /more than one project \(alpha, beta\).*--project <name>/,
  );
  expect(s.filed).toEqual([]);
  await create("beta");
  expect(s.filed).toEqual([{ project: "beta", site: "https://b.atlassian.net", key: "CL" }]);
});

const BOARD = "    board: { id: 7, ready: Ready }\n";

it("SW-1557: a known issue is filed and linked on its project's site, with no component, rank or group", async () => {
  config(
    `${jira("main", "b.atlassian.net", "MA", true)}${jira("sw", "a.atlassian.net", "SW")}${BOARD}    known_issues: KI\n`,
  );
  await create("KI", { relates: ["SW-1"] });
  expect(s.filed).toEqual([{ project: "sw", site: "https://a.atlassian.net", key: "KI" }]);
  expect(s.placed).toEqual(["link KI-1 SW-1"]);
  // The same stubs do place an issue of the project itself.
  await create("SW");
  expect(s.placed).toContain("board");
  await expect(create("KI", { component: "gate" })).rejects.toThrow("exit 1");
  expect(s.errors.join()).toMatch(/--component does not apply in KI/);
  expect(s.filed).toHaveLength(2);
});

it("SW-1557: a key the default project only falls back for isn't ranked on its board", async () => {
  config(SW_DEFAULT + BOARD);
  await create("ZZ");
  expect(s.filed).toHaveLength(1);
  expect(s.placed).toEqual([]);
});

it("SW-1557: in a workspace, its own project's known issues win when two sites name the key", async () => {
  const ki = "    known_issues: KI\n";
  config(jira("alpha", "a.atlassian.net", "AL") + ki + jira("beta", "b.atlassian.net", "BE") + ki);
  Object.assign(s, { ws: "/ws", wsProject: "beta" });
  await create("KI");
  expect(s.filed).toEqual([{ project: "beta", site: "https://b.atlassian.net", key: "KI" }]);
});

it("SW-1557: an autonomous workspace files on its own project's site only, whatever name or key is passed", async () => {
  const ki = "    known_issues: KI\n";
  fs.mkdirSync(path.join(dir, ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".werkmeister", "workspace.yml"), "autonomous: true\n");
  config(
    `${jira("sw", "a.atlassian.net", "SW")}${ki}${jira("beta", "b.atlassian.net", "SW")}${jira("far", "b.atlassian.net", "KI")}`,
  );
  Object.assign(s, { ws: dir, wsProject: "sw" });
  for (const name of ["beta", "far"]) {
    await expect(create(name)).rejects.toThrow("exit 1");
    expect(s.errors.pop()).toMatch(
      /files only on its own project's Jira site \(https:\/\/a\.atlassian\.net\)/,
    );
  }
  expect(s.filed).toEqual([]);
  await create("SW");
  await create("KI");
  expect(s.filed.map((f) => [f.site, f.key])).toEqual([
    ["https://a.atlassian.net", "SW"],
    ["https://a.atlassian.net", "KI"],
  ]);
});

it("SW-1557: a known issue of a project with a board and no key of its own is not placed either", async () => {
  config(`${jira("wide", "a.atlassian.net", "", true)}${BOARD}    known_issues: KI\n`);
  await create("KI");
  expect(s.filed.map((f) => f.key)).toEqual(["KI"]);
  expect(s.placed).toEqual([]);
});

it("SW-1557: a key that is known_issues only on another site is still placed on its own board", async () => {
  config(
    `${jira("alpha", "a.atlassian.net", "AL")}    known_issues: KI\n${jira("ki", "b.atlassian.net", "KI")}${BOARD}`,
  );
  await create("KI");
  expect(s.filed).toEqual([{ project: "ki", site: "https://b.atlassian.net", key: "KI" }]);
  expect(s.placed).toContain("board");
});

it("SW-1557: view, update and assign reach the known issue that search and create do, on the workspace's own site", async () => {
  const ki = "    known_issues: KI\n";
  const two = jira("alpha", "a.atlassian.net", "AL") + ki + jira("beta", "b.atlassian.net", "BE");
  const each = async () => {
    await run({ action: "view", ref: "KI-5", json: true });
    await run({ action: "update", ref: "ki-5", status: "Done" });
    await run({ action: "assign", ref: "KI-5" });
  };
  const b = "KI-5 https://b.atlassian.net";
  config(two + ki);
  Object.assign(s, { ws: "/ws", wsProject: "beta" });
  await each();
  expect(s.reached).toEqual([`view ${b}`, `update ${b}`, `assign ${b}`]);
  // A project of another site that tracks the key doesn't take it over: search and create stay on this one.
  config(two + ki + jira("far", "c.atlassian.net", "KI"));
  s.reached = [];
  await each();
  expect(s.reached).toEqual([`view ${b}`, `update ${b}`, `assign ${b}`]);
  // Outside a workspace there is no telling which.
  config(two + ki);
  s.ws = null;
  await expect(run({ action: "view", ref: "KI-5" })).rejects.toThrow(
    /KI is the known_issues of projects on more than one site \(alpha, beta\); run this in a workspace of one of them/,
  );
});

it("a GitHub default and no Jira project: names the missing Jira project, not gh", async () => {
  config("  acme:\n    tracker: { id: github, org: acme }\n    default: true\n");
  await expect(create("CL")).rejects.toThrow("exit 1");
  expect(s.errors.join("\n")).toMatch(/no Jira project holds CL.*werkmeister project add/);
  expect(s.filed).toEqual([]);
});
