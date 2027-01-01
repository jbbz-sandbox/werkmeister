/** Child processes that see only a short list of the caller's variables and end with everything they started. */
import { spawn } from "node:child_process";
import path from "node:path";

const PASSED = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "TZ",
  "TERM",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
];

export type Env = Record<string, string>;

/** The caller's variables named in {@link PASSED} and *also*: the rest may hold its credentials. */
export function callerEnv(also: string[] = []): Env {
  const env: Env = {};
  for (const name of [...PASSED, ...also]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  // The werkmeister launcher also finds a node that is not on PATH, and the agent's tests need one.
  env.PATH = [env.PATH, path.dirname(process.execPath)].filter(Boolean).join(path.delimiter);
  return env;
}

export interface Ran {
  /** null when a signal or the time limit ended it. */
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Waits for the exit. At *timeoutMs* the whole group is killed; an abort kills it too, and rejects. */
export function runChild(
  command: string,
  args: string[],
  o: { cwd: string; env: Env; timeoutMs: number; signal?: AbortSignal },
): Promise<Ran> {
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) return reject(o.signal.reason);
    const child = spawn(command, args, {
      cwd: o.cwd,
      env: o.env,
      detached: true,
      // `workspace init` waits for a stdin that is not a terminal (SW-323).
      stdio: ["ignore", "pipe", "pipe"],
    });
    const ran = { stdout: "", stderr: "" };
    child.stdout.setEncoding("utf8").on("data", (d) => (ran.stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (ran.stderr += d));
    const killGroup = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group is already gone.
      }
    };
    const timer = setTimeout(killGroup, o.timeoutMs);
    o.signal?.addEventListener("abort", killGroup, { once: true });
    const settle = (done: () => void) => {
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", killGroup);
      done();
    };
    child.on("error", (error) => settle(() => reject(error)));
    // A process it left behind holds the pipes open, and `close` would wait for that one.
    child.on("exit", killGroup);
    child.on("close", (code) =>
      settle(() => (o.signal?.aborted ? reject(o.signal.reason) : resolve({ code, ...ran }))),
    );
  });
}

export async function git(cwd: string, env: Env, ...args: string[]): Promise<string> {
  const ran = await runChild("git", args, { cwd, env, timeoutMs: 60_000 });
  if (ran.code === 0) return ran.stdout;
  throw new Error(`git ${args[0]} exited ${ran.code} in ${cwd}: ${ran.stderr.trim()}`);
}
