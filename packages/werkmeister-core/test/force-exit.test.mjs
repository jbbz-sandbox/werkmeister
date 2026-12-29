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

test("every node --test a package script or run-tests.sh runs passes --test-force-exit", () => {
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
    runs.filter(([, args]) => !/ --test-force-exit\b/.test(args)).map(([where]) => where),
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

test("run-tests.sh ends with exit 1 when a failing test leaves a server open, in both isolation modes", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "force-exit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (file, body) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), body);
  };
  const core = "packages/werkmeister-core";
  put(RUN_TESTS, fs.readFileSync(path.join(REPO, RUN_TESTS)));
  put(
    "scripts/require-temp-home.sh",
    fs.readFileSync(path.join(REPO, "scripts/require-temp-home.sh")),
  );
  put(`${core}/test/no-gh.sh`, "#!/bin/sh\n");
  put(`${core}/test/shared-process.list`, "test/shared.test.mjs\n");
  for (const name of ["isolated", "shared"])
    put(
      `${core}/test/${name}.test.mjs`,
      `import { test } from "node:test";
import { createServer } from "node:http";
test("${name} fails and leaves a server open", async () => {
  await new Promise((r) => createServer().listen(0, "127.0.0.1", r));
  throw new Error("x");
});
`,
    );
  // A nested node --test sees NODE_TEST_CONTEXT and skips running its files.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  for (const name of ["isolated", "shared"]) {
    // Its own process group, so a run that hangs is killed whole, node included.
    const run = spawn("sh", ["run-tests.sh", `test/${name}.test.mjs`], {
      cwd: path.join(root, core),
      env: { ...env, HOME: path.join(root, "home") },
      stdio: ["ignore", "pipe", "inherit"],
      detached: true,
    });
    const deadline = setTimeout(() => process.kill(-run.pid, "SIGKILL"), 30_000);
    let out = "";
    run.stdout.on("data", (d) => {
      out += d;
    });
    const [code, signal] = await once(run, "close");
    clearTimeout(deadline);
    assert.equal(code, 1, `${name}: still running after 30 s, ${signal}\n${out}`);
    assert.match(out, /^(#|ℹ) fail 1$/m, name);
  }
});
