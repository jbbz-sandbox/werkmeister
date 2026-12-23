/**
 * The Cursor adapter (SW-1533): Cursor is now Grok Build, binary `grok`. The generic MCP
 * layout plus hooks: hooks_gen.ts writes the hooks into `.cursor/hooks.json` (Claude's
 * matcher groups, which Grok runs as they are); this file registers the werkmeister MCP
 * server in `.cursor/mcp.json`. Grok loads AGENTS.md, the skills and the hooks only once
 * the folder is trusted (docs/harnesses.md § Cursor). Its sessions are ./adapter.ts.
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { daemonPort } from "../../daemon_client.js";
import { warn } from "../../reporter.js";
import { workspaceTokenFile } from "../../workspace_token.js";
import { mcpLayout } from "../mcp/index.js";
import type { HarnessLayout } from "../types.js";

// The paths `grok inspect` reported on 1.0.116.
export const CURSOR_HOOKS_FILE = ".cursor/hooks.json";
export const CURSOR_MCP_FILE = ".cursor/mcp.json";

export const cursorLayout: HarnessLayout = {
  ...mcpLayout,
  id: "cursor",
  hooks: { available: true },
  notice: () =>
    "\n## Harness\n\n" +
    "This workspace was generated for the `cursor` harness (Cursor, now Grok Build). Werkmeister's " +
    `tools come from the MCP server \`werkmeister\` in \`${CURSOR_MCP_FILE}\`. Its session-start ` +
    "context, standards gate, PR guard, agent state and auto-stop run as hooks from " +
    `\`${CURSOR_HOOKS_FILE}\`. Grok loads this file, the skills and the hooks only once the folder ` +
    "is trusted: run `grok --trust` here once, or `/hooks-trust` in a session (docs/harnesses.md in " +
    "the werkmeister repo). Start `grok` in this folder, not in a code worktree: Grok reads " +
    "`.cursor/` and this file from the git repo it starts in, and each worktree is a repo of its own. " +
    "Open PRs only with `werkmeister pr open`.\n",
};

/** Add the werkmeister server to `.cursor/mcp.json`, keeping the person's other keys and servers. */
export function writeCursorMcp(workspaceRoot: string): string {
  const file = path.join(workspaceRoot, CURSOR_MCP_FILE);
  let config: Record<string, any> = {};
  if (fs.existsSync(file)) {
    try {
      config = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error();
    } catch {
      // The person's file: a JSONC comment or a typo must not cost them their config.
      warn(
        `${CURSOR_MCP_FILE} is not plain JSON; left it as is. Add the werkmeister MCP server by hand (docs/harnesses.md).`,
      );
      return file;
    }
  }
  let token = "";
  try {
    token = fs.readFileSync(workspaceTokenFile(workspaceRoot), "utf8").trim();
  } catch {
    // absent: warned below
  }
  if (!token) {
    warn("No workspace token yet; rerun werkmeister workspace init");
    return file;
  }
  config.mcpServers = {
    ...config.mcpServers,
    werkmeister: {
      // Loopback only, as for Codex: a file written inside a container must still work on the host.
      url: `http://127.0.0.1:${daemonPort()}/mcp`,
      // A literal token: Grok's ${env:} substitution is docs only, and the file is git-ignored (worktrees.ts).
      headers: { Authorization: `Bearer ${token}` },
    },
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  // `mode` only applies at creation; an existing file keeps its old bits.
  fs.chmodSync(file, 0o600);
  return file;
}
