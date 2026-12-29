// SW-532: an OpenCode session's rows reach the live stream while its turn runs. The fake
// `opencode` lists one session; the live file is what werkmeister's OpenCode plugin writes.
//   pnpm run build && node test/session-stream-opencode.smoke.mjs
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ocstream-")));
const home = path.join(tmp, "home");
const ws = path.join(home, "workspaces", "demo");
fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
fs.writeFileSync(
  path.join(ws, ".werkmeister", "workspace.yml"),
  "task: OpenCode chat\nwork_type: feature\ncontext_strategy: jit\nharness: opencode\n",
);
const opencode = path.join(tmp, "opencode");
const list = JSON.stringify([{ id: "ses_a", title: "t", directory: ws, updated: Date.now() }]);
fs.writeFileSync(opencode, `#!/bin/sh\ncat <<'EOF'\n${list}\nEOF\n`, { mode: 0o755 });

process.env.HOME = home;
process.env.WERKMEISTER_WORKSPACES_ROOT = path.dirname(ws);
process.env.OPENCODE_BIN = opencode;

const { subscribeSession } = await import(path.join(pkgRoot, "dist/lib/session-stream.js"));
const { resolveSessionSource } = await import("werkmeister-core");

const events = [];
const unsub = subscribeSession("demo", (e) => events.push(e));
const waitFor = (pred, ms = 8000) =>
  new Promise((res, rej) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      if (pred()) {
        clearInterval(iv);
        res();
      } else if (Date.now() - t0 > ms) {
        clearInterval(iv);
        rej(new Error(`timeout: ${JSON.stringify(events)}`));
      }
    }, 50);
  });
/** The chat as the browser holds it: the last entry sent for each index. */
const chat = () => {
  const rows = [];
  for (const e of events) if (e.type === "entry") rows[e.index] = [e.message.role, e.message.text];
  return rows;
};
const shows = (rows) => waitFor(() => JSON.stringify(chat()) === JSON.stringify(rows));

// 1. No live file yet: ready, with no rows.
await waitFor(() => events.some((e) => e.type === "ready"));
assert.deepEqual(chat(), []);

// 2. The turn's rows arrive one by one, before it ends.
const liveDir = path.join(ws, ".werkmeister", "opencode-live");
fs.mkdirSync(liveDir);
const file = path.join(liveDir, "ses_a.jsonl");
const add = (row) => fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
const time = { created: Date.now() };
const assistant = (part) => ({ type: "assistant", id: "msg_a", time, content: [part] });

add({ type: "user", id: "msg_u", time, text: "run tests" });
await shows([["user", "run tests"]]);
add(assistant({ type: "tool", name: "shell", state: { input: { command: "npm test" } } }));
await shows([
  ["user", "run tests"],
  ["tool", "shell: npm test"],
]);
// OpenCode sends the text after the call it introduces; the chat puts it back above.
add(assistant({ type: "text", text: "Running." }));
await shows([
  ["user", "run tests"],
  ["assistant", "Running."],
  ["tool", "shell: npm test"],
]);

const src = await resolveSessionSource("demo");
assert.equal(src.sessionFile, file);
assert.ok(src.sessionFile.startsWith(home + path.sep), "the live file is under the temp HOME");
unsub();

fs.rmSync(tmp, { recursive: true, force: true });
console.log("✓ OpenCode rows reach the stream during the turn, in chat order");
process.exit(0);
