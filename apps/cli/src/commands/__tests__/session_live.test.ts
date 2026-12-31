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

// SW-1651: once every PR is open the run is finished; the session only waits for review.
it("adds prs-open once every PR is open or merged, wave-ended once every PR has merged", async () => {
  const held = `session s1 (pid ${session.pid})\n`;
  expect(await sessionLive()).toMatchObject({ status: 0, stdout: held });
  pr("app", "open");
  expect(await sessionLive()).toMatchObject({ status: 0, stdout: `${held}prs-open\n` });
  pr("app", "merged");
  pr("web", "open");
  expect(await sessionLive()).toMatchObject({ status: 0, stdout: `${held}prs-open\n` });
  pr("web", "merged");
  expect(await sessionLive()).toMatchObject({ status: 0, stdout: `${held}wave-ended merged\n` });
  // A follow-up PR reopens the work, so the session uses a slot again.
  pr("app-fix", "draft");
  expect(await sessionLive()).toMatchObject({ status: 0, stdout: held });
  // Closed out or abandoned: over, whatever the PR files say.
  fs.writeFileSync(path.join(ws, "closeout.md"), "x");
  expect((await sessionLive()).stdout).toBe(`${held}wave-ended closed-out\n`);
});

it("keeps the slot for a draft, unopened or closed PR, and for a standards edit with no PR yet", async () => {
  const held = { status: 0, stdout: `session s1 (pid ${session.pid})\n` };
  pr("app", "open");
  // Approved but not opened, opened as a GitHub draft (`hold:`), closed without merging.
  pr("web", "approved");
  expect(await sessionLive()).toMatchObject(held);
  pr("web", 'open\nhold: "the migration ran"');
  expect(await sessionLive()).toMatchObject(held);
  // `pr open` makes a draft for an unquoted value too.
  pr("web", "open\nhold: true");
  expect(await sessionLive()).toMatchObject(held);
  // `pr hold` (SW-1726): the session is fixing the open PR, not waiting for its review.
  pr("web", "open\nfixing: the race ann found");
  expect(await sessionLive()).toMatchObject(held);
  pr("web", "closed");
  expect(await sessionLive()).toMatchObject(held);
  pr("app", "merged");
  expect(await sessionLive()).toMatchObject(held);
  // `pr adopt --no-pr` records a repo that needs no PR, also as closed.
  pr("web", "closed\nadopted: true");
  const web = path.join(ws, "stages", "04_propose", "output", "pr-web.md");
  fs.writeFileSync(web, fs.readFileSync(web, "utf8").replace(/^url: .*\n/m, ""));
  expect((await sessionLive()).stdout).toBe(`${held.stdout}wave-ended merged\n`);
  pr("app", "open");
  expect((await sessionLive()).stdout).toBe(`${held.stdout}prs-open\n`);

  // `standards edit` leaves a PR to open with `standards pr`; it has no PR file.
  fs.mkdirSync(path.join(ws, ".werkmeister", "standards-edit"));
  expect(await sessionLive()).toMatchObject(held);
});

it("an open PR keeps the slot while another repo has no PR file; no git is run to tell", async () => {
  const held = `session s1 (pid ${session.pid})\n`;
  for (const repo of ["app", "lib"]) {
    const dir = path.join(ws, "code", repo);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, ".git"), `gitdir: /x/.git/worktrees/${repo}\n`);
  }
  // First on the CLI's own PATH. A workspace can write git config that runs commands, and the launcher runs on the host.
  const bin = path.join(home, ".local", "bin");
  const ran = path.join(home, "git-ran");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\necho "$@" >> '${ran}'\n`, { mode: 0o755 });
  pr("app", "open");
  expect((await sessionLive()).stdout).toBe(held);
  pr("lib", "open");
  expect((await sessionLive()).stdout).toBe(`${held}prs-open\n`);
  // Once every PR has merged the run is over (SW-1623), whatever other repo it has.
  fs.rmSync(path.join(ws, "stages", "04_propose", "output", "pr-lib.md"));
  pr("app", "merged");
  expect((await sessionLive()).stdout).toBe(`${held}wave-ended merged\n`);
  expect(fs.existsSync(ran)).toBe(false);
});

it("a closed PR keeps the slot until a later PR for the same repo replaces it", async () => {
  const held = `session s1 (pid ${session.pid})\n`;
  const file = (name: string, status: string, n: number) =>
    fs.writeFileSync(
      path.join(ws, "stages", "04_propose", "output", `pr-${name}.md`),
      `---\nworktree: app\nrepo: o/app\nbranch: me/${name}\nbase: main\nstatus: ${status}\nurl: https://github.com/o/app/pull/${n}\n---\n# x\n`,
    );
  file("app", "closed", 9);
  file("app-again", "open", 10);
  expect((await sessionLive()).stdout).toBe(`${held}prs-open\n`);
  file("app-again", "merged", 10);
  expect((await sessionLive()).stdout).toBe(`${held}wave-ended merged\n`);
  // Here the closed one is the later PR: its work was not merged.
  file("app", "merged", 9);
  file("app-again", "closed", 10);
  expect((await sessionLive()).stdout).toBe(held);
});

it("a merged workspace with no live session is free: exit 3, nothing printed", async () => {
  pr("app", "merged");
  fs.rmSync(path.join(ws, ".werkmeister", "sessions", "s1.json"));
  session.kill();
  await new Promise((resolve) => session.once("exit", resolve));
  expect(await sessionLive()).toMatchObject({ status: 3, stdout: "" });
});
