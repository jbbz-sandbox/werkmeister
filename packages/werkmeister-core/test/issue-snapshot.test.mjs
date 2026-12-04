import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import {
  fetchIssueSnapshot,
  IssueFetchError,
  parseIssueCopy,
  readIssueRef,
  renderIssueCopy,
  writeIssueCopy,
} from "../dist/issue_snapshot.js";
import { withFakeGh, withSandboxHome } from "./fixtures.mjs";

const GH = "projects:\n  gh: { tracker: { id: github } }\n";
const ISSUE = {
  title: "Stale config survives up",
  state: "OPEN",
  body: "Ran it.\n\n---\n\n## Expected\nGone.",
  url: "https://github.com/o/r/issues/5",
  labels: [{ name: "bug" }],
  assignees: [],
  comments: [{ author: { login: "amy" }, createdAt: "2026-10-02T10:00:00Z", body: "Still there." }],
};
const NOW = () => new Date("2026-10-11T18:04:00Z");

test("fetchIssueSnapshot keeps the body and every comment", async () => {
  await withSandboxHome(
    async () => {
      await withFakeGh({ issue: ISSUE }, async () => {
        const s = await fetchIssueSnapshot("o/r#5", NOW);
        assert.deepEqual(s, {
          ref: "o/r#5",
          url: "https://github.com/o/r/issues/5",
          tracker: "github",
          title: "Stale config survives up",
          status: "Open",
          body: ISSUE.body,
          comments: [{ author: "amy", created: "2026-10-02T10:00:00Z", body: "Still there." }],
          fetchedAt: "2026-10-11T18:04:00.000Z",
        });
      });
    },
    { config: GH },
  );
});

test("fetchIssueSnapshot throws IssueFetchError when the tracker can't read it", async () => {
  await withSandboxHome(
    async () => {
      await withFakeGh({ issue: null }, async () => {
        await assert.rejects(fetchIssueSnapshot("o/r#5", NOW), IssueFetchError);
      });
    },
    { config: GH },
  );
});

test("body with --- and headings round-trips", async () => {
  await withSandboxHome(
    async () => {
      await withFakeGh({ issue: ISSUE }, async () => {
        const s = await fetchIssueSnapshot("o/r#5", NOW);
        const text = renderIssueCopy(s);
        assert.match(
          text,
          /^---\nref: o\/r#5\nurl: https:\/\/github.com\/o\/r\/issues\/5\ntracker: github\nstatus: Open\nfetched: 2026-10-11T18:04:00.000Z\n---\n\n# Stale config survives up\n/,
        );
        assert.match(text, /\n## Comments\n\n### amy · 2026-10-02T10:00:00Z\n\nStill there.\n$/);
        assert.deepEqual(parseIssueCopy(text), s);
      });
    },
    { config: GH },
  );
});

test("readIssueRef: copy, else a no-copy ref from issue_id, else null", async () => {
  await withSandboxHome(
    async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "ws-"));
      assert.equal(readIssueRef(root, ""), null);
      assert.deepEqual(readIssueRef(root, "o/r#5"), {
        ref: "o/r#5",
        url: "https://github.com/o/r/issues/5",
        title: "",
        fetchedAt: null,
      });
      await withFakeGh({ issue: ISSUE }, async () =>
        writeIssueCopy(root, await fetchIssueSnapshot("o/r#5", NOW)),
      );
      assert.deepEqual(readIssueRef(root, "o/r#5"), {
        ref: "o/r#5",
        url: "https://github.com/o/r/issues/5",
        title: "Stale config survives up",
        fetchedAt: "2026-10-11T18:04:00.000Z",
      });
      // issue_id changed since the copy was taken: the copy is another issue's, so ignore it.
      assert.deepEqual(readIssueRef(root, "o/r#6"), {
        ref: "o/r#6",
        url: "https://github.com/o/r/issues/6",
        title: "",
        fetchedAt: null,
      });
    },
    { config: GH },
  );
});

test("comment bodies containing ### lines round-trip", () => {
  const s = {
    ref: "o/r#5",
    url: "https://github.com/o/r/issues/5",
    tracker: "github",
    title: "T",
    status: "Open",
    body: "B",
    fetchedAt: "2026-10-11T18:04:00.000Z",
    comments: [
      { author: "amy", created: "2026-10-02T10:00:00Z", body: "Notes\n### x\n\nsteps" },
      { author: "bob", created: "2026-10-03T10:00:00Z", body: "ok" },
    ],
  };
  assert.deepEqual(parseIssueCopy(renderIssueCopy(s)), s);
});

test("a parent section round-trips, and readIssueRef passes it on (SW-633)", () => {
  const s = {
    ref: "SW-595",
    url: "https://x.atlassian.net/browse/SW-595",
    tracker: "jira",
    title: "Child",
    status: "To Do",
    body: "Findings: #1\n\n## Ask\nDo it.",
    parent: {
      ref: "SW-585",
      title: "Werkmeister docs overhaul",
      url: "https://x.atlassian.net/browse/SW-585",
      body: "Spec: [review](https://example.invalid/review)",
    },
    fetchedAt: "2026-10-11T18:04:00.000Z",
    comments: [{ author: "amy", created: "2026-10-02T10:00:00Z", body: "ok" }],
  };
  const text = renderIssueCopy(s);
  assert.match(
    text,
    /\nDo it\.\n\n## Parent\n\nParent: SW-585 Werkmeister docs overhaul\nhttps:\/\/x\.atlassian\.net\/browse\/SW-585\n\nSpec: /,
  );
  assert.deepEqual(parseIssueCopy(text), s);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ws-"));
  writeIssueCopy(root, s);
  assert.deepEqual(readIssueRef(root, "SW-595").parent, {
    ref: "SW-585",
    title: "Werkmeister docs overhaul",
    url: "https://x.atlassian.net/browse/SW-585",
  });
});
