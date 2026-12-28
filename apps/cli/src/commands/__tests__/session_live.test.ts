/** `werkmeister internal session-live` on the built CLI: which open sessions next-wave's launcher leaves out of its cap (SW-1623). */

import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { execAsync } from "../../lib/__tests__/helpers/exec_async.js";

/** Built by the `test` script. */
const MAIN = path.resolve(fileURLToPath(import.meta.url), "../../../../dist/main.js");

let home: string;
let ws: string;
let session: ChildProcess;
beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "session-live-"));
  ws = path.join(home, "sw-9");
  fs.mkdirSync(path.join(ws, ".werkmeister", "sessions"), { recursive: true });
  fs.mkdirSync(path.join(ws, "stages", "04_propose", "output"), { recursive: true });
  // A process named claude, which is how a live holder is told from a reused pid. Not a copy of /bin/sleep: Ubuntu
  // 26.04's multi-call coreutils picks the tool by name, so one called claude exits at once.
  session = spawn(
    process.execPath,
    ["-e", 'process.title = "claude"; console.log("named"); setTimeout(() => {}, 300_000)'],
    { argv0: "claude", cwd: ws, stdio: ["ignore", "pipe", "inherit"] },
  );
  await new Promise<void>((resolve, reject) => {
    session.stdout?.once("data", () => resolve());
    session.once("exit", (code) => reject(new Error(`the stand-in claude exited (${code})`)));
  });
  const at = new Date().toISOString();
  fs.writeFileSync(
    path.join(ws, ".werkmeister", "sessions", "s1.json"),
    JSON.stringify({ status: "idle", at, last: at, pid: session.pid }),
  );
});
afterEach(() => {
  session.kill();
  fs.rmSync(home, { recursive: true, force: true });
});

const pr = (name: string, status: string) =>
  fs.writeFileSync(
    path.join(ws, "stages", "04_propose", "output", `pr-${name}.md`),
    `---\nrepo: o/${name}\nbranch: me/x\nbase: main\nstatus: ${status}\nurl: https://x/pr/1\n---\n# x\n`,
  );
const sessionLive = () =>
  execAsync(process.execPath, [MAIN, "internal", "session-live", ws], {
    cwd: home,
    env: {
      ...process.env,
      HOME: home,
      WERKMEISTER_CONFIG_FILE: path.join(home, ".werkmeister", "config.yaml"),
    },
  });

it("adds wave-ended once every PR has merged, not while one is open", async () => {
  const held = `session s1 (pid ${session.pid})\n`;
  expect(await sessionLive()).toMatchObject({ status: 0, stdout: held });
  pr("app", "merged");
  pr("web", "open");
  expect(await sessionLive()).toMatchObject({ status: 0, stdout: held });
  pr("web", "merged");
  expect(await sessionLive()).toMatchObject({ status: 0, stdout: `${held}wave-ended merged\n` });
  // A follow-up PR reopens the work, so the session uses a slot again.
  pr("app-fix", "draft");
  expect(await sessionLive()).toMatchObject({ status: 0, stdout: held });
});

it("a merged workspace with no live session is free: exit 3, nothing printed", async () => {
  pr("app", "merged");
  fs.rmSync(path.join(ws, ".werkmeister", "sessions", "s1.json"));
  session.kill();
  await new Promise((resolve) => session.once("exit", resolve));
  expect(await sessionLive()).toMatchObject({ status: 3, stdout: "" });
});
