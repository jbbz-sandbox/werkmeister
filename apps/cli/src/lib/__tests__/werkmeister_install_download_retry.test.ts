/**
 * SW-1453: werkmeister-install-startup.sh's docker, docker-compose and kubectl
 * downloads survive one dropped connection, and a download that never completes
 * fails the script without leaving a binary a re-up would skip.
 *
 * Runs the real script with the real curl: a `curl` stub on PATH only rewrites
 * each https URL to a local server, then execs curl with the script's own flags.
 * The server cuts the first response to each path short (curl exit 18, as seen in
 * sw-1423), or every response with `ALWAYS_DROP`. Needs curl and flock, so it runs
 * in the containers and on CI, not on a macOS host.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { execAsync } from "./helpers/exec_async.js";

const SCRIPT = path.resolve(
  fileURLToPath(import.meta.url),
  "../../../..",
  "infra/compose/scripts/werkmeister-install-startup.sh",
);
const realCurl = spawnSync("sh", ["-c", "command -v curl"], { encoding: "utf8" }).stdout.trim();
const usable =
  realCurl !== "" && spawnSync("sh", ["-c", "command -v flock && command -v tar"]).status === 0;

const TOOL = "#!/bin/sh\nexit 0\n";

let tmp: string;
let server: http.Server;
let base: string;
let alwaysDrop: boolean;
let docker: Buffer;

function writeExec(file: string, body: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  fs.chmodSync(file, 0o755);
}

/** The body for a download path: the docker tgz, else a stub binary. */
function bodyFor(url: string): Buffer {
  return url.endsWith(".tgz") ? docker : Buffer.from(TOOL.padEnd(4096, "#"));
}

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "werkmeister-install-retry-"));
  // docker-<v>.tgz holds docker/docker; random padding keeps it big after gzip.
  writeExec(
    path.join(tmp, "src", "docker", "docker"),
    `${TOOL}# ${Buffer.from(Array.from({ length: 8192 }, () => Math.floor(Math.random() * 256))).toString("base64")}\n`,
  );
  spawnSync("tar", ["-czf", path.join(tmp, "docker.tgz"), "-C", path.join(tmp, "src"), "docker"]);
  docker = fs.readFileSync(path.join(tmp, "docker.tgz"));

  alwaysDrop = false;
  const hits = new Map<string, number>();
  server = http.createServer((req, res) => {
    const url = req.url ?? "";
    const n = (hits.get(url) ?? 0) + 1;
    hits.set(url, n);
    const body = bodyFor(url);
    res.writeHead(200, { "Content-Length": body.length });
    if (n === 1 || alwaysDrop) {
      // Half the body, then the connection drops: curl exits 18 (partial file).
      res.write(body.subarray(0, body.length >> 1), () => res.socket?.destroy());
      return;
    }
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // `https://<host>/<path>` → `$BASE/<host>/<path>`; every other argument passes as is.
  writeExec(
    path.join(tmp, "bin", "curl"),
    [
      "#!/bin/sh",
      'for a in "$@"; do',
      '  case "$a" in https://*) set -- "$@" "$BASE/${a#https://}" ;; *) set -- "$@" "$a" ;; esac',
      "  shift",
      "done",
      'exec "$REAL_CURL" "$@"',
      "",
    ].join("\n"),
  );
  // Only the three downloads under test run; the other tools are already there.
  for (const tool of ["bin/pnpm", "bin/claude", "bin/lsof"]) {
    writeExec(path.join(tmp, "tools", tool), TOOL);
  }
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmp, { recursive: true, force: true });
});

function run() {
  return execAsync("sh", [SCRIPT], {
    cwd: tmp,
    env: {
      ...process.env,
      PATH: `${path.join(tmp, "bin")}:${process.env.PATH}`,
      WERKMEISTER_TOOLS_DIR: path.join(tmp, "tools"),
      WERKMEISTER_INSTALL_LOCKS: path.join(tmp, "locks"),
      BASE: base,
      REAL_CURL: realCurl,
    },
  });
}

describe.skipIf(!usable)("werkmeister-install-startup.sh downloads (SW-1453)", () => {
  it("retries a dropped download, and the docker binary comes out whole", async () => {
    const r = await run();
    expect(r.status, r.stderr).toBe(0);
    const tools = path.join(tmp, "tools");
    expect(fs.readFileSync(path.join(tools, "bin", "docker"))).toEqual(
      fs.readFileSync(path.join(tmp, "src", "docker", "docker")),
    );
    expect(fs.readFileSync(path.join(tools, "docker", "cli-plugins", "docker-compose"))).toEqual(
      bodyFor("compose"),
    );
    expect(fs.readFileSync(path.join(tools, "bin", "kubectl"))).toEqual(bodyFor("kubectl"));
  }, 60_000);

  it("fails once retries run out, leaving no docker binary a re-up would skip", async () => {
    alwaysDrop = true;
    const r = await run();
    expect(r.status).not.toBe(0);
    // The script skips a download whose binary is executable, so a half-written one would stick.
    const docker = path.join(tmp, "tools", "bin", "docker");
    expect(fs.existsSync(docker) && (fs.statSync(docker).mode & 0o111) !== 0).toBe(false);
  }, 60_000);
});
