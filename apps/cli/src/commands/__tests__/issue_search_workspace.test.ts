import { afterEach, beforeEach, expect, it, vi } from "vitest";

// SW-1374: in a workspace whose issue is SW-<n>, with no `projects:` entry for key SW, `issue search <words>`
// with no --project searches SW on the default Jira project's site. The projects, the workspace and the
// tracker are stubs: no config file, no network.
type Project = {
  name: string;
  tracker: string;
  scope: { project?: string; site?: string };
  issueStatuses?: Record<string, unknown>;
  default?: boolean;
};
const MAIN: Project = {
  name: "main",
  tracker: "jira",
  scope: { site: "https://a.atlassian.net" },
  issueStatuses: {},
  default: true,
};
const s = vi.hoisted(() => ({
  projects: [] as Project[],
  issue: "SW-1338",
  wsProject: "",
  default: null as Project | null,
  asked: [] as Array<{ project: string; scope: unknown }>,
  errors: [] as string[],
}));
vi.mock("../../lib/config.js", () => ({
  error: (m: string) => s.errors.push(m),
  success: () => {},
  warn: () => {},
}));
vi.mock("werkmeister-core/projects", () => ({
  loadProjects: () => s.projects,
  isCatchAll: (p: { tracker: string; scope: { project?: string } }) =>
    p.tracker === "jira" && !p.scope.project,
}));
vi.mock("werkmeister-core/gate", () => ({ findWorkspaceRoot: () => "/ws" }));
vi.mock("werkmeister-core/global_config", () => ({ candidateWorkspaceRoots: () => [] }));
vi.mock("werkmeister-core/workspace_prompts", () => ({ loadConfigFile: () => ({}) }));
vi.mock("werkmeister-core/issue_status", () => ({
  startIssue: async () => "",
  issuePosition: () => 0,
  issueStatuses: () => ({}),
}));
vi.mock("werkmeister-core/issue_tracker", async (orig) => {
  const { ProjectError, resolveProject } =
    await orig<typeof import("werkmeister-core/issue_tracker")>();
  const stub = (p: Project) => ({
    searchOpen: async () => {
      s.asked.push({ project: p.name, scope: p.scope });
      return [{ ref: "SW-9", status: "To Do", title: "x" }];
    },
  });
  return {
    ProjectError,
    resolveProject,
    defaultProject: () => s.default,
    issueIdOf: () => s.issue,
    projectOf: () => s.wsProject,
    issueBriefing: () => "",
    trackerById: () => ({}),
    projectTracker: stub,
  };
});
const { run } = await import("../issue.js");

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  Object.assign(s, {
    projects: [MAIN],
    issue: "SW-1338",
    wsProject: "",
    default: MAIN,
    asked: [],
    errors: [],
  });
  log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
});
afterEach(() => vi.restoreAllMocks());

it("no project for key SW, no --project: searches the workspace issue's key on the default's site", async () => {
  await run({ action: "search", ref: "No compose.yml found" });
  expect(s.errors).toEqual([]);
  expect(s.asked).toEqual([
    { project: "main", scope: { site: "https://a.atlassian.net", project: "SW" } },
  ]);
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
  Object.assign(s, { projects: [], default: null });
  s.issue = "acme/web#12";
  await expect(run({ action: "search", ref: "words" })).rejects.toThrow("exit 1");
  expect(s.asked).toEqual([]);
});

// Review: a Jira-shaped issue with no default Jira project names no project, so the default one is used, as before.
it("an issue key that names no project leaves the default project in place", async () => {
  const acme = { name: "acme", tracker: "github", scope: {} };
  s.projects = [acme];
  s.default = acme;
  s.issue = "OPS-4";
  await run({ action: "search", ref: "words" });
  expect(s.errors).toEqual([]);
  expect(s.asked).toEqual([{ project: "acme", scope: {} }]);
});
