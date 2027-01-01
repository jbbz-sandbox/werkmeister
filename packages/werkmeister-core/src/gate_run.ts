/**
 * Runs the pre-PR gate for one PR file, and the `werkmeister pr gate` commands built on it:
 * every PR file, `--tests` and `--revert-only`. The rows themselves are in gate_checks.ts.
 */

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { writeNudge } from "./agent_state.js";
import { COMPOSE_FILE } from "./compose_file.js";
import { recordGateCoverage } from "./coverage.js";
import { gateChecks } from "./gate_checks.js";
import type { GateCheck, GateResult } from "./gate_files.js";
import { revertAloneCheck, snapshotWip, treeOrNone } from "./gate_git.js";
import {
  EXEC_BEAT_MS,
  macLoadReruns,
  nextGateRun,
  type PassState,
  recordGateStop,
  saveGatePass,
  saveGateRows,
  touchExecMarker,
} from "./gate_state.js";
import { GATE_COMPOSE_FILE } from "./generate.js";
import { groupOf } from "./issue_tracker.js";
import { gateRunningMarker, lastExecMarker, liveSessions } from "./lifecycle.js";
import { recordEvent, runTag } from "./metrics.js";
import { selectFiles, superseded } from "./pr_common.js";
import { type Deps, defaultDeps, readEnv } from "./pr_deps.js";
import { execRun, ownWorktree, type PrFile, readPrFiles } from "./pr_state.js";
import { WorkspaceError } from "./sandbox.js";
import { repoDirs } from "./standards.js";
import { repoDir } from "./workspace_layout.js";
import { loadConfigFile } from "./workspace_prompts.js";

/**
 * The line a detached *command* that gave up waiting ends with, naming the rows it did not test. An open
 * session is told it too: the command that followed the run may be long gone (SW-1626).
 */
export function detachedGaveUp(ws: string, command: string, lines: string[]): string {
  const why = lines.map((l) => /: gate retry later \((.+)\)$/.exec(l)?.[1]).find(Boolean);
  const names = lines.map((l) => /^ {2}- ([^:]+): /.exec(l)?.[1]);
  const untested = names.filter((n) => n && !/^(start |containers$|memory$)/.test(n));
  const message =
    `\`werkmeister ${command} --detach\` gave up${why ? ` (${why})` : ""}, which is no failure of the change. ` +
    `Not tested: ${untested.join(", ") || "every row"}. Give the same command again: it keeps lint and test rows ` +
    "that passed while the files, the base and the commands stay the same.";
  if (liveSessions(ws).length) writeNudge(ws, message);
  return message;
}

/**
 * End this process when it is signalled, its gate's markers with it, so a stopped gate neither reads as a run
 * in flight nor records the row its signal ended (SW-1552). For the CLI only: the MCP daemon also runs gates,
 * and has other workspaces' requests to finish first.
 */
export function stopGateOnSignal(ws: string): void {
  for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"] as const)
    process.on(signal, () => {
      for (const marker of [lastExecMarker(ws), gateRunningMarker(ws)])
        fs.rmSync(marker, { force: true });
      process.stderr.write(`gate stopped by ${signal}; the running row stops too\n`);
      process.exit(128 + os.constants.signals[signal]);
    });
}

/**
 * The pre-PR gate for one repo. A container it had to start for the repo's
 * tests is stopped again, pass or fail; what was running before stays (SW-34).
 * One it recreated from the branch's settings is recreated from compose.yml (SW-118).
 * With *keepStarted*, a passing gate leaves its starts running instead (SW-1046).
 */
export async function runGate(
  ws: string,
  file: PrFile,
  deps: Deps = defaultDeps(),
  {
    testsOnly = false,
    rebase = false,
    keepStarted = false,
    leftUp = [],
    reuse = false,
  }: {
    testsOnly?: boolean;
    /** SW-1197: `pr open` skips the lint and test rows when a recorded pass matches. */
    reuse?: boolean;
    /** SW-1046: `pr open` re-gates next; stopping them would queue its starts for capacity again. The idle reaper still stops them. */
    keepStarted?: boolean;
    /** SW-1640: what this command's earlier gates started and left up, added to here; a turn may stop them. */
    leftUp?: string[];
    /** SW-857: rebase an unpushed branch behind its base, as `pr open` does. */
    rebase?: boolean;
  } = {},
): Promise<GateResult> {
  const started: string[] = [];
  const recreated: string[] = [];
  let result!: GateResult;
  // A row can outlast idle_stop_minutes; the scheduler then read the gate as not busy and a queue
  // head preempted its containers mid-run (SW-745, SW-738).
  const markRunning = () => {
    try {
      fs.writeFileSync(gateRunningMarker(ws), "");
    } catch {
      // a missing dot-dir must not fail the gate
    }
  };
  markRunning();
  const beat = setInterval(() => {
    touchExecMarker(ws);
    markRunning();
  }, EXEC_BEAT_MS);
  beat.unref();
  const workspace = path.basename(ws);
  const run = randomUUID();
  const startedMs = Date.now();
  const tag = runTag(ws);
  recordEvent({ event: "gate.start", workspace, run, retry: nextGateRun(ws, file.stem), ...tag });
  const pass: PassState = {};
  // Before any row: `pr open` may rebase, and a long test row is when the most work sits only on disk.
  const snapshot = await snapshotWip(repoDir(ws, file.dir), workspace, deps);
  try {
    result = await gateChecks(
      ws,
      file,
      deps,
      started,
      recreated,
      testsOnly,
      rebase,
      run,
      reuse,
      pass,
      leftUp,
    );
    result.checks.unshift(snapshot);
    // SW-1751: said here, since the commands that refuse are first needed when an open PR has a finding to fix.
    const own = ownWorktree(ws, file.dir, deps.run);
    if ("why" in own && own.unset)
      result.checks.push({
        name: "git config",
        ok: true,
        detail: `warning: pr hold, pr push and pr thread refuse while extensions.worktreeConfig is on: ${own.unset}`,
      });
  } finally {
    clearInterval(beat);
    // A pass whose files changed while the rows ran tested neither version: it neither writes nor drops the record.
    // SW-1277: a --tests table row reads the record branch, not the code, and `pr open` rechecks it, so it keeps the test pass.
    const passed = !!result?.checks.every(
      (c) => c.ok || (testsOnly && RECHECKED_ROWS.includes(c.name)),
    );
    if (passed) macLoadReruns(ws, file.stem, null);
    if (pass.key && !pass.reused) {
      const by = testsOnly ? "pr gate --tests" : rebase ? "pr open" : "pr gate";
      const now = passed || result?.retry ? await treeOrNone(repoDir(ws, file.dir), deps) : "";
      const same = now !== "" && now === pass.key.tree;
      saveGateRows(ws, file.dir, pass, result?.retry && same ? result.checks : null);
      if (!passed) saveGatePass(ws, file.dir, null);
      else if (now && now === pass.key.tree)
        saveGatePass(ws, file.dir, { ...pass.key, at: new Date().toISOString(), by });
      else if (now)
        result.checks.push({
          name: "tests",
          ok: true,
          detail: "the files changed while the gate ran: no pass recorded, `pr open` runs it again",
        });
    }
    fs.rmSync(path.join(ws, GATE_COMPOSE_FILE), { force: true });
    const feature = String(loadConfigFile(ws, null)["feature"] ?? readEnv(ws, "FEATURE")).trim();
    for (const svc of recreated) {
      let detail = `recreated ${svc} from the branch's container settings for the gate, then from ${COMPOSE_FILE} again`;
      try {
        await deps.startService(ws, feature, svc);
      } catch (e) {
        detail = `recreated ${svc} from the branch's container settings for the gate; could not restore it from ${COMPOSE_FILE} — ${e instanceof Error ? e.message : String(e)}`;
      }
      result?.checks.push({ name: "containers", ok: true, detail });
    }
    // Not after turns: the last one's container would leave no room for `pr open`'s first start (SW-1640).
    if (started.length && keepStarted && result?.ok && !result.inTurns) {
      leftUp.push(...started);
      result.checks.push({
        name: "containers",
        ok: true,
        detail: `started ${started.join(", ")} for the gate, left running for \`pr open\``,
      });
    } else if (started.length) {
      recordGateStop(ws, [...(result?.inTurns ?? []), ...started], startedMs);
      const stop = await deps.run("docker", ["stop", ...started]);
      result?.checks.push({
        name: "containers",
        ok: true,
        detail: stop.code
          ? `started ${started.join(", ")}; could not stop — ${stop.stderr.trim()}`
          : `started ${started.join(", ")} for the gate, stopped again`,
      });
    }
    // SW-405: the test rows' `test:coverage` reports, pass or fail; one written before this run measured other code.
    recordGateCoverage(repoDir(ws, file.dir), workspace, run, startedMs, tag.run_id);
    // The CLI's exit codes (pr.ts exitOf): 75 retry later; no result means gateChecks threw.
    const exit = result?.ok ? 0 : result?.retry ? 75 : 1;
    fs.rmSync(gateRunningMarker(ws), { force: true });
    recordEvent({ event: "gate.end", workspace, run, exit, ...tag });
  }
  return result;
}

/** Rows that say nothing about the code and that `pr open` checks again: under --tests, a failed one keeps the test pass. */
const RECHECKED_ROWS = ["exercise", "review", "push"];

export function formatGate(dir: string, g: GateResult): string[] {
  const short = g.checks.some((c) => c.name === "memory" && !c.ok) ? "low memory" : "no capacity";
  const why = g.dockerDropped ? "Docker dropped" : short;
  return [
    `${dir}: gate ${g.ok ? "passed" : g.retry ? `retry later (${why})` : "FAILED"}`,
    ...g.checks.map(
      (c) =>
        `  ${c.ok ? "✓" : c.retry ? "-" : "✗"} ${c.name}: ${c.detail.replace(/\n/g, "\n      ")}`,
    ),
  ];
}

/**
 * Runs the pre-PR gate for a workspace, the same checks `werkmeister pr gate`
 * runs, without opening anything: each code worktree's lint and tests, a clean
 * worktree, a passing exercise result and the release check. It covers every
 * current PR file, or only one. Runs in-process and calls `git`, Docker and the
 * repo's own test commands; it may start a container for the tests and stops
 * it again afterwards.
 *
 * @param ws - The workspace folder's absolute path, e.g. from {@link resolveWorkspaceDir}.
 * @param only - A PR file's name without `pr-` and `.md`, or a code worktree's
 *   folder name, to gate just that one.
 * @param deps - The services it uses; leave it at its default.
 * @returns `ok`, false when any gate failed; `lines`, the report to print, one
 *   block per PR file; `gates`, the same checks as data; and `retry`, set when
 *   every failure was the machine being too busy or low on memory, so running
 *   it again later may pass.
 * @throws {@link WorkspaceError} when the workspace has no matching PR file.
 *
 * @example
 * ```ts
 * import { gatePrs, resolveWorkspaceDir } from "werkmeister-core/sdk";
 *
 * const { ok, lines, retry } = await gatePrs(await resolveWorkspaceDir("my-workspace"));
 * console.log(lines.join("\n"));
 * if (!ok) console.log(retry ? "Machine busy: try again later" : "Gate failed");
 * ```
 */
export async function gatePrs(
  ws: string,
  only?: string,
  deps: Deps = defaultDeps(),
): Promise<{
  /** False when any PR's gate failed. */
  ok: boolean;
  /** The report to print, one gate block per PR file. */
  lines: string[];
  /** Set when every failure was a capacity wait (load or memory): rerun later; the command exits 75. */
  retry?: true;
  /** Each PR file's checks as data: every row `lines` prints. */
  gates?: {
    /** The PR file's name without `pr-` and `.md`. */
    pr: string;
    /** False when this PR file's gate failed. */
    ok: boolean;
    /** Its rows, in the order they are printed. */
    checks: GateCheck[];
  }[];
}> {
  const all = readPrFiles(ws);
  const files = selectFiles(ws, all, only, (f) => !superseded(f, all));
  const lines: string[] = [];
  const gates: { pr: string; ok: boolean; checks: GateCheck[] }[] = [];
  let ok = true;
  // Every failure a capacity wait: the command exits 75, rerun (SW-668).
  let retryOnly = true;
  const leftUp: string[] = [];
  for (const f of files) {
    const g = await runGate(ws, f, deps, { keepStarted: true, leftUp });
    ok &&= g.ok;
    if (!g.ok && !g.retry) retryOnly = false;
    lines.push(...formatGate(f.stem, g));
    gates.push({ pr: f.stem, ok: g.ok, checks: g.checks });
  }
  return { ok, lines, ...(!ok && retryOnly && { retry: true as const }), gates };
}

/** The code worktrees a `pr gate --tests` or `--revert-only` run covers: all, or the one *only* names. */
function gateDirs(ws: string, only?: string): string[] {
  const dirs = repoDirs(ws).map((d) => path.basename(d));
  if (!only) return dirs;
  if (!dirs.includes(only))
    throw new WorkspaceError(
      `No code worktree named ${only}; worktrees: ${dirs.join(", ") || "none"}`,
    );
  return [only];
}

/** `pr gate --tests`: each code worktree's lint and test rows, no PR file needed (SW-316). */
export async function gateTests(
  ws: string,
  only?: string,
  deps: Deps = defaultDeps(),
): Promise<{ ok: boolean; lines: string[]; retry?: true }> {
  const all = readPrFiles(ws);
  const dirs = gateDirs(ws, only);
  const lines: string[] = [];
  let ok = true;
  // Every failure a capacity wait: the command exits 75, rerun (SW-668).
  let retryOnly = true;
  const leftUp: string[] = [];
  for (const dir of dirs) {
    // A PR file, when one exists, supplies its base and skip_tests.
    const file = all.filter((f) => f.dir === dir && !superseded(f, all)).at(-1) ?? {
      path: "",
      dir,
      stem: dir,
      fm: { base: "main" },
      title: "",
      body: "",
    };
    const g = await runGate(ws, file, deps, { testsOnly: true, keepStarted: true, leftUp });
    ok &&= g.ok;
    if (!g.ok && !g.retry) retryOnly = false;
    lines.push(...formatGate(dir, g));
  }
  return { ok, lines, ...(!ok && retryOnly && { retry: true as const }) };
}

/**
 * `pr gate --revert-only`: each code worktree's revert-alone row and nothing else (SW-1337).
 * sw-411 learned a commit would not revert alone only after the full test run; this runs `git` alone,
 * in a throwaway worktree, so a grouped run checks each ticket's commit while it is fresh.
 */
export async function gateRevertOnly(
  ws: string,
  only?: string,
  // Not defaultDeps(): it loads the machine registry, which this git-only row never reads.
  deps: Pick<Deps, "run"> = { run: execRun },
): Promise<{ ok: boolean; lines: string[] }> {
  const dirs = gateDirs(ws, only);
  // As in runGate: only a grouped PR's commits must revert alone.
  if (!groupOf(loadConfigFile(ws, null)).length)
    return { ok: true, lines: ["not a grouped PR, nothing to check"] };
  const all = readPrFiles(ws);
  const lines: string[] = [];
  let ok = true;
  for (const dir of dirs) {
    const file = all.filter((f) => f.dir === dir && !superseded(f, all)).at(-1);
    const base = String(file?.fm["base"] ?? "main");
    const [pass, detail] = await revertAloneCheck(repoDir(ws, dir), base, deps);
    ok &&= pass;
    lines.push(...formatGate(dir, { ok: pass, checks: [{ name: "revert", ok: pass, detail }] }));
  }
  return { ok, lines };
}
