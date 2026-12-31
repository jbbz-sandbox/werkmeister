/**
 * Synchronous subprocess helpers over `spawnSync`.
 *
 * `timeout` is in SECONDS, not milliseconds. `WERKMEISTER_TIMEOUT_SCALE` multiplies it:
 * test-only, so a slow-call test can wait a tenth as long (SW-406).
 *
 * Errors: a `ProcError` is thrown when
 *   - the executable is missing        (err.code === "ENOENT")
 *   - the timeout elapsed              (err.code === "ETIMEDOUT")
 *   - `check: true` and exit != 0      (err.code === undefined)
 * carrying `status`, `stdout`, `stderr`, and the `cmd` that ran.
 */

import { spawn, spawnSync } from "node:child_process";
import { noteCall } from "./metrics.js";
import { gitEnv, toolBin } from "./tool_bins.js";

export { gitEnv };

const spawnEnv = (
  cmd: string[],
  { env, pin }: Pick<RunOptions, "env" | "pin">,
): NodeJS.ProcessEnv | undefined => (cmd[0] === "git" ? { ...gitEnv(env), ...pin } : env);

export const timeoutMs = (seconds: number): number =>
  seconds * Number(process.env["WERKMEISTER_TIMEOUT_SCALE"] || 1) * 1000;

export interface RunOptions {
  /** Throw a ProcError when the command exits non-zero. */
  check?: boolean;
  /** Capture stdout/stderr as strings. Default: inherit. */
  capture?: boolean;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** record_git.ts's `GIT_DIR` and the like, which a git call otherwise drops from *env*. */
  pin?: Record<string, string>;
  /** Text piped to stdin. */
  input?: string;
  /** Explicit inherit — same as omitting `capture`; kept for readable call sites. */
  stdio?: "inherit";
  /** Timeout in seconds. */
  timeout?: number;
  /** The most bytes of captured output before `run` fails. Default: Node's 1 MiB. `runAsync` has no limit. */
  maxBuffer?: number;
}

/**
 * A finished command's exit status and output, as the runner in
 * `run` in {@link PruneDeps} returns it.
 *
 * @example
 * ```ts
 * import type { PruneDeps, RunResult } from "werkmeister-core/sdk";
 *
 * const dryRun: PruneDeps["run"] = (argv): RunResult => {
 *   console.log(`would run: ${argv.join(" ")}`);
 *   return { status: 0, stdout: "", stderr: "" };
 * };
 * console.log(dryRun(["docker", "volume", "ls"]).status);
 * ```
 */
export interface RunResult {
  /** The exit code. */
  status: number;
  /** What it printed on stdout. */
  stdout: string;
  /** What it printed on stderr. */
  stderr: string;
}

export class ProcError extends Error {
  status: number;
  stdout: string;
  stderr: string;
  cmd: string[];
  /** "ENOENT" (missing executable), "ETIMEDOUT" (timeout), else undefined. */
  code?: string;

  constructor(
    message: string,
    cmd: string[],
    status: number,
    stdout = "",
    stderr = "",
    code?: string,
  ) {
    super(message);
    this.name = "ProcError";
    this.cmd = cmd;
    this.status = status;
    this.stdout = stdout;
    this.stderr = stderr;
    this.code = code;
  }
}

export function run(cmd: string[], opts: RunOptions = {}): RunResult {
  const start = Date.now();
  try {
    const res = runSync(cmd, opts);
    noteCall(cmd[0], cmd.slice(1), opts.cwd, res.status, res.stderr, start);
    return res;
  } catch (e) {
    if (e instanceof ProcError) noteCall(cmd[0], cmd.slice(1), opts.cwd, e.status, e.stderr, start);
    throw e;
  }
}

function runSync(cmd: string[], opts: RunOptions): RunResult {
  const stdio: ("pipe" | "inherit")[] = opts.capture
    ? ["pipe", "pipe", "pipe"]
    : ["inherit", "inherit", "inherit"];
  if (opts.input !== undefined) stdio[0] = "pipe";

  const res = spawnSync(toolBin(cmd[0]), cmd.slice(1), {
    cwd: opts.cwd,
    env: spawnEnv(cmd, opts),
    input: opts.input,
    timeout: opts.timeout !== undefined ? timeoutMs(opts.timeout) : undefined,
    ...(opts.maxBuffer && { maxBuffer: opts.maxBuffer }),
    encoding: "utf8",
    stdio,
  });

  const stdout = res.stdout ?? "";
  const stderr = res.stderr ?? "";

  if (res.error) {
    const code = (res.error as NodeJS.ErrnoException).code;
    if (code === "ETIMEDOUT") {
      throw new ProcError(
        `Command timed out after ${opts.timeout}s: ${cmd.join(" ")}`,
        cmd,
        res.status ?? -1,
        stdout,
        stderr,
        "ETIMEDOUT",
      );
    }
    if (code === "ENOENT") {
      throw new ProcError(`Command not found: ${cmd[0]}`, cmd, -1, stdout, stderr, "ENOENT");
    }
    throw new ProcError(
      `Command failed to start: ${cmd.join(" ")} (${res.error.message})`,
      cmd,
      res.status ?? -1,
      stdout,
      stderr,
      code,
    );
  }

  // Killed by signal -> negative status.
  const status = res.status ?? -1;

  if (opts.check && status !== 0) {
    throw new ProcError(
      `Command failed with exit code ${status}: ${cmd.join(" ")}`,
      cmd,
      status,
      stdout,
      stderr,
    );
  }
  return { status, stdout, stderr };
}

/** Run with capture + check semantics and return trimmed stdout. */
export function capture(cmd: string[], opts: RunOptions = {}): string {
  return run(cmd, { ...opts, capture: true, check: true }).stdout.trim();
}

export interface AsyncRunOptions extends RunOptions {
  /**
   * Aborting kills the child and rejects with a ProcError whose `code` is
   * "ABORT_ERR". A synchronous `run` has no equivalent, which is the whole
   * reason this function exists.
   */
  signal?: AbortSignal;
}

/**
 * The async, cancellable sibling of {@link run}.
 *
 * Same options and the same ProcError contract, plus `signal`. Use it for
 * anything that can run for more than a moment -- compose, playwright,
 * telepresence -- so a caller that is not a dying CLI process can still stop it.
 *
 * An abort and a timeout both kill the child, and a child that traps the
 * signal picks its own exit status, so the two are told apart by asking the
 * AbortSignal rather than by the exit or by which event arrives first: Node
 * emits "error" for an abort and only "close" for a timeout, but nothing orders
 * them against each other.
 */
export function runAsync(cmd: string[], opts: AsyncRunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const stdio: ("pipe" | "inherit")[] = opts.capture
      ? ["pipe", "pipe", "pipe"]
      : ["inherit", "inherit", "inherit"];
    if (opts.input !== undefined) stdio[0] = "pipe";

    const child = spawn(toolBin(cmd[0]), cmd.slice(1), {
      cwd: opts.cwd,
      env: spawnEnv(cmd, opts),
      stdio,
      signal: opts.signal,
    });
    // Not spawn's own `timeout`: Node leaves that timer running when the command is missing,
    // and it holds the process open for the whole timeout after the ENOENT.
    const timer =
      opts.timeout !== undefined
        ? setTimeout(() => child.kill(), timeoutMs(opts.timeout))
        : undefined;

    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d) => (stdout += d.toString()));
    child.stderr?.on("data", (d) => (stderr += d.toString()));
    if (opts.input !== undefined) {
      child.stdin?.end(opts.input);
    }

    // Both "error" and "close" can fire for one child; the first verdict wins.
    let settled = false;
    const fail = (message: string, status: number, code?: string): void => {
      if (settled) return;
      settled = true;
      noteCall(cmd[0], cmd.slice(1), opts.cwd, status, stderr, start);
      reject(new ProcError(message, cmd, status, stdout, stderr, code));
    };
    const done = (status: number): void => {
      if (settled) return;
      settled = true;
      noteCall(cmd[0], cmd.slice(1), opts.cwd, status, stderr, start);
      resolve({ status, stdout, stderr });
    };
    const aborted = (): boolean => opts.signal?.aborted === true;

    child.on("error", (e) => {
      clearTimeout(timer);
      const code = (e as NodeJS.ErrnoException).code;
      if (aborted()) {
        fail(`Command aborted: ${cmd.join(" ")}`, -1, "ABORT_ERR");
        return;
      }
      if (code === "ENOENT") {
        fail(`Command not found: ${cmd[0]}`, -1, "ENOENT");
        return;
      }
      fail(`Command failed to start: ${cmd.join(" ")} (${e.message})`, -1, code);
    });

    child.on("close", (status) => {
      clearTimeout(timer);
      if (aborted()) {
        fail(`Command aborted: ${cmd.join(" ")}`, -1, "ABORT_ERR");
        return;
      }
      // Not aborted, so a kill can only be the timeout above. Asked of
      // the child, not its exit shape: docker compose traps the SIGTERM and exits
      // 130 with no signal (SW-86).
      if (child.killed && opts.timeout !== undefined) {
        fail(`Command timed out after ${opts.timeout}s: ${cmd.join(" ")}`, -1, "ETIMEDOUT");
        return;
      }
      const code = status ?? -1;
      if (opts.check && code !== 0) {
        fail(`Command failed with exit code ${code}: ${cmd.join(" ")}`, code);
        return;
      }
      done(code);
    });
  });
}
