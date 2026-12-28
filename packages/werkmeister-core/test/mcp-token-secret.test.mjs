// SW-1620: a service's `secrets: [WERKMEISTER_MCP_TOKEN]` is met by the machine's own mcp-token file.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { sandboxHome } from "../dist/config.js";
import { up } from "../dist/lifecycle.js";
import { scrub } from "../dist/logger.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const TOKEN = "f1xture-machine-token-0123456789";
const services = (extra = "") => `services:
  lib: { repo: app, path: packages/lib, type: library, test: "true" }
  ext: { repo: app, path: packages/ext, type: library, test: "true", port_offset: 1, secrets: [WERKMEISTER_MCP_TOKEN${extra}] }
repos:
  app: { services: [lib, ext], path_mappings: { packages/lib: lib, packages/ext: ext } }
`;

/** `feature up` of lib and ext; *token*, *secrets* and *yml* seed mcp-token, secrets.env and workspace.yml's end. */
function runUp({ token, secrets, yml, extra }) {
  return withFixtureWorkspace(
    async (fx) => {
      const home = sandboxHome();
      assert.ok(home.startsWith(fx.root + path.sep), `${home} is not under the fixture`);
      const ymlFile = path.join(fx.workspace, ".werkmeister", "workspace.yml");
      if (yml) fs.appendFileSync(ymlFile, yml);
      const reporter = collectingReporter();
      const printed = [];
      const real = [process.stdout.write, process.stderr.write];
      const tee =
        (write, stream) =>
        (chunk, ...rest) => {
          printed.push(String(chunk));
          return write.call(stream, chunk, ...rest);
        };
      let error;
      await withReporter(reporter, async () => {
        await initWorkspace({ services: "lib,ext" }, fx.workspace, { build: false });
        if (token !== undefined) fs.writeFileSync(path.join(home, "mcp-token"), `${token}\n`);
        if (secrets) fs.writeFileSync(path.join(home, "secrets.env"), secrets);
        process.stdout.write = tee(real[0], process.stdout);
        process.stderr.write = tee(real[1], process.stderr);
        try {
          await up("demo", fx.workspace);
        } catch (e) {
          error = e;
        } finally {
          [process.stdout.write, process.stderr.write] = real;
        }
      });
      const env = (svc) => {
        const file = path.join(fx.workspace, `.env.${svc}`);
        assert.ok(file.startsWith(fx.root + path.sep), `${file} is not under the fixture`);
        return fs.readFileSync(file, "utf8");
      };
      return {
        error,
        home,
        out: `${reporter.text()}${printed.join("")}${error?.message ?? ""}`,
        lib: env("lib"),
        ext: env("ext"),
        shared: fs.readFileSync(path.join(fx.workspace, ".env"), "utf8"),
        scrubbed: scrub(`token is ${TOKEN}`),
      };
    },
    { services: services(extra) },
  );
}

test("feature up starts with only mcp-token, and gives it to the one service that asks", async () => {
  const r = await runUp({ token: TOKEN });
  assert.equal(r.error, undefined, r.error?.message);
  const copied = await runUp({ secrets: `WERKMEISTER_MCP_TOKEN=${TOKEN}\n` });
  assert.match(r.ext, new RegExp(`^WERKMEISTER_MCP_TOKEN=${TOKEN}$`, "m"));
  assert.equal(r.ext, copied.ext, "the same file a hand copy gives");
  assert.ok(!r.lib.includes(TOKEN) && !r.shared.includes(TOKEN), "no other env file holds it");
  assert.ok(!r.out.includes(TOKEN), "never printed");
  assert.equal(r.scrubbed, "token is [redacted]", "scrubbed from logs, as a secrets.env value is");
});

test("secrets.env and env_vars still win over mcp-token, and an empty value doesn't", async () => {
  const secret = await runUp({ token: TOKEN, secrets: "WERKMEISTER_MCP_TOKEN=mine\n" });
  assert.match(secret.ext, /^WERKMEISTER_MCP_TOKEN=mine$/m);
  const pinned = await runUp({
    token: TOKEN,
    yml: "env_vars: { WERKMEISTER_MCP_TOKEN: pinned }\n",
  });
  assert.match(pinned.ext, /^WERKMEISTER_MCP_TOKEN=pinned$/m);
  const empty = await runUp({ token: TOKEN, secrets: "WERKMEISTER_MCP_TOKEN=\n" });
  assert.match(empty.ext, new RegExp(`^WERKMEISTER_MCP_TOKEN=${TOKEN}$`, "m"));
});

for (const token of [undefined, ""])
  test(`with ${token === "" ? "an empty" : "no"} mcp-token, the refusal names the command that makes it`, async () => {
    const { error, home } = await runUp({ token });
    assert.equal(error?.code, "MISSING_SECRETS");
    assert.match(error.message, /^Missing required secret\(s\) in .*: EXT__WERKMEISTER_MCP_TOKEN/);
    assert.ok(
      error.message.includes(
        `Run \`werkmeister infra connect\`: it starts the werkmeister daemon, which writes the token to ${path.join(home, "mcp-token")}`,
      ),
      error.message,
    );
    assert.doesNotMatch(error.message, /machine setup/);
  });

test("another missing secret keeps its own advice, and the token isn't printed", async () => {
  const both = await runUp({ extra: ", OTHER_KEY" });
  assert.match(both.error.message, /werkmeister infra connect/);
  assert.match(both.error.message, /machine setup/);
  const other = await runUp({ token: TOKEN, extra: ", OTHER_KEY" });
  assert.equal(other.error?.code, "MISSING_SECRETS");
  assert.match(other.error.message, /EXT__OTHER_KEY \/ OTHER_KEY/);
  assert.doesNotMatch(other.error.message, /MCP_TOKEN|infra connect/);
  assert.ok(!other.out.includes(TOKEN), "never printed");
});
