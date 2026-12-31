/**
 * SW-1675: a failed `feature up` skipped the Caddyfile, so a service of that workspace started by hand
 * afterwards had no route, and nothing said so. Driven through the built CLI: the start, the message and
 * the Caddyfile write are real. A fake Engine and a `docker` stub stand in for Docker, and the config
 * outside the default home keeps the run off the shared proxy.
 *
 * SW-1712: the same harness for a refresh Docker never answers, after a start or teardown that worked.
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CLI_DIR = path.resolve(fileURLToPath(import.meta.url), "../../../..");
const MAIN = path.join(CLI_DIR, "dist/main.js");

let tmp: string;
let ws: string;
let engine: http.Server;
let env: NodeJS.ProcessEnv;
let home: string;
let proxy: string;
let engineUp: boolean;
let diesAfterCompose: boolean;
let composeWorks: string;
let wasUp: boolean;
let caddyRuns: boolean;

/** What compose leaves when `frontend` waits on a `backend` that never turns healthy. */
const container = (service: string, state: string, status: string) => ({
  Id: `mine-${service}-id`,
  Names: [`/mine-${service}`],
  State: state,
  Status: status,
  Ports: [],
  Labels: {
    "com.docker.compose.project": "werkmeister-mine",
    "com.docker.compose.service": service,
    "com.docker.compose.oneoff": "False",
    "com.werkmeister.feature": "mine",
    "com.werkmeister.service": service,
    "com.werkmeister.slot": "2",
  },
});
const LEFT = [
  container("backend", "running", "Up 1 minute (unhealthy)"),
  container("frontend", "created", "Created"),
];

beforeEach(async () => {
  engineUp = true;
  diesAfterCompose = false;
  wasUp = false;
  caddyRuns = true;
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "up-failed-routes-")));
  ws = path.join(tmp, "features", "mine");
  home = path.join(tmp, "home");
  const conf = path.join(home, "conf");
  proxy = path.join(conf, "infra", "proxy");
  const composed = path.join(tmp, "composed");
  composeWorks = path.join(tmp, "compose-works");
  for (const dir of [path.join(ws, ".werkmeister"), path.join(home, ".local", "bin"), conf])
    fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "feature: mine\n");
  fs.writeFileSync(
    path.join(ws, ".env"),
    "FEATURE=mine\nWERKMEISTER_SLOT=2\nSERVICES=backend,frontend\n",
  );
  fs.writeFileSync(path.join(ws, "compose.yml"), "services: {}\n");
  fs.writeFileSync(
    path.join(conf, "config.yaml"),
    `version: 1\npaths:\n  workspaces_root: ${path.dirname(ws)}\nbudget:\n  memory: 64G\n  cpus: 64\n`,
  );
  fs.writeFileSync(
    path.join(conf, "services.yaml"),
    "services:\n" +
      "  backend:\n    type: api\n    repo: app\n    port_offset: 2\n" +
      "  frontend:\n    type: web\n    repo: app\n    port_offset: 3\n    depends_on: [backend]\n" +
      "    feature_router:\n      hostname: localhost\n",
  );
  fs.writeFileSync(
    path.join(conf, "ports.yaml"),
    "feature_slots:\n  count: 12\n  base_port: 11100\n  ports_per_slot: 20\n",
  );

  // `compose up` leaves its containers and fails, unless the test says compose works; every other call
  // (`network inspect`, `ps`) succeeds.
  const docker = path.join(tmp, "docker");
  fs.writeFileSync(
    docker,
    `#!/bin/sh\ncase " $* " in\n  *" compose "*" up "* | *" compose "*" down "*) : > '${composed}'; [ ! -e '${composeWorks}' ] || exit 0; echo 'dependency failed to start: container mine-backend is unhealthy' >&2; exit 1 ;;\n  *) echo '${ws}' ;;\nesac\n`,
    { mode: 0o755 },
  );
  // childEnv puts ~/.local/bin before PATH: a call that skips WERKMEISTER_DOCKER_BIN fails here, not on a real docker.
  fs.writeFileSync(
    path.join(home, ".local", "bin", "docker"),
    "#!/bin/sh\necho 'decoy docker: WERKMEISTER_DOCKER_BIN was skipped' >&2\nexit 1\n",
    { mode: 0o755 },
  );

  engine = http.createServer((req, res) => {
    const url = new URL(req.url ?? "", "http://engine");
    const send = (status: number, body: unknown) =>
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (!engineUp || (diesAfterCompose && fs.existsSync(composed))) return req.socket.destroy();
    if (url.pathname.endsWith("/_ping")) return send(200, "OK");
    if (!url.pathname.endsWith("/containers/json")) return send(404, { message: "unhandled" });
    const filters = url.searchParams.get("filters") ?? "";
    if (filters.includes("=w9r-infra"))
      return send(200, caddyRuns ? [container("caddy", "running", "Up 1 hour")] : []);
    const ours = /com\.werkmeister\.feature|=werkmeister-mine/.test(filters);
    // As the real Engine: a Created container is listed only with `all`.
    const all = ["1", "true"].includes(url.searchParams.get("all") ?? "");
    send(
      200,
      ours && (wasUp || fs.existsSync(composed))
        ? LEFT.filter((c) => all || c.State === "running")
        : [],
    );
  });
  await new Promise<void>((resolve) => engine.listen(0, "127.0.0.1", resolve));

  env = {
    ...process.env,
    HOME: home,
    WERKMEISTER_CONFIG_FILE: path.join(conf, "config.yaml"),
    WERKMEISTER_ROOT: CLI_DIR,
    WERKMEISTER_ROOT_PINNED: "1",
    WERKMEISTER_DOCKER_BIN: docker,
    WERKMEISTER_DOCKER_ENGINE: "1",
    WERKMEISTER_NO_WAIT: "1",
    WERKMEISTER_MCP_TOKEN: "",
    DOCKER_HOST: `tcp://127.0.0.1:${(engine.address() as AddressInfo).port}`,
  };
});
afterEach(() => {
  engine.closeAllConnections();
  engine.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const cli = (...args: string[]) =>
  new Promise<{ code: number; out: string }>((resolve) =>
    execFile(
      process.execPath,
      [MAIN, ...args],
      { cwd: ws, env, timeout: 120_000 },
      (e, stdout, stderr) =>
        resolve({ code: e ? Number((e as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    ),
  );
/** Every Caddyfile written under the test's folder, joined: "" when none was. */
const caddyfile = () =>
  fs
    .readdirSync(tmp, { recursive: true, encoding: "utf8" })
    .filter((f) => path.basename(f) === "Caddyfile")
    .map((f) => fs.readFileSync(path.join(tmp, f), "utf8"))
    .join("\n");
/** `frontend` on slot 2 (11200) at its port_offset 3. */
const ROUTE = /X-Feature=mine[\s\S]*reverse_proxy host\.docker\.internal:11203/;

describe.each([
  ["feature up", ["feature", "up"]],
  ["feature up --service frontend", ["feature", "up", "--service", "frontend"]],
])("a failed `%s`", (_name, args) => {
  it("routes the service it left Created, and still ends on its own error", async () => {
    const { code, out } = await cli(...args);
    expect(code, out).toBe(1);
    expect(caddyfile(), out).toMatch(ROUTE);
    expect(out).toContain("backend is unhealthy");
    expect(out).not.toContain("infra proxy-reload");
  });

  // "No answer" read as "no features" would write a file that routes no workspace at all.
  it("keeps every workspace's routes when Docker stops answering, and names the command", async () => {
    diesAfterCompose = true;
    fs.mkdirSync(proxy, { recursive: true });
    fs.writeFileSync(path.join(proxy, "Caddyfile"), "# another workspace's routes\n");
    const { code, out } = await cli(...args);
    expect(code, out).toBe(1);
    expect(caddyfile(), out).toBe("# another workspace's routes\n");
    expect(out).toContain("run `werkmeister infra proxy-reload`");
  });

  it("names the command, which starts Caddy, when Caddy is stopped", async () => {
    caddyRuns = false;
    const { code, out } = await cli(...args);
    expect(code, out).toBe(1);
    expect(out).toContain("run `werkmeister infra proxy-reload`");
  });

  it("names the command when the routes can't be written", async () => {
    // A file where the proxy folder goes.
    fs.mkdirSync(path.dirname(proxy));
    fs.writeFileSync(proxy, "");
    const { code, out } = await cli(...args);
    expect(code, out).toBe(1);
    expect(out).toContain("backend is unhealthy");
    expect(out).toContain("run `werkmeister infra proxy-reload`");
  });

  it("writes no routes with a branch's own build, and names the command", async () => {
    env.WERKMEISTER_BRANCH_CLI = "1";
    const { code, out } = await cli(...args);
    expect(code, out).toBe(1);
    expect(caddyfile()).toBe("");
    expect(out).toContain("run `werkmeister infra proxy-reload`");
  });
});

/** Another workspace's routes, as an earlier refresh left them. */
const BEFORE = {
  Caddyfile: "# another workspace's routes\n",
  "features.json": '[{ "name": "other", "slot": 1, "services": ["frontend"] }]\n',
};
const proxyFiles = () =>
  Object.fromEntries(
    fs.readdirSync(proxy).map((f) => [f, fs.readFileSync(path.join(proxy, f), "utf8")]),
  );
const seedProxyFiles = () => {
  fs.mkdirSync(proxy, { recursive: true });
  for (const [f, text] of Object.entries(BEFORE)) fs.writeFileSync(path.join(proxy, f), text);
};

// SW-1712: "no answer" was read as "no features", which took every workspace's URL down.
describe("a refresh Docker doesn't answer leaves both proxy files alone and names the command", () => {
  beforeEach(() => {
    seedProxyFiles();
    fs.writeFileSync(composeWorks, "");
    diesAfterCompose = true;
  });

  it.each([
    [
      "feature up",
      ["feature", "up"],
      false,
      /Caddy skipped \(routes not refreshed\)[\s\S]*Feature 'mine' is ready/,
    ],
    [
      "feature up --service",
      ["feature", "up", "--service", "backend"],
      false,
      "Started mine-backend",
    ],
    ["feature down", ["feature", "down", "mine"], true, "Slot 2 released"],
    ["feature down --all-features", ["feature", "down", "--all-features"], true, "All features"],
    [
      "feature drop",
      ["feature", "drop", "mine", "frontend"],
      true,
      "'frontend' goes to k8s once the proxy is reloaded",
    ],
    ["machine clean --all", ["machine", "clean", "--all"], true, "No per-feature Docker volumes"],
  ])("%s, which still finishes", async (_name, args, up, finished) => {
    wasUp = up;
    const { code, out } = await cli(...args);
    expect(proxyFiles(), out).toEqual(BEFORE);
    expect(out).toContain("routes were not refreshed");
    expect(out).toContain("`werkmeister infra proxy-reload`");
    expect(out).toMatch(finished);
    expect(out).not.toContain("proxy updated");
    expect(code, out).toBe(0);
  });

  it("infra proxy-reload, which exits 1: the refresh is all it does", async () => {
    engineUp = false;
    const { code, out } = await cli("infra", "proxy-reload");
    expect(proxyFiles(), out).toEqual(BEFORE);
    expect(out).toContain("routes were not refreshed");
    expect(out).toContain("`werkmeister infra proxy-reload`");
    expect(out).not.toContain("Proxy configuration updated");
    expect(code, out).toBe(1);
  });
});

it("a refresh Docker answers with no features still writes both files, under the test's HOME", async () => {
  seedProxyFiles();
  const { out } = await cli("infra", "proxy-reload");
  const after = proxyFiles();
  expect(after["features.json"], out).toBe("[]\n");
  expect(after.Caddyfile).toContain("localhost");
  expect(after.Caddyfile).not.toContain(BEFORE.Caddyfile);
  expect(proxy.startsWith(home + path.sep)).toBe(true);
  expect(out).toContain(path.join(proxy, "Caddyfile"));
});
