import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withReporter } from "werkmeister-core/reporter";

// SW-1375: `issue search --project SW` failed with "no project" when no `projects:` entry had key SW,
// while `issue create --project SW` filed there. A bare key lands on the default Jira project's site.
// The projects, the workspace and the tracker are stubs: no config file, no network.
type Project = {
  name: string;
  tracker: string;
  scope: { project?: string; site?: string };
  board?: unknown;
  issueStatuses?: Record<string, unknown>;
  default?: boolean;
  knownIssues?: string;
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
  default: null as Project | null,
  asked: [] as Array<{ project: string; tracker: string; scope: unknown; call: string }>,
  errors: [] as string[],
  /** The Jira key whose search fails, and the one that matches nothing. */
  fails: "",
  empty: "",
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
vi.mock("werkmeister-core/projects", () => ({
  loadProjects: () => s.projects,
  isCatchAll: (p: { tracker: string; scope: { project?: string } }) =>
    p.tracker === "jira" && !p.scope.project,
}));
vi.mock("werkmeister-core/gate", () => ({ findWorkspaceRoot: () => null }));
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
  const stub = (p: Project) => {
    const record = (call: string) =>
      s.asked.push({ project: p.name, tracker: p.tracker, scope: p.scope, call });
    return {
      label: "Jira",
      parseRef: (t: string) => t,
      searchOpen: async (_terms: string, opts?: { closed?: boolean }) => {
        record(opts?.closed ? "search, closed too" : "search");
        const key = p.scope.project ?? "SW";
        if (key === s.fails) throw new Error("HTTP 500");
        return key === s.empty ? [] : [{ ref: `${key}-9`, status: "To Do", title: "x" }];
      },
      listReady: async (board?: unknown) => (record(board ? "ready, on its board" : "ready"), []),
      createIssue: async () => (record("create"), { ref: "SW-13", type: "Task", url: "u" }),
    };
  };
  return {
    ProjectError,
    resolveProject,
    defaultProject: () => s.default,
    issueIdOf: () => "",
    projectOf: () => "",
    issueBriefing: () => "",
    trackerById: (id: string) => stub({ name: "", tracker: id, scope: {} }),
    projectTracker: stub,
  };
});
const { run } = await import("../issue.js");

beforeEach(() => {
  Object.assign(s, {
    projects: [MAIN],
    default: MAIN,
    asked: [],
    errors: [],
    fails: "",
    empty: "",
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
});
afterEach(() => vi.restoreAllMocks());

const sw = { tracker: "jira", scope: { site: "https://a.atlassian.net", project: "SW" } };

it("no projects: entry with key SW, --project SW: search runs against SW on the default's site", async () => {
  await run({ action: "search", ref: "record branch push failed", project: "SW" });
  expect(s.errors).toEqual([]);
  expect(s.asked).toEqual([{ project: "main", ...sw, call: "search" }]);
});

it("no projects: entry with key SW, --project SW: ready lists SW on the default's site", async () => {
  await run({ action: "ready", project: "SW" });
  expect(s.errors).toEqual([]);
  expect(s.asked).toEqual([{ project: "main", ...sw, call: "ready" }]);
});

it("--project names a configured project's Jira key: that project, by name", async () => {
  s.projects = [{ name: "werkmeister", ...sw }];
  await run({ action: "search", ref: "words", project: "sw" });
  expect(s.asked).toEqual([{ project: "werkmeister", ...sw, call: "search" }]);
});

it("--project KEY that no projects: entry names: that key on the default Jira project's site", async () => {
  s.projects = [{ name: "acme", tracker: "github", scope: {} }, MAIN];
  await run({ action: "search", ref: "words", project: "OPS" });
  expect(s.asked).toEqual([
    {
      project: "main",
      tracker: "jira",
      scope: { site: "https://a.atlassian.net", project: "OPS" },
      call: "search",
    },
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
    { project: "main", ...sw },
    { project: "main", ...sw },
    { project: "main", ...sw },
  ]);
});

/** Runs a search for "words"; its stdout lines and its stderr. */
async function searched(args: Record<string, unknown> = {}) {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  let stderr = "";
  await withReporter(
    {
      emit: (e) => {
        if (e.level === "raw" && e.stream === "stderr") stderr += e.chunk;
      },
      passthrough: false,
    },
    () => run({ action: "search", ref: "words", ...args }),
  );
  return { stdout: log.mock.calls.map((c) => String(c[0])), stderr };
}
const WITH_KI: Project = { name: "sw", ...sw, issueStatuses: {}, knownIssues: "KI" };
const useKi = (over = {}) =>
  Object.assign(s, { projects: [WITH_KI], default: WITH_KI, asked: [], ...over });

it("SW-1557: a project with known_issues: its open issues, then the known ones, closed ones too", async () => {
  useKi();
  expect(await searched()).toEqual({
    stdout: ["SW-9  To Do  x", "KI-9  To Do  x"],
    stderr: "Known issues (KI), closed ones included:\n",
  });
  expect(s.asked.map((a) => [a.scope, a.call])).toEqual([
    [sw.scope, "search"],
    [{ ...sw.scope, project: "KI" }, "search, closed too"],
  ]);
  const json = await searched({ json: true });
  expect(json.stdout).toHaveLength(1);
  expect(JSON.parse(json.stdout[0]).map((i: { ref: string }) => i.ref)).toEqual(["SW-9", "KI-9"]);
});

it("SW-1557: no known issue matching is said, and so is no known-issues project", async () => {
  useKi({ empty: "KI" });
  expect(await searched()).toEqual({
    stdout: ["SW-9  To Do  x"],
    stderr: 'No known issue in KI matches "words".\n',
  });
  useKi({ projects: [{ ...WITH_KI, knownIssues: undefined }], empty: "" });
  s.default = s.projects[0];
  expect(await searched()).toEqual({
    stdout: ["SW-9  To Do  x"],
    stderr: "No known-issues project is set for sw (known_issues in config.yaml).\n",
  });
});

it("SW-1557: a failed known-issues search exits 1, never reads as no match", async () => {
  useKi({ fails: "KI" });
  await expect(searched()).rejects.toThrow("exit 1");
  expect(s.errors).toEqual(["Could not search the known issues in KI: HTTP 500"]);
});

it("SW-1557: a key the project only falls back for says its known issues were not searched", async () => {
  useKi();
  expect(await searched({ project: "ZZ" })).toEqual({
    stdout: ["ZZ-9  To Do  x"],
    stderr: "Known issues not searched: ZZ is not the Jira project of sw.\n",
  });
});

it("SW-1557: a project with no Jira key: its known issues are searched, and the open search is said to be skipped", async () => {
  const wide = { ...WITH_KI, scope: MAIN.scope };
  useKi({ projects: [wide], default: wide });
  expect(await searched()).toEqual({
    stdout: ["KI-9  To Do  x"],
    stderr:
      "Open issues not searched: sw has no Jira key; pass --project <KEY>.\nKnown issues (KI), closed ones included:\n",
  });
  expect(s.asked.map((a) => a.call)).toEqual(["search, closed too"]);
});

it("SW-1557: ready --project <known-issues key> lists that project, not the board of the one naming it", async () => {
  const boarded = { ...WITH_KI, board: { id: 7, ready: "Ready" } };
  useKi({ projects: [boarded], default: boarded });
  await run({ action: "ready", project: "KI" });
  expect(s.asked.map((a) => [a.scope, a.call])).toEqual([
    [{ ...sw.scope, project: "KI" }, "ready"],
  ]);
  await run({ action: "ready", project: "SW" });
  expect(s.asked[1].call).toBe("ready, on its board");
});

it("SW-1557: a GitHub project isn't pointed at a setting it can't have", async () => {
  const acme = { name: "acme", tracker: "github", scope: {}, default: true };
  useKi({ projects: [acme], default: acme });
  expect((await searched()).stderr).toBe("No known-issues project is set for acme.\n");
});

it("SW-1557: --project <known-issues key> searches only that project", async () => {
  useKi();
  expect(await searched({ project: "KI" })).toEqual({ stdout: ["KI-9  To Do  x"], stderr: "" });
  expect(s.asked.map((a) => a.call)).toEqual(["search"]);
});

it("no default Jira project: a bare key fails naming project add", async () => {
  const acme = { name: "acme", tracker: "github", scope: {}, default: true };
  Object.assign(s, { projects: [acme], default: acme });
  await expect(run({ action: "search", ref: "words", project: "SW" })).rejects.toThrow("exit 1");
  expect(s.errors.join("\n")).toMatch(
    /no project 'SW' \(one of: acme\); add it with werkmeister project add$/,
  );
});
