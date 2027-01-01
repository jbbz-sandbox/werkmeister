/**
 * Which services a branch's changes reach, from path mappings, the repo's fragment and its
 * lockfile, and which test rows another row already covers.
 */

import { isDeepStrictEqual } from "node:util";
import YAML from "yaml";

import type { RepoEntry, ServicesConfig } from "./config.js";

/**
 * The longest `path_mappings` or `no_service_paths` prefix covering *file*: its services,
 * `null` for a no-service path (e.g. .github), `undefined` when nothing covers it.
 */
export function mappingFor(file: string, repo: RepoEntry): string[] | null | undefined {
  const mappings: [string, string[] | null][] = [
    ...Object.entries(repo["path_mappings"] ?? {}).map(([p, s]): [string, string[]] => [
      p,
      [s].flat(),
    ]),
    ...((repo["no_service_paths"] ?? []) as string[]).map((p): [string, null] => [
      p.replace(/\/+$/, ""),
      null,
    ]),
  ];
  return mappings
    .filter(([p]) => file === p || file.startsWith(p + "/"))
    .sort((a, b) => b[0].length - a[0].length)[0]?.[1];
}

/** Services whose files the branch changed; a file no mapping covers touches the whole repo. */
export function mapTouched(files: string[], repo: RepoEntry): string[] {
  const out = new Set<string>();
  for (const f of files) {
    const hit = mappingFor(f, repo);
    if (hit === undefined) for (const s of (repo["services"] ?? []) as string[]) out.add(s);
    else if (hit !== null) for (const s of hit) out.add(s);
  }
  return [...out].sort();
}

/** The changed files no mapping covers: each one makes the gate test every service (SW-563). */
export function unmappedFiles(files: string[], repo: RepoEntry): string[] {
  return files.filter((f) => mappingFor(f, repo) === undefined);
}

type Rendered = {
  services: ServicesConfig;
  repos: Record<string, RepoEntry>;
  setup_services: ServicesConfig;
  infrastructure?: Record<string, unknown>;
  caches?: Record<string, unknown>;
  archetypes?: Record<string, unknown>;
};

/**
 * What the repo's own fragment changes for its gate (SW-573): its services whose rendered
 * entries, or the archetypes they name (SW-1168), differ from the base's (*before*), or `all`
 * naming the change that reaches every
 * service (a `repo:` key, its own `setup_services`, an `infrastructure:` or `caches:` entry,
 * SW-665). A mapping change counts only when it
 * moves a file of this diff: otherwise it changes no test.
 */
export function fragmentTouched(
  dir: string,
  files: string[],
  branch: Rendered,
  before: Rendered,
): { all: string | null; services: string[] } {
  const br = branch.repos[dir] ?? {};
  const mr = before.repos[dir] ?? {};
  const mappingKeys = ["path_mappings", "no_service_paths"];
  // Deep: a list mapping is a new array on each side (SW-1087).
  const moved = files.some((f) => !isDeepStrictEqual(mappingFor(f, br), mappingFor(f, mr)));
  const reasons = [...new Set([...Object.keys(br), ...Object.keys(mr)])]
    .filter((k) => k !== "services" && !isDeepStrictEqual(br[k], mr[k]))
    .filter((k) => moved || !mappingKeys.includes(k))
    .sort()
    .map((k) => `repo: ${k}`);
  const ownSetup = (m: ServicesConfig) => Object.keys(m).filter((n) => m[n]?.["repo"] === dir);
  const setup = [
    ...new Set([...ownSetup(branch.setup_services), ...ownSetup(before.setup_services)]),
  ];
  for (const n of setup.sort())
    if (!isDeepStrictEqual(branch.setup_services[n], before.setup_services[n]))
      reasons.push(`setup_services: ${n}`);
  // Both sides hold the same other fragments, so a difference is this repo's (SW-665).
  for (const section of ["infrastructure", "caches"] as const) {
    const b = branch[section] ?? {};
    const m = before[section] ?? {};
    for (const n of [...new Set([...Object.keys(b), ...Object.keys(m)])].sort())
      if (!isDeepStrictEqual(b[n], m[n])) reasons.push(`${section}: ${n}`);
  }
  const archetypeOf = (r: Rendered, s: string) => r.archetypes?.[r.services[s]?.archetype ?? ""];
  const services = ((br["services"] ?? []) as string[])
    .filter(
      (s) =>
        !isDeepStrictEqual(branch.services[s], before.services[s]) ||
        !isDeepStrictEqual(archetypeOf(branch, s), archetypeOf(before, s)),
    )
    .sort();
  return { all: reasons.length ? reasons.join(", ") : null, services };
}

export const LOCKFILE = "pnpm-lock.yaml";

/**
 * What a pnpm-lock.yaml change reaches (SW-696): the importers whose entries differ from the
 * base's, or `all` naming a change that reaches every importer — a top-level setting, or a
 * `packages:`/`snapshots:` key on both sides whose value changed (pnpm gives a new version or
 * peer set a new key, so only an existing entry can change an unchanged importer's tree).
 * `null` when either side is not a lockfile.
 */
export function lockfileTouched(
  base: string,
  branch: string,
): { all: string | null; importers: string[] } | null {
  let m: Record<string, Record<string, unknown>>;
  let b: typeof m;
  try {
    m = YAML.parse(base);
    b = YAML.parse(branch);
  } catch {
    return null;
  }
  if (!m || !b || typeof m !== "object" || typeof b !== "object") return null;
  const changed = (x: Record<string, unknown> = {}, y: Record<string, unknown> = {}) =>
    [...new Set([...Object.keys(x), ...Object.keys(y)])].filter(
      (k) => !isDeepStrictEqual(x[k], y[k]),
    );
  const reasons = [
    ...changed(m, b).filter((k) => !["importers", "packages", "snapshots"].includes(k)),
    ...["packages", "snapshots"].flatMap((s) =>
      changed(m[s], b[s])
        .filter((k) => m[s]?.[k] !== undefined && b[s]?.[k] !== undefined)
        .map((k) => `${s}: ${k}`),
    ),
  ];
  const all = reasons.length
    ? `${reasons.slice(0, 3).join(", ")}${reasons.length > 3 ? ", …" : ""}`
    : null;
  return { all, importers: changed(m["importers"], b["importers"]).sort() };
}

function filterSplit(cmd: string): { rest: string; filters: Set<string> } {
  const tokens = cmd.trim().split(/\s+/);
  const filters = new Set<string>();
  const rest: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] ?? "";
    if (t.startsWith("--filter=")) filters.add(t.slice("--filter=".length));
    else if (t === "--filter" && i + 1 < tokens.length) filters.add(tokens[++i] ?? "");
    else rest.push(t);
  }
  return { rest: rest.join(" "), filters };
}

/**
 * SW-574: covered service → the gate row that runs its tests too. A declared `test_covered_by` wins; else a
 * row whose command is the same but for a strict superset of `--filter`s (the widest wins). Chains end at a
 * row that runs; a cycle or a cover outside *rows* covers nothing.
 */
export function coveredRows(
  rows: Record<string, { cmd: string; coveredBy?: string }>,
): Record<string, string> {
  const names = Object.keys(rows).sort();
  const split = Object.fromEntries(names.map((n) => [n, filterSplit(rows[n]?.cmd ?? "")]));
  const direct = (a: string): string | undefined => {
    const by = rows[a]?.coveredBy;
    if (by && by !== a && rows[by]) return by;
    const own = split[a];
    if (!own?.filters.size) return undefined;
    return names
      .filter((b) => {
        const other = split[b];
        return (
          b !== a &&
          other?.rest === own.rest &&
          other.filters.size > own.filters.size &&
          [...own.filters].every((f) => other.filters.has(f)) &&
          // turbo and pnpm read `--filter=!x` as an exclusion, so an extra one narrows the run.
          [...other.filters].every((f) => own.filters.has(f) || !f.startsWith("!"))
        );
      })
      .sort((x, y) => (split[y]?.filters.size ?? 0) - (split[x]?.filters.size ?? 0))[0];
  };
  const out: Record<string, string> = {};
  for (const a of names) {
    const seen = new Set([a]);
    let at = direct(a);
    while (at && !seen.has(at)) {
      const next = direct(at);
      if (!next) break;
      seen.add(at);
      at = next;
    }
    if (at && !seen.has(at)) out[a] = at;
  }
  return out;
}
