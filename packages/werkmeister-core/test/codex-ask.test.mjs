// SW-384: the Codex adapter's asks run `codex exec` with --output-schema and read the
// answer from -o, never from stdout. A fake `codex` (CODEX_BIN) records its argv.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const { askCodex, askCodexJson, askCodexStrict, codexReconcileCommand } = await import(
  "../dist/harness/codex/cli.js"
);
const { codexAdapter } = await import("../dist/harness/codex/adapter.js");

/**
 * A fake codex that logs argv and writes *answer* to the -o file (or exits *code*). Like the
 * real one, it reads stdin to its end before running, so an open stdin pipe would hang it:
 * here it fails after 2 s instead.
 */
function fakeCodex(answer, code = 0) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-codex-"));
  const bin = path.join(dir, "codex");
  const log = path.join(dir, "argv.json");
  const stdin = path.join(dir, "stdin.txt");
  fs.writeFileSync(
    bin,
    `#!${process.execPath}
const fs = require("node:fs");
const a = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(a));
const hung = setTimeout(() => { process.stderr.write("stdin left open\\n"); process.exit(3); }, 2000);
let input = "";
process.stdin.on("data", (d) => { input += d; });
process.stdin.on("end", () => {
  clearTimeout(hung);
  fs.writeFileSync(${JSON.stringify(stdin)}, input);
  if (${code}) { process.stderr.write("boom: not logged in\\n"); process.exit(${code}); }
  const o = a[a.indexOf("-o") + 1];
  if (${JSON.stringify(answer)} !== null) fs.writeFileSync(o, ${JSON.stringify(answer)});
});
`,
    { mode: 0o755 },
  );
  return {
    bin,
    argv: () => JSON.parse(fs.readFileSync(log, "utf-8")),
    stdin: () => fs.readFileSync(stdin, "utf-8"),
  };
}

// Fixture mode takes CODEX_BIN as given, so a missing fake never falls back to a real codex.
process.env.WERKMEISTER_FIXTURE = "1";
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "codex-ask-home-"));

async function withBin(fake, fn) {
  process.env.CODEX_BIN = fake.bin;
  try {
    return await fn();
  } finally {
    delete process.env.CODEX_BIN;
  }
}

test("askOrThrow returns the structured result, read-only, schema passed", async () => {
  const fake = fakeCodex(JSON.stringify({ result: "<result>hi</result>" }));
  assert.equal(await withBin(fake, () => askCodexStrict("say hi")), "hi");
  const argv = fake.argv();
  assert.equal(argv[0], "exec");
  for (const flag of ["--output-schema", "-o", "--ephemeral", "--skip-git-repo-check"])
    assert.ok(argv.includes(flag), flag);
  assert.deepEqual(argv.slice(argv.indexOf("-s"), argv.indexOf("-s") + 2), ["-s", "read-only"]);
  assert.equal(argv.at(-1), "-");
  assert.equal(fake.stdin(), "say hi");
});

// Linux refuses one argument over 128 KiB, and an issue plus the service registry can pass that.
test("a 200 KB prompt arrives whole, and a codex that quits before reading it is only an error", async () => {
  const big = `--${"x".repeat(200_000)}`;
  const fake = fakeCodex(JSON.stringify({ result: "ok" }));
  assert.equal(await withBin(fake, () => askCodexStrict(big)), "ok");
  assert.equal(fake.stdin(), big);
  const quits = path.join(path.dirname(fake.bin), "quits");
  fs.writeFileSync(quits, "#!/bin/sh\necho 'boom: bad flag' >&2\nexit 2\n", { mode: 0o755 });
  await assert.rejects(
    withBin({ bin: quits }, () => askCodexStrict(big)),
    /codex exec failed: boom: bad flag/,
  );
});

test("tools: true still runs read-only, never a bypassed sandbox", async () => {
  const fake = fakeCodex(JSON.stringify({ result: "ok" }));
  await withBin(fake, () => askCodex("x", { tools: true }));
  assert.ok(fake.argv().includes("read-only"));
  assert.ok(!fake.argv().some((a) => a.includes("dangerously")));
});

test("askJson parses the JSON object carried in result", async () => {
  const fake = fakeCodex(JSON.stringify({ result: '{"a":1,"b":"x"}' }));
  assert.deepEqual(await withBin(fake, () => askCodexJson("j")), { a: 1, b: "x" });
  const none = fakeCodex(JSON.stringify({ result: "no json here" }));
  assert.equal(await withBin(none, () => askCodexJson("j")), null);
});

test("a failing codex: ask is null, askOrThrow names the stderr", async () => {
  const fake = fakeCodex(null, 1);
  assert.equal(await withBin(fake, () => askCodex("x")), null);
  await assert.rejects(
    withBin(fake, () => askCodexStrict("x")),
    /codex exec failed: boom: not logged in/,
  );
});

test("no -o file written is 'no text'", async () => {
  const fake = fakeCodex(null);
  await assert.rejects(
    withBin(fake, () => askCodexStrict("x")),
    /Codex returned no text/,
  );
});

test("a missing binary says how to fix it", async () => {
  await assert.rejects(
    withBin({ bin: "/nonexistent/codex" }, () => askCodexStrict("x")),
    /Could not find the `codex` CLI/,
  );
});

const SCHEMA = { type: "object", required: ["port"], properties: { port: { type: "number" } } };

test("askRepo runs in the repo, read-only, and starts nobody's MCP servers", async () => {
  const fake = fakeCodex(JSON.stringify({ result: '{"port":8080}' }));
  const answer = await withBin(fake, () =>
    codexAdapter.askRepo("/repos/shop", "Which port?", SCHEMA),
  );
  assert.deepEqual(answer, { port: 8080 });
  const argv = fake.argv();
  assert.equal(argv[argv.indexOf("-C") + 1], "/repos/shop");
  // `-s` would cancel the profile that limits it to the repo.
  assert.ok(!argv.includes("-s"));
  for (const set of [
    'default_permissions="werkmeister"',
    `permissions.werkmeister.filesystem={":minimal"="read",":workspace_roots"="read","/private/tmp"="deny",${JSON.stringify(fs.realpathSync(fake.bin))}="read"}`,
    "shell_environment_policy.inherit=core",
  ])
    assert.equal(argv[argv.indexOf(set) - 1], "-c", set);
  for (const flag of ["--ephemeral", "--ignore-user-config", "--ignore-rules", "apps", "plugins"])
    assert.ok(argv.includes(flag), flag);
  assert.ok(!argv.includes("shell_tool"), "it reads the repo through the shell");
  // The repo's AGENTS.md and skills would reach the model as instructions.
  for (const set of ["project_doc_max_bytes=0", "skills.include_instructions=false"])
    assert.equal(argv[argv.indexOf(set) - 1], "-c", set);
  assert.ok(fake.stdin().includes(JSON.stringify(SCHEMA)));
});

// On Linux Codex starts itself again inside its sandbox, and every command fails if it can't read itself.
test("askRepo lets Codex read its own program: through a link, on PATH, or its npm folder", async () => {
  const fake = fakeCodex(JSON.stringify({ result: '{"port":8080}' }));
  const link = path.join(process.env.HOME, ".cargo", "bin", "codex");
  fs.mkdirSync(path.dirname(link), { recursive: true });
  const npm = path.join(path.dirname(fake.bin), "@openai");
  const shim = path.join(npm, "codex", "bin", "codex.js");
  fs.mkdirSync(path.dirname(shim), { recursive: true });
  fs.copyFileSync(fake.bin, shim);
  // Earlier on childEnv()'s PATH than the link: a folder that only has the program's name.
  const folder = path.join(process.env.HOME, ".local", "bin", "codex");
  fs.mkdirSync(folder, { recursive: true });
  try {
    for (const [target, bin, readable] of [
      [fake.bin, link, fake.bin],
      [fake.bin, "codex", fake.bin],
      [shim, "codex", npm],
    ]) {
      fs.rmSync(link, { force: true });
      fs.symlinkSync(target, link);
      await withBin({ bin }, () => codexAdapter.askRepo("/repos/shop", "q", SCHEMA));
      const profile = fake.argv().find((a) => a.startsWith("permissions.werkmeister.filesystem="));
      const entry = `,${JSON.stringify(fs.realpathSync(readable))}="read"}`;
      assert.ok(profile?.endsWith(entry), `${bin} -> ${target}: ${profile}`);
    }
  } finally {
    fs.rmSync(link, { force: true });
    fs.rmdirSync(folder);
  }
});

// The prompt can hold an issue's text, which anyone who can comment on it may write.
test("a plain question can't reach the user's tools, files or the web", async () => {
  const fake = fakeCodex(JSON.stringify({ result: '{"a":1}' }));
  const off = ["apps", "plugins", "browser_use", "computer_use", "shell_tool", "view_image"];
  for (const ask of [askCodexStrict, askCodex, askCodexJson])
    for (const opts of [{}, { tools: true }]) {
      await withBin(fake, () => ask("x", opts));
      const argv = fake.argv();
      for (const flag of ["--ignore-user-config", "--ignore-rules", "web_search=disabled"])
        assert.ok(argv.includes(flag), flag);
      for (const name of off) assert.equal(argv[argv.indexOf(name) - 1], "--disable", name);
    }
});

test("askRepo names an answer that breaks the schema, and how to install a missing codex", async () => {
  const fake = fakeCodex(JSON.stringify({ result: '{"port":"http"}' }));
  await assert.rejects(
    withBin(fake, () => codexAdapter.askRepo("/repos/shop", "q", SCHEMA)),
    { name: "WorkspaceError", message: /^Codex gave no usable answer: .*port must be number/ },
  );
  await assert.rejects(
    withBin({ bin: "/nonexistent/codex" }, () => codexAdapter.askRepo("/repos/shop", "q", SCHEMA)),
    (e) => {
      assert.match(e.message, /npm install -g @openai\/codex/);
      assert.doesNotMatch(e.message, /Claude/);
      return true;
    },
  );
});

test("askRepo names an answer that is no JSON object, and a timeout with its limit", async () => {
  for (const [answer, message] of [
    ["It is 8080.", /^Codex gave no usable answer: no JSON object in it$/],
    ['{"port":}', /^Codex gave no usable answer: .*JSON/],
  ])
    await assert.rejects(
      withBin(fakeCodex(JSON.stringify({ result: answer })), () =>
        codexAdapter.askRepo("/repos/shop", "q", SCHEMA),
      ),
      { name: "WorkspaceError", message },
    );
  // A child ended by SIGTERM is how execFile's own timeout looks.
  const killed = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fake-codex-")), "codex");
  fs.writeFileSync(killed, "#!/bin/sh\nkill -TERM $$\n", { mode: 0o755 });
  await assert.rejects(
    withBin({ bin: killed }, () => codexAdapter.askRepo("/repos/shop", "q", SCHEMA)),
    /timed out after 600s/,
  );
});

test("reconcileCommand runs read-only in the quoted dir, with a context too big for one argument", async () => {
  const dir = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rec-"))), "a b");
  fs.mkdirSync(dir);
  const ctx = path.join(dir, "ctx.md");
  fs.writeFileSync(ctx, `--${"x".repeat(200_000)}`);
  const fake = fakeCodex(null);
  const cmd = codexReconcileCommand(dir, ctx, "it's 100%");
  await promisify(execFile)("/bin/bash", ["-c", cmd], {
    env: { PATH: `${path.dirname(fake.bin)}:/usr/bin:/bin` },
  });
  assert.ok(cmd.startsWith(`cd '${dir}' && `));
  assert.deepEqual(fake.argv(), [
    ...["exec", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules"],
    ...["--disable", "apps", "--disable", "plugins"],
    ...["--disable", "remote_plugin", "--disable", "browser_use"],
    ...["--disable", "browser_use_external", "--disable", "in_app_browser"],
    ...["--disable", "computer_use", "-c", "web_search=disabled"],
    ...["-c", "project_doc_max_bytes=0", "-c", "skills.include_instructions=false"],
    ...["--disable", "shell_tool", "--disable", "view_image"],
    ...["-s", "read-only", "-"],
  ]);
  assert.equal(fake.stdin(), `--${"x".repeat(200_000)}\n\nit's 100%`);
});
