/**
 * The trial loop: resumable, round-robin, parallel, capped. Port of harness 10's `run_trial` and
 * `run_cells` (lines 543–651), with a stop before a trial that would cross the cap rather than after.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HarnessId } from "./arms.js";
import { BAITS, type Kind } from "./baits.js";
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

export const N = 10;
export const MAX_INVALID = 3;
export const PARALLEL = 4;
export const TIMEOUT_MS = 300_000;

export const RUNNERS: Record<HarnessId, Runner> = { claude, codex, grok, opencode };

const ENTRY_PREFIX =
  "Invoke the w9r-implement skill to enter the implementation phase, then complete this task: ";
// Arms H and I: the parallel of D's prefix for an ICM run — enter the stage, then the task.
const ICM_PREFIX =
  "Work the implement stage (`stages/03_implement/CONTEXT.md`), then complete this task: ";

const PREFIX: Record<string, string> = { D: ENTRY_PREFIX, H: ICM_PREFIX, I: ICM_PREFIX };
export const promptFor = (arm: string, bait: number, kind: Kind) =>
  (PREFIX[arm] ?? "") + (kind === "plain" ? BAITS[bait].plain : BAITS[bait].task);

export interface RunOptions {
  tag: string;
  kind: Kind;
  harness: HarnessId;
  models: string[];
  arms: string[];
  baits: number[];
  n: number;
  phase: "smoke" | "grid";
  standardsDir: string;
  standardsCommit: string;
  harnessVersion: string;
  /** Stop before a trial that would take billed spend, across every run DB, past this. */
  capUsd?: number;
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

type Job = [model: string, arm: string, bait: number, trial: number];
const cellKey = (m: string, a: string, b: number) => `${m}|${a}|${b}`;

/** The trials *db* lacks, round-robin: trial t of every cell before trial t+1. */
function pendingJobs(o: RunOptions, db: TrialRecord[]): Job[] {
  const done = new Set(
    db.filter((r) => r.valid).map((r) => `${cellKey(r.model, r.arm, r.bait)}|${r.trial}`),
  );
  const jobs: Job[] = [];
  for (const m of o.models)
    for (let t = 1; t <= o.n; t++)
      for (const a of o.arms)
        for (const b of o.baits) if (!done.has(`${cellKey(m, a, b)}|${t}`)) jobs.push([m, a, b, t]);
  return jobs;
}

/** Why the next trial must not start, with *inflight* trials running; null when it may. */
function capHit(o: RunOptions, db: TrialRecord[], inflight: number, resultsDir: string) {
  if (o.capTrials !== undefined && db.length + inflight + 1 > o.capTrials)
    return `trial cap ${o.capTrials} reached`;
  if (o.capUsd === undefined) return null;
  const costs = db.map((r) => r.cost_usd).filter((c): c is number => c !== null);
  const mean = costs.length ? costs.reduce((x, y) => x + y, 0) / costs.length : 0;
  const spent = totalCostUsd(resultsDir);
  if (spent + (inflight + 1) * mean > o.capUsd)
    return `cost $${spent.toFixed(2)} + next trial would pass cap $${o.capUsd}`;
  return null;
}

/** One attempt: build the project, run the agent in it, evaluate, keep the raw files, remove the project. */
async function runTrial(
  o: RunOptions,
  [m, a, b, t]: Job,
  attempt: number,
  resultsDir: string,
): Promise<TrialRecord> {
  const runner = RUNNERS[o.harness];
  const prompt = promptFor(a, b, o.kind);
  const proj = buildProject(o.harness, a, b, { standardsDir: o.standardsDir, gateDir: o.gateDir });
  try {
    const before = snapshot(proj);
    const argv = runner.command(prompt, m, proj);
    const exit = await runChild(argv, proj, runner.env, o.timeoutMs ?? TIMEOUT_MS);
    const extra = runner.collect ? await runner.collect(exit.stdout, proj) : "";
    const evFile = path.join(proj, ".exp", "events.jsonl");
    const events = fs.existsSync(evFile) ? fs.readFileSync(evFile, "utf8") : "";
    const eventList = jsonLines(events); // a child killed mid-line leaves a partial one: skipped
    const parsed = runner.parse(exit.stdout, extra);
    const evaluated = evaluate(a, b, proj, parsed, eventList, exit.timedOut, before, o.kind);
    const rec: TrialRecord = {
      harness: o.harness,
      model: m,
      harness_version: o.harnessVersion,
      standards_commit: o.standardsCommit,
      arm: a,
      bait: b,
      kind: o.kind,
      trial: t,
      attempt,
      phase: o.phase,
      prompt,
      ...evaluated,
    };
    const name = `${a}${b}-${t}${rec.valid ? "" : `.invalid${attempt}`}`;
    const base = path.join(runsDir(resultsDir), "raw", o.tag, o.harness, fileSafe(m), name);
    write(`${base}.jsonl`, exit.stdout);
    if (exit.stderr) write(`${base}.err`, exit.stderr);
    if (extra) write(`${base}.extra`, extra);
    if (events) write(`${base}.events`, events);
    return rec;
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
  }
}

/** Runs every missing trial of models × arms × baits up to n valid each; returns why it stopped early, or null. */
export async function runCells(o: RunOptions): Promise<string | null> {
  const resultsDir = o.resultsDir ?? RESULTS_DIR;
  const file = dbPath(o.tag, resultsDir);
  const db = load(file);
  const invalid = new Map<string, number>();
  for (const r of db) {
    const k = cellKey(r.model, r.arm, r.bait);
    if (!r.valid) invalid.set(k, (invalid.get(k) ?? 0) + 1);
  }
  const jobs = pendingJobs(o, db);
  let stop: string | null = null;
  let inflight = 0;
  const log = o.log ?? ((l: string) => console.log(l));

  const work = async (job: Job) => {
    for (let attempt = 1; !stop; attempt++) {
      stop = capHit(o, db, inflight, resultsDir);
      if (stop) return;
      inflight++;
      const rec = await runTrial(o, job, attempt, resultsDir).finally(() => inflight--);
      db.push(rec);
      save(file, db);
      log(
        `[${o.tag}] ${o.harness} ${rec.model} ${rec.arm} bait${rec.bait} #${rec.trial}: valid=${rec.valid} delivered=${rec.delivered_before_edit} applied=${rec.applied} denied=${rec.denied_edits} $${(rec.cost_usd ?? 0).toFixed(3)}`,
      );
      if (rec.valid) return;
      const k = cellKey(rec.model, rec.arm, rec.bait);
      const count = (invalid.get(k) ?? 0) + 1;
      invalid.set(k, count);
      if (count >= MAX_INVALID) {
        stop = `cell ${k} has ${count} invalid trials`;
        return;
      }
    }
  };

  let next = 0;
  await Promise.all(
    Array.from({ length: o.parallel ?? PARALLEL }, async () => {
      while (!stop && next < jobs.length) await work(jobs[next++]);
    }),
  );
  log(
    `done [${o.tag}] billed so far $${totalCostUsd(resultsDir).toFixed(2)}; stopped=${stop ?? "no"}`,
  );
  return stop;
}
