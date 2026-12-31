// SW-1663: a failed test that left a server open kept `node --test` alive for good.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import ts from "typescript";

const REPO = path.resolve(import.meta.dirname, "../../..");
const RUN_TESTS = "packages/werkmeister-core/run-tests.sh";

test("every node --test a package script or run-tests.sh runs passes --test-force-exit, with blocking stdout", () => {
  const commands = ["apps", "packages", "plugins"]
    .flatMap((top) => fs.readdirSync(path.join(REPO, top)).map((p) => `${top}/${p}/package.json`))
    .concat("package.json")
    .filter((f) => fs.existsSync(path.join(REPO, f)))
    .flatMap((f) =>
      Object.entries(JSON.parse(fs.readFileSync(path.join(REPO, f), "utf8")).scripts ?? {}).map(
        ([name, cmd]) => [`${f} ${name}`, cmd],
      ),
    );
  for (const line of fs.readFileSync(path.join(REPO, RUN_TESTS), "utf8").split("\n"))
    if (!line.startsWith("#")) commands.push([RUN_TESTS, line]);
  const runs = commands.flatMap(([where, cmd]) =>
    [...cmd.matchAll(/node --test\b(?!-)(.*?)(?=&&|\|\||$)/g)].map((m) => [where, m[1]]),
  );
  assert.ok(runs.length >= 14, `only ${runs.length} runs found`);
  assert.deepEqual(
    runs
      .filter(
        ([, args]) =>
          !/ --test-force-exit --require \.(\.\/\.\.)?\/scripts\/blocking-stdout\.cjs /.test(
            `${args} `,
          ),
      )
      .map(([where]) => where),
    [],
  );
});

/** Whether *node* holds a match for *is* outside any function body: what runs while the file loads. */
const onLoad = (node, is) =>
  is(node) || (!ts.isFunctionLike(node) && !!ts.forEachChild(node, (c) => onLoad(c, is)));
const registers = (n) =>
  ts.isCallExpression(n) &&
  /^(test|it|describe|suite)(\.(only|skip|todo))?$/.test(n.expression.getText());
const awaits = (n) => ts.isAwaitExpression(n) || (ts.isForOfStatement(n) && !!n.awaitModifier);

/** The line of the first top-level await that runs once a test is registered, or null. */
function lateAwait(text) {
  const file = ts.createSourceFile("x.mjs", text, ts.ScriptTarget.Latest, true);
  const first = file.statements.findIndex((s) => onLoad(s, registers));
  if (first < 0) return null;
  // The first registering statement too: a loop that awaits and registers does both each round.
  const late = file.statements.slice(first).find((s) => onLoad(s, awaits));
  return late ? file.getLineAndCharacterOfPosition(late.getStart()).line + 1 : null;
}

test("no node:test file awaits at its top level after its first test: --test-force-exit drops the tests below", () => {
  assert.equal(lateAwait('test("a", async () => { await x; });\ntest("b", () => {});'), null);
  assert.equal(lateAwait('await x;\ntest("a", () => {});\nconst s = "\\nawait y;";'), null);
  assert.equal(lateAwait('test("a", () => {});\nconst { b } = await import("b");'), 2);
  assert.equal(
    lateAwait("for (const f of fs) {\n  const m = await f();\n  test(m, () => {});\n}"),
    1,
  );

  const files = ["apps", "packages", "plugins", "scripts"].flatMap(function walk(dir) {
    return fs.readdirSync(path.join(REPO, dir), { withFileTypes: true }).flatMap((e) => {
      if (["node_modules", "dist", "coverage"].includes(e.name)) return [];
      const rel = `${dir}/${e.name}`;
      return e.isDirectory() ? walk(rel) : e.name.endsWith(".mjs") ? [rel] : [];
    });
  });
  const tests = files
    .map((f) => [f, fs.readFileSync(path.join(REPO, f), "utf8")])
    .filter(([, text]) => /from "node:test"/.test(text));
  assert.ok(tests.length > 300, `only ${tests.length} test files found`);
  assert.deepEqual(
    tests.flatMap(([f, text]) => {
      const line = lateAwait(text);
      return line ? [`${f}:${line}`] : [];
    }),
    [],
    "move the await above the file's first test",
  );
});

/** A temp repo with the real run-tests.sh and the scripts it names: isolated.test.mjs gets its own process, shared.test.mjs doesn't. */
function fixtureRepo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "force-exit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (file, body) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), body);
    return path.join(root, file);
  };
  const core = "packages/werkmeister-core";
  const runTests = fs.readFileSync(path.join(REPO, RUN_TESTS), "utf8");
  put(RUN_TESTS, runTests);
  for (const [, script] of runTests.matchAll(/\.\.\/\.\.\/(scripts\/[\w.-]+)/g))
    put(script, fs.readFileSync(path.join(REPO, script)));
  put(`${core}/test/no-gh.sh`, "#!/bin/sh\n");
  put(`${core}/test/shared-process.list`, "test/shared.test.mjs\n");
  // A nested node --test sees NODE_TEST_CONTEXT and skips running its files.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const run = async (name, { extraEnv = {}, stdout = "pipe" } = {}) => {
    // Its own process group, so a run that hangs is killed whole, node included.
    const child = spawn("sh", ["run-tests.sh", `test/${name}.test.mjs`], {
      cwd: path.join(root, core),
      env: { ...env, HOME: path.join(root, "home"), ...extraEnv },
      stdio: ["ignore", stdout, "pipe"],
      detached: true,
    });
    const deadline = setTimeout(() => process.kill(-child.pid, "SIGKILL"), 30_000);
    let out = "";
    for (const stream of [child.stdout, child.stderr])
      stream?.setEncoding("utf8").on("data", (d) => {
        out += d;
      });
    const [code, signal] = await once(child, "close");
    clearTimeout(deadline);
    assert.equal(signal, null, `${name}: still running after 30 s\n${out}`);
    return { code, out };
  };
  return { put, run, putTest: (name, body) => put(`${core}/test/${name}.test.mjs`, body) };
}

test("run-tests.sh ends with exit 1 when a failing test leaves a server open, in both isolation modes", async (t) => {
  const { run, putTest } = fixtureRepo(t);
  for (const name of ["isolated", "shared"]) {
    putTest(
      name,
      `import { test } from "node:test";
import { createServer } from "node:http";
test("${name} fails and leaves a server open", async () => {
  await new Promise((r) => createServer().listen(0, "127.0.0.1", r));
  throw new Error("x");
});
`,
    );
    const { code, out } = await run(name);
    assert.equal(code, 1, out);
    assert.match(out, /^(#|ℹ) fail 1$/m, name);
  }
});

test("SW-1742: a passing run exits 0 in node's default format with its output in a file, in both isolation modes", async (t) => {
  const { put, run, putTest } = fixtureRepo(t);
  for (const name of ["isolated", "shared"]) {
    putTest(name, `import { test } from "node:test";\ntest("a", () => {});\n`);
    const log = put(`${name}.log`, "");
    const fd = fs.openSync(log, "w");
    const { code, out } = await run(name, { stdout: fd });
    fs.closeSync(fd);
    assert.equal(code, 0, `${name}\n${out}`);
    assert.doesNotMatch(out, /ended before reporting/, name);
    const major = Number.parseInt(process.versions.node, 10);
    assert.match(fs.readFileSync(log, "utf8"), major < 23 ? /^TAP version 13\n/ : /^✔ a /, name);
  }
});

/** A file of 400 tests that ends while the run's parent process, blocked for 2 s, reads none of its output. */
function stalledParent({ put, putTest }) {
  const flag = put("flag", "");
  fs.rmSync(flag);
  putTest(
    "isolated",
    `import { test } from "node:test";
import * as fs from "node:fs";
test("t0", async () => {
  fs.writeFileSync("${flag}.child", "");
  const deadline = Date.now() + 10_000;
  while (!fs.existsSync("${flag}.parent")) {
    if (Date.now() > deadline) throw new Error("the parent never stalled");
    await new Promise((r) => setTimeout(r, 5));
  }
});
for (let i = 1; i < 400; i++) test("t" + i, () => {});
`,
  );
  const stall = put(
    "stall.cjs",
    `const fs = require("node:fs");
if (!process.env.NODE_TEST_CONTEXT)
  setInterval(function () {
    if (!fs.existsSync("${flag}.child")) return;
    clearInterval(this);
    fs.writeFileSync("${flag}.parent", "");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
  }, 5).unref();
`,
  );
  return { extraEnv: { NODE_OPTIONS: `--require ${stall}` } };
}

test("SW-1742: a file that ends while the run isn't reading still reports every test", async (t) => {
  const repo = fixtureRepo(t);
  const { code, out } = await repo.run("isolated", stalledParent(repo));
  assert.match(out, /^(#|ℹ) tests 400$/m, out.slice(-600));
  assert.equal(code, 0, out.slice(-600));
});

test("SW-1742: a file whose last tests are lost fails the run and is named", async (t) => {
  const { put, run, putTest } = fixtureRepo(t);
  // Drops what the file writes after its tenth result. A stalled parent loses the tail only when the pipe is full at the exit,
  // which depends on the host and node version.
  put(
    "scripts/blocking-stdout.cjs",
    `const { write } = process.stdout;
let results = 0;
if (process.env.NODE_TEST_CONTEXT)
  process.stdout.write = (chunk, ...rest) => {
    if (chunk.includes("test:pass")) results++;
    return results > 10 || write.call(process.stdout, chunk, ...rest);
  };
`,
  );
  putTest(
    "isolated",
    `import { test } from "node:test";
for (let i = 0; i < 100; i++) test("t" + i, () => {});
`,
  );
  const { code, out } = await run("isolated");
  const reported = Number(/^(?:#|ℹ) tests (\d+)$/m.exec(out)?.[1]);
  assert.ok(reported > 1 && reported < 100, `${reported} of 100 tests reported`);
  assert.equal(code, 1, out.slice(-600));
  assert.match(out, /isolated\.test\.mjs: ended before reporting all its tests/);
});

test("SW-1742: a file that exits 0 partway fails the run and is named, in both isolation modes", async (t) => {
  const { run, putTest } = fixtureRepo(t);
  for (const [name, message] of [
    ["isolated", /isolated\.test\.mjs: ended before reporting all its tests/],
    ["shared", /the run ended before reporting all its tests.*shared\.test\.mjs:3:/s],
  ]) {
    putTest(
      name,
      `import { test } from "node:test";
test("a", () => {});
test("b", () => process.exit(0));
test("c", () => {});
`,
    );
    const { code, out } = await run(name);
    assert.equal(code, 1, `${name}\n${out}`);
    assert.match(out, message);
  }
});
