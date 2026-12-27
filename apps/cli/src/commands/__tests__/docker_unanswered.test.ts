/**
 * SW-1561: with a Docker that takes the call and never answers, `budget status`, `feature up` and `pr open`
 * printed nothing about it and hung. Through the built CLI, its 5 s and 2 min limits scaled down.
 */
import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";
import { fixturePreset, seedFixture } from "werkmeister-core/fixture_workspace";

const MAIN = path.join(path.resolve(fileURLToPath(import.meta.url), "../../../.."), "dist/main.js");

let root: string;
let fx: ReturnType<typeof seedFixture>;
let env: NodeJS.ProcessEnv;
const open = new Set<net.Socket>();
const server = net.createServer((s) => {
  open.add(s);
  s.on("error", () => {});
});

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "docker-unanswered-")));
  fx = seedFixture(root, fixturePreset({ gate: true }));
  await promisify(execFile)(process.execPath, [MAIN, "workspace", "init", "--no-build"], {
    cwd: fx.workspace,
    env: { ...process.env, ...fx.env },
    timeout: 120_000,
  });
  const sock = path.join(root, "d.sock");
  const docker = path.join(root, "docker");
  fs.writeFileSync(docker, "#!/bin/sh\nexec sleep 600\n", { mode: 0o755 });
  await new Promise<void>((resolve) => server.listen(sock, resolve));
  env = {
    ...process.env,
    ...fx.env,
    DOCKER_HOST: `unix://${sock}`,
    WERKMEISTER_DOCKER_BIN: docker,
    WERKMEISTER_TIMEOUT_SCALE: "0.02",
  };
}, 180_000);
afterAll(() => {
  for (const s of open) s.destroy();
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function cli(...args: string[]): Promise<{ code: number | null; text: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [MAIN, ...args], { cwd: fx.workspace, env });
    let text = "";
    for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (text += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, text });
    });
  });
}

it("budget status says Docker isn't answering and still shows the rest", async () => {
  const { code, text } = await cli("budget", "status");
  expect(code, text).toBe(0);
  expect(text).toContain("Docker isn't answering (no reply in 5 s)");
  expect(text).toContain("Budget: unknown memory");
  expect(text).toContain("Running: docker unavailable");
}, 90_000);

it.each([
  ["feature", "up", "demo"],
  ["feature", "up", "--service", "lib"],
  ["pr", "gate", "--tests"],
  ["pr", "open"],
])(
  "%s %s %s says so, then exits 75 with the restart advice",
  async (...args) => {
    const { code, text } = await cli(...args.filter(Boolean));
    expect(code, text).toBe(75);
    expect(text.indexOf("Docker isn't answering")).toBeGreaterThanOrEqual(0);
    expect(text).toContain("Restart Docker, then rerun");
  },
  90_000,
);
