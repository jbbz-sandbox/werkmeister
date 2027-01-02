/**
 * The env and `docker` binary for a child process. Builtins only, apart from tool_bins.ts: the PR guard
 * runs on every Bash call and must not load config.ts's yaml or the logger.
 */
import os from "node:os";
import path from "node:path";

// A calling git (rebase --exec, hooks) exports these, and they beat `git -C <dir>`:
// the call would act on the caller's repo instead of <dir> (SW-520).
const GIT_REPO_VARS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"];

/** *env* without the variables that point git at a repo other than its cwd / `-C`. */
export function gitEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !GIT_REPO_VARS.includes(k)));
}

/**
 * Env for a child `werkmeister` process. The wrapper has to find a `node` runtime
 * (and `docker`, `git`, `gh` downstream of it), which the stripped PATH a
 * GUI-launched process inherits often can't — prepend the usual tool dirs.
 * Those dirs beat a fake earlier on PATH, so fake gh/docker through tool_bins.ts's `toolBin` overrides.
 *
 * Exported for the same reason as {@link sandbox.resolveSandboxBin}: callers that spawn // name-check: ignore
 * the CLI themselves need this env, not a hand-rolled approximation of it.
 */
export function childEnv(): NodeJS.ProcessEnv {
  const extra = [
    path.join(os.homedir(), ".local", "bin"),
    path.join(os.homedir(), ".cargo", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ];
  const current = process.env.PATH ? process.env.PATH.split(path.delimiter) : [];
  const merged = [...new Set([...extra, ...current])].join(path.delimiter);
  // Every child is aimed at a workspace dir, never at the repo of a git that started us.
  return gitEnv({ ...process.env, PATH: merged });
}

/** `docker`, or $WERKMEISTER_DOCKER_BIN (tests and fixture exercises point it at a fake; SW-208). */
export const dockerBin = () => process.env["WERKMEISTER_DOCKER_BIN"] || "docker";
