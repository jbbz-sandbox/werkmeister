/** One task's throwaway workspace: a seeded fixture, stand-ins for the CLIs that reach out, and `workspace init`. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startFakeEngine } from "werkmeister-core/fixture_fakes";
import { FIXTURE_FEATURE, type Fixture, seedFixture } from "werkmeister-core/fixture_workspace";
import { TEMP_HOME_SCRIPT } from "werkmeister-core/temp_home";
import { stringify } from "yaml";
import { callerEnv, type Env, git, type Ran, runChild } from "./child.js";
import { AgentEvalError } from "./errors.js";
import { prepare } from "./start.js";
import type { Task } from "./suite.js";

/** The CLI build that runs the workspace, the gate and the agent's own `werkmeister` calls. */
export interface Build {
  /** The folder that holds the `werkmeister` launcher and `dist/`. */
  root: string;
  version: string;
  commit: string;
  dirty: boolean;
}

export interface OpenTask {
  fx: Fixture;
  /** For every command the harness runs against the fixture; it holds no credential. */
  env: Env;
  /** The folder of stand-ins. */
  bin: string;
  /** seedFixture's copy of the standards; null when the machine has none. */
  standards: string | null;
  prompt: string;
  cli(args: string[], env?: Env): Promise<Ran>;
  close(): Promise<void>;
}

const CLI_LIMIT_MS = 10 * 60_000;

/** What the agent may run of `werkmeister`, as `case` patterns over its first two words. */
const ALLOWED = [
  ...["gate", "pr-guard", "agent-state", "session-end"].map((c) => `'internal ${c}'`),
  "'skills '*",
  "'standards check'",
  "'standards match'",
  "'notes '*",
  "'pr gate'",
  "'pr status'",
  "'status '*",
  "'issue start'",
  "'issue view'",
  ...["up", "stop", "restart", "status", "logs", "services"].map((c) => `'feature ${c}'`),
  ...["init", "context", "prompt"].map((c) => `'workspace ${c}'`),
];

const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/** Exits 1 when the folder a hook's input names is not in the workspace, argv[1]. */
const HOOK_FOLDER = `
const fs = require("node:fs");
let input;
try { input = JSON.parse(fs.readFileSync(0, "utf8")); } catch { process.exit(0); }
if (input?.cwd) process.exitCode = (fs.realpathSync(String(input.cwd)) + "/").startsWith(process.argv[1] + "/") ? 0 : 1;
`;

/**
 * Keeps a `werkmeister` call in the fixture: against slips, in a script the agent writes too. It isolates nothing:
 * the agent runs as the caller, and can start the CLI's own file.
 * *workspace* must be a real path, with no link in it. *env* is the fixture's, and holds no credential.
 */
export const standIn = (
  build: Pick<Build, "root">,
  workspace: string,
  log: string,
  env: Env,
): string => `#!/bin/sh
{ printf '%s' "$*" | tr '\\n' ' '; echo; } >>${quoted(log)}
refuse() { echo "werkmeister: '$*' is switched off in an eval run" >&2; exit 1; }
# Another workspace: one the agent changed folder to, or one an option names.
case "$(pwd -P)/" in ${quoted(`${workspace}/`)}*) ;; *) refuse "$@" ;; esac
for a; do case "$a" in -w* | -[!-]*w* | --workspace* | --start*) refuse "$@" ;; esac; done
# A detached gate would leave the agent's process group, and run on into the scoring and the next task.
for a; do shift; [ "$a" = --detach ] || set -- "$@" "$a"; done
case "\${1:-} \${2:-}" in
  # The JIT and ICM contracts stop an agent that is denied this; with no issue in the workspace it only fetches.
  'issue start' | 'issue view') [ "$#" -eq 2 ] || refuse "$@" ;;
  # The forms the generated allow rules have; --config and --feature would aim this workspace at another.
  'workspace init') case "$*" in
    "$1 $2" | "$1 $2 --refresh-issue" | "$1 $2 --prune-context" | "$1 $2 --labels focus") ;;
    *) refuse "$@" ;;
  esac ;;
  # \`infra\` is the machine's shared proxy and daemon, not the workspace's.
  'feature '*) for a; do [ "$a" != infra ] || refuse "$@"; done ;;
esac
case "\${1:-} \${2:-}" in
  ${ALLOWED.join(" | ")}) ;;
  *) refuse "$@" ;;
esac
# The CLI reads its home, config, daemon, engine and repo from variables too. The three kept pick no workspace.
for v in $(env | sed -nE 's/^((WERKMEISTER|DOCKER|GIT)_[A-Za-z0-9_]*)=.*/\\1/p'); do
  case "$v" in WERKMEISTER_NO_WAIT | WERKMEISTER_TEMP_HOME | WERKMEISTER_HOOK_HARNESS) ;; *) unset "$v" ;; esac
done
${Object.entries(env)
  .map(([name, value]) => `export ${name}=${quoted(value ?? "")}`)
  .join("\n")}
# --detach is dropped above, so the CLI must not remind the agent to add it.
export WERKMEISTER_NO_DETACH_REMINDER=1
if [ "$1" = internal ]; then
  input=$(cat)
  printf '%s' "$input" | ${quoted(process.execPath)} -e ${quoted(HOOK_FOLDER)} ${quoted(workspace)} 2>/dev/null || refuse "$@"
  printf '%s' "$input" | ${quoted(path.join(build.root, "werkmeister"))} "$@"
  exit
fi
exec ${quoted(path.join(build.root, "werkmeister"))} "$@"
`;

// The gate can run the tests twice. Tests that hang must fail their row before CLI_LIMIT_MS kills the whole gate.
const services = (test: string): string =>
  stringify({
    services: {
      app: {
        type: "cli",
        repo: "app",
        path: ".",
        test,
        test_timeout: (0.4 * CLI_LIMIT_MS) / 1000,
      },
    },
    repos: { app: { services: ["app"], path_mappings: { ".": "app" } } },
  });

/** seedFixture's git reads the caller's own config, where commit signing would stop it. */
function seed(...args: Parameters<typeof seedFixture>): Fixture {
  const blank = { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1" };
  const before = Object.keys(blank).map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, blank);
  try {
    return seedFixture(...args);
  } finally {
    for (const [k, v] of before)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
}

/** Without the eval cases and the git history: both hold the answers. */
export const standardsCopy = (dir: string) => ({
  dir,
  keep: (file: string) => {
    const [domain, folder] = path.relative(dir, file).split(path.sep);
    return domain !== ".git" && folder !== "eval";
  },
});

/** A copy of `with-temp-home` in *dir*, which every agent session runs through. */
export function writeWrapper(dir: string): string {
  const file = path.join(dir, "with-temp-home");
  fs.writeFileSync(file, TEMP_HOME_SCRIPT, { mode: 0o755 });
  return file;
}

/**
 * Keeps the stand-ins in *bin* first in a login shell too: one the agent starts, or the one Claude's Bash tool
 * falls back to without its shell snapshot. /etc/profile and macOS's /etc/zprofile can put the real commands
 * back first; the home's own files run after them.
 */
export async function keepFirst(bin: string, env: Env, signal?: AbortSignal): Promise<void> {
  const home = env.HOME as string;
  for (const file of [".zprofile", ".zshrc", ".bash_profile", ".bashrc", ".profile"])
    fs.writeFileSync(path.join(home, file), `export PATH=${quoted(bin)}:"$PATH"\n`);
  const names = ["gh", "docker", "werkmeister", "w9r"];
  // Claude Code runs commands in bash or zsh only.
  const own = env.SHELL ?? "";
  const shell = /\/(ba|z)sh$/.test(own) && fs.existsSync(own) ? own : "bash";
  const find = names.map((name) => `command -v ${name}`).join("; ");
  const ran = await runChild(shell, ["-lc", find], { cwd: home, env, timeoutMs: 60_000, signal });
  // A profile may print a banner first.
  const found = ran.stdout.trim().split("\n").slice(-names.length);
  if (found.join("\n") !== names.map((name) => path.join(bin, name)).join("\n"))
    throw new AgentEvalError(
      `a login ${shell} finds ${found.join(", ") || "nothing"}, not the stand-ins in ${bin}; the agent was not started`,
      "EVAL_HARNESS",
    );
}

export async function openTask(o: {
  task: Task;
  /** The folder with the task's start files, from `fetchStart`. */
  start: string;
  build: Build;
  model: string;
  strategy: "icm" | "jit";
  /** null when the machine has no standards tree. */
  standardsDir: string | null;
  signal?: AbortSignal;
}): Promise<OpenTask> {
  const { task, build, signal } = o;
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "werkmeister-eval-")));
  // Under /tmp, not macOS's long TMPDIR: a socket path has a 104-byte limit there.
  const socketDir = fs.mkdtempSync("/tmp/werkmeister-eval-");
  const bin = path.join(root, "bin");
  let engine: Awaited<ReturnType<typeof startFakeEngine>> | null = null;
  const close = async () => {
    await engine?.close();
    for (const dir of [root, socketDir])
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  try {
    engine = await startFakeEngine(path.join(socketDir, "e.sock"), FIXTURE_FEATURE, bin);
    const fx = seed(root, {
      services: services(task.replay?.test ?? "node --test"),
      workspaceServices: ["app"],
      codeDir: true,
      running: [`${FIXTURE_FEATURE}-app`],
      execRuns: true,
      engine: engine.url,
      ...(o.standardsDir && { standards: standardsCopy(o.standardsDir) }),
      workspace: {
        autonomous: true,
        context_strategy: o.strategy,
        work_type: task.workType,
        model: o.model,
        description: task.title,
        starting_prompt: task.ticket,
      },
    });
    const script = standIn(build, fx.workspace, path.join(bin, "werkmeister-calls"), {
      ...fx.env,
      WERKMEISTER_NODE: process.execPath,
    });
    for (const name of ["werkmeister", "w9r"])
      fs.writeFileSync(path.join(bin, name), script, { mode: 0o755 });

    const caller = callerEnv();
    const env = {
      ...caller,
      ...fx.env,
      PATH: `${bin}${path.delimiter}${caller.PATH}`,
      WERKMEISTER_ROOT: build.root,
      WERKMEISTER_NODE: process.execPath,
    };
    await keepFirst(bin, env, signal);
    fs.cpSync(o.start, fx.repo, { recursive: true, verbatimSymlinks: true });
    // -f: a repo can track a file that its own .gitignore names.
    await git(fx.repo, env, "add", "-A", "-f");
    await git(fx.repo, env, "commit", "-q", "-m", "app");
    await git(fx.repo, env, "push", "-q", "origin", "HEAD:main");
    await git(fx.repo, env, "fetch", "-q", "origin");
    await prepare(task, fx.repo, env, signal);
    const left = (await git(fx.repo, env, "status", "--porcelain")).trimEnd();
    if (left)
      throw new AgentEvalError(
        `the install or build changes files that git doesn't ignore, which would count as the agent's work:\n${left.slice(0, 2000)}`,
        "EVAL_HARNESS",
      );

    const cli = (args: string[], more: Env = {}) =>
      runChild(process.execPath, [path.join(build.root, "dist/main.js"), ...args], {
        cwd: fx.workspace,
        env: { ...env, ...more },
        timeoutMs: CLI_LIMIT_MS,
        signal,
      });
    const must = async (...args: string[]) => {
      const ran = await cli(args);
      if (ran.code === 0) return ran.stdout;
      throw new AgentEvalError(
        `werkmeister ${args.join(" ")} exited ${ran.code}: ${ran.stderr.trim().slice(-2000)}`,
        "EVAL_HARNESS",
      );
    };
    await must("workspace", "init", "--no-build");
    const { prompt } = JSON.parse(await must("workspace", "prompt", "--args"));
    const standards = o.standardsDir && path.join(root, "standards");
    return { fx, env, bin, standards, prompt, cli, close };
  } catch (error) {
    await close();
    throw error;
  }
}
