/** Where the fixture's file flags may read: out of fixture.ts, which sits at the 500-line limit (SW-1166). */

import * as fs from "node:fs";
import * as path from "node:path";
import { repoDirs } from "werkmeister-core/standards";
import { WORKSPACE_TOKEN_FILES } from "werkmeister-core/workspace_token";

/**
 * *p* resolved under *base*, real path, or null when it escapes it (absolute, `..`, a symlink out).
 * The wrapper is pre-approved, so it must not read or print files outside the fixture (or, for
 * a file flag, outside the workspace's worktrees: SW-916).
 */
export function inside(base: string | null, p: string): string | null {
  if (base === null) return null;
  const b = fs.realpathSync(base);
  let r = path.resolve(b, p);
  if (fs.existsSync(r)) r = fs.realpathSync(r);
  return r.startsWith(b + path.sep) && !holdsSecret(r) ? r : null;
}

/** The real folder of the workspace the wrapper names, any file of which a flag may take (SW-1241); null outside one. */
function workspaceDir(): string | null {
  const ws = process.env["WERKMEISTER_FIXTURE_WORKSPACE"];
  return ws && fs.existsSync(ws) ? fs.realpathSync(ws) : null;
}

const TOKEN_FILES = Object.values(WORKSPACE_TOKEN_FILES).map((f) => path.sep + path.normalize(f));

/**
 * Whether *real* is a file no flag may read, since a run can print what it reads: an `.env*`, a `.git` or the
 * workspace token, in that workspace or the running build's worktree (which a container mounts outside it, at /app).
 */
function holdsSecret(real: string): boolean {
  return [workspaceDir(), cliWorktree()].some((root) => {
    const rel = root ? path.relative(root, real) : "..";
    if (rel.startsWith("..")) return false;
    return (
      rel.split(path.sep).some((s) => /^\.(env|git$)/i.test(s)) ||
      // In any folder: `harness: cursor` writes one in each code worktree too (SW-1537).
      TOKEN_FILES.some((f) => (path.sep + rel.toLowerCase()).endsWith(f))
    );
  });
}

const BUILD_ENTRY = path.join("apps", "cli", "dist", "main.js");

/** The checkout of the running build (`<wt>/apps/cli/dist/main.js`); null for any other layout, such as an npm global's (SW-1064). */
const cliWorktree = (): string | null => {
  const entry = path.resolve(process.argv[1] as string);
  return entry.endsWith(path.sep + BUILD_ENTRY)
    ? path.resolve(path.dirname(entry), "../../..")
    : null;
};

/** Same folder through another path: a container mounts the worktree at /app too. */
const sameDir = (a: string, b: string): boolean => {
  const [x, y] = [fs.statSync(a), fs.statSync(b)];
  return x.dev === y.dev && x.ino === y.ino;
};

/**
 * The folders file flags resolve under, whatever the shell's cwd, since the allow rule doesn't pin it (SW-916):
 * the running build's worktree first, then the other worktrees of the workspace the wrapper names (SW-1166).
 * A dev-linked installed CLI runs from a checkout outside that workspace, so that checkout is left out.
 */
export function flagBases(): string[] {
  const own = cliWorktree();
  // A variable, not an argument: a pre-approved prefix would let an argument name any folder.
  const ws = process.env["WERKMEISTER_FIXTURE_WORKSPACE"];
  if (!ws) return own ? [own] : [];
  const repos = repoDirs(ws);
  // repoDirs follows a symlinked worktree folder, which could make any repo on the machine a base.
  const others = repos.filter((d) => inside(ws, d) && !(own && sameDir(d, own)));
  return own && repos.some((d) => sameDir(d, own)) ? [own, ...others] : others;
}

export interface FlagRefusal {
  /** Where a path outside every base resolved, and the bases (SW-1083). */
  file?: string;
  base?: string;
  /** The files a relative path names in more than one base. */
  matches?: string[];
}

/**
 * A file flag's *p* under one of *bases* or the workspace folder (its `.werkmeister/fixture/`, a stage's
 * `output/`…: SW-1241); `file` is null when refused, as a relative *p* in two of them is, and may not exist.
 */
export function resolveFlag(
  bases: string[],
  p: string,
): { file: string | null; base: string | null; refusal: FlagRefusal } {
  const ws = workspaceDir();
  const all = ws ? [...bases, ws] : bases;
  const hits = all.flatMap((b) => {
    const file = inside(b, p);
    return file ? [{ file, base: b }] : [];
  });
  const found = hits.filter((h) => fs.existsSync(h.file));
  // The running build's own worktree wins, as before SW-1166; no other worktree is a better guess than the next.
  if (found.length > 1 && !path.isAbsolute(p) && found[0]?.base !== cliWorktree())
    return { file: null, base: null, refusal: { matches: found.map((h) => h.file) } };
  const hit = found[0] ?? hits[0];
  if (hit) return { ...hit, refusal: {} };
  const real = all.map((b) => fs.realpathSync(b));
  return {
    file: null,
    base: null,
    refusal: real[0] ? { file: path.resolve(real[0], p), base: real.join(" or ") } : {},
  };
}
