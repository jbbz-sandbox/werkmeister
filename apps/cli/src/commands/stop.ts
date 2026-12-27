/**
 * werkmeister feature stop <feature>
 *
 * Stop containers for a feature without removing them or releasing the slot.
 * The feature can be resumed with ``werkmeister feature restart <feature>`` or
 * ``werkmeister feature up <feature>``.
 *
 * For shared infrastructure use ``werkmeister infra stop``.
 *
 * ``werkmeister internal session-end`` is the SessionEnd hook behind ``auto_stop`` (#231);
 * the stop it decides on goes to the host daemon (``--via-daemon``, SW-184).
 * ``werkmeister internal reap <minutes> [feature]`` is one idle-reaper pass (SW-39).
 */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { callTool, DaemonUnavailable } from "werkmeister-core/daemon_client";
import { SandboxError } from "werkmeister-core/errors";
import { stop as infraStop } from "werkmeister-core/infra";
import {
  AUTO_STOP,
  idleStopFeature,
  stop as stopFeature,
  stopIdle,
} from "werkmeister-core/lifecycle";
import { Colors, error, info } from "../lib/config.js";
import { findDotenv, loadDotenv } from "../lib/dotenv.js";

/**
 * Stop the workspace's own feature unless another Claude session is open in it or a PR gate runs.
 * A SessionEnd hook must never hold up or break exit, so this prints nothing,
 * never throws, and hands `werkmeister feature stop <feature>` to a detached child instead of
 * waiting on `docker compose stop`.
 */
function stopIfIdle(): void {
  try {
    const raw = process.stdin.isTTY ? "" : fs.readFileSync(0, "utf8");
    const hook = raw.trim() ? JSON.parse(raw) : {};
    const str = (v: unknown) => (typeof v === "string" && v ? v : null);
    const start = process.env.CLAUDE_PROJECT_DIR || str(hook?.cwd) || process.cwd();
    const envFile = findDotenv(start);
    if (!envFile) return;
    const workspaceRoot = path.dirname(envFile);
    const feature = idleStopFeature({
      feature: loadDotenv(workspaceRoot)["FEATURE"],
      workspaceRoot,
      sessionId: str(hook?.session_id),
      reason: str(hook?.reason),
      entrypoint: process.env.CLAUDE_CODE_ENTRYPOINT ?? null,
    });
    if (!feature) return;
    spawn(process.execPath, [process.argv[1], "feature", "stop", feature, "--via-daemon"], {
      cwd: workspaceRoot,
      detached: true,
      stdio: "ignore",
    }).unref();
  } catch {
    // nothing here may surface at session exit
  }
}

/**
 * The detached child of {@link stopIfIdle}, run in the workspace root: the only
 * CLI path that forwards to the daemon. Falls back to a local stop when the
 * daemon is down. Any other failure is printed, never thrown: the SessionEnd
 * child's stdio is ignored, so only a person running it by hand sees it (SW-718).
 */
async function stopViaDaemon(feature: string): Promise<void> {
  try {
    const args = { workspace: path.basename(process.cwd()), session_end: true };
    await callTool("stop", args, { timeoutMs: 60_000 });
  } catch (e) {
    if (e instanceof DaemonUnavailable)
      await stopFeature(feature, { by: AUTO_STOP }).catch(() => {});
    else error(`feature stop --via-daemon: ${(e as Error).message}`);
  }
}

export async function run(args: Record<string, unknown>): Promise<void> {
  if (args.if_idle) {
    stopIfIdle();
    return;
  }
  if (args.via_daemon && args.feature) {
    await stopViaDaemon(args.feature as string);
    return;
  }
  if (args.idle != null) {
    // Every workspace by default, so no FEATURE fallback from .env.
    const minutes = Number(args.idle);
    if (!Number.isInteger(minutes) || minutes < 1) {
      error("--idle takes whole minutes ≥ 1");
      process.exit(1);
    }
    const result = await stopIdle(minutes, { only: (args.feature as string | null) ?? undefined });
    console.log(result.lines.join("\n"));
    if (!result.ok) process.exit(1);
    return;
  }
  const dotenv = loadDotenv(process.cwd());

  const feature = (args.feature as string | null) || dotenv["FEATURE"];
  if (!feature) {
    error("Feature name required: pass it as an argument or set FEATURE in a .env file.");
    process.exit(1);
  }

  console.log(`\n${Colors.BOLD}=== werkmeister stop: ${feature} ===${Colors.RESET}\n`);

  if (feature === "infra") {
    // SW-1215: the bare form is pre-approved, so shared infra takes the explicit argument only.
    if (!args.feature) {
      error("FEATURE=infra from a .env: run `werkmeister infra stop` to stop shared infra.");
      process.exit(1);
    }
    // False is a Docker failure infraStop already logged; scripts read the exit code (SW-950).
    if (!(await infraStop())) process.exit(1);
    console.log();
    return;
  }

  let slot: number | null;
  try {
    ({ slot } = await stopFeature(feature));
  } catch (e) {
    // Reported here rather than by main.ts's handler because the hint has to
    // land *between* the error line and the exit, and the handler only knows
    // how to print the message. Every other code propagates.
    if (e instanceof SandboxError && e.code === "NOT_RUNNING") {
      error(e.message);
      info(`Start it with: werkmeister feature up ${feature}`);
      process.exit(1);
    }
    throw e;
  }
  if (slot === null) {
    console.log(
      `\n${Colors.GREEN}${Colors.BOLD}Feature '${feature}' left the waiting queue${Colors.RESET}\n`,
    );
    return;
  }

  console.log(`\n${Colors.GREEN}${Colors.BOLD}Feature '${feature}' stopped${Colors.RESET}\n`);
  console.log(
    `  ${Colors.DIM}Slot ${slot} preserved — resume with: werkmeister feature restart ${feature}${Colors.RESET}`,
  );
  console.log(
    `  ${Colors.DIM}To fully tear down:              werkmeister feature down ${feature}${Colors.RESET}`,
  );
  console.log();
}
