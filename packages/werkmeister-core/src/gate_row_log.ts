/**
 * One gate run's rows so far: adds and times each row, turns a failed container start into one, and
 * builds the run's result. gate_checks.ts decides which rows run; gate_exec.ts runs the ones in a container.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { dockerDropLine } from "./docker.js";
import {
  dropBaseline,
  exerciseFile,
  followUpsCheck,
  type GateCheck,
  type GateResult,
  passTable,
  recordRepoCheck,
  reviewRequired,
  stageOutput,
  stagesCheck,
} from "./gate_files.js";
import { currentLogger } from "./logger.js";
import { gateRowKind, recordEvent, runTag } from "./metrics.js";
import type { Deps } from "./pr_deps.js";
import { type PrFile, reason } from "./pr_state.js";
import { lowMemory } from "./scheduler_state.js";

export interface GateRunInput {
  ws: string;
  file: PrFile;
  deps: Deps;
  run: string;
  /** Containers this gate started. */
  started: string[];
  /** Containers earlier worktrees' gates left up. */
  leftUp: string[];
  testsOnly: boolean;
  /** Stops what *leftUp* holds, to make room for a service. */
  stopLeftUp: (svc: string) => Promise<void>;
}

export type GateRowLog = ReturnType<typeof gateRowLog>;

export function gateRowLog(input: GateRunInput) {
  const { ws, file, deps, run, started, leftUp, testsOnly, stopLeftUp } = input;
  const tag = runTag(ws);
  let rowStart = Date.now();
  const followUps = testsOnly ? null : followUpsCheck(ws);
  const record = testsOnly ? null : recordRepoCheck(ws);
  const checks: GateCheck[] = testsOnly
    ? []
    : [stagesCheck(ws), ...(record ? [record] : []), ...(followUps ? [followUps] : [])];
  // One object, since gate_exec.ts and gate_checks.ts read and set these too.
  const flags = {
    capacityShort: false,
    dockerDropped: false,
    // A capacity wait gives up, or fails to restart what it released (SW-675), only with startFailed's codes.
    released: false,
    // A load wait inside the row, left out of its duration_ms (SW-1101).
    rowWaitMs: 0,
  };
  // After a NO_CAPACITY start, the rows that then find no container are its consequence, not a verdict.
  const NO_CONTAINER = /no running container|container not running|not run — fix the rows above/;
  const recordRow = (name: string, ok: boolean) => {
    // shortcut: rows run in sequence, so the time since the last row is this row's; time each row itself if rows ever run in parallel.
    const now = Date.now();
    recordEvent({
      event: "gate.row",
      workspace: path.basename(ws),
      run,
      row: name,
      row_kind: gateRowKind(name),
      duration_ms: Math.max(0, now - rowStart - flags.rowWaitMs),
      ...(flags.rowWaitMs > 0 && { wait_ms: flags.rowWaitMs }),
      result: ok ? "ok" : "error",
      ...tag,
    });
    rowStart = now;
    flags.rowWaitMs = 0;
  };
  // A start that passes adds no check, so without its own row its capacity wait would land in the next row (SW-1101).
  const startTimed = async (...args: Parameters<Deps["startService"]>) => {
    const [ws, feature, svc, composeName] = args;
    // SW-1640: an earlier worktree's containers make room first; no wait frees what this command holds.
    const fits =
      leftUp.length > 0 &&
      (await deps.startService(ws, feature, svc, composeName, true).then(
        () => true,
        async (e) => {
          if (!noRoom(e)) throw e;
          await stopLeftUp(svc);
          return false;
        },
      ));
    if (!fits) await deps.startService(...args);
    recordRow(`start ${svc}`, true);
  };
  const noRoom = (e: unknown) =>
    ["NO_CAPACITY", "OWN_SET_FULL"].includes((e as { code?: string }).code ?? "");
  // SW-1640: services with no room beside the containers this gate started, and the compose file each starts
  // from. Their rows run last, one at a time, each after the gate stops what it started before.
  const putOff = new Map<string, string | undefined>();
  const turnStops: string[] = [];
  const began = Date.now();
  /** Start *svc*, or put it off when there is no room now and the gate itself holds some; true when started. */
  const startOrPutOff = async (feature: string, svc: string, composeName?: string) => {
    const holds = started.length + leftUp.length > 0;
    try {
      await startTimed(ws, feature, svc, composeName, holds);
      return true;
    } catch (e) {
      if (!holds || !noRoom(e)) throw e;
      if (started.length + leftUp.length > 0) {
        putOff.set(svc, composeName);
        return false;
      }
      // Making room stopped all it held: from here a wait can help.
      await startTimed(ws, feature, svc, composeName);
      return true;
    }
  };
  /** Every row that took time goes through here, so each one is timed and a failed one is logged (SW-404). */
  const push = (check: GateCheck) => {
    recordRow(check.name, check.ok);
    if (!check.ok)
      currentLogger().error({ row: check.name, detail: check.detail }, "gate row failed");
    checks.push(check);
  };
  const add = (name: string, ok: boolean, detail: string) => {
    const waits = !ok && (flags.capacityShort || flags.dockerDropped) && NO_CONTAINER.test(detail);
    const why = flags.dockerDropped
      ? "Docker dropped (see the row above)"
      : "waiting on capacity (see the start row)";
    // The wait is the start row's; this one only never ran (SW-981).
    push(waits ? { name, ok, detail: `not run: ${why}`, retry: true } : { name, ok, detail });
  };
  /**
   * Docker's part in a row or start that just failed, null when it had none (SW-1606): the docker CLI's own
   * error in *stderr*, which outlives a daemon already back, else `docker info` failing now.
   */
  const dockerCause = async (stderr = ""): Promise<string | null> => {
    const line = dockerDropLine(stderr);
    let cause = line && `Docker dropped this row's command: ${line}`;
    if (!cause) {
      const cmd = ["info", "--format", "{{.ServerVersion}}"];
      // A daemon that hangs is as gone as one that refuses; without a limit the gate would hang with it.
      const r = await deps.run("docker", cmd, undefined, undefined, 30_000);
      if (r.code) cause = `Docker is unreachable: ${r.stderr.trim().split("\n").at(-1)}`;
    }
    if (cause) flags.dockerDropped = true;
    return cause;
  };
  const DOCKER_RERUN =
    "The change didn't fail: wait until `docker info` answers, then rerun `werkmeister pr open`.";
  /** The exercise and review table rows; `pr gate --tests` runs them only on a file already written (SW-1277). */
  const tableRows = (onlyIfPresent: boolean) => {
    const skipExercise = reason(file.fm["skip_exercise"]);
    const evidence = skipExercise ? null : exerciseFile(ws);
    if (skipExercise) add("exercise", true, `skipped: ${skipExercise}`);
    else if (evidence || !onlyIfPresent) {
      const evidenceProblem = evidence
        ? passTable(dropBaseline(fs.readFileSync(evidence, "utf8")))
        : "is missing";
      add(
        "exercise",
        evidenceProblem === null,
        evidence
          ? `${path.relative(ws, evidence)} ${evidenceProblem ?? "all PASS"}`
          : "no exercise.md — record the exercise checks first",
      );
    }
    const skipReview = reason(file.fm["skip_review"]);
    if (skipReview) add("review", true, `skipped: ${skipReview}`);
    else if (onlyIfPresent ? fs.existsSync(path.join(ws, "stages")) : reviewRequired(ws)) {
      const review = stageOutput(ws, ["review.md"]);
      if (!review && onlyIfPresent) return;
      const problem = review ? passTable(fs.readFileSync(review, "utf8")) : null;
      add(
        "review",
        review !== null && problem === null,
        review
          ? `${path.relative(ws, review)} ${problem ?? "all PASS"}`
          : "no review.md — run the build stage's review step first",
      );
    }
  };
  const startFailed = async (name: string, e: unknown, prefix = "") => {
    const code = (e as { code?: string }).code ?? "";
    if (["NO_CAPACITY", "COMPOSE_UP_FAILED"].includes(code)) flags.released = true;
    // HOST_LOAD: a setup start that waited out load or low memory is the host, not the change (SW-620).
    const capacity = ["NO_CAPACITY", "HOST_LOAD"].includes(code);
    if (capacity) flags.capacityShort = true;
    const detail = prefix + (e instanceof Error ? e.message : String(e));
    // A second attempt that waited again is the same wait: one row (SW-981).
    if (capacity && checks.some((c) => c.name === name && c.detail === detail)) return;
    // shortcut: a start cut off by a Docker already back reads red, since the error holds no compose stderr; carry it on COMPOSE_UP_FAILED if that recurs.
    const docker = capacity || code === "MISSING_SECRETS" ? null : await dockerCause();
    push({
      name,
      ok: false,
      detail: docker ? `${detail}\n${docker}. ${DOCKER_RERUN}` : detail,
      ...((capacity || docker) && { retry: true as const }),
    });
  };
  const done = (extra: Partial<GateResult> = {}): GateResult => {
    const ok = checks.every((c) => c.ok);
    const retry = !ok && checks.every((c) => c.ok || c.retry);
    return {
      ok,
      checks,
      ...extra,
      ...(retry && { retry: true as const }),
      ...(flags.dockerDropped && { dockerDropped: true as const }),
      ...((putOff.size > 0 || turnStops.length > 0) && { inTurns: turnStops }),
    };
  };
  // Admission prices reservations, not the host's live memory: Claude Code stops an idle background
  // gate when the Mac runs low, before any row runs, so exit 75 before starting anything (SW-620).
  const lowOnMemory = (): boolean => {
    const memory = lowMemory(deps.hostMemory);
    if (memory)
      push({
        name: "memory",
        ok: false,
        detail: `low memory: ${memory}; no container started and no row run. Retry later.`,
        retry: true,
      });
    return Boolean(memory);
  };
  return {
    add,
    began,
    checks,
    DOCKER_RERUN,
    dockerCause,
    done,
    flags,
    lowOnMemory,
    push,
    putOff,
    startFailed,
    startOrPutOff,
    startTimed,
    tableRows,
    tag,
    turnStops,
  };
}
