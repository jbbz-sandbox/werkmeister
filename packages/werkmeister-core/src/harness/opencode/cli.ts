/** Asking the local `opencode` CLI one question through `opencode run`, answered as its JSON event lines (SW-1539). */
import { execFile } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";
import { WorkspaceError } from "../../errors.js";
import { childEnv, stripAnsi } from "../../tool_bins.js";
import { checkedAnswer, extractJson, extractResult, schemaPrompt } from "../answer.js";
import { resolveOpencodeBin } from "./session.js";

type AskOpts = { tools?: boolean };

interface RunEvent {
  type?: string;
  part?: { messageID?: string; text?: string };
  error?: { message?: string };
}

const NO_TOOLS = { "*": "deny" };
const READ_ONLY = { ...NO_TOOLS, read: "allow", glob: "allow", grep: "allow" };

function parseEvents(stdout: string): RunEvent[] {
  return stdout.split("\n").flatMap((line) => {
    try {
      const event: unknown = JSON.parse(line);
      return event && typeof event === "object" ? [event as RunEvent] : [];
    } catch {
      return [];
    }
  });
}

/** The last message's text: an earlier message only says what the model is about to read. */
function lastText(events: RunEvent[]): string {
  const texts = events.filter((e) => e.type === "text");
  const last = texts.at(-1)?.part?.messageID;
  return texts
    .filter((e) => e.part?.messageID === last)
    .map((e) => e.part?.text ?? "")
    .join("");
}

/**
 * One `opencode run` of *prompt* on the user's own `opencode` (their model and login), leaving no
 * session in their list. *permission* beats the user's and the repo's own rules.
 */
async function runQuestion(
  prompt: string,
  opts: { cwd: string; permission: Record<string, string>; timeoutMs: number },
): Promise<string> {
  try {
    const run = promisify(execFile)(
      await resolveOpencodeBin(),
      ["run", "--standalone", "--archived", "--format", "json"],
      {
        cwd: opts.cwd,
        env: {
          ...childEnv(),
          OPENCODE_CONFIG_CONTENT: JSON.stringify({
            permission: opts.permission,
            // The built-in plugin that starts the MCP servers in the person's config.
            plugins: ["-opencode.config.mcp"],
          }),
          // Without it OpenCode runs the plugins the repo ships in .opencode/plugins.
          OPENCODE_DISABLE_PROJECT_CONFIG: "1",
          // Without it, no usable model means the prompt goes to OpenCode's own hosted models.
          OPENCODE_DISABLE_FREE_MODELS: "1",
        },
        timeout: opts.timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
      },
    );
    // On stdin: Linux refuses one argument over 128 KiB. A CLI that quits early breaks the pipe; its exit says why.
    run.child.stdin?.on("error", () => {});
    run.child.stdin?.end(prompt);
    const out = lastText(parseEvents((await run).stdout));
    if (!out.trim()) throw new WorkspaceError("OpenCode returned no text.");
    return out;
  } catch (e) {
    if (e instanceof WorkspaceError) throw e;
    const err = e as {
      code?: string | number;
      killed?: boolean;
      signal?: string;
      stdout?: string;
      stderr?: string;
    };
    if (err.code === "ENOENT")
      throw new WorkspaceError(
        "Could not find the `opencode` CLI. Install OpenCode 2.x (docs/harnesses.md § OpenCode), or set OPENCODE_BIN to its path.",
      );
    if (err.killed || err.signal === "SIGTERM")
      throw new WorkspaceError(`The \`opencode\` CLI timed out after ${opts.timeoutMs / 1000}s.`);
    // A failed turn says why in an error event on stdout, and nothing on stderr.
    const detail =
      parseEvents(err.stdout ?? "")
        .filter((ev) => ev.type === "error")
        .at(-1)?.error?.message ??
      stripAnsi(err.stderr ?? "")
        .trim()
        .split("\n")
        .slice(-2)
        .join(" ");
    throw new WorkspaceError(`opencode run failed${detail ? `: ${detail}` : ""}`);
  }
}

const ask = (prompt: string): Promise<string> =>
  runQuestion(prompt, { cwd: os.homedir(), permission: NO_TOOLS, timeoutMs: 120_000 });

/** The answer, or a WorkspaceError saying why there is none. `tools` is accepted and ignored, as on Codex. */
export async function askOpencodeStrict(prompt: string, _opts: AskOpts = {}): Promise<string> {
  const out = extractResult(await ask(prompt));
  if (!out) throw new WorkspaceError("OpenCode returned no text.");
  return out;
}

export function askOpencode(prompt: string, opts: AskOpts = {}): Promise<string | null> {
  return askOpencodeStrict(prompt, opts).catch(() => null);
}

/** The JSON object in OpenCode's answer; null when there is none. */
export async function askOpencodeJson(
  prompt: string,
  _opts: AskOpts = {},
): Promise<Record<string, unknown> | null> {
  try {
    const json = extractJson(await ask(prompt));
    return json ? JSON.parse(json) : null;
  } catch {
    return null;
  }
}

/** `askRepo` on OpenCode: it has no schema option, so the prompt carries the schema. */
export async function askOpencodeRepo(
  repoRoot: string,
  prompt: string,
  schema: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const out = await runQuestion(schemaPrompt(prompt, schema), {
    cwd: repoRoot,
    permission: READ_ONLY,
    timeoutMs: 600_000,
  });
  return checkedAnswer(out, schema, "OpenCode");
}
