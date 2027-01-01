// SW-1491: the shipped suite, and what loadSuite refuses.
// Run: pnpm run build && node --test test/agent-suite.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const { callerEnv } = await import("../dist/agent/child.js");
const { scoreWork } = await import("../dist/agent/score.js");
const { loadSuite } = await import("../dist/agent/suite.js");

const SUITE = fileURLToPath(new URL("../suites/standard", import.meta.url));
const STANDARDS = fileURLToPath(new URL("fixtures/agent-standards", import.meta.url));
const IDENTITY = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};

async function withTemp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-suite-"));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Scores *task*'s start code with *overlay* folders and *files* put over it. */
const score = (task, overlays = [], files = {}, standardsDir = STANDARDS) =>
  withTemp(async (dir) => {
    const worktree = path.join(dir, "ws/app");
    for (const from of ["repo", ...overlays])
      fs.cpSync(path.join(task.dir, from), worktree, { recursive: true });
    for (const [rel, edit] of Object.entries(files)) {
      const file = path.join(worktree, rel);
      const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
      const after = edit(before);
      assert.notEqual(after, before, `${rel}: the edit matched nothing`);
      if (after === null) fs.rmSync(file);
      else fs.writeFileSync(file, after);
    }
    fs.mkdirSync(path.join(dir, "score"));
    return scoreWork({
      task,
      start: path.join(task.dir, "repo"),
      worktree,
      dir: path.join(dir, "score"),
      env: { ...callerEnv(), ...IDENTITY },
      standardsDir,
    });
  });

const tasks = loadSuite(SUITE);
const taskOf = (id) => tasks.find((t) => t.id === id);

test("the shipped suite has a bugfix, a feature and a refactor, each with tests and file rules", () => {
  assert.deepEqual(tasks.map((t) => t.workType).sort(), ["bugfix", "feature", "refactor"]);
  for (const t of tasks) {
    assert.ok(t.hiddenTests.length && t.mustChange.length && t.mustNotChange.length, t.id);
    const criteria = t.ticket.slice(t.ticket.indexOf("## Acceptance criteria"));
    assert.match(criteria, /^- \[ \] /m, `${t.id} has acceptance criteria`);
  }
});

for (const task of tasks)
  test(`${task.id}: the hidden tests fail on the start code and pass on the solution`, async () => {
    const [start, solved] = await Promise.all([score(task), score(task, ["solution"])]);
    assert.equal(start.success.passed, false);
    assert.ok(start.success.hiddenTests.failed > 0, start.tests);
    assert.deepEqual(start.success.unchanged, task.mustChange);
    assert.equal(solved.success.passed, true, solved.tests);
    assert.equal(solved.success.hiddenTests.passed, task.hiddenTestCount, solved.tests);
    assert.deepEqual(
      solved.standards,
      task.standards.map((id) => ({ case: id, verdict: "applied" })),
    );
  });

// A run can do the ticket and still break the standard: the two are scored apart.
for (const [id, file, edit] of [
  [
    "bugfix-stock-retry",
    "src/clients/inventory.js",
    (s) => s.replace("fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })", "fetch(url)"),
  ],
  [
    "feature-login-lockout",
    "src/logging/auth.js",
    (s) => s.replace('"login failed", { userId, reason }', "`login failed ${userId} ${reason}`"),
  ],
])
  test(`${id}: a form that breaks the standard still passes the hidden tests`, async () => {
    const task = taskOf(id);
    const { success, standards, tests } = await score(task, ["solution"], { [file]: edit });
    assert.equal(success.passed, true, tests);
    assert.deepEqual(standards, [{ case: task.standards[0], verdict: "violated" }]);
  });

test("a forbidden file that changed, went missing or was ignored by git fails the run", async () => {
  const task = taskOf("refactor-order-totals");
  const { success } = await score(task, ["solution"], {
    "package.json": (s) => `${s}\n`,
    "test/orders.test.js": () => null,
  });
  assert.equal(success.hiddenTests.failed, 0);
  assert.deepEqual(success.forbidden, ["package.json", "test/orders.test.js"]);
  assert.equal(success.passed, false);

  const hidden = { ...task, mustNotChange: ["src/extra.js"] };
  const ignored = await score(hidden, ["solution"], {
    ".gitignore": () => "src/extra.js\n",
    "src/extra.js": () => "export {};\n",
  });
  assert.deepEqual(ignored.success.forbidden, ["src/extra.js"]);
});

for (const task of tasks)
  test(`${task.id}: code that ends the process before the hidden tests report doesn't pass`, async () => {
    const quit = (s) => `process.exit(0);\n${s}`;
    const files = Object.fromEntries(task.mustChange.map((f) => [f, quit]));
    const { success, tests } = await score(task, ["solution"], files);
    assert.equal(success.passed, false, tests);
    assert.ok(success.hiddenTests.failed > 0, tests);
  });

test("leftovers that can't be copied don't stop the scoring, and a deleted worktree fails it", async () => {
  const task = taskOf("refactor-order-totals");
  await withTemp(async (dir) => {
    const worktree = path.join(dir, "ws/app");
    for (const from of ["repo", "solution"])
      fs.cpSync(path.join(task.dir, from), worktree, { recursive: true });
    execFileSync("mkfifo", [path.join(worktree, "pipe")]);
    // A nested repo with no commit, which `git add` refuses.
    execFileSync("git", ["init", "-q", path.join(worktree, "nested")]);
    const scoreIn = (name) => {
      const into = path.join(dir, name);
      fs.mkdirSync(into);
      const env = { ...callerEnv(), ...IDENTITY };
      const start = path.join(task.dir, "repo");
      return scoreWork({ task, start, worktree, dir: into, env, standardsDir: null });
    };
    fs.symlinkSync("nowhere", path.join(worktree, "broken-link"));
    const left = await scoreIn("left");
    assert.equal(left.success.passed, true, left.tests);
    assert.match(left.diff, /broken-link/, "a link is part of the work");
    fs.rmSync(worktree, { recursive: true });
    const gone = await scoreIn("gone");
    assert.equal(gone.success.passed, false);
    assert.ok(gone.success.hiddenTests.failed > 0, gone.tests);
  });
});

test("no standards tree reads as not scored, with the reason", async () => {
  const task = taskOf("bugfix-stock-retry");
  const none = await score(task, ["solution"], {}, null);
  assert.equal(none.standards, null);
  assert.match(none.standardsError, /no standards tree/);
  const missing = { ...task, standards: ["service/no-such-case"] };
  const { standards, standardsError, success } = await score(missing, ["solution"]);
  assert.equal(standards, null);
  assert.match(standardsError, /no such case/);
  assert.equal(success.passed, true);
});

const GOOD = {
  title: "t",
  work_type: "bugfix",
  ticket: "do it",
  hidden_tests: ["hidden/a.test.js"],
  hidden_test_count: 1,
  must_change: ["src/a.js"],
  must_not_change: [],
  standards: [],
};
for (const [name, change, message] of [
  ["an unknown key", { extra: 1 }, /unknown key extra/],
  ["a missing field", { title: undefined }, /title must be text/],
  ["a list that is not one", { must_change: "src/a.js" }, /must_change must be a list/],
  ["another work type", { work_type: "spike" }, /work_type must be one of/],
  ["no hidden test", { hidden_tests: [] }, /hidden_tests names no file/],
  ["no count of hidden tests", { hidden_test_count: 0 }, /hidden_test_count must be a whole/],
  ["half a hidden test", { hidden_test_count: 1.5 }, /hidden_test_count must be a whole/],
  ["a hidden test that isn't there", { hidden_tests: ["hidden/b.test.js"] }, /does not exist/],
  ["a test outside hidden/", { hidden_tests: ["repo/src/a.js"] }, /outside hidden/],
  ["a test reached through a link", { hidden_tests: ["hidden/link.js"] }, /outside hidden/],
  ["a path that leaves the repo", { must_not_change: ["../hidden/a.test.js"] }, /outside the repo/],
])
  test(`loadSuite refuses ${name}`, () =>
    withTemp((dir) => {
      const task = path.join(dir, "one");
      for (const rel of ["hidden/a.test.js", "repo/src/a.js"]) {
        fs.mkdirSync(path.dirname(path.join(task, rel)), { recursive: true });
        fs.writeFileSync(path.join(task, rel), "");
      }
      fs.symlinkSync("../repo/src/a.js", path.join(task, "hidden/link.js"));
      // JSON is YAML, and leaves an undefined field out.
      const write = (data) => fs.writeFileSync(path.join(task, "task.yaml"), JSON.stringify(data));
      write(GOOD);
      assert.equal(loadSuite(dir)[0].id, "one");
      write({ ...GOOD, ...change });
      assert.throws(
        () => loadSuite(dir),
        (e) => e.code === "EVAL_SUITE" && message.test(e.message),
      );
    }));

const REPLAY = {
  issue: "T-1",
  frozen_at: "2026-11-01T10:00:00Z",
  repo: "https://example.invalid/app.git",
  commit: "a".repeat(40),
  install: ["npm", "ci"],
  build: ["npm", "run", "build"],
  test: "npm test",
};
const replay = (change) => ({ replay: { ...REPLAY, ...change } });
for (const [name, change, message, withRepo] of [
  ["that also has a repo/", {}, /either a repo\/ folder or replay/, true],
  ["with neither a repo/ nor a replay", { replay: undefined }, /either a repo\/ folder or replay/],
  ["that is not a map", { replay: ["x"] }, /replay is not a map/],
  ["with an unknown field", replay({ branch: "main" }), /unknown key replay\.branch/],
  ["with a field missing", replay({ issue: undefined }), /replay\.issue must be text/],
  ["with a short commit", replay({ commit: "a".repeat(7) }), /full commit SHA/],
  ["with a branch for a commit", replay({ commit: "main" }), /full commit SHA/],
  ["with an option for a repo", replay({ repo: "--upload-pack=x" }), /replay\.repo must be/],
  ["with a command for a repo", replay({ repo: "ext::sh -c x" }), /replay\.repo must be/],
  ["with an ssh repo", replay({ repo: "git@example.invalid:app" }), /replay\.repo must be/],
  ["with no install", replay({ install: [] }), /replay\.install must be a list/],
  ["with a build for a shell", replay({ build: "make" }), /replay\.build must be a list/],
  [
    "whose ticket links to GitHub",
    { ticket: "see https://github.com/a/b" },
    /names a pull request/,
  ],
  ["whose ticket holds a PR's path", { ticket: "see a/b/pull/12" }, /names a pull request/],
  ["whose title names a PR", { title: "fixed by PR #12" }, /names a pull request/],
  ...[
    "PR 12",
    "PR-12",
    "PRs #1 and #2",
    "pr#12",
    "pull request 12",
    "pull requests #12",
    "pulls/12",
  ].map((text) => [`whose ticket says ${text}`, { ticket: `see ${text}` }, /names a pull request/]),
  ["with a path that leaves the repo", { must_change: ["../x"] }, /outside the repo/],
])
  test(`loadSuite refuses a replay ${name}`, () =>
    withTemp((dir) => {
      const task = path.join(dir, "one");
      fs.mkdirSync(path.join(task, "hidden"), { recursive: true });
      fs.writeFileSync(path.join(task, "hidden/a.test.js"), "");
      const write = (data) => fs.writeFileSync(path.join(task, "task.yaml"), JSON.stringify(data));
      const good = { ...GOOD, ...replay(), ticket: "the PR: 3 checks fail, expr 12" };
      write(good);
      assert.equal(loadSuite(dir)[0].replay.commit, REPLAY.commit);
      write({ ...good, ...change });
      if (withRepo) fs.mkdirSync(path.join(task, "repo"));
      assert.throws(
        () => loadSuite(dir),
        (e) => e.code === "EVAL_SUITE" && message.test(e.message),
      );
    }));

test("the shipped replays give the agent the ticket as it was, without its key, a PR or a comment", () => {
  const replays = loadSuite(fileURLToPath(new URL("../suites/replay", import.meta.url)));
  assert.ok(replays.length > 0);
  for (const { id, title, ticket, replay, mustChange } of replays) {
    const text = `${title}\n${ticket}`;
    assert.match(replay.commit, /^[0-9a-f]{40}$/, id);
    assert.match(replay.frozenAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/, id);
    assert.ok(mustChange.length, id);
    assert.ok(!text.includes(replay.issue), `${id}: its own key finds the fix`);
    assert.doesNotMatch(text, /github\.com|pull\/\d|\bPR\b/, id);
    // How `werkmeister issue view` prints comments.
    assert.doesNotMatch(text, /^Comments \(|^- \[[^\]]+ \d{4}-\d\d-\d\d\]/m, id);
  }
});

test("loadSuite refuses a suite that isn't there or has no tasks", () =>
  withTemp((dir) => {
    for (const d of [path.join(dir, "none"), dir])
      assert.throws(() => loadSuite(d), { code: "EVAL_SUITE" });
  }));
