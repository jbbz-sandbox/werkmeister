// SW-1553: an unmapped root file (turbo.json) reaches every service, even one this machine can't start.

import assert from "node:assert/strict";
import { test } from "node:test";

import { clean, deps, failed, gate, icmWorkspace, REGISTRY } from "./gate-helpers.mjs";

const diff = (files) => [
  /git -C \S+ diff --name-only origin\/main\.\.\.HEAD/,
  { stdout: `${files.join("\n")}\n` },
];

/** A gate over *files* where service *ext*, outside the workspace, fails to start with *code*. */
async function run(
  files,
  { code = "MISSING_SECRETS", ext = "ext", lib = {}, more = {}, up = true } = {},
) {
  const ws = icmWorkspace();
  const app = REGISTRY.repos.app;
  const d = deps([diff(files)], {
    services: {
      ...REGISTRY.services,
      [ext]: { type: "extension", port_offset: 4, test: "npm t" },
      ...more,
    },
    repos: {
      app: {
        ...app,
        services: [...app.services, ext, ...Object.keys(more)],
        path_mappings: { ...app.path_mappings, "packages/ext": ext },
      },
    },
  });
  const start = d.startService;
  d.startService = async (w, feature, service, name) => {
    if (service !== ext) return start(w, feature, service, name);
    throw Object.assign(new Error("Missing required secret(s) in secrets.env: EXT_TOKEN\nhint"), {
      code,
    });
  };
  if (!up) {
    const inner = d.run;
    d.run = async (bin, args) =>
      bin === "docker" && args[0] === "ps" ? { stdout: "", stderr: "", code: 0 } : inner(bin, args);
  }
  // `lib` has no test command of its own; only *ext* is under test here.
  d.services.lib = { ...d.services.lib, test: "npm run lib", ...lib };
  try {
    return { g: await gate(ws, d), d };
  } finally {
    clean(ws);
  }
}
const detail = (g, name) => g.checks.find((c) => c.name === name)?.detail;

test("gate: a service only an unmapped file reaches, and that lacks its secret here, is skipped by name (SW-1553)", async () => {
  const { g, d } = await run(["turbo.json"]);
  assert.deepEqual(failed(g), []);
  assert.equal(
    detail(g, "test ext"),
    "skipped: no changed file and no secret here (Missing required secret(s) in secrets.env: EXT_TOKEN)",
  );
  assert.ok(!d.calls.some((c) => /^docker exec feat-ext /.test(c)));
  assert.ok(
    d.calls.some((c) => c.endsWith("npm test -w api")),
    "the other services still run",
  );
});

test("gate: a service with a changed file, or a start that failed for another reason, still fails (SW-1553)", async () => {
  const changed = await run(["turbo.json", "packages/ext/a.ts"]);
  assert.ok(failed(changed.g).includes("start ext"));
  const other = await run(["turbo.json"], { code: "COMPOSE_UP_FAILED" });
  assert.ok(failed(other.g).includes("start ext"));
});

test("gate: the release check's own start of that service is no failure either (SW-1553)", async () => {
  // Sorted first, so with nothing running the release check starts it before the test loop does.
  const { g } = await run(["turbo.json"], { ext: "a-ext", up: false });
  assert.deepEqual(failed(g), []);
  assert.match(detail(g, "test a-ext"), /^skipped: /);
});

test("gate: a service the skipped one covers never reads as tested (SW-1553)", async () => {
  // The workspace runs `lib`, so its tests can't go with ext's.
  const local = await run(["turbo.json"], { lib: { test_covered_by: "ext" } });
  assert.ok(failed(local.g).includes("start ext"));
  const more = { sdk: { type: "library", test: "npm run sdk", test_covered_by: "ext" } };
  const { g } = await run(["turbo.json"], { more });
  assert.equal(detail(g, "test sdk"), "covered by ext, which was skipped");
});
