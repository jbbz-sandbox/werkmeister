/**
 * SW-926: does a Jira project's config name statuses and a board column its Jira has?
 * `werkmeister machine config --check` fails on each problem; `werkmeister infra connect` prints them.
 * Without a token, or when Jira can't be read, the check is skipped with a note instead.
 */

import { resolveIssueStatuses } from "./issue_status.js";
import { jiraCredsFor } from "./jira_auth.js";
import { JiraRestError, jiraBoardColumnsAs, jiraProjectStatusesRest } from "./jira-rest.js";
import type { Project } from "./projects.js";

/** `problems`: config naming something Jira lacks. `notes`: why a part was not checked. */
export interface WorkflowCheck {
  problems: string[];
  notes: string[];
}

const has = (names: string[], want: string) =>
  names.some((n) => n.toLowerCase() === want.toLowerCase());

/** *p*'s `known_issues` project, *key*: Jira shows it, and it has the Done status the skills close a known issue with. */
async function checkKnownIssues(p: Project, key: string, out: WorkflowCheck): Promise<void> {
  const at = `projects.${p.name}: known_issues`;
  try {
    const statuses = (await jiraProjectStatusesRest({ ...p.scope, project: key })) ?? [];
    if (!has(statuses, "Done"))
      out.problems.push(
        `${at} "${key}" has no Done status (it has: ${statuses.join(", ")}) — add one to its workflow`,
      );
  } catch (e) {
    if (e instanceof JiraRestError && e.status === 404)
      out.problems.push(`${at} "${key}" is not a Jira project you can see on ${p.scope.site}`);
    else out.notes.push(`${at} not checked: ${(e as Error).message}`);
  }
}

/** Compare *p*'s `issue_statuses`, `known_issues` and `board.ready` with its Jira. Never throws; GitHub projects get an empty result. */
export async function workflowProblems(p: Project): Promise<WorkflowCheck> {
  const out: WorkflowCheck = { problems: [], notes: [] };
  if (p.tracker !== "jira") return out;
  const at = `projects.${p.name}`;
  const creds = jiraCredsFor(p.scope);
  if (!creds) {
    out.notes.push(
      `${at}: workflow not checked: no Jira API token for ${p.scope.site ?? "(no site)"} (werkmeister project add ${p.name})`,
    );
    return out;
  }
  const key = p.scope.project;
  if (!key)
    out.notes.push(`${at}: issue_statuses not checked: no Jira project key (tracker.project)`);
  else {
    try {
      const statuses = (await jiraProjectStatusesRest(p.scope)) ?? [];
      // Resolved, so the tracker defaults are checked too and a point set to null is not.
      for (const [point, status] of Object.entries(resolveIssueStatuses(p.issueStatuses, "jira")))
        if (status !== null && !has(statuses, status))
          out.problems.push(
            `${at}: issue_statuses.${point} "${status}" is not a status in Jira project ${key} ` +
              `(it has: ${statuses.join(", ")}) — set it to one of those, or to null to skip that point`,
          );
    } catch (e) {
      out.notes.push(`${at}: workflow not checked: ${(e as Error).message}`);
    }
  }
  if (p.knownIssues) await checkKnownIssues(p, p.knownIssues, out);
  if (p.board) {
    try {
      const columns = await jiraBoardColumnsAs(creds, p.board.id);
      if (!has(columns, p.board.ready))
        out.problems.push(
          `${at}: board.ready "${p.board.ready}" is not a column on board ${p.board.id} ` +
            `(it has: ${columns.join(", ")}) — set it to one of those`,
        );
    } catch (e) {
      out.notes.push(`${at}: board not checked: ${(e as Error).message}`);
    }
  }
  return out;
}
