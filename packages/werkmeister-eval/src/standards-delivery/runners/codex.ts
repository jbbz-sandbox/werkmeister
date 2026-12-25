/**
 * Codex CLI. `codex exec --json` leaves out a call its PreToolUse hook blocked (seen on 0.166.0:
 * the deny shows only in stderr), so the calls come from the session's own rollout file, which
 * records each call and the output the model saw, in order. The stream gives tokens and the end.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type Call, jsonLines, type Parsed, type Runner, resultText, toCall } from "./common.js";

const FAILED = /Script failed|Command blocked by PreToolUse hook|"exit_code":\s*[1-9]/;

/** The rollout file for *threadId* under `$CODEX_HOME/sessions` (default `~/.codex`), or "". */
function rollout(threadId: string): string {
  const root = path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "sessions");
  try {
    const hit = fs
      .readdirSync(root, { recursive: true, encoding: "utf8" })
      .find((f) => f.endsWith(`${threadId}.jsonl`));
    return hit ? fs.readFileSync(path.join(root, hit), "utf8") : "";
  } catch {
    return "";
  }
}

/** A tool call's input: function calls carry JSON arguments, custom (code mode) calls raw text. */
function callInput(p: any): unknown {
  if (p.type !== "function_call") return p.input ?? p.arguments ?? "";
  try {
    return JSON.parse(String(p.arguments));
  } catch {
    return p.arguments ?? "";
  }
}

/** Each tool call in the rollout file, with its output and whether it failed. */
function rolloutCalls(extra: string): Call[] {
  const calls: Call[] = [];
  const byId = new Map<string, Call>();
  for (const e of jsonLines(extra)) {
    const p = e.type === "response_item" ? e.payload : null;
    if (p?.type === "custom_tool_call" || p?.type === "function_call") {
      const call = toCall(String(p.name), callInput(p), null, "");
      byId.set(p.call_id, call);
      calls.push(call);
    }
    const out = p?.type?.endsWith("_call_output") ? byId.get(p.call_id) : null;
    if (out) {
      out.result = typeof p.output === "string" ? p.output : resultText(p.output);
      out.isError = FAILED.test(out.result);
    }
  }
  return calls;
}

export const codex: Runner = {
  command: (prompt, model, proj) => [
    "codex",
    "exec",
    "--json",
    "-m",
    model,
    "-s",
    "workspace-write",
    "--skip-git-repo-check",
    "-c",
    "mcp_servers={}", // the person's MCP servers stay out of trials; `-s workspace-write` keeps writes in the project

    "--dangerously-bypass-hook-trust",
    "-C",
    proj,
    prompt,
  ],
  async collect(stdout) {
    const started = jsonLines(stdout).find((e) => e.type === "thread.started");
    return started?.thread_id ? rollout(String(started.thread_id)) : "";
  },
  parse(stdout, extra): Parsed {
    const calls = rolloutCalls(extra);
    let input = 0;
    let output = 0;
    let finished = false;
    let isError = false;
    for (const e of jsonLines(stdout)) {
      if (e.type === "turn.completed") {
        finished = true;
        input += e.usage?.input_tokens ?? 0;
        output += e.usage?.output_tokens ?? 0;
      } else if (e.type === "turn.failed" || e.type === "error") isError = true;
    }
    return {
      calls,
      initSkillsCount: null,
      costUsd: null,
      tokens: finished ? { input, output } : null,
      numTurns: null,
      isError,
      finished,
    };
  },
};
