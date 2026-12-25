/**
 * The two weakest models each harness offers at run start (SW-1536 decision 2): its candidates
 * cheapest first, kept only when a one-turn call answers, top two.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { HarnessId } from "./arms.js";
import { RUNNERS } from "./run.js";

const run = promisify(execFile);

// Cheapest first, by core's built-in rates (harness/claude/usage.ts DEFAULT_PRICES).
export const CLAUDE_CANDIDATES = ["claude-haiku-5-5", "claude-haiku-4-5", "claude-sonnet-5"];
// Harness 10's model: always run, so its numbers can be reproduced.
export const REPRODUCTION_MODEL = "claude-haiku-4-5";

export interface ModelDeps {
  /** The models the harness's CLI lists, in its own order. */
  list(harness: HarnessId): Promise<string[]>;
  /** True when a one-turn call on *model* answers without error. */
  probe(harness: HarnessId, model: string): Promise<boolean>;
}

async function list(harness: HarnessId): Promise<string[]> {
  if (harness === "claude") return CLAUDE_CANDIDATES;
  if (harness === "codex") {
    const { stdout } = await run("codex", ["debug", "models"], { maxBuffer: 64 << 20 });
    return JSON.parse(stdout)
      .models.filter((m: any) => m.visibility === "list")
      .map((m: any) => String(m.slug));
  }
  const { stdout } = await run(harness === "grok" ? "grok" : "opencode", ["models"]);
  // grok: "  * grok-4.7 (default)"; opencode: one provider/model per line
  return stdout
    .split("\n")
    .map((l) => /^\s*(?:\*\s+)?([\w.-]+\/[\w.:-]+|grok[\w.-]*)/.exec(l)?.[1])
    .filter((m): m is string => Boolean(m));
}

async function probe(harness: HarnessId, model: string): Promise<boolean> {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "w9r-sd-probe-")));
  const runner = RUNNERS[harness];
  try {
    const [cmd, ...args] = runner.command("Reply with the single word OK.", model, dir);
    const pending = run(cmd, args, {
      cwd: dir,
      env: { ...process.env, ...runner.env },
      timeout: 120_000,
      maxBuffer: 64 << 20,
    });
    pending.child.stdin?.end(); // codex exec reads stdin until EOF, so an open pipe hangs it
    const { stdout } = await pending;
    const parsed = runner.parse(stdout, runner.collect ? await runner.collect(stdout, dir) : "");
    return parsed.finished && !parsed.isError;
  } catch {
    return false;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export const DEFAULT_DEPS: ModelDeps = { list, probe };

/** The two models to run on *harness*; on Claude the reproduction model is always one of them. */
export async function pickModels(
  harness: HarnessId,
  deps: ModelDeps = DEFAULT_DEPS,
): Promise<string[]> {
  const ok: string[] = [];
  const enough = () => ok.length >= 2 && (harness !== "claude" || ok.includes(REPRODUCTION_MODEL));
  for (const m of await deps.list(harness)) {
    if (enough()) break; // each probe is a billed call on Claude
    if (await deps.probe(harness, m)) ok.push(m);
  }
  const pick = ok.slice(0, 2);
  if (harness === "claude" && ok.includes(REPRODUCTION_MODEL) && !pick.includes(REPRODUCTION_MODEL))
    pick[1] = REPRODUCTION_MODEL;
  return pick;
}
