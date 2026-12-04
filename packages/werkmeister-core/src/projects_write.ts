/**
 * Writes to `projects:` in config.yaml (see projects.ts for the shape). Apart from projects.ts
 * because global_config.ts imports projects.ts (the config check), and these need global_config.
 */

import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { type GlobalConfig, workspacesRoot } from "./config.js";
import { loadForWrite, save, secretValue, writeSecret } from "./global_config.js";
import { ProjectError } from "./issue_tracker.js";
import { isJiraPlaceholder } from "./jira_auth.js";
import { jiraTokenName, loadProjects, normalizeSite, type Project, parse } from "./projects.js";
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

/** The config.yaml entry for *f*; `addProject` validates it. */
export function projectRaw(f: ProjectFields): Record<string, unknown> {
  const tracker = f.jiraSite
    ? { id: "jira", site: f.jiraSite, email: f.email, ...(f.key ? { project: f.key } : {}) }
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
  if (name in projects) throw new ProjectError(`project ${name} already exists`);
  const entry: Record<string, unknown> = { ...raw };
  if (!Object.keys(projects).length) entry.default = true;
  else delete entry.default; // moving the default is setDefaultProject's job
  return writeEntry(cfg, projects, name, entry, opts.token);
}

/** Validate *entry*, store it as *name* and its token (only when the site has none). */
function writeEntry(
  cfg: GlobalConfig,
  projects: Record<string, any>,
  name: string,
  entry: Record<string, unknown>,
  token: string | undefined,
): Project {
  const p = parse(name, entry);
  if (typeof p === "string") throw new ProjectError(`projects.${name}: ${p}`);
  // The normalized site, so the token name matches what loadProjects resolves.
  if (p.scope.site) entry.tracker = { ...(entry.tracker as object), site: p.scope.site };
  projects[name] = entry;
  save(cfg);
  if (token && p.scope.site && !siteHasToken(p.scope.site))
    writeSecret(jiraTokenName(p.scope.site), token);
  return p;
}

/** *name*'s raw entry when it is in `projects:` but does not parse (a migrated `main` with no site); else null. */
export function incompleteProject(name: string): Record<string, unknown> | null {
  const raw = (loadForWrite()["projects"] as Record<string, unknown> | undefined)?.[name];
  return isDict(raw) && typeof parse(name, raw) === "string" ? raw : null;
}

/** Replace *name*'s entry that does not parse with *entry*, as given (its default kept). */
export function completeProject(
  name: string,
  entry: Record<string, unknown>,
  opts: { token?: string } = {},
): Project {
  const cfg = loadForWrite();
  const projects = rawProjects(cfg);
  if (!isDict(projects[name]) || typeof parse(name, projects[name]) !== "string")
    throw new ProjectError(`project ${name} is not an incomplete project`);
  return writeEntry(cfg, projects, name, { ...entry }, opts.token);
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
  if (!(name in projects)) throw new ProjectError(`no project ${name}`);
  const using = workspacesUsingProject(name);
  if (using.length)
    throw new ProjectError(
      `project ${name} is used by workspace ${using.join(", ")}; close or change those first`,
    );
  const gone = parse(name, projects[name]);
  delete projects[name];
  save(cfg);
  const site = typeof gone === "string" ? undefined : gone.scope.site;
  if (site && !loadProjects(cfg).some((p) => p.scope.site === site))
    info(`No project uses ${site} now; its token ${jiraTokenName(site)} stays in secrets.env.`);
}

/** Move `default: true` to *name*. */
export function setDefaultProject(name: string): void {
  const cfg = loadForWrite();
  const projects = rawProjects(cfg);
  if (!(name in projects)) throw new ProjectError(`no project ${name}`);
  for (const [n, p] of Object.entries(projects)) {
    if (!isDict(p)) continue;
    if (n === name) p.default = true;
    else delete p.default;
  }
  save(cfg);
}
