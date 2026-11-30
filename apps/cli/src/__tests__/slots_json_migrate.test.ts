/**
 * SW-1075: the legacy ~/.werkmeister/slots.json goes in `machine migrate`, not on every command.
 * Runs the built CLI against a bare temp HOME (migrate refuses a set WERKMEISTER_CONFIG_FILE)
 * with a stub-only PATH, so no Docker or other tool on the machine is reached.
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

it("a command leaves slots.json alone; machine migrate --check names it and migrate removes it", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "slots-json-"));
  try {
    const dot = path.join(home, ".werkmeister");
    const ws = path.join(home, "features", "ws");
    const repo = path.join(home, "repos", "demo", ".werkmeister");
    for (const d of [dot, path.join(home, "stub"), path.join(ws, ".werkmeister"), repo])
      fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(
      path.join(dot, "config.yaml"),
      `version: 1\npaths:\n  repos_root: ${path.dirname(path.dirname(repo))}\n  workspaces_root: ${path.dirname(ws)}\n`,
    );
    fs.writeFileSync(path.join(repo, "services.yaml"), "services:\n  backend: {}\n");
    // A registry, so the old per-command migration got far enough to delete slots.json.
    fs.writeFileSync(path.join(dot, "services.yaml"), "services:\n  backend: {}\n");
    fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "autonomous: false\n");
    const slots = path.join(dot, "slots.json");
    fs.writeFileSync(slots, "{}\n");
    const cli = (cwd: string, ...args: string[]) =>
      run(process.execPath, [MAIN, ...args], {
        cwd,
        env: { ...isolated(home), PATH: path.join(home, "stub"), HOME: home },
      });

    // Dispatch ran the command (its own output line) and left the file.
    expect((await cli(ws, "machine", "tokens")).stdout).toContain("0 stale token(s)");
    expect(fs.existsSync(slots)).toBe(true);

    expect((await cli(home, "machine", "migrate", "--check")).stdout).toContain(
      "slots.json: would remove ~/.werkmeister/slots.json",
    );
    expect(fs.existsSync(slots)).toBe(true);

    await cli(home, "machine", "migrate");
    expect(fs.existsSync(slots)).toBe(false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
