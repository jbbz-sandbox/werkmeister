// SW-1296: three runs of `issue view SW-964 --attachments <dir>` against the fixture's fake Jira.
// SW-964's second attachment is named `../../escape.txt` with an off-site `content` URL.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const { startFakeJira } = await import("../dist/fixture_fakes.js");
const jira = await startFakeJira();
after(() => jira.close());
process.env.JIRA_BASE_URL = jira.url;
process.env.JIRA_EMAIL = "fixture@example.invalid";
process.env.JIRA_API_TOKEN = "fixture";
const { normalizeSite } = await import("../dist/projects.js");
const SCOPE = { site: normalizeSite(jira.url) };
const { jiraTracker } = await import("../dist/issue_trackers/jira.js");

const realFetch = globalThis.fetch;
const urls = [];
globalThis.fetch = (url, init) => {
  urls.push(String(url));
  return realFetch(url, init);
};

test("three runs into one folder: every file stays inside it, nothing leaves the fake host", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw964-"));
  try {
    const tracker = jiraTracker(SCOPE, "test");
    const runs = [];
    for (let run = 0; run < 3; run++) {
      const issue = await tracker.fetchIssue("SW-964");
      runs.push(
        await Promise.all(issue.attachments.map((a) => tracker.downloadAttachment(a, dir))),
      );
    }
    for (const p of runs.flat()) assert.equal(path.dirname(p), dir, p);
    assert.deepEqual(runs[2], runs[1], "the third run names the second run's files");
    assert.deepEqual(fs.readdirSync(dir).sort(), [
      "10-mock.png",
      "11-escape.txt",
      "escape.txt",
      "mock.png",
    ]);
    assert.ok(urls.length > 0);
    for (const u of urls) assert.ok(u.startsWith(jira.url), u);
  } finally {
    globalThis.fetch = realFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
