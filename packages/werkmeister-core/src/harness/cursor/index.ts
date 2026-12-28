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
import { run } from "../../proc.js";
import { warn } from "../../reporter.js";
import { repoDirs } from "../../workspace_layout.js";
import { WORKSPACE_TOKEN_FILES, workspaceTokenFile } from "../../workspace_token.js";
import { mcpLayout } from "../mcp/index.js";
import type { HarnessLayout } from "../types.js";

// The paths `grok inspect` reported on 1.0.116.
export const CURSOR_HOOKS_FILE = ".cursor/hooks.json";
const CURSOR_MCP_FILE = WORKSPACE_TOKEN_FILES.cursor;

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
    "the werkmeister repo). You can also start `grok` in a code worktree: each has its own copy of " +
    "the hooks and the MCP server, and a rule that points here. Trust each worktree once too. " +
    "Open PRs only with `werkmeister pr open`.\n",
};

/** Write *rel* in *repo* with *write*, unless git there would see the file: it holds the token or a machine path. */
function writeIgnored(repo: string, rel: string, write: (file: string) => void): void {
  // Exits 1 for a tracked file too, whatever the ignore rules say.
  if (run(["git", "-C", repo, "check-ignore", "-q", "--", rel], { capture: true }).status !== 0) {
    warn(
      `${path.basename(repo)}: git does not ignore ${rel} (the repo tracks it, or has its own .gitignore beside it); ` +
        "not written, so Grok started there runs without it (docs/harnesses.md § Cursor)",
    );
    return;
  }
  const file = path.join(repo, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  write(file);
}

/**
 * Give each code worktree its own hooks, MCP server and pointer to the workspace: Grok reads no
 * config above the git repo it starts in (SW-1537). The files are ignored by a `.gitignore` beside
 * them that names only them, since a worktree shares `info/exclude` with the person's main clone.
 */
export function writeCursorWorktrees(workspaceRoot: string): void {
  let hooks: unknown;
  try {
    hooks = JSON.parse(fs.readFileSync(path.join(workspaceRoot, CURSOR_HOOKS_FILE), "utf8")).hooks;
  } catch {
    // The person's own file, not plain JSON: the hooks writer left it alone too.
  }
  const instructions = path.join(workspaceRoot, cursorLayout.instructionsFile);
  const rule =
    `This repo is a code worktree of the werkmeister workspace at \`${workspaceRoot}\`. Before you ` +
    `start, read \`${instructions}\` and follow it. The workspace's skills are in ` +
    `\`${path.join(workspaceRoot, cursorLayout.skillsDir)}\`.\n`;
  for (const repo of repoDirs(workspaceRoot)) {
    for (const [dir, files] of [
      [".cursor", ["/mcp.json"]],
      [".grok", ["/hooks/werkmeister.json", "/rules/werkmeister.md"]],
    ] as const) {
      const ignore = path.join(repo, dir, ".gitignore");
      if (fs.existsSync(ignore)) continue;
      fs.mkdirSync(path.dirname(ignore), { recursive: true });
      fs.writeFileSync(ignore, `${["/.gitignore", ...files].join("\n")}\n`);
    }
    writeIgnored(repo, CURSOR_MCP_FILE, () => writeCursorMcp(workspaceRoot, repo));
    if (hooks)
      writeIgnored(repo, ".grok/hooks/werkmeister.json", (file) =>
        fs.writeFileSync(file, `${JSON.stringify({ hooks }, null, 2)}\n`),
      );
    writeIgnored(repo, ".grok/rules/werkmeister.md", (file) => fs.writeFileSync(file, rule));
  }
}

/** Add the werkmeister server to *dir*'s `.cursor/mcp.json`, keeping the person's other keys and servers. */
export function writeCursorMcp(workspaceRoot: string, dir = workspaceRoot): string {
  const file = path.join(dir, CURSOR_MCP_FILE);
  let config: Record<string, any> = {};
  if (fs.existsSync(file)) {
    try {
      config = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error();
    } catch {
      // The person's file: a JSONC comment or a typo must not cost them their config.
      warn(
        `${path.relative(workspaceRoot, file)} is not plain JSON; left it as is. Add the werkmeister MCP server by hand (docs/harnesses.md).`,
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
