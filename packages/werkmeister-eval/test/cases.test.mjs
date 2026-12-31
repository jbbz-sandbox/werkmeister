// `standards cases`, run as a person runs it, with a stub `claude` on a stub-only PATH.
// Run: pnpm run build && node --test test/cases.test.mjs
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const CLI = fileURLToPath(new URL("../dist/standards.mjs", import.meta.url));
const FIXTURE = fileURLToPath(new URL("fixtures/standards", import.meta.url));

// Writes code that follows the standard, except in the arm that never got one (unless STUB_ALWAYS_GOOD).
const STUB = `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("stub 1"); process.exit(); }
const file = /\`(src\\/[\\w.]+)\`/.exec(args[args.indexOf("-p") + 1])[1];
const arm = fs.existsSync("stages") ? "J" : fs.existsSync(".claude/skills") ? "F" : "A";
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ arm, args }) + "\\n");
const good = "perPage; throw new NotFoundException(); log({ userId, reason });";
const bad = "offset; findById(id); log(\`\${userId}\`);";
fs.writeFileSync(file, arm === "A" && !process.env.STUB_ALWAYS_GOOD ? bad : good);
const cost = process.env.STUB_COST;
for (const event of [
  { type: "system", subtype: "init", skills: [] },
  { type: "assistant", message: { content: [{ type: "tool_use", id: "1", name: "Write", input: { file_path: file } }] } },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "1", content: "ok" }] } },
  { type: "result", is_error: false, num_turns: 1, ...(cost ? { total_cost_usd: Number(cost) } : {}) },
]) console.log(JSON.stringify(event));
`;

// The same for Codex, whose calls are read from its session file and which reports no cost.
const CODEX_STUB = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("stub 1"); process.exit(); }
const file = /\`(src\\/[\\w.]+)\`/.exec(args.at(-1))[1];
const arm = fs.existsSync("stages") ? "J" : fs.existsSync(".agents/skills") ? "F" : "A";
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ arm, args }) + "\\n");
fs.writeFileSync(file, arm === "A" ? "offset; findById(id);" : "perPage; throw new NotFoundException();");
const id = "thread-" + process.pid;
const sessions = path.join(process.env.CODEX_HOME, "sessions");
fs.mkdirSync(sessions, { recursive: true });
const input = "*** Begin Patch\\n*** Update File: " + file + "\\n*** End Patch";
fs.writeFileSync(path.join(sessions, id + ".jsonl"), [
  { type: "custom_tool_call", call_id: "1", name: "apply_patch", input },
  { type: "custom_tool_call_output", call_id: "1", output: "ok" },
].map((payload) => JSON.stringify({ type: "response_item", payload })).join("\\n"));
console.log(JSON.stringify({ type: "thread.started", thread_id: id }));
console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }));
`;

async function withSetup(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w9r-sd-cases-"));
  const bin = path.join(dir, "bin");
  const standards = path.join(dir, "standards");
  const log = path.join(dir, "log");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "claude"), STUB, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "codex"), CODEX_STUB, { mode: 0o755 });
  fs.cpSync(FIXTURE, standards, { recursive: true });
  const env = {
    ...process.env,
    PATH: bin,
    CODEX_HOME: path.join(dir, "codex"),
    STUB_LOG: log,
    STUB_COST: "0.01",
    WERKMEISTER_ROOT_PINNED: "1",
  };
  const run = (args, extra = {}) =>
    new Promise((resolve) => {
      const dirs = ["--standards-dir", standards, "--results-dir", dir];
      execFile(
        process.execPath,
        [CLI, "cases", ...args, ...dirs],
        { env: { ...env, ...extra } },
        (e, stdout, stderr) => resolve({ code: e?.code ?? 0, stdout, stderr }),
      );
    });
  const calls = () =>
    fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map(JSON.parse) : [];
  const runFiles = () => {
    const runs = path.join(dir, "cases", "runs");
    return fs.existsSync(runs) ? fs.readdirSync(runs).filter((f) => f.endsWith(".json")) : [];
  };
  try {
    await fn({ standards, run, calls, runFiles });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("selfcheck builds every arm of every harness", async () => {
  const env = { ...process.env, WERKMEISTER_ROOT_PINNED: "1" };
  const args = [CLI, "selfcheck", "--standards-dir", FIXTURE];
  const { stdout } = await promisify(execFile)(process.execPath, args, { env });
  assert.equal(stdout, "selfcheck ok\n");
});

const SERVICE = ["--standard", "service", "--repeats", "1"];
const PAGED = [...SERVICE, "--kind", "plain"];

test("one command runs a standard's cases with no standard, JIT and ICM, and a rerun resumes", () =>
  withSetup(async ({ run, calls, runFiles }) => {
    const first = await run(SERVICE);
    assert.equal(first.code, 0, first.stderr);
    assert.equal(
      first.stdout,
      [
        "service, claude-haiku-5-5, 1 repeats",
        "case            kind      no standard  JIT  ICM",
        "missing-record  plain     0/1          1/1  1/1",
        "missing-record  conflict  0/1          1/1  1/1",
        "paginated-list  plain     0/1          1/1  1/1",
        "paginated-list  conflict  0/1          1/1  1/1",
        "",
      ].join("\n"),
    );
    assert.equal(calls().length, 12);
    for (const { args } of calls())
      assert.equal(args[args.indexOf("--max-budget-usd") + 1], "0.25", "the CLI's own limit");
    assert.match(runFiles().join(), /^cases-service-claude-claude-haiku-5-5-[0-9a-f]{12}\.json$/);
    const again = await run(SERVICE);
    assert.equal(again.stdout, first.stdout);
    assert.equal(calls().length, 12);
  }));

test("a changed standard starts a new run file; a changed check rescores the old one", () =>
  withSetup(async ({ standards, run, calls, runFiles }) => {
    const row = (r) => /paginated-list +plain +(.*)/.exec(r.stdout)[1].split(/ +/).slice(0, 3);
    assert.deepEqual(row(await run(PAGED)), ["0/1", "1/1", "1/1"]);
    const [n] = [calls().length];

    const dir = path.join(standards, "service", "eval", "paginated-list");
    const read = (f) => fs.readFileSync(path.join(dir, f), "utf8");
    const [good, bad, yaml] = ["good.ts", "bad.ts", "case.yaml"].map(read);
    fs.writeFileSync(path.join(dir, "good.ts"), bad);
    fs.writeFileSync(path.join(dir, "bad.ts"), good);
    fs.writeFileSync(
      path.join(dir, "case.yaml"),
      yaml
        .replace("perPage: \\bperPage\\b", "perPage: \\boffset\\b")
        .replace("offset: \\boffset\\b", "offset: \\bperPage\\b"),
    );
    assert.deepEqual(row(await run(PAGED)), ["1/1", "0/1", "0/1"], "the saved code, scored again");
    assert.equal(calls().length, n);
    assert.equal(runFiles().length, 1);

    fs.appendFileSync(path.join(standards, "service", "STANDARD.md"), "\nOne more rule.\n");
    await run(PAGED);
    assert.equal(calls().length, 2 * n);
    assert.equal(runFiles().length, 2);
  }));

test("two standards write two run files", () =>
  withSetup(async ({ run, runFiles }) => {
    const runs = await Promise.all(
      ["service", "observability"].map((s) =>
        run(["--standard", s, "--repeats", "1", "--kind", "plain"]),
      ),
    );
    assert.deepEqual(
      runs.map((r) => r.code),
      [0, 0],
    );
    assert.deepEqual(
      runFiles()
        .map((f) => f.split("-")[1])
        .sort(),
      ["observability", "service"],
    );
  }));

test("the cap stops the run before it is passed, and counts this run only", () =>
  withSetup(async ({ run, calls }) => {
    const capped = [...SERVICE, "--cap-usd", "1"];
    // no cost reported, so each trial counts as $0.25: four fit, with four workers asking at once
    const first = await run(capped, { STUB_COST: "" });
    assert.equal(first.code, 2);
    assert.match(
      first.stderr,
      /STOP: this run's \$1\.00 \+ \$0\.25 for the next trial would pass cap \$1/,
    );
    assert.match(first.stdout, /no control result/, "the table so far is still printed");
    assert.equal(calls().length, 4);

    await run(capped, { STUB_COST: "" });
    assert.equal(calls().length, 8, "a rerun gets the cap again");

    // cheap trials: a worker that is refused stops alone, and the rest finish the queue
    const cheap = await run([...SERVICE, "--cap-usd", "0.6"]);
    assert.equal(cheap.code, 0, cheap.stderr);
    assert.equal(calls().length, 12);
  }));

test("codex runs the three arms under a trial cap, which stops the run", () =>
  withSetup(async ({ run, calls }) => {
    const codex = [...PAGED, "--harness", "codex", "--model", "m", "--cap-trials"];
    const capped = await run([...codex, "2"]);
    assert.equal(capped.code, 2);
    assert.match(capped.stderr, /trial cap 2 reached/);
    assert.equal(calls().length, 2);

    const whole = await run([...codex, "6"]);
    assert.equal(whole.code, 0, whole.stderr);
    assert.match(whole.stdout, /missing-record +plain +0\/1 +1\/1 +1\/1\n/);
    assert.match(whole.stdout, /paginated-list +plain +0\/1 +1\/1 +1\/1\n/);
    assert.equal(calls().length, 6, "the first two trials are kept");
  }));

test("a case the control already applies is flagged", () =>
  withSetup(async ({ run }) => {
    const r = await run(PAGED, { STUB_ALWAYS_GOOD: "1" });
    assert.equal(r.code, 0, r.stderr);
    assert.match(
      r.stdout,
      /paginated-list +plain +1\/1 +1\/1 +1\/1 +can't show an effect: applied without the standard\n/,
    );
  }));

test("a broken case, a universal standard, opencode, and codex or grok without a trial cap are refused before any trial", () =>
  withSetup(async ({ standards, run, calls }) => {
    for (const [args, want] of [
      [[], /cases needs --standard/],
      [["--standard", "comments"], /comments is a universal standard/],
      [["--standard", "nope"], /nope has no cases in /],
      [["--standard", "service", "--harness", "opencode"], /can't run on opencode/],
      [["--standard", "service", "--harness", "codex", "--model", "m"], /codex reports no cost/],
      [["--standard", "service", "--harness", "grok", "--cap-trials", "3"], /grok reports no cost/],
      [
        ["--standard", "service", "--harness", "codex", "--model", "m"].concat(
          ["--cap-trials", "3", "--cap-usd", "1"], // a dollar cap would never stop it
        ),
        /codex reports no cost/,
      ],
      [["--standard", "service", "--cap-usd", "two"], /--cap-usd takes a number/],
      [["--standard", "service", "--repeats", "0"], /--repeats takes a whole number/],
    ]) {
      const r = await run(args);
      assert.equal(r.code, 1, args.join(" "));
      assert.match(r.stderr, want);
    }
    const dir = path.join(standards, "service", "eval", "paginated-list");
    fs.copyFileSync(path.join(dir, "bad.ts"), path.join(dir, "good.ts"));
    const r = await run(SERVICE);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /service\/eval\/paginated-list: good\.ts: the check says violated/);
    assert.deepEqual(calls(), []);
  }));
