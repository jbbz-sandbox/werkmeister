/** A task's start code: a made-up task's own `repo/`, or the files of the commit a replayed ticket names. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type Env, runChild } from "./child.js";
import { AgentEvalError } from "./errors.js";
import type { Task } from "./suite.js";

const FETCH_LIMIT_MS = 2 * 60_000;
/** For an install, and for a build. */
export const PREPARE_LIMIT_MS = 5 * 60_000;

/** Ends in an EVAL_HARNESS error unless the command exits 0. */
async function must(
  [command, ...args]: string[],
  o: { cwd: string; env: Env; timeoutMs: number; signal?: AbortSignal },
): Promise<void> {
  const line = [command, ...args].join(" ");
  const ran = await runChild(command as string, args, o).catch((cause) => {
    o.signal?.throwIfAborted();
    throw new AgentEvalError(`${line}: ${cause.message}`, "EVAL_HARNESS", { cause });
  });
  if (ran.code === 0) return;
  const why =
    ran.code === null
      ? `was killed, or did not end in ${o.timeoutMs / 60_000} min`
      : `exited ${ran.code}`;
  throw new AgentEvalError(
    `${line} ${why}: ${(ran.stdout + ran.stderr).trim().slice(-2000)}`,
    "EVAL_HARNESS",
  );
}

/**
 * The folder that holds *task*'s start files, with no git history. A replay's is made in the empty folder *dir*.
 * Only the named commit is fetched, so there is no later one for the agent to find.
 */
export async function fetchStart(
  task: Task,
  dir: string,
  env: Env,
  signal?: AbortSignal,
): Promise<string> {
  if (!task.replay) return path.join(task.dir, "repo");
  const { repo, commit } = task.replay;
  const store = path.join(dir, "fetched.git");
  const archive = path.join(dir, "start.tar");
  const start = path.join(dir, "start");
  fs.mkdirSync(store);
  fs.mkdirSync(start);
  const o = {
    cwd: store,
    env: {
      ...env,
      GIT_CONFIG_GLOBAL: os.devNull,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
    },
    timeoutMs: FETCH_LIMIT_MS,
    signal,
  };
  await must(["git", "init", "-q", "--bare"], o);
  // The commit's own .gitattributes could leave files out of an archive, or write commit ids into them.
  fs.mkdirSync(path.join(store, "info"), { recursive: true });
  fs.writeFileSync(path.join(store, "info/attributes"), "* -export-ignore -export-subst\n");
  await must(["git", "fetch", "-q", "--depth", "1", "--", repo, commit], o);
  await must(["git", "archive", "--format=tar", "-o", archive, commit], o);
  await must(["tar", "-xf", archive, "-C", start], o);
  // The gate would take its tests from the first, not from the task, and the second is for people's own sessions.
  for (const own of [".werkmeister/services.yaml", ".claude"])
    fs.rmSync(path.join(start, own), { recursive: true, force: true });
  // The agent runs while the start files are kept: the fetched repo names where it came from.
  for (const file of [store, archive]) fs.rmSync(file, { recursive: true, force: true });
  return start;
}

/** Runs a replay's install and build in *repo*. Does nothing for a made-up task. */
export async function prepare(
  task: Task,
  repo: string,
  env: Env,
  signal?: AbortSignal,
): Promise<void> {
  if (!task.replay) return;
  for (const command of [task.replay.install, task.replay.build])
    await must(command, { cwd: repo, env, timeoutMs: PREPARE_LIMIT_MS, signal });
}
