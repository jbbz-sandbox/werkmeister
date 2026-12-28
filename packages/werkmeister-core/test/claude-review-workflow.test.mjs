// SW-1486: the parts of claude-review.yml that would break with every check still green.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { matchesGlob } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

const read = (rel) => readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8");
const workflow = parse(read(".github/workflows/claude-review.yml"));
const job = workflow.jobs["claude-review"];
const review = job.steps.find((s) => s.id === "review");

test("a failed or hung review leaves the check green", () => {
  assert.equal(review["continue-on-error"], true);
  assert.ok(review["timeout-minutes"] > 0);
});

test("the job's token can read code and comment on PRs, nothing else", () => {
  assert.deepEqual(workflow.permissions, { contents: "read", "pull-requests": "write" });
  assert.equal(job.permissions, undefined);
});

test("Claude gets no shell and no write tool", () => {
  assert.match(review.with.claude_args, /^--permission-mode dontAsk$/m);
  assert.match(review.with.claude_args, /^--tools "Read,Grep,Glob"$/m);
  assert.match(
    review.with.claude_args,
    /^--allowedTools "mcp__github_inline_comment__create_inline_comment"$/m,
  );
});

// The action leaves the job's token in .git/config, and a comment on a public PR could carry it out.
test("Claude can't read .git", () => {
  assert.match(review.with.claude_args, /^--disallowedTools "Read\(\.\/\.git\/\*\*\)"$/m);
});

// The repo is public: anyone can comment on a PR, and Claude reads the earlier comments.
test("only bots' and members' earlier comments reach Claude", () => {
  const collect = job.steps.find((s) => s.run?.includes("earlier-comments.md"));
  assert.match(
    collect.run,
    /select\(\.user\.type == "Bot" or \(\.author_association \| IN\("OWNER", "MEMBER", "COLLABORATOR"\)\)\)/,
  );
});

test("drafts, the version PR and forks are skipped", () => {
  assert.match(job.if, /!github\.event\.pull_request\.draft/);
  assert.match(job.if, /github\.head_ref != 'changeset-release\/main'/);
  assert.match(job.if, /head\.repo\.full_name == github\.repository/);
});

test("docs-only means the same as in ci.yml", () => {
  const script = parse(read(".github/workflows/ci.yml")).jobs["docs-only"].steps[0].run;
  const docs = new RegExp(/grep -qvE '([^']+)'/.exec(script)[1]);
  const ignored = workflow.on.pull_request["paths-ignore"];
  for (const file of [
    "README.md",
    "plugins/werkmeister/skills/triage/SKILL.md",
    "docs/images/uis/pane.png",
    "apps/docs-site/src/main.ts",
    "apps/cli/src/main.ts",
    "package.json",
    "packages/docs/index.ts",
  ])
    assert.equal(
      ignored.some((glob) => matchesGlob(file, glob)),
      docs.test(file),
      file,
    );
});

// `pr watch` takes a comment with this footer for the session's own reply and never wakes it.
test("the prompt forbids the footer pr watch ignores", () => {
  const footer = /const OWN_FOOTER = "(.+)";/.exec(
    read("packages/werkmeister-core/src/pr_lifecycle.ts"),
  )[1];
  assert.ok(review.with.prompt.includes(`Never write "${footer}"`));
});
