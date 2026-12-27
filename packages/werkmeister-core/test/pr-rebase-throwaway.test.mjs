// SW-1368: `pr rebase` ran the registry's regenerate: (the branch's own build) with `docker exec` in the
// service container, which mounts the real ~/.werkmeister and the Docker socket. It now runs in a throwaway
// `docker run --rm` of the service's image with only the worktree at /app and the container's volumes.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { rebasePrs } from "../dist/pr_lifecycle.js";
import { withSandboxHome } from "./fixtures.mjs";

const ident = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
const git = (cwd, ...args) =>
  execFileSync("git", [...ident, ...args], { cwd, encoding: "utf8", stdio: "pipe" }).trim();
const REGEN = "ls src | wc -l | tr -d ' ' > gen.txt";
const HOME_DIR = "/Users/someone/.werkmeister";

/** A worktree two commits ahead of a moved main, and a fake docker whose container mounts the socket and the home. */
function setup() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pr-rebase-rm-")));
  const origin = path.join(tmp, "origin.git");
  const src = path.join(tmp, "repos", "app");
  const ws = path.join(tmp, "ws", "demo");
  const wt = path.join(ws, "app");
  const add = (dir, file, msg) => {
    fs.writeFileSync(path.join(dir, "src", file), file);
    execFileSync("sh", ["-c", REGEN], { cwd: dir });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", msg);
  };
  git(tmp, "init", "-q", "--bare", "-b", "main", origin);
  git(tmp, "clone", "-q", origin, src);
  fs.mkdirSync(path.join(src, "src"));
  fs.writeFileSync(path.join(src, ".gitattributes"), "gen.txt linguist-generated merge=union\n");
  add(src, "m0", "base");
  git(src, "push", "-q", "origin", "main");
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "feature: demo\n");
  git(src, "worktree", "add", "-q", "-b", `${os.userInfo().username}/demo`, wt, "origin/main");
  add(wt, "a", "SW-1 adds a");
  add(wt, "b", "SW-2 adds b");
  add(src, "m1", "main moves");
  git(src, "push", "-q", "origin", "main");
  // `inspect` prints the container as the Engine does; `run` logs its arguments, drops everything up to
  // the image and runs the rest here, in the rebase step's cwd, as the container would at /app.
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  const mounts = [
    { Type: "bind", Source: wt, Destination: "/app", RW: true },
    { Type: "bind", Source: "/var/run/docker.sock", Destination: "/var/run/docker.sock", RW: true },
    { Type: "bind", Source: HOME_DIR, Destination: HOME_DIR, RW: true },
    { Type: "bind", Source: ws, Destination: ws, RW: true },
    // The feature's own volumes, named `<feature>-…` in its compose.yml: pnpm comes from the tools one.
    {
      Type: "volume",
      Name: "demo-node-modules",
      Source: "/v/nm",
      Destination: "/app/node_modules",
    },
    {
      Type: "volume",
      Name: "demo-tools",
      Source: "/v/tools",
      Destination: "/opt/werkmeister-tools",
    },
    // Machine-wide volumes every workspace's container shares: branch code must not write them.
    {
      Type: "volume",
      Name: "werkmeister-pnpm-store",
      Source: "/v/s",
      Destination: "/pnpm-store",
      RW: true,
    },
    // A shared cache whose name happens to start with the feature's: `external` in compose.yml keeps it out.
    {
      Type: "volume",
      Name: "demo-turbo",
      Source: "/v/t",
      Destination: "/turbo-cache",
      RW: true,
    },
  ];
  fs.writeFileSync(
    path.join(ws, "compose.yml"),
    [
      "volumes:",
      "  demo-node-modules:",
      "    name: demo-node-modules",
      "  demo-tools:",
      "    name: demo-tools",
      "  werkmeister-pnpm-store:",
      "    name: werkmeister-pnpm-store",
      "    external: true",
      "  demo-turbo:",
      "    name: demo-turbo",
      "    external: true",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(bin, "inspect.json"),
    JSON.stringify([
      {
        Config: {
          Image: "demo-api-image",
          WorkingDir: "/app",
          User: "",
          // As compose sets it: the tools on PATH, and env that names host paths and URLs.
          Env: [
            "PATH=/opt/werkmeister-tools/bin:/usr/bin:/bin",
            "COREPACK_HOME=/opt/werkmeister-tools/corepack",
            `HOME=${path.dirname(HOME_DIR)}`,
            `DOCKER_CONFIG=${HOME_DIR}/docker`,
            "WERKMEISTER_CORE_URL=http://demo-api:3000",
          ],
        },
        Mounts: mounts,
      },
    ]),
  );
  fs.writeFileSync(
    path.join(bin, "docker"),
    [
      "#!/bin/sh",
      'd="$(dirname "$0")"',
      '[ "$1" != inspect ] || exec cat "$d/inspect.json"',
      'printf "%s\\n" "$*" >> "$d/calls"',
      '[ "$1" = run ] || exit 9',
      'while [ "$1" != demo-api-image ]; do shift; done; shift',
      'exec sh "$@"',
    ].join("\n"),
    { mode: 0o755 },
  );
  return { tmp, ws, wt, bin };
}

const deps = (bin, services) => ({
  services,
  run: async (cmd, args) => {
    const r = spawnSync(cmd, args, {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@t",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@t",
      },
    });
    return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  },
});

async function rebase(autosquash) {
  const fx = setup();
  if (autosquash) {
    fs.writeFileSync(path.join(fx.wt, "src", "c"), "c");
    execFileSync("sh", ["-c", REGEN], { cwd: fx.wt });
    git(fx.wt, "add", "-A");
    git(fx.wt, "commit", "-qm", "fixup! SW-1 adds a");
  }
  try {
    return await withSandboxHome(
      async () => {
        const result = await rebasePrs(
          fx.ws,
          "app",
          deps(fx.bin, { api: { repo: "app", regenerate: REGEN } }),
          autosquash,
        );
        const calls = path.join(fx.bin, "calls");
        return {
          result,
          calls: fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n") : [],
          fx,
        };
      },
      {
        config: `paths:\n  repos_root: ${path.join(fx.tmp, "repos")}\n  workspaces_root: ${path.join(fx.tmp, "ws")}\n`,
      },
    );
  } finally {
    fs.rmSync(fx.tmp, { recursive: true, force: true });
  }
}

for (const autosquash of [false, true])
  test(`pr rebase${autosquash ? " --autosquash" : ""} runs regenerate: in a docker run --rm with no socket and no werkmeister home`, async () => {
    const { result, calls, fx } = await rebase(autosquash);
    assert.equal(result.ok, true, result.lines.join("\n"));
    // Run by a user who isn't root, the copy's cleanup is a call of its own.
    const regens = calls.filter((c) => !c.includes("--entrypoint chown "));
    assert.ok(regens.length >= 1, "the regenerate step ran through docker");
    // SW-1570: a copy of the worktree, never the person's own.
    const copy = path.join(fx.ws, ".werkmeister", ".gate", "regenerate-app", "app");
    for (const c of regens) {
      assert.match(c, /^run --rm /, c);
      assert.ok(c.includes(`-v ${copy}:/app `), c);
      assert.ok(c.includes("-v demo-node-modules:/app/node_modules "), c);
      assert.ok(c.includes("-v demo-tools:/opt/werkmeister-tools "), c);
      assert.ok(c.includes("-e PATH=/opt/werkmeister-tools/bin:/usr/bin:/bin "), c);
      assert.ok(c.includes("-e COREPACK_HOME=/opt/werkmeister-tools/corepack "), c);
      assert.doesNotMatch(c, /-e (HOME|DOCKER_CONFIG|WERKMEISTER_CORE_URL)=/);
      assert.doesNotMatch(c, /pnpm-store|turbo-cache|demo-turbo/);
      assert.doesNotMatch(c, /docker\.sock/);
      assert.ok(!c.includes(HOME_DIR), c);
      assert.ok(!c.includes(`-v ${fx.ws}:`), c);
    }
  });
