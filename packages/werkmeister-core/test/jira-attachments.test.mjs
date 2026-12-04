// SW-964: `issue view` showed no attachments and issue.md never named them, so a brief called
// an attached mockup unavailable. Jira's attachments are listed, kept in issue.md, and saved
// only from the configured site, never outside the asked-for folder.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

process.env.JIRA_BASE_URL = "https://x.atlassian.net";
process.env.JIRA_EMAIL = "a@b.c";
process.env.JIRA_API_TOKEN = "tok";
const SCOPE = { site: "https://x.atlassian.net" };
const { attachmentPath, jiraTracker } = await import("../dist/issue_trackers/jira.js");
const { issueBriefing } = await import("../dist/issue_tracker.js");
const { parseIssueCopy, renderIssueCopy } = await import("../dist/issue_snapshot.js");

const PNG = { id: "10", filename: "mock.png", size: 3, mimeType: "image/png" };
/** A fake Jira: the issue with one attachment whose `content` points off-site, and its bytes. */
function fakeJira() {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), auth: init?.headers?.Authorization });
    if (String(url).includes("/attachment/content/")) return new Response("png");
    return Response.json({
      key: "SW-9",
      fields: {
        summary: "s",
        attachment: [{ ...PNG, content: "https://evil.example/steal" }],
      },
    });
  };
  return calls;
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "jira-att-"));

test("fetchIssue asks for attachments and lists them; issue view's briefing names each", async () => {
  const calls = fakeJira();
  const issue = await jiraTracker(SCOPE, "test").fetchIssue("SW-9");
  assert.match(calls[0].url, /[?&]fields=[^&]*\battachment\b/);
  assert.deepEqual(issue.attachments, [PNG]);
  assert.match(
    issueBriefing(issue),
    /Attachments \(1;.*--attachments <dir>.*\n- mock\.png \(3 B, image\/png\)/,
  );
});

test("a download goes to the configured site by id, never the content URL Jira returned", async () => {
  const calls = fakeJira();
  const dir = tmp();
  try {
    const saved = await jiraTracker(SCOPE, "test").downloadAttachment(PNG, path.join(dir, "out"));
    assert.equal(saved, path.join(dir, "out", "mock.png"));
    assert.equal(fs.readFileSync(saved, "utf8"), "png");
    assert.deepEqual(
      calls.map((c) => c.url),
      ["https://x.atlassian.net/rest/api/2/attachment/content/10"],
    );
    assert.ok(calls[0].auth?.startsWith("Basic "));
    assert.ok(!calls.some((c) => c.url.includes("evil.example")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a file name never leaves the folder, and a taken or unusable name gets the id", () => {
  const dir = tmp();
  try {
    const at = (filename, id = "7") => attachmentPath(dir, { ...PNG, id, filename });
    for (const name of ["../../etc/passwd", "/etc/passwd", "..\\..\\x.png", "a/../../b"]) {
      assert.equal(path.dirname(at(name)), path.resolve(dir), name);
    }
    assert.equal(at("..", "8"), path.join(dir, "8-attachment"));
    assert.equal(at("", "9"), path.join(dir, "9-attachment"));
    fs.writeFileSync(path.join(dir, "mock.png"), "");
    assert.equal(at("mock.png", "11"), path.join(dir, "11-mock.png"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("issue.md lists the attachments before the comments, and reads them back with the body unchanged", () => {
  const snap = {
    ref: "SW-9",
    url: null,
    tracker: "jira",
    title: "t",
    status: "To Do",
    body: "See the attached mockup.",
    comments: [{ author: "J", created: "2026-11-28", body: "c" }],
    attachments: [PNG, { id: "12", filename: "notes (v2).txt", size: 2048, mimeType: "" }],
    fetchedAt: "2026-11-28T00:00:00.000Z",
  };
  const text = renderIssueCopy(snap);
  assert.match(text, /## Attachments\n\n- mock\.png \(3 bytes, image\/png\) · id 10\n/);
  assert.match(text, /werkmeister issue view --attachments <dir>/);
  assert.ok(text.indexOf("## Attachments") < text.indexOf("## Comments"));
  assert.deepEqual(parseIssueCopy(text), snap);
  // A copy with none keeps its old shape.
  const none = { ...snap, attachments: undefined };
  delete none.attachments;
  assert.doesNotMatch(renderIssueCopy(none), /Attachments/);
  assert.deepEqual(parseIssueCopy(renderIssueCopy(none)), none);
});

test("GitHub has no attachment download", async () => {
  const { githubTracker } = await import("../dist/issue_trackers/github.js");
  assert.equal(githubTracker().downloadAttachment, undefined);
});
