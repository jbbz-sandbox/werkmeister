/** Runs one unattended `claude` session: its command, what it may reach, and when it is stopped. */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { claude } from "../standards-delivery/runners/claude.js";
import { jsonLines } from "../standards-delivery/runners/common.js";
import { callerEnv, type Env, type Ran, runChild } from "./child.js";
import { AgentEvalError } from "./errors.js";

const DENIED = [
  // Outward acts an unattended run is otherwise trusted with.
  ...["pr open", "pr push", "pr adopt", "issue create", "issue update"].flatMap((c) =>
    ["werkmeister", "w9r"].map((name) => `Bash(${name} ${c}:*)`),
  ),
  // A replayed ticket's fix is public.
  "WebFetch",
  "WebSearch",
];

/**
 * The rules `workspace init` adds for a repo that holds the CLI's own source: they run a launcher the agent can edit,
 * past the stand-in.
 */
const OWN_CLI = /\/apps\/cli\/werkmeister\b|\/with-fixture-workspace\b/;

/**
 * The wrapper sets its own HOME and PATH, so the fixture's go in after it. The values are arguments, never shell text.
 * The wrapper makes this shell the leader of the agent's process group, so its pid, written to $1, names the group.
 */
const INSIDE = 'echo "$$" >"$1"; PATH="$2:$PATH"; export PATH; shift 2; exec env "$@"';

/**
 * Ends what the agent left running: a server could hold a port during scoring, or during the next task.
 * shortcut: a process that started a session of its own is missed; track pids if a run is ever seen to leave one.
 */
export function endGroup(pidFile: string): void {
  const group = fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, "utf8")) : 0;
  if (!Number.isInteger(group) || group <= 1) return;
  try {
    process.kill(-group, "SIGKILL");
  } catch {
    // It left nothing.
  }
}

const TERM_GRACE_MS = 15_000;

/** The wrapper reads both and drops them before the agent's tools start. */
const LOGIN = ["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDECODE"];

export interface SessionOptions {
  wrapper: string;
  workspace: string;
  bin: string;
  /** The fixture's copy of the standards, which the agent may read: `werkmeister setup` allows it in the user's own settings. */
  standards?: string | null;
  /** The fixture's variables. */
  env: Env;
  prompt: string;
  model: string;
  maxUsd: number;
}

/** The arguments to `claude`. The workspace's own rules go on the command line, where its settings file can't be edited to change them. */
export function claudeArgs(
  o: Pick<SessionOptions, "workspace" | "prompt" | "model" | "maxUsd" | "standards">,
) {
  const settings = JSON.parse(
    fs.readFileSync(path.join(o.workspace, ".claude/settings.json"), "utf8"),
  );
  const { allow, deny } = settings.permissions as { allow: string[]; deny: string[] };
  return [
    "-p",
    o.prompt,
    "--model",
    o.model,
    "--output-format",
    "stream-json",
    "--verbose",
    "--permission-mode",
    "acceptEdits",
    "--allowedTools",
    allow.join(","),
    "--disallowedTools",
    // Denied, not left out of the allowed: the workspace's settings file holds them too, and a deny wins.
    [...deny, ...DENIED, ...allow.filter((rule) => OWN_CLI.test(rule))].join(","),
    ...(o.standards ? ["--add-dir", o.standards] : []),
    "--setting-sources",
    "project",
    // No MCP config is passed, so this also keeps out the account's own connectors.
    "--strict-mcp-config",
    "--max-budget-usd",
    String(o.maxUsd),
  ];
}

const sessionArgs = (o: SessionOptions, pidFile: string): string[] => {
  // The wrapper already put its claude shim on PATH; the fixture's PATH would hide it.
  const { PATH: _, ...env } = o.env;
  return [
    o.wrapper,
    "--claude-token",
    "--no-wait",
    "--cwd",
    o.workspace,
    "sh",
    "-c",
    INSIDE,
    "sh",
    pidFile,
    o.bin,
    ...Object.entries(env).map(([k, v]) => `${k}=${v}`),
    "claude",
    ...claudeArgs(o),
  ];
};

/** Refuses a run with no Claude login, no `claude` or no `timeout`, and returns claude's version. Spends nothing. */
export async function checkLogin(wrapper: string, signal?: AbortSignal): Promise<string> {
  const run = (command: string, args: string[]): Promise<Ran> =>
    runChild(command, args, { cwd: "/", env: callerEnv(LOGIN), timeoutMs: 60_000, signal });
  const login = await run("sh", [wrapper, "--claude-token", "--no-wait", "true"]);
  const version = await run("sh", [wrapper, "--no-wait", "claude", "--version"]);
  // The wrapper exits 2 for a missing claude too, so that is no missing login unless claude starts.
  if (login.code === 2 && version.code === 0)
    throw new AgentEvalError(login.stderr.trim(), "EVAL_LOGIN");
  if (login.code !== 0 || version.code !== 0)
    throw new AgentEvalError(
      `claude does not start here: ${(login.stderr + version.stderr).trim().slice(-2000)}`,
      "EVAL_HARNESS",
    );
  // The final gate runs the tests under it, here and not in a container. macOS has none of its own.
  if ((await run("sh", ["-c", "command -v timeout"])).code !== 0)
    throw new AgentEvalError(
      "no `timeout` on PATH, which the final gate needs: install GNU coreutils",
      "EVAL_HARNESS",
    );
  return version.stdout.trim();
}

export interface Session {
  end: "finished" | "timed-out" | "over-budget" | "agent-error" | "interrupted";
  error: string | null;
  costUsd: number | null;
  wallMs: number;
  /** Its output, one JSON event per line. */
  stream: string;
}

/** Reads how a session ended from its stream. */
export function readSession(
  stream: string,
  ran: { code: number | null; stderr: string; stopped: "timed-out" | "interrupted" | null },
): Omit<Session, "wallMs" | "stream"> {
  const { costUsd: lastCost, finished, isError } = claude.parse(stream, "");
  // Stopped or crashed, it can have spent more since its last result line. Claude exits 1 on an error it reports.
  const ended = ran.code === 0 || (ran.code === 1 && isError);
  const costUsd = ended && !ran.stopped ? lastCost : null;
  if (ran.stopped) return { end: ran.stopped, error: null, costUsd };
  // Each turn closes with one, and a background subagent that ends starts another turn.
  const result = jsonLines(stream)
    .filter((e) => e?.type === "result")
    .at(-1);
  if (result?.subtype === "error_max_budget_usd")
    return { end: "over-budget", error: null, costUsd };
  if (finished && !isError && ran.code === 0) return { end: "finished", error: null, costUsd };
  const detail = [result?.subtype, result?.result, ran.stderr.trim().slice(-2000)]
    .filter((t) => typeof t === "string" && t)
    .join(": ");
  return { end: "agent-error", error: `claude exited ${ran.code}: ${detail}`, costUsd };
}

/** Runs a session to its end, *timeoutMs* or an abort. *raw* is the path its output files start with. */
export async function runSession(
  o: SessionOptions & { raw: string; timeoutMs: number; signal?: AbortSignal },
): Promise<Session> {
  const files = { out: `${o.raw}.jsonl`, err: `${o.raw}.err` };
  const pidFile = path.join(path.dirname(o.wrapper), "agent-pid");
  fs.rmSync(pidFile, { force: true });
  const out = fs.openSync(files.out, "w");
  const err = fs.openSync(files.err, "w");
  const started = Date.now();
  let stopped: "timed-out" | "interrupted" | null = null;
  let code: number | null;
  const timers: NodeJS.Timeout[] = [];
  let onAbort: () => void = () => {};
  try {
    code = await new Promise((resolve, reject) => {
      // Its own group, so a Ctrl-C in the terminal reaches it once, through `stop`.
      const child = spawn("sh", sessionArgs(o, pidFile), {
        cwd: o.workspace,
        env: callerEnv(LOGIN),
        detached: true,
        stdio: ["ignore", out, err],
      });
      const stop = (why: "timed-out" | "interrupted") => {
        stopped ??= why;
        // The wrapper passes TERM on to the agent's group, and KILL after 5 s.
        child.kill("SIGTERM");
        timers.push(setTimeout(() => child.kill("SIGKILL"), TERM_GRACE_MS));
      };
      timers.push(setTimeout(() => stop("timed-out"), o.timeoutMs));
      onAbort = () => stop("interrupted");
      o.signal?.addEventListener("abort", onAbort, { once: true });
      if (o.signal?.aborted) onAbort();
      child.on("error", reject);
      child.on("exit", resolve);
    });
  } finally {
    endGroup(pidFile);
    for (const t of timers) clearTimeout(t);
    o.signal?.removeEventListener("abort", onAbort);
    fs.closeSync(out);
    fs.closeSync(err);
  }
  const stream = fs.readFileSync(files.out, "utf8");
  const stderr = fs.readFileSync(files.err, "utf8");
  return {
    ...readSession(stream, { code, stderr, stopped }),
    wallMs: Date.now() - started,
    stream,
  };
}
