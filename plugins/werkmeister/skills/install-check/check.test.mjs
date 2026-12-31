// check.sh --fix against a stand-in checkout, with pnpm/corepack/npm faked on PATH (SW-319).
// Run: node --test plugins/werkmeister/skills/install-check/check.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, test } from "node:test";

const CHECK = path.join(import.meta.dirname, "check.sh");
let t, repo, home, bin, log;

function write(p, body, mode) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
  if (mode) fs.chmodSync(p, mode);
}

/** A fake that records its argv; `fail` makes it exit 1. */
function fake(name, fail = false) {
  write(
    path.join(bin, name),
    `#!/bin/sh\necho "${name} $*" >>"${log}"\nexit ${fail ? 1 : 0}\n`,
    0o755,
  );
}

/**
 * A stand-in checkout at `at`, with the binaries on PATH, env.sh and the plugin dir pointing at it.
 * Its bundle is stale, as after a main pull (core and CLI source newer than it), unless `fresh`.
 */
function checkout(at, { fresh = false } = {}) {
  const cli = path.join(at, "apps/cli");
  for (const b of ["werkmeister", "w9r"]) {
    write(path.join(cli, b), "#!/bin/sh\n", 0o755);
    fs.rmSync(path.join(bin, b), { force: true });
    fs.symlinkSync(path.join(cli, b), path.join(bin, b));
  }
  write(path.join(cli, "dist/main.js"), "");
  write(path.join(at, "packages/werkmeister-core/src/a.ts"), "");
  write(path.join(cli, "src/main.ts"), "");
  const old = new Date(Date.now() - 60_000);
  const aged = fresh
    ? [path.join(cli, "src/main.ts"), path.join(at, "packages/werkmeister-core/src/a.ts")]
    : [path.join(cli, "dist/main.js")];
  for (const f of aged) fs.utimesSync(f, old, old);
  write(
    path.join(at, "plugins/werkmeister/.mcp.json"),
    JSON.stringify({ mcpServers: { werkmeister: { command: "werkmeister" } } }),
  );
  write(path.join(home, ".werkmeister/env.sh"), `export WERKMEISTER_ROOT=${cli}\n`);
  write(
    path.join(home, ".claude/settings.json"),
    JSON.stringify({ env: { CLAUDE_CODE_PLUGIN_DIRS: path.join(at, "plugins/werkmeister") } }),
  );
  return cli;
}

beforeEach(() => {
  t = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "install-check-")));
  repo = path.join(t, "repo");
  home = path.join(t, "home");
  bin = path.join(t, "bin");
  log = path.join(t, "calls.log");
  fs.mkdirSync(bin);
  checkout(repo);
  fake("npm", true); // never reached: the binaries resolve into the repo
});
afterEach(() => {
  cwd = undefined;
  configFile = undefined;
  noRepo = false;
  fs.rmSync(t, { recursive: true, force: true });
});

let cwd; // SW-1228: `--pull` refuses inside a workspace, so the default cwd is a temp dir, not this checkout
let configFile;
let noRepo = false; // SW-1316: check.sh then finds the checkout from config.yaml, or ~/repos/werkmeister
/** The inherited PATH with any real `code` left out, so no test can install into a real VS Code. */
function pathWithoutCode() {
  return process.env.PATH.split(":").map((dir, i) => {
    if (!fs.existsSync(path.join(dir, "code"))) return dir;
    const mirror = path.join(t, `path-${i}`);
    fs.rmSync(mirror, { recursive: true, force: true });
    fs.mkdirSync(mirror);
    for (const f of fs.readdirSync(dir))
      if (f !== "code") fs.symlinkSync(path.join(dir, f), path.join(mirror, f));
    return mirror;
  });
}

function run(...args) {
  const env = { ...process.env, HOME: home, WERKMEISTER_REPO: repo };
  if (noRepo) delete env.WERKMEISTER_REPO;
  env.PATH = [bin, ...pathWithoutCode()].join(":");
  delete env.CLAUDE_CODE_PLUGIN_DIRS;
  delete env.WERKMEISTER_CONFIG_FILE; // a test that wants a relocated home sets configFile
  if (configFile) env.WERKMEISTER_CONFIG_FILE = configFile;
  const r = spawnSync("bash", [CHECK, ...args], { env, encoding: "utf8", cwd: cwd ?? t });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [];
  return { ...r, calls };
}

test("--fix on a stale dist installs first, then builds core and the CLI", () => {
  fake("pnpm");
  fake("corepack");
  const r = run("--fix");
  const pm = r.calls.map((c) => c.replace(/^corepack /, ""));
  const install = pm.findIndex((c) => /^pnpm install --frozen-lockfile/.test(c));
  // turbo's werkmeister#build depends on ^build, so this one filter also builds werkmeister-core.
  const build = pm.findIndex((c) => /^pnpm turbo run build .*--filter=werkmeister\b/.test(c));
  assert.ok(install >= 0, `no pnpm install --frozen-lockfile in ${JSON.stringify(r.calls)}`);
  assert.ok(build > install, `no turbo build after the install in ${JSON.stringify(r.calls)}`);
  assert.match(r.stdout, /^FIX /m);
});

// SW-1544: the session-start hook runs the plain check, so it must change nothing on the machine.
const settings = () => path.join(home, ".claude/settings.json");
const DRIFTS = {
  "a stale dist": [() => checkout(repo), /^DRIFT dist is stale /m],
  "a wrong link": [
    () => {
      fs.rmSync(path.join(bin, "werkmeister"));
      write(path.join(bin, "werkmeister"), "#!/bin/sh\n", 0o755);
    },
    /^DRIFT werkmeister -> .*\/bin\/werkmeister \(want /m,
  ],
  "a missing settings entry": [
    () => write(settings(), '{"model":"x"}'),
    /^DRIFT CLAUDE_CODE_PLUGIN_DIRS=<unset> /m,
  ],
};
for (const [name, [arrange, drift]] of Object.entries(DRIFTS))
  test(`the plain check reports ${name} and changes nothing`, () => {
    checkout(repo, { fresh: true });
    arrange();
    for (const tool of ["npm", "pnpm", "corepack"]) fake(tool);
    const before = fs.readFileSync(settings(), "utf8");
    const r = run();
    assert.equal(r.status, 1);
    assert.match(r.stdout, drift);
    assert.equal(r.stdout.match(/^DRIFT /gm).length, 1, r.stdout);
    assert.doesNotMatch(r.stdout, /^FIX /m);
    assert.deepEqual(r.calls, []);
    assert.equal(fs.readFileSync(settings(), "utf8"), before);
  });

test("--fix adds a missing settings entry, only under the temp HOME, and keeps the other settings", () => {
  checkout(repo, { fresh: true });
  write(settings(), '{"model":"x"}');
  const r = run("--fix");
  const written = /^FIX {3}add .* to CLAUDE_CODE_PLUGIN_DIRS in (.*)$/m.exec(r.stdout)?.[1];
  assert.ok(written?.startsWith(`${home}${path.sep}`), r.stdout);
  const s = JSON.parse(fs.readFileSync(written, "utf8"));
  assert.equal(s.env.CLAUDE_CODE_PLUGIN_DIRS, path.join(repo, "plugins/werkmeister"));
  assert.equal(s.model, "x");
});

test("a failed rebuild reports ERROR and no FIX line, so nothing asks for a restart", () => {
  fake("pnpm", true);
  fake("corepack", true);
  const r = run("--fix");
  assert.match(r.stdout, /^ERROR /m);
  assert.doesNotMatch(r.stdout, /^FIX {3}.*build/m);
  assert.equal(r.status, 1);
});

const EXT = "jbbz.werkmeister-vscode-0.70.1";
const DESKTOP = ".vscode/extensions";
const REMOTE = ".vscode-server/extensions"; // SW-1720: where VS Code Remote installs

/** An installed extension folder under each of *dirs*, aged *ageMs*, and one source file of *pkg* written now. */
function extension(ageMs, { dirs = [DESKTOP], pkg = "werkmeister-vscode" } = {}) {
  write(path.join(repo, `packages/${pkg}/src/changed.ts`), "");
  const at = new Date(Date.now() - ageMs);
  for (const d of dirs) {
    fs.mkdirSync(path.join(home, d, EXT), { recursive: true });
    fs.utimesSync(path.join(home, d, EXT), at, at);
  }
}

/** Fakes `corepack pnpm … install:local`, which ends in `code --install-extension`, and a `code` that installs into *dir*. */
function installer(dir = DESKTOP) {
  fake("pnpm");
  write(
    path.join(bin, "corepack"),
    `#!/bin/sh\necho "corepack $*" >>"${log}"\ncase "$*" in *install:local) exec code --install-extension dist/local.vsix --force ;; esac\n`,
    0o755,
  );
  write(
    path.join(bin, "code"),
    `#!/bin/sh\necho "code $*" >>"${log}"\ncase "$1" in --version) echo 1.151.1 ;; *) touch "${path.join(home, dir, EXT)}" ;; esac\n`,
    0o755,
  );
}
const installs = (r) => r.calls.filter((c) => /^code --install-extension/.test(c));

for (const dir of [DESKTOP, REMOTE])
  test(`an extension in ~/${dir} older than its source is drift, reported and never installed`, () => {
    extension(60_000, { dirs: [dir] });
    installer(dir);
    for (const args of [[], ["--fix"]]) {
      const r = run(...args);
      assert.equal(r.status, 1);
      assert.match(
        r.stdout,
        /^DRIFT VS Code extension jbbz\.werkmeister-vscode-0\.70\.1 in .* is older .*install:local/m,
      );
      assert.ok(r.stdout.includes(` in ${path.join(home, dir)} is older than `), r.stdout);
      assert.deepEqual(installs(r), []);
    }
  });

test("an extension installed after its source changed is up to date", () => {
  extension(-60_000);
  assert.match(run().stdout, /^OK {4}VS Code extension .* is up to date/m);
});

// SW-1720: esbuild bundles these into the extension, so their source makes it stale too.
for (const pkg of ["werkmeister-core", "werkmeister-ui"])
  test(`a change only in packages/${pkg}/src marks the extension stale`, () => {
    checkout(repo, { fresh: true });
    extension(30_000, { pkg });
    assert.match(
      run().stdout,
      new RegExp(`^DRIFT VS Code extension .* is older than .*/packages/${pkg}/src/`, "m"),
    );
  });

test("a change in a package the extension doesn't bundle leaves it up to date", () => {
  checkout(repo, { fresh: true });
  extension(30_000, { pkg: "werkmeister-eval" });
  assert.match(run().stdout, /^OK {4}VS Code extension .* is up to date/m);
});

test("each folder that has the extension is checked on its own", () => {
  extension(60_000, { dirs: [REMOTE] });
  extension(-60_000, { dirs: [DESKTOP] });
  const r = run();
  assert.match(r.stdout, /^OK {4}VS Code extension .*\/\.vscode\/extensions is up to date/m);
  assert.match(r.stdout, /^DRIFT VS Code extension .*\/\.vscode-server\/extensions is older/m);
});

test("with no extension installed, the check says so and names both folders, and it isn't drift", () => {
  checkout(repo, { fresh: true });
  const r = run();
  assert.match(
    r.stdout,
    /^OK {4}no VS Code extension installed, .*\/\.vscode\/extensions .*\/\.vscode-server\/extensions/m,
  );
  assert.equal(r.status, 0, r.stdout);
});

/** Makes the stand-in checkout a git repo on `branch` whose origin is one commit ahead, in a file --fix alone never watches. */
function behindOrigin(branch = "main") {
  const git = (cwd, ...a) => {
    const r = spawnSync("git", a, { cwd, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  const id = ["-c", "user.name=t", "-c", "user.email=t@t"];
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, ...id, "commit", "-qm", "base");
  const origin = path.join(t, "origin.git");
  git(t, "clone", "-q", "--bare", repo, origin);
  git(repo, "remote", "add", "origin", origin);
  git(repo, "fetch", "-q", "origin");
  git(repo, "branch", "-q", "-u", "origin/main");
  const other = path.join(t, "other");
  git(t, "clone", "-q", origin, other);
  write(path.join(other, "apps/werkmeister-mcp/src/x.ts"), "");
  git(other, "add", "-A");
  git(other, ...id, "commit", "-qm", "ahead");
  git(other, "push", "-q");
  if (branch !== "main") git(repo, "checkout", "-q", "-b", branch);
  // dist newer than every source --fix watches: only the pull makes it stale.
  fs.utimesSync(path.join(repo, "apps/cli/dist/main.js"), new Date(), new Date());
}

test("--pull fast-forwards main, prints the commit to roll back to, and builds every package", () => {
  behindOrigin();
  fake("pnpm");
  fake("corepack");
  const r = run("--pull");
  assert.match(r.stdout, /^PULL {2}main \w+ -> \w+ \(roll back: git -C .* checkout \w+/m);
  assert.ok(fs.existsSync(path.join(repo, "apps/werkmeister-mcp/src/x.ts")), "not pulled");
  const build = r.calls.find((c) => / turbo run build/.test(c));
  assert.ok(build, `no build in ${JSON.stringify(r.calls)}`);
  assert.doesNotMatch(build, /--filter/);
  assert.match(r.stdout, /^FIX .*turbo run build$/m);
});

test("--pull reinstalls a stale VS Code extension, then syncs the registry and restarts the daemon", () => {
  // the repo's werkmeister records its calls too; written before the commit so --pull sees a clean tree
  write(
    path.join(repo, "apps/cli/werkmeister"),
    `#!/bin/sh\necho "werkmeister $*" >>"${log}"\n`,
    0o755,
  );
  behindOrigin();
  extension(60_000);
  installer();
  const r = run("--pull");
  const at = (re) => r.calls.findIndex((c) => re.test(c));
  const build = at(/ turbo run build/);
  const ext = at(/--filter werkmeister-vscode install:local/);
  const sync = at(/^werkmeister registry sync/);
  const restart = at(/^werkmeister daemon restart/);
  assert.ok(
    build >= 0 && ext > build,
    `extension install not after the build in ${JSON.stringify(r.calls)}`,
  );
  assert.ok(
    sync > build && restart > sync,
    `no sync then restart after the build in ${JSON.stringify(r.calls)}`,
  );
  assert.match(r.stdout, /^FIX .*werkmeister-vscode install:local/m);
  assert.match(r.stdout, /^OK {4}daemon restarted/m);
});

test("--pull reinstalls an extension that is stale only in ~/.vscode-server/extensions", () => {
  behindOrigin();
  extension(60_000, { dirs: [REMOTE] });
  installer(REMOTE);
  const r = run("--pull");
  assert.match(r.stdout, /^DRIFT VS Code extension .*\/\.vscode-server\/extensions is older/m);
  assert.equal(installs(r).length, 1, JSON.stringify(r.calls));
  assert.match(r.stdout, /^FIX .*\/\.vscode-server\/extensions/m);
  assert.doesNotMatch(r.stdout, /^ERROR VS Code/m);
});

test("--pull installs once, and reports the folder that `code` didn't update", () => {
  behindOrigin();
  extension(60_000, { dirs: [DESKTOP, REMOTE] });
  installer(REMOTE);
  const r = run("--pull");
  assert.equal(installs(r).length, 1, JSON.stringify(r.calls));
  assert.match(r.stdout, /^FIX .*\/\.vscode-server\/extensions/m);
  assert.match(r.stdout, /^ERROR VS Code extension in .*\/\.vscode\/extensions .*install:local/m);
});

const UNUSABLE = {
  "isn't on PATH": () => fs.rmSync(path.join(bin, "code")),
  // What VS Code Remote's `code` does outside a VS Code terminal, tmux included: it exits 0.
  "only works in a VS Code terminal": () =>
    write(
      path.join(bin, "code"),
      `#!/bin/sh\necho "Command is only available in WSL or inside a Visual Studio Code terminal."\n`,
      0o755,
    ),
};
for (const [name, arrange] of Object.entries(UNUSABLE))
  test(`--pull when \`code\` ${name} installs nothing, says so and gives the command`, () => {
    behindOrigin();
    extension(60_000, { dirs: [REMOTE] });
    installer(REMOTE);
    arrange();
    const r = run("--pull");
    assert.match(
      r.stdout,
      /^ERROR VS Code extension not reinstalled: `code` isn't usable .*VS Code's own terminal.*install:local/m,
    );
    assert.doesNotMatch(r.stdout, /^FIX .*install:local/m);
    assert.doesNotMatch(r.calls.join("\n"), /install:local/);
  });

test("--pull reports an install that failed, with the command", () => {
  behindOrigin();
  extension(60_000);
  installer();
  write(
    path.join(bin, "code"),
    `#!/bin/sh\necho "code $*" >>"${log}"\n[ "$1" = --version ] && echo 1.151.1\n`,
    0o755,
  );
  const r = run("--pull");
  assert.equal(installs(r).length, 1, JSON.stringify(r.calls));
  assert.match(r.stdout, /^ERROR VS Code extension install failed: .*run: .*install:local/m);
  assert.doesNotMatch(r.stdout, /^FIX .*install:local/m);
});

test("--pull leaves an up-to-date extension alone", () => {
  behindOrigin();
  extension(-60_000);
  installer();
  const r = run("--pull");
  assert.match(r.stdout, /^OK {4}VS Code extension .* is up to date/m);
  assert.deepEqual(installs(r), []);
});

// An unfiltered build would replace the CLI and the daemon's bundle under a running wave.
test("the command it prints builds only the extension and what it bundles", () => {
  extension(60_000);
  assert.match(
    run().stdout,
    /\(run: cd .* && corepack pnpm turbo run build --filter=werkmeister-vscode && .*install:local\)$/m,
  );
});

test("--pull whose rebuild failed doesn't install an extension built from the old packages", () => {
  behindOrigin();
  extension(60_000);
  installer();
  fake("corepack", true);
  const r = run("--pull");
  assert.match(r.stdout, /^ERROR rebuild failed/m);
  assert.match(r.stdout, /^ERROR VS Code extension not reinstalled: the rebuild failed/m);
  assert.doesNotMatch(r.calls.join("\n"), /install:local/);
});

// SW-1261: `issue start` takes the commit the wave started from as current, not origin/main.
test("--pull records the pulled HEAD as the wave's start commit, under the temp HOME", () => {
  behindOrigin();
  fake("pnpm");
  fake("corepack");
  const r = run("--pull");
  const head = spawnSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" });
  const wave = path.join(t, "home/.werkmeister/wave.json");
  assert.ok(fs.existsSync(wave), r.stdout);
  assert.equal(JSON.parse(fs.readFileSync(wave, "utf8")).commit, head.stdout.trim());
  assert.match(r.stdout, /^OK {4}wave start recorded: [0-9a-f]{40}/m);
});

// SW-1293: the CLI reads wave.json beside $WERKMEISTER_CONFIG_FILE (sandboxHome()), so --pull writes it there.
test("--pull writes wave.json beside a relocated WERKMEISTER_CONFIG_FILE, not under HOME", () => {
  behindOrigin();
  fake("pnpm");
  fake("corepack");
  configFile = path.join(t, "alt", "config.yaml");
  const r = run("--pull");
  const head = spawnSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" });
  const wave = path.join(t, "alt", "wave.json");
  assert.equal(JSON.parse(fs.readFileSync(wave, "utf8")).commit, head.stdout.trim(), r.stdout);
  assert.equal(fs.existsSync(path.join(t, "home/.werkmeister/wave.json")), false);
  assert.ok(r.stdout.includes(`wave start recorded: ${head.stdout.trim()} (${wave})`), r.stdout);
});

test("--pull whose registry sync fails records no wave", () => {
  write(path.join(repo, "apps/cli/werkmeister"), "#!/bin/sh\nexit 1\n", 0o755);
  behindOrigin();
  fake("pnpm");
  fake("corepack");
  run("--pull");
  assert.equal(fs.existsSync(path.join(t, "home/.werkmeister/wave.json")), false);
});

test("--fix never installs the extension, syncs the registry or restarts the daemon", () => {
  extension(60_000);
  fake("pnpm");
  fake("corepack");
  write(
    path.join(repo, "apps/cli/werkmeister"),
    `#!/bin/sh\necho "werkmeister $*" >>"${log}"\n`,
    0o755,
  );
  const r = run("--fix");
  assert.doesNotMatch(r.calls.join("\n"), /install:local|^werkmeister /m);
});

test("--pull inside a feature workspace refuses, names the rule, and pulls and builds nothing (SW-1228)", () => {
  write(path.join(t, "ws/.werkmeister/workspace.yml"), "");
  fs.mkdirSync(path.join(t, "ws/sub"), { recursive: true });
  cwd = path.join(t, "ws/sub");
  behindOrigin("main");
  fake("pnpm");
  fake("corepack");
  const r = run("--pull");
  assert.equal(r.status, 2);
  assert.match(
    r.stdout,
    /^ERROR --pull: run from inside a feature workspace .*root session at the start of the next wave/m,
  );
  assert.equal(r.calls.length, 0, JSON.stringify(r.calls));
  assert.ok(!fs.existsSync(path.join(repo, "apps/werkmeister-mcp/src/x.ts")));
});

test("--pull off main pulls and builds nothing", () => {
  behindOrigin("jayboyer/feature");
  fake("pnpm");
  fake("corepack");
  const r = run("--pull");
  assert.equal(r.status, 2);
  assert.match(r.stdout, /^ERROR --pull: .* is on jayboyer\/feature, not main/m);
  assert.equal(r.calls.length, 0, JSON.stringify(r.calls));
  assert.ok(!fs.existsSync(path.join(repo, "apps/werkmeister-mcp/src/x.ts")));
});

// SW-974: the plain check, which session start runs, says when the dev link is off main, so a
// feature-branch CLI never goes unnoticed. Squash-merged work counts as merged when the tree matches.
test("off main, the plain check is drift: it names the branch and its unmerged commits", () => {
  behindOrigin("jayboyer/feature");
  const git = (...a) => spawnSync("git", a, { cwd: repo, encoding: "utf8" });
  write(path.join(repo, "apps/cli/src/feature.ts"), "x");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "feature");
  const r = run();
  assert.equal(r.status, 1);
  assert.match(
    r.stdout,
    /^DRIFT .* is on jayboyer\/feature, not main .*1 commit not on origin\/main/m,
  );
});

test("off main with nothing unmerged, the check still flags the branch and says it is merged", () => {
  behindOrigin("jayboyer/feature");
  const r = run();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^DRIFT .* is on jayboyer\/feature, not main .*already on origin\/main/m);
});

/**
 * A fake gh: checks pass unless CHECKS_RC says otherwise, the queue reports QUEUE_STATE,
 * THREADS is the unresolved-threads query's "<n> <links>" (default none).
 * ENQUEUE_ERR makes the enqueue fail with that message, as gh prints a GraphQL error.
 */
function fakeGh() {
  write(
    path.join(bin, "gh"),
    `#!/bin/sh
case "$*" in
  "pr checks"*--watch*) exit \${CHECKS_RC:-0} ;;
  "pr checks"*) echo "test	pass" ;;
  *headRefOid*) echo abc123 ;;
  "pr view"*"--json id"*) echo PR_ID ;;
  *enqueuePullRequest*)
    echo "enqueue $*" >>"${log}"
    [ -z "\${ENQUEUE_ERR:-}" ] || { echo "gh: \${ENQUEUE_ERR}" >&2; exit 1; }
    echo '{}' ;;
  *mergeQueueEntry*) echo 1 ;;
  *reviewThreads*) echo "\${THREADS:-0 }" ;;
  "api graphql"*) echo "\${QUEUE_STATE:-MERGED false}" ;;
esac
`,
    0o755,
  );
}

function queue(env = {}) {
  const r = spawnSync("bash", [path.join(import.meta.dirname, "queue-pr.sh"), "7", "o/r"], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      QUEUE_PR_INTERVAL: "0",
      QUEUE_PR_TRIES: "2",
      ...env,
    },
    encoding: "utf8",
  });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [];
  return { ...r, calls };
}

test("queue-pr queues a PR whose checks pass and waits for the merge", () => {
  fakeGh();
  const r = queue();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^QUEUED #7\nMERGED #7$/m);
  assert.match(r.calls.join("\n"), /enqueue .*PR_ID/);
});

test("queue-pr never queues a PR whose checks failed, and reports one that left the queue", () => {
  fakeGh();
  const failed = queue({ CHECKS_RC: "1" });
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /^ERROR #7 checks failed/m);
  assert.equal(failed.calls.length, 0);
  const dropped = queue({ QUEUE_STATE: "OPEN false" });
  assert.equal(dropped.status, 1);
  assert.match(dropped.stdout, /^ERROR #7 left the queue unmerged/m);
});

// SW-1214: pr watch or a person in the UI may have queued it already; wait for that entry instead.
test("queue-pr waits on a PR already in the queue, and still fails on any other enqueue error", () => {
  fakeGh();
  const already = "Pull request is already in the queue";
  const merged = queue({ ENQUEUE_ERR: already });
  assert.equal(merged.status, 0, merged.stdout + merged.stderr);
  assert.match(merged.stdout, /^#7 already queued \(position 1\)\nMERGED #7$/m);
  const dropped = queue({ ENQUEUE_ERR: already, QUEUE_STATE: "OPEN false" });
  assert.equal(dropped.status, 1);
  assert.match(dropped.stdout, /^ERROR #7 left the queue unmerged/m);
  const refused = queue({ ENQUEUE_ERR: "Resource not accessible by integration" });
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /^ERROR #7 could not be queued/m);
  assert.match(refused.stdout + refused.stderr, /Resource not accessible/, "gh's reason is kept");
  assert.doesNotMatch(refused.stdout, /MERGED/);
});

// SW-1316: with WERKMEISTER_REPO unset, check.sh finds the checkout from config.yaml's
// paths.werkmeister_root (its apps/cli), and falls back to ~/repos/werkmeister only when that is unset.

test("finds a checkout outside ~/repos from paths.werkmeister_root", () => {
  noRepo = true;
  const cli = checkout(path.join(t, "elsewhere/werkmeister"), { fresh: true });
  write(
    path.join(home, ".werkmeister/config.yaml"),
    `version: 1\npaths:\n  werkmeister_root: ${cli}\n`,
  );
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, new RegExp(`^OK {4}werkmeister -> ${cli}/werkmeister$`, "m"));
});

test("expands a leading ~ and strips quotes in the configured value", () => {
  noRepo = true;
  checkout(path.join(home, "src/werkmeister"), { fresh: true });
  write(
    path.join(home, ".werkmeister/config.yaml"),
    `paths:\n  repos_root: /r\n  werkmeister_root: "~/src/werkmeister/apps/cli"\n`,
  );
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("reads config.yaml beside a relocated WERKMEISTER_CONFIG_FILE", () => {
  noRepo = true;
  const cli = checkout(path.join(t, "elsewhere/werkmeister"), { fresh: true });
  configFile = path.join(t, "alt/config.yaml");
  write(configFile, `paths:\n  werkmeister_root: ${cli}\n`);
  write(
    path.join(home, ".werkmeister/config.yaml"),
    "paths:\n  werkmeister_root: /nowhere/apps/cli\n",
  );
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("WERKMEISTER_REPO still wins over the config", () => {
  checkout(repo, { fresh: true });
  write(
    path.join(home, ".werkmeister/config.yaml"),
    "paths:\n  werkmeister_root: /nowhere/apps/cli\n",
  );
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("no werkmeister_root in the config, or no config: falls back to ~/repos/werkmeister", () => {
  noRepo = true;
  for (const cfg of ["paths:\n  repos_root: /r\n", null]) {
    fs.rmSync(path.join(home, ".werkmeister"), { recursive: true, force: true });
    if (cfg) write(path.join(home, ".werkmeister/config.yaml"), cfg);
    const r = run();
    assert.equal(r.status, 2, r.stdout);
    assert.match(r.stdout, new RegExp(`repo CLI not found at ${home}/repos/werkmeister/apps/cli`));
    checkout(path.join(home, "repos/werkmeister"), { fresh: true });
    assert.equal(run().status, 0);
    fs.rmSync(path.join(home, "repos"), { recursive: true, force: true });
  }
});

// SW-1458: main requires every review thread resolved; queueing anyway only fails at GitHub, unnamed.
test("queue-pr refuses a PR with unresolved review threads and names them, queueing nothing", () => {
  fakeGh();
  const r = queue({ THREADS: "2 https://x/pull/7#r1, https://x/pull/7#r2" });
  assert.equal(r.status, 1);
  assert.match(
    r.stdout,
    /^ERROR #7 2 unresolved review threads: https:\/\/x\/pull\/7#r1, https:\/\/x\/pull\/7#r2; main requires every thread resolved/m,
  );
  assert.equal(r.calls.length, 0, "no enqueue");
});
