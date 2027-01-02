// SW-1539: the OpenCode adapter's questions run `opencode run --format json` and read the answer
// from its event lines. A fake `opencode` (OPENCODE_BIN) records how it was called.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { withSandboxHome } from "./fixtures.mjs";

// Fixture mode takes OPENCODE_BIN as given, so a missing fake never falls back to a real opencode.
process.env.WERKMEISTER_FIXTURE = "1";
process.env.HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "opencode-ask-home-")));

const { opencodeAdapter } = await import("../dist/harness/opencode/index.js");

const text = (messageID, t) => JSON.stringify({ type: "text", part: { messageID, text: t } });

/** A fake opencode that logs its call, prints *lines* and exits *code*. An open stdin fails it after 2 s. */
function fakeOpencode(lines, code = 0) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-opencode-"));
  const bin = path.join(dir, "opencode");
  const log = path.join(dir, "call.json");
  fs.writeFileSync(
    bin,
    `#!${process.execPath}
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("OPENCODE_")));
const hung = setTimeout(() => process.exit(3), 2000);
let stdin = "";
process.stdin.on("data", (d) => { stdin += d; });
process.stdin.on("end", () => {
  clearTimeout(hung);
  require("node:fs").writeFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env, stdin }));
  process.stdout.write(${JSON.stringify(`${lines.join("\n")}\n`)}, () => process.exit(${code}));
});
`,
    { mode: 0o755 },
  );
  return { bin, call: () => JSON.parse(fs.readFileSync(log, "utf-8")) };
}

/** A fake opencode that runs *script* and never reads its stdin. */
function shOpencode(script) {
  const bin = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fake-opencode-")), "opencode");
  fs.writeFileSync(bin, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return { bin };
}

async function withBin(fake, fn) {
  process.env.OPENCODE_BIN = fake.bin;
  try {
    return await fn();
  } finally {
    delete process.env.OPENCODE_BIN;
  }
}

const permission = (call) => JSON.parse(call.env.OPENCODE_CONFIG_CONTENT).permission;
const SCHEMA = { type: "object", required: ["port"], properties: { port: { type: "number" } } };

test("ask and askOrThrow return the last message's text, with every tool denied", async () => {
  const fake = fakeOpencode([
    text("m1", "Let me think."),
    "not json",
    "null",
    text("m2", "<result>two "),
    text("m2", "parts</result>"),
  ]);
  // Linux refuses one argument over 128 KiB, so the prompt goes on stdin.
  const prompt = `--say hi ${"x".repeat(200_000)}`;
  assert.equal(await withBin(fake, () => opencodeAdapter.askOrThrow(prompt)), "two parts");
  assert.equal(await withBin(fake, () => opencodeAdapter.ask(prompt)), "two parts");
  const call = fake.call();
  assert.deepEqual(call.argv, ["run", "--standalone", "--archived", "--format", "json"]);
  assert.equal(call.stdin, prompt);
  assert.equal(call.cwd, process.env.HOME);
  assert.deepEqual(permission(call), { "*": "deny" });
  // The person's MCP servers would start even though the model can't call them.
  assert.deepEqual(JSON.parse(call.env.OPENCODE_CONFIG_CONTENT).plugins, ["-opencode.config.mcp"]);
});

test("askJson returns the object in the answer, or null", async () => {
  const fake = fakeOpencode([text("m1", 'Here: {"a":1}')]);
  assert.deepEqual(await withBin(fake, () => opencodeAdapter.askJson("j")), { a: 1 });
  const none = fakeOpencode([text("m1", "no json here")]);
  assert.equal(await withBin(none, () => opencodeAdapter.askJson("j")), null);
});

test("a failed run: ask and askJson are null, askOrThrow says why", async () => {
  const fake = shOpencode("echo 'boom: bad flag' >&2; exit 1");
  assert.equal(await withBin(fake, () => opencodeAdapter.ask("x")), null);
  assert.equal(await withBin(fake, () => opencodeAdapter.askJson("x")), null);
  await assert.rejects(
    withBin(fake, () => opencodeAdapter.askOrThrow("x".repeat(200_000))),
    /^WorkspaceError: opencode run failed: boom: bad flag$/,
  );
  await assert.rejects(
    withBin(fakeOpencode([text("m1", "<result></result>")]), () => opencodeAdapter.askOrThrow("x")),
    /OpenCode returned no text/,
  );
});

test("a turn in a PR-reconcile folder is refused: nothing there limits its tools", () =>
  withSandboxHome(async (home) => {
    const dir = path.join(home, "reconcile", "app-12");
    fs.mkdirSync(dir, { recursive: true });
    const fake = fakeOpencode([]);
    await assert.rejects(
      withBin(fake, () => opencodeAdapter.sendTurn("k", dir, "hi", null, null, { wait: true })),
      { name: "WorkspaceError", message: /PR reconcile is not supported/ },
    );
    assert.throws(() => fake.call(), { code: "ENOENT" });
  }));

test("askRepo reads the repo only: three tools, no repo config, no hosted free models", async () => {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "opencode-repo-")));
  const fake = fakeOpencode([text("m1", '{"port":8080}')]);
  const answer = await withBin(fake, () => opencodeAdapter.askRepo(repo, "Which port?", SCHEMA));
  assert.deepEqual(answer, { port: 8080 });
  const call = fake.call();
  assert.equal(call.cwd, repo);
  assert.deepEqual(permission(call), { "*": "deny", read: "allow", glob: "allow", grep: "allow" });
  assert.equal(call.env.OPENCODE_DISABLE_PROJECT_CONFIG, "1");
  assert.equal(call.env.OPENCODE_DISABLE_FREE_MODELS, "1");
  assert.match(call.stdin, /^Which port\?/);
  assert.ok(call.stdin.includes(JSON.stringify(SCHEMA)));
});

for (const [why, fake, message] of [
  [
    "an error event",
    fakeOpencode([JSON.stringify({ type: "error", error: { message: "bad key" } })], 1),
    /^opencode run failed: bad key$/,
  ],
  [
    "an answer that breaks the schema",
    fakeOpencode([text("m1", '{"port":"http"}')]),
    /^OpenCode gave no usable answer: .*port must be number/,
  ],
  // A child ended by SIGTERM is how execFile's own timeout looks.
  ["a timeout", shOpencode("kill -TERM $$"), /timed out after 600s/],
  ["no text", fakeOpencode([]), /^OpenCode returned no text\.$/],
  ["a missing opencode", { bin: "/nonexistent/opencode" }, /Could not find the `opencode` CLI/],
]) {
  test(`${why} throws a WorkspaceError that says so`, () =>
    assert.rejects(
      withBin(fake, () => opencodeAdapter.askRepo(os.tmpdir(), "q", SCHEMA)),
      { name: "WorkspaceError", message },
    ));
}
