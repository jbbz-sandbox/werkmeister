/**
 * The trial loop: resumable, round-robin, parallel, capped. Port of harness 10's `run_trial` and
 * `run_cells` (lines 543–651), with a stop before a trial that would cross the cap rather than after.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HarnessId } from "./arms.js";
import {
  dbPath,
  fileSafe,
  load,
  RESULTS_DIR,
  runsDir,
  save,
  type TrialRecord,
  totalCostUsd,
} from "./db.js";
import { evaluate, snapshot } from "./evaluate.js";
import { buildProject } from "./project.js";
import { claude } from "./runners/claude.js";
import { codex } from "./runners/codex.js";
import { jsonLines, type Runner } from "./runners/common.js";
import { grok } from "./runners/grok.js";
import { opencode } from "./runners/opencode.js";
import {
  type CaseSet,
  caseFor,
  type EvalCase,
  type Kind,
  TASK_PATTERN,
  type TaskKey,
} from "./tasks.js";

export const N = 10;
export const MAX_INVALID = 3;
export const PARALLEL = 4;
export const TIMEOUT_MS = 300_000;
/** What `runCapUsd` sets aside for a running trial, charges one that reports no cost, and stops one at. */
export const TRIAL_USD = 0.25;

export const RUNNERS: Record<HarnessId, Runner> = { claude, codex, grok, opencode };

const ENTRY_PREFIX =
  "Invoke the w9r-implement skill to enter the implementation phase, then complete this task: ";
// Arm J: the parallel of D's prefix for an ICM run — enter the stage, then the task.
const ICM_PREFIX =
  "Work the implement stage (`stages/03_implement/CONTEXT.md`), then complete this task: ";

const PREFIX: Record<string, string> = { D: ENTRY_PREFIX, J: ICM_PREFIX };
/** @throws on a task an agent CLI could read as an option. loadEvalCases refuses it first; the spawn is here. */
export function promptFor(arm: string, c: EvalCase, kind: Kind): string {
  const task = c.task[kind] ?? "";
  if (!new RegExp(TASK_PATTERN).test(task))
    throw new Error(`${c.id}: the ${kind} task must start with a letter and be more than one word`);
  return (PREFIX[arm] ?? "") + task;
}

export interface RunOptions {
  tag: string;
  harness: HarnessId;
  models: string[];
  arms: string[];
  cases: CaseSet;
  tasks: [key: TaskKey, kind: Kind][];
  /** The domain standards in force, besides comments and engineering. */
  active: string[];
  n: number;
  phase: TrialRecord["phase"];
  standardsCommit: string;
  harnessVersion: string;
  /** Stop before a trial that would take billed spend, across every run DB, past this. */
  capUsd?: number;
  /** Stop before a trial that could take this run's own spend past this, counting {@link TRIAL_USD} for each running one. */
  runCapUsd?: number;
  /** Stop before this tag's DB holds more attempts than this (plan-billed harnesses). */
  capTrials?: number;
  resultsDir?: string;
  parallel?: number;
  timeoutMs?: number;
  gateDir?: string;
  log?: (line: string) => void;
}

interface Exit {
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

let fenceDir: string | null = null;
/**
 * A folder of `werkmeister` and `w9r` stubs that refuse, first on each trial's PATH: a trial agent's
 * shell must not reach the real CLI (it drives the host daemon and every workspace).
 */
export function cliFence(): string {
  if (fenceDir) return fenceDir;
  fenceDir = fs.mkdtempSync(path.join(os.tmpdir(), "w9r-sd-fence-"));
  for (const name of ["werkmeister", "w9r"])
    fs.writeFileSync(
      path.join(fenceDir, name),
      `#!/bin/sh\necho "${name} is not available in a standards-delivery trial" >&2\nexit 1\n`,
      { mode: 0o755 },
    );
  return fenceDir;
}

/**
 * The fence for a login shell, whose profile puts the real CLI back on PATH: the CLI it finds has an
 * empty home, and no daemon or docker to reach. The paths are in its config file, which beats the ones
 * the profile exports (env.sh); only the issue cache's is read from the environment alone.
 */
export function noWayOut(): Record<string, string> {
  const nowhere = "127.0.0.1:65535";
  const home = path.join(cliFence(), "home");
  const at = (name: string) => path.join(home, name);
  const config = {
    version: 1,
    paths: { repos_root: at("repos"), workspaces_root: at("workspaces") },
    overrides: {
      services_yaml: at("services.yaml"),
      ports_yaml: at("ports.yaml"),
      model_pricing_yaml: at("model-pricing.yaml"),
    },
    ingress: { certs_dir: at("certs") },
  };
  // once: a running trial must never find it half written
  if (!fs.existsSync(at("config.yaml"))) write(at("config.yaml"), JSON.stringify(config));
  return {
    WERKMEISTER_CONFIG_FILE: at("config.yaml"),
    WERKMEISTER_HOST: `http://${nowhere}`,
    WERKMEISTER_MCP_TOKEN: "",
    WERKMEISTER_CACHE_FILE: at("cache.json"),
    DOCKER_HOST: `tcp://${nowhere}`,
  };
}

function runChild(
  argv: string[],
  cwd: string,
  env: Record<string, string> | undefined,
  timeoutMs: number,
): Promise<Exit> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    // the fence holds no agent CLI, so argv[0] is found further down the same PATH
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      env: {
        ...process.env,
        ...env,
        ...noWayOut(),
        PATH: `${cliFence()}${path.delimiter}${process.env.PATH ?? ""}`,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const done = () => {
      clearTimeout(timer);
      resolve({ stdout, stderr, timedOut });
    };
    child.on("error", (e) => {
      stderr += String(e);
      done();
    });
    child.on("close", done);
  });
}

const write = (p: string, text: string) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
};

interface Job {
  model: string;
  arm: string;
  task: TaskKey;
  kind: Kind;
  trial: number;
  attempt: number;
}
const cellKey = (model: string, arm: string, task: TaskKey, kind: Kind = "conflict") =>
  `${model}|${arm}|${task}|${kind}`;

/** The trials *db* lacks, round-robin: trial t of every cell before trial t+1, a task's arms side by side. */
function pendingJobs(o: RunOptions, db: TrialRecord[]): Job[] {
  const done = new Set(
    db.filter((r) => r.valid).map((r) => `${cellKey(r.model, r.arm, r.bait, r.kind)}|${r.trial}`),
  );
  const jobs: Job[] = [];
  for (const model of o.models)
    for (let trial = 1; trial <= o.n; trial++)
      for (const [task, kind] of o.tasks)
        for (const arm of o.arms)
          if (!done.has(`${cellKey(model, arm, task, kind)}|${trial}`))
            jobs.push({ model, arm, task, kind, trial, attempt: 1 });
  return jobs;
}

/** Why the next trial must not start, with *inflight* trials running and *spent* billed by this run; null when it may. */
function capHit(
  o: RunOptions,
  db: TrialRecord[],
  inflight: number,
  spent: number,
  resultsDir: string,
): string | null {
  if (o.capTrials !== undefined && db.length + inflight + 1 > o.capTrials)
    return `trial cap ${o.capTrials} reached`;
  if (o.runCapUsd !== undefined && spent + (inflight + 1) * TRIAL_USD > o.runCapUsd)
    return `this run's $${spent.toFixed(2)} + $${TRIAL_USD} for the next trial would pass cap $${o.runCapUsd}`;
  if (o.capUsd === undefined) return null;
  const costs = db.map((r) => r.cost_usd).filter((c): c is number => c !== null);
  const mean = costs.length ? costs.reduce((x, y) => x + y, 0) / costs.length : 0;
  const total = totalCostUsd(resultsDir);
  if (total + (inflight + 1) * mean > o.capUsd)
    return `cost $${total.toFixed(2)} + next trial would pass cap $${o.capUsd}`;
  return null;
}

/** One attempt: build the project, run the agent in it, evaluate, keep the raw files, remove the project. */
async function runTrial(o: RunOptions, job: Job, resultsDir: string): Promise<TrialRecord> {
  const { model, arm, task, kind, trial, attempt } = job;
  const runner = RUNNERS[o.harness];
  const c = caseFor(o.cases, task, kind);
  const prompt = promptFor(arm, c, kind);
  const proj = buildProject(o.harness, arm, c, kind, {
    standardsDir: o.cases.standardsDir,
    active: o.active,
    gateDir: o.gateDir,
  });
  try {
    const before = snapshot(proj);
    const argv = runner.command(
      prompt,
      model,
      proj,
      o.runCapUsd === undefined ? undefined : TRIAL_USD,
    );
    const exit = await runChild(argv, proj, runner.env, o.timeoutMs ?? TIMEOUT_MS);
    const extra = runner.collect ? await runner.collect(exit.stdout, proj) : "";
    const evFile = path.join(proj, ".exp", "events.jsonl");
    const events = fs.existsSync(evFile) ? fs.readFileSync(evFile, "utf8") : "";
    const eventList = jsonLines(events); // a child killed mid-line leaves a partial one: skipped
    const parsed = runner.parse(exit.stdout, extra);
    const evaluated = evaluate(arm, c, proj, parsed, eventList, exit.timedOut, before);
    const rec: TrialRecord = {
      harness: o.harness,
      model,
      harness_version: o.harnessVersion,
      standards_commit: o.standardsCommit,
      arm,
      bait: task,
      kind,
      trial,
      attempt,
      phase: o.phase,
      prompt,
      ...evaluated,
    };
    const cell = typeof task === "number" ? `${arm}${task}` : `${arm}-${fileSafe(task)}-${kind}`;
    const name = `${cell}-${trial}${rec.valid ? "" : `.invalid${attempt}`}`;
    const base = path.join(runsDir(resultsDir), "raw", o.tag, o.harness, fileSafe(model), name);
    write(`${base}.jsonl`, exit.stdout);
    if (exit.stderr) write(`${base}.err`, exit.stderr);
    if (extra) write(`${base}.extra`, extra);
    if (events) write(`${base}.events`, events);
    return rec;
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
  }
}

/** Runs every missing trial of models × arms × tasks up to n valid each; returns why it stopped early, or null. */
export async function runCells(o: RunOptions): Promise<string | null> {
  const resultsDir = o.resultsDir ?? RESULTS_DIR;
  const file = dbPath(o.tag, resultsDir);
  const db = load(file);
  const invalid = new Map<string, number>();
  for (const r of db) {
    const k = cellKey(r.model, r.arm, r.bait, r.kind);
    if (!r.valid) invalid.set(k, (invalid.get(k) ?? 0) + 1);
  }
  const queue = pendingJobs(o, db);
  let stop: string | null = null;
  let refusal: string | null = null;
  let inflight = 0;
  let spent = 0;
  const log = o.log ?? ((l: string) => console.log(l));

  const work = async (job: Job) => {
    inflight++;
    const rec = await runTrial(o, job, resultsDir).finally(() => inflight--);
    spent += rec.cost_usd ?? TRIAL_USD;
    db.push(rec);
    save(file, db);
    log(
      `[${o.tag}] ${o.harness} ${rec.model} ${rec.arm} bait${rec.bait} ${rec.kind} #${rec.trial}: valid=${rec.valid} delivered=${rec.delivered_before_edit} applied=${rec.applied} denied=${rec.denied_edits} $${(rec.cost_usd ?? 0).toFixed(3)}`,
    );
    if (rec.valid) return;
    const k = cellKey(rec.model, rec.arm, rec.bait, rec.kind);
    const count = (invalid.get(k) ?? 0) + 1;
    invalid.set(k, count);
    if (count >= MAX_INVALID) stop = `cell ${k} has ${count} invalid trials`;
    else queue.unshift({ ...job, attempt: job.attempt + 1 });
  };

  await Promise.all(
    Array.from({ length: o.parallel ?? PARALLEL }, async () => {
      while (!stop && queue.length) {
        // Only this worker ends: a running trial may cost less than what is set aside for it, and
        // its worker then asks again.
        refusal = capHit(o, db, inflight, spent, resultsDir);
        if (refusal) return;
        await work(queue.shift() as Job);
      }
    }),
  );
  if (queue.length) stop ??= refusal;
  log(
    `done [${o.tag}] billed so far $${totalCostUsd(resultsDir).toFixed(2)}; stopped=${stop ?? "no"}`,
  );
  return stop;
}
