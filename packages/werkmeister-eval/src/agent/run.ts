/** Runs a suite task by task under a cost cap, and keeps the results file current as it goes. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { standardsDirPath } from "werkmeister-core/config";
import { ICM_TEMPLATES, stageDirs } from "werkmeister-core/icm_templates";
import { STRATEGY_IDS } from "werkmeister-core/strategies";
import { callerEnv, git } from "./child.js";
import { AgentEvalError } from "./errors.js";
import { type Build, type OpenTask, openTask, writeWrapper } from "./fixture.js";
import {
  claimResults,
  type EvalResults,
  isScored,
  rawDir,
  resultsPath,
  saveResults,
  type TaskResult,
  treeHash,
} from "./results.js";
import { scoreWork } from "./score.js";
import {
  approve,
  findPrFiles,
  gateCanRead,
  readEvents,
  readGate,
  scoreRun,
  stageHasOutput,
  stagesOf,
} from "./score_run.js";
import { checkLogin, runSession, type Session } from "./session.js";
import { fetchStart } from "./start.js";
import { loadSuite, type Task } from "./suite.js";

export const DEFAULTS = {
  harness: "claude",
  model: "claude-sonnet-5-6",
  contextStrategy: "icm",
  repeats: 1,
  taskUsd: 4,
  timeoutMin: 45,
} as const;

/** Node fires a timer longer than 2^31-1 ms at once. */
const MAX_TIMEOUT_MIN = Math.floor((2 ** 31 - 1) / 60_000);

export interface RunOptions {
  /** A folder's name under `suitesDir`. */
  suite: string;
  suitesDir: string;
  build: Build;
  capUsd: number;
  harness?: string;
  model?: string;
  contextStrategy?: string;
  repeats?: number;
  taskUsd?: number;
  timeoutMin?: number;
  /** Stage numbers, from 2, that each start in a new session. ICM only. */
  newSessionAt?: number[];
  out?: string;
  progress?: (line: string) => void;
  /** Ends the agent, saves what there is and removes the fixture. */
  signal?: AbortSignal;
}

type Settings = Required<Omit<RunOptions, "out" | "signal" | "contextStrategy">> & {
  contextStrategy: "icm" | "jit";
  signal?: AbortSignal;
};

function settingsOf(options: RunOptions): Settings {
  const bad = (why: string) => new AgentEvalError(why, "EVAL_USAGE");
  const harness = options.harness ?? DEFAULTS.harness;
  if (harness !== DEFAULTS.harness)
    throw bad(`--harness ${harness}: only ${DEFAULTS.harness} is supported`);
  const contextStrategy = STRATEGY_IDS.find(
    (id) => id === (options.contextStrategy ?? DEFAULTS.contextStrategy),
  );
  if (!contextStrategy) throw bad(`--context-strategy must be one of ${STRATEGY_IDS.join(", ")}`);
  const s: Settings = {
    ...options,
    harness,
    contextStrategy,
    model: options.model ?? DEFAULTS.model,
    repeats: options.repeats ?? DEFAULTS.repeats,
    taskUsd: options.taskUsd ?? DEFAULTS.taskUsd,
    timeoutMin: options.timeoutMin ?? DEFAULTS.timeoutMin,
    newSessionAt: options.newSessionAt ?? [],
    progress: options.progress ?? (() => {}),
  };
  if (!/^[a-z0-9-]+$/.test(s.suite)) throw bad(`${s.suite}: a suite's name, not a path`);
  if (!Number.isInteger(s.repeats) || s.repeats < 1)
    throw bad("--repeats must be a whole number from 1");
  for (const [name, value] of [
    ["--cap-usd", s.capUsd],
    ["--task-usd", s.taskUsd],
    ["--timeout-min", s.timeoutMin],
  ] as const)
    if (!Number.isFinite(value) || value <= 0) throw bad(`${name} must be a number above 0`);
  if (s.timeoutMin > MAX_TIMEOUT_MIN) throw bad(`--timeout-min must be at most ${MAX_TIMEOUT_MIN}`);
  if (s.taskUsd > s.capUsd)
    throw bad(`--task-usd ${s.taskUsd} is above --cap-usd ${s.capUsd}: no task could start`);
  return { ...s, newSessionAt: [...new Set(s.newSessionAt)].sort((a, b) => a - b) };
}

/** Refuses a stage some task doesn't have before anything is spent on the tasks that do. */
function checkStages(s: Settings, tasks: Task[]): void {
  if (!s.newSessionAt.length) return;
  if (s.contextStrategy !== "icm")
    throw new AgentEvalError("--new-session-at needs --context-strategy icm", "EVAL_USAGE");
  for (const task of tasks) {
    const count = stageDirs(ICM_TEMPLATES[task.workType] ?? []).length;
    const wrong = s.newSessionAt.find((n) => !Number.isInteger(n) || n < 2 || n > count);
    if (wrong !== undefined)
      throw new AgentEvalError(
        `--new-session-at ${wrong}: ${task.id} can start a new session at stages 2 to ${count}`,
        "EVAL_USAGE",
      );
  }
}

/** What the task's sessions left, and what they are charged against the cap. */
interface Work {
  sessions: Session[];
  end: Session["end"];
  error: string | null;
}

async function runSessions(
  s: Settings,
  open: OpenTask,
  wrapper: string,
  raw: string,
  charge: (usd: number) => void,
): Promise<Work> {
  const workspace = open.fx.workspace;
  const stages = stagesOf(workspace);
  const sessions: Session[] = [];
  const deadline = Date.now() + s.timeoutMin * 60_000;
  let left = s.taskUsd;
  for (const next of [...s.newSessionAt, null]) {
    const last = next === null ? undefined : stages[next - 2];
    const session = await runSession({
      wrapper,
      workspace,
      bin: open.bin,
      standards: open.standards,
      env: open.fx.env,
      prompt: last
        ? `${open.prompt}\n\nStop once stages/${last}/output/ is written: a new session goes on from there.`
        : open.prompt,
      model: s.model,
      maxUsd: left,
      raw: path.join(raw, `session-${sessions.length + 1}`),
      timeoutMs: deadline - Date.now(),
      signal: s.signal,
    });
    sessions.push(session);
    // No certain figure: charge the most it can have spent.
    const spent = session.costUsd ?? left;
    charge(spent);
    left = Number((left - spent).toFixed(4));
    const { end, error } = session;
    if (end !== "finished" || !last || !stageHasOutput(workspace, last))
      return { sessions, end, error };
    if (left <= 0) return { sessions, end: "over-budget", error: null };
  }
  throw new Error("the last session always returns");
}

/** Copies what a person needs to check a score by hand; the fixture itself is deleted. */
function keepRaw(open: OpenTask, raw: string): void {
  const home = open.fx.env.HOME as string;
  for (const [from, to] of [
    [path.join(home, ".claude/projects"), "transcripts"],
    [path.join(home, ".werkmeister/metrics"), "metrics"],
    [path.join(open.fx.workspace, "stages"), "stages"],
    [path.join(open.fx.workspace, ".werkmeister/notes"), "notes"],
    [open.fx.ghLog, "gh-calls"],
    [open.fx.dockerLog, "docker-calls"],
    [path.join(open.bin, "werkmeister-calls"), "werkmeister-calls"],
  ] as const)
    if (fs.existsSync(from))
      fs.cpSync(from, path.join(raw, to), { recursive: true, verbatimSymlinks: true });
}

interface TaskRun {
  s: Settings;
  task: Task;
  entry: TaskResult;
  wrapper: string;
  raw: string;
  standardsDir: string | null;
  charge: (usd: number) => void;
}

async function scoreTask(r: TaskRun, start: string, open: OpenTask, work: Work): Promise<void> {
  const { entry, raw } = r;
  const { fx, env } = open;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "werkmeister-eval-"));
  try {
    const scored = await scoreWork({
      task: r.task,
      start,
      worktree: fx.repo,
      dir,
      env,
      standardsDir: r.standardsDir,
      signal: r.s.signal,
    });
    entry.success = scored.success;
    entry.standards = scored.standards;
    entry.error = [work.error, scored.standardsError].filter(Boolean).join("; ") || null;
    fs.writeFileSync(path.join(raw, "changes.diff"), scored.diff);
    fs.writeFileSync(path.join(raw, "hidden-tests.tap"), scored.tests);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Read before the harness's own gate run adds to them.
  const events = readEvents(env.HOME as string);
  const prFiles = findPrFiles(fx.workspace);
  let gate: ReturnType<typeof readGate> | null = null;
  if (prFiles.length) {
    approve(prFiles);
    if (gateCanRead(fx.workspace)) {
      // A busy Mac's one rerun per PR file, which the agent's own gate can have used: without it, a failure under load is no 75.
      const state = path.join(fx.workspace, ".werkmeister");
      for (const name of fs.readdirSync(state))
        if (name.startsWith("mac-load-reruns-")) fs.rmSync(path.join(state, name));
      const ran = await open.cli(["pr", "gate", "--json"], { WERKMEISTER_NO_WAIT: "1" });
      fs.writeFileSync(path.join(raw, "gate.json"), ran.stdout);
      gate = readGate(ran);
    } else gate = { passed: false, rows: [] };
  }
  Object.assign(
    entry,
    scoreRun({
      home: env.HOME as string,
      workspace: fx.workspace,
      repo: fx.repo,
      events,
      gate,
      prFiles,
      finished: work.end === "finished",
      sessions: work.sessions,
    }),
  );
}

async function runTask(r: TaskRun): Promise<void> {
  const { s, task, entry, raw } = r;
  const startDir = fs.mkdtempSync(path.join(os.tmpdir(), "werkmeister-eval-"));
  try {
    fs.mkdirSync(raw);
    const start = await fetchStart(task, startDir, callerEnv(), s.signal);
    const open = await openTask({
      task,
      start,
      build: s.build,
      model: s.model,
      strategy: s.contextStrategy,
      standardsDir: r.standardsDir,
      signal: s.signal,
    });
    try {
      const work = await runSessions(s, open, r.wrapper, raw, r.charge);
      s.signal?.throwIfAborted();
      await scoreTask(r, start, open, work);
      if (work.end !== "interrupted") entry.status = work.end;
    } finally {
      // Reported only: a failure here must not replace the score, or the error that came first.
      for (const step of [() => keepRaw(open, raw), () => open.close()])
        try {
          await step();
        } catch (error) {
          s.progress(`${task.id}: clean-up: ${(error as Error).message}`);
        }
    }
  } catch (error) {
    if (s.signal?.aborted) {
      entry.error = "interrupted";
      return;
    }
    entry.status = "harness-error";
    entry.error = (error as Error).message;
  } finally {
    fs.rmSync(startDir, { recursive: true, force: true });
  }
}

const notRun = (task: Task, repeat: number): TaskResult => ({
  task: task.id,
  workType: task.workType,
  repeat,
  status: "not-run",
  error: null,
  success: null,
  run: null,
  standards: null,
  context: null,
});

async function commitOf(dir: string): Promise<string | null> {
  try {
    return (await git(dir, callerEnv(), "rev-parse", "HEAD")).trim();
  } catch {
    return null;
  }
}

export const allScored = (results: EvalResults): boolean => results.tasks.every(isScored);

/**
 * Runs every task of a suite, one at a time, and returns the results and the file they are in.
 * @throws AgentEvalError before anything is spent: a bad option or suite, no Claude login, or a results file that exists.
 */
export async function runSuite(
  options: RunOptions,
): Promise<{ file: string; results: EvalResults }> {
  const s = settingsOf(options);
  const suite = loadSuite(path.join(s.suitesDir, s.suite));
  checkStages(s, suite);

  // Outside every workspace, so an agent's edits can't reach the wrapper.
  const tools = fs.mkdtempSync(path.join(os.tmpdir(), "werkmeister-eval-"));
  try {
    const wrapper = writeWrapper(tools);
    const harnessVersion = await checkLogin(wrapper, s.signal);
    const started = new Date();
    const file = path.resolve(options.out ?? resultsPath(s.suite, started));
    const tree = standardsDirPath();
    const standardsDir = fs.existsSync(tree) ? fs.realpathSync(tree) : null;
    const standardsCommit = standardsDir && (await commitOf(standardsDir));

    const runs = Array.from({ length: s.repeats }, (_, i) =>
      suite.map((task) => ({ task, entry: notRun(task, i + 1) })),
    ).flat();
    const { root: _, ...werkmeister } = s.build;
    const results: EvalResults = {
      version: 1,
      suite: s.suite,
      startedAt: started.toISOString(),
      werkmeister,
      standardsCommit,
      standardsHash: standardsDir && treeHash(standardsDir),
      harness: DEFAULTS.harness,
      harnessVersion,
      model: s.model,
      contextStrategy: s.contextStrategy,
      newSessionAt: s.newSessionAt,
      repeats: s.repeats,
      capUsd: s.capUsd,
      taskUsd: s.taskUsd,
      timeoutMin: s.timeoutMin,
      spentUsd: 0,
      stopped: null,
      tasks: runs.map((r) => r.entry),
    };
    claimResults(file);
    saveResults(file, results);

    for (const [i, { task, entry }] of runs.entries()) {
      if (results.spentUsd + s.taskUsd > s.capUsd) {
        results.stopped = `$${results.spentUsd.toFixed(2)} spent: another task of up to $${s.taskUsd} could pass the $${s.capUsd} cap`;
        break;
      }
      s.progress(`${i + 1}/${runs.length} ${task.id}: running`);
      await runTask({
        s,
        task,
        entry,
        wrapper,
        raw: path.join(rawDir(file), `${task.id}-${entry.repeat}`),
        standardsDir,
        charge: (usd) => {
          results.spentUsd += usd;
        },
      });
      const passed = entry.success ? `, ${entry.success.passed ? "passed" : "failed"}` : "";
      const why = entry.error ? ` (${entry.error})` : "";
      s.progress(
        `${i + 1}/${runs.length} ${task.id}: ${entry.status}${passed}${why}, $${results.spentUsd.toFixed(2)} spent so far`,
      );
      if (s.signal?.aborted) {
        results.stopped = "interrupted";
        break;
      }
      saveResults(file, results);
    }
    saveResults(file, results);
    if (results.stopped) s.progress(`stopped: ${results.stopped}`);
    return { file, results };
  } finally {
    fs.rmSync(tools, { recursive: true, force: true });
  }
}
