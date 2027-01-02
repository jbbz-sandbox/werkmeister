/**
 * The local `claude` CLI: locating it under Claude Desktop's minimal PATH and
 * asking it one question through the Agent SDK, answered as structured output
 * (SW-386). Shared by sandbox.ts and the issue distillation.
 */

import os from "node:os";
import path from "node:path";
import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { isFixture } from "../../config.js";
import { WorkspaceError } from "../../errors.js";
import { childEnv, fixtureClaudeBin, isExecutable, shellQuote } from "../../tool_bins.js";
import { extractResult } from "../answer.js";

export { extractJson, extractResult } from "../answer.js";

/**
 * Locate the `claude` CLI, robust to Claude Desktop's minimal PATH. Order:
 * $CLAUDE_BIN → the usual install locations → bare `claude` (resolved against
 * the augmented PATH in `childEnv` (tool_bins.ts)).
 */
export async function resolveClaudeBin(): Promise<string> {
  if (isFixture()) return fixtureClaudeBin();
  const candidates = [
    process.env.CLAUDE_BIN,
    path.join(os.homedir(), ".local", "bin", "claude"),
    path.join(os.homedir(), ".claude", "local", "claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
  ].filter((p): p is string => Boolean(p));
  for (const c of candidates) {
    if (await isExecutable(c)) return c;
  }
  return "claude"; // Node resolves this against childEnv().PATH below.
}

type AskOpts = { tools?: boolean };

/**
 * SW-694: the SDK is an optional peer of core, so "not installed" becomes an install
 * hint; any other load failure (a broken install) keeps its own error.
 */
export function sdkLoadError(e: unknown): unknown {
  return (e as { code?: string } | null)?.code === "ERR_MODULE_NOT_FOUND"
    ? new WorkspaceError(
        "Asking Claude needs the Claude Agent SDK, which is not installed. " +
          "Install it with: npm install -g @anthropic-ai/claude-agent-sdk " +
          "(in a project that uses werkmeister-core: npm install @anthropic-ai/claude-agent-sdk)",
      )
    : e;
}

/** `ask`'s answer as one string field: no tag scraping. */
const TEXT_SCHEMA = {
  type: "object",
  properties: { result: { type: "string" } },
  required: ["result"],
};

/**
 * One Agent SDK run of *prompt* on the user's own `claude` and login, from $HOME so a
 * project's files can't leak in, capped at 120 s like runCapture was. `tools` is the old
 * --dangerously-skip-permissions, with the user's settings, plugins and MCP servers:
 * MCP tools are deferred, so an allow-list cannot pre-approve them headless.
 * SECURITY: without it the prompt can hold an issue's text, so those three are shut out:
 * `tools: []` alone drops only the built-in tools, and an MCP tool the user allows still ran (SW-1768).
 */
async function runQuery(
  prompt: string,
  schema: Record<string, unknown>,
  opts: AskOpts,
): Promise<SDKResultMessage> {
  // Loaded on use: the MCP server imports this module at start, and the SDK is heavy.
  const { query } = await import("@anthropic-ai/claude-agent-sdk").catch((e) => {
    throw sdkLoadError(e);
  });
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), 120_000);
  try {
    for await (const m of query({
      prompt,
      options: {
        cwd: os.homedir(),
        pathToClaudeCodeExecutable: await resolveClaudeBin(),
        env: childEnv(),
        abortController,
        outputFormat: { type: "json_schema", schema },
        ...(opts.tools
          ? { permissionMode: "bypassPermissions" as const, allowDangerouslySkipPermissions: true }
          : { tools: [], settingSources: [], strictMcpConfig: true, plugins: [] }),
      },
    })) {
      if (m.type === "result") return m;
    }
    throw new WorkspaceError("the Claude session ended without a result");
  } catch (e) {
    if (abortController.signal.aborted)
      throw new WorkspaceError("The `claude` CLI timed out after 120s.");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** The structured answer in a result message, or the WorkspaceError that says why there is none. */
export function fromResult(m: SDKResultMessage): Record<string, unknown> {
  if (m.subtype !== "success")
    throw new WorkspaceError(`claude ended with ${m.subtype}:\n${m.errors.join("\n")}`);
  // "Not logged in", an API outage: a success-shaped result with the reason in `result`.
  if (m.is_error) throw new WorkspaceError(`claude ended with an error:\n${m.result}`);
  if (!m.structured_output || typeof m.structured_output !== "object")
    throw new WorkspaceError("Claude returned no text.");
  return m.structured_output as Record<string, unknown>;
}

/** One run, the answer or null on any failure. */
export function askClaude(prompt: string, opts: AskOpts = {}): Promise<string | null> {
  return askClaudeStrict(prompt, opts).catch(() => null);
}

/** {@link askClaude} with a JSON object as the answer; null when there is none. */
export async function askClaudeJson(
  prompt: string,
  opts: AskOpts = {},
): Promise<Record<string, unknown> | null> {
  try {
    return fromResult(await runQuery(prompt, { type: "object" }, opts));
  } catch {
    return null;
  }
}

/**
 * {@link askClaude} for a caller that reports why it failed: the answer, or a
 * WorkspaceError naming a missing CLI, the result's error subtype or no text.
 */
export async function askClaudeStrict(prompt: string, opts: AskOpts = {}): Promise<string> {
  let res: SDKResultMessage;
  try {
    res = await runQuery(prompt, TEXT_SCHEMA, opts);
  } catch (e) {
    if (e instanceof WorkspaceError) throw e;
    const err = e as { message?: string };
    if (/not found/i.test(err.message ?? ""))
      throw new WorkspaceError(
        "Could not find the `claude` CLI. Set CLAUDE_BIN to its path, or install Claude Code.",
      );
    throw new WorkspaceError(`Refine via claude failed: ${err.message ?? String(e)}`);
  }
  // The prompts still ask for <result> tags; a model that writes them into the field loses nothing.
  const out = extractResult(String(fromResult(res).result ?? ""));
  if (!out) throw new WorkspaceError("Claude returned no text.");
  return out;
}

/**
 * Denied on every turn of a PR-reconcile chat: `--resume` does not keep the first turn's flags (SW-1765).
 * NotebookEdit by name, as denying Edit does not cover it.
 */
export const RECONCILE_DENY = ["Bash", "Edit", "Write", "NotebookEdit"];

/** The Terminal command line that starts a PR-reconcile session in *dir*. */
export function reconcileCommand(dir: string, ctxFile: string, prompt: string): string {
  // SECURITY: the system prompt is built from third-party content (the PR
  // author's title/body/diff, the issue description), so this must NOT run with
  // --dangerously-skip-permissions — that would turn a prompt-injection payload
  // in the PR into arbitrary command execution on the host. Instead:
  //   • `-p` (headless) skips the folder-trust dialog the fresh dir would
  //     otherwise stall on (documented behaviour) — which is the ONLY thing we
  //     needed a bypass for, since the diff is embedded and the analysis turn
  //     calls no tools. Headless mode also can't prompt, so any tool a payload
  //     tries to invoke is DENIED rather than auto-approved (verified: a planted
  //     "run bash" payload was refused and executed nothing).
  //   • --disallowedTools hard-blocks the write/exec surface as defence in depth.
  //   • --strict-mcp-config starts none of the user's MCP servers: a tool their
  //     settings allow would run without asking (SW-1765).
  //   • --permission-mode beats a bypassPermissions default in their settings.
  // NOT --bare: it skips keychain reads, which leaves the session unauthenticated
  // ("Please run /login"). We lose --bare's leanness to keep working auth.
  // The browser chat continues the session via `claude-send` (also `-p --resume`).
  return (
    `cd ${shellQuote(dir)} && claude -p --strict-mcp-config --disallowedTools ${RECONCILE_DENY.join(" ")} ` +
    `--permission-mode acceptEdits --append-system-prompt-file ${shellQuote(ctxFile)} ${shellQuote(prompt)}`
  );
}
