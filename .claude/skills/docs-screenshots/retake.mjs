#!/usr/bin/env node
// Retake the docs' dashboard and Claude Code pane screenshots from the demo seed (SW-1505). Never a live session:
//   node .claude/skills/docs-screenshots/retake.mjs
import { execFile, spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { chrome } from "../../../plugins/werkmeister/scripts/render-pane.mjs";

const REPO = fileURLToPath(new URL("../../..", import.meta.url));
const IMAGES = join(REPO, "docs/images/uis");
const DASHBOARD = join(REPO, "apps/cli/dist/dashboard.js");
// The dashboard's header shows this path, so it is short and the same on every run.
const FEATURES = "/tmp/features";
const WIDTH = 1280;
const MAX_BYTES = 400_000;
// A blank page or an error page is far smaller than any of these pictures.
const MIN_BYTES = 50_000;

/** Page, and window height in CSS px (the image is twice that). The form is shorter to stay under the size limit. */
const PAGES = [
  { file: "dashboard.png", hash: "", height: 1500 },
  { file: "dashboard-form.png", hash: "#new", height: 1055 },
];
const PANE = "claude-code-pane.png";

/** What is wrong with a PNG for the docs; empty when nothing is. */
export function imageProblems(png) {
  if (png.toString("latin1", 1, 4) !== "PNG") return ["not a PNG"];
  const width = png.readUInt32BE(16);
  return [
    width !== WIDTH && `${width}px wide, not ${WIDTH}px`,
    png.length < MIN_BYTES && `${png.length} bytes: blank, or an error page`,
    png.length >= MAX_BYTES && `${png.length} bytes, not under ${MAX_BYTES}`,
  ].filter(Boolean);
}

/** A stand-in for the Docker engine: only the demo's proxy runs, whatever runs on this machine. */
export function fakeEngine(socket) {
  const caddy = {
    Id: "caddy",
    Names: ["/caddy"],
    State: "running",
    Status: "Up 2 hours",
    Labels: {
      "com.docker.compose.project": "w9r-infra",
      "com.docker.compose.service": "caddy",
      "com.docker.compose.oneoff": "False",
    },
    Ports: [],
  };
  const server = createHttpServer((req, res) => {
    const url = new URL(req.url, "http://engine");
    const list = req.method === "GET" && url.pathname.endsWith("/containers/json");
    const { label = [] } = JSON.parse(url.searchParams.get("filters") ?? "{}");
    const matches = label.every((f) => {
      const [key, value] = f.split("=");
      return key in caddy.Labels && (value === undefined || caddy.Labels[key] === value);
    });
    res.writeHead(list ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(list ? (matches ? [caddy] : []) : { message: "not in the demo" }));
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(socket, () => resolve(server));
  });
}

/**
 * The node_modules folder that holds the dashboard's Docker client, the one package its bundle leaves out. A feature
 * worktree has no packages on the host, so the clone it was made from is looked in too.
 */
async function dockerClient() {
  const list = await run("git", ["worktree", "list", "--porcelain"], { cwd: REPO });
  const clone = list.match(/^worktree (.+)$/m)[1];
  for (const root of [REPO, clone])
    try {
      const found = createRequire(join(root, "apps/cli/package.json")).resolve("dockerode");
      const folder = "/node_modules/";
      return found.slice(0, found.lastIndexOf(folder) + folder.length - 1);
    } catch {
      // not installed there
    }
  throw new Error(
    `dockerode is not installed in ${REPO} or ${clone}: run pnpm install in the clone`,
  );
}

/** Fails when the dashboard itself reports an error, which would be in the picture. */
async function checkStatus(port) {
  const res = await fetch(`http://127.0.0.1:${port}/api/tool`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "status" }),
  });
  if (!res.ok) throw new Error(`the dashboard shows an error: ${(await res.json()).error}`);
}

/** The dashboard's whole env, built from nothing: no token, kube context or real path reaches the picture. */
export function dashboardEnv(demo, port) {
  return {
    HOME: demo,
    // Werkmeister's own switch for "leave this machine's proxy, daemon and services alone".
    WERKMEISTER_TEMP_HOME: demo,
    PATH: join(demo, "no-tools"),
    TMPDIR: demo,
    KUBECONFIG: join(demo, "no-kubeconfig"),
    DOCKER_HOST: `unix://${join(demo, "docker.sock")}`,
    WERKMEISTER_CONFIG_FILE: join(demo, ".werkmeister/config.yaml"),
    WERKMEISTER_WORKSPACES_ROOT: FEATURES,
    WERKMEISTER_HOST: "http://127.0.0.1:1",
    WERKMEISTER_MCP_PORT: "1",
    WERKMEISTER_DASHBOARD_PORT: String(port),
    HOST: "127.0.0.1",
    PORT: String(port),
  };
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer().on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

async function untilServed(url, child) {
  for (const end = Date.now() + 30_000; Date.now() < end; ) {
    if (child.exitCode !== null) throw new Error(`the dashboard exited ${child.exitCode}`);
    const res = await fetch(url).catch(() => null);
    if (res?.ok) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("the dashboard did not answer in 30 s");
}

// Not spawnSync: the fake engine answers from this process while Chrome draws the page.
const execute = promisify(execFile);
const run = async (cmd, args, options) =>
  (await execute(cmd, args, { timeout: 120_000, ...options })).stdout;

async function main() {
  const browser = chrome();
  if (!browser)
    throw new Error("no Chrome: set CHROME, or install Playwright's chrome-headless-shell");
  if (!existsSync(DASHBOARD)) throw new Error(`${DASHBOARD} is missing: build the CLI first`);
  const packages = await dockerClient();
  mkdirSync(FEATURES); // fails when it exists: that folder isn't ours to fill or delete
  const shots = mkdtempSync("/tmp/w9r-shots-");
  let demo;
  let engine;
  let server;
  const cleanUp = () => {
    server?.kill();
    engine?.closeAllConnections();
    engine?.close();
    for (const dir of [demo, shots, FEATURES])
      if (dir) rmSync(dir, { recursive: true, force: true });
  };
  // A signal ends node without the finally below, and would leave the dashboard running.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.once(signal, () => {
      cleanUp();
      process.exit(1);
    });
  try {
    const seeded = await run("sh", [join(REPO, "scripts/docs-demo-home.sh"), FEATURES], {
      env: { ...process.env, TMPDIR: "/tmp" },
    });
    demo = seeded.match(/^# demo dir: (.+)$/m)[1];
    engine = await fakeEngine(join(demo, "docker.sock"));
    const port = await freePort();
    server = spawn(process.execPath, [DASHBOARD], {
      env: { ...dashboardEnv(demo, port), NODE_PATH: packages },
      cwd: demo,
      stdio: "ignore",
    });
    const url = `http://127.0.0.1:${port}/?theme=light`;
    await untilServed(url, server);
    await checkStatus(port);
    for (const { file, hash, height } of PAGES)
      await run(browser, [
        "--headless",
        "--hide-scrollbars",
        "--force-device-scale-factor=2",
        `--window-size=${WIDTH / 2},${height}`,
        "--virtual-time-budget=15000",
        `--user-data-dir=${join(shots, "chrome")}`,
        `--screenshot=${join(shots, file)}`,
        url + hash,
      ]);
    await run(process.execPath, [
      join(REPO, "plugins/werkmeister/scripts/render-pane.mjs"),
      join(shots, PANE),
    ]);

    const files = [...PAGES.map((p) => p.file), PANE];
    let bad = false;
    for (const file of files) {
      const png = readFileSync(join(shots, file));
      const problems = imageProblems(png);
      bad ||= problems.length > 0;
      const size = `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}, ${png.length} bytes`;
      console.log(`${file}: ${size}, ${problems.join("; ") || "ok"}`);
    }
    if (bad) throw new Error("No image was replaced.");
    for (const file of files) copyFileSync(join(shots, file), join(IMAGES, file));
    console.log(`Saved to ${IMAGES}. Look at each one before you commit it.`);
  } finally {
    cleanUp();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
