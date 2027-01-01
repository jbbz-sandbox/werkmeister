/** One read-only question about a repo, as one Claude Agent SDK session: `machine detect --assist`. */
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { isFixture } from "../../config.js";
import { WorkspaceError } from "../../errors.js";
import { fixtureClaudeBin } from "../../tool_bins.js";
import { fromResult, sdkLoadError } from "./cli.js";

/**
 * Isolated from the scanned repo's and the user's `.claude/` settings (their hooks,
 * plugins, MCP servers and allow-lists), so Read, Glob and Grep are the only tools.
 * Reads are pre-approved under the repo only (`./**` is relative to cwd); Read
 * rules also govern Glob and Grep, and `dontAsk` denies everything else.
 */
export function repoOptions(repoRoot: string, schema: Record<string, unknown>): Options {
  return {
    cwd: repoRoot,
    model: "claude-opus-5-5",
    tools: ["Read", "Glob", "Grep"],
    allowedTools: ["Read(./**)"],
    permissionMode: "dontAsk",
    settingSources: [],
    strictMcpConfig: true,
    plugins: [],
    maxTurns: 40,
    outputFormat: { type: "json_schema", schema },
    // The SDK runs its own bundled binary, which a fixture must never reach.
    ...(isFixture() ? { pathToClaudeCodeExecutable: fixtureClaudeBin() } : {}),
  };
}

/** The answer, or a WorkspaceError naming a missing SDK or why the session gave none. */
export async function askClaudeRepo(
  repoRoot: string,
  prompt: string,
  schema: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  try {
    // Loaded on use: the SDK is optional and heavy.
    const { query } = await import("@anthropic-ai/claude-agent-sdk").catch((e) => {
      throw sdkLoadError(e);
    });
    for await (const m of query({ prompt, options: repoOptions(repoRoot, schema) })) {
      if (m.type === "result") return fromResult(m);
    }
  } catch (e) {
    if (e instanceof WorkspaceError) throw e;
    throw new WorkspaceError(`claude failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  throw new WorkspaceError("the Claude session ended without a result");
}
