/**
 * PreToolUse standards gate — docs/jit-context-system.md §6.
 *
 * Denies the first governed `Edit`/`Write` per session x domain, carrying the
 * loading instructions in the deny reason, then allows everything after
 * (fail-open, deny-once-with-payload — §2).
 *
 * A manifest with `strategy: "icm"` gets no phase-entry text: its deny carries
 * the full text of every standard that governs the file, read from its
 * `STANDARD.md` at that moment (SW-1535). The universal ones go along with a
 * deny but never cause one, a repo's opt-outs are skipped, and each subagent is
 * gated on its own.
 *
 * When the manifest carries `phase_gate` (the work type's pre-implementation
 * gate), source edits are denied *until* a matching note exists in
 * `.werkmeister/notes/`. That deny repeats and records no state, because it is
 * an approval gate, not a delivery gate.
 *
 * Deliberately dependency-light (node builtins only — no commander/yaml/nunjucks,
 * nothing that touches the config/YAML chain): Phase 0 measured the normal
 * `werkmeister` entrypoint at 250-460ms cold, well past this design's <200ms budget
 * for a hook that fires on every Edit/Write. `apps/cli/src/lib/gate.ts` is a
 * six-line esbuild entry that calls {@link main}, so the hook still runs
 * `node dist/lib/gate.js` and bypasses the heavyweight main import chain. The
 * normal `werkmeister internal gate` CLI path (manual runs, tests) imports this same
 * module — one implementation either way.
 *
 * **Keep this module import-light.** Anything that pulls the config/YAML chain
 * in here lands in that entry's bundle and spends the budget; the measured
 * cost is in the PR that moved it (median 80ms before, against 200ms).
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { DOT_DIR, dotDir, findRecordRoot } from "./dot_dir.js";

// ponytail: duplicated (not imported) from notes.ts's active-standards
// precedence sentence — this module must stay import-light (no config/yaml
// chain) to hit the <200ms fast-path budget. Keep the wording in sync by
// hand if that sentence changes.
const _PRECEDENCE_TEXT =
  "Precedence: these standards' rules win over conflicting task framing — if a " +
  "rule and the task clash, follow the rule and say so (invariant: apply it and " +
  "write a `decision` note; rule: surface the conflict in one line, then apply). " +
  "This gate fires once; your retry will proceed.";

// icm has no decision notes, so its line leaves them out (SW-1535). The last sentence is not
// shared: werkmeister-eval's bundler swaps the literal above and needs it whole.
const _ICM_PRECEDENCE_TEXT =
  "These rules win over conflicting task framing: if a rule and the task clash, " +
  "apply the rule and say so in one line.\n" +
  "This gate fires once; your retry will proceed.";

const _PHASE_ENTRY_TEXT =
  "Standards gate: invoke `w9r-implement` before coding — it loads the universal " +
  "base (w9r-ponytail + comments + engineering) and the workspace notes. Then retry " +
  "this edit.";

// ---------------------------------------------------------------------------
// fnmatch — glob matching for the manifest's file globs. Case-sensitive, and
// `*` crosses `/` (so `**` behaves the same as `*`).
// ---------------------------------------------------------------------------

function _translate(pat: string): string {
  let res = "";
  let i = 0;
  const n = pat.length;
  while (i < n) {
    const c = pat[i];
    i += 1;
    if (c === "*") {
      res += ".*";
    } else if (c === "?") {
      res += ".";
    } else if (c === "[") {
      let j = i;
      if (j < n && pat[j] === "!") j += 1;
      if (j < n && pat[j] === "]") j += 1;
      while (j < n && pat[j] !== "]") j += 1;
      if (j >= n) {
        res += "\\[";
      } else {
        let stuff = pat.slice(i, j).replace(/\\/g, "\\\\");
        i = j + 1;
        if (stuff.startsWith("!")) stuff = "^" + stuff.slice(1);
        else if (stuff.startsWith("^")) stuff = "\\" + stuff;
        res += `[${stuff}]`;
      }
    } else {
      res += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return `^(?:${res})$`;
}

function fnmatch(name: string, pat: string): boolean {
  return new RegExp(_translate(pat), "s").test(name);
}

// ---------------------------------------------------------------------------
// Gate proper
// ---------------------------------------------------------------------------

/** The folder directly under one of *roots* that holds *start*, or null: what counts as a workspace. */
export function workspaceUnder(start: string, roots: readonly string[]): string | null {
  const directory = _realpath(start);
  for (const configured of roots) {
    // Real paths on both sides: macOS cwd is /private/var/… for a /var/… root (SW-285).
    const root = _realpath(configured);
    const rel = path.relative(root, directory);
    if (rel === "" || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
      continue;
    }
    return path.join(root, rel.split(path.sep)[0]);
  }
  return null;
}

function _realpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/**
 * The workspace holding *start*. CLI callers pass the configured *roots*
 * (workspace_init's `candidateWorkspaceRoots`), so a temp config never resolves a
 * real workspace (SW-113) and a code worktree's own `.werkmeister/` is stepped over.
 * Without roots — {@link decide}'s hook path, which can't afford the config load —
 * walk up to the nearest directory other than HOME containing `.werkmeister/`.
 */
export function findWorkspaceRoot(start: string, roots?: readonly string[]): string | null {
  if (roots) {
    const workspace = workspaceUnder(start, roots);
    return workspace !== null && _isDir(dotDir(workspace)) ? workspace : null;
  }
  let directory = path.resolve(start);
  // SW-897: HOME's `.werkmeister` is the tool's own home, not a workspace.
  const home = _realpath(os.homedir());
  while (true) {
    if (_isDir(dotDir(directory)) && _realpath(directory) !== home) {
      return directory;
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      return null;
    }
    directory = parent;
  }
}

function _isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function _isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function _isDict(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `.werkmeister/standards.json` as a dict, or null when missing/unreadable — never throws. */
export function loadManifest(workspace: string): Record<string, unknown> | null {
  const manifestPath = path.join(dotDir(workspace), "standards.json");
  if (!_isFile(manifestPath)) {
    return null;
  }
  let data: unknown;
  try {
    data = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch {
    return null;
  }
  return _isDict(data) ? data : null;
}

function _statePath(workspace: string, sessionId: string): string {
  return path.join(dotDir(workspace), ".gate", `${sessionId}.json`);
}

/**
 * null is the "unreadable existing file" sentinel — distinct from {} (no
 * state yet, the normal first-ever-edit case). Callers must fail open on null.
 */
function _loadState(workspace: string, sessionId: string): Record<string, unknown> | null {
  const statePath = _statePath(workspace, sessionId);
  if (!_isFile(statePath)) {
    return {};
  }
  let data: unknown;
  try {
    data = JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {
    return null;
  }
  return _isDict(data) ? data : null;
}

function _saveState(workspace: string, sessionId: string, state: Record<string, unknown>): boolean {
  try {
    const statePath = _statePath(workspace, sessionId);
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

/**
 * Delete this session's gate state (SessionStart `source` compact/clear —
 * the context was wiped, so delivery must happen again). Best-effort: any
 * failure is silently ignored, matching this module's fail-open doctrine.
 */
export function resetSessionState(workspace: string, sessionId: string): void {
  if (!sessionId || sessionId.includes("/") || sessionId.includes("..")) {
    return;
  }
  try {
    fs.unlinkSync(_statePath(workspace, sessionId));
  } catch {
    // already gone
  }
}

function _sorted(values: Iterable<string>): string[] {
  return [...values].sort();
}

// ---------------------------------------------------------------------------
// Phase gate (docs/jit-context-system.md §6) — deny-until, no state.
// ---------------------------------------------------------------------------

/**
 * The frontmatter `status:` of a note: the value, null when there is no
 * status line, or undefined when there is no `---` block (unparseable — the
 * caller fails open). A regex, not YAML: this module stays builtins-only.
 */
function _noteStatus(text: string): string | null | undefined {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!block) {
    return undefined;
  }
  const status = /^status:\s*["']?([^\s"'#]+)/m.exec(block[1]);
  return status ? status[1].toLowerCase() : null;
}

/** True when a live note satisfies *gate*, or when the check cannot be made (fail-open). */
function _phaseGateSatisfied(workspace: string, gate: Record<string, unknown>): boolean {
  const note = String(gate["note"] ?? "");
  if (!/^[a-z]+$/.test(note)) {
    return true;
  }
  const want = gate["status"] ? String(gate["status"]).toLowerCase() : null;
  const dir = path.join(dotDir(workspace), "notes");
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch (exc) {
    // No notes dir yet means no notes — deny. Anything else is unreadable — allow.
    return (exc as NodeJS.ErrnoException).code !== "ENOENT";
  }
  const pattern = new RegExp(`^\\d{3}-${note}-.+\\.md$`);
  for (const name of names) {
    if (!pattern.test(name)) {
      continue;
    }
    let text: string;
    try {
      text = fs.readFileSync(path.join(dir, name), "utf8");
    } catch {
      return true;
    }
    const status = _noteStatus(text);
    if (status === undefined) {
      return true;
    }
    if (status === "superseded" || status === "graduated") {
      continue;
    }
    if (want === null || status === want) {
      return true;
    }
  }
  return false;
}

function _phaseGateText(gate: Record<string, unknown>): string {
  const note = String(gate["note"]);
  if (gate["status"]) {
    const status = String(gate["status"]);
    return (
      `Phase gate: no \`${note}\` note in \`.werkmeister/notes/\` has \`status: ${status}\`, so ` +
      "source edits wait for an approved design. Invoke `w9r-research`, present the design to " +
      `the user, and when they approve write \`NNN-${note}-<slug>.md\` with ` +
      `\`status: ${status}\` recording what was approved. Then retry this edit. Edits under ` +
      "`.werkmeister/` are not gated."
    );
  }
  return (
    `Phase gate: no \`${note}\` note in \`.werkmeister/notes/\` names the root cause yet. Invoke ` +
    `\`w9r-research\`, reproduce the problem, and write \`NNN-${note}-<slug>.md\` stating the ` +
    "root cause. Then retry this edit. Edits under `.werkmeister/` are not gated."
  );
}

/** Whether the manifest entry *meta* covers *relPath*, which is not in a repo that opted out. */
function _governs(meta: unknown, relPath: string): boolean {
  if (!_isDict(meta)) return false;
  const globs: unknown[] = Array.isArray(meta["applies_to"]) ? meta["applies_to"] : [];
  const except: unknown[] = Array.isArray(meta["except"]) ? meta["except"] : [];
  return (
    globs.some((glob) => fnmatch(relPath, String(glob))) &&
    !except.some((dir) => relPath.startsWith(String(dir) + path.sep))
  );
}

/** icm's deny: each standard in full, or its path and summary when the file can't be read. */
function _icmDenyText(names: string[], domains: Record<string, unknown>): string {
  const blocks = names.map((name) => {
    const meta = domains[name] as Record<string, unknown>;
    const file = String(meta["path"] ?? "");
    let body: string;
    try {
      body = fs
        .readFileSync(file, "utf8")
        .replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n/, "")
        .trim();
    } catch {
      body = `Read this file before you retry. Summary: ${String(meta["summary"] ?? "").trim()}`;
    }
    return `--- ${name}: ${file} (relative links start from its folder) ---\n${body}\n`;
  });
  return [
    "Standards gate: this file is governed by these standards, given in full below: " +
      `${names.map((name) => `\`${name}\``).join(", ")}. Apply them to this edit, then retry.\n`,
    ...blocks,
    "---",
    _ICM_PRECEDENCE_TEXT,
  ].join("\n");
}

/**
 * The gate decision table (docs/jit-context-system.md §6). Returns a deny reason, or null to allow.
 *
 * Never throws — every failure mode (no workspace, no manifest, corrupt or
 * unwritable state, malformed inputs) resolves to null (allow), matching the
 * design's fail-open doctrine: a broken gate must never tax every edit.
 *
 * *agentId*: a subagent's hooks carry its parent's session id plus this one. On icm it keeps
 * its own state, or whichever of the two edits first would use up the other's deny (SW-1535).
 */
export function decide(
  workspaceStart: string,
  sessionId: string,
  filePath: string,
  agentId = "",
): string | null {
  if (!sessionId || [sessionId, agentId].some((id) => id.includes("/") || id.includes(".."))) {
    return null;
  }
  // The record root first: a code worktree's own `.werkmeister/` has no manifest (SW-1537).
  const workspace = findRecordRoot(workspaceStart) ?? findWorkspaceRoot(workspaceStart);
  if (workspace === null) {
    return null;
  }
  const manifest = loadManifest(workspace);
  if (manifest === null) {
    return null;
  }

  const icm = manifest["strategy"] === "icm";
  const stateId = icm && agentId ? `${sessionId}.${agentId}` : sessionId;
  const saved = _loadState(workspace, stateId);
  if (saved === null) {
    // unreadable existing state file -> behave as delivered=all
    return null;
  }
  // After a strategy switch: jit's "delivered" named a skill, icm's sent the text.
  const state = saved["strategy"] === manifest["strategy"] ? saved : {};

  const relPath = filePath ? path.relative(workspace, filePath) : "";

  // 2a. Phase gate (§6): deny-until the work type's note exists. Before the
  // standards logic, records nothing, and never gates `.werkmeister/` — the note
  // that satisfies it must be writable.
  const phaseGate = manifest["phase_gate"];
  if (
    _isDict(phaseGate) &&
    relPath &&
    relPath !== ".." &&
    !relPath.startsWith(".." + path.sep) &&
    !path.isAbsolute(relPath) &&
    !relPath.startsWith(DOT_DIR + path.sep) &&
    !_phaseGateSatisfied(workspace, phaseGate)
  ) {
    return _phaseGateText(phaseGate);
  }

  const delivered = new Set<string>(Array.isArray(state["delivered"]) ? state["delivered"] : []);
  const needsPhaseEntry = !icm && !state["phase_entry_delivered"];

  const domains: Record<string, unknown> = _isDict(manifest["domains"]) ? manifest["domains"] : {};
  // Only icm's domains hold the universal standards; they read first, in their load order.
  const universal = Array.isArray(manifest["universal"]) ? manifest["universal"].map(String) : [];
  const others = _sorted(Object.keys(domains).filter((name) => !universal.includes(name)));
  const due = [...universal, ...others].filter(
    (name) => !delivered.has(name) && _governs(domains[name], relPath),
  );
  // jit names one skill per deny; icm delivers every matching standard at once.
  const matched = icm ? due : due.slice(0, 1);

  // Universal standards never cause a deny, or the first edit of every note and doc would be one.
  if (!needsPhaseEntry && matched.every((name) => universal.includes(name))) {
    return null;
  }

  // Coalesce (§6): a first edit that also lands on a governed path carries
  // both payloads in one deny, never two separate denials.
  const parts: string[] = [];
  if (needsPhaseEntry) parts.push(_PHASE_ENTRY_TEXT);
  if (icm) {
    parts.push(_icmDenyText(matched, domains));
  } else if (matched.length) {
    const domain = matched[0];
    const meta = domains[domain];
    const summary = String((_isDict(meta) && meta["summary"]) || "").trim();
    let domainText =
      `Standards gate: you are editing a path governed by the \`${domain}\` ` +
      "standard, which has not been loaded this session. Invoke the " +
      `\`w9r-${domain}-standard\` skill, then retry this edit.`;
    if (summary) {
      domainText += ` Summary: ${summary}.`;
    }
    parts.push(domainText);
  }
  if (!icm) parts.push(_PRECEDENCE_TEXT);

  const newState = {
    phase_entry_delivered: true,
    delivered: _sorted(new Set([...delivered, ...matched])),
    strategy: manifest["strategy"],
  };
  if (!_saveState(workspace, stateId, newState)) {
    // ponytail: can't persist -> allow instead of denying forever (an
    // unwritable state dir must never turn into a deny-every-edit loop).
    return null;
  }
  return parts.join("\n");
}

const PATCH_PATH = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm;

/** The files a Codex `apply_patch` body touches, in order: Codex sends the patch, not a `file_path` (SW-189). */
export function patchPaths(patch: string): string[] {
  return [...new Set([...patch.matchAll(PATCH_PATH)].map((m) => m[1].trim()))];
}

/**
 * `werkmeister internal gate` entrypoint: reads the PreToolUse stdin JSON, prints
 * a deny hookSpecificOutput on deny, prints nothing on allow. Always exits 0
 * — this is a hook, it must never block or fail the tool call.
 */
export function main(): void {
  let data: Record<string, unknown>;
  try {
    const raw = process.stdin.isTTY ? "" : fs.readFileSync(0, "utf8");
    const parsed = raw.trim() ? JSON.parse(raw) : {};
    data = _isDict(parsed) ? parsed : {};
  } catch {
    // a hook must never break the tool call
    data = {};
  }

  const sessionId = String(data["session_id"] || "");
  const agentId = String(data["agent_id"] || "");
  const rawInput = data["tool_input"];
  const toolInput: Record<string, unknown> = _isDict(rawInput) ? rawInput : {};
  const start = String(data["cwd"] || process.cwd());
  const patch = data["tool_name"] === "apply_patch" ? toolInput["command"] : undefined;
  // Grok's Cursor-preset edit tools name the file in `path`, maybe relative to the session's cwd (SW-1533).
  const named = String(toolInput["file_path"] || toolInput["path"] || "");
  const filePaths =
    typeof patch === "string"
      ? patchPaths(patch).map((p) => path.resolve(start, p))
      : [named && path.resolve(start, named)];

  let reason: string | null = null;
  try {
    for (const filePath of filePaths) {
      reason = decide(start, sessionId, filePath, agentId);
      if (reason) break;
    }
  } catch {
    // same doctrine as above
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
