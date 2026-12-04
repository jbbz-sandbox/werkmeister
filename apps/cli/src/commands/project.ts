/**
 * werkmeister project list [--json]
 * werkmeister project add [name] [--jira-site <site> --email <email> --key <KEY> | --github-org <org> --repo <owner/repo>...]
 *                         [--board-id <id> --ready <column>] [--default]
 * werkmeister project remove <name>
 * werkmeister project default <name>
 * werkmeister project env <name>
 *
 * The projects under `projects:` in ~/.werkmeister/config.yaml (projects.ts). `add` asks for what
 * its flags leave out; with no tracker flag it is the whole interactive flow (`interactiveAdd`, which
 * `machine setup` runs too). A Jira site's API token is asked once per site, checked with a live
 * GET /rest/api/3/myself, and only then saved, to secrets.env.
 */

import { writeSecret } from "werkmeister-core/global_config";
import { ProjectError } from "werkmeister-core/issue_tracker";
import { jiraCredsFor, missingJiraAuth } from "werkmeister-core/jira_auth";
import { jiraMyselfAs } from "werkmeister-core/jira-rest";
import {
  jiraTokenName,
  loadProjects,
  normalizeSite,
  parse,
  projectRow,
} from "werkmeister-core/projects";
import {
  addProject,
  completeProject,
  incompleteProject,
  type ProjectFields,
  projectRaw,
  removeProject,
  setDefaultProject,
  siteEmail,
  siteHasToken,
} from "werkmeister-core/projects_write";
import { success, warn } from "../lib/config.js";
import { prompt } from "../lib/wizard.js";

function find(name: string) {
  const p = loadProjects().find((x) => x.name === name);
  if (!p) throw new ProjectError(`no project ${name}; see them with: werkmeister project list`);
  return p;
}

/** POSIX single quotes: nothing inside expands; an embedded ' closes, escapes and reopens. */
const shellQuote = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;

/** Sign in to *site* with *token*; throws, naming the command, when there is none or Jira refuses it. */
async function checkToken(name: string, site: string, email: string, token: string | undefined) {
  if (!token)
    throw new ProjectError(
      `no token given, nothing saved; create one at https://id.atlassian.com/manage-profile/security/api-tokens and run: werkmeister project add ${name}`,
    );
  try {
    await jiraMyselfAs({ baseUrl: site, email, token });
  } catch (e) {
    throw new ProjectError(
      `Jira refused ${email} on ${site} (${(e as Error).message}), nothing saved; check the token and run: werkmeister project add ${name}`,
    );
  }
}

/** Add a project from *a*'s flags, asking for the rest. Its name, or null when no name is given. */
async function add(a: Record<string, unknown>): Promise<string | null> {
  const name = (a.name as string) || (await prompt("Project name, e.g. acme (blank to cancel)"));
  if (!name) return null;
  const existing = loadProjects().find((p) => p.name === name);
  if (existing) {
    // An existing Jira project whose site lost (or never had) its token: store the token, nothing else.
    const site = existing.scope.site;
    if (!site || siteHasToken(site))
      throw new ProjectError(
        `project ${name} already exists; see it with: werkmeister project list`,
      );
    const token = await prompt(`Jira API token for ${site}`, "", { secret: true });
    await checkToken(name, site, existing.scope.email as string, token);
    writeSecret(jiraTokenName(site), token);
    success(`Saved the Jira API token for ${site} (project ${name}).`);
    return name;
  }
  const incomplete = incompleteProject(name);
  if (incomplete) return complete(name, incomplete, a);
  const repos = (a.repo as string[] | undefined) ?? [];
  const flagged = Boolean(a.jiraSite || a.githubOrg || repos.length);
  const tracker = a.jiraSite
    ? "jira"
    : flagged
      ? "github"
      : (await prompt("Issue tracker: jira or github", "jira")).trim().toLowerCase();
  const f: ProjectFields = { boardId: a.boardId as string, ready: a.ready as string };
  let token: string | undefined;
  if (tracker === "jira") {
    const site = normalizeSite(
      (a.jiraSite as string) || (await prompt("Jira site, e.g. acme.atlassian.net")),
    );
    if (!site)
      throw new ProjectError(
        `that is not a Jira site; run: werkmeister project add ${name} --jira-site <acme.atlassian.net>`,
      );
    const known = siteEmail(site);
    f.jiraSite = site;
    f.email =
      (a.email as string) ||
      (flagged && known) ||
      (await prompt("Jira account email", known ?? ""));
    f.key =
      (a.key as string) ??
      (flagged ? "" : await prompt("Jira project key, e.g. SW (blank: the whole site)"));
    if (!siteHasToken(site))
      token = await prompt(`Jira API token for ${site}`, "", { secret: true });
  } else if (tracker === "github") {
    f.githubOrg =
      (a.githubOrg as string) ?? (flagged ? "" : await prompt("GitHub org (blank: none)"));
    f.repos = flagged
      ? repos
      : (await prompt("Repos as owner/repo, comma-separated (blank: none)"))
          .split(",")
          .map((r) => r.trim())
          .filter(Boolean);
  } else {
    throw new ProjectError(`no tracker ${tracker}; run: werkmeister project add ${name}`);
  }
  if (!flagged && !f.boardId) {
    f.boardId = await prompt("Board id (blank: none)");
    if (f.boardId) f.ready = await prompt("Board column that means ready to start");
  }
  const raw = projectRaw(f);
  // Checked before the token goes to Jira, so a typo doesn't cost a sign-in.
  const bad = parse(name, raw);
  if (typeof bad === "string")
    throw new ProjectError(`projects.${name}: ${bad}; run: werkmeister project add ${name}`);
  if (tracker === "jira" && !siteHasToken(f.jiraSite as string))
    await checkToken(name, f.jiraSite as string, f.email as string, token);
  const p = addProject(name, raw, { token });
  if (a.default) setDefaultProject(name);
  success(`Added project ${name}${p.default || a.default ? " (the default)" : ""}.`);
  return name;
}

/**
 * Fill in a project that is in the config but does not parse (a migrated `main` with no site):
 * ask only for what is missing, keep the rest (key, board, issue_statuses, default).
 */
async function complete(
  name: string,
  raw: Record<string, unknown>,
  a: Record<string, unknown>,
): Promise<string> {
  const t = { ...((raw.tracker ?? {}) as Record<string, unknown>) };
  let token: string | undefined;
  if (t.id === "jira") {
    const site =
      normalizeSite(String(t.site ?? "")) ??
      normalizeSite((a.jiraSite as string) || (await prompt("Jira site, e.g. acme.atlassian.net")));
    if (!site)
      throw new ProjectError(
        `that is not a Jira site; run: werkmeister project add ${name} --jira-site <acme.atlassian.net>`,
      );
    t.site = site;
    if (!String(t.email ?? "").includes("@"))
      t.email = (a.email as string) || (await prompt("Jira account email", siteEmail(site) ?? ""));
    if (t.project === undefined) {
      const key =
        (a.key as string) ?? (await prompt("Jira project key, e.g. SW (blank: the whole site)"));
      if (key) t.project = key;
    }
  }
  const entry = { ...raw, tracker: t };
  const bad = parse(name, entry);
  if (typeof bad === "string")
    throw new ProjectError(
      `projects.${name}: ${bad}; fix it in config.yaml, or remove it with: werkmeister project remove ${name}`,
    );
  if (t.id === "jira" && !siteHasToken(t.site as string)) {
    token = await prompt(`Jira API token for ${t.site}`, "", { secret: true });
    await checkToken(name, t.site as string, t.email as string, token);
  }
  completeProject(name, entry, { token });
  success(`Completed project ${name}.`);
  return name;
}

/** The interactive `project add`, for `machine setup`: the added project's name, or null when cancelled. */
export const interactiveAdd = (): Promise<string | null> => add({});

export async function run(a: Record<string, unknown>): Promise<void> {
  const name = a.name as string;
  switch (a.action) {
    case "list": {
      const rows = loadProjects().map(projectRow);
      if (a.json) return void console.log(JSON.stringify(rows, null, 2));
      if (!rows.length)
        return void console.log("No projects; add one with: werkmeister project add");
      for (const r of rows)
        console.log(
          [
            `${r.name}${r.default ? " (default)" : ""}`.padEnd(24),
            r.tracker.padEnd(7),
            (r.site ?? r.org ?? "-").padEnd(32),
            r.key ?? r.repos?.join(",") ?? "-",
            r.board ? `board ${r.board.id} (${r.board.ready})` : "",
          ]
            .join("  ")
            .trimEnd(),
        );
      return;
    }
    case "add":
      await add(a);
      return;
    case "remove": {
      // An incomplete project (the main migration leaves) is removable too, as the add message says.
      const raw = incompleteProject(name);
      const wasDefault = raw ? raw.default === true : find(name).default;
      removeProject(name);
      success(`Removed project ${name}.`);
      const left = loadProjects();
      if (wasDefault && left.length)
        warn(
          `No project is the default now; pick one with: werkmeister project default ${left[0].name}`,
        );
      return;
    }
    case "default": {
      const incomplete = !!incompleteProject(name);
      if (!incomplete) find(name);
      setDefaultProject(name);
      success(`${name} is the default project.`);
      if (incomplete)
        warn(`project ${name} is incomplete; finish it with: werkmeister project add ${name}`);
      return;
    }
    case "env": {
      const p = find(name);
      if (p.tracker !== "jira")
        throw new ProjectError(
          `project ${name} tracks GitHub issues, which sign in through gh; run: gh auth login`,
        );
      const c = jiraCredsFor(p.scope);
      if (!c) throw new ProjectError(missingJiraAuth(name, p.scope.site));
      console.log(`export JIRA_BASE_URL=${shellQuote(c.baseUrl)}`);
      console.log(`export JIRA_EMAIL=${shellQuote(c.email)}`);
      console.log(`export JIRA_API_TOKEN=${shellQuote(c.token)}`);
    }
  }
}
