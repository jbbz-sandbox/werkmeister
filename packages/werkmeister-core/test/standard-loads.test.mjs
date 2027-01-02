// SW-1683: which standards a session loaded, before or after the first edit they govern, read from
// synthetic JIT and ICM transcripts; close-out logs one standard.load per session and standard.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

import { sandboxHome } from "../dist/config.js";
import { metricsPath } from "../dist/metrics.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { workspaceSlice } from "../dist/run_history.js";
import { recordStandardLoads, standardLoads } from "../dist/standard_loads.js";
import { writeUsageSnapshot } from "../dist/usage_snapshot.js";
import { asRecordWorktree, pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js").default;
const validate = new Ajv2020({
  formats: { "date-time": (s) => !Number.isNaN(Date.parse(s)), uri: (s) => URL.canParse(s) },
}).compile(
  JSON.parse(
    fs.readFileSync(
      new URL(
        "../../../docs/superpowers/specs/2026-11-15-metrics-events.schema.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
);

const WS = "/w/ws-a";
const APP = `${WS}/code/app`;
const body = (name) =>
  [
    `# ${name} coding standard`,
    "",
    ...[1, 2, 3, 4].map((n) => `- Made-up ${name} rule number ${n}.`),
  ].join("\n");
const standard = (name, globs = null, exceptRepos = []) => ({
  name,
  body: body(name),
  globs,
  exceptRepos,
});
const COMMENTS = standard("comments");
const TESTING = standard("testing", ["**/*.test.mjs"]);

let ids = 0;
const AT = "2026-12-01T10:00:00.000Z";
const row = (type, content) => ({ type, timestamp: AT, cwd: WS, message: { content } });
/** A tool call and its result, as Claude Code writes them: two rows, joined by id. */
const call = (name, input, content = "ok", is_error) => {
  const id = `toolu_${++ids}`;
  return [
    row("assistant", [{ type: "tool_use", id, name, input }]),
    row("user", [{ type: "tool_result", tool_use_id: id, content, ...(is_error && { is_error }) }]),
  ];
};
const skill = (name) => call("Skill", { skill: `w9r-${name}-standard` }, "Launching skill");
const cat = (...names) =>
  call("Bash", { command: 'for d in $ALL; do cat "$d"; done' }, names.map(body).join("\n"));
const edit = (file = `${APP}/src/a.mjs`) => call("Edit", { file_path: file });
const bash = (command) => call("Bash", { command });
const compaction = () => [
  { type: "system", subtype: "compact_boundary", timestamp: AT },
  { type: "user", isCompactSummary: true, timestamp: AT, message: { content: body("comments") } },
];

const jsonl = (...rows) =>
  rows
    .flat()
    .map((r) => `${JSON.stringify(r)}\n`)
    .join("");
const loadsOf = (standards, ...rows) =>
  Object.fromEntries(
    standardLoads(jsonl(...rows), standards, WS, [APP, `${WS}/code/lib`]).loads.map(
      ({ standard: s, ...l }) => [s, l],
    ),
  );
const one = (...rows) => loadsOf([COMMENTS], ...rows).comments;

for (const [strategy, load] of [
  ["JIT, a skill call", () => skill("comments")],
  ["ICM, the text in a tool result", () => cat("comments")],
]) {
  test(`${strategy}: loaded before the first governed edit, after it, or never`, () => {
    assert.deepEqual(one(load(), edit()), { loaded: "before", edits: 1, stale_edits: 0 });
    assert.deepEqual(one(edit(), load(), edit()), { loaded: "after", edits: 2, stale_edits: 0 });
    assert.deepEqual(one(edit()), { loaded: "never", edits: 1, stale_edits: 0 });
    assert.deepEqual(one(load()), { loaded: "before", edits: 0, stale_edits: 0 });
  });

  test(`${strategy}: edits after a compaction are stale until the standard is loaded again`, () => {
    assert.deepEqual(one(load(), edit(), compaction(), edit(), edit()), {
      loaded: "before",
      edits: 3,
      stale_edits: 2,
    });
    assert.deepEqual(one(load(), compaction(), edit(), load(), edit()), {
      loaded: "before",
      edits: 2,
      stale_edits: 1,
    });
    // Never loaded, so nothing went stale.
    assert.equal(one(edit(), compaction(), edit()).stale_edits, 0);
  });
}

test("a skill Claude Code puts back after a compaction is in context again", () => {
  const putBack = (name) => ({
    type: "attachment",
    attachment: { type: "invoked_skills", skills: [{ name, path: "p", content: "cut short" }] },
  });
  const after = (name) => one(skill("comments"), compaction(), putBack(name), edit());
  assert.equal(after("w9r-comments-standard").stale_edits, 0);
  assert.equal(after("werkmeister:w9r-comments-standard").stale_edits, 0);
  assert.equal(after("w9r-testing-standard").stale_edits, 1);
});

test("one shell loop that prints several standards loads each of them, with no path to go by", () => {
  const rows = [cat("comments", "testing"), edit(`${APP}/test/a.test.mjs`)];
  assert.ok(!jsonl(...rows).includes("STANDARD.md"));
  const l = loadsOf([COMMENTS, TESTING, standard("security")], ...rows);
  assert.deepEqual(
    Object.entries(l).map(([s, x]) => [s, x.loaded]),
    [
      ["comments", "before"],
      ["testing", "before"],
      ["security", "never"],
    ],
  );
});

test("a skill call that failed is no load, and a plugin's prefix on the name is", () => {
  const failed = call(
    "Skill",
    { skill: "w9r-comments-standard" },
    "<tool_use_error>Unknown skill: w9r-comments-standard</tool_use_error>",
    true,
  );
  assert.equal(one(failed, edit()).loaded, "never");
  const prefixed = call("Skill", { skill: "werkmeister:w9r-comments-standard" });
  assert.equal(one(prefixed, edit()).loaded, "before");
  // No result at all: the session was stopped first.
  assert.equal(one(skill("comments")[0], edit()).loaded, "never");
});

test("a subagent's rows in the session's file are not the session's loads or edits", () => {
  const sub = (rows) => rows.map((r) => ({ ...r, isSidechain: true }));
  assert.deepEqual(one(sub(cat("comments")), sub(edit()), edit()), {
    loaded: "never",
    edits: 1,
    stale_edits: 0,
  });
});

test("an edit the gate denied is not the first edit; one sent beside the load came before it", () => {
  const denied = call("Edit", { file_path: `${APP}/src/a.mjs` }, "Standards gate: …", true);
  assert.deepEqual(one(denied, skill("comments"), edit()), {
    loaded: "before",
    edits: 1,
    stale_edits: 0,
  });
  // icm's gate puts the standard's text in the deny itself (SW-1535).
  const delivered = call(
    "Edit",
    { file_path: `${APP}/src/a.mjs` },
    `Standards gate:\n${body("comments")}`,
    true,
  );
  assert.deepEqual(one(delivered, edit()), { loaded: "before", edits: 1, stale_edits: 0 });
  const [loadCall, loadResult] = cat("comments");
  const [editCall, editResult] = edit();
  assert.equal(one(loadCall, editCall, loadResult, editResult).loaded, "after");
});

test("a heading alone is no load; a numbered Read in two parts is, unless a compaction parts them", () => {
  assert.equal(
    one(call("Bash", { command: "x" }, body("comments").split("\n")[0]), edit()).loaded,
    "never",
  );
  const numbered = body("comments")
    .split("\n")
    .map((l, i) => `${i + 1}\t${l}`);
  // Five telling lines: two in the first part, one more in the second.
  const first = call("Read", {}, numbered.slice(0, 3).join("\n"));
  const second = call("Read", {}, [{ type: "text", text: numbered[3] }]);
  assert.equal(one(first, edit()).loaded, "never");
  assert.equal(one(first, second, edit()).loaded, "before");
  assert.equal(one(first, compaction(), second, edit()).loaded, "never");
});

test("a standard counts only edits of files it governs, in repos that did not opt out", () => {
  const src = edit();
  const spec = edit(`${APP}/test/a.test.mjs`);
  const lib = edit(`${WS}/code/lib/b.test.mjs`);
  const record = edit(`${WS}/stages/01/output/notes.test.mjs`);
  const l = loadsOf(
    [COMMENTS, TESTING, standard("ui", ["**/*"], ["lib"])],
    ...[src, spec, lib, record],
  );
  assert.deepEqual([l.comments.edits, l.testing.edits, l.ui.edits], [3, 2, 2]);
});

test("every edit tool counts, a notebook's by its own path field; reading a file does not", () => {
  const file_path = `${APP}/src/a.mjs`;
  for (const tool of ["Edit", "Write", "MultiEdit"])
    assert.equal(one(call(tool, { file_path })).edits, 1, tool);
  assert.equal(one(call("NotebookEdit", { notebook_path: `${APP}/a.ipynb` })).edits, 1);
  assert.equal(one(call("Read", { file_path })).edits, 0);
});

test("files written through the shell count: redirects, tee, sed -i, perl -i, cp and mv, after a cd", () => {
  for (const command of [
    "cd code/app && echo x > src/a.mjs",
    `printf x | tee ${APP}/src/a.mjs`,
    "sed -i 's/a/b/' code/app/src/a.mjs",
    "perl -pi -e 's/a/b/' code/app/src/a.mjs",
    "cp /tmp/a.mjs code/app/src/",
    "mv /tmp/a.mjs code/app/src/a.mjs",
  ])
    assert.equal(one(bash(command)).edits, 1, command);
  for (const command of [
    "cat code/app/src/a.mjs > /tmp/a.mjs",
    "sed -n 1p code/app/src/a.mjs",
    "echo 'x > code/app/src/a.mjs'",
    "cp code/app/src/a.mjs /tmp/a.mjs",
  ])
    assert.equal(one(bash(command)).edits, 0, command);
  assert.equal(loadsOf([TESTING], bash("cp /tmp/a.test.mjs code/app/test/")).testing.edits, 1);
});

test("a shell line that wrote and then failed counts as an edit; one that was blocked does not", () => {
  const command = "sed -i 's/a/b/' code/app/src/a.mjs && npm test";
  const failed = call("Bash", { command }, "Exit code 1\n2 tests failed", true);
  assert.deepEqual(one(failed, skill("comments")), { loaded: "after", edits: 1, stale_edits: 0 });
  for (const why of ["PreToolUse:Bash hook error: refused", "Permission to use Bash was denied"])
    assert.equal(one(call("Bash", { command }, why, true)).edits, 0, why);
});

test("lines that are no rows are skipped, and a transcript with no time has none", () => {
  const text = `null\nnot json\n\n${jsonl(cat("comments"), edit())}{"type":"assi`;
  assert.equal(standardLoads(text, [COMMENTS], WS, [APP]).loads[0].loaded, "before");
  assert.equal(standardLoads("{}", [COMMENTS], WS, [APP]).at, null);
});

const git = (cwd, ...args) =>
  promisify(execFile)(
    "git",
    ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args],
    { cwd },
  );

for (const strategy of ["icm", "jit"])
  test(`close-out logs one standard.load per session and active standard, once (${strategy})`, async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "standard-loads-")));
    const tree = path.join(root, "standards");
    const module = (name, meta) => {
      fs.mkdirSync(path.join(tree, name), { recursive: true });
      const text = `---\ndomain: ${name}\n${meta}\nsummary: s\n---\n\n${body(name)}\n`;
      fs.writeFileSync(path.join(tree, name, "STANDARD.md"), text);
    };
    // A universal standard governs every file, whatever its globs say.
    module("comments", 'universal: 1\napplies_to:\n  - "**/*.none"');
    module("testing", 'applies_to:\n  - "**/*.test.mjs"');
    module("bare", "phase: [implement]"); // no globs: governs nothing, as in gate.ts
    module("ui", 'applies_to:\n  - "**/*.tsx"'); // not active here

    const ws = path.join(root, "ws-a");
    const app = path.join(ws, "code", "app");
    fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
    const setStrategy = (id) =>
      fs.writeFileSync(
        path.join(ws, ".werkmeister", "workspace.yml"),
        `context_strategy: ${id}\nrun_id: run-1\nstandards_override:\n  add: [testing, bare]\n`,
      );
    setStrategy(strategy);
    const lib = path.join(ws, "code", "lib"); // opts out of comments
    for (const repo of [app, lib]) {
      fs.mkdirSync(repo, { recursive: true });
      await git(repo, "init", "-q");
    }
    // The record branch's first own commit starts the run.
    const commit = (date) =>
      git(
        ws,
        ...["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q"],
        ...["--allow-empty", "-m", "c", `--date=${date}`],
      );
    await git(ws, "init", "-q");
    await commit("2026-10-01T00:00:00Z");
    await git(ws, "update-ref", "refs/remotes/origin/main", "HEAD");
    await commit("2026-11-30T00:00:00Z");
    asRecordWorktree(ws, path.join(root, "repos"));

    try {
      await withSandboxHome(
        async (home) => {
          const project = path.join(
            os.homedir(),
            ".claude",
            "projects",
            ws.replace(/[^a-zA-Z0-9]/g, "-"),
          );
          // No session files: nothing to log and nothing to warn about.
          const quiet = collectingReporter();
          await withReporter(quiet, () => recordStandardLoads(ws));
          fs.mkdirSync(project, { recursive: true });
          await withReporter(quiet, () => recordStandardLoads(ws));
          const load = strategy === "icm" ? cat("comments") : skill("comments");
          fs.writeFileSync(
            path.join(project, "s1.jsonl"),
            jsonl(
              ...[load, edit(`${app}/a.test.mjs`), compaction(), edit(`${app}/a.mjs`)],
              edit(`${lib}/b.test.mjs`),
            ),
          );
          fs.writeFileSync(path.join(project, "s2.jsonl"), jsonl(bash("ls")));
          // An earlier run of the same workspace name left this one in the same folder.
          const old = "2026-11-01T10:00:00.000Z";
          fs.writeFileSync(
            path.join(project, "s0.jsonl"),
            jsonl(edit(`${app}/a.mjs`).map((r) => ({ ...r, timestamp: old }))),
          );

          // Sessions but no standards: the same.
          fs.renameSync(tree, `${tree}-away`);
          await withReporter(quiet, () => recordStandardLoads(ws));
          fs.renameSync(`${tree}-away`, tree);
          assert.equal(quiet.text(), "");
          assert.ok(!fs.existsSync(metricsPath(AT)));

          // A failure warns and returns, so close-out goes on.
          const warned = collectingReporter();
          setStrategy("nope");
          await withReporter(warned, () => recordStandardLoads(ws));
          assert.match(warned.text(), /could not record standard\.load: .*nope/);
          setStrategy(strategy);

          await writeUsageSnapshot(ws, "ws-a", {}, "shipped");
          const log = metricsPath(AT);
          assert.ok(log.startsWith(home + path.sep) && log.startsWith(sandboxHome()), log);
          const read = () =>
            fs
              .readFileSync(log, "utf8")
              .trim()
              .split("\n")
              .map((l) => JSON.parse(l))
              .filter((e) => e.event === "standard.load");
          const events = read();
          for (const e of events) assert.ok(validate(e), JSON.stringify(validate.errors));
          const shared = {
            v: 1,
            at: AT,
            event: "standard.load",
            workspace: "ws-a",
            strategy,
            run_id: "run-1",
          };
          const want = [
            ["s1", "bare", "never", 0, 0],
            ["s1", "comments", "before", 2, 1],
            ["s1", "testing", "never", 2, 0],
            ["s2", "bare", "never", 0, 0],
            ["s2", "comments", "never", 0, 0],
            ["s2", "testing", "never", 0, 0],
          ].map(([session, s, loaded, edits, stale_edits]) => ({
            ...shared,
            session,
            standard: s,
            loaded,
            edits,
            stale_edits,
          }));
          const key = (e) => `${e.session}|${e.standard}`;
          assert.deepEqual(
            events.sort((a, b) => key(a).localeCompare(key(b))),
            want,
          );
          // What close-out pushes on the record branch, for a teammate's rebuild.
          const slice = workspaceSlice(ws).filter((l) => l.includes('"standard.load"'));
          assert.equal(slice.length, want.length);
          assert.ok(!fs.existsSync(metricsPath(old)), "the earlier run's session is not logged");

          await writeUsageSnapshot(ws, "ws-a", {}, "shipped");
          assert.equal(read().length, want.length, "a close-out retry logs nothing more");
        },
        {
          config: `overrides:\n  standards_dir: ${tree}\npaths:\n  workspaces_root: ${root}\n  repos_root: ${root}/repos\n`,
          services: "services: {}\nrepos:\n  lib:\n    standards_remove: [comments]\n",
        },
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
