/**
 * SW-343: a required step skipped on purpose (no TTY / --yes) is ⚠ and the summary
 * must not claim success. runSetup, the reporter and the config writers are stubbed: nothing
 * touches the machine (SW-354: unstubbed, `run` wrote the host's ~/.werkmeister from the gate container).
 */
import * as nodeFs from "node:fs";
import * as nodeOs from "node:os";
import * as nodePath from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as YAML from "yaml";

const said: string[] = [];
const saved: Record<string, unknown>[] = [];
vi.mock("werkmeister-core/reporter", async (orig) => ({
  ...(await orig<object>()),
  success: (m: string) => said.push(`[ok] ${m}`),
  warn: (m: string) => said.push(`[warn] ${m}`),
  info: (m: string) => said.push(`[info] ${m}`),
}));
vi.mock("werkmeister-core/global_config", async (orig) => {
  const real = await orig<typeof import("werkmeister-core/global_config")>();
  return {
    ...real,
    save: (cfg: Record<string, unknown>) => {
      saved.push(cfg);
      // A temp config is written for real, so the migration's save reaches setup's own read.
      if (process.env.WERKMEISTER_CONFIG_FILE) real.save(cfg);
      return "";
    },
    writeEnvSh: () => "",
    ensureZshenvSources: () => false,
    ensureZshrcCompletion: () => false,
    patchDesktopConfig: () => false,
  };
});
// SW-637: null passes the prerequisites; a runner runs the real check against it.
let prereqRunner: ((cmd: string[]) => [number, string]) | null = null;
vi.mock("werkmeister-core/machine_setup", async (orig) => {
  const real = await orig<typeof import("werkmeister-core/machine_setup")>();
  return {
    ...real,
    checkPrerequisites: () => (prereqRunner ? real.checkPrerequisites(prereqRunner, "22.3.0") : []),
    runSetup: async () => [
      { label: "ingress certificate", ok: false, pending: true, detail: "trust skipped" },
    ],
  };
});
let kubeContext: string | null = null;
const asked: string[] = [];
vi.mock("werkmeister-core/sdk", async (orig) => ({
  ...(await orig<object>()),
  getKubeContext: async () => ({ context: kubeContext, env: "other" }),
}));
vi.mock("../wizard.js", async (orig) => ({
  ...(await orig<object>()),
  confirm: async (q: string, dflt: boolean) => {
    asked.push(q);
    return dflt;
  },
  // Interactive runs take every default, so no prompt reads the terminal.
  runWizard: async (
    specs: { key: string }[],
    out: Record<string, string>,
    dflt: (s: { key: string }) => string,
  ) => {
    for (const s of specs) out[s.key] = dflt(s);
  },
  prompt: async (_label: string, dflt = "") => dflt,
}));
// A failed migration leaves the old settings for the next run.
let migrationFails = false;
vi.mock("werkmeister-core/migrate", async (orig) => {
  const real = await orig<typeof import("werkmeister-core/migrate")>();
  return {
    ...real,
    projectsStep: (checkOnly: boolean) =>
      migrationFails
        ? { label: "config projects", ok: false, changed: false, detail: "stub failure" }
        : real.projectsStep(checkOnly),
  };
});
// Section 5's add: writes a GitHub project straight into the config, as `project add` would.
let adds = 0;
vi.mock("../../commands/project.js", async (orig) => ({
  ...(await orig<object>()),
  interactiveAdd: async () => {
    adds++;
    const file = process.env.WERKMEISTER_CONFIG_FILE as string;
    const cfg = YAML.parse(nodeFs.readFileSync(file, "utf8")) ?? {};
    cfg.projects = {
      ...cfg.projects,
      added: { tracker: { id: "github", org: "acme" }, default: true },
    };
    nodeFs.writeFileSync(file, YAML.stringify(cfg));
    return "added";
  },
}));

import { run } from "../../commands/setup.js";
import { isolateHome, restoreHome } from "./helpers/sandbox_home.js";

// Never the real home: setup runs the real projectsStep, which migrates (and stamps workspaces in)
// whatever config, secrets and workspaces root it finds. A test may point at its own config on top.
const realHome = nodeOs.homedir();
const realPath = process.env.PATH;
let tmpHome: string;
beforeEach(() => {
  tmpHome = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "setup-home-"));
  const file = nodePath.join(tmpHome, ".werkmeister", "config.yaml");
  nodeFs.mkdirSync(nodePath.dirname(file));
  nodeFs.writeFileSync(file, "version: 1\n");
  process.env.WERKMEISTER_CONFIG_FILE = file;
  isolateHome(tmpHome);
  // No real CLI either: gh can still write its state under HOME after it exits, which fails the rmSync below.
  process.env.PATH = nodePath.join(tmpHome, "no-bin");
});
afterEach(() => {
  process.env.PATH = realPath;
  restoreHome();
  delete process.env.WERKMEISTER_CONFIG_FILE;
  nodeFs.rmSync(tmpHome, { recursive: true, force: true });
});

it("every test runs on a temp home and config, never the real ones", () => {
  expect(nodeOs.homedir()).not.toBe(realHome);
  expect(process.env.WERKMEISTER_CONFIG_FILE?.startsWith(tmpHome)).toBe(true);
  expect(process.env.WERKMEISTER_WORKSPACES_ROOT).toBeUndefined();
});

it("a pending step warns 'Setup incomplete', never 'Machine is set up', and does not exit 1", async () => {
  const exit = vi.spyOn(process, "exit").mockImplementation((() => {
    throw new Error("exit");
  }) as never);
  vi.spyOn(console, "log").mockImplementation(() => {});
  await run({ yes: true });
  expect(exit).not.toHaveBeenCalled();
  expect(said.join("\n")).toContain("Setup incomplete");
  expect(said.join("\n")).not.toContain("Machine is set up");
});

// SW-842: setup rebuilds config.yaml from a fixed key list; the hand-set ask-rules opt-out must survive it.
it("keeps a hand-set workspace_ask_rules: false", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "setup-cfg-")), "config.yaml");
  fs.writeFileSync(file, "workspace_ask_rules: false\n");
  vi.stubEnv("WERKMEISTER_CONFIG_FILE", file);
  vi.spyOn(process, "exit").mockImplementation((() => {
    throw new Error("exit");
  }) as never);
  vi.spyOn(console, "log").mockImplementation(() => {});
  saved.length = 0;
  try {
    await run({ yes: true });
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
  expect(saved.at(-1)?.workspace_ask_rules).toBe(false);
});

/** Everything present except `docker`, which is not on PATH (127). */
const noDocker = (cmd: string[]): [number, string] =>
  cmd[0] === "docker" ? [127, "docker: command not found"] : [0, `${cmd[0]} 1.0`];

it("SW-637: without docker it exits 1 before any question and writes nothing", async () => {
  prereqRunner = noDocker;
  asked.length = 0;
  saved.length = 0;
  const exit = vi.spyOn(process, "exit").mockImplementation((() => {
    throw new Error("exit");
  }) as never);
  const printed: string[] = [];
  vi.spyOn(console, "log").mockImplementation((m: string) => printed.push(m));
  try {
    await expect(run({ yes: true })).rejects.toThrow("exit");
  } finally {
    prereqRunner = null;
  }
  expect(exit).toHaveBeenCalledWith(1);
  expect(asked).toEqual([]);
  expect(saved).toEqual([]);
  const out = printed.join("\n");
  expect(out).toContain("docker: not on PATH");
  expect(out).toContain("https://docs.docker.com/engine/install/");
});

it("SW-637: --check reports the same docker row and exits 1", async () => {
  prereqRunner = noDocker;
  const exit = vi.spyOn(process, "exit").mockImplementation((() => {
    throw new Error("exit");
  }) as never);
  const printed: string[] = [];
  vi.spyOn(console, "log").mockImplementation((m: string) => printed.push(m));
  try {
    await expect(run({ check: true })).rejects.toThrow("exit");
  } finally {
    prereqRunner = null;
  }
  expect(exit).toHaveBeenCalledWith(1);
  expect(printed.join("\n")).toContain("docker: not on PATH");
});

// SW-852: every top-level section setup never asks about survives, not only a fixed list.
it("keeps hand-set budget, models and github_ingest", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "setup-cfg-")), "config.yaml");
  fs.writeFileSync(
    file,
    "budget:\n  host_load: 0.5\nmodels:\n  default: opus\ngithub_ingest:\n  queue_url: https://sqs/q\n",
  );
  vi.stubEnv("WERKMEISTER_CONFIG_FILE", file);
  vi.spyOn(process, "exit").mockImplementation((() => {
    throw new Error("exit");
  }) as never);
  vi.spyOn(console, "log").mockImplementation(() => {});
  saved.length = 0;
  try {
    await run({ yes: true });
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
  expect(saved.at(-1)?.budget).toEqual({ host_load: 0.5 });
  expect(saved.at(-1)?.models).toEqual({ default: "opus" });
  expect(saved.at(-1)?.github_ingest).toEqual({ queue_url: "https://sqs/q" });
});

// SW-641: the demo apps need k8s-forwards, so with no kube context setup doesn't offer them.
it("offers the demo apps only with a kube context", async () => {
  vi.spyOn(process, "exit").mockImplementation((() => {
    throw new Error("exit");
  }) as never);
  vi.spyOn(console, "log").mockImplementation(() => {});

  for (const ctx of [null, "orbstack"]) {
    kubeContext = ctx;
    asked.length = 0;
    said.length = 0;
    await run({ yes: true });
    expect(asked.some((q) => q.includes("demo apps"))).toBe(ctx !== null);
    expect(said.join("\n").includes("Skipping the demo apps")).toBe(ctx === null);
  }
});

/** A temp config.yaml (and an empty workspaces root, so migration stamps nothing real) for one run. */
async function runWith(
  cfg: Record<string, unknown>,
  args: Record<string, unknown>,
  sharedProjects?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const dir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "setup-cfg-"));
  const file = nodePath.join(dir, "config.yaml");
  nodeFs.mkdirSync(nodePath.join(dir, "ws"));
  if (sharedProjects) {
    const org = nodePath.join(dir, "standards", ".werkmeister");
    nodeFs.mkdirSync(org, { recursive: true });
    nodeFs.writeFileSync(
      nodePath.join(org, "projects.yaml"),
      YAML.stringify({ projects: sharedProjects }),
    );
  }
  nodeFs.writeFileSync(
    file,
    YAML.stringify({
      paths: { repos_root: dir, workspaces_root: nodePath.join(dir, "ws") },
      ...cfg,
    }),
  );
  vi.stubEnv("WERKMEISTER_CONFIG_FILE", file);
  vi.spyOn(process, "exit").mockImplementation((() => {
    throw new Error("exit");
  }) as never);
  vi.spyOn(console, "log").mockImplementation(() => {});
  saved.length = 0;
  said.length = 0;
  asked.length = 0;
  try {
    await run(args);
  } finally {
    vi.unstubAllEnvs();
    nodeFs.rmSync(dir, { recursive: true, force: true });
  }
  return saved.at(-1) ?? {};
}

const JIRA_SW = {
  tracker: { id: "jira", site: "jory.atlassian.net", email: "j@jory.dev", project: "SW" },
  default: true,
};

it("--yes with no projects warns that workspaces need one", async () => {
  await runWith({}, { yes: true });
  expect(said.join("\n")).toMatch(/\[warn\].*no projects.*werkmeister project add/);
  expect(asked.filter((q) => q.includes("Add a project?"))).toEqual([]);
});

it("section 5 lists each project, its tracker and the default", async () => {
  await runWith(
    { projects: { acme: JIRA_SW, tools: { tracker: { id: "github", repos: ["acme/api"] } } } },
    { yes: true },
  );
  const out = said.join("\n");
  expect(out).toContain("acme  jira SW @ jory.atlassian.net  default");
  expect(out).toContain("tools  github acme/api");
  expect(out).not.toMatch(/no projects/);
});

// The incomplete main migration leaves is a project too: listed with the command that finishes it, and counted.
it("section 5 lists an incomplete project with the command that finishes it", async () => {
  await runWith({ projects: { main: { tracker: { id: "jira" }, default: true } } }, { yes: true });
  const out = said.join("\n");
  expect(out).toContain("main  incomplete — run `werkmeister project add main`");
  expect(out).not.toMatch(/no projects/);
});

it("section 5 lists the shared projects, and setup writes none of their fields (SW-1597)", async () => {
  const tracker = (project: string) => ({ id: "jira", site: "jory.atlassian.net", project });
  const own = { sw: { tracker: { email: "j@jory.dev" }, default: true } };
  const written = await runWith(
    { projects: own },
    { yes: true },
    { sw: { tracker: tracker("SW"), group_cap: 15 }, ops: { tracker: tracker("OPS") } },
  );
  const out = said.join("\n");
  expect(out).toContain("sw  jira SW @ jory.atlassian.net  default");
  expect(out).toContain("ops  incomplete — run `werkmeister project add ops`");
  expect(written.projects).toEqual(own);
});

it("writes no jira: and no overrides.issue_tracker once the projects step has run", async () => {
  const written = await runWith(
    {
      projects: { acme: JIRA_SW },
      overrides: { issue_tracker: "jira", issue_statuses: { done: "Shipped" }, browser: "chrome" },
      jira: { base_url: "https://jory.atlassian.net", email: "j@jory.dev" },
    },
    { yes: true },
  );
  expect(written.jira).toBeUndefined();
  const overrides = written.overrides as Record<string, unknown>;
  expect(overrides.issue_tracker).toBeUndefined();
  expect(overrides.issue_statuses).toBeUndefined();
  expect(overrides.browser).toBe("chrome");
  expect(Object.keys(written.projects as object)).toEqual(["acme"]);
});

it("keeps the old settings when the projects step failed, so a re-run can still migrate them; exits 1", async () => {
  migrationFails = true;
  try {
    const jira = { base_url: "https://jory.atlassian.net", email: "j@jory.dev" };
    // The rest of setup still runs and writes; the failed step makes the exit non-zero (after its ✗ line).
    await expect(
      runWith(
        { overrides: { issue_tracker: "github", issue_done_status: "Shipped" }, jira },
        { yes: true },
      ),
    ).rejects.toThrow("exit");
    expect(process.exit).toHaveBeenCalledWith(1);
    expect(said.join("\n")).toMatch(/projects migration failed/);
    const written = saved.at(-1) ?? {};
    expect(written.jira).toEqual(jira);
    expect(written.overrides).toMatchObject({
      issue_tracker: "github",
      issue_done_status: "Shipped",
    });
  } finally {
    migrationFails = false;
  }
});

it("interactive: offers Add a project? until declined, yes by default only with none", async () => {
  const tty = process.stdin.isTTY;
  process.stdin.isTTY = true;
  adds = 0;
  try {
    const written = await runWith({}, {});
    // Yes with no projects (one is added), then no.
    expect(asked.filter((q) => q.includes("Add a project?"))).toHaveLength(2);
    expect(adds).toBe(1);
    // The project added during the wizard survives its final write.
    expect(Object.keys(written.projects as object)).toEqual(["added"]);
    expect(said.join("\n")).toContain("added  github acme  default");
  } finally {
    process.stdin.isTTY = tty;
  }
});
