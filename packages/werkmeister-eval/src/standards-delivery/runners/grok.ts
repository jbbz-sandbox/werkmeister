/**
 * Grok Build (`harness: cursor`). Project hooks, skills and instructions load only in a trusted
 * folder; `GROK_FOLDER_TRUST=0` lifts that for the run without writing ~/.grok's trusted-folder
 * list once per trial project. The `GROK_CLAUDE_*` switches keep the person's own ~/.claude skills,
 * rules, instructions, MCP servers and hooks out of the trial (Grok's docs, 05-configuration.md).
 */
import { type Call, jsonLines, type Parsed, type Runner, toCall } from "./common.js";

const text = (r: any): string => {
  if (!r || typeof r !== "object") return String(r ?? "");
  if (Array.isArray(r.error))
    return r.error.map((c: any) => String(c?.content?.text ?? c?.text ?? "")).join("\n");
  const ok = r.success;
  return String(
    ok?.EditsApplied?.tool_output_for_prompt ??
      ok?.tool_output_for_prompt ??
      JSON.stringify(ok ?? r),
  );
};

export const grok: Runner = {
  // Grok's own flag `--sandbox workspace`: the kernel keeps writes to the project, temp dirs and ~/.grok (name-check: ignore)
  // `MCPTool(*)` denies every MCP tool, the person's included (22-permissions-and-safety.md).
  command: (prompt, model) => [
    "grok",
    "-p",
    prompt,
    "-m",
    model,
    "--output-format",
    "stream-json",
    "--sandbox", // name-check: ignore (Grok's flag)
    "workspace",
    "--deny",
    "MCPTool(*)",
  ],
  env: {
    GROK_FOLDER_TRUST: "0",
    GROK_CLAUDE_SKILLS_ENABLED: "false",
    GROK_CLAUDE_RULES_ENABLED: "false",
    GROK_CLAUDE_AGENTS_ENABLED: "false",
    GROK_CLAUDE_MCPS_ENABLED: "false",
    GROK_CLAUDE_HOOKS_ENABLED: "false",
  },
  parse(stdout): Parsed {
    const calls: Call[] = [];
    let result: any = null;
    for (const ev of jsonLines(stdout)) {
      if (ev.type === "tool_call" && ev.subtype === "completed") {
        const fn = ev.tool_call?.function ?? {};
        let args: unknown = {};
        try {
          args = JSON.parse(String(fn.arguments ?? "{}"));
        } catch {}
        const r = fn.result;
        calls.push(
          toCall(
            String(fn.name ?? ""),
            args,
            r ? Array.isArray(r.error) || r.error !== undefined : null,
            text(r),
          ),
        );
      } else if (ev.type === "result") result = ev;
    }
    const u = result?.usage;
    return {
      calls,
      initSkillsCount: null,
      costUsd: null,
      tokens: u
        ? {
            input: (u.inputTokens ?? 0) + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0),
            output: u.outputTokens ?? 0,
          }
        : null,
      numTurns: null,
      isError: Boolean(result?.is_error),
      finished: result !== null,
    };
  },
};
