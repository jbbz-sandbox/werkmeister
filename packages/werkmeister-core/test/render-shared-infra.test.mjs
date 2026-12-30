// SW-1314: `infra connect --dry-run` renders the shared containers and changes nothing, secrets masked.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { renderSharedInfra } from "../dist/compose_infra.js";
import { infraRoot, load } from "../dist/config.js";
import { ProcError } from "../dist/proc.js";
import { withReporter } from "../dist/reporter.js";
import { pinWerkmeisterRoot } from "./fixtures.mjs";

pinWerkmeisterRoot();

const DIGEST = `sha256:${"a".repeat(64)}`;
const VARS = [
  "WERKMEISTER_CONFIG_FILE",
  "WERKMEISTER_SERVICES_YAML",
  "WERKMEISTER_DOCKER_BIN",
  "WERKMEISTER_ROOT",
  "MONGO_USER",
  "MONGO_PASSWORD",
  "FAKE_API_TOKEN",
  "FAKE_DATABASE_URL",
  "FAKE_DATA_DIR",
  "COMPOSE_ENV_FILES",
];
const SAVED = Object.fromEntries(VARS.map((v) => [v, process.env[v]]));

let home, log, seen;

/** A docker that logs its argv, copies its secret-named env and `-f` files to *seen*, then runs *reply*. */
function fakeDocker(reply) {
  const bin = path.join(home, "docker");
  fs.writeFileSync(
    bin,
    `#!/bin/sh
echo "$*" >> "${log}"
env | grep -E '^(MONGO_|FAKE_|COMPOSE_|WERKMEISTER_STATE_DIR)' > "${seen}"
for a in "$@"; do case "$a" in *.override.yml) cat "$a" >> "${seen}" ;; esac; done
${reply}
`,
    { mode: 0o755 },
  );
  process.env.WERKMEISTER_DOCKER_BIN = bin;
}

/** What Compose v5.8 prints for the fields read, with the env values it was given. */
const REPLY = `cat <<EOF
{"services": {
  "k8s-forwards": {
    "container_name": "w9r-k8s-forwards",
    "environment": {"KUBECONFIG": "/tmp/kubeconfig", "MONGO_USER": "$MONGO_USER", "MONGO_PASSWORD": null,
      "URI": "mongodb://$MONGO_USER@db", "LITERAL_TOKEN": "fake-literal", "PLAIN": "x fake-ji\\$\\$ra-value y",
      "COST": "a\\$\\$b", "DATABASE_URL": "$FAKE_DATABASE_URL"},
    "volumes": [
      {"type": "bind", "source": "/mnt/$FAKE_DATABASE_URL/a\\$\\$b", "target": "/mnt"},
      {"type": "bind", "source": "/state/forwards", "target": "/tmp/forwards", "read_only": true},
      {"type": "volume", "source": "data", "target": "/data"},
      {"type": "tmpfs", "target": "/scratch"}
    ]
  },
  "jaeger": {"container_name": "w9r-jaeger", "profiles": ["jaeger"]}
}}
EOF`;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(tmpdir(), "render-infra-"));
  log = path.join(home, "docker.log");
  seen = path.join(home, "seen.txt");
  process.env.WERKMEISTER_CONFIG_FILE = path.join(home, "config.yaml");
  process.env.WERKMEISTER_SERVICES_YAML = path.join(home, "services.yaml");
  fs.writeFileSync(
    process.env.WERKMEISTER_CONFIG_FILE,
    `infra:\n  baseline:\n    api:\n      image: example.com/api@${DIGEST}\n      environment:\n        DSN: fake-baseline-value\n`,
  );
  fs.writeFileSync(
    process.env.WERKMEISTER_SERVICES_YAML,
    "services:\n  api:\n    internal_port: 3000\ninfrastructure:\n  redis:\n    k8s_forward_port: 9050\n    internal_port: 6379\n",
  );
  fs.writeFileSync(
    path.join(home, "secrets.env"),
    "MONGO_USER=fake-mongo-user\nJIRA_API_TOKEN=fake-ji$ra-value\n",
  );
  process.env.FAKE_API_TOKEN = "fake-shell-token";
  process.env.FAKE_DATABASE_URL = "postgres://u:fake-url-password@db";
  process.env.FAKE_DATA_DIR = "/fake-data-dir";
  process.env.COMPOSE_ENV_FILES = "/fake-env-files";
  delete process.env.MONGO_USER;
  delete process.env.MONGO_PASSWORD;
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
  for (const v of VARS) {
    if (SAVED[v] === undefined) delete process.env[v];
    else process.env[v] = SAVED[v];
  }
});

test("returns each container's environment, masked, and its mounts", () => {
  fakeDocker(REPLY);
  const [forwards, jaeger] = renderSharedInfra();
  assert.deepEqual(forwards, {
    service: "k8s-forwards",
    container: "w9r-k8s-forwards",
    profiles: [],
    environment: {
      KUBECONFIG: "/tmp/kubeconfig",
      MONGO_USER: "<redacted>",
      MONGO_PASSWORD: null,
      URI: "mongodb://<redacted>@db",
      LITERAL_TOKEN: "<redacted>",
      PLAIN: "<redacted>",
      COST: "a$b",
      DATABASE_URL: "<redacted>",
    },
    envFiles: [],
    mounts: [
      { source: "/mnt/<redacted>/a$b", target: "/mnt", readOnly: false },
      { source: "/state/forwards", target: "/tmp/forwards", readOnly: true },
      { source: "data", target: "/data", readOnly: false },
      { source: "tmpfs", target: "/scratch", readOnly: false },
    ],
  });
  assert.deepEqual(jaeger, {
    service: "jaeger",
    container: "w9r-jaeger",
    profiles: ["jaeger"],
    environment: {},
    envFiles: [],
    mounts: [],
  });
});

test("runs one docker command, a config of this checkout's file, and leaves no file behind", () => {
  fakeDocker(REPLY);
  renderSharedInfra();
  const calls = fs.readFileSync(log, "utf8").trim().split("\n");
  assert.equal(calls.length, 1, calls.join("\n"));
  const args = calls[0].split(" ");
  assert.equal(args[2], path.join(infraRoot(), "compose", "shared-infra.yml"));
  assert.deepEqual(args.slice(-7), [
    "--env-file",
    "/dev/null",
    "--profile",
    "*",
    "config",
    "--format",
    "json",
  ]);
  assert.equal(fs.existsSync(path.join(home, "infra")), false, "generated nothing in the home");
  assert.equal(fs.existsSync(path.dirname(args[4])), false, "removed its temp folder");
});

test("compose gets this build's overrides, and no secret or baseline value", () => {
  fakeDocker(REPLY);
  renderSharedInfra();
  const got = fs.readFileSync(seen, "utf8");
  assert.match(got, /- "9050:9050" {3}# redis/);
  assert.match(got, /DSN: <redacted>/);
  assert.match(got, /^MONGO_USER=<redacted>$/m);
  assert.match(got, /^FAKE_API_TOKEN=<redacted>$/m);
  assert.match(got, /^FAKE_DATABASE_URL=<redacted>$/m);
  // Still absolute, or compose takes a mount's source for a volume name.
  assert.match(got, /^FAKE_DATA_DIR=\/<redacted>$/m);
  assert.ok(got.includes(`WERKMEISTER_STATE_DIR=${path.join(home, "infra")}\n`));
  assert.doesNotMatch(got, /fake-|^COMPOSE_/m);
});

/** Point the render at a shared-infra.yml holding *text*. */
function composeFile(text) {
  const compose = path.join(home, "cli", "infra", "compose");
  fs.mkdirSync(compose, { recursive: true });
  fs.writeFileSync(path.join(compose, "shared-infra.yml"), text);
  process.env.WERKMEISTER_ROOT = path.join(home, "cli");
  fakeDocker(REPLY);
}

test("include: is refused before docker, since an included env_file would be read", () => {
  composeFile("include: [other.yml]\nservices: {}\n");
  assert.throws(() => renderSharedInfra(), /uses `include:`/);
  assert.equal(fs.existsSync(log), false);
});

test("a malformed file is refused without quoting it", () => {
  composeFile("services:\n  a:\n    environment:\n      - X=1\n   DSN: fake-literal-dsn\n");
  assert.throws(
    () => renderSharedInfra(),
    (e) => e.name === "YAMLParseError" && !/fake-/.test(e.message),
  );
  assert.equal(fs.existsSync(log), false);
});

for (const value of ['"postgres://u:fake-password@db', "*fake-password"])
  test(`a config.yaml that doesn't parse is reported without its text: ${value}`, async () => {
    const file = process.env.WERKMEISTER_CONFIG_FILE;
    fs.writeFileSync(
      file,
      `infra:\n  baseline:\n    api:\n      environment:\n        DSN: ${value}\n`,
    );
    fakeDocker(REPLY);
    assert.throws(
      () => renderSharedInfra(),
      (e) => e.message.includes(`${file} is not valid YAML`) && !/fake-/.test(e.message),
    );
    const warned = [];
    await withReporter({ emit: (e) => warned.push(e.msg), passthrough: false }, async () => load());
    assert.match(warned.join("\n"), /Could not parse/);
    assert.doesNotMatch(warned.join("\n"), /fake-/);
    assert.equal(fs.existsSync(log), false);
  });

test("a config.yaml value the parser only warns about is not printed either", () => {
  fs.writeFileSync(
    process.env.WERKMEISTER_CONFIG_FILE,
    `infra:\n  baseline:\n    api:\n      image: example.com/api@${DIGEST}\n      environment:\n        DSN: !fake-password\n`,
  );
  fakeDocker(REPLY);
  const render = `import { renderSharedInfra } from ${JSON.stringify(new URL("../dist/compose_infra.js", import.meta.url).href)}; renderSharedInfra();`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", render], {
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /fake-/);
});

test("every service's env_file is dropped before compose could read it, and its path returned", () => {
  composeFile(
    "services:\n  k8s-forwards:\n    env_file: ${STATE}/secrets.env\n  jaeger:\n    env_file:\n      - a.env\n      - path: b.env\n        required: false\n  inherits:\n    extends: { file: base.yml, service: b }\n",
  );
  const [forwards, jaeger] = renderSharedInfra();
  assert.deepEqual(forwards.envFiles, ["${STATE}/secrets.env"]);
  assert.deepEqual(jaeger.envFiles, ["a.env", "b.env"]);
  const got = fs.readFileSync(seen, "utf8");
  assert.match(
    got,
    /k8s-forwards:\n {4}env_file: !reset \[\]\n {2}jaeger:\n {4}env_file: !reset \[\]\n {2}inherits:\n {4}env_file: !reset \[\]/,
  );
});

test("a compose that fails throws, and its temp folder is removed", () => {
  fakeDocker("echo 'yaml: line 3: bad' >&2; exit 1");
  assert.throws(
    () => renderSharedInfra(),
    (e) => e instanceof ProcError && /line 3: bad/.test(e.stderr),
  );
  const args = fs.readFileSync(log, "utf8").split(" ");
  assert.equal(fs.existsSync(path.dirname(args[4])), false);
});
