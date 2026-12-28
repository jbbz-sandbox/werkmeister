/**
 * Writes to `projects:` in config.yaml (see projects.ts for the shape). Apart from projects.ts
 * because global_config.ts imports projects.ts (the config check), and these need global_config.
 */

import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import YAML from "yaml";
import { type GlobalConfig, workspacesRoot } from "./config.js";
import { loadForWrite, save, secretValue, writeSecret } from "./global_config.js";
import { ProjectError } from "./issue_tracker.js";
import { isJiraPlaceholder } from "./jira_auth.js";
import {
  effectiveEntry,
  jiraTokenName,
  loadProjects,
  mergeEntry,
  normalizeSite,
  type Project,
  parse,
  sharedBase,
  sharedProjects,
} from "./projects.js";
import { info } from "./reporter.js";

const isDict = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** True when secrets.env holds a real (not placeholder) token for *site*. */
export function siteHasToken(site: string): boolean {
  const norm = normalizeSite(site);
  const v = norm && secretValue(jiraTokenName(norm));
  return !!v && !isJiraPlaceholder(v);
}

/** What `project add` (CLI and MCP) takes: a Jira site, or else GitHub; a board only with --board-id or --ready. */
export interface ProjectFields {
  jiraSite?: string;
  email?: string;
  key?: string;
  githubOrg?: string;
  repos?: string[];
  boardId?: string;
  ready?: string;
}

/** The config.yaml entry for *f*; `addProject` validates it. *shared*: the project's tracker is in projects.yaml. */
export function projectRaw(f: ProjectFields, shared = false): Record<string, unknown> {
  const mine = shared && !f.jiraSite && !f.githubOrg && !f.repos?.length;
  const tracker =
    f.jiraSite || mine
      ? {
          ...(mine ? {} : { id: "jira", site: f.jiraSite }),
          email: f.email,
          ...(f.key ? { project: f.key } : {}),
        }
      : {
          id: "github",
          ...(f.githubOrg ? { org: f.githubOrg } : {}),
          ...(f.repos?.length ? { repos: f.repos } : {}),
        };
  return { tracker, ...(f.boardId || f.ready ? { board: { id: f.boardId, ready: f.ready } } : {}) };
}

/** The email of a project already on *site*, to offer for the next one there. */
export function siteEmail(site: string): string | undefined {
  const norm = normalizeSite(site);
  return loadProjects().find((p) => p.scope.site === norm)?.scope.email;
}

/** The `projects:` map of *cfg*, created when absent, for a write. */
function rawProjects(cfg: GlobalConfig): Record<string, any> {
  if (cfg["projects"] == null) cfg["projects"] = {};
  if (!isDict(cfg["projects"])) throw new ProjectError("projects: in config.yaml is not a map");
  return cfg["projects"] as Record<string, any>;
}

/**
 * Add a project to config.yaml, validated by `parse`; the first one is the default. A Jira *token*
 * goes to secrets.env under the site's name, only when the site has none; never to config.yaml.
 */
export function addProject(
  name: string,
  raw: Record<string, unknown>,
  opts: { token?: string } = {},
): Project {
  const cfg = loadForWrite();
  const projects = rawProjects(cfg);
  // A shared project that needs nothing personal is loaded already.
  if (name in projects || loadProjects(cfg).some((p) => p.name === name))
    throw new ProjectError(`project ${name} already exists`);
  const entry: Record<string, unknown> = { ...raw };
  if (!Object.keys(projects).length) entry.default = true;
  else delete entry.default; // moving the default is setDefaultProject's job
  return writeEntry(cfg, projects, name, entry, opts.token);
}

/** A field as `parse` reads it, so `SW` and `sw`, or 42 and "42", are the same value. */
function comparable(key: string, v: unknown): unknown {
  if (typeof v !== "string" && typeof v !== "number") return v;
  const s = String(v).trim();
  if (key === "site") return normalizeSite(s) ?? s;
  return key === "project" ? s.toUpperCase() : s;
}

/** *own* less every field *shared* already holds: config.yaml keeps only what is the person's. */
function withoutShared(
  own: Record<string, unknown>,
  shared: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(own)) {
    const theirs = shared[k];
    if (isDict(v) && isDict(theirs)) {
      const rest = withoutShared(v, theirs);
      if (Object.keys(rest).length) out[k] = rest;
    } else if (v !== undefined && !isDeepStrictEqual(comparable(k, v), comparable(k, theirs)))
      out[k] = v;
  }
  return out;
}

/** Validate *entry* (over its shared one), store it as *name* and its token (only when the site has none). */
function writeEntry(
  cfg: GlobalConfig,
  projects: Record<string, any>,
  name: string,
  entry: Record<string, unknown>,
  token: string | undefined,
): Project {
  const base = sharedBase(name, entry, sharedProjects(cfg));
  const own = isDict(base) ? withoutShared(entry, base) : entry;
  const p = parse(name, mergeEntry(base, own));
  if (typeof p === "string") throw new ProjectError(`projects.${name}: ${p}`);
  // The normalized site, so the token name matches what loadProjects resolves.
  if (isDict(own.tracker) && own.tracker.site) own.tracker = { ...own.tracker, site: p.scope.site };
  projects[name] = own;
  save(cfg);
  if (token && p.scope.site && !siteHasToken(p.scope.site))
    writeSecret(jiraTokenName(p.scope.site), token);
  return p;
}

/** True when the organization's projects.yaml has *name*. */
export const isSharedProject = (name: string): boolean =>
  Object.hasOwn(sharedProjects().entries, name);

/** *raw* when *name* does not parse, with its shared entry under it; `{}` for a shared one with no *raw*; else null. */
function incompleteIn(cfg: GlobalConfig, name: string): Record<string, unknown> | null {
  const shared = sharedProjects(cfg);
  const raw =
    (cfg["projects"] as Record<string, unknown> | undefined)?.[name] ??
    (Object.hasOwn(shared.entries, name) ? {} : undefined);
  return isDict(raw) && typeof parse(name, effectiveEntry(name, raw, shared)) === "string"
    ? raw
    : null;
}

/**
 * The person's own entry of a project that does not parse: a migrated `main` with no site, or a
 * shared project without their email (`{}` when config.yaml doesn't have it yet). Else null.
 */
export function incompleteProject(name: string): Record<string, unknown> | null {
  return incompleteIn(loadForWrite(), name);
}

/** Replace *name*'s entry that does not parse with *entry* (its default kept); the first project is the default. */
export function completeProject(
  name: string,
  entry: Record<string, unknown>,
  opts: { token?: string } = {},
): Project {
  const cfg = loadForWrite();
  const projects = rawProjects(cfg);
  if (!incompleteIn(cfg, name))
    throw new ProjectError(`project ${name} is not an incomplete project`);
  const first = Object.keys(projects).length ? {} : { default: true };
  return writeEntry(cfg, projects, name, { ...entry, ...first }, opts.token);
}

/** Workspace folder names under workspacesRoot() whose workspace.yml says `project: <name>`. */
export function workspacesUsingProject(name: string): string[] {
  const root = workspacesRoot();
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .sort()
    .filter((d) => {
      try {
        const y = YAML.parse(
          fs.readFileSync(path.join(root, d, ".werkmeister", "workspace.yml"), "utf8"),
        );
        return isDict(y) && String(y.project ?? "").trim() === name;
      } catch {
        return false;
      }
    });
}

/** Remove a project; refuses while a workspace uses it. Its site token stays in secrets.env. */
export function removeProject(name: string): void {
  const cfg = loadForWrite();
  const projects = rawProjects(cfg);
  const shared = sharedProjects(cfg);
  const isShared = Object.hasOwn(shared.entries, name);
  if (!(name in projects))
    throw new ProjectError(
      isShared
        ? `project ${name} comes from ${shared.file}, not config.yaml; remove it there`
        : `no project ${name}`,
    );
  const using = workspacesUsingProject(name);
  if (using.length)
    throw new ProjectError(
      `project ${name} is used by workspace ${using.join(", ")}; close or change those first`,
    );
  const gone = parse(name, effectiveEntry(name, projects[name], shared));
  delete projects[name];
  save(cfg);
  if (isShared)
    info(
      `Your settings for ${name} are gone; the project itself is still shared in ${shared.file}.`,
    );
  const site = typeof gone === "string" ? undefined : gone.scope.site;
  if (site && !loadProjects(cfg).some((p) => p.scope.site === site))
    info(`No project uses ${site} now; its token ${jiraTokenName(site)} stays in secrets.env.`);
}

/** Move `default: true` to *name*. */
export function setDefaultProject(name: string): void {
  const cfg = loadForWrite();
  const projects = rawProjects(cfg);
  if (Object.hasOwn(sharedProjects(cfg).entries, name)) projects[name] ??= {};
  if (!(name in projects)) throw new ProjectError(`no project ${name}`);
  for (const [n, p] of Object.entries(projects)) {
    if (!isDict(p)) continue;
    if (n === name) p.default = true;
    else delete p.default;
  }
  save(cfg);
}
