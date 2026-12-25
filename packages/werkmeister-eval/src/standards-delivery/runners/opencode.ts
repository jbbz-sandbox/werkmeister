/**
 * OpenCode: `opencode run --format json` (core's opencodeSendArgs), with the calls read from
 * `opencode session export`, whose message shape core's transcript reader already parses; checked
 * against real 2.6.7 trials, whose export also carries the session's cost in `info.cost`.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { type Call, jsonLines, type Parsed, type Runner, toCall } from "./common.js";

const run = promisify(execFile);

export const opencode: Runner = {
  command: (prompt, model) => [
    "opencode",
    "run",
    "--format",
    "json",
    "--model",
    model,
    prompt, // no `--auto` (core: it approves what config doesn't deny); the project's .opencode/opencode.json fences it
  ],
  async collect(stdout, proj) {
    const id = jsonLines(stdout)
      .map((e) => e.sessionID ?? e.part?.sessionID)
      .find(Boolean);
    if (!id) return "";
    try {
      return (
        await run("opencode", ["session", "export", String(id)], { cwd: proj, maxBuffer: 64 << 20 })
      ).stdout;
    } catch {
      return "";
    }
  },
  parse(stdout, extra): Parsed {
    let exported: any = null;
    try {
      exported = JSON.parse(extra);
    } catch {}
    const calls: Call[] = [];
    for (const m of exported?.messages ?? []) {
      if (m?.type !== "assistant") continue;
      for (const p of Array.isArray(m.content) ? m.content : []) {
        if (p?.type !== "tool") continue;
        const st = p.state ?? {};
        const done = st.status === "completed" || st.status === "error";
        calls.push(
          toCall(
            String(p.name ?? p.tool ?? ""),
            st.input ?? {},
            done ? st.status === "error" : null,
            String(st.output ?? st.error ?? ""),
          ),
        );
      }
    }
    const errored = jsonLines(stdout).some((e) => e.type === "error");
    return {
      calls,
      initSkillsCount: null,
      costUsd: typeof exported?.info?.cost === "number" ? exported.info.cost : null,
      tokens: null,
      numTurns: null,
      isError: errored,
      finished: exported !== null,
    };
  },
};
