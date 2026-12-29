/**
 * `werkmeister issue search` past its argument parsing (issue.ts): open issues matching the words, so a
 * post-mortem comments on or relates one instead of filing anew (SW-1312), then the project's known
 * issues, closed ones too: a problem seen on another machine has happened before (SW-1557).
 */

import { type Issue, type Project, projectTracker } from "werkmeister-core/issue_tracker";
import { loadProjects } from "werkmeister-core/projects";
import { raw } from "werkmeister-core/reporter";
import { success } from "../lib/config.js";
import { fail } from "./issue_create.js";

export async function searchIssues(project: Project, terms: string, json: boolean): Promise<void> {
  const ki = project.knownIssues;
  // With no key of its own a project can't be searched, but its known issues can (known_issues is Jira only).
  const keyless = !!ki && !project.scope.project;
  let issues: Issue[] = [];
  if (keyless)
    raw(
      `Open issues not searched: ${project.name} has no Jira key; pass --project <KEY>.\n`,
      "stderr",
    );
  else
    try {
      issues = await projectTracker(project).searchOpen(terms);
    } catch (e) {
      fail(`Could not search ${project.name}: ${(e as Error).message}`);
    }
  let known: Issue[] = [];
  if (ki) {
    try {
      known = await projectTracker({
        ...project,
        scope: { ...project.scope, project: ki },
      }).searchOpen(terms, { closed: true });
    } catch (e) {
      // Not "no match": the post-mortem would then record a repeat as new.
      fail(`Could not search the known issues in ${ki}: ${(e as Error).message}`);
    }
  }
  const print = (found: Issue[]) => {
    for (const i of found) console.log(`${i.ref}  ${i.status ?? ""}  ${i.title ?? ""}`);
  };
  if (json) console.log(JSON.stringify([...issues, ...known], null, 2));
  else if (issues.length) print(issues);
  else if (!keyless) success(`No open issue in ${project.name} matches "${terms}".`);
  // On stderr, so --json stays clean.
  const said = known.length
    ? `Known issues (${ki}), closed ones included:`
    : ki
      ? `No known issue in ${ki} matches "${terms}".`
      : notSearched(project);
  if (said) raw(`${said}\n`, "stderr");
  if (!json) print(known);
}

/** Why no known issues were searched for *project*; undefined when the search was in the known-issues project itself. */
function notSearched({ name, tracker, scope }: Project): string | undefined {
  // Read from the config: projectNamed drops the setting for a key that isn't the project's own.
  const ki = loadProjects().find((p) => p.name === name)?.knownIssues;
  if (!ki)
    return `No known-issues project is set for ${name}${tracker === "jira" ? " (known_issues in config.yaml)" : ""}.`;
  return ki === scope.project
    ? undefined
    : `Known issues not searched: ${scope.project} is not the Jira project of ${name}.`;
}
