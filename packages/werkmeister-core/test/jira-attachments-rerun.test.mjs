// SW-1296: the router re-reads the issue before each stage, so `issue view --attachments`
// reruns into the same folder. The third run found `<id>-name` taken and threw EEXIST.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

process.env.JIRA_BASE_URL = "https://x.atlassian.net";
process.env.JIRA_EMAIL = "a@b.c";
process.env.JIRA_API_TOKEN = "tok";
const SCOPE = { site: "https://x.atlassian.net" };
const { jiraTracker } = await import("../dist/issue_trackers/jira.js");

const PNG = { id: "10", filename: "mock.png", size: 3, mimeType: "image/png" };

test("a third save of the same attachment reports it saved and downloads nothing", async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return new Response("png");
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jira-att-rerun-"));
  try {
    const tracker = jiraTracker(SCOPE, "test");
    const first = await tracker.downloadAttachment(PNG, dir);
    const second = await tracker.downloadAttachment(PNG, dir);
    const third = await tracker.downloadAttachment(PNG, dir);
    assert.equal(first, path.join(dir, "mock.png"));
    assert.equal(second, path.join(dir, "10-mock.png"));
    assert.equal(third, second);
    assert.equal(calls.length, 2, "the third run checks before fetching");
    assert.deepEqual(fs.readdirSync(dir).sort(), ["10-mock.png", "mock.png"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
