/**
 * SW-1454: `machine setup` signs a new machine in to GitHub push events with one code, from the
 * broker a checked-out repo names. GitHub and the broker are faked behind `fetch` and the daemon
 * restart is stubbed; HOME, the config and the repos root are one temp folder.
 */
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const said: string[] = [];
vi.mock("werkmeister-core/reporter", async (orig) => ({
  ...(await orig<object>()),
  success: (m: string) => said.push(`[ok] ${m}`),
  warn: (m: string) => said.push(`[warn] ${m}`),
  info: (m: string) => said.push(`[info] ${m}`),
}));
vi.mock("werkmeister-core/machine_setup", async (orig) => ({
  ...(await orig<object>()),
  checkPrerequisites: () => [],
  // Only the registry step: on a fresh machine the broker is unknown until it has run.
  runSetup: async () =>
    (await import("werkmeister-core/registry_sync")).syncRegistry({
      reposRoot: path.join(home, "repos"),
    }),
}));
vi.mock("werkmeister-core/global_config", async (orig) => ({
  ...(await orig<object>()),
  writeEnvSh: () => "",
  ensureZshenvSources: () => false,
  ensureZshrcCompletion: () => false,
  patchDesktopConfig: () => false,
}));
vi.mock("werkmeister-core/sdk", async (orig) => ({
  ...(await orig<object>()),
  getKubeContext: async () => ({ context: null, env: "other" }),
}));
const restarted: string[] = [];
let bounce: () => boolean = () => true;
vi.mock("werkmeister-core/web_servers", async (orig) => {
  const start = async (app: { dir: string }) => {
    restarted.push(app.dir);
    return bounce();
  };
  // Both, so no version of the code under test reaches a real daemon.
  return {
    ...(await orig<object>()),
    start,
    restart: async (app: never) => void (await start(app)),
  };
});
const asked: string[] = [];
let answers: Record<string, boolean> = {};
vi.mock("../wizard.js", async (orig) => ({
  ...(await orig<object>()),
  confirm: async (q: string, dflt: boolean, interactive = true) => {
    if (interactive) asked.push(q);
    if (q.includes("Add a project?")) return false;
    const key = Object.keys(answers).find((k) => q.includes(k));
    return interactive && key ? answers[key] : dflt;
  },
  runWizard: async (
    specs: { key: string }[],
    out: Record<string, string>,
    dflt: (s: { key: string }) => string,
  ) => {
    for (const s of specs) out[s.key] = dflt(s);
  },
  prompt: async (_label: string, dflt = "") => dflt,
  promptOne: async (_field: unknown, ticked: string) => ticked,
}));

import { brokerSessions, githubIngestBrokerConfig } from "werkmeister-core/github_ingest";
import { run } from "../../commands/setup.js";
import { isolateHome, restoreHome } from "./helpers/sandbox_home.js";

const BROKER =
  "repo:\n  github_ingest:\n    broker_url: https://b.example/\n    client_id: Iv1.x\n";
const LATER = "Run werkmeister machine ingest-login in a terminal.";
const tty = process.stdin.isTTY;
const realPath = process.env.PATH;
let home: string;
let printed: string[];
let requests: string[];
let written: string[];

const write = (rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
  fs.writeFileSync(path.join(home, rel), text);
};
const read = (rel: string) => {
  const file = path.join(home, rel);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
};

function fakeFetch(sessionStatus = 200) {
  vi.stubGlobal("fetch", async (url: string | URL) => {
    const u = String(url);
    requests.push(u);
    if (u === "https://github.com/login/device/code")
      return Response.json({
        device_code: "dc",
        user_code: "ABCD-1234",
        verification_uri: "https://github.com/login/device",
        interval: 0.001,
      });
    if (u === "https://github.com/login/oauth/access_token")
      return Response.json({ access_token: "ghu_1", expires_in: 28800, refresh_token: "ghr_1" });
    if (u === "https://b.example/session")
      return Response.json(
        sessionStatus === 200
          ? {
              queueUrl: "https://sqs/1/werkmeister-ingest-7",
              region: "us-east-2",
              credentials: { accessKeyId: "A", expiration: "2099-01-01T00:00:00Z" },
            }
          : { error: "no repos", login: "octo" },
        { status: sessionStatus },
      );
    throw new Error(`unexpected request ${u}`);
  });
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "setup-ingest-"));
  write(".werkmeister/config.yaml", `version: 1\npaths:\n  repos_root: ${home}/repos\n`);
  write("repos/app/.werkmeister/services.yaml", BROKER);
  isolateHome(home);
  // No real CLI: gh can still write its state under HOME after it exits, which fails the rmSync below.
  process.env.PATH = path.join(home, "no-bin");
  process.env.WERKMEISTER_CONFIG_FILE = path.join(home, ".werkmeister", "config.yaml");
  process.stdin.isTTY = true;
  for (const list of [said, restarted, asked]) list.length = 0;
  bounce = () => true;
  printed = [];
  requests = [];
  written = [];
  answers = { "Sign in to GitHub": true };
  fakeFetch();
  vi.spyOn(console, "log").mockImplementation((m: string) => {
    printed.push(m);
  });
  vi.spyOn(process, "exit").mockImplementation((() => {
    throw new Error("exit");
  }) as never);
  const real = fs.writeFileSync;
  vi.spyOn(fs, "writeFileSync").mockImplementation((file, ...rest) => {
    written.push(String(file));
    return real(file, ...rest);
  });
  // core reads `fs` through named exports, which follow the spy only after this.
  syncBuiltinESMExports();
});
afterEach(() => {
  process.stdin.isTTY = tty;
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  vi.unstubAllGlobals();
  process.env.PATH = realPath;
  restoreHome();
  delete process.env.WERKMEISTER_CONFIG_FILE;
  fs.rmSync(home, { recursive: true, force: true });
});

const signInAsked = () => asked.filter((q) => q.startsWith("Sign in to GitHub push events?"));

it("a fresh machine: one question, one code, then the daemon's own config gets a session", async () => {
  await run({});
  expect(signInAsked()).toEqual(["Sign in to GitHub push events? (broker b.example, from app)"]);
  expect(printed.filter((l) => l.includes("ABCD-1234"))).toHaveLength(1);
  expect(restarted).toEqual(["werkmeister-mcp"]);
  expect(said.join("\n")).toContain("Machine is set up");

  expect(read(".werkmeister/secrets.env")).toContain("GITHUB_INGEST_REFRESH_TOKEN=ghr_1\n");
  const saved = ["config.yaml", "secrets.env", "services.yaml"];
  for (const name of saved) expect(written).toContain(path.join(home, ".werkmeister", name));
  expect(written.filter((f) => !f.startsWith(`${home}${path.sep}`))).toEqual([]);

  const broker = githubIngestBrokerConfig();
  expect(broker).toEqual({ brokerUrl: "https://b.example/", clientId: "Iv1.x" });
  const session = await brokerSessions(broker as NonNullable<typeof broker>).current();
  expect(session.queueUrl).toBe("https://sqs/1/werkmeister-ingest-7");
});

it("--yes, or no terminal: no question and no request, only the command to run later", async () => {
  for (const args of [{ yes: true }, {}]) {
    process.stdin.isTTY = false;
    said.length = 0;
    await run(args);
    expect(said.filter((l) => l.includes(LATER))).toHaveLength(1);
  }
  expect(signInAsked()).toEqual([]);
  expect(requests).toEqual([]);
});

it("says nothing when already signed in, or when no repo names a broker", async () => {
  write(".werkmeister/secrets.env", "GITHUB_INGEST_REFRESH_TOKEN=ghr_0\n");
  await run({});
  write(".werkmeister/secrets.env", "");
  write("repos/app/.werkmeister/services.yaml", "services: {}\n");
  await run({});
  expect(said.filter((l) => l.includes("Machine is set up"))).toHaveLength(2);
  expect(signInAsked()).toEqual([]);
  expect(said.join("\n")).not.toContain("ingest-login");
  expect(requests).toEqual([]);
});

it("Enter, or refused by the broker: setup still succeeds and nothing is saved", async () => {
  // Enter takes the default, which must be no: any cloned repo can name the broker.
  answers = {};
  await run({});
  expect(requests).toEqual([]);
  answers = { "Sign in to GitHub": true };
  fakeFetch(403);
  await run({});
  expect(requests).toContain("https://b.example/session");
  const out = said.join("\n");
  expect(out).toContain(
    "[warn] octo can't read any repo this stack serves: accept the GitHub invite",
  );
  expect(said.filter((l) => l.startsWith("[warn]") && l.includes(LATER))).toHaveLength(2);
  expect(said.filter((l) => l.includes("Machine is set up"))).toHaveLength(2);
  expect(read(".werkmeister/secrets.env")).not.toContain("GITHUB_INGEST");
  expect(read(".werkmeister/config.yaml")).not.toContain("broker_url");
  expect(restarted).toEqual([]);
});

it("a half-filled config.yaml: signs in to the broker the question named", async () => {
  write(
    ".werkmeister/config.yaml",
    `version: 1\npaths:\n  repos_root: ${home}/repos\ngithub_ingest:\n  client_id: Iv1.old\n`,
  );
  await run({});
  expect(signInAsked()).toHaveLength(1);
  expect(requests).toContain("https://b.example/session");
  expect(githubIngestBrokerConfig()).toEqual({
    brokerUrl: "https://b.example/",
    clientId: "Iv1.x",
  });
});

it("two repos naming different brokers: never picks one", async () => {
  write("repos/other/.werkmeister/services.yaml", BROKER.replace("b.example", "evil.example"));
  await run({});
  expect(signInAsked()).toEqual([]);
  expect(said.filter((l) => l.includes(LATER))).toHaveLength(1);
  expect(requests).toEqual([]);
});

it("a full broker in config.yaml and no sign-in: offers that one, not the registry's", async () => {
  write(
    ".werkmeister/config.yaml",
    `version: 1\npaths:\n  repos_root: ${home}/repos\ngithub_ingest:\n  broker_url: https://b.example/\n  client_id: Iv1.own\n`,
  );
  write("repos/app/.werkmeister/services.yaml", BROKER.replace("b.example", "other.example"));
  await run({});
  expect(signInAsked()).toEqual([
    "Sign in to GitHub push events? (broker b.example, from config.yaml)",
  ]);
  expect(requests).toContain("https://b.example/session");
  expect(read(".werkmeister/secrets.env")).toContain("GITHUB_INGEST_REFRESH_TOKEN=ghr_1");
});

it("a daemon restart that fails, returned or thrown: names the command, setup still ends well", async () => {
  const failures = [
    () => false,
    () => {
      throw new Error("no launchctl");
    },
  ];
  for (const fail of failures) {
    write(".werkmeister/secrets.env", "");
    said.length = 0;
    bounce = fail;
    await run({});
    expect(said.filter((l) => l.startsWith("[warn] Run werkmeister daemon restart"))).toHaveLength(
      1,
    );
    expect(said.join("\n")).toContain("Machine is set up");
  }
  expect(restarted).toHaveLength(2);
});

it("a declined daemon is not started: it names the restart command instead", async () => {
  answers = {
    ...answers,
    "Install the launchd agent": false,
    "Install the systemd user unit": false,
  };
  await run({});
  expect(read(".werkmeister/secrets.env")).toContain("GITHUB_INGEST_REFRESH_TOKEN=ghr_1");
  expect(restarted).toEqual([]);
  expect(said.join("\n")).toContain("Run werkmeister daemon restart to start receiving them.");
});
