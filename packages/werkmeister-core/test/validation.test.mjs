// `validate:` resolves like `test:` (service beats archetype), and the context
// file says how to validate every service in the workspace, not only the routed ones.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  candidateServiceNames,
  serviceNoTests,
  serviceTestCommand,
  serviceValidation,
  validationRows,
} from "../dist/archetypes.js";
import { loadServices } from "../dist/config.js";
import { buildSandboxContextMd } from "../dist/harness/claude/claude_md.js";
import { withSandboxHome } from "./fixtures.mjs";

const ARCHS = { tool: { validate: "run the tests", test: "npm test" } };

test("serviceValidation: own beats archetype, archetype is the default, none is null", () => {
  assert.equal(
    serviceValidation({ archetype: "tool", validate: "run the binary" }, ARCHS),
    "run the binary",
  );
  assert.equal(serviceValidation({ archetype: "tool" }, ARCHS), "run the tests");
  assert.equal(serviceValidation({ archetype: "tool" }, { tool: {} }), null);
  assert.equal(serviceValidation(null, ARCHS), null);
});

test("test: none means no tests, with its reason, and beats the archetype's command (SW-119)", () => {
  const archetypes = { web: { test: "npm test" } };
  assert.equal(serviceNoTests({ test: "none" }), "test: none");
  assert.equal(serviceNoTests({ test: "None: no test script" }), "no test script");
  assert.equal(serviceNoTests({ test: "npm test" }), null);
  assert.equal(serviceNoTests({ archetype: "web" }), null);
  assert.equal(
    serviceTestCommand("m", { archetype: "web", test: "none: no script" }, archetypes),
    null,
  );
  assert.equal(serviceTestCommand("m", { archetype: "web" }, archetypes), "npm test");
  assert.equal(serviceTestCommand("m", { test: "nonexistent-cmd" }, archetypes), "nonexistent-cmd");
});

test("candidateServiceNames: selected services win, repos are the fallback", () => {
  const repos = { r: { services: ["a", "b"] } };
  assert.deepEqual(candidateServiceNames(["r"], repos, ["c"]), ["c"]);
  assert.deepEqual(candidateServiceNames(["r"], repos, []), ["a", "b"]);
});

test("validationRows: validate text, URL fallback, unregistered fallback", () => {
  const svcs = {
    lib: { repo: "r", path: "p", archetype: "tool" },
    web: { repo: "r", path: "w" },
    bare: { repo: "r", path: "b" },
  };
  const rows = Object.fromEntries(
    validationRows(["lib", "web", "bare"], svcs, ARCHS, new Set(["web"])).map((r) => [
      r.service,
      r,
    ]),
  );
  assert.equal(rows.lib.validate, "run the tests");
  assert.equal(rows.lib.test, "npm test");
  assert.match(rows.web.validate, /URL health check/);
  assert.match(rows.bare.validate, /No validation guidance registered/);
});

const SERVICES = `services:
  core:
    type: library
    repo: demo
    path: packages/core
    port_offset: 1
    archetype: tool
  cli:
    type: cli
    repo: demo
    path: apps/cli
    port_offset: 2
    archetype: tool
    validate: run the built binary against a fixture workspace
  web:
    type: web
    repo: demo
    path: apps/web
    port_offset: 3
    archetype: tool
    feature_router: {}
  elsewhere:
    type: api
    repo: other
    path: apps/elsewhere
    port_offset: 4
    k8s_forward_port: 9052
    feature_router: {}
archetypes:
  tool:
    test: npm test
    validate: run the tests
`;

test("only non-URL services: how to validate, and none of the routing sections", async () => {
  await withSandboxHome(
    async () => {
      const out = buildSandboxContextMd("t", 1, 11100, 11119, [], loadServices(), "", null, [
        "core",
        "cli",
      ]);
      assert.match(out, /## How to validate/);
      assert.match(out, /\| `core` \| demo \| `packages\/core` \| `npm test` \| run the tests \|/);
      assert.match(
        out,
        /\| `cli` \| demo \| `apps\/cli` \| `npm test` \| run the built binary against a fixture workspace \|/,
      );
      for (const absent of [
        /curl/,
        /X-Feature/,
        /Proxy Routing/,
        /__sandbox/,
        /Caddy/,
        /Container Lifecycle/,
        /Slot & Port Range/,
        /elsewhere/,
        /Quick Health Checks/,
      ]) {
        assert.doesNotMatch(out, absent);
      }
    },
    { services: SERVICES },
  );
});

test("How to validate names --service for candidates that are not local (SW-342)", async () => {
  await withSandboxHome(
    async () => {
      const off = buildSandboxContextMd("t", 1, 11100, 11119, [], loadServices(), "", null, [
        "core",
        "cli",
      ]);
      assert.match(off, /`werkmeister feature up --service <name>`/);
      assert.match(off, /on-demand[^\n]*`cli`, `core`/);
      const on = buildSandboxContextMd("t", 1, 11100, 11119, ["core"], loadServices(), "", null, [
        "core",
      ]);
      assert.doesNotMatch(on, /--service/, "nothing on-demand, no hint");
    },
    { services: SERVICES },
  );
});

test("a URL-addressed candidate brings back health checks and routing, scoped to it", async () => {
  await withSandboxHome(
    async () => {
      const out = buildSandboxContextMd("t", 1, 11100, 11119, [], loadServices(), "", null, [
        "core",
        "web",
      ]);
      assert.match(out, /\| `web` \| demo \| `apps\/web` \| `npm test` \| run the tests \|/);
      assert.match(out, /## Quick Health Checks/);
      assert.match(out, /web\.local\.werkmeister\.io/);
      assert.doesNotMatch(
        out,
        /elsewhere\.local\.werkmeister\.io\/"/,
        "health checks skip hosts outside the candidates",
      );
      assert.match(out, /## Proxy Routing/);
      assert.doesNotMatch(out, /Container Lifecycle/, "nothing runs locally");
    },
    { services: SERVICES },
  );
});

test("a local non-URL service gets lifecycle but no direct curl", async () => {
  await withSandboxHome(
    async () => {
      const out = buildSandboxContextMd("t", 1, 11100, 11119, ["core"], loadServices());
      assert.match(out, /## Container Lifecycle/);
      assert.match(out, /docker ps/);
      assert.doesNotMatch(out, /curl/);
      assert.doesNotMatch(out, /Proxy Routing/);
    },
    { services: SERVICES },
  );
});

// SW-219: the implement stage runs this test command, so the gate's lint rides on it.
test("a repo with a gate lint: its test commands start with the lint; a repo without one never mentions lint", async () => {
  await withSandboxHome(
    async () => {
      const build = (repos) =>
        buildSandboxContextMd(
          "t",
          1,
          11100,
          11119,
          [],
          loadServices(),
          "",
          null,
          ["core", "elsewhere"],
          false,
          "/ws/.werkmeister/bin/with-temp-home",
          repos,
          undefined,
          "/ws",
        );
      const out = build({ demo: { lint: "npx biome ci ." } });
      assert.match(
        out,
        /\| `core` \| demo \| `packages\/core` \| `\/ws\/\.werkmeister\/bin\/with-temp-home --cwd \/ws\/demo sh -c 'npx biome ci \. && npm test'` \|/,
      );
      assert.match(out, /first runs the repo's lint, the same command the PR gate's lint row runs/);
      assert.doesNotMatch(
        out,
        /\| `elsewhere` \|[^\n]*biome/,
        "no test command, so no lint either",
      );

      for (const repos of [{}, { demo: {} }, undefined]) {
        assert.doesNotMatch(build(repos), /lint/i);
      }
    },
    { services: SERVICES },
  );
});

// SW-705: a docs-only workspace whose fix lands in core still needs core's test row; the gate runs it.
test("How to validate lists every service in the workspace's repos, not only its own", async () => {
  await withSandboxHome(
    async () => {
      // No repos.<repo>.services list: the rows come from each service's own `repo:`.
      const build = (svc) =>
        buildSandboxContextMd(
          "t",
          1,
          11100,
          11119,
          [svc],
          loadServices(),
          "",
          null,
          [svc],
          false,
          "",
          {},
        );
      const out = build("web");
      for (const svc of ["cli", "core", "web"])
        assert.match(out, new RegExp(`^\\| \`${svc}\` \\| demo \\|`, "m"));
      // The Services table lists k8s-forwarded `elsewhere` too; only the validation table has the repo column.
      assert.doesNotMatch(out, /^\| `elsewhere` \| other \|/m, "another repo's service stays out");
      assert.match(
        out,
        /also lists the other services in this workspace's repos: the PR gate tests/,
      );
      const alone = build("elsewhere");
      assert.doesNotMatch(alone, /^\| `core` \|/m);
      assert.doesNotMatch(alone, /also lists the other services/);
    },
    { services: SERVICES },
  );
});

// SW-688: the in-container test line is what a library's validate text runs, so it carries the lint too.
test("a running service's § Test commands line starts with its repo's lint; without one it is the bare test", async () => {
  await withSandboxHome(
    async () => {
      const build = (repos) =>
        buildSandboxContextMd(
          "t",
          1,
          11100,
          11119,
          ["core"],
          loadServices(),
          "",
          null,
          ["core"],
          false,
          "",
          repos,
        );
      const out = build({ demo: { lint: "npx biome ci ." } });
      assert.match(out, /^- `core`: `docker exec t-core sh -c 'npx biome ci \. && npm test'`$/m);
      assert.match(
        out,
        /A line starting with `<lint> &&` first runs the repo's lint, the PR gate's lint row/,
      );
      const bare = build({});
      assert.match(bare, /^- `core`: `docker exec t-core sh -c 'npm test'`$/m);
      assert.doesNotMatch(bare, /lint/i);
    },
    { services: SERVICES },
  );
});
