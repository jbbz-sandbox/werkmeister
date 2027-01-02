/**
 * An autonomous run goes on in one new session just before the build stage (SW-1708). The stage before it ends its
 * turn, and the Stop hook opens the build in the same tmux session, or beside the old one where there is none.
 *
 * On the host, from a folder the agent writes: it reads files as text and runs no git there.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { dotDir } from "./dot_dir.js";
import { BUILD_STAGES, currentStage, HANDOVER_PHRASE, stageDirs } from "./icm_stage.js";
import { claudeLauncher, claudeLaunchUri } from "./launcher.js";
import { stageDoneDir } from "./run_history.js";
import { tmuxSessionName, tmuxShell } from "./tmux_command.js";
import { shellQuote } from "./tool_bins.js";
import { readAutonomous, readWorkspaceField } from "./workspace_fields.js";

// How long the old session's end leaves the containers up for the new one.
const HOLD_MS = 10 * 60_000;
// A model name from the workspace, never a value that reads as a flag or holds a space.
const MODEL_NAME = /^[A-Za-z0-9][\w.:/@[\]-]*$/;

const markerPath = (root: string) => path.join(dotDir(root), "handover.json");

/** Whether *session* just handed its run on, so its end must not stop the containers under the new one. */
export function handedOverFrom(root: string, session: string | null, now = Date.now()): boolean {
  try {
    const m = JSON.parse(fs.readFileSync(markerPath(root), "utf8"));
    return m.session === session && !m.failed && now - Date.parse(m.at) < HOLD_MS;
  } catch {
    return false;
  }
}

const text = (file: string) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

/** Whether an output of stage *dir* has a line matching *status*. */
function hasStatus(root: string, dir: string, status: RegExp): boolean {
  const out = path.join(root, "stages", dir, "output");
  return fs.readdirSync(out).some((f) => f.endsWith(".md") && status.test(text(path.join(out, f))));
}

const SETTLED = /^status:\s*(decided|approved)\b/m;
const startedPath = (root: string) => path.join(dotDir(root), "build-started");
const EDIT_TOOLS = new Set(["Edit", "Write", "NotebookEdit"]);

/**
 * Notes, from a tool call, that the build is under way in this session: it read the build's contract, or edited
 * code or the build stage, after the stage before was settled. The build's `output/` stays empty for long, and a
 * turn that ends there must not restart the session.
 */
export function noteBuildStart(input: Record<string, any>, root: string): void {
  const build = currentStage(root);
  if (!build || !BUILD_STAGES.includes(build.name)) return;
  const tool = input["tool_input"] ?? {};
  const target = String(tool.file_path ?? tool.notebook_path ?? "");
  const rel = path.relative(root, path.resolve(root, target)).split(path.sep).join("/");
  // Code is under `code/`, or in a repo folder at the root (an older workspace). Notes at the root are no build.
  const top = rel.split("/")[0];
  const edited =
    EDIT_TOOLS.has(input["tool_name"]) &&
    (rel.startsWith(`stages/${build.dir}/`) ||
      top === "code" ||
      (top !== ".." && top !== "" && fs.existsSync(path.join(root, top, ".git"))));
  const inBuild =
    path.resolve(String(input["cwd"] ?? root)) === path.join(root, "stages", build.dir);
  const read = `${target} ${tool.command ?? ""}`.includes(`${build.dir}/CONTEXT.md`);
  if (!edited && !read && !inBuild) return;
  const before = stageDirs(root)[build.index - 2];
  if (!before || !hasStatus(root, before, SETTLED)) return;
  try {
    // "wx": a link left there is never written through.
    fs.writeFileSync(startedPath(root), "", { flag: "wx" });
  } catch {
    // noted already
  }
}

/**
 * The build stage's folder when the stage *before* it is written and nothing is proposed, else null. *settled*: an
 * output of that stage says it is decided or approved.
 */
function dueStage(
  root: string,
): { stage: string; before: string; settled: boolean; committed: boolean } | null {
  const stage = currentStage(root);
  if (!stage || !BUILD_STAGES.includes(stage.name) || !/^\d+_[a-z]+$/.test(stage.dir)) return null;
  const earlier = stageDirs(root).slice(0, stage.index - 1);
  const before = earlier.at(-1);
  // A workspace rendered before this has no such line, and its agent doesn't expect to be replaced.
  if (!before || !text(path.join(root, "stages", before, "CONTEXT.md")).includes(HANDOVER_PHRASE))
    return null;
  if (fs.existsSync(startedPath(root))) return null;
  if (earlier.some((dir) => hasStatus(root, dir, /^status:\s*proposed\b/m))) return null;
  // A turn can end mid-stage with notes committed, so output alone doesn't say the stage is done.
  return {
    stage: stage.dir,
    before,
    settled: hasStatus(root, before, SETTLED),
    committed: fs.existsSync(path.join(stageDoneDir(root), before)),
  };
}

/** What holds a due handover up: a name for it, why, and what to do about it. */
function holdUp(due: NonNullable<ReturnType<typeof dueStage>>, background: boolean) {
  const { before, settled, committed } = due;
  if (!settled)
    return {
      what: "status",
      why: `no output in stages/${before} has a line starting \`status: decided\` or \`status: approved\``,
      fix: "add the line, commit and end your turn",
    };
  if (!committed)
    return {
      what: "commit",
      why: `stages/${before}/output isn't committed`,
      fix: "commit each file by name and end your turn",
    };
  if (background)
    return {
      what: "background",
      why: "a background task is still running",
      fix: "stop it, or wait for it if you need its result, then end your turn",
    };
  return null;
}

// Claude Code's own, as `claude --help` lists them.
const PERMISSION_MODES = new Set([
  "acceptEdits",
  "auto",
  "bypassPermissions",
  "manual",
  "dontAsk",
  "plan",
]);

/** *mode* as the new session takes it, or null. "default" is named too, or a wider `defaultMode` in the settings would apply. */
function modeFlag(mode: unknown): string | null {
  const flag = mode === "default" ? "manual" : mode;
  return typeof flag === "string" && PERMISSION_MODES.has(flag) ? flag : null;
}

/** Whether *what* was not yet asked for with *stage*'s outputs as they are now. */
function firstAsk(root: string, stage: string, what: string): boolean {
  const out = path.join(root, "stages", stage, "output");
  const now = createHash("sha256").update(`${what}\0`);
  // Only the files a status line is read from: a rewritten log is no new version.
  for (const f of fs
    .readdirSync(out)
    .filter((n) => n.endsWith(".md"))
    .sort())
    now.update(`${f}\0${text(path.join(out, f))}\0`);
  const file = path.join(dotDir(root), "handover-asked");
  const hash = now.digest("hex");
  if (text(file) === hash) return false;
  // Removed first, and "wx": a link left there is never written through.
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, hash, { flag: "wx" });
  return true;
}

const run = (bin: string, args: string[]) =>
  execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10_000 });

/** Opens a new session on *stage*. "replaced": it took this one's pane. "beside": this one stays open. */
function open(root: string, stage: string, mode: unknown): "replaced" | "beside" {
  const name = path.basename(root);
  const session = tmuxSessionName(name);
  const model = String(readWorkspaceField(root, "model") ?? "").trim();
  const prompt = `Continue this workspace's run: read AGENTS.md, then stages/${stage}/CONTEXT.md, and start that stage.`;
  const flag = modeFlag(mode);
  const script = [
    `cd ${shellQuote(root)} && claude`,
    ...(MODEL_NAME.test(model) ? ["--model", shellQuote(model)] : []),
    ...(flag ? ["--permission-mode", shellQuote(flag)] : []),
    shellQuote(prompt),
  ].join(" ");
  const pane = process.env.TMUX_PANE;
  if (
    process.env.TMUX &&
    pane &&
    run("tmux", ["display-message", "-p", "-t", pane, "#S"]).trim() === session
  ) {
    run("tmux", ["respawn-pane", "-k", "-t", pane, ...tmuxShell(script)]);
    return "replaced";
  }
  if (process.platform !== "darwin")
    run("tmux", ["new-session", "-d", "-s", session, ...tmuxShell(script)]);
  else if (claudeLauncher() === "vscode")
    run("open", [claudeLaunchUri({ workspace: name, sessionId: null, prompt })]);
  else {
    const quoted = script.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    run("osascript", ["-e", `tell application "Terminal" to do script "${quoted}"`]);
  }
  return "beside";
}

/**
 * The Stop hook's part: hands the run on when it is due, once per workspace. *mark* records on the old session that
 * it no longer holds the run. Returns what the hook prints; a failed open blocks the stop, so a run never stalls.
 */
export function buildHandover(
  input: Record<string, any>,
  root: string,
  mark: (on: boolean) => void,
): object | null {
  if (input["hook_event_name"] !== "Stop" || input["agent_id"]) return null;
  const harness = String(readWorkspaceField(root, "harness") ?? "").trim();
  if (process.env.WERKMEISTER_HOOK_HARNESS || (harness && harness !== "claude")) return null;
  if (!readAutonomous(root)) return null;
  const due = dueStage(root);
  if (!due) return null;
  const { stage, before } = due;
  const held = holdUp(due, input["background_tasks"]?.length > 0);
  if (held) {
    const { what, why, fix } = held;
    // Once per version of the output: a turn that ends mid-stage on purpose ends again. Not `stop_hook_active`,
    // which another hook's block sets too.
    return fs.existsSync(markerPath(root)) || !firstAsk(root, before, what)
      ? null
      : {
          decision: "block",
          reason: `werkmeister: ${why}, so stages/${stage} isn't opened in a new session. If stages/${before} is finished, ${fix}; if not, carry on.`,
        };
  }
  const marker = { session: input["session_id"], stage, at: new Date().toISOString() };
  // Written before the swap, which kills this hook; "wx" so that only one stop opens a session.
  try {
    fs.writeFileSync(markerPath(root), JSON.stringify(marker), { flag: "wx" });
  } catch {
    return null;
  }
  try {
    if (process.env.CLAUDE_CODE_ENTRYPOINT?.startsWith("sdk"))
      throw new Error("a headless run has no terminal to open one in");
    mark(true);
    const mode = input["permission_mode"];
    if (open(root, stage, mode) === "replaced") return null;
    const flag = modeFlag(mode);
    let where = ` Watch it with: tmux attach -t ${shellQuote(`=${tmuxSessionName(path.basename(root))}`)}`;
    if (process.platform === "darwin")
      where =
        claudeLauncher() === "vscode" && flag
          ? ` VS Code doesn't carry the permission mode (${flag}) over: set it there.`
          : "";
    return {
      systemMessage: `werkmeister: the run goes on in a new session, at stages/${stage}. This one is done.${where}`,
    };
  } catch (e) {
    const why = String((e as { stderr?: string }).stderr || (e as Error).message).trim();
    mark(false);
    fs.writeFileSync(markerPath(root), JSON.stringify({ ...marker, failed: why }));
    return {
      decision: "block",
      reason: `werkmeister could not open a new session (${why}): start stages/${stage} here.`,
    };
  }
}
