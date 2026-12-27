/** Where the fixture's file flags may read: out of fixture.ts, which sits at the 500-line limit (SW-1166). */

import * as fs from "node:fs";
import * as path from "node:path";
import { repoDirs } from "werkmeister-core/standards";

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
  return r.startsWith(b + path.sep) ? r : null;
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

/** The real `stages/` of the workspace the wrapper names, where a run keeps its evidence files (SW-1280); null when absent or a symlink, which could lead anywhere. */
export function stagesDir(): string | null {
  const ws = process.env["WERKMEISTER_FIXTURE_WORKSPACE"];
  if (!ws || !fs.existsSync(ws)) return null;
  const dir = path.join(fs.realpathSync(ws), "stages");
  return fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ? dir : null;
}

export interface FlagRefusal {
  /** Where a path outside every base resolved, and the bases (SW-1083). */
  file?: string;
  base?: string;
  /** The files a relative path names in more than one base. */
  matches?: string[];
}

/**
 * A file flag's *p* under one of *bases*, or under *stages* (`stagesDir()`) for a flag that takes it, where a
 * relative *p* starts with `stages/`; `file` is null when refused, and may not exist.
 */
export function resolveFlag(
  bases: string[],
  p: string,
  stages: string | null = null,
): { file: string | null; base: string | null; refusal: FlagRefusal } {
  const hits = bases.flatMap((b) => {
    const file = inside(b, p);
    return file ? [{ file, base: b }] : [];
  });
  const staged = stages && inside(stages, path.resolve(path.dirname(stages), p));
  if (staged) hits.push({ file: staged, base: stages });
  const found = hits.filter((h) => fs.existsSync(h.file));
  // The running build's own worktree wins, as before SW-1166; no other worktree is a better guess than the next.
  if (found.length > 1 && !path.isAbsolute(p) && found[0]?.base !== cliWorktree())
    return { file: null, base: null, refusal: { matches: found.map((h) => h.file) } };
  const hit = found[0] ?? hits[0];
  if (hit) return { ...hit, refusal: {} };
  const real = bases.map((b) => fs.realpathSync(b));
  if (stages) real.push(stages);
  return {
    file: null,
    base: null,
    refusal: real[0] ? { file: path.resolve(real[0], p), base: real.join(" or ") } : {},
  };
}
