/**
 * SW-1178: a command that fails with a coded SandboxError writes one error line to the log,
 * the dispatch line with its stack, not a second copy through the reporter's tee. Runs the built
 * CLI against a bare temp HOME with a stub-only PATH; `workspace init` in a workspace whose
 * workspace.yml names an unknown harness throws UNKNOWN_HARNESS.
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const MAIN = path.resolve(fileURLToPath(import.meta.url), "../../../dist/main.js");
const run = promisify(execFile);
// No Docker engine, host daemon or crontab: a dead socket and URL, and the temp-HOME marker.
const isolated = (home: string) => ({
  DOCKER_HOST: "unix:///nonexistent/w9r-test.sock",
  WERKMEISTER_HOST: "http://127.0.0.1:65535",
  WERKMEISTER_TEMP_HOME: home,
});

it("a failed command logs one error line, with the stack and the message it printed", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "command-failed-"));
  try {
    const ws = path.join(home, "features", "ws");
    for (const d of [
      path.join(home, "stub"),
      path.join(home, ".werkmeister"),
      path.join(ws, ".werkmeister"),
    ])
      fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(
      path.join(home, ".werkmeister", "config.yaml"),
      `version: 1\npaths:\n  workspaces_root: ${path.dirname(ws)}\n`,
    );
    fs.writeFileSync(
      path.join(home, ".werkmeister", "services.yaml"),
      "services:\n  backend: {}\n",
    );
    fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "harness: bogus\n");

    const r = await run(process.execPath, [MAIN, "workspace", "init", "--no-build"], {
      cwd: ws,
      env: { ...isolated(home), PATH: path.join(home, "stub"), HOME: home },
    }).then(
      () => expect.unreachable("workspace init should fail"),
      (e: { stdout: string; stderr: string }) => e,
    );
    const printed = /\[err\]\s+(.*)/.exec(r.stdout + r.stderr)?.[1]?.trim();
    expect(printed).toContain("Unknown harness 'bogus'");

    // The line lands in the workspace's log (cwd is a workspace) or the machine log.
    const logs = [path.join(home, ".werkmeister", "logs"), path.join(ws, ".werkmeister", "logs")];
    const errors = logs
      .flatMap((d) => (fs.existsSync(d) ? fs.readdirSync(d).map((f) => path.join(d, f)) : []))
      .flatMap((f) => fs.readFileSync(f, "utf8").split("\n").filter(Boolean))
      .map((l) => JSON.parse(l))
      .filter((l) => l.level === "error");
    expect(errors).toHaveLength(1);
    expect(errors[0].err.stack).toBeTruthy();
    expect(errors[0].err.message).toBe(printed);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
