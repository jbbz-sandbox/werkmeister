// SW-1476: --config's ingress domains reach the fixture's own config.yaml and hostnames, and nothing outside its root.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import YAML from "yaml";

import { fixturePreset, seedFixture } from "../dist/fixture_workspace.js";

const SERVICES = `services:
  lib: { repo: app, path: packages/lib, type: library, test: "true", host: "lib.{{ local_domain }}" }
repos:
  app: { services: [lib], path_mappings: { packages/lib: lib } }
`;

test("a seeded domain lands in the config.yaml under the temp HOME and in the registry's placeholders", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fixture-ingress-")));
  try {
    const ingress = { local_domain: "local.example.test", remote_domain: "dev.example.test" };
    const fx = seedFixture(root, fixturePreset({ config: { ingress }, services: SERVICES }));
    const file = path.join(root, "home/.werkmeister/config.yaml");
    assert.equal(fx.env.HOME, path.join(root, "home"));
    assert.equal(fx.env.WERKMEISTER_CONFIG_FILE || file, file);
    assert.deepEqual(YAML.parse(fs.readFileSync(file, "utf8")).ingress, ingress);
    assert.match(
      fs.readFileSync(path.join(root, "services.yaml"), "utf8"),
      /lib\.local\.example\.test/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("only the two domains pass, each a DNS domain", () => {
  const ok = (ingress) => fixturePreset({ config: { ingress } });
  ok({ local_domain: "a.test" });
  ok({ remote_domain: "a-b.example.test" });
  for (const ingress of [
    { certs_dir: "/etc" },
    { local_domain: "a.test", certs_dir: "/etc" },
    { local_domain: "https://a.test" },
    { local_domain: "a.test/x" },
    { local_domain: "a.test\nb.test" },
    { local_domain: "localhost" },
    { local_domain: "" },
    { local_domain: ["a.test"] },
    "a.test",
    ["a.test"],
    null,
    3,
  ])
    assert.throws(() => ok(ingress), /--config ingress: only/, JSON.stringify(ingress));
});
