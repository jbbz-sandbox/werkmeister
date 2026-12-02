import { afterEach, beforeEach, expect, it, vi } from "vitest";

// SW-1375: `issue search --project SW` failed with "no project" on a machine with Jira and no `projects:`,
// while `issue create --project SW` filed there. The projects, the workspace and the tracker are stubs:
// no config file, no network.
type Project = { name: string; tracker: string; scope: { project?: string }; board?: unknown };
const s = vi.hoisted(() => ({
  projects: [] as Project[],
  machine: "jira",
  asked: [] as Array<{ project: string; tracker: string; scope: unknown; call: string }>,
  errors: [] as string[],
}));
vi.mock("../../lib/config.js", () => ({
  error: (m: string) => s.errors.push(m),
  success: () => {},
  warn: () => {},
}));
vi.mock("node:fs", async (orig) => ({
  ...(await orig<typeof import("node:fs")>()),
  readFileSync: () => "body",
}));
vi.mock("werkmeister-core/projects", () => ({ loadProjects: () => s.projects }));
vi.mock("werkmeister-core/gate", () => ({ findWorkspaceRoot: () => null }));
vi.mock("werkmeister-core/global_config", () => ({ candidateWorkspaceRoots: () => [] }));
vi.mock("werkmeister-core/workspace_prompts", () => ({ loadConfigFile: () => ({}) }));
vi.mock("werkmeister-core/issue_status", () => ({
  startIssue: async () => "",
  issuePosition: () => 0,
  issueStatuses: () => ({}),
}));
vi.mock("werkmeister-core/issue_tracker", () => {
  const stub = (p: Project) => {
    const record = (call: string) =>
      s.asked.push({ project: p.name, tracker: p.tracker, scope: p.scope, call });
    return {
      label: "Jira",
      parseRef: (t: string) => t,
      searchOpen: async () => (record("search"), [{ ref: "SW-9", status: "To Do", title: "x" }]),
      listReady: async () => (record("ready"), []),
      createIssue: async () => (record("create"), { ref: "SW-13", type: "Task", url: "u" }),
    };
  };
  return {
    defaultProject: () => null,
    issueIdOf: () => "",
    projectOf: () => "",
    issueBriefing: () => "",
    // The machine's tracker, with no lookup: a project-less call reaches only this.
    issueTracker: () => ({ id: s.machine, ...stub({ name: "", tracker: s.machine, scope: {} }) }),
    trackerById: (id: string) => stub({ name: "", tracker: id, scope: {} }),
    projectTracker: stub,
  };
});
const { run } = await import("../issue.js");

beforeEach(() => {
  Object.assign(s, { projects: [], machine: "jira", asked: [], errors: [] });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
});
afterEach(() => vi.restoreAllMocks());

const sw = { tracker: "jira", scope: { project: "SW" } };

it("no projects: list, --project SW: search runs against Jira project SW", async () => {
  await run({ action: "search", ref: "record branch push failed", project: "SW" });
  expect(s.errors).toEqual([]);
  expect(s.asked).toEqual([{ project: "SW", ...sw, call: "search" }]);
});

it("no projects: list, --project SW: ready lists Jira project SW", async () => {
  await run({ action: "ready", project: "SW" });
  expect(s.errors).toEqual([]);
  expect(s.asked).toEqual([{ project: "SW", ...sw, call: "ready" }]);
});

it("--project names a configured project's Jira key: that project, by name", async () => {
  s.projects = [{ name: "werkmeister", ...sw }];
  await run({ action: "search", ref: "words", project: "sw" });
  expect(s.asked).toEqual([{ project: "werkmeister", ...sw, call: "search" }]);
});

it("--project KEY that no projects: entry names: that key directly", async () => {
  s.projects = [{ name: "acme", tracker: "github", scope: {} }];
  await run({ action: "search", ref: "words", project: "OPS" });
  expect(s.asked).toEqual([
    { project: "OPS", tracker: "jira", scope: { project: "OPS" }, call: "search" },
  ]);
});

it("search, ready and create land on the same project for one --project", async () => {
  await run({ action: "search", ref: "words", project: "SW" });
  await run({ action: "ready", project: "SW" });
  await run({
    action: "create",
    project: "SW",
    type: "task",
    title: "t",
    bodyFile: "body.md",
    relates: [],
  });
  expect(s.asked.map(({ call: _, ...where }) => where)).toEqual([
    { project: "SW", ...sw },
    { project: "SW", ...sw },
    { project: "SW", ...sw },
  ]);
});

it("a GitHub machine with no projects: still fails naming where to add one", async () => {
  s.machine = "github";
  await expect(run({ action: "search", ref: "words", project: "SW" })).rejects.toThrow("exit 1");
  expect(s.errors.join("\n")).toMatch(/no project 'SW'/);
});
