// The fragment schema's `repo:` block (ship detection, docs/workspace-lifecycle.md),
// compiled with the same Ajv options as fragment_detect/validate.ts.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { parse } from "yaml";

import { mappingFor, mapTouched } from "../dist/gate_mapping.js";

const Ajv = createRequire(import.meta.url)("ajv");
const schema = JSON.parse(
  fs.readFileSync(
    new URL("../../../apps/cli/infra/schemas/services-fragment.schema.json", import.meta.url),
    "utf8",
  ),
);
const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);
const fragment = parse(
  fs.readFileSync(new URL("../../../.werkmeister/services.yaml", import.meta.url), "utf8"),
);
const { repo: _, ...withoutRepo } = fragment;

test("this repo's fragment, with and without its repo: block, is valid", () => {
  assert.ok(validate(fragment), JSON.stringify(validate.errors));
  assert.ok(validate(withoutRepo), JSON.stringify(validate.errors));
  assert.ok(validate({ ...withoutRepo, repo: { ship: "merge" } }));
});

test("repo: rejects ship: tag without release_tag, unknown keys and unknown ship values", () => {
  assert.equal(validate({ ...withoutRepo, repo: { ship: "tag" } }), false);
  assert.equal(validate({ ...withoutRepo, repo: { shipp: "tag" } }), false);
  assert.equal(validate({ ...withoutRepo, repo: { ship: "deploy" } }), false);
  assert.equal(validate({ ...withoutRepo, repo: { components: { gate: ["pr gate"] } } }), false);
});

test("repo: components take a description, or { description, paths } (SW-1209)", () => {
  const ok = (c) => validate({ ...withoutRepo, repo: { components: c } });
  const paths = { description: "adapters", paths: ["packages/x/src/harness"] };
  assert.ok(ok({ gate: "pr gate" }));
  assert.ok(ok({ harness: paths }));
  assert.ok(ok({ gate: "pr gate", harness: paths }));
  assert.equal(ok({ gate: { description: "x", paths: [] } }), false);
  assert.equal(ok({ gate: { description: "x" } }), false);
  assert.equal(ok({ gate: { paths: ["a"] } }), false);
  assert.equal(ok({ gate: { description: "x", paths: ["a"], owner: "y" } }), false);
  assert.ok(
    fragment.repo.components.harness.paths.includes("packages/werkmeister-core/src/harness"),
  );
});

test("repo: github_ingest needs an https broker_url and a client_id, and nothing else (SW-1454)", () => {
  const ok = (g) => validate({ ...withoutRepo, repo: { github_ingest: g } });
  const both = { broker_url: "https://b.example/", client_id: "Iv1.x" };
  assert.ok(ok(both), JSON.stringify(validate.errors));
  assert.ok(ok(fragment.repo.github_ingest), JSON.stringify(validate.errors));
  assert.equal(ok({ broker_url: both.broker_url }), false);
  assert.equal(ok({ client_id: both.client_id }), false);
  assert.equal(ok({ ...both, broker_url: "http://b.example/" }), false);
  assert.equal(ok({ ...both, region: "us-east-1" }), false);
  // Top level is refused: every older CLI fails its whole registry sync on an unknown key there.
  assert.equal(validate({ ...withoutRepo, github_ingest: both }), false);
});

test("repo: path_mappings takes a service or a non-empty list of them (SW-1087)", () => {
  const ok = (m) => validate({ ...withoutRepo, repo: { path_mappings: m } });
  assert.ok(ok({ plugins: "core" }));
  assert.ok(ok({ "packages/ui": ["web", "core"] }));
  assert.equal(ok({ "packages/ui": [] }), false);
  assert.equal(ok({ "packages/ui": [1] }), false);
  assert.deepEqual(fragment.repo.path_mappings["packages/werkmeister-ui"], [
    "werkmeister-dashboard",
    "werkmeister-vscode",
    "werkmeister-core",
  ]);
});

test("repo: lint runs core's docs:links like CI's test job (SW-312)", () => {
  assert.match(fragment.repo.lint, /pnpm --filter werkmeister-core run docs:links/);
});

test("the fast route names its install-and-build prerequisite (SW-227)", () => {
  assert.match(
    fragment.services["werkmeister-core"].validate,
    /Fast route for a core-only change, once the install and build above have run/,
  );
});

test("a rebase that changes pnpm-lock.yaml reinstalls in the container (SW-1180)", () => {
  assert.match(
    fragment.services["werkmeister-core"].validate,
    /After a rebase or pull that changes `pnpm-lock\.yaml` \(`git diff --name-only ORIG_HEAD HEAD -- pnpm-lock\.yaml` prints it\), rerun `pnpm install --frozen-lockfile` from the worktree root in the container before the build and tests/,
  );
});

test("the dashboard checks metrics numbers outside its container, which has no transcripts (SW-1141)", () => {
  assert.match(
    fragment.services["werkmeister-dashboard"].validate,
    /lead time, first turn and tokens .*host `metrics-trends` MCP tool.*seeded `workspace serve --dashboard`/,
  );
});

test("repo: lint takes a command string (SW-133)", () => {
  assert.match(
    fragment.repo.lint,
    /^pnpm run licenses && pnpm exec biome ci --diagnostic-level=error \. && .*pnpm run name:check$/,
  ); // SW-225, SW-252, SW-226
  assert.ok(validate({ ...withoutRepo, repo: { lint: "pnpm exec biome ci ." } }));
  assert.equal(validate({ ...withoutRepo, repo: { lint: 1 } }), false);
});

test("repo: format takes a command string; werkmeister's is biome on the touched files (SW-646)", () => {
  assert.equal(
    fragment.repo.format,
    "pnpm exec biome check --write --no-errors-on-unmatched {files} && pnpm run format:examples",
  ); // SW-1294; the flag lets a docs-only diff pass (biome ignores .md)
  assert.ok(validate({ ...withoutRepo, repo: { format: "uv run ruff format {files}" } }));
  assert.equal(validate({ ...withoutRepo, repo: { format: ["ruff"] } }), false);
});

test("cpus: accepted on services, setup services and extra_services; zero and junk rejected", () => {
  const api = {
    path: "apps/api",
    type: "api",
    internal_port: 3000,
    port_offset: 0,
    health_endpoint: "/health",
  };
  const svc = (cpus) => ({
    services: { api: { ...api, cpus } },
    setup_services: { install: { command: "yarn", cpus } },
  });
  for (const ok of [0.5, 2, "1.0", "0.25"])
    assert.ok(validate(svc(ok)), `${ok}: ${JSON.stringify(validate.errors)}`);
  for (const bad of [0, -1, "0", "0.0", "1G", "fast"])
    assert.equal(validate(svc(bad)), false, `${bad}`);
  const extra = {
    services: { api: { ...api, extra_services: { redis: { image: "redis", cpus: 0.5 } } } },
  };
  assert.ok(validate(extra), JSON.stringify(validate.errors));
});

test("extra_services: a postgres sidecar takes health_endpoint, environment and extra_volumes (SW-933)", () => {
  const api = {
    path: "apps/api",
    type: "api",
    internal_port: 3000,
    port_offset: 0,
    health_endpoint: "/health",
  };
  const db = {
    image: "postgres:16",
    internal_port: 5432,
    health_endpoint: "postgres",
    environment: { POSTGRES_PASSWORD: "pw" },
    extra_volumes: ["pgdata:/var/lib/postgresql/data"],
  };
  const doc = (sidecar) => ({ services: { api: { ...api, extra_services: { db: sidecar } } } });
  assert.ok(validate(doc(db)), JSON.stringify(validate.errors));
  assert.equal(validate(doc({ ...db, healthcheck: "x" })), false);
});

test("caches: a yarn and a cargo entry validate; malformed entries and service lists are rejected", () => {
  const caches = {
    "yarn-cache": {
      path: "/yarn-cache",
      env: { YARN_CACHE_FOLDER: "/yarn-cache" },
      detect: ["yarn.lock"],
      max_age: "30d",
    },
    cargo: {
      path: "/cargo-home",
      env: { CARGO_HOME: "/cargo-home" },
      detect: ["Cargo.lock"],
      prune: "cargo cache -a",
      image: "rust:1",
    },
    turbo: { path: "/turbo", host: "{{home}}/.sandbox/cache/turbo" },
  };
  assert.ok(validate({ ...withoutRepo, caches }), JSON.stringify(validate.errors));
  const [svc] = Object.keys(withoutRepo.services);
  const withCaches = (list) => ({
    ...withoutRepo,
    services: { ...withoutRepo.services, [svc]: { ...withoutRepo.services[svc], caches: list } },
  });
  assert.ok(validate(withCaches(["yarn-cache"])), JSON.stringify(validate.errors));
  assert.ok(validate(withCaches([])));
  assert.equal(validate(withCaches("yarn-cache")), false);
  for (const bad of [
    { path: "rel/path" },
    { env: {} },
    { path: "/c", volume: "v", host: "/h" },
    { path: "/c", max_age: "14d", prune: "x" },
    { path: "/c", max_age: "2w" },
    { path: "/c", volume: "^v" },
    { path: "/c", colour: "red" },
  ]) {
    assert.equal(validate({ ...withoutRepo, caches: { c: bad } }), false, JSON.stringify(bad));
  }
});

test("archetypes: the seven fields validate; an unknown key, role or malformed name is rejected (SW-1168)", () => {
  const withArchetype = (archetype, name = "subgraph") => ({
    ...withoutRepo,
    archetypes: { [name]: archetype },
  });
  const full = {
    standards: ["service"],
    mcp_servers: ["context7"],
    test: "npm test -w {service}",
    validate: "Query the field.",
    stages: { implement: "Compose first." },
    caches: ["turbo"],
    skills: ["vercel-react-best-practices"],
  };
  assert.ok(validate(withArchetype(full)), JSON.stringify(validate.errors));
  for (const bad of [
    { standard: ["service"] },
    { standards: "service" },
    { stages: { deploy: "Ship it." } },
  ])
    assert.equal(validate(withArchetype(bad)), false, JSON.stringify(bad));
  assert.equal(validate(withArchetype({}, "x/../../y")), false);
});

test("baseline_upstream must be host:port (SW-102)", () => {
  const frag = (u) => ({
    services: {
      demo: {
        path: ".",
        type: "api",
        internal_port: 80,
        port_offset: 0,
        health_endpoint: "/",
        baseline_upstream: u,
      },
    },
  });
  for (const ok of ["baseline-demo:80", "10.0.0.5:8080", "host.docker.internal:3000"]) {
    assert.ok(validate(frag(ok)), `${ok}: ${JSON.stringify(validate.errors)}`);
  }
  for (const bad of ["baseline-demo", "demo:", ":80", "demo:abc", 80]) {
    assert.equal(validate(frag(bad)), false, String(bad));
  }
});

test("test_covered_by names a service as a non-empty string (SW-574)", () => {
  const cli = {
    path: "apps/cli",
    type: "cli",
    internal_port: 80,
    port_offset: 0,
    health_endpoint: "/",
  };
  const withBy = (by) => ({ services: { cli: { ...cli, test_covered_by: by } } });
  assert.ok(validate(withBy("werkmeister-core")), JSON.stringify(validate.errors));
  for (const bad of ["", 1, ["werkmeister-core"]]) assert.equal(validate(withBy(bad)), false);
});

// SW-580: a change under plugins/ must reach a row that runs the plugin's typecheck and tests.
test("plugins/ maps to a service whose test runs the plugin package (SW-580)", () => {
  const owner = fragment.repo.path_mappings.plugins;
  assert.match(fragment.services[owner].test, /--filter=werkmeister-plugin\b/);
});

// SW-604, SW-683: tests that need lsof skip without it and node:22 lacks it, but a test row is pre-approved on the host too.
test("lsof comes from the install script, never a test row (SW-683)", () => {
  for (const [svc, def] of Object.entries(fragment.services))
    assert.doesNotMatch(def.test ?? "", /apt-get/, `${svc} test runs apt-get`);
  const startup = fs.readFileSync(
    new URL(
      "../../../apps/cli/infra/compose/scripts/werkmeister-install-startup.sh",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(startup, /ln -sf "\$TOOLS\/lsof\/usr\/bin\/lsof" "\$TOOLS\/bin\/lsof"/);
});

// SW-697: docs-site's node_modules live in the container volume, so its validate text gives the in-container form.
test("docs-site validate runs in the container and installs nothing on the host (SW-697)", () => {
  const v = fragment.services["docs-site"].validate;
  assert.match(
    v,
    /`docker exec -w \/app <feature>-docs-site pnpm turbo run test:coverage --continue --filter=docs-site`/,
  );
  assert.doesNotMatch(v, /pnpm install/);
});

// SW-684: the validate text's usage line is the script's own, so a new fixture flag shows up in both.
test("core validate lists with-fixture-workspace's usage as the script prints it (SW-684)", () => {
  const src = fs.readFileSync(new URL("../src/temp_home.ts", import.meta.url), "utf8");
  const usage = src.match(/# usage: (with-fixture-workspace .*)$/m)[1];
  assert.ok(fragment.services["werkmeister-core"].validate.includes(`Usage: \`${usage}\``));
});

// SW-723: the context appends repo.lint to each test line, so a lint step in a row ran twice.
test("no service's test row repeats a repo.lint step (SW-723)", () => {
  const steps = fragment.repo.lint.split(" && ");
  for (const [svc, def] of Object.entries(fragment.services))
    for (const step of steps) assert.ok(!def.test?.includes(step), `${svc} test repeats ${step}`);
});

// SW-679: a container → host daemon check needs the branch daemon on the host, whose worktree has no node_modules.
test("core validate names the host-daemon script and its never-3002 port (SW-679)", () => {
  const v = fragment.services["werkmeister-core"].validate;
  assert.match(v, /`node apps\/werkmeister-mcp\/scripts\/host-daemon\.mjs -- <command> \[args\]`/);
  assert.match(v, /free port \(never 3002\) with a temp HOME/);
  assert.ok(
    fs.existsSync(
      new URL("../../../apps/werkmeister-mcp/scripts/host-daemon.mjs", import.meta.url),
    ),
    "the script the text names exists",
  );
});

// SW-645: the host has no node_modules, so the exercise-rebuild step must be the container form.
test("core validate runs exercise-rebuild in the container (SW-645)", () => {
  assert.match(
    fragment.services["werkmeister-core"].validate,
    /docker exec -w \/app <container> \S+with-temp-home --no-wait node apps\/werkmeister-mcp\/scripts\/exercise-rebuild\.mjs \/app/,
  );
});

// SW-617: the dev server answers every path with one shell, so validate names the built page instead.
test("docs-site validate checks the built page, not the dev server (SW-617)", () => {
  assert.match(fragment.services["docs-site"].validate, /dist\/docs\/<page>\.html/);
});

// SW-555: the install container runs the worktree's script, and the core row names the host route to the branch's build.
test("werkmeister-install mounts the worktree's startup script; core's validate names internal branch-cli (SW-555)", () => {
  const install = fragment.setup_services["werkmeister-install"];
  assert.equal(install.startup_script, undefined);
  assert.ok(
    install.extra_volumes.includes(
      "${REPO}/apps/cli/infra/compose/scripts/werkmeister-install-startup.sh:/usr/local/bin/startup.sh",
    ),
  );
  assert.match(
    fragment.services["werkmeister-core"].validate,
    /internal branch-cli pr gate --tests/,
  );
});

// SW-644: docs-site is built from docs/, so a docs change must run its row, not skip it.
test("docs/ maps to docs-site and is not a no-service path (SW-644)", () => {
  assert.equal(fragment.repo.path_mappings.docs, "docs-site");
  assert.ok(!fragment.repo.no_service_paths.includes("docs"));
});

const ROOT = new URL("../../../", import.meta.url);
/** Code without its comments: a script only named in one is not tested there. */
const code = (file) => {
  const text = fs.readFileSync(file, "utf8");
  return /\.sh$/.test(file.pathname)
    ? text.replace(/^\s*#.*$/gm, "")
    : text.replace(/^\s*(\/\/|\/?\*).*$/gm, "");
};
const filesIn = (dir, pattern) =>
  fs
    .readdirSync(new URL(dir, ROOT))
    .filter((f) => pattern.test(f))
    .map((f) => new URL(dir + f, ROOT));

/** The scripts in scripts/ that core's tests load by path and no test in scripts/ loads. */
function coreOnlyScripts() {
  const scripts = fs
    .readdirSync(new URL("scripts/", ROOT))
    .filter((f) => /\.(sh|mjs|cjs)$/.test(f) && !/\.test\./.test(f));
  const core = [
    ...filesIn("packages/werkmeister-core/test/", /\.(mjs|sh)$/),
    new URL("packages/werkmeister-core/run-tests.sh", ROOT),
  ]
    .map(code)
    .join("\n");
  const own = filesIn("scripts/", /\.test\.mjs$/)
    .map(code)
    .join("\n");
  // `../scripts/x` as a module or URL path; not apps/cli/infra/compose/scripts/x, which has its own owner.
  const byCore = new Set([...core.matchAll(/\.\.\/scripts\/([\w.-]+)/g)].map((m) => m[1]));
  // `./x` in an import or URL, or "x" joined onto the folder.
  const byOwn = new Set([...own.matchAll(/["'`](?:\.\/)?([\w.-]+)["'`]/g)].map((m) => m[1]));
  return scripts.filter((s) => byCore.has(s) && !byOwn.has(s)).map((s) => `scripts/${s}`);
}

// SW-1761: scripts/ is a no-service path whose own tests run in the lint row, so a script that only core tests needs a mapping.
test("a script only core tests maps to core's row, so changing it runs that test (SW-1742, SW-1761)", () => {
  const found = coreOnlyScripts();
  // The check sees the three known ones, and not those with a test in scripts/ or named in a comment only.
  for (const s of ["blocking-stdout.cjs", "complete-files-reporter.mjs", "docs-demo-home.sh"])
    assert.ok(found.includes(`scripts/${s}`), s);
  for (const s of ["require-clean-home.sh", "coverage-run.mjs", "require-temp-home.sh"])
    assert.ok(!found.includes(`scripts/${s}`), s);
  const unmapped = found.filter((s) => !mappingFor(s, fragment.repo)?.includes("werkmeister-core"));
  assert.deepEqual(
    unmapped,
    [],
    "add each to path_mappings in .werkmeister/services.yaml as werkmeister-core",
  );
});

test("a change to only scripts/docs-demo-home.sh selects core's test row (SW-1761)", () => {
  const repo = { ...fragment.repo, services: Object.keys(fragment.services) };
  assert.deepEqual(mapTouched(["scripts/docs-demo-home.sh"], repo), ["werkmeister-core"]);
});

// SW-1083: in the container a host absolute path is not under /app, so the text says to pass it relative.
test("core validate says the fixture's file flags take a path relative to the worktree (SW-1083)", () => {
  assert.match(
    fragment.services["werkmeister-core"].validate,
    /Give every file flag a path relative to the worktree/,
  );
});

// SW-1403: dropping NODE_TEST_CONTEXT turns off the CLI's Docker and telepresence test checks too.
test("core validate says a probe pins the CLI's root and never drops NODE_TEST_CONTEXT (SW-1403)", () => {
  const text = fragment.services["werkmeister-core"].validate;
  assert.match(text, /A probe that spawns the built CLI .* pins the root in the child env/);
  assert.match(text, /Never drop `NODE_TEST_CONTEXT` instead/);
  assert.doesNotMatch(
    text,
    /drops `NODE_TEST_CONTEXT` from the child env|minus `NODE_TEST_CONTEXT`/,
  );
});

test("repo: standards and standards_remove take a list of names, empty included (SW-937)", () => {
  const ok = (repo) => validate({ ...withoutRepo, repo });
  assert.ok(ok({}));
  assert.ok(ok({ standards: [] }));
  assert.ok(ok({ standards: ["engineering"], standards_remove: ["comments"] }));
  for (const bad of ["engineering", null, [""]]) assert.equal(ok({ standards: bad }), false);
  assert.equal(ok({ standards_remove: [1] }), false);
  assert.equal(ok({ standard: [] }), false);
});
