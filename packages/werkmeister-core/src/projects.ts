/**
 * Projects (SW-104): `projects:` in ~/.werkmeister/config.yaml names tracking
 * strategies — a tracker with its scope, an optional board, and status names —
 * so one machine can work on a Jira-tracked product and a GitHub-tracked one.
 * A workspace picks one with `project:` in workspace.yml; issue_tracker.ts
 * resolves through it. There is no machine-wide tracker: with no `projects:`, no
 * workspace has a tracker until `werkmeister project add` adds one.
 *
 *   projects:
 *     werkmeister:
 *       tracker: { id: jira, site: acme.atlassian.net, email: me@acme.dev, project: SW }
 *       board: { id: 42, ready: Selected for Development }
 *       issue_statuses: { in_review: In Review }
 *       repos: [werkmeister]
 *       group_cap: 15
 *       known_issues: KI
 *       default: true
 *     acme:
 *       tracker: { id: github, org: acme, repos: [acme/web] }
 *
 * SW-1597: `<standards_dir>/.werkmeister/projects.yaml` holds the same map for the whole
 * organization, without `email`, `default` or secrets. The person's entry goes on top of the
 * shared one of the same name while parsing only: the loaded config stays as the file has it,
 * so a command that saves it can't copy shared fields in.
 */

import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { type GlobalConfig, load, SECRET_KEY, standardsDirPath } from "./config.js";
import { dotDir } from "./dot_dir.js";
import {
  type Board,
  TRACKER_IDS,
  type TrackerId,
  type TrackerScope,
} from "./issue_trackers/types.js";
import { warn } from "./reporter.js";

export type { Board };

export interface Project {
  name: string;
  tracker: TrackerId;
  scope: TrackerScope;
  board?: Board;
  /** Raw `issue_statuses` map; issue_status.ts resolves it against the tracker's defaults. */
  issueStatuses: Record<string, unknown>;
  default: boolean;
  /** SW-925: checkout names whose new workspaces take this project when no issue ref or --project decides. */
  repos: string[];
  /** `group_cap`: triage's group size for this project; unset → triage's default. */
  groupCap?: number;
  /** `known_issues` (SW-1557): the Jira project, on the same site, that holds this project's known issues. */
  knownIssues?: string;
}

/** Same as workspace.schema.json's `project`. */
export const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const JIRA_KEY_RE = /^[A-Z][A-Z0-9]+$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
/** A checkout under repos_root: one path segment. */
const CHECKOUT_RE = /^[A-Za-z0-9_.-]+$/;

const isDict = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string =>
  typeof v === "string" || typeof v === "number" ? String(v).trim() : "";

/** `https://<lower-host>` for a bare host or URL, no path or trailing slash; null when there is no host. */
export function normalizeSite(raw: string): string | null {
  const s = raw.trim();
  try {
    const host = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`).hostname;
    return host.includes(".") ? `https://${host}` : null;
  } catch {
    return null;
  }
}

/** The credentials-file name of a site's API token: `JIRA_API_TOKEN_<HOST, non-alphanumerics as _>`. */
export function jiraTokenName(site: string): string {
  const host = new URL(site).hostname;
  return `JIRA_API_TOKEN_${host.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
}

/** A project that claims everything on its tracker: Jira with no key, GitHub with neither org nor repos. */
export function isCatchAll(p: Project): boolean {
  return p.tracker === "jira" ? !p.scope.project : !p.scope.org && !p.scope.repos;
}

/**
 * Where werkmeister's own issues go under Jira: `overrides.werkmeister_issues_project` (a key, e.g. `SW`)
 * on the site and login of the project with that key, else of the default Jira project. Null when
 * unset, not a key, or no project fits: they then go to GitHub (issues_report.ts).
 */
export function werkmeisterIssuesScope(cfg?: GlobalConfig): TrackerScope | null {
  const c = cfg ?? load();
  const key = str(c["overrides"]?.["werkmeister_issues_project"]).toUpperCase();
  if (!JIRA_KEY_RE.test(key)) return null;
  const jira = loadProjects(c).filter((p) => p.tracker === "jira");
  const p = jira.find((j) => j.scope.project === key) ?? jira.find((j) => j.default);
  return p ? { ...p.scope, project: key } : null;
}

/** A project's tracker and scope in one line: `jira SW @ acme.atlassian.net`, `github acme owner/repo`. */
export function projectScope(p: Project): string {
  const { site, project: key, org, repos } = p.scope;
  const where =
    p.tracker === "jira" ? [key, site && `@ ${new URL(site).host}`] : [org, repos?.join(",")];
  return [p.tracker, ...where].filter(Boolean).join(" ");
}

/** A project as `werkmeister project list --json` and the `project-list` tool show it. */
export function projectRow(p: Project) {
  const { site, email, project: key, org, repos } = p.scope;
  // Absent keys, not undefined ones: MCP's structuredContent is not JSON-serialized in-process.
  return {
    name: p.name,
    tracker: p.tracker,
    ...(site ? { site } : {}),
    ...(email ? { email } : {}),
    ...(key ? { key } : {}),
    ...(org ? { org } : {}),
    ...(repos ? { repos } : {}),
    ...(p.board ? { board: p.board } : {}),
    ...(p.knownIssues ? { knownIssues: p.knownIssues } : {}),
    default: p.default,
  };
}

/** One project, or why it is invalid. */
export function parse(name: string, raw: unknown): Project | string {
  if (!NAME_RE.test(name)) return "name must be lowercase letters, digits and single hyphens";
  if (!isDict(raw)) return "must be a map";
  const t = isDict(raw.tracker) ? raw.tracker : {};
  const id = str(t.id);
  if (!(TRACKER_IDS as readonly string[]).includes(id))
    return `tracker.id must be one of ${TRACKER_IDS.join(", ")}`;
  const scope: TrackerScope = {};
  if (id === "jira") {
    const site = normalizeSite(str(t.site));
    if (!site) return "tracker.site must be the Jira site URL";
    const email = str(t.email);
    if (!email.includes("@")) return "tracker.email must be the Jira account email";
    scope.site = site;
    scope.email = email;
    if (t.project !== undefined) {
      const key = str(t.project).toUpperCase();
      if (!JIRA_KEY_RE.test(key)) return "tracker.project must be a Jira project key (e.g. SW)";
      scope.project = key;
    }
  } else {
    const org = str(t.org);
    if (org) scope.org = org;
    if (t.repos !== undefined) {
      const repos = Array.isArray(t.repos) ? t.repos.map(str) : [];
      if (!repos.length || !repos.every((r) => REPO_RE.test(r)))
        return "tracker.repos must be a list of owner/repo";
      scope.repos = repos;
    }
  }
  // Not tracker.repos (GitHub's owner/repo issue scope): local checkouts, on any tracker.
  let repos: string[] = [];
  if (raw.repos !== undefined) {
    repos = Array.isArray(raw.repos) ? raw.repos.map(str) : [];
    // `repos: []` maps nothing; rejecting it would drop the whole project.
    if (
      !Array.isArray(raw.repos) ||
      !repos.every((r) => CHECKOUT_RE.test(r) && r !== "." && r !== "..")
    )
      return "repos must be a list of repo names (checkouts under repos_root)";
  }
  let board: Board | undefined;
  if (raw.board !== undefined) {
    const b = isDict(raw.board) ? raw.board : {};
    // No default column: which one means "ready" is the person's call (SW-104 Q3).
    if (!str(b.id) || !str(b.ready)) return "board needs both id and ready";
    if (id === "github" && !scope.org) return "board needs tracker.org";
    board = { id: str(b.id), ready: str(b.ready) };
  }
  if (raw.issue_statuses !== undefined && !isDict(raw.issue_statuses))
    return "issue_statuses must be a map";
  const cap = raw.group_cap;
  if (cap !== undefined && !(Number.isInteger(cap) && (cap as number) > 0))
    return "group_cap must be a positive integer";
  let knownIssues: string | undefined;
  if (raw.known_issues !== undefined) {
    if (id !== "jira") return "known_issues works only on a Jira project";
    knownIssues = str(raw.known_issues).toUpperCase();
    if (!JIRA_KEY_RE.test(knownIssues)) return "known_issues must be a Jira project key (e.g. KI)";
    if (knownIssues === scope.project)
      return "known_issues must be another project than tracker.project";
  }
  return {
    name,
    tracker: id as TrackerId,
    scope,
    ...(board ? { board } : {}),
    issueStatuses: isDict(raw.issue_statuses) ? raw.issue_statuses : {},
    default: raw.default === true,
    repos,
    ...(cap !== undefined ? { groupCap: cap as number } : {}),
    ...(knownIssues ? { knownIssues } : {}),
  };
}

/** The organization's `projects.yaml`: its entries by name, or why the whole file is refused. */
export interface SharedProjects {
  file: string;
  entries: Record<string, unknown>;
  problem?: string;
}

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;

/** The path of the first key under *value* that may not be shared: an email, `default` or a secret; else null. */
function personalKey(value: unknown, at: string): string | null {
  if (typeof value === "string") return EMAIL.test(value) ? at : null;
  if (typeof value !== "object" || value === null) return null;
  for (const [k, v] of Object.entries(value)) {
    const here = `${at}.${k}`;
    if (k === "default" || /e-?mail/i.test(k) || SECRET_KEY.test(k)) return here;
    const found = personalKey(v, here);
    if (found) return found;
  }
  return null;
}

/** Read *dir*'s `.werkmeister/projects.yaml`, `<standards_dir>`'s by default; no file means no shared projects. */
export function sharedProjects(cfg?: GlobalConfig, dir = standardsDirPath(cfg)): SharedProjects {
  const file = path.join(dotDir(dir), "projects.yaml");
  const refuse = (why: string): SharedProjects => ({
    file,
    entries: {},
    problem: `shared projects refused: ${file}: ${why}`,
  });
  let doc: unknown;
  try {
    doc = parseYaml(fs.readFileSync(file, "utf8"), { logLevel: "error" });
  } catch (e) {
    const { code, syscall } = e as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return { file, entries: {} };
    if (syscall) return refuse(`can't be read (${code})`);
    // Never the parser's own message (nor its warnings, above): it quotes the file, which may hold a secret.
    const line = (e as { linePos?: { line: number }[] }).linePos?.[0].line;
    return refuse(`not valid YAML${line ? ` (line ${line})` : ""}`);
  }
  if (doc === null || doc === undefined) return { file, entries: {} };
  if (!isDict(doc) || !("projects" in doc)) return refuse("it needs a top-level projects: map");
  const { projects, ...rest } = doc;
  const entries = projects ?? {};
  if (!isDict(entries)) return refuse("projects: must be a map of name → project");
  // Each entry apart, so a project's own name (auth-service) is never taken for a secret key.
  const bad = [
    ...Object.entries(rest).map(([k, v]) => personalKey({ [k]: v }, "")?.slice(1)),
    ...Object.entries(entries).map(([name, v]) => personalKey(v, `projects.${name}`)),
  ].find(Boolean);
  if (bad) return refuse(`${bad} is not allowed there (no emails, default or secrets)`);
  return { file, entries };
}

/** *own* on top of *shared*: maps merge key by key; a list, a value or a null in *own* replaces. */
export function mergeEntry(shared: unknown, own: unknown): unknown {
  if (own === undefined) return shared;
  if (!isDict(shared) || !isDict(own)) return own;
  const out = { ...shared };
  for (const [k, v] of Object.entries(own)) out[k] = mergeEntry(shared[k], v);
  return out;
}

/**
 * The shared entry *own* goes on top of; undefined when there is none. A person's project on another
 * tracker only happens to have the name: merging would put, say, a Jira board on a GitHub project.
 */
export function sharedBase(name: string, own: unknown, { entries }: SharedProjects): unknown {
  if (!Object.hasOwn(entries, name)) return undefined;
  const id = (e: unknown) => (isDict(e) && isDict(e.tracker) ? e.tracker.id : undefined);
  const [ours, theirs] = [id(own), id(entries[name])];
  return ours !== undefined && theirs !== undefined && ours !== theirs ? undefined : entries[name];
}

/** *name*'s entry as `parse` takes it: the person's *own* on top of the shared one. A bare `name:` (null) sets nothing. */
export const effectiveEntry = (name: string, own: unknown, shared: SharedProjects): unknown =>
  mergeEntry(sharedBase(name, own, shared), own ?? undefined);

function parseAll(cfg: GlobalConfig, shared: SharedProjects) {
  const raw = cfg["projects"] ?? {};
  const projects: Project[] = [];
  const incomplete: string[] = [];
  const problems: string[] = shared.problem ? [shared.problem] : [];
  if (!isDict(raw)) {
    problems.push("projects: must be a map of name → project");
    return { projects, incomplete, problems };
  }
  for (const name of [...new Set([...Object.keys(raw), ...Object.keys(shared.entries)])].sort()) {
    const p = parse(name, effectiveEntry(name, raw[name], shared));
    if (typeof p !== "string") {
      projects.push(p);
      continue;
    }
    incomplete.push(name);
    const from = sharedBase(name, raw[name], shared)
      ? ` (shared in ${shared.file}; run: werkmeister project add ${name})`
      : "";
    problems.push(`projects.${name}: ${p}${from}`);
  }
  const defaults = projects.filter((p) => p.default).map((p) => p.name);
  if (defaults.length > 1)
    problems.push(`projects: only one project may set default: true (${defaults.join(", ")})`);
  return { projects, incomplete, problems };
}

/** Each invalid project as "projects.<name>: <why>", and why the shared file is refused; [] when all is well. */
export function projectProblems(
  cfg: GlobalConfig = load(),
  shared: SharedProjects = sharedProjects(cfg),
): string[] {
  return parseAll(cfg, shared).problems;
}

/** The names of the projects that don't parse, the person's and the shared ones, sorted. */
export function incompleteNames(cfg: GlobalConfig = load()): string[] {
  return parseAll(cfg, sharedProjects(cfg)).incomplete;
}

const warned = new Set<string>();

/** The valid projects, sorted by name; [] when the machine has none. Invalid ones warn once and are left out. */
export function loadProjects(cfg: GlobalConfig = load()): Project[] {
  const { projects, problems } = parseAll(cfg, sharedProjects(cfg));
  for (const p of problems) {
    if (warned.has(p)) continue;
    warned.add(p);
    warn(`${p} — skipped (werkmeister machine config --check)`);
  }
  return projects;
}
