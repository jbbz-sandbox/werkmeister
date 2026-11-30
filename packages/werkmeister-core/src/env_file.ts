/**
 * The one reader of a workspace `.env` (SW-221), and the quoting `workspace init` writes it with.
 * A leaf (node:fs only), so the hook fast path and harness rules can read it without the
 * lifecycle → strategies → jit → hooks_gen cycle; workspace_prompts.ts re-exports the quoting.
 */
import * as fs from "node:fs";

/**
 * A `.env` value compose reads back unchanged (SW-207). Bare when it can be, so a value
 * with nothing to escape reads the same with or without {@link unquoteEnvValue}.
 */
export function quoteEnvValue(value: string): string {
  // Unquoted, compose parses ' and " as syntax, $ as interpolation and ` #` as a comment.
  return /['"$#\\]/.test(value) ? `"${value.replace(/[\\"$]/g, "\\$&")}"` : value;
}

/**
 * Inverse of `quoteEnvValue`; a bare value comes back as it is. A hand-written `'…'` value is
 * literal, as compose reads it: the quotes go and nothing inside is unescaped.
 */
export function unquoteEnvValue(value: string): string {
  if (value.length < 2) return value;
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
  return value.startsWith('"') && value.endsWith('"')
    ? value.slice(1, -1).replace(/\\([\\"$])/g, "$1")
    : value;
}

/**
 * `KEY=value` lines of `.env` text, values trimmed and unquoted. Blank lines, `#` lines and
 * lines without `=` are skipped; a repeated key takes its last value, as compose reads it.
 */
export function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const eq = line.indexOf("=");
    if (!line || line.startsWith("#") || eq <= 0) continue;
    env[line.slice(0, eq).trim()] = unquoteEnvValue(line.slice(eq + 1).trim());
  }
  return env;
}

/** {@link parseEnv} of *file*; `{}` when it is missing or not a regular file. Other read errors throw. */
export function readEnvFile(file: string): Record<string, string> {
  let text: string;
  try {
    if (!fs.statSync(file).isFile()) return {};
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }
  return parseEnv(text);
}
