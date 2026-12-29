/**
 * `werkmeister issue create` past its argument parsing (issue.ts): every check that can refuse, then the
 * filing, its links and its place on the board (SW-1588). Nothing is filed until every check has passed.
 */

import { loadReposConfig } from "werkmeister-core/config";
import {
  componentFor,
  componentsOf,
  namedFiles,
  type PlaceRequest,
  placeIssue,
  undeclaredDependencies,
} from "werkmeister-core/issue_placement";
import {
  type Issue,
  type IssueTrackerStrategy,
  issueIdOf,
  type NewIssue,
  type Project,
  projectOf,
} from "werkmeister-core/issue_tracker";
import { loadProjects } from "werkmeister-core/projects";
import { loadConfigFile } from "werkmeister-core/workspace_prompts";
import { error, success, warn } from "../lib/config.js";

export function fail(msg: string): never {
  error(msg);
  process.exit(1);
}

type Args = Record<string, unknown>;
type Links = Pick<PlaceRequest, "relates" | "blocks" | "blockedBy">;

/**
 * Every link flag's value is checked to be exactly one key before anything is filed, so a typo never
 * leaves an unlinked issue. parseRef alone finds a key inside "SW-29x" or "SW-1,SW-2", hence the equality.
 * Existence is not checked (SW-451).
 */
function linksFrom(args: Args, issue: NewIssue, tracker: IssueTrackerStrategy): Links {
  const keys = (flag: string, values: unknown) =>
    ((values as string[] | undefined) ?? []).map((t) => {
      const ref = tracker.parseRef(t);
      if (!ref || ref !== t.trim().toUpperCase())
        fail(`${flag} '${t}' is not a ${tracker.label} issue ID (e.g. ${tracker.refExample}).`);
      return ref;
    });
  const relates = keys("--relates", args.relates);
  const blocks = keys("--blocks", args.blocks);
  const blockedBy = keys("--blocked-by", args.blockedBy);
  if ((relates.length || blocks.length || blockedBy.length) && !tracker.linkIssue)
    fail(`${tracker.label} cannot link issues.`);
  const both = blocks.find((k) => blockedBy.includes(k));
  if (both) fail(`${both} is in both --blocks and --blocked-by.`);
  const undeclared = undeclaredDependencies(issue.body, issue.project, blockedBy);
  if (undeclared.length)
    fail(
      `The body says it depends on ${undeclared.join(", ")}: pass ${undeclared.map((k) => `--blocked-by ${k}`).join(" ")}, or reword it.`,
    );
  return { relates, blocks, blockedBy };
}

/**
 * --component, checked against the components of the project's `repos:` (else, when the workspace is that
 * project's, the workspace's), else the one that covers the files *body* names. With no list a given name
 * goes to the tracker unchecked.
 */
function componentFrom(
  args: Args,
  body: string,
  project: Project | undefined,
  workspace: string | null,
): PlaceRequest["component"] {
  let repos = project?.repos ?? [];
  if (!repos.length && project && workspace) {
    const cfg = loadConfigFile(workspace, null);
    const key = issueIdOf(cfg).split("-")[0]?.toUpperCase();
    // An app's workspace that files a werkmeister ticket must not be held to the app's components.
    if (projectOf(cfg) === project.name || key === project.scope.project)
      repos = String(cfg.repos ?? "")
        .split(",")
        .map((r) => r.trim())
        .filter(Boolean);
  }
  const given = String(args.component ?? "").trim();
  let components: Record<string, string[]>;
  try {
    components = componentsOf(repos, loadReposConfig());
  } catch (e) {
    // Placing a ticket never stops its filing: a broken services.yaml costs the component, not the ticket.
    return given
      ? { component: given }
      : { why: `could not read services.yaml: ${(e as Error).message.split("\n")[0]}` };
  }
  const names = Object.keys(components);
  if (given) {
    if (names.length && !names.includes(given))
      fail(`--component '${given}' is not one of this project's: ${names.join(", ")}.`);
    return { component: given };
  }
  if (!names.length)
    return { why: `no component list for ${repos.join(", ") || "this project"}; pass --component` };
  const found = componentFor(namedFiles(body), components);
  return "why" in found ? { why: `${found.why} (one of: ${names.join(", ")})` } : found;
}

/** Files *issue* with *tracker* (which has `createIssue`), links it and places it. */
export async function fileIssue(
  args: Args,
  issue: NewIssue,
  tracker: IssueTrackerStrategy,
  project: Project | undefined,
  workspace: string | null,
): Promise<void> {
  const links = linksFrom(args, issue, tracker);
  // SW-1557: a known issue is off the board: no component, rank or group.
  const isKnownIssue = loadProjects().some(
    (p) => p.knownIssues === issue.project && p.scope.site === project?.scope.site,
  );
  if (isKnownIssue && args.component)
    fail(`--component does not apply in ${issue.project}, a known-issues project.`);
  const component = isKnownIssue ? null : componentFrom(args, issue.body, project, workspace);
  let created: Issue | undefined;
  try {
    created = await tracker.createIssue?.(issue);
  } catch (e) {
    fail(`Could not create the issue in ${issue.project}: ${(e as Error).message}`);
  }
  if (!created) fail(`${tracker.label} cannot create issues.`);
  const { ref } = created;
  success(`Created ${ref} (${created.type}).`);
  console.log(created.url ?? ref);
  for (const [from, to, kind] of [
    ...links.relates.map((k) => [ref, k, "relates"] as const),
    ...links.blocks.map((k) => [ref, k, "blocks"] as const),
    ...links.blockedBy.map((k) => [k, ref, "blocks"] as const),
  ]) {
    try {
      await tracker.linkIssue?.(from, to, kind);
    } catch (e) {
      const other = from === ref ? to : from;
      fail(`Created ${ref}, but could not link it to ${other}: ${(e as Error).message}`);
    }
    success(`Linked ${from} ${kind === "relates" ? "relates to" : kind} ${to}.`);
  }
  if (!component) return;
  const lines = await placeIssue(tracker, {
    ...links,
    ref,
    body: issue.body,
    component,
    project: project?.name ?? issue.project,
    board: project?.board,
    groupCap: project?.groupCap,
    group: args.group !== false,
  });
  for (const { ok, text } of lines) (ok ? success : warn)(text);
}
