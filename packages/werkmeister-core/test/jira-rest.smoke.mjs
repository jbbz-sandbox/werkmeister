// LIVE smoke for jira-rest (issue fetch + batch status) against a real site, with that site's token
// in ~/.werkmeister/secrets.env (JIRA_API_TOKEN_<SITE>). Credential resolution is jira-auth.test.mjs.
//   npm run build && node test/jira-rest.smoke.mjs <site> <email> <ISSUE-KEY>
import assert from "node:assert";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { fetchIssueRest, fetchStatusesRest } = await import(
  path.join(pkgRoot, "dist", "jira-rest.js")
);
const { jiraCredsFor } = await import(path.join(pkgRoot, "dist", "jira_auth.js"));
const { normalizeSite } = await import(path.join(pkgRoot, "dist", "projects.js"));

const [site, email, key] = process.argv.slice(2);
const scope = { site: normalizeSite(site ?? "") ?? undefined, email };
if (!key || !jiraCredsFor(scope)) {
  console.log(
    `live smoke: SKIPPED (${key ? `no token for ${scope.site}` : "pass <site> <email> <KEY>"})`,
  );
} else {
  const issue = await fetchIssueRest(scope, key);
  assert.ok(issue, `fetchIssueRest(${key}) returned null with creds present`);
  assert.equal(issue.key.toUpperCase(), key.toUpperCase());
  assert.ok(issue.fields.summary, "live issue has a summary");
  const statuses = await fetchStatusesRest(scope, [key]);
  assert.ok(statuses?.[key.toUpperCase()], "batch status returned the key");
  console.log(
    `live smoke: PASS (${key}: ${statuses[key.toUpperCase()]} — "${issue.fields.summary}")`,
  );
}
