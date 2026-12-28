/**
 * SW-1643: a routed host serves the certificate `machine setup` made, when that covers it.
 * Certificates come from the real bin/generate-certs.sh, into the test's own temp home.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stateInfraRoot } from "werkmeister-core/config";
import { loadFeatureRouters } from "werkmeister-core/feature_routing";
import { generateCaddyfile } from "werkmeister-core/generate";
import { execAsync } from "./helpers/exec_async.js";
import { type SandboxHome, useSandboxHome } from "./helpers/sandbox_home.js";

// sandboxLock writes under the real os.homedir(), not the redirected config.
vi.mock("werkmeister-core/locks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("werkmeister-core/locks")>()),
  sandboxLock: async (_name: string, fn: () => unknown) => fn(),
}));

const cliRoot = path.resolve(__dirname, "../../..");
const MOUNTED = "tls /etc/caddy/certs/localhost.crt /etc/caddy/certs/localhost.key";

let home: SandboxHome;
let certs: string;

beforeEach(() => {
  process.env.WERKMEISTER_ROOT = cliRoot;
  home = useSandboxHome();
  certs = path.join(home.dir, "certs");
  home.writeConfig({ version: 1, ingress: { certs_dir: certs } });
  for (const p of [home.dir, stateInfraRoot()])
    expect(p.startsWith(os.tmpdir() + path.sep), `${p} is not a temp path`).toBe(true);
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  home.cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function makeCert(...hosts: string[]) {
  const r = await execAsync(
    "bash",
    [
      path.join(cliRoot, "bin/generate-certs.sh"),
      ...["--certs-dir", certs, "--no-trust", "--no-hosts", "--force"],
      ...hosts.flatMap((h) => ["--domain", h]),
    ],
    { env: { ...process.env, WERKMEISTER_INGRESS_HOSTS: "" } },
  );
  expect(r.status, r.stderr).toBe(0);
}

/** Each site's `tls` line, by hostname. */
async function tlsLines(): Promise<Record<string, string>> {
  const file = await generateCaddyfile({ f: { slot: 1, services: ["frontend"] } });
  expect(file.startsWith(home.dir + path.sep), `${file} is not under the temp home`).toBe(true);
  const text = fs.readFileSync(file, "utf8");
  return Object.fromEntries(
    [...text.matchAll(/^(\S+) \{\n\s+(tls .*)$/gm)].map((m) => [m[1], m[2]]),
  );
}

// Each case runs openssl RSA keygen (#178).
describe.each(["template", "built-in"])("tls in the %s Caddyfile", { timeout: 60_000 }, (kind) => {
  let local: string;
  let remote: string;
  beforeEach(() => {
    const rc = loadFeatureRouters()["frontend"];
    local = rc?.hostname as string;
    remote = rc?.remoteHostname as string;
    expect(local && remote).toBeTruthy();
    if (kind === "built-in")
      process.env.WERKMEISTER_ROOT = fs.mkdtempSync(path.join(home.dir, "no-templates-"));
  });

  it("uses the mounted certificate for each host it covers, else Caddy's own", async () => {
    await makeCert(local);
    const tls = await tlsLines();
    expect(tls[local]).toBe(MOUNTED);
    expect(tls[remote]).toBe("tls internal");
  });

  it("covers a host through a wildcard, as generate-certs.sh --check does", async () => {
    await makeCert(`other.${local.split(".").slice(1).join(".")}`);
    expect((await tlsLines())[local]).toBe(MOUNTED);
  });

  it("falls back to Caddy's own certificate with none on disk", async () => {
    expect((await tlsLines())[local]).toBe("tls internal");
  });

  // Caddy refuses the whole config over one pair it can't load, so every route would go down.
  it("falls back when the key is missing, another certificate's, or the certificate is broken", async () => {
    await makeCert(local);
    const [crt, key] = ["localhost.crt", "localhost.key"].map((f) => path.join(certs, f));
    const first = fs.readFileSync(key);
    fs.rmSync(key);
    expect((await tlsLines())[local]).toBe("tls internal");
    await makeCert(local);
    fs.writeFileSync(key, first);
    expect((await tlsLines())[local]).toBe("tls internal");
    fs.writeFileSync(crt, "not a certificate\n");
    expect((await tlsLines())[local]).toBe("tls internal");
  });

  it("falls back once the certificate has expired", async () => {
    await makeCert(local);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 366 * 24 * 3600 * 1000 });
    expect((await tlsLines())[local]).toBe("tls internal");
  });
});
