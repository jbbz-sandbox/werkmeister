/**
 * `werkmeister machine ingest-login` (SW-1382): device flow → refresh token in secrets.env, never
 * an AWS key pair; the old pair goes only after the broker accepts the machine. GitHub and the
 * broker are faked behind `fetch`; config and secrets live in a temp dir under the test's HOME.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, type MockInstance, vi } from "vitest";
import { ttyReporter, withReporter } from "werkmeister-core/reporter";
import { run as runCommand } from "../ingest_login.js";

// ttyReporter prints error() lines through console.log, which the tests capture.
const run = (args: Record<string, unknown>) => withReporter(ttyReporter, () => runCommand(args));

let dir: string;
let secrets: string;
let config: string;
let lines: string[];
let requests: string[];
let machine: string | undefined;
let exit: MockInstance<typeof process.exit>;

function fakeFetch(sessionStatus = 200) {
  requests = [];
  vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit = {}) => {
    const u = String(url);
    requests.push(`${init.method ?? "GET"} ${u}`);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (u === "https://github.com/login/device/code")
      return json(200, {
        device_code: "dc",
        user_code: "ABCD-1234",
        verification_uri: "https://github.com/login/device",
        interval: 0.001,
      });
    if (u === "https://github.com/login/oauth/access_token")
      return json(200, { access_token: "ghu_1", expires_in: 28800, refresh_token: "ghr_1" });
    if (u === "https://b.example/session") {
      machine = JSON.parse(String(init.body)).machine;
      return sessionStatus === 200
        ? json(200, {
            queueUrl: "https://sqs.us-east-1.amazonaws.com/1/werkmeister-ingest-583231",
            region: "us-east-1",
            credentials: {
              accessKeyId: "A",
              secretAccessKey: "S",
              sessionToken: "T",
              expiration: "2026-12-01T01:00:00Z",
            },
          })
        : json(sessionStatus, { error: "no repos", login: "octo" });
    }
    throw new Error(`unexpected request ${u}`);
  });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ingest-login-"));
  config = path.join(dir, "config.yaml");
  secrets = path.join(dir, "secrets.env");
  vi.stubEnv("WERKMEISTER_CONFIG_FILE", config);
  fs.writeFileSync(config, "github_ingest:\n  app_id: '4242'\n");
  fs.writeFileSync(
    secrets,
    "OTHER=keep\nGITHUB_INGEST_ACCESS_KEY_ID=AKIAOLD\nGITHUB_INGEST_SECRET_ACCESS_KEY=oldsek\n",
  );
  lines = [];
  for (const m of ["log", "error"] as const)
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => {
      lines.push(a.map(String).join(" "));
    });
  exit = vi.spyOn(process, "exit").mockImplementation(((code: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

const ARGS = { broker_url: "https://b.example/", client_id: "Iv1.x" };

it("stores the refresh token under the temp HOME, saves the flags, drops the old key pair", async () => {
  fakeFetch();
  await run(ARGS);
  expect(exit).not.toHaveBeenCalled();
  expect(secrets.startsWith(os.tmpdir())).toBe(true);
  expect(fs.readFileSync(secrets, "utf8")).toBe(
    `OTHER=keep\nGITHUB_INGEST_REFRESH_TOKEN=ghr_1\nGITHUB_INGEST_MACHINE_ID=${machine}\n`,
  );
  expect(fs.statSync(secrets).mode & 0o777).toBe(0o600);
  const yaml = fs.readFileSync(config, "utf8");
  expect(yaml).toContain("broker_url: https://b.example/");
  expect(yaml).toContain("client_id: Iv1.x");
  expect(yaml).toContain("app_id:");
  expect(lines.join("\n")).toContain("Open https://github.com/login/device and enter ABCD-1234");
  expect(lines.join("\n")).toContain("events arrive on werkmeister-ingest-583231");
  expect(lines.join("\n")).not.toContain("ghr_1");
});

it("a second sign-in replaces the machine id, so a copied ~/.werkmeister gets its own queue", async () => {
  fakeFetch();
  await run(ARGS);
  const copied = machine;
  await run(ARGS);
  expect(copied).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  expect(machine).not.toBe(copied);
  const text = fs.readFileSync(secrets, "utf8");
  expect(text).toContain(`GITHUB_INGEST_MACHINE_ID=${machine}\n`);
  expect(text).not.toContain(copied);
});

it("refused or failed at the broker: exit 1, nothing saved, so the daemon stays on the key pair", async () => {
  for (const status of [403, 502]) {
    fakeFetch(status);
    await expect(run(ARGS)).rejects.toThrow("exit 1");
    // The device flow did finish: the broker check is what stopped it.
    expect(requests).toContain("POST https://b.example/session");
    const text = fs.readFileSync(secrets, "utf8");
    expect(text).not.toContain("GITHUB_INGEST_REFRESH_TOKEN");
    expect(text).not.toContain("GITHUB_INGEST_MACHINE_ID");
    expect(text).toContain("GITHUB_INGEST_ACCESS_KEY_ID=AKIAOLD");
    expect(fs.readFileSync(config, "utf8")).not.toContain("broker_url");
  }
  expect(lines.join("\n")).toContain("octo can't read any repo this stack serves");
  expect(lines.join("\n")).toContain("broker check failed");
});

it("a config.yaml that doesn't parse: exit 1 and the file is left as it was", async () => {
  fakeFetch();
  fs.writeFileSync(config, "paths: [unclosed\n");
  await expect(run(ARGS)).rejects.toThrow("exit 1");
  expect(fs.readFileSync(config, "utf8")).toBe("paths: [unclosed\n");
  expect(requests).toEqual([]);
});

/** A generated registry in which each repo names the broker given for it. */
function registry(brokers: Record<string, string>) {
  const repos = Object.fromEntries(
    Object.entries(brokers).map(([repo, url]) => [
      repo,
      { github_ingest: { broker_url: url, client_id: "Iv1.registry" } },
    ]),
  );
  fs.writeFileSync(path.join(dir, "services.yaml"), JSON.stringify({ services: {}, repos }));
}

it("with no flags and none in config.yaml, the registry's broker is used and saved (SW-1454)", async () => {
  fakeFetch();
  registry({ app: "https://b.example/" });
  await run({});
  expect(requests).toContain("POST https://b.example/session");
  // Any cloned repo can name a broker, so the person sees which one before the code.
  const out = lines.join("\n");
  expect(out).toContain("broker b.example, from app");
  expect(out.indexOf("b.example")).toBeLessThan(out.indexOf("ABCD-1234"));
  const yaml = fs.readFileSync(config, "utf8");
  // The daemon reads only config.yaml.
  expect(yaml).toContain("broker_url: https://b.example/");
  expect(yaml).toContain("client_id: Iv1.registry");
  expect(yaml).toContain("app_id:");
});

it("flags, then config.yaml, win over the registry, which never fills in one missing half", async () => {
  registry({ app: "https://registry.example/" });
  fakeFetch();
  await run(ARGS);
  expect(requests).toContain("POST https://b.example/session");

  fs.writeFileSync(
    config,
    "github_ingest:\n  broker_url: https://b.example/\n  client_id: Iv1.x\n",
  );
  fakeFetch();
  await run({});
  expect(requests).toContain("POST https://b.example/session");

  for (const half of [{ broker_url: ARGS.broker_url }, { client_id: ARGS.client_id }]) {
    fs.writeFileSync(config, "version: 1\n");
    fakeFetch();
    await expect(run(half)).rejects.toThrow("exit 1");
    expect(requests).toEqual([]);
  }
});

it("two repos naming different brokers: exit 1 before any request, naming both", async () => {
  fakeFetch();
  registry({ app: "https://b.example/", other: "https://c.example/" });
  await expect(run({})).rejects.toThrow("exit 1");
  expect(lines.join("\n")).toContain("app and other name different brokers");
  expect(requests).toEqual([]);
});

it("no broker URL or client ID anywhere, or an http URL: exit 1 before any request", async () => {
  fakeFetch();
  await expect(run({})).rejects.toThrow("exit 1");
  expect(lines.join("\n")).toContain("--broker-url <url> --client-id <id>");
  await expect(run({ ...ARGS, broker_url: "http://b.example/" })).rejects.toThrow("exit 1");
  expect(requests).toEqual([]);
});
