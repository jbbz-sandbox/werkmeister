import { afterEach, beforeEach, expect, it, vi } from "vitest";

// SW-1374: in a workspace whose issue is SW-<n>, on a machine with no `projects:`, `issue search <words>`
// with no --project searches SW. The projects, the workspace and the tracker are stubs: no config file, no network.
type Project = { name: string; tracker: string; scope: { project?: string } };
const s = vi.hoisted(() => ({
  projects: [] as Project[],
  issue: "SW-1338",
  wsProject: "",
  machine: "jira",
  default: null as Project | null,
  asked: [] as Array<{ project: string; scope: unknown }>,
  errors: [] as string[],
}));
vi.mock("../../lib/config.js", () => ({
  error: (m: string) => s.errors.push(m),
  success: () => {},
  warn: () => {},
}));
vi.mock("werkmeister-core/projects", () => ({ loadProjects: () => s.projects }));
vi.mock("werkmeister-core/gate", () => ({ findWorkspaceRoot: () => "/ws" }));
vi.mock("werkmeister-core/global_config", () => ({ candidateWorkspaceRoots: () => [] }));
vi.mock("werkmeister-core/workspace_prompts", () => ({ loadConfigFile: () => ({}) }));
vi.mock("werkmeister-core/issue_status", () => ({
  startIssue: async () => "",
  issuePosition: () => 0,
  issueStatuses: () => ({}),
}));
vi.mock("werkmeister-core/issue_tracker", () => {
  const stub = (p: Project) => ({
    searchOpen: async () => {
      s.asked.push({ project: p.name, scope: p.scope });
      return [{ ref: "SW-9", status: "To Do", title: "x" }];
    },
  });
  return {
    defaultProject: () => s.default,
    issueIdOf: () => s.issue,
    projectOf: () => s.wsProject,
    issueBriefing: () => "",
    issueTracker: () => ({ id: s.machine, ...stub({ name: "", tracker: s.machine, scope: {} }) }),
    trackerById: () => ({}),
    projectTracker: stub,
  };
});
const { run } = await import("../issue.js");

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  Object.assign(s, {
    projects: [],
    issue: "SW-1338",
    wsProject: "",
    machine: "jira",
    default: null,
    asked: [],
    errors: [],
  });
  log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
});
afterEach(() => vi.restoreAllMocks());

it("no projects:, no --project: searches the workspace issue's Jira project and lists the matches", async () => {
  await run({ action: "search", ref: "No compose.yml found" });
  expect(s.errors).toEqual([]);
  expect(s.asked).toEqual([{ project: "SW", scope: { project: "SW" } }]);
  expect(log.mock.calls.map((c) => c[0])).toEqual(["SW-9  To Do  x"]);
});

it("the workspace's project: still wins over its issue's key", async () => {
  s.projects = [{ name: "werkmeister", tracker: "jira", scope: { project: "SW" } }];
  s.wsProject = "werkmeister";
  s.issue = "OPS-4";
  await run({ action: "search", ref: "words" });
  expect(s.asked).toEqual([{ project: "werkmeister", scope: { project: "SW" } }]);
});

it("an issue ref that is not a Jira key gives no project", async () => {
  s.issue = "acme/web#12";
  await expect(run({ action: "search", ref: "words" })).rejects.toThrow("exit 1");
  expect(s.asked).toEqual([]);
});

// Review: a Jira-shaped issue on a GitHub machine names no project, so the default one is used, as before.
it("an issue key that names no project leaves the default project in place", async () => {
  const acme = { name: "acme", tracker: "github", scope: {} };
  s.machine = "github";
  s.projects = [acme];
  s.default = acme;
  s.issue = "OPS-4";
  await run({ action: "search", ref: "words" });
  expect(s.errors).toEqual([]);
  expect(s.asked).toEqual([{ project: "acme", scope: {} }]);
});
