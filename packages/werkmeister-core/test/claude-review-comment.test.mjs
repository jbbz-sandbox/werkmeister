// SW-1738: the Claude review edited the last github-actions comment, whatever it was, and so replaced the coverage table.
// Rule 5 didn't say to read the review's summary, or that a green check can hold a review that never finished.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { buildPrRulesMd } from "../dist/pr_rules.js";

const workflow = parse(
  fs.readFileSync(new URL("../../../.github/workflows/claude-review.yml", import.meta.url), "utf8"),
);
const post = workflow.jobs["claude-review"].steps.find((s) => s.name === "Post the summary").run;

test("the review finds its comment by its own marker, never as the last one (SW-1738)", () => {
  assert.doesNotMatch(post, /--edit-last/);
  const marker = /^marker='(<!-- .+ -->)'$/m.exec(post)?.[1];
  assert.ok(marker, post);
  // `pr watch` never wakes a session for a comment that opens with this one.
  assert.doesNotMatch(marker, /werkmeister:quiet/);
  assert.match(post, /startswith\(\\"\$marker\\"\)/);
});

const COVERAGE = { id: 1, body: "<!-- werkmeister:quiet coverage -->\n\n| file | % |" };
const REVIEW = { id: 2, body: "<!-- claude-review -->\n## Claude review\n\nold" };
const bot = (c) => ({ user: { login: "github-actions[bot]" }, ...c });
const hasJq = spawnSync("jq", ["--version"]).status === 0;

/** Run the step with a gh whose PR holds *comments*; the calls that write. */
function run(comments, { listFails = false } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "claude-review-"));
  try {
    const at = (name) => path.join(tmp, name);
    fs.writeFileSync(at("comments.json"), JSON.stringify(comments));
    fs.writeFileSync(at("result.json"), '[{"type":"result","result":"No problems found."}]');
    fs.writeFileSync(
      at("gh"),
      [
        "#!/bin/sh",
        `case "$*" in *--jq*) ${listFails ? "exit 1" : ""}`,
        `while [ "$1" != --jq ]; do shift; done; exec jq -r "$2" '${at("comments.json")}';; esac`,
        `echo "$*" >> '${at("writes")}'`,
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    // As the runner starts a `run:` step.
    const r = spawnSync("bash", ["-e", "-c", post], {
      cwd: tmp,
      encoding: "utf8",
      env: {
        ...{ PATH: `${tmp}:${process.env.PATH}`, GH_TOKEN: "test-token", HEAD_SHA: "abcdef0123" },
        ...{ REPO: "o/app", PR: "9", RESULT: at("result.json"), RUNNER_TEMP: tmp },
      },
    });
    return {
      status: r.status,
      writes: fs.existsSync(at("writes")) ? fs.readFileSync(at("writes"), "utf8").trim() : "",
      body: fs.readFileSync(at("summary.md"), "utf8"),
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ubuntu-latest has jq, so CI runs these; the dev container has none.
test("on a PR with both comments, only the review's own is edited (SW-1738)", {
  skip: !hasJq,
}, () => {
  for (const comments of [
    [REVIEW, COVERAGE],
    [COVERAGE, REVIEW],
  ]) {
    const r = run(comments.map(bot));
    assert.match(r.writes, /^api -X PATCH repos\/o\/app\/issues\/comments\/2 /);
    assert.ok(r.body.startsWith("<!-- claude-review -->\n## Claude review\n\nNo problems found."));
  }
});

test("with no review comment yet it posts one, and a person's comment is never edited (SW-1738)", {
  skip: !hasJq,
}, () => {
  const person = { ...REVIEW, id: 3, user: { login: "ann" } };
  assert.match(run([bot(COVERAGE), person]).writes, /^api repos\/o\/app\/issues\/9\/comments /);
});

test("when the comments can't be listed it posts nothing, not a second summary (SW-1738)", {
  skip: !hasJq,
}, () => {
  const r = run([bot(REVIEW)], { listFails: true });
  assert.notEqual(r.status, 0);
  assert.equal(r.writes, "");
});

test("rule 5 says to read the review's summary and threads before the gate, and what an unfinished one is (SW-1738)", () => {
  const rule5 = buildPrRulesMd("p/")
    .split("\n")
    .find((l) => l.startsWith("5. "));
  const [wait, read, gate] = [
    "wait for the automated review of that commit",
    "read its summary comment and the unresolved threads for that commit",
    "then run `werkmeister pr gate --tests` once",
  ].map((s) => rule5.indexOf(s));
  assert.ok(wait >= 0 && wait < read && read < gate, `${wait} ${read} ${gate}`);
  assert.match(
    rule5,
    /a green check whose summary says the review stopped before it finished is not a review/,
  );
});

test("the docs' copy of rule 5 says the same (SW-1738)", () => {
  const docs = execFileSync("grep", ["^5. ", "docs/workspace-lifecycle.md"], {
    cwd: new URL("../../..", import.meta.url),
    encoding: "utf8",
  });
  assert.match(docs, /reads its summary comment and the unresolved threads/);
  assert.match(docs, /stopped before it finished is not a review/);
});
