// SW-1201: serve --dashboard's setup and teardown order, driven through a fake `docker`.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serveDashboard } from "../commands/serve.js";

type Res = { code: number; stdout: string; stderr: string };
type Call = string[];

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "serve-dashboard-")));
// serve makes its seeded HOME under os.tmpdir(): point that at a folder of the test's own.
const tmpdir = path.join(tmp, "tmpdir");
const saved = { TMPDIR: process.env.TMPDIR, PATH: process.env.PATH };
// Only a stub `docker` on PATH: nothing serve starts besides the fake runner can reach a real engine.
const bin = path.join(tmp, "bin");
beforeAll(() => {
  fs.mkdirSync(tmpdir);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "docker"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  process.env.TMPDIR = tmpdir;
  process.env.PATH = bin;
});
afterAll(() => {
  Object.assign(process.env, saved);
  fs.rmSync(tmp, { recursive: true, force: true });
});
const homesLeft = () =>
  fs.readdirSync(tmpdir).filter((f) => f.startsWith("werkmeister-dashboard-"));

/** A workspace with one built werkmeister worktree: all findDashboardBundle wants. */
function workspace(): string {
  const root = fs.mkdtempSync(path.join(tmp, "ws-"));
  const worktree = path.join(root, "code", "werkmeister");
  const cli = path.join(worktree, "apps", "cli");
  fs.mkdirSync(path.join(cli, "dist"), { recursive: true });
  fs.writeFileSync(path.join(worktree, ".git"), "gitdir: elsewhere\n");
  fs.writeFileSync(path.join(cli, "package.json"), JSON.stringify({ name: "werkmeister" }));
  for (const f of ["dashboard.js", "browser.html", "dashboard-seed.js"])
    fs.writeFileSync(path.join(cli, "dist", f), "");
  return root;
}

const ok: Res = { code: 0, stdout: "", stderr: "" };
const SETUP = [
  "network create",
  "run --rm",
  "create --rm",
  "create --rm",
  "network connect",
  "start",
];
/** The setup step argv[0..1] names, in order: network, seed, app, forwarder, connect, start. */
const isSetup = (c: Call) =>
  !["version", "ps", "network ls", "rm", "network rm"].some((p) => c.join(" ").startsWith(p));

function fake(
  answer: (c: Call, setupIndex: number) => Res | Promise<Res>,
  onStart?: (c: Call) => void,
) {
  const calls: Call[] = [];
  let setup = 0;
  const exec = async (args: string[], started?: (c: never) => void) => {
    calls.push(args);
    if (args[0] === "version") return ok;
    if (!isSetup(args)) return answer(args, -1);
    const i = setup++;
    onStart?.(args);
    started?.({ kill: () => undefined } as never);
    return answer(args, i);
  };
  return { calls, exec };
}

const homeOf = (calls: Call[]) => calls.find((c) => c[0] === "run")?.at(-1) as string;

describe("serveDashboard setup and teardown (SW-1201)", () => {
  for (const [n, step] of SETUP.entries()) {
    it(`a failed step ${n + 1} (${step}) still runs the full teardown, containers before the network`, async () => {
      const { calls, exec } = fake((_c, i) =>
        i === n ? { code: 1, stdout: "", stderr: "boom" } : ok,
      );
      expect(await serveDashboard(workspace(), exec)).toBe(1);
      const setup = calls.filter(isSetup);
      expect(setup).toHaveLength(n + 1);
      expect(setup[n]?.join(" ").startsWith(step)).toBe(true);
      const tail = calls.slice(-2);
      expect(tail[0]?.slice(0, 2)).toEqual(["rm", "-f"]);
      expect(tail[0]?.slice(2).map((s) => s.replace(/^.*-(app|fwd|seed)$/, "$1"))).toEqual([
        "app",
        "fwd",
        "seed",
      ]);
      expect(tail[1]?.slice(0, 2)).toEqual(["network", "rm"]);
      if (n > 0) expect(path.dirname(homeOf(calls))).toBe(tmpdir);
      expect(homesLeft()).toEqual([]);
    });
  }

  it("a stop during setup returns 130 and tears down", async () => {
    const before = new Set(process.listeners("SIGTERM"));
    let release: (r: Res) => void = () => undefined;
    const { calls, exec } = fake(
      (_c, i) => (i === 2 ? new Promise<Res>((r) => (release = r)) : ok),
      (c) => {
        if (c[0] !== "create" || c.includes("-p")) return;
        // The app create is pending: signal serve's own handler, not the test runner's.
        setImmediate(() => {
          for (const l of process.listeners("SIGTERM")) if (!before.has(l)) (l as () => void)();
          release({ code: 143, stdout: "", stderr: "" });
        });
      },
    );
    expect(await serveDashboard(workspace(), exec)).toBe(130);
    expect(calls.filter(isSetup)).toHaveLength(3);
    expect(calls.at(-1)?.slice(0, 2)).toEqual(["network", "rm"]);
    expect(path.dirname(homeOf(calls))).toBe(tmpdir);
    expect(homesLeft()).toEqual([]);
    expect(process.listeners("SIGTERM").filter((l) => !before.has(l))).toEqual([]);
  });

  it("the reaper asks only for this host's runs and tears down only those whose pid is dead", async () => {
    const gone = spawnSync(process.execPath, ["-e", ""]).pid as number;
    const dead = `werkmeister-seeded-dashboard-${gone}-5000`;
    const live = `werkmeister-seeded-dashboard-${process.pid}-5001`;
    const { calls, exec } = fake((c, i) =>
      i >= 0
        ? { code: 1, stdout: "", stderr: "stop after reaping" }
        : c[0] === "ps" || c[1] === "ls"
          ? { code: 0, stdout: `${dead}\n${live}\n`, stderr: "" }
          : ok,
    );
    await serveDashboard(workspace(), exec);
    for (const q of calls.filter((c) => c[0] === "ps" || c[1] === "ls"))
      expect(q).toContain(`label=werkmeister.seeded-dashboard.host=${os.hostname()}`);
    const reaped = calls.filter(
      (c) => (c[0] === "rm" || c[1] === "rm") && c.join(" ").includes("-5000"),
    );
    expect(reaped).toEqual([
      ["rm", "-f", `${dead}-app`, `${dead}-fwd`, `${dead}-seed`],
      ["network", "rm", dead],
    ]);
    expect(calls.some((c) => c.join(" ").includes(`-${process.pid}-5001`))).toBe(false);
  });
});
