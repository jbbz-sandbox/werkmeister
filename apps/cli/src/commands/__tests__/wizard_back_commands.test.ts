/**
 * SW-1532: Esc in the commands themselves, over the real wizard. Inquirer, `gh`, Jira and the
 * machine steps are stubbed; config is real, in a temp home.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import YAML from "yaml";

const ESC = Symbol("Esc");
const s = vi.hoisted(() => ({
  /** Question (a part of its text) → what is typed each time it is asked; Enter when there is none left. */
  keys: {} as Record<string, unknown[]>,
  asked: [] as { message: string; offered: unknown }[],
  lookups: [] as string[],
  setupOptions: null as Record<string, unknown> | null,
}));

vi.mock("@inquirer/prompts", () => {
  const stub =
    (kind: string, empty: unknown = "") =>
    async (
      config: { message: string; default?: unknown; choices?: { value: unknown }[] },
      context?: { signal?: AbortSignal },
    ) => {
      s.asked.push({ message: config.message, offered: config.default });
      if (s.asked.length > 80) throw new Error("the wizard does not end");
      const part = Object.keys(s.keys).find((k) => config.message.includes(k));
      let key = part ? s.keys[part].shift() : undefined;
      if (typeof key === "symbol") {
        process.stdin.emit("keypress", undefined, { name: "escape" });
        if (context?.signal?.aborted)
          throw Object.assign(new Error("aborted"), { name: "AbortPromptError" });
        key = part ? s.keys[part].shift() : undefined;
      }
      const first = kind === "select" ? config.choices?.[0]?.value : empty;
      return key ?? config.default ?? first;
    };
  return {
    Separator: class {},
    input: stub("input"),
    password: stub("password"),
    editor: stub("editor"),
    confirm: stub("confirm"),
    select: stub("select"),
    checkbox: stub("checkbox", []),
  };
});
vi.mock("werkmeister-core/machine_setup", async (orig) => ({
  ...(await orig<object>()),
  checkPrerequisites: () => [],
  githubUser: () => {
    s.lookups.push("github user");
    return "me";
  },
  workspaceRepoChoices: () => {
    s.lookups.push("workspace repos");
    return { choices: ["me/ws", "acme/ws"], labels: {}, default: "me/ws", create: [] };
  },
  vscodeExtensionState: () => ({ cli: false, bundled: null, installed: null }),
  editorSchemaState: () => ({ present: false }),
  prWatchScheduleState: () => ({ installed: false, kind: "crontab", where: "", logFile: "" }),
  runSetup: async (options: Record<string, unknown>) => {
    s.setupOptions = options;
    return [];
  },
}));
vi.mock("werkmeister-core/sdk", async (orig) => ({
  ...(await orig<object>()),
  getKubeContext: async () => ({ context: null, env: "other" }),
}));
vi.mock("werkmeister-core/issue_snapshot", async (orig) => ({
  ...(await orig<object>()),
  fetchIssueSnapshot: async (ref: string) => {
    s.lookups.push(ref);
    return { title: `title of ${ref}` };
  },
}));
vi.mock("werkmeister-core", async (orig) => ({
  ...(await orig<object>()),
  distillIssue: async () => ({ fields: {}, warning: null }),
}));

const { run: setup } = await import("../setup.js");
const { run: project } = await import("../project.js");
const { resolveWorkspaceInputs } = await import("../workspace.js");
const { withBack } = await import("../../lib/wizard_back.js");
const { collectingReporter, withReporter } = await import("werkmeister-core/reporter");

let home: string;
let config: string;
const env = { ...process.env };
const tty = process.stdin.isTTY;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "wizard-back-"));
  config = path.join(home, ".werkmeister", "config.yaml");
  fs.mkdirSync(path.join(home, "repos"));
  fs.mkdirSync(path.dirname(config));
  fs.writeFileSync(
    config,
    `version: 1\npaths:\n  repos_root: ${home}/repos\n  workspaces_root: ${home}/ws\n`,
  );
  fs.writeFileSync(
    path.join(home, ".werkmeister", "services.yaml"),
    "services:\n  api:\n    repo: demo\n    port_offset: 1\nrepos:\n  demo:\n    services: [api]\n",
  );
  fs.writeFileSync(
    path.join(home, ".werkmeister", "ports.yaml"),
    "feature_slots:\n  count: 2\n  base_port: 11100\n  ports_per_slot: 20\n",
  );
  for (const k of Object.keys(process.env))
    if (/^(WERKMEISTER_|JIRA_|XDG_|ZDOTDIR)/.test(k)) delete process.env[k];
  process.env.HOME = home;
  process.env.WERKMEISTER_CONFIG_FILE = config;
  Object.assign(s, { keys: {}, asked: [], lookups: [], setupOptions: null });
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  process.env = { ...env };
  Object.defineProperty(process.stdin, "isTTY", { value: tty, configurable: true });
  fs.rmSync(home, { recursive: true, force: true });
});

const saved = () => YAML.parse(fs.readFileSync(config, "utf8"));
const times = (part: string) => s.asked.filter((a) => a.message.includes(part)).length;
const quietly = async <T>(fn: () => Promise<T>) => {
  const reporter = collectingReporter();
  const result = await withReporter(reporter, fn);
  return { result, said: reporter.text() };
};

it("machine setup: back from the browser to an earlier answer, which is the one saved", async () => {
  expect(os.homedir()).toBe(home);
  s.keys = {
    Browser: [ESC, "brave"],
    "Workspace config repo": [undefined, ESC],
    "Workspaces root": [undefined, `${home}/other`],
  };
  await quietly(() => setup({}));
  expect(saved().paths.workspaces_root).toBe(`${home}/other`);
  expect(saved().overrides).toMatchObject({ browser: "brave", workspace_repo: "me/ws" });
  expect(s.setupOptions).toMatchObject({ workspaceRepo: "me/ws" });
});

it("machine setup: the GitHub lookups are not repeated for an unchanged answer", async () => {
  s.keys = { Browser: [ESC] };
  await quietly(() => setup({}));
  expect(times("Browser")).toBe(2);
  expect(s.lookups).toEqual(["github user", "workspace repos"]);
});

it("machine setup: Esc stops at a project that was added, which is saved once", async () => {
  s.keys = {
    "Add a project?": [true, false],
    "Project name": ["acme"],
    "Issue tracker": [ESC, "github"],
    "GitHub org": ["acme"],
    "Install/upgrade the OSS client": [ESC, true],
  };
  // The "Add another?" answer sits between the project and the next question: Esc lands there first.
  s.keys["Add a project?"].push(ESC, false);
  const { said } = await quietly(() => setup({}));
  expect(times("Project name")).toBe(2);
  expect(said).toContain("Can't go back past adding a project.");
  expect(said.match(/Added project acme/g)).toHaveLength(1);
  expect(Object.keys(saved().projects)).toEqual(["acme"]);
  expect(s.setupOptions).toMatchObject({ installTelepresence: true });
});

it("project add: back to the email after Jira listed the boards, without a second sign-in", async () => {
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    requests.push(new URL(url).pathname);
    if (url.includes("/board?"))
      return new Response(JSON.stringify({ values: [{ id: 7, name: "B", type: "kanban" }] }));
    return new Response("{}");
  });
  s.keys = {
    "Issue tracker": ["jira"],
    "Jira site": ["acme.atlassian.net"],
    "account email": ["a@acme.com"],
    "project key": ["AC"],
    "API token": ["good"],
    "Board id": [ESC, "none"],
  };
  await quietly(() => project({ action: "add", name: "acme", repo: [] }));
  expect(requests.filter((r) => r.endsWith("/myself"))).toHaveLength(1);
  expect(requests.filter((r) => r.endsWith("/board"))).toHaveLength(1);
  expect(times("API token")).toBe(2);
  // Going back over the token shows nothing of it, and Enter keeps it.
  expect(s.asked.filter((a) => a.message.includes("API token")).map((a) => a.offered)).toEqual([
    undefined,
    undefined,
  ]);
  expect(fs.readFileSync(path.join(home, ".werkmeister", "secrets.env"), "utf8")).toContain("good");
  expect(saved().projects.acme.tracker).toMatchObject({ project: "AC", email: "a@acme.com" });
});

it("workspace new: a changed issue is read again and gives the task its new default", async () => {
  fs.appendFileSync(
    config,
    "projects:\n  o:\n    default: true\n    tracker:\n      id: github\n      org: o\n",
  );
  s.keys = { Issue: ["o/r#1", "o/r#2"], "Work type": [ESC], Services: [["api"]] };
  const { result } = await quietly(() =>
    withBack(() => resolveWorkspaceInputs({ feature: "f", no_distill: true })),
  );
  expect(s.lookups).toEqual(["o/r#1", "o/r#2"]);
  expect(result.resolved).toMatchObject({ feature: "f", issue_id: "o/r#2", services: "api" });
  expect(result.resolved.task).toBe("title of o/r#2");
  expect(result.issue).toEqual({ title: "title of o/r#2" });
});
