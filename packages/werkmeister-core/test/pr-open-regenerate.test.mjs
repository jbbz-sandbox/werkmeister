// SW-1279: `pr open` rebased onto a moved main and stopped on every generated file both sides changed, though
// regenerating mostly changed nothing. It now runs the registry's regenerate: itself and goes on to the tests.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { defaultDeps, gatePrs, openPrs } from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
// One line per file: sides that add different names merge to what the generator writes.
const LIST = "ls src > gen.txt";
// A count: both sides write the same new number, so the clean merge is stale.
const COUNT = "ls src | wc -l | tr -d ' ' > gen.txt";

const registry = (regenerate) =>
  `services:\n  lib: { type: cli, repo: app, path: packages/lib, test: "true", regenerate: ${JSON.stringify(regenerate)} }\n` +
  "repos:\n  app: { services: [lib], path_mappings: { packages/lib: lib }, no_service_paths: [src, sub, gen.txt, pnpm-lock.yaml, note.txt, .gitattributes] }\n";

/** The fixture's docker, plus the two calls the regenerate step makes: `inspect <container>` and `run … img`. */
function fakeDocker(fx) {
  const real = fx.env.WERKMEISTER_DOCKER_BIN;
  const bin = path.join(fx.root, "docker-regen");
  const inspect = JSON.stringify([
    { Config: { Image: "img" }, Mounts: [{ Type: "bind", Source: fx.repo, Destination: "/app" }] },
  ]);
  fs.writeFileSync(
    bin,
    [
      "#!/bin/sh",
      `if [ "$1 $#" = "inspect 2" ]; then printf '%s' '${inspect}'; exit 0; fi`,
      // The fixture's `ps` never lists a started container, so the gate would start and stop it twice.
      `case " $* " in " compose "*" up "*) echo demo-lib >> '${path.join(path.dirname(real), "running")}' ;; esac`,
      `case " $* " in "run "*|" run "*":/app "*) ;; *) exec '${real}' "$@" ;; esac`,
      `echo "run regenerate" >> '${fx.dockerLog}'`,
      // SW-1558: in the folder mounted at /app, a copy of the worktree.
      'while [ "$1" != img ]; do case "$1" in *:/app) app=${1%:/app} ;; esac; shift; done; shift',
      'cd "$app" && exec sh "$@"',
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  process.env.WERKMEISTER_DOCKER_BIN = bin;
}

/** main and the branch each add a file to src/ and write *generated*; the branch has a later commit that does not. */
function diverge(fx, { generator, generated = "gen.txt", twin = false }) {
  const branch = git(fx.repo, "rev-parse", "--abbrev-ref", "HEAD");
  const add = (file, msg) => {
    fs.mkdirSync(path.join(fx.repo, "src"), { recursive: true });
    fs.writeFileSync(path.join(fx.repo, "src", file), file);
    execFileSync("sh", ["-c", generator], { cwd: fx.repo });
    git(fx.repo, "add", "-A");
    git(fx.repo, "commit", "-qm", msg);
  };
  git(fx.repo, "switch", "-q", "--detach", "origin/main");
  fs.writeFileSync(
    path.join(fx.repo, ".gitattributes"),
    `${generated} linguist-generated${twin ? " merge=union" : ""}\n`,
  );
  // Unchanged lines between the two sides' additions, or git sees one conflict.
  for (const f of ["c1", "c2", "c3"]) add(f, `base ${f}`);
  git(fx.repo, "push", "-q", "origin", "HEAD:main");
  git(fx.repo, "rebase", "-q", "origin/main", branch);
  add("a", "SW-1 adds a");
  if (twin) add("b", "SW-1 adds a");
  fs.writeFileSync(path.join(fx.repo, "note.txt"), "later\n");
  git(fx.repo, "add", "-A");
  git(fx.repo, "commit", "-qm", "SW-2 adds a note");
  git(fx.repo, "switch", "-q", "--detach", "origin/main");
  add("z", "main moves");
  git(fx.repo, "push", "-q", "origin", "HEAD:main");
  git(fx.repo, "switch", "-q", branch);
}

/** *fn* (openPrs or gatePrs) on a gate fixture whose branch and main both changed the generated file. */
function run(fn, { regenerate, containers = [], deps = () => ({}), ...sides }) {
  return withFixtureWorkspace(
    async (fx) => {
      diverge(fx, { generator: regenerate, ...sides });
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      fs.writeFileSync(
        path.join(fx.root, "bin", "running"),
        containers.map((c) => `${c}\n`).join(""),
      );
      fs.rmSync(fx.dockerLog, { force: true });
      fakeDocker(fx);
      const before = git(fx.repo, "rev-parse", "HEAD");
      const r = await fn(fx.workspace, undefined, {
        ...defaultDeps(),
        sleep: async () => {},
        ...deps(fx),
      });
      const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "");
      return {
        ok: r.ok,
        retry: r.retry,
        before,
        head: git(fx.repo, "rev-parse", "HEAD"),
        out: r.lines.join("\n"),
        docker: read(fx.dockerLog),
        opened: /^pr create/m.test(read(fx.ghLog)),
        status: git(fx.repo, "status", "--porcelain"),
        // Newest first: subject and gen.txt of each commit the branch adds to main.
        commits: git(fx.repo, "log", "--format=%H %s", "origin/main..HEAD")
          .split("\n")
          .map((l) => [l.slice(41), git(fx.repo, "show", `${l.slice(0, 40)}:gen.txt`)]),
      };
    },
    { gate: true, services: registry(sides.registryCommand ?? regenerate) },
  );
}

test("pr open regenerates a generated file both sides changed and, with no diff, opens the PR in one run", async () => {
  const r = await run(openPrs, { regenerate: LIST });
  assert.equal(r.ok, true, r.out);
  assert.equal(r.opened, true, r.out);
  assert.match(
    r.out,
    /✓ base: rebased onto origin\/main .*both sides changed generated gen\.txt: ran lib's regenerate:, no diff; the rows below/,
  );
  assert.equal(r.commits[0][1], "a\nc1\nc2\nc3\nz");
  const at = (re) => r.docker.split("\n").findIndex((l) => re.test(l));
  assert.ok(at(/^compose .* up /) >= 0 && at(/^compose .* up /) < at(/^run regenerate/), r.docker);
  assert.ok(at(/^run regenerate/) < at(/^exec demo-lib/), "the test row ran after it");
  assert.equal(r.docker.match(/^stop demo-lib$/gm)?.length, 1, "one stop, at the gate's end");
  assert.ok(at(/^exec demo-lib/) < at(/^stop demo-lib/), r.docker);
});

test("a container that was already up is left running", async () => {
  const r = await run(openPrs, { regenerate: LIST, containers: ["demo-lib"] });
  assert.equal(r.opened, true, r.out);
  assert.doesNotMatch(r.docker, /^stop /m);
});

test("a stale file is amended into the commit that last touched it, and the PR opens", async () => {
  const r = await run(openPrs, { regenerate: COUNT });
  assert.equal(r.opened, true, r.out);
  assert.match(r.out, /amended gen\.txt into the commit that last touched each/);
  assert.deepEqual(r.commits.map(([subject, gen]) => [subject, gen]).slice(0, 2), [
    ["SW-2 adds a note", "5"],
    ["SW-1 adds a", "5"],
  ]);
  assert.doesNotMatch(r.commits.map(([s]) => s).join("\n"), /fixup!/);
});

test("a regenerate: that writes a submodule's .git runs none of its config on the host (SW-1679)", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "planted-"));
  const planted = path.join(tmp, "sub");
  const marker = path.join(tmp, "ran");
  try {
    git(tmp, "init", "-q", planted);
    git(
      planted,
      // Newer git's background maintenance adds and removes a file in .git while it is copied (SW-1770).
      ...["-c", "maintenance.auto=false", "-c", "user.name=s", "-c", "user.email=s@s"],
      ...["commit", "-q", "--allow-empty", "-m", "s"],
    );
    const r = await run(openPrs, {
      regenerate: COUNT,
      registryCommand: `${COUNT}; rm -rf sub; cp -R '${planted}' sub`,
      deps: (fx) => {
        const sub = path.join(fx.repo, "sub");
        fs.cpSync(planted, sub, { recursive: true });
        git(fx.repo, "-c", "advice.addEmbeddedRepo=false", "add", "sub");
        git(fx.repo, "commit", "-qm", "SW-3 sub");
        fs.rmSync(path.join(sub, ".git"), { recursive: true });
        const script = path.join(tmp, "planted.sh");
        fs.writeFileSync(script, `#!/bin/sh\necho ran >> '${marker}'\nexit 1\n`, { mode: 0o755 });
        git(planted, "config", "core.fsmonitor", script);
        return {};
      },
    });
    assert.match(r.out, /amended gen\.txt into the commit that last touched each/);
    assert.ok(!fs.existsSync(marker), "the planted command ran");
    git(planted, "status", "--porcelain");
    assert.ok(fs.existsSync(marker), "control: git in the planted repo runs it");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a regenerate: that fails stops as before, with the reason, and leaves the rebased branch clean", async () => {
  const r = await run(openPrs, {
    regenerate: LIST,
    registryCommand: "echo junk > gen.txt; echo no build >&2; exit 3",
  });
  assert.equal(r.ok, false);
  assert.equal(r.opened, false);
  assert.match(
    r.out,
    /✗ base: .*both sides changed generated gen\.txt: regenerate it with the repo's generator.*could not regenerate it: lib's regenerate: exited 3\s+no build/,
  );
  assert.match(r.out, /✗ tests: not run/);
  assert.equal(r.status, "");
  assert.equal(r.commits[0][1], "a\nc1\nc2\nc3\nz");
});

test("a regenerate: that changes a file no commit of the branch touches stops and puts it back", async () => {
  const r = await run(openPrs, {
    regenerate: LIST,
    registryCommand: `${LIST}; echo x >> .gitattributes`,
  });
  assert.equal(r.opened, false);
  assert.match(r.out, /also changed \.gitattributes, which no commit of this branch touches/);
  assert.equal(r.status, "");
});

test("a lockfile both sides changed still stops, and nothing starts", async () => {
  const r = await run(openPrs, {
    regenerate: `${LIST}; cp gen.txt pnpm-lock.yaml`,
    generated: "pnpm-lock.yaml",
  });
  assert.equal(r.opened, false);
  assert.match(r.out, /✗ base: .*both sides changed generated pnpm-lock\.yaml: regenerate it/);
  assert.doesNotMatch(r.docker, /^(compose .* up |run |exec )/m);
});

test("pr gate passes the base row, says pr open regenerates the file, and moves nothing", async () => {
  const r = await run(gatePrs, { regenerate: LIST });
  assert.equal(r.ok, true, r.out);
  assert.match(
    r.out,
    /✓ base: .*`werkmeister pr open` rebases it, regenerates gen\.txt and reruns/,
  );
  assert.doesNotMatch(r.docker, /^run regenerate/m);
});

test("two commits with one subject: a mangled amend is caught and undone", async () => {
  const r = await run(openPrs, { regenerate: COUNT, twin: true });
  assert.equal(r.opened, false, r.out);
  assert.match(r.out, /could not regenerate it: amending gen\.txt changed the result/);
  assert.equal(r.status, "");
  assert.doesNotMatch(r.commits.map(([s]) => s).join("\n"), /fixup!/);
});

test("a start with no capacity undoes the rebase and asks for a retry, so the rerun regenerates", async () => {
  const r = await run(openPrs, {
    regenerate: LIST,
    deps: () => ({
      startService: async () => {
        throw Object.assign(new Error("no room"), { code: "NO_CAPACITY" });
      },
    }),
  });
  assert.equal(r.retry, true, r.out);
  assert.match(r.out, /- start lib: no room/);
  assert.equal(r.head, r.before, "the branch is as it was before the rebase");
  assert.doesNotMatch(r.docker, /^run regenerate/m);
});

test("low memory stops before the rebase", async () => {
  const r = await run(openPrs, {
    regenerate: LIST,
    deps: () => ({ hostMemory: () => ({ free: 1, total: 100 }) }),
  });
  assert.equal(r.retry, true, r.out);
  assert.match(r.out, /- memory: low memory/);
  assert.equal(r.head, r.before);
});

test("an edit made while the container starts is neither amended nor lost", async () => {
  const r = await run(openPrs, {
    regenerate: LIST,
    deps: (fx) => ({
      startService: async () => fs.writeFileSync(path.join(fx.repo, "gen.txt"), "mine\n"),
    }),
  });
  assert.equal(r.opened, false);
  assert.match(r.out, /the worktree changed while the container started/);
  assert.equal(r.status, "M gen.txt");
  assert.doesNotMatch(r.docker, /^run regenerate/m);
});
