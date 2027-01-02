// SW-1794: inside a workspace the Bash hook refuses a `docker run` or `docker create` that hands the new container
// the Docker socket. Driven through the PR guard's decide(), as the hook runs it, with a fake docker.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { decide } from "../dist/pr_guard.js";

const CORE = "session-handover-group-werkmeister-core";

// Answers `container inspect --format … -- <names>` by name, as docker does: one line each, exit 1 for an unknown one.
const FAKE_DOCKER = `#!/bin/sh
printf '%s\\n' "$*" >> "$(dirname "$0")/calls"
while [ "$1" != "--" ]; do shift; done
shift
for name in "$@"; do
  case "$name" in
    ${CORE}) echo '[{"Source":"/home/u/.kube","Destination":"/home/u/.kube"},{"Source":"/run/x/docker.sock","Destination":"/var/run/docker.sock"}]' ;;
    other-source) echo '[{"Source":"/run/host-services/proxy.sock","Destination":"/var/run/docker.sock"}]' ;;
    host-root) echo '[{"Source":"/","Destination":"/host"}]' ;;
    plain) echo '[{"Source":"/srv/data","Destination":"/data"},{"Source":"","Destination":"/tmp"}]' ;;
    none) echo '[]' ;;
    null) echo null ;;
    silent) ;;
    garbled) echo 'not json' ;;
    slow) trap '' TERM; exec sleep 30 ;;
    *) exit 1 ;;
  esac
done
`;

/** A workspace with a code worktree, and a fake docker that records its calls. */
function withWorkspace(fn) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "docker-guard-")));
  const ws = path.join(tmp, "ws");
  const app = path.join(ws, "code", "app");
  const docker = path.join(tmp, "docker");
  const before = process.env.WERKMEISTER_DOCKER_BIN;
  try {
    fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
    fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "feature: f\n");
    fs.mkdirSync(app, { recursive: true });
    fs.writeFileSync(docker, FAKE_DOCKER, { mode: 0o755 });
    process.env.WERKMEISTER_DOCKER_BIN = docker;
    const run = (command, cwd = app) => decide({ cwd, tool_name: "Bash", tool_input: { command } });
    const calls = () => {
      const log = path.join(tmp, "calls");
      return fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [];
    };
    fn({ tmp, app, run, calls });
  } finally {
    if (before === undefined) delete process.env.WERKMEISTER_DOCKER_BIN;
    else process.env.WERKMEISTER_DOCKER_BIN = before;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const refusesSocket = (run, cmd) =>
  assert.match(
    run(cmd) ?? "allowed",
    /is refused: .* gives the new container the Docker socket/,
    cmd,
  );
const refusesUnreadable = (run, cmd) =>
  assert.match(run(cmd) ?? "allowed", /is refused: the mounts of .* can't be read/, cmd);
const allows = (run, cmd) => assert.equal(run(cmd), null, cmd);

test("refuses --volumes-from a container that mounts the socket, :ro included", () =>
  withWorkspace(({ run, calls }) => {
    for (const verb of ["run", "create"]) {
      const reason = run(
        `docker ${verb} --rm --volumes-from ${CORE}:ro -w /app ubuntu:26.04 sh -c 'ls'`,
      );
      assert.equal(
        reason,
        `\`docker ${verb}\` is refused: \`--volumes-from ${CORE}:ro\` gives the new container the Docker socket, ` +
          "and with it control of every container and the host. Read-only doesn't prevent that. Mount only the " +
          "folders the command needs, such as the worktree, with `-v`.",
      );
    }
    assert.deepEqual(
      calls(),
      Array(2).fill(`container inspect --format {{json .Mounts}} -- ${CORE}`),
    );
    for (const cmd of [
      `docker run --volumes-from=${CORE} img`,
      `docker run --volumes-from plain --volumes-from ${CORE} img`,
      `C=${CORE}; docker run --volumes-from $C:ro img`,
      `C=${CORE}; docker run --volumes-from=$C img`,
      `docker run --disable-content-trust --volumes-from ${CORE} img`,
      "docker run --volumes-from other-source img",
      "docker run --volumes-from host-root img",
    ])
      refusesSocket(run, cmd);
    assert.match(
      run(`docker run --volumes-from plain --volumes-from ${CORE}:ro img`),
      new RegExp(`\`--volumes-from ${CORE}:ro\``),
    );
  }));

test("refuses -v of the socket", () =>
  withWorkspace(({ tmp, run, calls }) => {
    fs.symlinkSync("/var/run", path.join(tmp, "link"));
    fs.writeFileSync(path.join(tmp, "docker.sock"), "");
    fs.symlinkSync(path.join(tmp, "docker.sock"), path.join(tmp, "alias"));
    for (const cmd of [
      `docker run -v ${tmp}/alias:/x img`,
      `docker run -v ${fs.realpathSync("/var/run")}:/x img`,
      "docker run -v=/var/run:/x img",
      "S=/var/run/docker.sock; docker run --volume=$S:/x img",
      "docker run -v ${S:-/var/run/docker.sock}:/x img",
      "S=/var/run; docker run -v ${S:-/tmp}:/x img",
      "docker run -v ${A:-/var}/${B:-run}:/x img",
      "S=$D/docker.sock; docker run -v ${S:-/tmp}:/x img",
      "V=/var/run:/x; docker run --volume=$V img",
      "docker run -v ~/../../../../../../../..:/x img",
      "S=./docker.sock; cd $D && docker run --volume=$S:/x img",
      "cd /var && docker run -v ../var/run:/x img",
      "docker run -v /var/run/docker.sock:/var/run/docker.sock img",
      "docker create -v /var/run/docker.sock:/var/run/docker.sock img",
      "docker run -v /var/run/docker.sock:/var/run/docker.sock:ro img",
      "docker run --volume /var/run/docker.sock:/x img",
      "docker run --volume=/var/run/docker.sock:/x img",
      "docker run -v/var/run/docker.sock:/x img",
      "docker run -v=/var/run/docker.sock:/x img",
      "docker run -itv /var/run/docker.sock:/x img",
      "docker run -d=false -v /var/run/docker.sock:/x img",
      "docker run --rm --name a -e A=b -p 1:1 -v /var/run/docker.sock:/x img",
      "docker run -v /:/host img",
      "docker run -v /var/run:/x img",
      "docker run -v /var/run/:/x img",
      `docker run -v ${tmp}/link:/x img`,
      "docker run -v $XDG_RUNTIME_DIR/docker.sock:/x img",
      "S=/var/run/docker.sock; docker run -v $S:/x img",
      "docker run $OPTS -v /var/run/docker.sock:/x img",
    ])
      refusesSocket(run, cmd);
    assert.match(
      run("docker run -v /var/run/docker.sock:/x:ro img"),
      /`-v \/var\/run\/docker\.sock:\/x:ro`/,
    );
    allows(run, "docker run -v /var/run/docker.sock img");
    assert.deepEqual(calls(), []);
  }));

test("refuses --mount of the socket", () =>
  withWorkspace(({ run }) => {
    for (const cmd of [
      "docker run --mount type=bind,source=/var/run/docker.sock,target=/x img",
      "docker create --mount type=bind,source=/var/run/docker.sock,target=/x img",
      "docker run --mount=type=bind,src=/var/run/docker.sock,dst=/x,readonly img",
      "docker run --mount 'type=bind,\"Source=/var/run/docker.sock\",target=/x' img",
      "docker run --mount type=bind,src=/var/run,dst=/x img",
      "S=/var/run; docker run --mount type=bind,src=$S/docker.sock,dst=/x img",
      "S=/var/run; docker run --mount type=bind,src=$S,dst=/x img",
      "S=$D/docker.sock; docker run --mount type=bind,src=$S,dst=/x img",
      "docker run --mount type=bind,src=${S-/var/run},dst=/x img",
    ])
      refusesSocket(run, cmd);
  }));

test("refuses --use-api-socket", () =>
  withWorkspace(({ run }) => {
    refusesSocket(run, "docker run --use-api-socket img");
    refusesSocket(run, "docker create --use-api-socket=true img");
    for (const off of ["false", "False", "FALSE", "f", "F", "0"])
      allows(run, `docker run --use-api-socket=${off} img`);
    refusesSocket(run, "docker run --use-api-socket=0 --use-api-socket img");
  }));

test("reads through docker's own spelling and shell wrappers", () =>
  withWorkspace(({ run }) => {
    const mount = "-v /var/run/docker.sock:/x img";
    for (const cmd of [
      `docker container run ${mount}`,
      `docker container create ${mount}`,
      `docker --debug run ${mount}`,
      `docker --context other run ${mount}`,
      `docker -H unix:///x run ${mount}`,
      `/usr/bin/docker run ${mount}`,
      `sudo docker run ${mount}`,
      `env X=1 docker run ${mount}`,
      `sh -c 'docker run ${mount}'`,
      `cd src && docker run ${mount}`,
      "cd /var && docker run -v ./run:/x img",
    ])
      refusesSocket(run, cmd);
  }));

test("allows a run that mounts only the worktree", () =>
  withWorkspace(({ app, run }) => {
    for (const cmd of [
      `docker run --rm -v ${app}:/app -w /app ubuntu:26.04 sh -c 'ls'`,
      'docker run --rm -v "$PWD":/app img',
      "docker run -v .:/app img",
      `docker create --mount type=bind,source=${app},target=/app img`,
      "docker run -v cache:/cache img",
      "docker run --volumes-from plain img",
      "docker run --volumes-from none --volumes-from plain:ro img",
      "docker run --volumes-from null img",
      "docker run --rm img",
      "S=/srv; docker run -v ${S:-/var/run}:/x img",
      "S=$HOME/c; docker run -v ${S:-/var/run}:/x img",
      "cd /var && docker run -v run:/cache img",
      "cd /var && docker run --mount type=volume,src=run,dst=/cache img",
    ])
      allows(run, cmd);
  }));

test("reads no option after the image", () =>
  withWorkspace(({ run }) => {
    for (const cmd of [
      "docker run img tool -v /var/run/docker.sock:/x",
      "docker run --rm -it -e A img tool -v /var/run/docker.sock:/x",
      "docker run -- img -v /var/run/docker.sock:/x",
      "git commit -m 'docker run -v /var/run/docker.sock:/x img'",
    ])
      allows(run, cmd);
  }));

test("refuses --volumes-from when the mounts can't be read", () =>
  withWorkspace(({ tmp, run, calls }) => {
    assert.equal(
      run("docker run --volumes-from gone:ro img"),
      "`docker run` is refused: the mounts of `gone` can't be read, so it may give the new container the Docker " +
        "socket. Check the container's name and write it out in full, without other `docker` options before `run`, " +
        "or mount only the folders the command needs with `-v`.",
    );
    refusesUnreadable(run, "docker run --volumes-from plain --volumes-from gone img");
    refusesUnreadable(run, "docker run --volumes-from plain --volumes-from silent img");
    refusesUnreadable(run, "docker run --volumes-from garbled img");
    const looked = calls().length;
    refusesUnreadable(run, "docker run --volumes-from $NAME img");
    refusesUnreadable(run, "docker --context other run --volumes-from plain img");
    // Docker puts the name in an API path: this one would make it contact the host `example.invalid`.
    refusesUnreadable(run, "docker run --volumes-from ../distribution/example.invalid/a img");
    refusesUnreadable(run, "docker run --volumes-from a/../../distribution/example.invalid/a img");
    refusesUnreadable(run, "docker run --volumes-from .. img");
    refusesUnreadable(run, "docker run --volumes-from '' img");
    assert.equal(calls().length, looked, "no lookup");
    const start = performance.now();
    refusesUnreadable(run, "docker run --volumes-from slow img");
    assert.ok(performance.now() - start < 15_000, "the lookup is capped at 3 s");
    process.env.WERKMEISTER_DOCKER_BIN = path.join(tmp, "no-docker");
    refusesUnreadable(run, "docker run --volumes-from plain img");
  }));

test("does not block werkmeister's own self-hosting containers", () =>
  withWorkspace(({ run }) => {
    refusesSocket(run, `docker run --volumes-from ${CORE} img`);
    for (const cmd of [
      "werkmeister feature up",
      "docker compose up -d",
      `docker start ${CORE}`,
      `docker restart ${CORE}`,
      `docker exec -w /app ${CORE} pnpm test`,
      `docker inspect ${CORE}`,
    ])
      allows(run, cmd);
  }));

// It runs on every Bash call, and CI skips the cold-start timing test (hook_timing.test.ts).
test("the PR guard loads Node built-ins only", () => {
  const seen = new Set();
  const load = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, from] of fs
      .readFileSync(file, "utf8")
      .matchAll(/^(?:import|export) (?:.* from )?"(.+)";$/gm))
      if (from.startsWith(".")) load(path.resolve(path.dirname(file), from));
      else assert.match(from, /^node:/, `${path.basename(file)} imports ${from}`);
  };
  const dist = path.resolve(import.meta.dirname, "../dist");
  load(path.join(dist, "pr_guard.js"));
  assert.ok(seen.has(path.join(dist, "docker_guard.js")));
});

test("allows everything outside a workspace", () =>
  withWorkspace(({ tmp, run }) => {
    const cmd = `docker run --rm --volumes-from ${CORE}:ro ubuntu:26.04 ls`;
    refusesSocket(run, cmd);
    assert.equal(run(cmd, tmp), null);
  }));
