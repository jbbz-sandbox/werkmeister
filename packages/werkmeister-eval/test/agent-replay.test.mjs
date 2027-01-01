// SW-1771: a replayed ticket starts from the commit before its fix, holds nothing later, and is scored like a made-up one.
// Each test uses a small repo made here, so none needs the network.
// Run: pnpm run build && node --test test/agent-replay.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { parse } from "yaml";

const { callerEnv, git } = await import("../dist/agent/child.js");
const { runSuite } = await import("../dist/agent/index.js");
const { scoreWork } = await import("../dist/agent/score.js");
const { fetchStart } = await import("../dist/agent/start.js");
const { loadSuite } = await import("../dist/agent/suite.js");

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-replay-")));
const saved = { ...process.env };
after(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const write = (dir, files, mode) => {
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode });
  }
};
const ENV = {
  ...callerEnv(),
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};

const BROKEN = "export const add = (a, b) => a - b;\n";
const FIXED = "export const add = (a, b) => a + b;\n";
const BASE = {
  "package.json": '{"type":"module"}\n',
  ".gitignore": "node_modules/\nout/\nkept.log\n*.gen\n",
  // Either would make an archive differ from the commit.
  ".gitattributes": "unshipped.txt export-ignore\nstamp.txt export-subst\n",
  "unshipped.txt": "not in an archive\n",
  "stamp.txt": "$Format:%H$\n",
  "kept.log": "tracked, though ignored\n",
  "src/add.js": BROKEN,
  "pkg/index.js": "export const pkg = 1;\n",
  "install.mjs": `import fs from "node:fs";
if (fs.existsSync(process.env.HOME + "/.npmrc")) throw new Error("the agent's settings");
fs.mkdirSync("node_modules/dep", { recursive: true });
fs.writeFileSync("node_modules/dep/index.js", "export default 'harness';");
fs.writeFileSync("odd[1].gen", "");
`,
  "build.mjs": `import fs from "node:fs";
const code = fs.readFileSync("src/add.js", "utf8");
fs.accessSync("odd[1].gen");
if (code.includes("does not build")) { console.error("build: bad code"); process.exit(1); }
for (const dir of ["out", "pkg/out"]) fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync("out/add.js", code);
fs.writeFileSync("pkg/out/index.js", "");
`,
};
/** The repo's own workspace files, which the task replaces. */
const OWN = {
  ".werkmeister/services.yaml": "services: {}\n",
  ".claude/settings.json": "{}\n",
  ".claude/skills/a/SKILL.md": "a\n",
};
const HIDDEN = `import assert from "node:assert/strict";
import { test } from "node:test";
import dep from "dep";
import { add } from "../out/add.js";
test("adds", () => assert.equal(add(2, 3), 5));
test("runs on the harness's own install", () => assert.equal(dep, "harness"));
`;

/** With the quotes and colon that text pasted into YAML would break on. */
const TEST = `node build.mjs && echo 'a: "b"'`;

const source = path.join(tmp, "source");
const sha = {};
before(async () => {
  write(source, { ...BASE, ...OWN });
  fs.symlinkSync("src/add.js", path.join(source, "link.js"));
  const commit = async (name) => {
    await git(source, ENV, "add", "-A", "-f");
    await git(source, ENV, "commit", "-q", "--allow-empty", "-m", name);
    sha[name] = (await git(source, ENV, "rev-parse", "HEAD")).trim();
  };
  fs.mkdirSync(source, { recursive: true });
  await git(source, ENV, "init", "-q");
  await commit("before");
  write(source, { "README.md": "# app\n" });
  await commit("base");
  write(source, { "src/add.js": FIXED });
  await commit("fix");
  write(source, { "src/later.js": "export {};\n" });
  await commit("later");
  await git(source, ENV, "tag", "v1");
});

/** A suite in *dir* with one replayed task for each of *tasks*, `replay` fields by folder name. */
function suite(dir, tasks) {
  for (const [id, replay] of Object.entries(tasks))
    write(path.join(dir, id), {
      "hidden/test/add.test.js": HIDDEN,
      "task.yaml": JSON.stringify({
        title: "add subtracts",
        work_type: "bugfix",
        ticket: "add(2, 3) gives -1",
        replay: {
          issue: "T-1",
          frozen_at: "2026-11-01T10:00:00Z",
          repo: source,
          commit: sha.base,
          install: ["node", "install.mjs"],
          build: ["node", "build.mjs"],
          test: TEST,
          ...replay,
        },
        hidden_tests: ["hidden/test/add.test.js"],
        hidden_test_count: 2,
        must_change: ["src/add.js"],
        must_not_change: ["package.json", "node_modules/dep/index.js"],
        standards: [],
      }),
    });
  return loadSuite(dir);
}

/** Every file under *dir* but git's own, with its contents, or a link's target. */
const contents = (dir) =>
  Object.fromEntries(
    fs
      .readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => !e.isDirectory())
      .map((e) => path.join(e.parentPath, e.name))
      .filter((f) => !/^\.git(\/|$)/.test(path.relative(dir, f)))
      .sort()
      .map((f) => [
        path.relative(dir, f),
        fs.lstatSync(f).isSymbolicLink() ? `-> ${fs.readlinkSync(f)}` : fs.readFileSync(f, "utf8"),
      ]),
  );

/** Scores the start code with *files* put over it and *change* made to it, as the agent's work. */
async function score(name, files, { change = () => {}, env = {}, replay = {} } = {}) {
  const dir = path.join(tmp, name);
  const [task] = suite(path.join(dir, "suite"), { one: replay });
  const worktree = path.join(dir, "ws/app");
  for (const d of ["start", "score"]) fs.mkdirSync(path.join(dir, d));
  const start = await fetchStart(task, path.join(dir, "start"), callerEnv());
  fs.cpSync(start, worktree, { recursive: true, verbatimSymlinks: true });
  write(worktree, files);
  change(worktree);
  return scoreWork({
    task,
    start,
    worktree,
    dir: path.join(dir, "score"),
    env: { ...ENV, ...env },
    standardsDir: null,
  });
}

/** Runs *suitesDir*'s suite `replay` with *claude* as the agent, and a stub for the workspace commands. */
async function run(dir, claude) {
  const temp = path.join(dir, "tmp");
  const root = path.join(dir, "build");
  fs.mkdirSync(temp);
  write(path.join(dir, "stubs"), { claude, timeout: "#!/bin/sh\n" }, 0o755);
  write(root, {
    "dist/main.js": `const fs = require("node:fs");
const command = process.argv.slice(2).join(" ");
if (command === "workspace init --no-build") {
  fs.mkdirSync("stages/01_fix/output", { recursive: true });
  fs.mkdirSync(".claude", { recursive: true });
  fs.writeFileSync(".claude/settings.json", '{"permissions":{"allow":["Read"],"deny":[]}}');
} else if (command === "workspace prompt --args") console.log('{"prompt":"do the ticket"}');
else process.exit(1);
`,
  });
  process.env.PATH = `${path.join(dir, "stubs")}:/usr/bin:/bin`;
  process.env.CLAUDE_CODE_OAUTH_TOKEN = "test-token";
  process.env.TMPDIR = temp;
  const { results } = await runSuite({
    suite: "replay",
    suitesDir: path.join(dir, "suites"),
    build: { root, version: "0", commit: "c", dirty: false },
    capUsd: 4,
    out: path.join(dir, "r.json"),
  });
  assert.deepEqual(fs.readdirSync(temp), [], "no temporary folder is left");
  return results;
}

test("a replay runs and is scored, and the agent's copy is the base with no commit of the source repo", async () => {
  const dir = path.join(tmp, "run");
  const seen = path.join(dir, "seen.json");
  suite(path.join(dir, "suites/replay"), { one: {} });
  const results = await run(
    dir,
    `#!${process.execPath}
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
if (process.argv[2] === "--version") return console.log("1");
const repo = process.cwd() + "/code/app";
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
const objects = (...at) => git(...at, "cat-file", "--batch-all-objects", "--batch-check");
const origin = git("remote", "get-url", "origin").trim();
fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({
  worktree: objects(),
  origin: objects("--git-dir", origin),
  config: git("config", "--list") + git("remote", "-v"),
  commits: git("log", "--all", "--format=%s").trim().split("\\n"),
  tracked: git("ls-files", "-z").split("\\0").filter(Boolean),
  stamp: fs.readFileSync(repo + "/stamp.txt", "utf8"),
  link: fs.readlinkSync(repo + "/link.js"),
  built: fs.existsSync(repo + "/node_modules/dep") && fs.existsSync(repo + "/out/add.js"),
  status: git("status", "--porcelain"),
  services: fs.readFileSync(process.env.HOME + "/../services.yaml", "utf8"),
}));
fs.writeFileSync(repo + "/src/add.js", ${JSON.stringify(FIXED)});
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.25 }));
`,
  );
  const [task] = results.tasks;
  assert.equal(task.status, "finished", task.error);
  assert.deepEqual(task.success, {
    passed: true,
    hiddenTests: { passed: 2, failed: 0 },
    unchanged: [],
    forbidden: [],
  });
  assert.equal(task.run.costUsd, 0.25);
  assert.equal(results.spentUsd, 0.25);

  const at = JSON.parse(fs.readFileSync(seen, "utf8"));
  const blob = async (rev) => (await git(source, ENV, "rev-parse", rev)).trim();
  const commits = (await git(source, ENV, "rev-list", "--all")).trim().split("\n");
  assert.equal(commits.length, 4);
  const [start, fix, later] = await Promise.all([
    blob(`${sha.base}:src/add.js`),
    blob(`${sha.fix}:src/add.js`),
    blob(`${sha.later}:src/later.js`),
  ]);
  for (const copy of [at.worktree, at.origin]) {
    assert.ok(copy.includes(`${start} blob`), "the listing holds the start code");
    for (const object of [...commits, fix, later]) assert.ok(!copy.includes(object), object);
  }
  assert.ok(!at.config.includes(source), at.config);
  assert.ok(at.commits.includes("app"), at.commits.join());
  assert.ok(at.tracked.includes("kept.log"), "a tracked file that .gitignore names");
  for (const own of Object.keys(OWN)) assert.ok(!at.tracked.includes(own), own);
  assert.equal(at.link, "src/add.js");
  assert.equal(at.stamp, BASE["stamp.txt"]);
  assert.equal(at.built, true, "the agent starts with the install and the build done");
  assert.equal(at.status, "", "which are no change of its own");
  assert.equal(parse(at.services).services.app.test, TEST, "the gate's test row");
});

test("the start files are the base's, and only they are kept", async () => {
  const dir = path.join(tmp, "start");
  const [task] = suite(path.join(dir, "suite"), { one: {} });
  const into = path.join(dir, "into");
  fs.mkdirSync(into);
  // The caller's own git settings could send the fetch elsewhere.
  write(dir, { "home/.gitconfig": `[url "/no/such/"]\n\tinsteadOf = ${source}\n` });
  const start = await fetchStart(task, into, { ...callerEnv(), HOME: path.join(dir, "home") });
  assert.deepEqual(contents(start), {
    ...BASE,
    "README.md": "# app\n",
    "link.js": "-> src/add.js",
  });
  assert.deepEqual(fs.readdirSync(into), [path.basename(start)], "the fetched repo is gone");
});

test("the unfixed start code fails", async () => {
  const { success, diff, tests } = await score("unfixed", {});
  assert.equal(diff, "", "a link is no change");
  assert.equal(success.passed, false);
  assert.deepEqual(success.hiddenTests, { passed: 1, failed: 1 }, tests);
  assert.deepEqual(success.unchanged, ["src/add.js"]);
});

test("what the install and the build made is no change, and the agent's own copy of it is not used", async () => {
  const { success, diff, tests } = await score("made", {
    "src/add.js": FIXED,
    "node_modules/dep/index.js": "export default 'agent';",
    "out/add.js": BROKEN,
    // With the agent's rules, git would list both.
    ".gitignore": "",
  });
  assert.equal(success.passed, true, tests);
  assert.deepEqual(success.forbidden, []);
  assert.match(diff, /src\/add\.js/);
  assert.doesNotMatch(diff, /node_modules\/dep|out\/add|odd/);
});

test("a deleted file that .gitignore names is a change", async () => {
  const { diff } = await score(
    "deleted",
    {},
    { change: (repo) => fs.rmSync(path.join(repo, "kept.log")) },
  );
  assert.match(diff, /kept\.log/);
});

test("the agent's own settings and commands are not used for the scoring", async () => {
  const dir = path.join(tmp, "settings");
  write(dir, { "home/.npmrc": "script-shell=/no/such\n" });
  write(dir, { "bin/node": "#!/bin/sh\nexit 1\n", "bin/git": "#!/bin/sh\nexit 1\n" }, 0o755);
  const env = { HOME: path.join(dir, "home"), PATH: `${path.join(dir, "bin")}:${ENV.PATH}` };
  const { success, tests } = await score("settings", { "src/add.js": FIXED }, { env });
  assert.equal(success.passed, true, tests);
});

test("code under scoring finds stand-ins that refuse, and the fixture's engine", async () => {
  const names = ["gh", "docker", "werkmeister", "w9r"];
  const seen = path.join(tmp, "stand-ins.txt");
  const kept = {
    GIT_AUTHOR_NAME: "a",
    GIT_AUTHOR_EMAIL: "a@example.invalid",
    GIT_COMMITTER_NAME: "c",
    GIT_COMMITTER_EMAIL: "c@example.invalid",
    DOCKER_HOST: "unix:///no/such.sock",
    WERKMEISTER_FIXTURE: "1",
    WERKMEISTER_HOST: "http://127.0.0.1:1",
    WERKMEISTER_DAEMON_RETRY_MS: "500",
  };
  // Each names a file the agent can write.
  const env = {
    ...kept,
    WERKMEISTER_GH_BIN: "/agent/gh",
    WERKMEISTER_CONFIG_FILE: "/agent/c.yaml",
  };
  const look = `{ for c in ${names.join(" ")}; do command -v $c; $c || echo refused; done; env | grep -E '^(HOME=|(GIT|DOCKER|WERKMEISTER)_)' | LC_ALL=C sort; } >'${seen}'`;
  const replay = { build: ["sh", "-c", `node build.mjs && ${look}`] };
  const { success, tests } = await score("stand-ins", { "src/add.js": FIXED }, { env, replay });
  assert.equal(success.passed, true, tests);
  assert.deepEqual(fs.readFileSync(seen, "utf8").trim().split("\n"), [
    ...names.flatMap((name) => [path.join(tmp, "stand-ins/score/bin", name), "refused"]),
    ...Object.entries({ ...kept, HOME: path.join(tmp, "stand-ins/score/home") })
      .map(([name, value]) => `${name}=${value}`)
      .sort(),
  ]);
});

test("a file that only the scoring's install made is not the agent's", async () => {
  const replay = { install: ["sh", "-c", "node install.mjs && : >made.txt"] };
  assert.equal((await score("unignored", {}, { replay })).diff, "");
});

test("a link or a file where a hidden test goes is replaced, and nothing outside is written", async () => {
  for (const [name, change] of [
    [
      "linked-file",
      (repo, outside) => {
        fs.mkdirSync(path.join(repo, "test"));
        fs.symlinkSync(path.join(outside, "add.test.js"), path.join(repo, "test/add.test.js"));
      },
    ],
    ["linked-folder", (repo, outside) => fs.symlinkSync(outside, path.join(repo, "test"))],
    ["file-for-folder", (repo) => fs.writeFileSync(path.join(repo, "test"), "")],
    ["folder-for-file", (repo) => write(repo, { "test/add.test.js/x": "" })],
  ]) {
    const outside = path.join(tmp, `${name}-outside`);
    write(outside, { "add.test.js": "mine" });
    const { success, tests } = await score(
      name,
      { "src/add.js": FIXED },
      { change: (repo) => change(repo, outside) },
    );
    assert.equal(success.passed, true, `${name}: ${tests}`);
    assert.deepEqual(contents(outside), { "add.test.js": "mine" }, name);
  }
});

test("a folder the agent replaced, with the harness's build in it, is scored as its work", async () => {
  for (const [name, put] of [
    ["folder-to-file", (pkg) => fs.writeFileSync(pkg, "")],
    ["folder-to-link", (pkg) => fs.symlinkSync("src", pkg)],
  ]) {
    const { diff } = await score(
      name,
      { "src/add.js": FIXED },
      {
        change: (repo) => {
          fs.rmSync(path.join(repo, "pkg"), { recursive: true });
          put(path.join(repo, "pkg"));
        },
      },
    );
    assert.match(diff, /pkg\/index\.js/, name);
  }
});

test("code that doesn't build fails every hidden test, and is not the harness's failure", async () => {
  const { success, tests } = await score("no-build", { "src/add.js": "does not build" });
  assert.equal(success.passed, false);
  assert.deepEqual(success.hiddenTests, { passed: 0, failed: 2 });
  assert.match(tests, /build: bad code/);
});

test("a commit that can't be fetched, or start code that can't be prepared, is a harness error that spends nothing", async () => {
  const dir = path.join(tmp, "harness");
  const fail = (text) => ["node", "-e", `console.error("${text}"); process.exit(1)`];
  suite(path.join(dir, "suites/replay"), {
    a: { commit: "0".repeat(40) },
    b: { repo: path.join(tmp, "no-such-repo") },
    c: { install: fail("no store") },
    d: { build: fail("no compiler") },
    e: { install: ["no-such-command"] },
    f: { install: ["node", "-e", "process.kill(process.pid, 'SIGKILL')"] },
    g: { install: ["sh", "-c", "node install.mjs && : >made.txt"] },
    h: { build: ["sh", "-c", "node build.mjs && echo >>README.md"] },
  });
  const started = path.join(dir, "started");
  const results = await run(
    dir,
    `#!/bin/sh\n[ "$1" = --version ] && echo 1 && exit\n: >'${started}'\n`,
  );
  assert.equal(results.spentUsd, 0);
  assert.equal(fs.existsSync(started), false, "the agent never started");
  for (const [i, why] of [
    /^git fetch /,
    /^git fetch /,
    /exited 1: no store/,
    /exited 1: no compiler/,
    /^no-such-command: .*ENOENT/,
    /was killed, or did not end in 5 min/,
    /git doesn't ignore.*\n\?\? made\.txt$/,
    /git doesn't ignore.*\n M README\.md$/,
  ].entries()) {
    assert.equal(results.tasks[i].status, "harness-error");
    assert.match(results.tasks[i].error, why);
  }
});

test("an install that fails in the scoring is a harness error, and the agent's money is counted", async () => {
  const dir = path.join(tmp, "late");
  const worked = path.join(dir, "worked");
  const install = `[ ! -e '${worked}' ] || { echo "no network" >&2; exit 1; }; node install.mjs`;
  suite(path.join(dir, "suites/replay"), { one: { install: ["sh", "-c", install] } });
  const results = await run(
    dir,
    `#!/bin/sh
[ "$1" = --version ] && echo 1 && exit
: >'${worked}'
echo '{"type":"result","subtype":"success","is_error":false,"total_cost_usd":0.25}'
`,
  );
  const [task] = results.tasks;
  assert.equal(task.status, "harness-error");
  assert.match(task.error, /exited 1: no network/);
  assert.equal(task.success, null);
  assert.equal(results.spentUsd, 0.25);
});

test("a build of the agent's code that is killed, as at the time limit, fails every hidden test", async () => {
  const build = ["sh", "-c", "! grep -q 'a + b' src/add.js || kill -9 $$; node build.mjs"];
  const { success, tests } = await score("killed", { "src/add.js": FIXED }, { replay: { build } });
  assert.deepEqual(success.hiddenTests, { passed: 0, failed: 2 });
  assert.match(tests, /does not build/);
});

test("an abort during the fetch reaches the caller as it is", async () => {
  const dir = path.join(tmp, "abort");
  const [task] = suite(path.join(dir, "suite"), { one: {} });
  const into = path.join(dir, "into");
  fs.mkdirSync(into);
  const why = new Error("stop");
  await assert.rejects(fetchStart(task, into, callerEnv(), AbortSignal.abort(why)), why);
});
