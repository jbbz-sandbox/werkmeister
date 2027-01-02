/**
 * Generated workspace hooks — docs/jit-context-system.md §5.6, §6.
 *
 * Emits two managed hooks into each workspace's `.claude/settings.json` (`.codex/hooks.json` on
 * `harness: codex`, SW-189: gate matcher `apply_patch`, PermissionRequest for Notification;
 * `.cursor/hooks.json` with `version: 1` on `harness: cursor`, SW-1533):
 *
 * - SessionStart: every new context window (startup / resume / clear /
 *   post-compaction) runs `werkmeister notes context`, which injects the latest
 *   handoff + open decision notes as session context. One matcher-less hook
 *   covers both involuntary boundaries — fresh sessions AND the window rebirth
 *   after compaction (SessionStart's `compact` source). On icm it injects nothing
 *   and only resets the gate after compact/clear (`writeIcmHooks`, SW-1535).
 * - PreToolUse (matcher `Edit|Write`): every governed edit runs `werkmeister
 *   hooks gate`, which denies the first Edit/Write per session x domain once,
 *   carrying the loading instructions (jit) or the standard itself (icm) in the
 *   deny reason.
 * - PreToolUse (matcher `Bash|mcp__.*create_pull_request`): `werkmeister hooks
 *   pr-guard` denies opening a PR any way but `werkmeister pr open`
 *   (docs/workspace-lifecycle.md), shell edits of code (edit_guard.ts), and a `docker run` with the
 *   Docker socket (docker_guard.ts), and explains a git option rule's refusal, for every strategy.
 * - SessionEnd: `werkmeister internal session-end` stops the workspace's feature when the
 *   session ends and no other is open there (#231). Only while `auto_stop` is
 *   on (`writeAutoStopHook`, every strategy); turning it off removes the entry.
 * - SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Notification, Stop,
 *   SessionEnd: `werkmeister internal agent-state` records working / needs-you / done in
 *   `.werkmeister/agent-state.json` for the pane and dashboard (SW-46), and each
 *   session's busy / idle for idle-stop and the resume nudge (SW-182). Every
 *   strategy (`writeAgentStateHooks`); the event name arrives on stdin.
 *   While `paused.json` exists the same hook blocks every tool call and prompt
 *   (SW-70), so existing workspaces get the pause gate with no settings rewrite.
 *
 * - `permissions.allow`: the workspace's test commands and read-only git, for
 *   every strategy (`writeWorkspacePermissions`), so a headless session can run
 *   the stage's test step without an approval prompt. An `autonomous` workspace
 *   also gets `autonomousRules` — what a run needs to reach `werkmeister pr open`,
 *   scoped to its own feature — and `AUTONOMOUS_DENY` in `permissions.deny`.
 * - `model`: the workspace's `model` input (`writeWorkspaceModel`), so a session
 *   opened in the folder starts on it.
 *
 * Unlike the other projections, settings.json may legitimately hold user
 * entries (JSON carries no do-not-hand-edit comment), so this generator merges:
 * it owns exactly the hook entries whose command contains each marker below,
 * and the allow/deny rules and model recorded in `.werkmeister/claude-permissions.json`,
 * replacing stale versions and preserving everything else.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import {
  candidateServiceNames,
  changedStartFields,
  containerTestCommand,
  hostAccess,
  serviceTestCommand,
  withComposeMounts,
  wrappedTestCommand,
} from "../../archetypes.js";
import {
  type ArchetypeRegistry,
  dotDir,
  getReposRoot,
  loadArchetypes,
  loadReposConfig,
  loadServices,
  type ReposConfig,
  type ServicesConfig,
} from "../../config.js";
import { readEnvFile } from "../../env_file.js";
import { frozenInstalls } from "../../fragment_detect/workspace.js";
import { load as loadGlobalConfig } from "../../global_config.js";
import { issueIdOf, projectFor } from "../../issue_tracker.js";
import { workspaceServices } from "../../registry_sync.js";
import { info } from "../../reporter.js";
import { repoDirs } from "../../standards.js";
import { tempHomeWrapper } from "../../temp_home.js";
import {
  readAutonomous,
  readAutoStop,
  readGrants,
  readModel,
  readWorkspaceField,
} from "../../workspace_fields.js";
import { repoRel } from "../../workspace_layout.js";
import {
  AUTONOMOUS_DENY,
  CLI_NAMES,
  cli,
  GIT_OPTION_DENY,
  pluginTool,
} from "../autonomous_deny.js";
import { CODEX_HOOKS_FILE, CODEX_LAUNCH, writeCodexConfig } from "../codex/index.js";
import { CURSOR_HOOKS_FILE, writeCursorMcp, writeCursorWorktrees } from "../cursor/index.js";
import { parseHarnessId } from "../types.js";

export { AUTONOMOUS_DENY };

// Markers doubling as the payload: entries containing them are werkmeister-managed.
const _HOOK_MARKER = "werkmeister notes context";
const _GATE_MARKER = "werkmeister internal gate";
const _PR_GUARD_MARKER = "werkmeister internal pr-guard";
const _AUTO_STOP_MARKER = "werkmeister internal session-end";
const _AGENT_STATE_MARKER = "werkmeister internal agent-state";

// The same hooks as written before SW-186's renames, so the next write replaces them.
const _PRE_SW186_MARKERS: Record<string, string> = {
  [_GATE_MARKER]: "werkmeister hooks gate",
  [_PR_GUARD_MARKER]: "werkmeister hooks pr-guard",
  [_AUTO_STOP_MARKER]: "werkmeister stop --if-idle",
  [_AGENT_STATE_MARKER]: "werkmeister hooks agent-state",
};

// Projections lag whenever the standards tree moves on after a workspace was
// inited, and nothing else re-runs the writer — so the session that would read a
// stale skill is the one that repairs it. `check` first because it is read-only:
// a current workspace pays 0.4s and no rewritten files, and only a drifted one
// takes the `sync` branch. Both are silenced — SessionStart stdout is injected
// into the context window, and only `notes context` has earned that space.
const _SKILLS_SELF_HEAL =
  "werkmeister skills check >/dev/null 2>&1 || werkmeister skills sync >/dev/null 2>&1";

// `werkmeister` resolves via PATH; if this machine doesn't expose it (or the
// workspace is driven by a harness with a stripped env), the hook must no-op
// silently rather than surface a warning on every session start / edit.
// `_HOOK_MARKER` must survive any rewording of SessionStart's command: it is how
// `_isManaged` recognises the entry to replace, so losing it leaves every
// existing workspace with two SessionStart hooks instead of one updated one.
export const SESSION_START_COMMAND = `command -v werkmeister >/dev/null 2>&1 && { ${_SKILLS_SELF_HEAL}; ${_HOOK_MARKER}; } || true`;
// No self-heal on icm: its `skills sync` would overwrite hand-edited stage contracts (SW-1535).
export const ICM_SESSION_START_COMMAND = `command -v werkmeister >/dev/null 2>&1 && ${_HOOK_MARKER} || true`;
export const PRE_TOOL_USE_GATE_COMMAND = `command -v werkmeister >/dev/null 2>&1 && ${_GATE_MARKER} || true`;
export const PR_GUARD_COMMAND = `command -v werkmeister >/dev/null 2>&1 && ${_PR_GUARD_MARKER} || true`;
export const SESSION_END_COMMAND = `command -v werkmeister >/dev/null 2>&1 && ${_AUTO_STOP_MARKER} >/dev/null 2>&1 || true`;
export const AGENT_STATE_COMMAND = `command -v werkmeister >/dev/null 2>&1 && ${_AGENT_STATE_MARKER} || true`;
// The pause gate needs the harness and agent_state cannot import harness/layout (cycle via jira), so the command says it.
export const CODEX_AGENT_STATE_COMMAND = `command -v werkmeister >/dev/null 2>&1 && WERKMEISTER_HOOK_HARNESS=codex ${_AGENT_STATE_MARKER} || true`;

/** The events agent_state.ts needs: working / needs-you / done, and session start and end. */
export const AGENT_STATE_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "Notification",
  "Stop",
  "SessionEnd",
  // SW-487: permission prompts beside Notification, subagents apart from their parent, failed turns.
  "PermissionRequest",
  "PermissionDenied",
  "PostToolUseFailure",
  "SubagentStart",
  "SubagentStop",
  "StopFailure",
] as const;

/** The agent-state events on Codex: no Notification (its approval prompts arrive as PermissionRequest) and none of SW-487's. */
export const CODEX_AGENT_STATE_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PermissionRequest",
  "Stop",
  "SessionEnd",
] as const;

/**
 * The agent-state events on Cursor / Grok Build (SW-1533): the ones `grok inspect` 1.0.116 loaded
 * from `.cursor/hooks.json`, plus StopCancelled (an interrupt) and StopFailure (both docs only).
 * No PermissionRequest: Grok loads nothing for it.
 */
export const CURSOR_AGENT_STATE_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "Notification",
  "Stop",
  "StopCancelled",
  "StopFailure",
  "SessionEnd",
] as const;
// SessionEnd hooks get a 1.5s budget unless one sets `timeout`, and the CLI's own
// start-up can take most of that. The stop itself runs detached, so this only
// bounds the idle check.
const _SESSION_END_TIMEOUT_S = 10;
// Codex caps SessionEnd hooks at 3 s.
const _CODEX_SESSION_END_TIMEOUT_S = 3;

// Not harnessLayoutFor: layout.ts imports the claude adapter, which loads this module (SW-411).
const isCodex = (workspaceRoot: string) =>
  parseHarnessId(readWorkspaceField(workspaceRoot, "harness")) === "codex";
const isCursor = (workspaceRoot: string) =>
  parseHarnessId(readWorkspaceField(workspaceRoot, "harness")) === "cursor";

/** One matcher group under `hooks.<event>` in `.claude/settings.json`. */
export type HookEntry = {
  matcher?: string;
  hooks: { type: "command"; command: string; timeout?: number }[];
};

/** The managed SessionStart matcher-group (matcher-less: all sources). */
export function buildSessionStartEntry(command = SESSION_START_COMMAND): HookEntry {
  return { hooks: [{ type: "command", command }] };
}

/** The managed PreToolUse matcher-group (Edit/Write only). */
export function buildPreToolUseGateEntry(codex = false): HookEntry {
  return {
    // Codex edits files only through apply_patch.
    matcher: codex ? "apply_patch" : "Edit|Write",
    hooks: [{ type: "command", command: PRE_TOOL_USE_GATE_COMMAND }],
  };
}

/** The managed PR-guard matcher-group: shell `gh pr create` and the GitHub MCP's create tool. */
export function buildPrGuardEntry(): HookEntry {
  return {
    matcher: "Bash|mcp__.*create_pull_request",
    hooks: [{ type: "command", command: PR_GUARD_COMMAND }],
  };
}

/** The managed SessionEnd matcher-group (matcher-less: every exit reason; the command filters). */
export function buildSessionEndEntry(codex = false): HookEntry {
  const timeout = codex ? _CODEX_SESSION_END_TIMEOUT_S : _SESSION_END_TIMEOUT_S;
  return { hooks: [{ type: "command", command: SESSION_END_COMMAND, timeout }] };
}

/** The managed agent-state matcher-group, the same for every event in {@link AGENT_STATE_EVENTS}. */
export function buildAgentStateEntry(codex = false): HookEntry {
  return {
    hooks: [{ type: "command", command: codex ? CODEX_AGENT_STATE_COMMAND : AGENT_STATE_COMMAND }],
  };
}

// A pre-SW-106 entry ran `sandbox …`: recognising it lets the next write replace it, not add a twin. // name-check: ignore
const isManagedCommand = (command: string, marker: string) =>
  [marker, _PRE_SW186_MARKERS[marker]].some(
    (m) =>
      m !== undefined &&
      (command.includes(m) || command.includes(m.replace(/^werkmeister /, "sandbox "))), // name-check: ignore
  );

function _isManaged(entry: unknown, marker: string = _HOOK_MARKER): boolean {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    return false;
  }
  const inner = (entry as Record<string, unknown>)["hooks"];
  if (!Array.isArray(inner)) {
    return false;
  }
  return inner.some(
    (hook) =>
      typeof hook === "object" &&
      hook !== null &&
      !Array.isArray(hook) &&
      isManagedCommand(String((hook as Record<string, unknown>)["command"] ?? ""), marker),
  );
}

/**
 * Replace *event*'s managed entry (by *marker*) in *hooks*, preserving
 * everything else. Returns false (no-op) on a structurally-unexpected existing
 * value for *event* — a human put something there.
 */
function _mergeEvent(
  hooks: Record<string, unknown>,
  event: string,
  managedEntry: HookEntry,
  marker: string,
): boolean {
  const existing = event in hooks ? hooks[event] : [];
  if (!Array.isArray(existing)) {
    return false;
  }
  const kept = existing.filter((entry) => !_isManaged(entry, marker));
  kept.push(managedEntry);
  hooks[event] = kept;
  return true;
}

type Managed = [event: string, entry: HookEntry, marker: string];

function _isDict(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function _settingsPath(workspaceRoot: string): string {
  if (isCodex(workspaceRoot)) return path.join(workspaceRoot, CODEX_HOOKS_FILE);
  if (isCursor(workspaceRoot)) return path.join(workspaceRoot, CURSOR_HOOKS_FILE);
  return path.join(workspaceRoot, ".claude", "settings.json");
}

/** The settings object (`{}` when absent), or null when a human left something we must not rewrite. */
function _readSettings(settingsPath: string): Record<string, unknown> | null {
  if (!fs.existsSync(settingsPath)) return {};
  try {
    const existing = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    return _isDict(existing) ? existing : null;
  } catch {
    return null;
  }
}

/** Write *settings*, or remove the file (and `.claude/` if that empties it) once nothing is left. */
function _saveSettings(settingsPath: string, settings: Record<string, unknown>): void {
  if (Object.keys(settings).length) {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
    return;
  }
  fs.rmSync(settingsPath, { force: true });
  try {
    fs.rmdirSync(path.dirname(settingsPath));
  } catch {
    // .claude/ holds something else — keep it
  }
}

/**
 * Merge *managed* entries into `.claude/settings.json`.
 *
 * Preserves user-added settings keys, other hook events, and non-managed
 * entries within each managed event; replaces any stale werkmeister-managed entry.
 * Unparseable existing JSON, structurally-unexpected `hooks` or per-event
 * shapes, and non-dict entries within an event are left untouched (returning
 * the path) rather than clobbered — a human put something there.
 */
function _writeManaged(workspaceRoot: string, managed: Managed[]): string {
  const settingsPath = _settingsPath(workspaceRoot);
  const settings = _readSettings(settingsPath);
  if (settings === null) {
    return settingsPath;
  }

  if (!("hooks" in settings)) {
    settings["hooks"] = {};
  }
  const hooks = settings["hooks"] as Record<string, unknown> | null;
  if (typeof hooks !== "object" || hooks === null || Array.isArray(hooks)) {
    return settingsPath;
  }
  for (const [event, entry, marker] of managed) {
    if (!_mergeEvent(hooks, event, entry, marker)) {
      return settingsPath;
    }
  }
  // Grok runs a .cursor/hooks.json only when Cursor would accept it, and Cursor wants a positive integer version (docs only).
  const version = settings["version"];
  if (isCursor(workspaceRoot) && !(Number.isInteger(version) && (version as number) > 0))
    settings["version"] = 1;

  _saveSettings(settingsPath, settings);
  return settingsPath;
}

/** icm's hooks: jit's, with a SessionStart that only resets the gate. The shared markers make either set replace the other. */
export function writeIcmHooks(workspaceRoot: string): string {
  return writeWorkspaceHooks(workspaceRoot, ICM_SESSION_START_COMMAND);
}

/** The JIT hooks (SessionStart + standards gate) plus the PR guard. */
export function writeWorkspaceHooks(
  workspaceRoot: string,
  sessionStart = SESSION_START_COMMAND,
): string {
  return _writeManaged(workspaceRoot, [
    ["SessionStart", buildSessionStartEntry(sessionStart), _HOOK_MARKER],
    ["PreToolUse", buildPreToolUseGateEntry(isCodex(workspaceRoot)), _GATE_MARKER],
    ["PreToolUse", buildPrGuardEntry(), _PR_GUARD_MARKER],
  ]);
}

/** The agent-state hook on each of its events. */
export function writeAgentStateHooks(workspaceRoot: string): string {
  const codex = isCodex(workspaceRoot);
  const events = codex
    ? CODEX_AGENT_STATE_EVENTS
    : isCursor(workspaceRoot)
      ? CURSOR_AGENT_STATE_EVENTS
      : AGENT_STATE_EVENTS;
  return _writeManaged(
    workspaceRoot,
    events.map((event) => [event, buildAgentStateEntry(codex), _AGENT_STATE_MARKER]),
  );
}

/** The PR guard alone, for `migrate`; both strategies' sets already hold it. */
export function writePrGuardHook(workspaceRoot: string): string {
  return _writeManaged(workspaceRoot, [["PreToolUse", buildPrGuardEntry(), _PR_GUARD_MARKER]]);
}

/** The SessionEnd auto-stop entry while *on*; otherwise remove it, keeping hand-added ones. */
export function writeAutoStopHook(workspaceRoot: string, on: boolean): string {
  if (on) {
    return _writeManaged(workspaceRoot, [
      ["SessionEnd", buildSessionEndEntry(isCodex(workspaceRoot)), _AUTO_STOP_MARKER],
    ]);
  }
  _removeManaged(workspaceRoot, [["SessionEnd", _AUTO_STOP_MARKER]]);
  return _settingsPath(workspaceRoot);
}

function _removeManaged(
  workspaceRoot: string,
  managed: ReadonlyArray<readonly [event: string, marker: string]>,
): string[] {
  const settingsPath = _settingsPath(workspaceRoot);
  let settings: Record<string, unknown>;
  try {
    settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  } catch {
    return [];
  }
  const hooks = settings?.["hooks"] as Record<string, unknown> | null | undefined;
  if (typeof hooks !== "object" || hooks === null || Array.isArray(hooks)) {
    return [];
  }
  const removed: string[] = [];
  for (const [event, marker] of managed) {
    const entries = hooks[event];
    if (!Array.isArray(entries)) continue;
    const kept = entries.filter((entry) => !_isManaged(entry, marker));
    for (const entry of entries) {
      if (!kept.includes(entry))
        removed.push(
          ...entry["hooks"].map((h: HookEntry["hooks"][number]) => String(h["command"])),
        );
    }
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  if (!removed.length) {
    return [];
  }
  if (!Object.keys(hooks).length) delete settings["hooks"];
  _saveSettings(settingsPath, settings);
  return removed;
}

// ---------------------------------------------------------------------------
// permissions.allow — every strategy
// ---------------------------------------------------------------------------

export const READ_ONLY_GIT_RULES = [
  "Bash(git diff:*)",
  "Bash(git status:*)",
  "Bash(git ls-files:*)",
];

// `claude -p --permission-mode acceptEdits` (claude-send) refuses any Bash call
// without a rule and nobody is there to approve it (#175). These cover the run
// from stage 01 to `werkmeister pr open` and stop at its own workspace: no
// `werkmeister:*`, `docker:*`, `npm:*`, `gh:*` or whole MCP server, which reached
// the shared proxy, other features and the linked CLI. The PR guard is a
// PreToolUse deny, so `gh pr create` stays blocked.
const WHOLE_FEATURE_STARTS = ["up", "restart", "feature up", "feature restart"];
// SW-1215: a stop runs no `command:` and keeps the slot, so host mounts don't drop it. Like `feature up`, it
// frees capacity, so a waiting workspace may start (lifecycle.ts grantWaiters). Exact, since
// `stop infra` or another feature's name reaches shared infra or another workspace.
const FEATURE_STOPS = ["stop", "feature stop"];

// SW-626: the git a run needs, not `git:*`, which ran commands through `rebase -x`, `bisect run`,
// `submodule foreach`, `difftool -x` and `-C <other workspace>`. Push is `werkmeister pr open`'s.
const GIT_PREFIXES = [
  "status",
  "diff",
  "log",
  "show",
  "add",
  // SW-893: not `commit:*`, whose `-F <file>` reads any host file into a message `pr open` pushes. git refuses
  // `-F`/`--file`/`-c`/`-C` beside `-m`, and `-F` beside `--fixup`; `--squash` takes `-F`.
  "commit -m",
  "commit -qm",
  "commit -q -m",
  "commit --amend -m",
  "commit --fixup",
  "restore",
  "branch",
  "rev-parse",
  "ls-files",
  "merge-base",
  "rev-list",
  "switch",
  "checkout",
  "symbolic-ref",
  "worktree list",
];
// Exact: rebase's pr-rules.md rule 3 catch-up (any other rebase takes `-x <cmd>`); fetch takes any URL, path
// or `--upl=<cmd>`; `remote -v add|set-url` dispatches the subcommand after `-v`. No grep: the Grep tool covers it.
const GIT_EXACT = [
  "rebase origin/main",
  // SW-1379: as `pr rebase` prints it; the flag keeps a person's rebase.updateRefs off other workspaces' branches.
  "rebase --no-update-refs origin/main",
  "rebase --continue",
  "rebase --abort",
  // SW-893: exact, since `--amend --no-edit -F <file>` takes the file's text as the message.
  "commit --amend --no-edit",
  // SW-1379: a resolved commit mid-rebase, with the replayed commit's own message and author.
  "commit -C REBASE_HEAD",
  "fetch",
  "fetch origin",
  "fetch origin main",
  "remote -v",
  "remote get-url origin",
];
/** The git rules, bare or with `-C <dir>` for one of *dirs* (the workspace's own repos). */
export const gitRules = (dirs: string[] = []) =>
  ["", ...dirs.map((d) => `-C ${d} `)].flatMap((c) => [
    ...GIT_PREFIXES.map((s) => `Bash(git ${c}${s}:*)`),
    ...GIT_EXACT.map((s) => `Bash(git ${c}${s})`),
  ]);
const isCommit = (rule: string) => /^Bash\(git (-C \S+ )?commit /.test(rule);
// SW-912: every mode commits each stage's work; with no rule the classifier refused it mid-stage.
export const COMMIT_RULES = gitRules().filter(isCommit);
// SW-1379: with the commit rules, the steps `pr rebase` prints after a conflict.
const isRebaseStep = (rule: string) =>
  /^Bash\(git -C \S+ (add:\*|rebase --(no-update-refs origin\/main|continue|abort))\)$/.test(rule);

export const AUTONOMOUS_RULES = [
  ...gitRules(),
  // `werkmeister pr open` does the push and the PR; gh is read-only here.
  ...["pr view", "pr checks", "pr diff", "pr list", "issue view", "run view", "run list"].map(
    (cmd) => `Bash(gh ${cmd}:*)`,
  ),
  // No-arg forms act on the cwd's FEATURE; `autonomousRules` adds the named ones.
  // Each pre-SW-186 spelling keeps its rule until the CLI drops it, beside its new one.
  ...WHOLE_FEATURE_STARTS.flatMap(cli),
  ...FEATURE_STOPS.flatMap(cli),
  ...[
    "status",
    "feature status",
    "infra status",
    // SW-625: no `pr watch`: `--install` writes a host launchd job, and a wake resumes every workspace.
    "pr gate",
    "pr open",
    "pr status",
    "pr new",
    "pr adopt",
    "issue view",
    "skills",
    // SW-1516: no bare `standards`: `edit` and `pr` write the machine's standards repo and open a PR on it.
    "standards check",
    "standards match",
    "notes context",
  ].flatMap((cmd) => cli(`${cmd}:*`)),
  // SW-1085: exact: a ref would move any ticket, and --attach rewrites the issue_id the --relates rule keys on.
  ...cli("issue start"),
  // SW-625: exact; `--feature <other>` repoints .env at another workspace's containers, `--repos`/`--force`/`--autonomous` reshape it.
  ...["init-workspace", "workspace init"].flatMap((cmd) =>
    ["", " --refresh-issue", " --prune-context", " --labels focus"].flatMap((flag) =>
      cli(`${cmd}${flag}`),
    ),
  ),
  "Bash(docker ps:*)",
  // Local build and test; no `npm install` or `pnpm add`, so a new dependency waits for a person.
  // SW-521: no `node`, `npx`, `pnpm exec` or `python3`, which run any file with the real HOME;
  // tests go through the registered wrapped and container forms (buildAllowRules).
  // SW-560: no generic `run`, `test` or `turbo` either, which run any script the agent adds;
  // buildAllowRules allows each registered test only in its container or through with-temp-home (SW-627).
  // A fresh worktree's lockfile install comes from its repo (SW-649, workspaceAllowRules).
  // SW-560: no `find` (`-exec`), `sed` (`-i`, `w`), `mkdir`, `ls` or the readers (`cat`, `grep`, `head`, …), which
  // write or read any path, ~/.ssh and other workspaces' .env included; Glob, Grep, Read and Write ask outside.
  // A plugin's pane tests; never `claude plugin:*`, which would also allow install/uninstall.
  "Bash(claude plugin validate:*)",
  "Bash(claude plugin test:*)",
  // Read-only tools; the rest take any workspace's name.
  ...[
    "issue",
    "issue-statuses",
    "status",
    "workspace-prs",
    "kube-context",
    "k8s-forwards-status",
  ].flatMap(pluginTool),
];

/**
 * AUTONOMOUS_RULES plus the `werkmeister` and `docker` commands that name this feature or its containers.
 * *repoServices*: the workspace's repos' other services (on-demand ones), which only `feature up --service` starts.
 * *hostMounted*: services whose start runs their `command:` with host mounts; none of their starts is pre-approved.
 */
export function autonomousRules(
  feature: string,
  services: string[],
  repoServices: string[] = [],
  hostMounted: string[] = [],
): string[] {
  // SW-854: a start or restart runs the service's `command:`, often a package script the agent can edit.
  const startable = (svc: string) => !hostMounted.includes(svc);
  const wholeFeature = services.every(startable);
  const base = wholeFeature
    ? AUTONOMOUS_RULES
    : AUTONOMOUS_RULES.filter((r) => !WHOLE_FEATURE_STARTS.flatMap(cli).includes(r));
  if (!feature) return base;
  return [
    ...base,
    // Exact: `werkmeister feature restart <f> infra` and `docker restart <f>-a <other>` stay out.
    ...(wholeFeature ? WHOLE_FEATURE_STARTS.flatMap((cmd) => cli(`${cmd} ${feature}`)) : []),
    ...FEATURE_STOPS.flatMap((cmd) => cli(`${cmd} ${feature}`)),
    // SW-132: one of its own services, the way the PR gate starts them. SW-843: exact, since a
    // trailing `<other>` or `-w <path>` would start another workspace's container.
    ...[...services, ...repoServices]
      .filter(startable)
      .flatMap((svc) =>
        [`feature up --service ${svc}`, `feature up ${feature} --service ${svc}`].flatMap(cli),
      ),
    // SW-855: exact too. No `feature test` even exact: it runs the workspace's own `playwright.config.*`,
    // which the agent can write, with the real HOME; its `-w <other> --scaffold` writes another workspace.
    ...["logs", "services", "feature logs", "feature services"].flatMap((cmd) =>
      cli(`${cmd} ${feature}`),
    ),
    ...services.flatMap((svc) =>
      ["logs", "feature logs"].flatMap((cmd) => cli(`${cmd} ${feature} ${svc}`)),
    ),
    // SW-560: no `docker exec <f>-<svc>:*`: some containers mount the docker socket, and any one that
    // mounts the workspace reaches the werkmeister daemon with its token (SW-855); its exact registered test still runs.
    ...services.map((svc) => `Bash(docker logs ${feature}-${svc}:*)`),
    ...services.filter(startable).map((svc) => `Bash(docker restart ${feature}-${svc})`),
  ];
}

// Permission strings can't carry a marker the way hook commands do, so the rules
// werkmeister inserted are listed here; anything else in `allow`/`deny` is the person's.
const permissionsRecord = (workspaceRoot: string) =>
  path.join(dotDir(workspaceRoot), "claude-permissions.json");

/**
 * Allow rules for each local service's registered test command, then read-only
 * git and the commit rules (SW-912). Each command gets the container form the
 * agent is told to run (only in a container without host access, SW-845), plus the command
 * through *tempHome* (the
 * form werkmeister-context.md states; never the wrapper alone, which runs anything).
 * A service with no command gets none. Each of *builtClis* (SW-172) also gets
 * the wrapped form: the temp HOME is what makes running it safe to pre-approve.
 * The wrapped form carries the repo's lint from *reposConfig*, as werkmeister-context.md prints it (SW-660).
 * `validate:` never gets a rule: it is prose, never executed (docs/registry-fragments.md).
 */
export function buildAllowRules(
  feature: string,
  services: string[],
  servicesConfig: ServicesConfig,
  archetypes: ArchetypeRegistry,
  tempHome = "",
  builtClis: string[] = [],
  // Services whose tests run on the host only (no container): wrapped rules, no container form.
  hostServices: string[] = [],
  reposConfig: ReposConfig = {},
  // Where a repo's worktree is found, for the wrapped form's --cwd.
  workspaceRoot = "",
): string[] {
  const rules: string[] = [];
  for (const svc of [...services, ...hostServices]) {
    const cmd = serviceTestCommand(svc, servicesConfig[svc], archetypes);
    if (!cmd) continue;
    // SW-845: a container holding the docker socket or the real werkmeister home asks each run.
    // SW-627: the container line only; a bare segment would run the same test on the host with the real HOME.
    if (services.includes(svc) && !hostAccess(servicesConfig[svc]))
      rules.push(`Bash(${containerTestCommand(feature, svc, cmd)})`);
    if (!tempHome) continue;
    const repo = servicesConfig[svc]?.["repo"];
    const lint = reposConfig[String(repo ?? "")]?.lint;
    const wrapped = wrappedTestCommand(
      tempHome,
      cmd,
      lint,
      repo ? String(repo) : undefined,
      workspaceRoot,
    );
    // Exact for an `sh -c` line: a prefix would let `; <anything>` ride after the quote. Past any --cwd (SW-652).
    const shC = wrapped
      .slice(tempHome.length)
      .replace(/^ --cwd \S+/, "")
      .startsWith(" sh -c '");
    rules.push(shC ? `Bash(${wrapped})` : `Bash(${wrapped}:*)`);
  }
  if (tempHome) for (const cli of builtClis) rules.push(`Bash(${tempHome} ${cli}:*)`);
  // SW-292: its sibling runs only the workspace's own built CLI, in a fixture, so it is safe whole;
  // its --exec-runs form, which runs the registry's rows on the host, asks first (workspaceAskRules).
  if (tempHome && builtClis.length)
    rules.push(`Bash(${path.join(path.dirname(tempHome), "with-fixture-workspace")}:*)`);
  // Never `Bash(${tempHome}:*)` nor its `node --test` form: both run any file (SW-510, workspaceAskRules).
  // SW-367: each wrapped form again with the wrapper's --no-wait flag first.
  const wrapped = `Bash(${tempHome} `;
  if (tempHome)
    rules.push(
      ...rules
        .filter((r) => r.startsWith(wrapped))
        .map((r) => `${wrapped}--no-wait ${r.slice(wrapped.length)}`),
    );
  return [...new Set([...rules, ...READ_ONLY_GIT_RULES, ...COMMIT_RULES])];
}

/**
 * The allow rules this workspace should have, from its `.env`, the registry and
 * its `autonomous` input; a `pr watch` wake passes `autonomous: true` (SW-313).
 */
export function workspaceAllowRules(
  workspaceRoot: string,
  autonomous = readAutonomous(workspaceRoot),
): string[] {
  let env: Record<string, string> = {};
  try {
    env = readEnvFile(path.join(workspaceRoot, ".env"));
  } catch {
    /* an unreadable .env adds no feature rules */
  }
  const feature = env["FEATURE"] ?? "";
  const services = (env["SERVICES"] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const wrapper = tempHomeWrapper(workspaceRoot);
  const builtClis = builtCliWrappers(workspaceRoot);
  // SW-398: the context file lists every service of the workspace's repos, so their test commands are allowed too.
  const repoNames = repoDirs(workspaceRoot).map((d) => path.basename(d));
  let hostServices: string[] = [];
  let reposConfig: ReposConfig = {};
  try {
    // loadReposConfig warns when the machine has no registry; a workspace without repos never needs it.
    if (repoNames.length || services.length) {
      reposConfig = loadReposConfig();
      hostServices = candidateServiceNames(repoNames, reposConfig);
    }
  } catch {
    // No machine registry (services.yaml): only the selected services get rules.
  }
  const extra = hostServices.filter((s) => !services.includes(s));
  const any = services.length > 0 || extra.length > 0;
  const loaded = any ? loadServices() : {};
  const branch = any ? workspaceServices(loaded, workspaceRoot) : {};
  const registry = any ? withComposeMounts(loaded, workspaceRoot, branch) : {};
  const rules = buildAllowRules(
    any ? feature : "",
    services,
    registry,
    any ? loadArchetypes() : {},
    wrapper,
    builtClis,
    extra,
    reposConfig,
    workspaceRoot,
  );
  rules.push(...readGrants(workspaceRoot).flatMap(cli));
  // SW-626: `-C` only into the workspace's own repos, by absolute path or by name from the workspace root.
  const repoGit = gitRules(
    repoDirs(workspaceRoot).flatMap((d) => [d, repoRel(workspaceRoot, path.basename(d))]),
  ).filter((r) => r.startsWith("Bash(git -C "));
  if (!autonomous) return [...rules, ...repoGit.filter((r) => isCommit(r) || isRebaseStep(r))];
  // Exact: `--prefix`, `--dir`/`-C` reach another workspace, `--script-shell` runs any file.
  // Read from the main checkout, not the worktree: an agent-written `yarn.lock` + `.yarnrc.yml`
  // `yarnPath` would otherwise grant itself an install that runs its own file.
  const reposRoot = getReposRoot();
  const installs = repoNames.flatMap((name) =>
    frozenInstalls((f) => fs.existsSync(path.join(reposRoot, name, f))).map((c) => `Bash(${c})`),
  );
  // `unattended_start` comes from the machine registry (synced from main), never the branch's fragment, and
  // holds only while the branch runs the same container: its fragment's `command:`/`image:` win in compose (SW-337).
  const unchanged = (svc: string) => !changedStartFields(loaded, branch, svc).length;
  const hostMounted = Object.keys(registry).filter(
    (svc) =>
      hostAccess(registry[svc], workspaceRoot) &&
      !(registry[svc]?.["unattended_start"] && unchanged(svc)),
  );
  // SW-815: a follow-up the run finds, linked to this workspace's issue; `create` is Jira-only.
  const issueId = String(readWorkspaceField(workspaceRoot, "issue_id") ?? "").trim();
  // SW-1460, SW-1480: only when workspace.yml is autonomous: a `pr watch` wake passes `autonomous` for a
  // person's workspace too, where the refusal checks nothing. With no issue, the one project it accepts.
  const guarded = readAutonomous(workspaceRoot);
  // "No issue" as the refusal reads it (issueIdOf), so a pre-rename `jira_id` workspace gets no rule it refuses.
  const field = (k: string) => readWorkspaceField(workspaceRoot, k);
  const anyIssue = issueIdOf({
    issue_id: field("issue_id"),
    jira_id: field("jira_id"),
    github_issue: field("github_issue"),
  });
  const own = anyIssue || !guarded ? null : projectFor({ project: String(field("project") ?? "") });
  const ownKey = own?.scope.project?.toUpperCase() ?? "";
  // A bare key only: a `*` or space in it would widen the prefix.
  const followUp = !guarded
    ? []
    : /^[A-Z][A-Z0-9_]*-\d+$/.test(issueId)
      ? cli(`issue create --relates ${issueId}:*`)
      : /^[A-Z][A-Z0-9_]*$/.test(ownKey)
        ? cli(`issue create --project ${ownKey}:*`)
        : [];
  return [
    ...new Set([
      ...rules,
      ...autonomousRules(feature, services, extra, hostMounted),
      ...repoGit,
      ...installs,
      ...followUp,
    ]),
  ];
}

function builtCliWrappers(workspaceRoot: string): string[] {
  return repoDirs(workspaceRoot)
    .map((d) => path.join(d, "apps", "cli", "werkmeister"))
    .filter((f) => fs.existsSync(f));
}

/**
 * SW-473: `--exec-runs` runs the registry's rows on the host, so its forms of the pre-approved fixture
 * wrapper and built CLI ask first. The CLI takes it only as the first fixture option, so a prefix catches it.
 * SW-510: `node --test <file>` through the temp-HOME wrapper runs any file, one the agent just wrote too.
 * SW-842, SW-828: the node --test asks only with config.yaml `workspace_ask_rules: true`, since they
 * prompted on every core test run even in auto mode; the --exec-runs ones always stay.
 * SW-555: `internal branch-cli` runs the branch's build on the host, so it asks too.
 */
export function workspaceAskRules(workspaceRoot: string): string[] {
  const tempHome = tempHomeWrapper(workspaceRoot);
  // Only the boolean turns them on: a typo or string leaves them off. Every settings writer and migrate read them here.
  const nodeTest =
    loadGlobalConfig()["workspace_ask_rules"] === true
      ? [
          `Bash(${tempHome} env WERKMEISTER_ROOT=* node --test*)`,
          `Bash(${tempHome} --no-wait env WERKMEISTER_ROOT=* node --test*)`,
          // SW-720: the probe form werkmeister-context.md names; with no ask, auto mode's classifier decides it (SW-828).
          `Bash(${tempHome} node --test*)`,
          `Bash(${tempHome} --no-wait node --test*)`,
          // The same form in the service's container, where a host without node_modules runs it.
          `Bash(docker exec * ${tempHome} node --test*)`,
          `Bash(docker exec * ${tempHome} --no-wait node --test*)`,
        ]
      : [];
  const builtClis = builtCliWrappers(workspaceRoot);
  if (!builtClis.length) return nodeTest;
  const fixture = path.join(path.dirname(tempHome), "with-fixture-workspace");
  return [
    `Bash(${fixture} --exec-runs:*)`,
    `Bash(${fixture} --no-wait --exec-runs:*)`,
    // SW-828: the container form the werkmeister repo's validation text names. Glob, not `:*`: a `*` before `:*` is literal (SW-807).
    `Bash(docker exec * ${fixture} --exec-runs*)`,
    `Bash(docker exec * ${fixture} --no-wait --exec-runs*)`,
    ...builtClis.flatMap((cli) => [
      `Bash(${tempHome} ${cli} internal fixture --exec-runs:*)`,
      `Bash(${tempHome} --no-wait ${cli} internal fixture --exec-runs:*)`,
    ]),
    "Bash(werkmeister internal branch-cli:*)",
    "Bash(w9r internal branch-cli:*)",
    ...nodeTest,
  ];
}

/** The deny rules this workspace should have: AUTONOMOUS_DENY while `autonomous` is on, else the ones its git rules need. */
export function workspaceDenyRules(
  workspaceRoot: string,
  autonomous = readAutonomous(workspaceRoot),
): string[] {
  if (!autonomous) return [...GIT_OPTION_DENY];
  // SW-1207: a logged-in claude is the person's to run; the flag is only ever first, so one spelling per path.
  // shortcut: prefix rules, so `./.werkmeister/bin/…`, `sh <wrapper> …` and `docker exec … <wrapper> …` still pass, as does a
  // bare `claude` from the agent's own logged-in shell; a PreToolUse hook would close them if a run ever leans on this.
  const loggedIn = [tempHomeWrapper(workspaceRoot), ".werkmeister/bin/with-temp-home"].map(
    (w) => `Bash(${w} --claude-token*)`,
  );
  return [...AUTONOMOUS_DENY, ...loggedIn];
}

interface PermissionsRecord {
  allow: string[];
  deny: string[];
  ask: string[];
  model: string | null;
}

const _strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((r): r is string => typeof r === "string") : [];

function _readRecord(recordPath: string): PermissionsRecord {
  try {
    const data = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    if (!_isDict(data)) return { allow: [], deny: [], ask: [], model: null };
    return {
      allow: _strings(data.allow),
      deny: _strings(data.deny),
      ask: _strings(data.ask),
      model: typeof data.model === "string" ? data.model : null,
    };
  } catch {
    return { allow: [], deny: [], ask: [], model: null };
  }
}

/** Write *record* if it changed, dropping empty keys; remove the file once all are empty. */
function _writeRecord(recordPath: string, record: PermissionsRecord): void {
  const body = {
    ...(record.allow.length ? { allow: record.allow } : {}),
    ...(record.deny.length ? { deny: record.deny } : {}),
    ...(record.ask.length ? { ask: record.ask } : {}),
    ...(record.model ? { model: record.model } : {}),
  };
  const previous = _readRecord(recordPath);
  if (JSON.stringify(record) === JSON.stringify(previous)) return;
  if (Object.keys(body).length) {
    fs.mkdirSync(path.dirname(recordPath), { recursive: true });
    fs.writeFileSync(recordPath, `${JSON.stringify(body, null, 2)}\n`);
  } else {
    fs.rmSync(recordPath, { force: true });
  }
}

/**
 * Merge *allow* and *deny* into `.claude/settings.json` `permissions`.
 *
 * Adds what is missing, drops rules werkmeister added earlier that are no longer
 * wanted, and never touches a rule it didn't add — one the person already had
 * is not recorded, so it survives removal. Unparseable JSON or an unexpected
 * `permissions` / `allow` / `deny` shape is left untouched, record included.
 */
export function writeWorkspacePermissions(
  workspaceRoot: string,
  allow: string[],
  deny: string[] = [],
  ask: string[] = [],
): string {
  const settingsPath = _settingsPath(workspaceRoot);
  const settings = _readSettings(settingsPath);
  if (settings === null) return settingsPath;
  const permissions = settings["permissions"] ?? {};
  if (!_isDict(permissions)) return settingsPath;
  const lists = { allow, deny, ask };
  const keys = ["allow", "deny", "ask"] as const;
  if (keys.some((k) => !Array.isArray(permissions[k] ?? []))) return settingsPath;

  const recordPath = permissionsRecord(workspaceRoot);
  const stored = _readRecord(recordPath);
  const record = { ...stored };
  let changed = false;
  for (const key of keys) {
    const have = (permissions[key] as unknown[] | undefined) ?? [];
    const recorded = new Set(stored[key]);
    const wanted = [...new Set(lists[key])];
    const kept = have.filter(
      (rule) => !(typeof rule === "string" && recorded.has(rule) && !wanted.includes(rule)),
    );
    const added = wanted.filter((rule) => !kept.includes(rule));
    record[key] = wanted.filter((rule) => recorded.has(rule) || added.includes(rule));
    if (kept.length === have.length && !added.length) continue;
    changed = true;
    const next = [...kept, ...added];
    if (next.length) permissions[key] = next;
    else delete permissions[key];
  }

  if (changed) {
    if (Object.keys(permissions).length) settings["permissions"] = permissions;
    else delete settings["permissions"];
    _saveSettings(settingsPath, settings);
  }
  _writeRecord(recordPath, record);
  return settingsPath;
}

/** Remove every allow, deny and ask rule werkmeister added, keeping the person's. */
export function removeWorkspacePermissions(workspaceRoot: string): string {
  return writeWorkspacePermissions(workspaceRoot, [], [], []);
}

/**
 * Set `.claude/settings.json` `model` to *model*, or remove it when null.
 *
 * Only a model werkmeister recorded writing is replaced or removed: one the person
 * set (any value that differs from the record) is left as is and not recorded.
 * Unparseable JSON is left untouched, record included.
 */
export function writeWorkspaceModel(workspaceRoot: string, model: string | null): string {
  const settingsPath = _settingsPath(workspaceRoot);
  const settings = _readSettings(settingsPath);
  if (settings === null) return settingsPath;
  const recordPath = permissionsRecord(workspaceRoot);
  const stored = _readRecord(recordPath);
  const current = settings.model;

  if (current !== undefined && current !== stored.model) {
    _writeRecord(recordPath, { ...stored, model: null });
    return settingsPath;
  }
  if (current !== (model ?? undefined)) {
    if (model) settings.model = model;
    else delete settings.model;
    _saveSettings(settingsPath, settings);
  }
  _writeRecord(recordPath, { ...stored, model });
  return settingsPath;
}

/** The workspace's allow and deny rules, model, auto-stop and agent-state hooks, from its `.env`, registry and workspace.yml. */
export function writeWorkspaceSettings(workspaceRoot: string): void {
  if (isCodex(workspaceRoot) || isCursor(workspaceRoot)) {
    // permissions and model are Claude settings; Codex and Cursor get their MCP server instead.
    writeAutoStopHook(workspaceRoot, readAutoStop(workspaceRoot));
    writeAgentStateHooks(workspaceRoot);
    if (isCodex(workspaceRoot)) {
      writeCodexConfig(workspaceRoot);
      info(
        `codex: trust this folder in Codex, approve its hooks with /hooks, and start it as \`${CODEX_LAUNCH}\` (docs/harnesses.md § Codex)`,
      );
    } else {
      writeCursorMcp(workspaceRoot);
      writeCursorWorktrees(workspaceRoot);
      info(
        "cursor: run `grok --trust` once in this folder so Grok loads AGENTS.md, the skills and the hooks, and once in each code worktree you start it in (docs/harnesses.md § Cursor)",
      );
    }
    return;
  }
  writeWorkspacePermissions(
    workspaceRoot,
    workspaceAllowRules(workspaceRoot),
    workspaceDenyRules(workspaceRoot),
    workspaceAskRules(workspaceRoot),
  );
  writeWorkspaceModel(workspaceRoot, readModel(workspaceRoot));
  writeAutoStopHook(workspaceRoot, readAutoStop(workspaceRoot));
  writeAgentStateHooks(workspaceRoot);
}
