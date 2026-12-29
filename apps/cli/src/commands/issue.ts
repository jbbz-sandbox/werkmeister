/**
 * werkmeister issue <view|update> [ref] [--json] [--attachments <dir>] [--status <name>] [--comment <text>]
 * werkmeister issue create --project <key> --type <bug|feature|task> --title <text> --body-file <path|-> [--relates <ref>]...
 *                          [--component <name>] [--blocks <ref>]... [--blocked-by <ref>]... [--no-group]
 * werkmeister issue start
 * werkmeister issue ready [--project <name>] [--json]
 * werkmeister issue search <terms...> [--project <name>] [--json]
 * werkmeister issue assign <refs...> [--to me] [--json]
 *
 * Read or update one issue in its project's issue tracker (`projects:` in the config).
 * Every call goes through `issueTracker()`, so nothing here names a tracker; with no
 * project that fits, it fails naming `werkmeister project add` or `--project`.
 *
 * view:   print the issue's briefing (`--json`: the Issue as JSON); `--attachments <dir>` also
 *         saves its attachments there (Jira; SW-964).
 * update: move its status and/or add a comment; at least one is required.
 * create: file a new issue and print its URL, then link it "relates to" each
 *         --relates ref (SW-432). --project is a Jira key, filed on the site of the project
 *         that holds it (the workspace's own first), or a project's name. Then it sets the
 *         component, ranks the issue on the project's board and may add it to an open group
 *         (SW-1588, core's issue_placement.ts); a step that fails is a warning, exit 0. Only trackers with
 *         an API path (Jira); GitHub issues are filed with `gh issue create`.
 * start:  inside a workspace, the first stage or phase began: move its issue to
 *         in progress, forward only (docs/workspace-lifecycle.md § Issue status),
 *         then fast-forward each code worktree with no commits of its own to base.
 *         Exits 0 when the tracker refuses or a fetch fails; exits 1 when no project fits the issue,
 *         naming `--project <name>` or `werkmeister project add`.
 * ready:  a project's open work in priority order: its board's ready column in
 *         board rank, else the scope's open issues (SW-104), less what is labelled for another
 *         machine when config.yaml sets next_wave.machine (SW-1577). The project is
 *         --project (a name, or a Jira key on the site of the project that holds it), else the workspace's,
 *         else its issue's Jira key (SW-1374), else the default one, else the only one. search picks
 *         its project the same way; a Jira project with no key has no backlog to read.
 * search: the project's open issues matching the words (Jira `text ~`, GitHub search), so a
 *         post-mortem comments on or relates one instead of filing a parallel ticket (SW-1312), then its
 *         `known_issues` project's, closed ones included (SW-1557).
 * assign: give each issue to the person signed in (`--to me`, the only value), reading the
 *         assignee back to verify; one held by someone else is reported, not reassigned (SW-1304).
 *
 * `ref` may be omitted inside a workspace: the issue is then read from its
 * `.werkmeister/workspace.yml` (the workspace is the folder under a configured
 * workspace root that holds CWD).
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { isFixture } from "werkmeister-core/config";
import { findWorkspaceRoot } from "werkmeister-core/gate";
import { candidateWorkspaceRoots } from "werkmeister-core/global_config";
import { issuePosition, issueStatuses, startIssue } from "werkmeister-core/issue_status";
import {
  type AssignResult,
  defaultProject,
  type Issue,
  type IssueKind,
  type IssueTrackerStrategy,
  issueBriefing,
  issueIdOf,
  issueTracker,
  type NewIssue,
  type Project,
  ProjectError,
  projectFor,
  projectOf,
  projectTracker,
  resolveProject,
  savedAttachmentPath,
} from "werkmeister-core/issue_tracker";
import { loadProjects } from "werkmeister-core/projects";
import { raw } from "werkmeister-core/reporter";
import { isForMachine, waveLabels, waveMachine } from "werkmeister-core/wave_machine";
import { loadConfigFile, readAutonomous } from "werkmeister-core/workspace_prompts";
import { listRepoWorktrees, syncToBase } from "werkmeister-core/worktrees";
import { checkCliCurrent, readWaveCommit } from "../lib/cli_currency.js";

import { error, info, success, warn } from "../lib/config.js";
import { fail, fileIssue } from "./issue_create.js";
import { searchIssues } from "./issue_search.js";

/** The update to send, or the reason the arguments are unusable. */
export function updateFromArgs(
  args: Record<string, unknown>,
): { status?: string; comment?: string } | string {
  const status = (args.status as string | null) || undefined;
  const comment = (args.comment as string | null) || undefined;
  if (!status && !comment)
    return "Nothing to update: pass --status <name> and/or --comment <text>.";
  return { status, comment };
}

const KINDS: readonly IssueKind[] = ["bug", "feature", "task"];

/** The issue to file, or the reason the arguments are unusable. `--body-file -` reads stdin. */
export function newIssueFromArgs(
  args: Record<string, unknown>,
  read: (path: string | 0) => string = (p) => fs.readFileSync(p, "utf8"),
): NewIssue | string {
  const project = ((args.project as string | null) ?? "").trim().toUpperCase();
  const type = (args.type as string | null) ?? "";
  const title = ((args.title as string | null) ?? "").trim();
  const bodyFile = (args.bodyFile as string | null) ?? "";
  if (!project) return "Pass --project <key> (the Jira project to file in).";
  if (!(KINDS as readonly string[]).includes(type))
    return `Pass --type ${KINDS.join("|")} (got '${type}').`;
  if (!title) return "Pass --title <text>.";
  if (!bodyFile) return "Pass --body-file <path> (or - for stdin).";
  let body: string;
  try {
    body = read(bodyFile === "-" ? 0 : bodyFile);
  } catch (e) {
    return `Could not read --body-file ${bodyFile}: ${(e as Error).message}`;
  }
  return { project, type: type as IssueKind, title, body };
}

/**
 * SW-1372: a relative --body-file is read from the cwd, else, when not there, from the workspace root: an
 * agent's shell can sit in a code worktree below the root, and the run's files are named from the root.
 */
export function bodyFilePath(bodyFile: string, workspace: string | null): string {
  if (!workspace || !bodyFile || bodyFile === "-" || path.isAbsolute(bodyFile)) return bodyFile;
  const fromRoot = path.join(workspace, bodyFile);
  // Never stat a path out of the workspace: the refusal must not tell whether one exists.
  if (!inside(fromRoot, workspace)) return bodyFile;
  return fs.existsSync(bodyFile) ? bodyFile : fromRoot;
}

/** *p* is *root* or under it, by its text (no symlink is followed). */
const inside = (p: string, root: string) => {
  const rel = path.relative(root, path.resolve(p));
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

/** {@link projectNamed}, or undefined when several projects hold *key*. */
function projectOfKey(key: string): Project | undefined {
  try {
    return projectNamed(key);
  } catch (e) {
    if (e instanceof ProjectError) return undefined;
    throw e;
  }
}

/**
 * SW-815: an autonomous workspace's `issue create` is pre-approved, so it files only in its own issue's
 * project and posts only a file inside the workspace: no stdin, no path out of it (a symlink is resolved).
 * SW-1443: with no issue, in its workspace's project (projectFor).
 * SW-1460: no file under a dot-path (`.env.<service>` holds secrets, `.werkmeister/`, `.git/`).
 * SW-1557: that project's `known_issues` key is accepted too. *site* is the Jira site the issue would be
 * filed on: a key can exist on two sites, so it must be the project's own.
 * Null when the call may go ahead; a person's workspace is not limited.
 */
export function unattendedCreateRefusal(
  args: Record<string, unknown>,
  workspace: string | null,
  site?: string,
): string | null {
  if (!workspace || !readAutonomous(workspace)) return null;
  const cfg = loadConfigFile(workspace, null);
  const issueKey = issueIdOf(cfg).split("-")[0]?.toUpperCase() ?? "";
  const name = projectOf(cfg);
  // The shared resolver picks it (named, else the default, else the only project), so the order cannot drift.
  // The pre-approved `issue create --project` rule (SW-1460, hooks_gen) asks it the same question.
  const mine = projectFor({ project: name }) ?? undefined;
  const own = issueKey || (mine?.scope.project?.toUpperCase() ?? "");
  const project = String(args.project ?? "")
    .trim()
    .toUpperCase();
  const whose = issueKey ? "its own issue's project" : "its project";
  // A project: with no Jira key is said so, by its cause, not "none set".
  const unset = !name
    ? "none set"
    : mine
      ? `workspace.yml project: '${name}' has no Jira key in projects:`
      : `workspace.yml project: '${name}' is not in projects:`;
  // The lookup `--project <own>` gets; it drops knownIssues from a project that is only the key's fallback.
  const home = projectOfKey(own);
  const ki = home?.knownIssues;
  const keys = [own, ...(ki ? [ki] : [])];
  const allowed = ki ? `${own}, or its known issues in ${ki}` : own;
  if (!own || !keys.includes(project))
    return `An autonomous workspace files only in ${whose} (${allowed || unset}), not '${project}'.`;
  // Several projects can hold the key: on one site it is still the same Jira project.
  const holders = home ? [home] : loadProjects().filter((p) => p.scope.project === own);
  const sites = [...new Set(holders.map((p) => p.scope.site))];
  if (site && (sites.length !== 1 || sites[0] !== site))
    return `An autonomous workspace files only on its own project's Jira site (${sites.length === 1 ? sites[0] : `projects on more than one site hold ${own}`}), not ${site}.`;
  // SW-1460: a link writes on the linked issue too, so only to issues in the same project.
  const linked = ["relates", "blocks", "blockedBy"].flatMap(
    (k) => (args[k] as string[] | undefined) ?? [],
  );
  const foreign = linked.find((k) => !keys.includes(String(k).trim().toUpperCase().split("-")[0]));
  if (foreign !== undefined)
    return `An autonomous workspace links only to issues in ${whose} (${allowed}), not '${foreign}'.`;
  const bodyFile = String(args.bodyFile ?? "");
  const outside = `An autonomous workspace's --body-file must be a file inside the workspace, not '${bodyFile}'.`;
  // SW-1036: refused on purpose (SW-815): the pre-approved `issue create --relates` rule would let stdin carry any host file.
  if (bodyFile === "-")
    return `${outside} Stdin is refused here: write the body to a file in the workspace.`;
  if (!bodyFile) return outside;
  try {
    const real = fs.realpathSync(path.resolve(bodyFile));
    const root = fs.realpathSync(workspace);
    if (!real.startsWith(`${root}${path.sep}`)) return outside;
    const rel = path.relative(root, real);
    return rel.split(path.sep).some((s) => s.startsWith("."))
      ? `An autonomous workspace's --body-file may not be under a dot-path ('${rel}'): it can hold secrets. Write the body to a plain file in the workspace.`
      : null;
  } catch {
    const missing = inside(bodyFile, workspace) && !fs.existsSync(bodyFile);
    return missing ? `${outside} No file at ${path.resolve(bodyFile)}.` : outside;
  }
}

type AttachmentLine = { level: "success" | "info" | "error"; text: string };

/**
 * Saves each of *issue*'s attachments into *dir*. A failed one is reported and the rest still
 * saved (SW-1296); one an earlier run saved as `<id>-name` is named, not downloaded again.
 */
export async function saveAttachments(
  tracker: Pick<IssueTrackerStrategy, "label" | "downloadAttachment">,
  issue: Pick<Issue, "ref" | "attachments">,
  dir: string,
): Promise<AttachmentLine[]> {
  if (!tracker.downloadAttachment)
    return [
      {
        level: "error",
        text: `${tracker.label} issues have no attachments; files are linked in the body.`,
      },
    ];
  if (!issue.attachments?.length)
    return [{ level: "info", text: `${issue.ref} has no attachments.` }];
  const lines: AttachmentLine[] = [];
  for (const a of issue.attachments) {
    const earlier = savedAttachmentPath(dir, a);
    if (earlier) {
      lines.push({ level: "info", text: `Already saved ${earlier}` });
      continue;
    }
    try {
      lines.push({ level: "success", text: `Saved ${await tracker.downloadAttachment(a, dir)}` });
    } catch (e) {
      lines.push({
        level: "error",
        text: `Could not save ${a.filename} from ${issue.ref}: ${(e as Error).message}`,
      });
    }
  }
  return lines;
}

async function ready(args: Record<string, unknown>): Promise<void> {
  const project = projectFrom(args);
  let machine: string | null;
  try {
    machine = waveMachine();
  } catch (e) {
    fail(`${(e as Error).message} (config.yaml; see werkmeister machine config --check)`);
  }
  let issues: Issue[];
  try {
    issues = await projectTracker(project).listReady(project.board);
  } catch (e) {
    fail(`Could not list ready work in ${project.name}: ${(e as Error).message}`);
  }
  // Leave out what the project's statuses place past new, e.g. a GitHub `status: in progress` label:
  // another workspace holds it, maybe on another machine (SW-1320). A GitHub board's card stays in its
  // ready column after that claim (SW-1323); a Jira claim moves the issue out of the column itself.
  if (!project.board || project.tracker === "github") {
    // A Jira key with no projects: entry has the default project's statuses.
    const configured = loadProjects().some((p) => p.name === project.name);
    const s = issueStatuses(configured ? { project: project.name } : undefined);
    // Only GitHub keeps a status in a label: a Jira label named like one (`done`) says nothing.
    const position = (i: Issue) =>
      issuePosition(project.tracker === "jira" ? { ...i, labels: undefined } : i, s);
    issues = issues.filter((i) => position(i) === 0);
  }
  if (machine) {
    const others = issues.filter((i) => !isForMachine(i, machine));
    issues = issues.filter((i) => isForMachine(i, machine));
    // On stderr, so --json stays clean. Naming the labels also shows up a mistyped one.
    if (others.length)
      raw(
        `Left out ${others.length} labelled for another machine (${[...new Set(others.flatMap(waveLabels))].sort().join(", ")})\n`,
        "stderr",
      );
  }
  if (args.json) console.log(JSON.stringify(issues, null, 2));
  else if (!issues.length) success(`Nothing ready in ${project.name}.`);
  else for (const i of issues) console.log(`${i.ref}  ${i.status ?? ""}  ${i.title ?? ""}`);
}

const JIRA_KEY = /^[A-Z][A-Z0-9]+$/;

/**
 * SW-1375: a `projects:` name, else the Jira project that holds key *name*: the workspace's own project when it
 * names the key (as its own or its `known_issues`), or is a catch-all and no project names it; else the one resolveProject picks for `<KEY>-1`,
 * with its scope narrowed to the key. Undefined when no Jira project fits; two scopes holding it throw
 * ProjectError asking for --project <name>. Search, ready and create share this lookup.
 */
function projectNamed(name: string): Project | undefined {
  const projects = loadProjects();
  const named = projects.find((p) => p.name === name);
  const key = name.trim().toUpperCase();
  // The key goes into JQL, so only a key's shape is taken.
  if (named || !JIRA_KEY.test(key)) return named;
  const workspace = findWorkspaceRoot(process.cwd(), candidateWorkspaceRoots());
  const own = workspace === null ? "" : projectOf(loadConfigFile(workspace, null));
  // The workspace's own project first, but its catch-all never beats a project that names the key.
  const specific = projects.some((p) => p.tracker === "jira" && p.scope.project === key);
  let host = projects.find(
    (p) =>
      p.name === own &&
      p.tracker === "jira" &&
      (p.scope.project === key || p.knownIssues === key || (!p.scope.project && !specific)),
  );
  if (!host) {
    try {
      host = resolveProject({ text: `${key}-1` });
    } catch (e) {
      if (!(e instanceof ProjectError) || e.ambiguous) throw e;
    }
  }
  if (host?.tracker !== "jira") return undefined;
  if (host.scope.project === key) return host;
  const narrowed = { ...host, scope: { ...host.scope, project: key } };
  // A catch-all's settings cover every key but its known-issues one.
  if (!host.scope.project && host.knownIssues !== key) return narrowed;
  // Another key's issues don't belong on the host's board, in its groups or its components (SW-1557).
  return {
    ...narrowed,
    board: undefined,
    groupCap: undefined,
    knownIssues: undefined,
    repos: [],
  };
}

/**
 * The tracker of a ref the caller gave: the workspace's own project for one of its known issues, as projectNamed
 * picks it, so what `search` finds and `create` files can be read and closed; else the project whose scope holds it.
 */
function trackerOfRef(text: string): IssueTrackerStrategy {
  const workspace = findWorkspaceRoot(process.cwd(), candidateWorkspaceRoots());
  const own = workspace === null ? "" : projectOf(loadConfigFile(workspace, null));
  const p = own ? loadProjects().find((o) => o.name === own && o.knownIssues) : undefined;
  const tracker = p && projectTracker(p);
  return tracker?.parseRef(text)?.startsWith(`${p?.knownIssues}-`)
    ? tracker
    : issueTracker({ text });
}

/** --project (a projects: name or a Jira key), else the workspace's project, else the default or only one; fails naming the choices. */
function projectFrom(args: Record<string, unknown>) {
  const projects = loadProjects();
  const workspace = findWorkspaceRoot(process.cwd(), candidateWorkspaceRoots());
  const cfg = workspace === null ? null : loadConfigFile(workspace, null);
  // SW-1374: else the Jira key of the workspace's own issue, for a machine with no projects: entry.
  const issueKey = /^([A-Z][A-Z0-9]+)-\d+$/i.exec(issueIdOf(cfg))?.[1] ?? "";
  // Only a key that names a project: otherwise the default or only project, as before.
  const ownKey = issueKey && projectNamed(issueKey) ? issueKey : "";
  const name = (args.project as string | null) || projectOf(cfg) || ownKey;
  const project = name
    ? projectNamed(name)
    : (defaultProject() ?? (projects.length === 1 ? projects[0] : undefined));
  const names = projects.map((p) => p.name).join(", ");
  const choices = projects.length ? ` (one of: ${names})` : "";
  if (!project)
    fail(
      name
        ? `no project '${name}'${choices}; add it with werkmeister project add`
        : projects.length
          ? `no default project${choices}; pass --project <name>`
          : "this machine has no projects; add one with werkmeister project add",
    );
  return project;
}

async function search(args: Record<string, unknown>): Promise<void> {
  const terms = String(args.ref ?? "").trim();
  if (!terms) fail("give the words to search for: werkmeister issue search <terms...>");
  return searchIssues(projectFrom(args), terms, !!args.json);
}

/**
 * SW-1304: assign each ref to the person signed in. One held by someone else is reported and left alone.
 * Every ref is parsed before the first write, so a typo never leaves half a wave assigned.
 */
async function assign(args: Record<string, unknown>): Promise<void> {
  const to = String(args.to ?? "me");
  if (to !== "me") fail(`--to takes only 'me' (got '${to}').`);
  const texts = String(args.ref ?? "")
    .split(/\s+/)
    .filter(Boolean);
  if (!texts.length) fail("give the issues to assign: werkmeister issue assign <ref...>");
  const targets = texts.map((text) => {
    const tracker = trackerOfRef(text);
    const ref = tracker.parseRef(text);
    if (!ref) fail(`'${text}' is not a ${tracker.label} issue ID (e.g. ${tracker.refExample}).`);
    if (!tracker.assignIssue) fail(`${tracker.label} issues cannot be assigned from here.`);
    return { ref, assignIssue: tracker.assignIssue.bind(tracker) };
  });
  const results: AssignResult[] = [];
  let failed = false;
  for (const { ref, assignIssue } of targets) {
    try {
      results.push(await assignIssue(ref));
    } catch (e) {
      failed = true;
      error(`Could not assign ${ref}: ${(e as Error).message}`);
    }
  }
  if (args.json) console.log(JSON.stringify(results, null, 2));
  else
    for (const r of results)
      if (r.outcome === "kept") warn(`${r.ref} is held by ${r.assignee}; left alone.`);
      else if (r.outcome === "already") info(`${r.ref} is already yours.`);
      else success(`Assigned ${r.ref} to you.`);
  if (failed) process.exit(1);
}

export async function run(args: Record<string, unknown>): Promise<void> {
  if (args.action === "ready") return ready(args);
  if (args.action === "assign") return assign(args);
  if (args.action === "search") return search(args);
  if (args.action === "create") {
    // --project is a Jira key, or a project's name (its key): it files on the site of the project that holds it (SW-104).
    const given = String(args.project ?? "").trim();
    const named = given ? projectNamed(given) : undefined;
    if (given && !named?.scope.project)
      fail(
        named
          ? `project ${named.name} has no Jira key; pass --project <KEY>.`
          : `no Jira project holds ${given.toUpperCase()}; add one with werkmeister project add.`,
      );
    if (named?.scope.project) args.project = named.scope.project;
    const tracker = named ? projectTracker(named) : issueTracker();
    if (!tracker.createIssue)
      fail(
        `${tracker.label} issues are filed with its own CLI: gh issue create -R <owner>/<repo>.`,
      );
    const workspace = findWorkspaceRoot(process.cwd(), candidateWorkspaceRoots());
    const bodyFile = bodyFilePath((args.bodyFile as string | null) ?? "", workspace);
    const refusal = unattendedCreateRefusal({ ...args, bodyFile }, workspace, named?.scope.site);
    if (refusal) fail(refusal);
    const issue = newIssueFromArgs({ ...args, bodyFile });
    if (typeof issue === "string") fail(issue);
    return fileIssue(args, issue, tracker, named, workspace);
  }
  if (args.action === "start") {
    const workspace = findWorkspaceRoot(process.cwd(), candidateWorkspaceRoots());
    if (workspace === null)
      fail("Not inside a workspace — run this from a workspace folder or below.");
    // SW-1309: a plain folder has no record branch; starting work there loses the run's outputs at close.
    if (!fs.existsSync(path.join(workspace, ".git")))
      fail(
        `${workspace} is not a git repository, so this run's record has no branch. It was made with no workspace repo clone: run \`werkmeister machine setup\`, then make a new workspace.`,
      );
    // SW-1085: a ref starts that issue; --attach first records it as the workspace's own, with no init rerun.
    const ref = args.ref
      ? (issueTracker({ text: String(args.ref) }).parseRef(String(args.ref)) ?? String(args.ref))
      : null;
    if (args.attach && !ref)
      fail("--attach needs the issue to attach: werkmeister issue start <ref> --attach");
    if (ref && args.attach) {
      // Loaded here: the other issue actions never need init's module.
      const { writeWorkspaceConfig } = await import("werkmeister-core/workspace_init");
      writeWorkspaceConfig(workspace, { issue_id: ref });
      success(`Attached ${ref} as this workspace's issue (.werkmeister/workspace.yml).`);
    }
    const line =
      (await startIssue(
        workspace,
        undefined,
        undefined,
        ref && !args.attach ? [ref] : undefined,
      )) || "left as is (no in_progress status configured)";
    (line.includes("not moved") || line === "no issue" ? warn : success)(`Issue: ${line}`);
    for (const r of syncToBase(await listRepoWorktrees(workspace)))
      (r.ok ? success : warn)(`Worktree: ${r.text}`);
    // SW-1280: the check asks the real GitHub or npm.
    if (isFixture()) return info("CLI: not checked in a fixture run");
    // SW-1293: the wave applies only while it runs; an unreadable workspaces root keeps it.
    const waveOpen = readWaveCommit()
      ? await (await import("werkmeister-core")).waveRunning().catch(() => true)
      : true;
    const cli = checkCliCurrent({ waveOpen });
    (cli.current === true ? success : warn)(`CLI: ${cli.text}`);
    return;
  }
  const update = args.action === "update" ? updateFromArgs(args) : null;
  if (typeof update === "string") fail(update);

  let text = (args.ref as string | null) ?? "";
  let project = "";
  if (!text) {
    const workspace = findWorkspaceRoot(process.cwd(), candidateWorkspaceRoots());
    if (workspace === null) {
      fail("No issue given and not inside a workspace.");
    }
    const cfg = loadConfigFile(workspace, null);
    text = issueIdOf(cfg);
    project = projectOf(cfg);
    if (!text)
      fail(
        "No issue given and this workspace has no issue (issue_id in .werkmeister/workspace.yml).",
      );
  }
  const tracker = args.ref ? trackerOfRef(text) : issueTracker({ project, text });
  const ref = tracker.parseRef(text);
  if (!ref) fail(`'${text}' is not a ${tracker.label} issue ID (e.g. ${tracker.refExample}).`);

  if (update) {
    try {
      await tracker.updateIssue(ref, update);
    } catch (e) {
      fail(`Could not update ${ref}: ${(e as Error).message}`);
    }
    const what = [
      update.status && `status → ${update.status}`,
      update.comment && "comment added",
    ].filter(Boolean);
    success(`Updated ${ref}: ${what.join(", ")}.`);
    return;
  }

  const why: string[] = [];
  const issue = await tracker.fetchIssue(ref, why, { withParent: true });
  if (!issue)
    fail(`Could not read ${ref} from ${tracker.label}${why.length ? `: ${why.join("; ")}` : ""}.`);
  console.log(args.json ? JSON.stringify(issue, null, 2) : issueBriefing(issue, { full: true }));
  const dir = args.attachments as string | null;
  if (!dir) return;
  const lines = await saveAttachments(tracker, issue, dir);
  for (const l of lines) ({ success, info, error })[l.level](l.text);
  if (lines.some((l) => l.level === "error")) process.exit(1);
}
