/**
 * `werkmeister internal pr-guard` — PreToolUse hook installed in every workspace
 * (hooks_gen.ts). Inside a workspace, a PR opens only through `werkmeister pr
 * open`, which runs the gate and records the URL; this denies the other ways
 * in — `gh pr create` in Bash (what `/create-pr` and
 * `finishing-a-development-branch` run) and the GitHub MCP's
 * create_pull_request. `werkmeister pr open` spawns `gh` itself, never through the
 * Bash tool, so it is never seen here.
 *
 * It also refuses shell edits of code (edit_guard.ts, SW-1357) and a `docker run` with the
 * Docker socket (docker_guard.ts, SW-1794), and gives the reason for a git option rule's refusal
 * (SW-1752): same hook, so a Bash call starts no second hook process and workspaces need no new
 * hook entry.
 *
 * Builtins only and fail-open, like gate.ts: it runs on every Bash call.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { DOT_DIR, dotDir, findRecordRoot } from "./dot_dir.js";
import { editDeny } from "./edit_guard.js";
import { programAt, simpleCommands } from "./shell_scan.js";

export { findRecordRoot };

// Mirrors pr_lifecycle.ts's prFileDir, which this fast path can't import.
function prFileDirName(root: string): string {
  try {
    const names = fs
      .readdirSync(path.join(root, "stages"))
      .filter((n) => /^\d+_/.test(n))
      .sort();
    const dir =
      names.find((n) => /^\d+_propose$/.test(n)) ??
      names.find((n) => /^\d+_ship$/.test(n)) ??
      names.at(-1);
    return dir ? `stages/${dir}/output/` : "the last stage's output/";
  } catch {
    return `${path.basename(dotDir(root))}/notes/`;
  }
}

// `<<<` is a here-string, not a heredoc. The body runs to a line holding only the word.
const HEREDOC =
  /(?<!<)<<(?!<)-?\s*(['"]?)(\w+)\1([^\n]*)(?:\n(?:[\s\S]*?\n)?\t*\2(?=\n|$)|[\s\S]*$)/g;
const QUOTED = /'[^']*(?:'|$)|"(?:[^"\\]|\\[\s\S])*(?:"|$)/g;
// The command word at a statement start, after any env assignments or prefix words.
const GH_PR_CREATE =
  /(?:^|[;&|({\n`])\s*(?:(?:\w+=\S*|command|exec|env|then|do|else)\s+)*gh\s+pr\s+create\b/;
const MCP_CREATE_PR = /create_pull_request$/;

/**
 * Whether *command* runs `gh pr create`, not merely mentions it in a quoted
 * string, heredoc body or grep pattern (SW-83).
 * ponytail: `bash -c "..."` and `eval "..."` are quoted, so they pass; parse
 * those strings too if the guard ever has to be a boundary rather than a steer.
 */
export function opensPr(command: string): boolean {
  return GH_PR_CREATE.test(command.replace(HEREDOC, "$3").replace(QUOTED, "_"));
}

/** The workspace's PR rules page, relative to *root*; the docs when it predates one. */
export function prRulesPath(root: string): string {
  return (
    ["_shared/pr-rules.md", `${DOT_DIR}/pr-rules.md`].find((p) =>
      fs.existsSync(path.join(root, p)),
    ) ?? "docs/workspace-lifecycle.md in the werkmeister repo"
  );
}

/** The shell tool's name in a hook payload. Grok sends its own; docs and binary disagree on the spelling (SW-1533). */
export const SHELL_TOOLS: ReadonlySet<string> = new Set([
  "Bash",
  "run_terminal_command",
  "run_terminal_cmd",
  "Shell",
]);

/** The workspace's deny rules for a git option, such as `Bash(git *--output*)` or `Bash(git * --config*)`. */
function gitOptionRules(root: string) {
  let deny: unknown;
  try {
    const settings = path.join(root, ".claude", "settings.json");
    deny = JSON.parse(fs.readFileSync(settings, "utf8")).permissions.deny;
  } catch {
    return [];
  }
  return (Array.isArray(deny) ? deny : []).flatMap((rule) => {
    const [, gap, flag] = /^Bash\(git (\*? ?)(--[\w-]+)\*\)$/.exec(String(rule)) ?? [];
    if (!flag) return [];
    /** Where the rule matches *text*, or -1. */
    const matchAt = (text: string) => {
      if (!text.startsWith("git ")) return -1;
      const at = text.indexOf(gap.slice(1) + flag, 4);
      return gap || at === 4 ? at : -1;
    };
    return [{ rule, flag, matchAt }];
  });
}

// A git command first on its line, up to the end of its `-m "$(cat <<'EOF' …)"`: the one heredoc whose body Claude Code
// was seen to match against the rules. It skips most others, and what follows on the line.
const HEREDOC_MESSAGE = /^git [^;&|<\n]*"\$\(cat <<-?\s*(['"]?)(\w+)\1\n(?:(?!\2\n).*\n)*\2\n\)"/;

/**
 * Why Claude Code is about to refuse *command* under a git option rule, or null when it won't (SW-1752). Its own
 * refusal names neither the rule nor the text, and a rule also matches an option that a message only mentions.
 * The rules do the refusing: this only explains it, so a line it can't read stays null.
 * shortcut: models how Claude Code 2.1.358 matches a line; probe it again if a refusal comes without a reason.
 */
function gitOptionDeny(command: string, root: string): string | null {
  const rules = gitOptionRules(root);
  if (!rules.length) return null;
  const message = HEREDOC_MESSAGE.exec(command)?.[0];
  if (!message && command.includes("<<")) return null;
  const commands = message ? [] : simpleCommands(command);
  const texts = commands.map(({ words }) => words.slice(programAt(words)).join(" "));
  // These make it match the whole line as well, other programs' options included. `if` and `while` don't.
  if (commands.some(({ words, scope }) => scope.parent || /^(for|\{)$/.test(words[0])))
    texts.push(command);
  for (const text of message ? [message] : texts) {
    const hit = rules.find(({ matchAt }) => matchAt(text) >= 0);
    if (!hit) continue;
    const at = hit.matchAt(text);
    const shown = text.length > 120 ? `…${text.slice(Math.max(at - 60, 0), at + 60)}…` : text;
    return (
      `The deny rule \`${hit.rule}\` refuses this: it matches the text \`${hit.flag}\` anywhere in \`${shown}\`. ` +
      "If that is only text, such as a commit message, reword it; for a search pattern, use the Grep tool. " +
      "If it belongs to another program, run that program in its own call. Git's own option stays refused."
    );
  }
  return null;
}

/** The deny reason for this PreToolUse input, or null to allow. */
export function decide(input: Record<string, any>): string | null {
  const cwd = String(input["cwd"] || process.cwd());
  const root = findRecordRoot(cwd);
  if (!root) return null;
  const tool = String(input["tool_name"] || "");
  const command = String(input["tool_input"]?.["command"] || "");
  const shell = SHELL_TOOLS.has(tool);
  if (!((shell && opensPr(command)) || MCP_CREATE_PR.test(tool))) {
    if (!shell) return null;
    // OpenCode sends no permission_mode and never gets the git option rules.
    return (
      editDeny(command, cwd) ?? (input["permission_mode"] ? gitOptionDeny(command, root) : null)
    );
  }
  const rules = prRulesPath(root);
  return (
    `Inside workspace \`${path.basename(root)}\`, PRs open only through \`werkmeister pr open\`: ` +
    "it runs the pre-PR gate and records the URL. Write the PR file in " +
    `\`${prFileDirName(root)}\`, have the person set \`status: approved\`, then run \`werkmeister pr open\`. ` +
    `Rules: \`${rules}\`.`
  );
}

/** Hook entrypoint: deny JSON on stdout, nothing on allow, always exit 0. */
export function main(): void {
  let reason: string | null = null;
  try {
    const raw = process.stdin.isTTY ? "" : fs.readFileSync(0, "utf8");
    const parsed = raw.trim() ? JSON.parse(raw) : {};
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed))
      reason = decide(parsed);
  } catch {
    // a hook must never break the tool call
    reason = null;
  }
  if (reason) {
    console.log(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: reason,
        },
      }),
    );
  }
}
