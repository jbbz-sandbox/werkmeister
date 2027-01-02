/**
 * Runs one gate row's command in its container: the load and memory waits before it, its one retry, its
 * log file, and whether a failure is the change's or the host's.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { readLastStop } from "./agent_state.js";
import { logsDir } from "./dot_dir.js";
import type { GateRowLog, GateRunInput } from "./gate_row_log.js";
import { reserveRow, rowMemory, waitForRowMemory } from "./gate_rows.js";
import { macLoadReruns, touchExecMarker } from "./gate_state.js";
import { elapsedText, startHeartbeat } from "./heartbeat.js";
import { FAILING_TEST, failedRowExcerpt } from "./pr_common.js";
import { type Run, readPrFiles, statusOf } from "./pr_state.js";
import { loadNote } from "./resources.js";
import {
  hostLoadLimit,
  loadReading,
  macLoadOver,
  waitForHostLoadNow,
  waitForMacLoad,
} from "./scheduler_state.js";
import { STDIN_GUARD, TEMP_HOME_SCRIPT } from "./temp_home.js";
import { readTurboTasks, recordTestRuns } from "./test_runs.js";
import { repoDir } from "./workspace_layout.js";

/** The function that runs one row, for one gate run: its rows share the killed containers and the one Mac rerun. */
export function gateExec({ ws, file, deps, run }: GateRunInput, rows: GateRowLog) {
  const { add, DOCKER_RERUN, dockerCause, flags, push, tag } = rows;
  // SW-1389: read once per run, so every red row of the run that has the rerun gets it, and it counts once.
  const macRerunUsed = macLoadReruns(ws, file.stem) >= 1;
  let macRerunCounted = false;
  // A failure ends with the host load, so a timeout under load reads as load (SW-209).
  // No wait on host load first (SW-542): the 1-min load counts the gate's own install and
  // rows and, on macOS, stalls no CPU shows; admission already priced these containers.
  const execCheck = async (
    name: string,
    container: string,
    cmd: string,
    tail: number,
    // The host's failure, not the change's: names it so the row runs once more (SW-739).
    retryIf: (r: Awaited<ReturnType<Run>>) => string | null = () => null,
    // A test row: timeouts alone under host load over the limit are the host's, so the gate exits 75 (SW-1184).
    loadAware = false,
    // A test row's time limit; `from` says where it came from, for the row's text (SW-1338).
    limit?: { s: number; from: string },
  ) => {
    touchExecMarker(ws);
    // `docker ps` lists paused containers, and exec into one fails: that is no lint/test verdict (SW-391).
    const state = await deps.run("docker", [
      "inspect",
      "-f",
      "{{.State.Paused}} {{.State.StartedAt}}",
      container,
    ]);
    const [paused, startedBefore] = state.stdout.trim().split(" ");
    if (paused === "true") {
      add(
        "containers",
        false,
        `${container} is paused: press ▶ Resume on its card, then rerun (${name} not run)`,
      );
      return { code: 1, stdout: "", stderr: "" };
    }
    // SW-1361: a test row waits on the Mac's own load, which admission read only when the container started.
    if (loadAware) {
      const { over, waitedMs } = await waitForMacLoad(deps, process.platform);
      flags.rowWaitMs += waitedMs;
      if (over) {
        push({
          name,
          ok: false,
          detail: `not run: Mac load ${over.load.toFixed(1)} still over ${over.limit} (budget.host_load_mac) after ${waitedMs / 60_000} min: rerun`,
          retry: true,
        });
        return { code: 1, stdout: "", stderr: "" };
      }
    }
    // The container's HOME is the real one, ~/.werkmeister mounted (SW-329). Inline, not the workspace's
    // copy: docs-site doesn't mount the workspace; --no-wait: the wrapper's VM-load wait is not the gate's (SW-542, SW-1361);
    // --clean-home: a row that writes its HOME's .werkmeister fails here as in CI (SW-1177).
    // TURBO_RUN_SUMMARY: turbo writes each task's time to .turbo/runs, read into test.run events (SW-1101).
    // The container's /app, where turbo writes .turbo/runs.
    const wt = repoDir(ws, file.dir);
    // Killing the host's docker exec leaves the test running in the container, so `timeout` runs in there (SW-1338).
    const execBare = () =>
      deps.run(
        "docker",
        [
          "exec",
          "-e",
          "TURBO_RUN_SUMMARY=true",
          "-i",
          container,
          "sh",
          "-c",
          STDIN_GUARD,
          "stdin-guard",
          TEMP_HOME_SCRIPT,
          "with-temp-home",
          "--no-wait",
          "--clean-home",
          ...(limit ? ["timeout", "-k", "10", String(limit.s)] : []),
          "sh",
          "-c",
          cmd,
        ],
        undefined,
        undefined,
        limit ? (limit.s + 60) * 1000 : undefined,
      );
    // SW-1351: a test row counts the rows other gates run now, by their reservations, before it starts,
    // and holds its own while it runs; admission priced the containers, never what a row grows to.
    const need = loadAware ? rowMemory(ws, container) : 0;
    const memWait = await waitForRowMemory(container, need, deps.hostMemory, deps.sleep);
    flags.rowWaitMs += memWait.waitedMs;
    if (memWait.short) {
      push({
        name,
        ok: false,
        detail: `not run: ${memWait.short}, after ${memWait.waitedMs / 60_000} min: rerun`,
        retry: true,
      });
      return { code: 1, stdout: "", stderr: "" };
    }
    // The first attempt runs on the reservation the wait holds (SW-1396); a rerun takes a new one.
    let held: (() => void) | null = memWait.release;
    const exec = async () => {
      const release = held ?? (need ? reserveRow(container, need) : () => {});
      held = null;
      // SW-1264: execRun hands back the output only at exit, so a long row said nothing for its whole run.
      const stopBeat = startHeartbeat(
        (ms) =>
          `still running the ${name} row in ${container}: ${elapsedText(ms)} so far; its output is saved when it ends`,
      );
      try {
        return await execBare();
      } finally {
        stopBeat();
        release();
      }
    };
    const began = Date.now();
    let attemptStart = began;
    let res = await exec();
    const lines = [`${cmd} → exit ${res.code}`];
    // 124: timeout's TERM; 137: its KILL after -k. The duration rules out the test's own 124 or an OOM kill.
    const ranOut = () =>
      limit !== undefined &&
      (res.code === 124 || res.code === 137) &&
      Date.now() - attemptStart >= limit.s * 1000;
    // A row its limit killed is not rerun: hostFailure reads 137 as the host's (SW-1338).
    const why = res.code && !ranOut() ? retryIf(res) : null;
    const firstCode = res.code;
    if (why) {
      // Only before this one retry: the gate itself never waits on load (SW-542).
      const waitStart = Date.now();
      const { note: waited } = await waitForHostLoadNow(deps, undefined, "the gate's retry");
      flags.rowWaitMs += Date.now() - waitStart;
      // The first attempt's summaries are dropped unread: only the counted attempt's tasks are its test time.
      readTurboTasks(wt, attemptStart);
      attemptStart = Date.now();
      res = await exec();
      lines[0] = `${cmd} → exit ${res.code}, retried once after ${why}${waited ? `; ${waited}` : ""}`;
    }
    const timedOut = ranOut();
    if (timedOut && limit)
      lines[0] = `${cmd} → timed out after ${limit.s} s and was killed (${limit.from})`;
    recordTestRuns(wt, attemptStart, { workspace: path.basename(ws), run, row: name, ...tag });
    // Written on a pass too, so a fixed row never leaves its old failing log behind (SW-317).
    const log = path.join(logsDir(ws), `gate-${file.dir}-${name.replace(/\s+/g, "-")}.log`);
    let saved = `full log: ${log}`;
    try {
      fs.mkdirSync(logsDir(ws), { recursive: true });
      fs.writeFileSync(log, res.stdout + res.stderr);
    } catch (e) {
      saved = `full log not saved: ${e instanceof Error ? e.message : String(e)}`;
    }
    if (res.code) lines.push(failedRowExcerpt(res.stdout + res.stderr, tail), saved);
    // One reading for the note and the rerun line below, so they can't disagree (SW-1249).
    const reading = res.code ? await loadReading(deps, process.platform) : null;
    // SW-1361: on macOS both, labelled; an unreadable VM no longer passes the Mac's load off as its own.
    const mac = res.code && process.platform === "darwin" ? deps.hostLoad() : null;
    if (mac)
      lines.push(
        `${loadNote(mac.load, mac.cores, "Mac")}; ${reading ? loadNote(reading.load, reading.cores, "Docker VM") : "Docker VM load unreadable"}`,
      );
    else if (res.code) {
      const { load, cores } = reading ?? deps.hostLoad();
      lines.push(loadNote(load, cores));
    }
    const docker = res.code ? await dockerCause(res.stderr) : null;
    // SW-1576: killed again on its retry, a rerun won't help, even when its container went down with it.
    // Not when Docker dropped: a daemon going down kills its containers' rows too (SW-1606).
    const killedFirst =
      why &&
      firstCode === 137 &&
      res.code !== 0 &&
      !timedOut &&
      !docker &&
      !stopSince(container, began, startedBefore);
    const killedTwice = killedFirst && res.code === 137;
    const gone =
      res.code && !killedTwice ? await stoppedUnder(container, began, startedBefore) : null;
    // SW-1581: or its retry found the container down, and werkmeister recorded no stop.
    if (killedTwice || (killedFirst && gone?.down)) {
      // Before the load note, which stays last (SW-209).
      lines.splice(
        -1,
        0,
        killedTwice
          ? `killed twice (exit 137), probably out of memory: check ${container}'s memory limit`
          : `killed (exit 137), then ${container} was down for the retry and werkmeister recorded no stop: ` +
              "probably out of memory, or something outside werkmeister stopped it. Check its memory limit",
      );
      killedIn.add(container);
      add(name, false, lines.join("\n"));
    } else if (gone?.merged) {
      // SW-1795: no flag set, so neither this row nor the ones it leaves unrun ask for a rerun.
      add(name, false, [...lines, gone.note].join("\n"));
    } else if (docker) {
      // `gone` still says who stopped or restarted the container, when Docker is back to tell.
      lines.push(`${docker}. ${gone?.note ?? DOCKER_RERUN}`);
      push({ name, ok: false, detail: lines.join("\n"), retry: true });
    } else if (
      gone?.down &&
      killedIn.has(container) &&
      !stopSince(container, began, startedBefore)
    ) {
      // The killed row took it down: "rerun" here would contradict that row (SW-1581).
      lines.splice(-1, 0, `${container} went down in the killed row above`);
      add(name, false, lines.join("\n"));
    } else if (gone) {
      // Its container stopped under it: not the change's verdict, so the gate exits 75 (SW-998), and the
      // rows it leaves unrun are its consequence, as after a NO_CAPACITY start.
      flags.capacityShort = true;
      lines.push(gone.note);
      push({ name, ok: false, detail: lines.join("\n"), retry: true });
    } else {
      const { load, limit } =
        reading && loadAware && !timedOut && loadOnlyFailure(res.stdout + res.stderr)
          ? { load: reading.load[0], limit: hostLoadLimit(reading.cores) }
          : { load: 0, limit: 0 };
      // SW-1361: any red row under Mac load, not only timeouts: timing asserts (`waited_s 302`) broke there too.
      const macOver = mac && loadAware && !timedOut ? macLoadOver(process.platform, mac) : null;
      // SW-1389: one Mac-load rerun per PR file until a pass, so a real failure on a busy Mac shows red.
      if (macOver && macRerunUsed) {
        lines.splice(
          -1,
          0,
          `failed under Mac load ${macOver.load.toFixed(1)} (over ${macOver.limit}, budget.host_load_mac): not rerun, this PR file had its Mac-load rerun`,
        );
        add(name, false, lines.join("\n"));
      } else if (macOver) {
        if (!macRerunCounted) macLoadReruns(ws, file.stem, "count");
        macRerunCounted = true;
        lines.splice(
          -1,
          0,
          `failed under Mac load ${macOver.load.toFixed(1)} (over ${macOver.limit}, budget.host_load_mac): rerun`,
        );
        push({ name, ok: false, detail: lines.join("\n"), retry: true });
      } else if (limit && load > limit) {
        // Before the load note, which stays last (SW-209).
        lines.splice(-1, 0, `failed under host load ${load.toFixed(1)} (over ${limit}): rerun`);
        push({ name, ok: false, detail: lines.join("\n"), retry: true });
      } else add(name, res.code === 0, lines.join("\n"));
    }
    return res;
  };
  /** Containers a row was killed in, probably out of memory. */
  const killedIn = new Set<string>();
  /**
   * Werkmeister's stop record, unless it is from before the row *began* and before its container last started:
   * an earlier stop, which a restart leaves. One in between is under way: it takes containers down in turn, each
   * with Docker's 10 s grace, so it can reach the row's after the row began (SW-1581). Five minutes back at most:
   * a stop that failed leaves its record beside a container still up. Nor one that names other containers only.
   */
  const stopSince = (container: string, began: number, startedBefore: string | undefined) => {
    const stop = readLastStop(ws);
    if (stop?.containers && !stop.containers.includes(container)) return null;
    const started = Date.parse(startedBefore ?? "") || began;
    const since = Math.min(began, Math.max(started, began - 5 * 60_000));
    return stop && Date.parse(stop.at) >= since ? stop : null;
  };
  /**
   * Who stopped *container* during a row that *began* then, from werkmeister's stop record; null while it runs.
   * *down*: it is still stopped, not restarted. *merged*: werkmeister stopped it, and the PR has merged since the gate
   * read its file.
   */
  const stoppedUnder = async (
    container: string,
    began: number,
    startedBefore: string | undefined,
  ): Promise<{ down: boolean; merged?: boolean; note: string } | null> => {
    const state = await deps.run("docker", [
      "inspect",
      "-f",
      "{{.State.Status}} {{.State.StartedAt}}",
      container,
    ]);
    const [status, startedAt] = state.code ? [] : state.stdout.trim().split(" ");
    // SW-1435: Docker's restart policy or a recreate brings it back `running`, and the exec is lost with it.
    // Compared with the row's own pre-exec read, not `began`: the Docker VM's clock is not the host's.
    if (status === "running" && startedBefore && startedAt && startedAt !== startedBefore)
      return {
        down: false,
        note:
          `${container} restarted while this row ran: at ${startedAt}, by Docker's restart policy or a recreate ` +
          "(werkmeister starts no container during the rows). The change didn't fail: rerun `werkmeister pr open`.",
      };
    if (!["exited", "dead"].includes(status ?? "")) return null;
    const last = stopSince(container, began, startedBefore);
    const now = last && readPrFiles(ws).find((f) => f.path === file.path);
    const merged = !!now && ["merged", "shipped"].includes(statusOf(now));
    return {
      down: true,
      merged,
      note:
        `${container} stopped while this row ran: ` +
        (last
          ? `werkmeister stopped it at ${last.at} (${last.why})`
          : "werkmeister recorded no stop (Docker or something else outside werkmeister did)") +
        (merged
          ? ". The PR has merged, so no rerun is needed."
          : ". The change didn't fail: rerun `werkmeister pr open`."),
    };
  };
  return execCheck;
}

/** Why a failed test row is the host's doing, so the gate runs it once more; null when it may be the change's. */
export function hostFailure(r: { code: number; stdout: string; stderr: string }): string | null {
  // SIGKILL: the OOM killer or a reaped container under host load (SW-739).
  if (r.code === 137) return "exit 137 (killed)";
  const out = r.stdout + r.stderr;
  // A worker blocked past vitest's fixed 60 s RPC timeout fails a run whose tests all passed (SW-744).
  const rpcTimeout = /\[vitest-worker\]: Timeout calling "/.test(out);
  const realFailure =
    FAILING_TEST.test(out) || /^\s*(?:\S+:\s+)?Test(s| Files)\s.*\bfailed\b|error TS\d+/m.test(out);
  return rpcTimeout && !realFailure ? "vitest's worker RPC timeout" : null;
}

/**
 * SW-1184: a red test row whose failures are all timeouts: vitest's worker RPC timeout or a test's
 * own (vitest `Test timed out in`, node:test `test timed out after`), with no more failed tests than timeouts.
 */
function loadOnlyFailure(out: string): boolean {
  const timeouts = (
    out.match(/\[vitest-worker\]: Timeout calling "|timed out (?:in|after) \d+ ?ms/gi) ?? []
  ).length;
  let failedTests = 0;
  let failedFiles = 0;
  // vitest's `Tests  N failed`, node:test's `# fail N` (TAP) or `ℹ fail N` (spec), after turbo's prefix;
  // vitest's `Test Files  N failed` too: a file that fails to import has no failed test.
  for (const m of out.matchAll(
    /^\s*(?:\S+:\s+)?(?:Tests\s+(\d+) failed|[#ℹ] fail (\d+)|Test Files\s+(\d+) failed)/gm,
  )) {
    failedTests += Number(m[1] ?? m[2] ?? 0);
    failedFiles += Number(m[3] ?? 0);
  }
  return (
    timeouts > 0 && failedTests <= timeouts && failedFiles <= timeouts && !/error TS\d+/.test(out)
  );
}
