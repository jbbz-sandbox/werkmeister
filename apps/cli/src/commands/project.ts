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
 * GET /rest/api/3/myself, and only then saved, to secrets.env. With no name, `add` offers the
 * organization's shared projects this person hasn't completed, and asks those only for what is missing.
 */

import { load, writeSecret } from "werkmeister-core/global_config";
import { ProjectError } from "werkmeister-core/issue_tracker";
import { type JiraCreds, jiraCredsFor, missingJiraAuth } from "werkmeister-core/jira_auth";
import {
  type JiraBoard,
  jiraBoardColumnsAs,
  jiraBoardsAs,
  jiraMyselfAs,
} from "werkmeister-core/jira-rest";
import {
  effectiveEntry,
  incompleteNames,
  jiraTokenName,
  loadProjects,
  mergeEntry,
  normalizeSite,
  parse,
  projectRow,
  sharedBase,
  sharedProjects,
} from "werkmeister-core/projects";
import {
  addProject,
  completeProject,
  incompleteProject,
  isSharedProject,
  type ProjectFields,
  projectRaw,
  removeProject,
  setDefaultProject,
  siteEmail,
  siteHasToken,
} from "werkmeister-core/projects_write";
import { Colors, info, success, warn } from "../lib/config.js";
import { prompt, promptOne } from "../lib/wizard.js";
import { remember, withBack } from "../lib/wizard_back.js";
import { configProblems } from "./config.js";

const READY_LABEL = "Board column that means ready to start";
const NO_BOARD = "none";

type BoardFields = Pick<ProjectFields, "boardId" | "ready">;

/** Today's typed questions: the fallback when Jira can't list the boards, and GitHub's only form. */
async function typedBoard(): Promise<BoardFields> {
  const boardId = await prompt("Board id (blank: none)");
  return boardId ? { boardId, ready: await prompt(READY_LABEL) } : {};
}

/** Pick a board and its ready column from what Jira lists for *key* (SW-924), so nobody looks up ids. */
async function pickBoard(
  name: string,
  creds: JiraCreds,
  site: string,
  key: string,
): Promise<BoardFields> {
  let boards: JiraBoard[];
  try {
    boards = await remember("boards", () => jiraBoardsAs(creds, key));
  } catch (e) {
    warn(`Could not list the boards on ${site} (${(e as Error).message}); type the id instead.`);
    return typedBoard();
  }
  if (!boards.length) {
    info(`No boards on ${site}${key ? ` for ${key}` : ""}.`);
    return typedBoard();
  }
  const labels = Object.fromEntries(boards.map((b) => [b.id, `${b.id}  ${b.name} (${b.type})`]));
  // Printed as well as offered: piped stdin gets no picker, only a typed answer.
  for (const l of Object.values(labels)) info(`  ${l}`);
  const boardId = await promptOne(
    {
      key: "board",
      label: "Board id (blank: none)",
      labels: { ...labels, [NO_BOARD]: "No board" },
    },
    "",
    [...Object.keys(labels), NO_BOARD],
  );
  if (!boardId || boardId === NO_BOARD) return {};
  let columns: string[] = [];
  try {
    columns = await remember("board columns", () => jiraBoardColumnsAs(creds, boardId));
  } catch (e) {
    warn(`Could not read board ${boardId}'s columns (${(e as Error).message}); type it instead.`);
  }
  if (!columns.length) return { boardId, ready: await prompt(READY_LABEL) };
  info(`  columns: ${columns.join(", ")}`);
  for (;;) {
    const answer = await promptOne({ key: "ready", label: READY_LABEL }, "", columns);
    // Blank ends the loop: piped stdin at EOF answers blank forever.
    if (!answer)
      throw new ProjectError(
        `no ready column picked for board ${boardId}, nothing saved; run: werkmeister project add ${name}`,
      );
    // `issue ready` matches the column case-insensitively; store Jira's spelling.
    const ready = columns.find((c) => c.toLowerCase() === answer.toLowerCase());
    if (ready) return { boardId, ready };
    warn(`${answer} is not a column of board ${boardId} (it has: ${columns.join(", ")})`);
  }
}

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
    await remember("sign-in", () => jiraMyselfAs({ baseUrl: site, email, token }));
  } catch (e) {
    throw new ProjectError(
      `Jira refused ${email} on ${site} (${(e as Error).message}), nothing saved; check the token and run: werkmeister project add ${name}`,
    );
  }
}

const NAME_LABEL = "Project name, e.g. acme (blank to cancel)";

/** Pick one of the shared projects still to complete, or type another name. */
async function askName(): Promise<string> {
  const shared = incompleteNames().filter(isSharedProject);
  if (!shared.length) return prompt(NAME_LABEL);
  // Printed as well as offered: piped stdin gets no picker, only a typed answer.
  info(`Shared projects to complete: ${shared.join(", ")}`);
  return promptOne({ key: "name", label: NAME_LABEL }, "", shared);
}

/** Add a project from *a*'s flags, asking for the rest. Its name, or null when no name is given. */
async function add(a: Record<string, unknown>, { check = true } = {}): Promise<string | null> {
  const name = (a.name as string) || (await askName());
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
    // Creds, not only a stored token: a JIRA_BASE_URL override for the site counts, as on every other Jira call.
    if (!jiraCredsFor({ site, email: f.email }))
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
  // Checked before the token goes to Jira, so a typo doesn't cost a sign-in.
  const validate = () => {
    const bad = parse(name, projectRaw(f));
    if (typeof bad === "string")
      throw new ProjectError(`projects.${name}: ${bad}; run: werkmeister project add ${name}`);
  };
  const site = f.jiraSite as string;
  const email = f.email as string;
  let signedIn = false;
  if (!flagged && !f.boardId) {
    if (tracker === "jira") {
      validate();
      // The board lookup needs a working sign-in, so the token is checked first here.
      if (!jiraCredsFor({ site, email })) {
        await checkToken(name, site, email, token);
        signedIn = true;
      }
      const creds = jiraCredsFor({ site, email }) ?? { baseUrl: site, email, token: token ?? "" };
      Object.assign(f, await pickBoard(name, creds, site, f.key ?? ""));
    } else Object.assign(f, await typedBoard());
  }
  validate();
  if (tracker === "jira" && !signedIn && !jiraCredsFor({ site, email }))
    await checkToken(name, site, email, token);
  const p = addProject(name, projectRaw(f), { token });
  if (a.default) setDefaultProject(name);
  success(`Added project ${name}${p.default || a.default ? " (the default)" : ""}.`);
  if (check) await reportCheck(name);
  return name;
}

/** Print what `machine config --check` reports after *name* is written; the project stays saved either way. */
async function reportCheck(name: string): Promise<void> {
  const problems = await configProblems(load());
  if (!problems.length) {
    success("config.yaml passes `werkmeister machine config --check`.");
    return;
  }
  for (const problem of problems) console.log(`${Colors.RED}✗ ${problem}${Colors.RESET}`);
  warn(
    `Project ${name} is saved; \`werkmeister machine config --check\` reports the problems above.`,
  );
}

/**
 * Fill in a project that does not parse (a migrated `main` with no site, a shared project with no
 * email): ask only for what is missing, keep the rest (key, board, issue_statuses, default). On a
 * shared project, *a*'s flags override its shared fields.
 */
async function complete(
  name: string,
  raw: Record<string, unknown>,
  a: Record<string, unknown>,
): Promise<string> {
  const all = sharedProjects();
  const shared = sharedBase(name, raw, all) !== undefined;
  const mine = (
    shared ? mergeEntry(raw, projectRaw({ ...a, repos: a.repo } as ProjectFields, true)) : raw
  ) as Record<string, unknown>;
  const t = { ...((mine.tracker ?? {}) as Record<string, unknown>) };
  const entry = { ...mine, tracker: t };
  const merged = effectiveEntry(name, entry, all) as { tracker: Record<string, unknown> };
  let token: string | undefined;
  let site: string | null = null;
  if (merged.tracker.id === "jira") {
    site =
      normalizeSite(String(merged.tracker.site ?? "")) ??
      normalizeSite((a.jiraSite as string) || (await prompt("Jira site, e.g. acme.atlassian.net")));
    if (!site)
      throw new ProjectError(
        `that is not a Jira site; run: werkmeister project add ${name} --jira-site <acme.atlassian.net>`,
      );
    t.site = site;
    if (!String(t.email ?? "").includes("@"))
      t.email = (a.email as string) || (await prompt("Jira account email", siteEmail(site) ?? ""));
    // A shared project with no key covers the whole site on purpose.
    if (t.project === undefined && !shared) {
      const key =
        (a.key as string) ?? (await prompt("Jira project key, e.g. SW (blank: the whole site)"));
      if (key) t.project = key;
    }
  }
  const bad = parse(name, effectiveEntry(name, entry, all));
  if (typeof bad === "string")
    throw new ProjectError(
      shared
        ? `projects.${name}: ${bad}; fix it in ${all.file} or in config.yaml`
        : `projects.${name}: ${bad}; fix it in config.yaml, or remove it with: werkmeister project remove ${name}`,
    );
  const signedIn =
    site && (siteHasToken(site) || (shared && jiraCredsFor({ site, email: t.email as string })));
  if (site && !signedIn) {
    token = await prompt(`Jira API token for ${site}`, "", { secret: true });
    await checkToken(name, site, t.email as string, token);
  }
  completeProject(name, entry, { token });
  if (shared && a.default) setDefaultProject(name);
  success(`Completed project ${name}.`);
  return name;
}

/**
 * The interactive `project add`, for `machine setup`: the added project's name, or null when cancelled.
 * No config check: setup writes env.sh and the rest at its end, which the check would flag mid-setup.
 */
export const interactiveAdd = (): Promise<string | null> => add({}, { check: false });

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
      await withBack(() => add(a));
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
