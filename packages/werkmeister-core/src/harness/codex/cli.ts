/**
 * The local `codex` CLI (SW-384): locating it, and asking it one question through
 * `codex exec`, answered as structured output (`--output-schema`, read back from
 * `-o`), never scraped from stdout.
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { isFixture } from "../../config.js";
import { WorkspaceError } from "../../errors.js";
import {
  childEnv,
  fixtureCodexBin,
  isExecutable,
  isFile,
  shellQuote,
  stripAnsi,
} from "../../tool_bins.js";
import { checkedAnswer, extractJson, extractResult, schemaPrompt } from "../answer.js";

/** $CODEX_BIN → the usual install locations → bare `codex` (resolved against `childEnv`'s PATH). */
export async function resolveCodexBin(): Promise<string> {
  if (isFixture()) return fixtureCodexBin();
  const candidates = [
    process.env.CODEX_BIN,
    path.join(os.homedir(), ".local", "bin", "codex"),
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex",
  ].filter((p): p is string => Boolean(p));
  for (const c of candidates) {
    if (await isExecutable(c)) return c;
  }
  return "codex";
}

// Codex sends the schema in strict mode: every object needs `additionalProperties: false`
// and fixed properties, so a free-form JSON answer travels as a string in `result`.
const RESULT_SCHEMA = {
  type: "object",
  properties: { result: { type: "string" } },
  required: ["result"],
  additionalProperties: false,
};

type AskOpts = { tools?: boolean };

const disable = (...features: string[]) => features.flatMap((f) => ["--disable", f]);

/**
 * Keeps a login in auth.json but leaves out the user's tools and the web. The features are on by
 * default, and ignoring config.toml also drops a user's own `false`; `apps` are those connected
 * to their ChatGPT account. Codex refuses to start on a name it doesn't know.
 */
const READS_FILES = [
  "--ignore-user-config",
  "--ignore-rules",
  ...disable("apps", "plugins", "remote_plugin"),
  ...disable("browser_use", "browser_use_external", "in_app_browser", "computer_use"),
  "-c",
  "web_search=disabled",
  // A scanned repo's AGENTS.md and skills would reach the model as instructions.
  "-c",
  "project_doc_max_bytes=0",
  "-c",
  "skills.include_instructions=false",
];

/**
 * For a turn that holds an issue's or a PR's text, which other people write. SECURITY: also no
 * shell and no opening of images, since a read-only shell can still read the user's secrets.
 */
export const ISOLATED = [...READS_FILES, ...disable("shell_tool", "view_image")];

/**
 * What Codex must be able to read to run a command on Linux, which starts Codex again: the program *bin*
 * resolves to, or the `@openai` folder around an npm install's script. Null when there is none.
 * shortcut: in another layout (pnpm's global store) Codex reads nothing on Linux and `--assist` keeps
 * the scan's guesses; find the native program there when someone runs it that way.
 */
async function codexProgram(bin: string): Promise<string | null> {
  const files = bin.includes(path.sep)
    ? [bin]
    : (childEnv().PATH ?? "").split(path.delimiter).map((dir) => path.join(dir, bin));
  for (const file of files) {
    // A folder named codex passes the X check too, and would become readable whole.
    if (!(await isFile(file)) || !(await isExecutable(file))) continue;
    const program = await fs.realpath(file);
    return program.endsWith(path.join("@openai", "codex", "bin", "codex.js"))
      ? path.resolve(program, "../../..")
      : program;
  }
  return null;
}

/**
 * SECURITY: the shell and view_image read only the repo (`-C`) and system files, write nothing, reach no
 * network and see no variable that could hold a token. Never beside `-s`, which cancels the profile silently.
 */
function repoOnly(program: string | null): string[] {
  const access = {
    ":minimal": "read",
    ":workspace_roots": "read",
    // In `:minimal` on macOS, and anyone's files can be there.
    "/private/tmp": "deny",
    ...(program ? { [program]: "read" } : {}),
  };
  const entries = Object.entries(access).map(
    ([k, v]) => `${JSON.stringify(k)}=${JSON.stringify(v)}`,
  );
  return [
    "-c",
    'default_permissions="werkmeister"',
    "-c",
    `permissions.werkmeister.filesystem={${entries.join(",")}}`,
    "-c",
    "shell_environment_policy.inherit=core",
  ];
}

/**
 * One `codex exec` of *prompt* on the user's own `codex` and login, from $HOME so a project's
 * files can't leak in, capped at 120 s like the Claude side. Always read-only: ISOLATED, or
 * limited to *cwd* when it `readsFiles`.
 */
async function runExec(
  prompt: string,
  { cwd = os.homedir(), readsFiles = false, timeoutMs = 120_000 } = {},
): Promise<string> {
  const bin = await resolveCodexBin();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "werkmeister-codex-ask-"));
  const schema = path.join(tmp, "schema.json");
  const out = path.join(tmp, "out.json");
  try {
    await fs.writeFile(schema, JSON.stringify(RESULT_SCHEMA));
    // Promisified here, not at load: a test mocking node:child_process without execFile must still import this (SW-876).
    const run = promisify(execFile)(
      bin,
      [
        "exec",
        "--skip-git-repo-check",
        "--ephemeral",
        ...(readsFiles
          ? [...READS_FILES, ...repoOnly(await codexProgram(bin))]
          : [...ISOLATED, "-s", "read-only"]),
        "-C",
        cwd,
        "--output-schema",
        schema,
        "-o",
        out,
        "-",
      ],
      { env: childEnv(), timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
    );
    // On stdin: Linux refuses one argument over 128 KiB. A CLI that quits early breaks the pipe; its exit says why.
    run.child.stdin?.on("error", () => {});
    run.child.stdin?.end(prompt);
    await run;
    let parsed: { result?: unknown };
    try {
      parsed = JSON.parse(await fs.readFile(out, "utf-8"));
    } catch {
      throw new WorkspaceError("Codex returned no text.");
    }
    return String(parsed.result ?? "");
  } catch (e) {
    if (e instanceof WorkspaceError) throw e;
    const err = e as { code?: string | number; killed?: boolean; signal?: string; stderr?: string };
    if (err.code === "ENOENT")
      throw new WorkspaceError(
        "Could not find the `codex` CLI. Install it with: npm install -g @openai/codex, or set CODEX_BIN to its path.",
      );
    if (err.killed || err.signal === "SIGTERM")
      throw new WorkspaceError(`The \`codex\` CLI timed out after ${timeoutMs / 1000}s.`);
    const detail = stripAnsi(String(err.stderr ?? ""))
      .trim()
      .split("\n")
      .slice(-2)
      .join(" ");
    throw new WorkspaceError(`codex exec failed${detail ? `: ${detail}` : ""}`);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

/**
 * The answer, or a WorkspaceError naming a missing CLI, a timeout, the exit or no text.
 * `tools` is accepted for the interface and ignored: nothing passes it, and a prompt can hold issue text.
 */
export async function askCodexStrict(prompt: string, _opts: AskOpts = {}): Promise<string> {
  // The prompts ask for <result> tags; a model that writes them into the field loses nothing.
  const out = extractResult(await runExec(prompt));
  if (!out) throw new WorkspaceError("Codex returned no text.");
  return out;
}

/** `askRepo` on Codex: its strict output schema refuses a free-form one, so the prompt carries it. */
export async function askCodexRepo(
  repoRoot: string,
  prompt: string,
  schema: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const out = await runExec(schemaPrompt(prompt, schema), {
    cwd: repoRoot,
    readsFiles: true,
    timeoutMs: 600_000,
  });
  return checkedAnswer(out, schema, "Codex");
}

export function askCodex(prompt: string, opts: AskOpts = {}): Promise<string | null> {
  return askCodexStrict(prompt, opts).catch(() => null);
}

/** The JSON object Codex returned in `result`; null when there is none. */
export async function askCodexJson(
  prompt: string,
  _opts: AskOpts = {},
): Promise<Record<string, unknown> | null> {
  try {
    const json = extractJson(await runExec(prompt));
    const value = json ? JSON.parse(json) : null;
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** The Terminal command line that starts a PR-reconcile session in *dir*. */
export function codexReconcileCommand(dir: string, ctxFile: string, prompt: string): string {
  // SECURITY: the context holds third-party PR text, so ISOLATED, and read-only on top.
  // Piped in: a PR's diff can pass the 128 KiB that Linux allows one argument.
  return (
    `cd ${shellQuote(dir)} && { cat ${shellQuote(ctxFile)}; printf '\\n\\n%s' ${shellQuote(prompt)}; } | ` +
    `codex exec --skip-git-repo-check ${ISOLATED.join(" ")} -s read-only -`
  );
}
