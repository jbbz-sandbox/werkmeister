/**
 * Jira credentials, per project site: the site and email come from the project's tracker scope,
 * the token from `JIRA_API_TOKEN_<SITE>` in secrets.env. JIRA_BASE_URL / JIRA_EMAIL /
 * JIRA_API_TOKEN override them for fixtures and scripts, but only for the site JIRA_BASE_URL names,
 * so they can never send a write to another site.
 */
import { secretValue } from "./global_config.js";
import type { TrackerScope } from "./issue_trackers/types.js";
import { jiraTokenName, normalizeSite } from "./projects.js";

export interface JiraCreds {
  baseUrl: string;
  email: string;
  token: string;
}

/** Paste-me values from the config template: "not filled in yet". */
export const JIRA_PLACEHOLDERS = new Set([
  "PASTE_TOKEN_HERE",
  "<your-atlassian-login-email>",
  "https://your-org.atlassian.net",
]);
export const isJiraPlaceholder = (v: string): boolean =>
  JIRA_PLACEHOLDERS.has(v.trim().replace(/\/+$/, ""));

function normalizeCreds(baseUrl: string, email: string, token: string): JiraCreds | null {
  // Linear trailing-slash strip; `/\/+$/` triggers a backtracking lint.
  let trimmed = baseUrl.trim();
  while (trimmed.endsWith("/")) trimmed = trimmed.slice(0, -1);
  if (
    !trimmed ||
    !email ||
    !token ||
    isJiraPlaceholder(trimmed) ||
    isJiraPlaceholder(email) ||
    isJiraPlaceholder(token)
  )
    return null;
  return { baseUrl: trimmed, email, token };
}

/**
 * The credentials for *scope*'s site, or null when it has none. Re-read per call (a small file
 * read, dwarfed by the network call) so a token paste takes effect without a restart.
 */
export function jiraCredsFor(scope: TrackerScope): JiraCreds | null {
  if (!scope.site) return null;
  const env = process.env;
  if (normalizeSite(env.JIRA_BASE_URL ?? "") === scope.site) {
    const fromEnv = normalizeCreds(
      env.JIRA_BASE_URL ?? "",
      env.JIRA_EMAIL ?? "",
      env.JIRA_API_TOKEN ?? "",
    );
    if (fromEnv) return fromEnv;
  }
  return normalizeCreds(
    scope.site,
    scope.email ?? "",
    secretValue(jiraTokenName(scope.site)) ?? "",
  );
}

/** The one failure for a Jira project with no usable token. */
export function missingJiraAuth(projectName: string, site: string | undefined): string {
  return `project ${projectName}: no Jira API token for ${site ?? "(no site)"}; run \`werkmeister project add ${projectName}\` to store it`;
}
