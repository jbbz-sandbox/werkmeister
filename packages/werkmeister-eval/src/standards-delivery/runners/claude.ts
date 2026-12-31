/**
 * Claude Code: harness 10's command (line 416) and stream parser (lines 428–453).
 * Not `--bare`: it skips CLAUDE.md discovery (arms D and H) and never reads an OAuth login (`claude --help`).
 */
import { type Call, jsonLines, type Parsed, type Runner, resultText, toCall } from "./common.js";

/** Each tool_use in the stream, with its tool_result's error flag and text. */
function streamCalls(events: any[]): Call[] {
  const calls: Call[] = [];
  const byId = new Map<string, Call>();
  for (const ev of events) {
    const content = Array.isArray(ev.message?.content) ? ev.message.content : [];
    for (const b of content) {
      if (ev.type === "assistant" && b?.type === "tool_use") {
        const call = toCall(String(b.name), b.input ?? {}, null, "");
        byId.set(b.id, call);
        calls.push(call);
      }
      const call = ev.type === "user" && b?.type === "tool_result" ? byId.get(b.tool_use_id) : null;
      if (call) {
        call.isError = Boolean(b.is_error);
        call.result = resultText(b.content);
      }
    }
  }
  return calls;
}

export const claude: Runner = {
  command: (prompt, model, _proj, maxUsd) => [
    "claude",
    "-p",
    prompt,
    "--model",
    model,
    "--output-format",
    "stream-json",
    "--verbose",
    "--permission-mode",
    "acceptEdits",
    "--allowed-tools",
    // No Edit/Write rule: a bare one pre-approves every path (permissions docs); acceptEdits alone
    // approves edits only in the trial project, and `-p` refuses the rest.
    "Read Skill",
    "--setting-sources",
    "project",
    "--strict-mcp-config",
    ...(maxUsd === undefined ? [] : ["--max-budget-usd", String(maxUsd)]),
  ],
  parse(stdout): Parsed {
    const events = jsonLines(stdout);
    const init = events.find((ev) => ev.type === "system" && ev.subtype === "init");
    const result = events.filter((ev) => ev.type === "result").pop() ?? null;
    const u = result?.usage;
    return {
      calls: streamCalls(events),
      initSkillsCount: Array.isArray(init?.skills) ? init.skills.length : null,
      costUsd: typeof result?.total_cost_usd === "number" ? result.total_cost_usd : null,
      tokens: u
        ? {
            input:
              (u.input_tokens ?? 0) +
              (u.cache_read_input_tokens ?? 0) +
              (u.cache_creation_input_tokens ?? 0),
            output: u.output_tokens ?? 0,
          }
        : null,
      numTurns: result?.num_turns ?? null,
      isError: Boolean(result?.is_error),
      finished: result !== null,
    };
  },
};
