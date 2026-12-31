// SW-1682: a standard's checks run on what a branch changed, outside the eval runner (SW-1491).
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

import { checkDiff } from "../dist/eval_diff.js";

const standard = (domain, glob) =>
  `---\ndomain: ${domain}\nsummary: Rules.\napplies_to:\n  - '${glob}'\n---\n\n# Rules\n`;
const caseYaml = (file) =>
  `file: ${file}\ntask:\n  plain: Do it.\ncheck:\n  patterns:\n    good: good\n    bad: bad\n  rules:\n    - { verdict: violated, all: [bad] }\n    - { verdict: applied, all: [good] }\n`;

function write(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
}

/** A standards tree with one case for controllers and one for Python, and a repo `shop` with one commit, `base`. */
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eval-diff-"));
  const standardsDir = path.join(dir, "standards");
  const worktree = path.join(dir, "shop");
  write(standardsDir, {
    "service/STANDARD.md": standard("service", "shop/**/*.controller.ts"),
    "service/eval/one/case.yaml": caseYaml("shop/src/a.controller.ts"),
    "service/eval/one/good.ts": "good",
    "service/eval/one/bad.ts": "bad",
    "data/STANDARD.md": standard("data", "**/*.py"),
    "data/eval/two/case.yaml": caseYaml("jobs/a.py"),
    "data/eval/two/good.py": "good",
    "data/eval/two/bad.py": "bad",
  });
  const git = (...args) =>
    promisify(execFile)("git", [
      "-C",
      worktree,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      ...args,
    ]);
  write(worktree, {
    "src/old.controller.ts": "bad",
    "src/gone.controller.ts": "bad",
    "src/a.controller.ts": "none",
    ".gitignore": "ignored/\n",
  });
  await git("init", "-q");
  await git("add", ".");
  await git("commit", "-qm", "base");
  await git("tag", "base");
  return { dir, git, standardsDir, worktree };
}

const verdicts = (s, extra = {}) =>
  Object.fromEntries(
    checkDiff({ standardsDir: s.standardsDir, worktree: s.worktree, base: "base", ...extra }).map(
      (r) => [r.case, r.verdict],
    ),
  );

test("a case's check runs on a sample diff", async () => {
  const s = await setup();
  try {
    assert.deepEqual(verdicts(s), {
      "data/two": "not-applicable",
      "service/one": "not-applicable",
    });

    write(s.worktree, { "src/a.controller.ts": "good" });
    fs.rmSync(path.join(s.worktree, "src/gone.controller.ts"));
    await s.git("add", "-A");
    await s.git("commit", "-qm", "change");
    // old.controller.ts is bad but unchanged, gone.controller.ts bad but deleted
    assert.deepEqual(verdicts(s), { "data/two": "not-applicable", "service/one": "applied" });

    write(s.worktree, { "src/a.controller.ts": "good bad" });
    assert.equal(verdicts(s)["service/one"], "violated", "an uncommitted edit counts");

    write(s.worktree, { "src/a.controller.ts": "good" });
    write(s.worktree, { "ignored/x.controller.ts": "bad", "src/x.graphql": "bad" });
    fs.symlinkSync(path.join(s.worktree, "src/old.controller.ts"), `${s.worktree}/l.controller.ts`);
    assert.equal(verdicts(s)["service/one"], "applied", "ignored files and symlinks don't");

    write(s.worktree, { "src/new é.controller.ts": "bad" });
    assert.equal(verdicts(s)["service/one"], "violated", "an untracked file counts");

    write(s.worktree, { "job.py": "nothing" });
    assert.deepEqual(verdicts(s, { cases: ["data/two"] }), { "data/two": "undecided" });
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test("a file too slow for one case's check leaves the other cases their verdicts", async () => {
  const s = await setup();
  try {
    write(s.worktree, { "src/a.controller.ts": "/* ".repeat(200_000), "job.py": "good" });
    assert.deepEqual(verdicts(s), { "data/two": "applied", "service/one": "undecided" });
    write(s.worktree, { "src/b.controller.ts": "good" });
    assert.equal(verdicts(s)["service/one"], "undecided", "a good file doesn't settle it");
    write(s.worktree, { "src/z.controller.ts": "bad" });
    assert.equal(verdicts(s)["service/one"], "violated", "a violation isn't hidden by it");
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test("a changed file that can't be read leaves the other cases their verdicts", async () => {
  const s = await setup();
  const read = fs.default.readFileSync;
  try {
    write(s.worktree, { "src/a.controller.ts": "good", "job.py": "good" });
    // a stub, since root in the container can read a file with no permissions
    fs.default.readFileSync = (file, ...rest) => {
      if (String(file).startsWith(path.join(s.worktree, "src"))) throw new Error("EACCES");
      return read(file, ...rest);
    };
    syncBuiltinESMExports();
    assert.deepEqual(verdicts(s), { "data/two": "applied", "service/one": "undecided" });
  } finally {
    fs.default.readFileSync = read;
    syncBuiltinESMExports();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test("a worktree path below the repo's root counts only its own files, named from there", async () => {
  const s = await setup();
  try {
    write(s.worktree, { "sub/jobs/a.py": "good", "b.py": "bad" });
    await s.git("add", "-A");
    const below = { worktree: path.join(s.worktree, "sub"), cases: ["data/two"] };
    assert.deepEqual(verdicts(s, below), { "data/two": "applied" });
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test("a failed git call or an unknown case throws", async () => {
  const s = await setup();
  const code = { name: "SandboxError", code: "EVAL_DIFF" };
  try {
    assert.throws(() => verdicts(s, { base: "no-such-ref" }), code);
    assert.throws(() => verdicts(s, { base: "--output=x" }), code);
    assert.throws(() => verdicts(s, { worktree: s.standardsDir }), code);
    assert.throws(() => verdicts(s, { cases: ["service/nope"] }), {
      ...code,
      message: /service\/nope/,
    });
    fs.rmSync(path.join(s.standardsDir, "data/eval/two/bad.py"));
    assert.throws(() => verdicts(s, { cases: ["service/one"] }), {
      ...code,
      message: /no bad\.py/,
    });
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});
