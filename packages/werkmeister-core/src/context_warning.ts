/**
 * The mid-stage "context is filling up" warning (SW-1780), from the PostToolUse hook: once per session, to the
 * agent and the person, when the session passes 60% of its window.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { readBaseline } from "./context_report.js";
import { dotDir } from "./dot_dir.js";
import { stageDirs } from "./icm_stage.js";
import { readAutonomous } from "./workspace_fields.js";

const LIMIT = 0.6;
// No window is small enough for 60% of it to be under this, so a short session never starts `claude`.
const ASK_WINDOW_ABOVE = 100_000;
const WINDOW_TIMEOUT_MS = 20_000;
// A model name from the transcript, never a value that reads as a flag or holds a space.
const MODEL_NAME = /^[A-Za-z0-9][\w.:/@[\]-]*$/;

/** The model and context size of the newest response in the transcript's *tail*. */
function lastUsage(tail: string): { model: string; tokens: number } | null {
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const e = JSON.parse(lines[i]);
      const u = e.message?.usage;
      // The model goes to `claude --model`.
      if (e.type !== "assistant" || e.isSidechain || !u || !MODEL_NAME.test(e.message.model ?? ""))
        continue;
      return {
        model: e.message.model,
        tokens:
          (u.input_tokens ?? 0) +
          (u.cache_read_input_tokens ?? 0) +
          (u.cache_creation_input_tokens ?? 0),
      };
    } catch {
      // the cut-off first line, or a blank
    }
  }
  return null;
}

/**
 * Writes *state* for the host into a folder the agent can change: a link at *file* is replaced, never followed,
 * and nothing is written through a linked folder. False when the folder is one, or when *claim* finds the file.
 * shortcut: a folder swapped for a link between the check and the write still redirects it; keep the state outside
 * the workspace if that window is ever used.
 */
function save(root: string, file: string, state: object, claim = false): boolean {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  if (fs.realpathSync(dir) !== path.join(fs.realpathSync(root), path.relative(root, dir)))
    return false;
  if (claim)
    try {
      // "wx" refuses a link as well as a file.
      fs.writeFileSync(file, JSON.stringify(state), { flag: "wx" });
      return true;
    } catch {
      return false;
    }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.rmSync(tmp, { force: true });
  fs.writeFileSync(tmp, JSON.stringify(state), { flag: "wx" });
  fs.renameSync(tmp, file);
  return true;
}

/** The hook's output when *session* has just passed the limit, else null. */
export async function contextWarning(
  root: string,
  session: string,
  transcriptTail: string,
): Promise<object | null> {
  const file = path.join(dotDir(root), "context-warned", `${session}.json`);
  let state: { window: number | null; warned?: true } | null = null;
  // The folder is the agent's to write: a link there must not redirect this host write.
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) return null;
  try {
    state = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    // not read yet
  }
  if (state && (state.warned || !state.window)) return null;
  const usage = lastUsage(transcriptTail);
  if (!usage) return null;
  let window = state?.window;
  if (!window) {
    if (usage.tokens < ASK_WINDOW_ABOVE) return null;
    // `claude` runs only in the folder the session started in: the hook's cwd may hold settings the session never loaded.
    const started = process.env.CLAUDE_PROJECT_DIR;
    if (!started) return null;
    // Claimed before the read: a failed, killed or parallel read is never repeated.
    if (!save(root, file, { window: null }, true)) return null;
    window = (await readBaseline(started, usage.model, WINDOW_TIMEOUT_MS)).window;
    if (!window || !save(root, file, { window })) return null;
  }
  if (usage.tokens < LIMIT * window || !save(root, file, { window, warned: true })) return null;
  const full = `${Math.round((100 * usage.tokens) / window)}% of its ${Math.round(window / 1000)}K context window`;
  const advice = readAutonomous(root)
    ? "Don't stop: commit your work, send heavy reading to subagents, and carry on."
    : stageDirs(root).length
      ? "At the next good point, commit the record and offer the person to go on in a new session, which picks the run up from the stage files."
      : "At the next good point, write down where you got to and what is left, then offer the person to go on in a new session.";
  return {
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext: `werkmeister: this session is at ${full}. ${advice}`,
    },
    systemMessage: `werkmeister: this session is at ${full}.`,
  };
}
