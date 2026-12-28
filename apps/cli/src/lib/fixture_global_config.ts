/** `--config`'s `overrides.standards_dir` (SW-1629): the organization folder a fixture runs against. */

import * as fs from "node:fs";
import * as path from "node:path";

import { flagBases, inside, resolveFlag } from "./fixture_paths.js";

/**
 * *opts* with the folder its config names as `overrides.standards_dir` to copy in, found where a file flag's path is
 * (*base* as `run` takes it). A `{{placeholder}}` path, in the fixture, and any other shape are fixturePreset's to check.
 */
export function withStandards<T extends { config?: Record<string, unknown> | undefined }>(
  opts: T,
  base: string | string[] | null = flagBases(),
): T & { standards?: { dir: string; keep: (file: string) => boolean } } {
  const over = opts.config?.["overrides"] as Record<string, unknown> | null | undefined;
  const given = over?.["standards_dir"];
  if (typeof given !== "string" || given.includes("{{")) return opts;
  const { file: dir, base: root, refusal } = resolveFlag(base === null ? [] : [base].flat(), given);
  const what = "--config overrides.standards_dir";
  if (refusal.matches)
    throw new Error(
      `${what}: that path is in more than one place (${refusal.matches.join(", ")}): pass the absolute path of one`,
    );
  if (!dir || !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory())
    throw new Error(
      `${what}: a folder under the worktree or the workspace; ${dir ?? refusal.file ?? given} is not one` +
        (refusal.base ? ` under ${refusal.base} (as this process sees them)` : ""),
    );
  const keep = (file: string): boolean => {
    if (path.basename(file) === "node_modules") return false;
    if (inside(root, file)) return fs.existsSync(file);
    // An .env*, a .git or a token file is left out; a link that leaves the folder's worktree is a mistake to name.
    if (fs.lstatSync(file).isSymbolicLink())
      throw new Error(`${what}: ${file} links to a file the fixture may not read`);
    return false;
  };
  return { ...opts, standards: { dir, keep } };
}
