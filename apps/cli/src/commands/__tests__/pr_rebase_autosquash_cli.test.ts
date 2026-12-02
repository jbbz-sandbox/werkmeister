/**
 * SW-1384: `pr rebase --autosquash` printed "nothing to rebase" when HEAD held origin/<base>, because
 * main.ts's `pr <action>` namespace dropped `--autosquash` before `pr.ts` read it. Driven through the
 * built CLI, since pr.test.ts calls `run()` with the namespace already made. The fold and regenerate
 * themselves are tested in werkmeister-core (pr-autosquash-regenerate.test.mjs).
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";

const CLI_DIR = path.resolve(fileURLToPath(import.meta.url), "../../../..");
const MAIN = path.join(CLI_DIR, "dist/main.js");
const ID = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
};
// gen.txt counts src/: folding a file into an earlier commit changes the count every later commit holds.
const REGEN = "ls src | wc -l | tr -d ' ' > gen.txt";

const exec = (file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env) =>
  new Promise<{ code: number; out: string; stdout: string }>((resolve) =>
    execFile(file, args, { cwd, env, timeout: 60_000 }, (e, stdout, stderr) =>
      resolve({
        code: e ? Number((e as { code?: number }).code ?? 1) : 0,
        out: stdout + stderr,
        stdout,
      }),
    ),
  );
const git = async (cwd: string, ...args: string[]) => {
  const r = await exec("git", ["-c", "commit.gpgsign=false", ...args], cwd, {
    ...process.env,
    ...ID,
  });
  if (r.code) throw new Error(`git ${args.join(" ")}: ${r.out}`);
  return r.stdout.trim();
};

let tmp: string;
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

/**
 * Repo `app` under repos_root, origin/main with no new commits, and the workspace `demo`'s worktree
 * holding two commits plus *last* (a `fixup!`/`squash!` of the first, or a plain commit), each with gen.txt regenerated.
 */
async function setup(last: string) {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pr-rebase-autosquash-cli-")));
  const src = path.join(tmp, "repos", "app");
  const ws = path.join(tmp, "ws", "demo");
  const wt = path.join(ws, "app");
  const add = async (dir: string, file: string, msg: string) => {
    fs.writeFileSync(path.join(dir, "src", file), file);
    await exec("sh", ["-c", REGEN], dir);
    await git(dir, "add", "-A");
    await git(dir, "commit", "-qm", msg);
  };
  await git(tmp, "init", "-q", "--bare", "-b", "main", "origin.git");
  await git(tmp, "clone", "-q", path.join(tmp, "origin.git"), src);
  fs.mkdirSync(path.join(src, "src"));
  fs.writeFileSync(path.join(src, ".gitattributes"), "gen.txt linguist-generated merge=union\n");
  await add(src, "m0", "base");
  await git(src, "push", "-q", "origin", "main");
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "feature: demo\n");
  await git(
    src,
    "worktree",
    "add",
    "-q",
    "-b",
    `${os.userInfo().username}/demo`,
    wt,
    "origin/main",
  );
  await add(wt, "a", "SW-1 adds a");
  await add(wt, "b", "SW-2 adds b");
  await add(wt, "c", last);
  // The werkmeister home: repos_root and the registry's regenerate:.
  const home = path.join(tmp, "wm");
  // childEnv puts ~/.local/bin (and /usr/bin) before PATH: a decoy there, as CI's real docker, fails any call that skips WERKMEISTER_DOCKER_BIN.
  fs.mkdirSync(path.join(home, "home", ".local", "bin"), { recursive: true });
  fs.writeFileSync(
    path.join(home, "home", ".local", "bin", "docker"),
    "#!/bin/sh\necho 'decoy docker: WERKMEISTER_DOCKER_BIN was skipped' >&2\nexit 1\n",
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(home, "config.yaml"),
    `version: 1\npaths:\n  repos_root: ${path.join(tmp, "repos")}\n  workspaces_root: ${path.join(tmp, "ws")}\n`,
  );
  fs.writeFileSync(
    path.join(home, "services.yaml"),
    `services:\n  api:\n    type: api\n    repo: app\n    port_offset: 2\n    regenerate: "${REGEN}"\n`,
  );
  fs.writeFileSync(
    path.join(home, "ports.yaml"),
    "feature_slots:\n  count: 12\n  base_port: 11100\n  ports_per_slot: 20\n",
  );
  // A stub-only PATH: the tools the rebase and REGEN run, and a docker stub as in core's
  // pr-autosquash-regenerate test (`inspect` names wt as /app; `run … img` runs the rest here).
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  for (const tool of ["git", "sh", "ls", "wc", "tr"]) {
    const dir = (process.env.PATH ?? "")
      .split(path.delimiter)
      .find((d) => d && fs.existsSync(path.join(d, tool)));
    if (dir) fs.symlinkSync(path.join(dir, tool), path.join(bin, tool));
  }
  fs.writeFileSync(
    path.join(bin, "docker"),
    [
      "#!/bin/sh",
      `[ "$1" != inspect ] || { printf '[{"Config":{"Image":"img"},"Mounts":[{"Type":"bind","Source":"%s","Destination":"/app"}]}]' '${wt}'; exit 0; }`,
      'while [ "$1" != img ]; do shift; done; shift',
      'exec sh "$@"',
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const cli = (...args: string[]) =>
    exec(process.execPath, [MAIN, ...args], ws, {
      ...process.env,
      ...ID,
      WERKMEISTER_ROOT: CLI_DIR,
      WERKMEISTER_CONFIG_FILE: path.join(home, "config.yaml"),
      HOME: path.join(home, "home"),
      PATH: bin,
      // execRun takes docker from here before PATH; CI's env may already set it.
      WERKMEISTER_DOCKER_BIN: path.join(bin, "docker"),
    });
  const subjects = async () =>
    (await git(wt, "log", "--reverse", "--format=%s", "origin/main..HEAD")).split("\n");
  return { wt, cli, subjects };
}

it.each(["fixup! SW-1 adds a", "squash! SW-1 adds a"])(
  "pr rebase --autosquash folds a %s and regenerates at each commit when HEAD already holds origin/main",
  async (fold) => {
    const { wt, cli, subjects } = await setup(fold);
    const r = await cli("pr", "rebase", "--autosquash", "app");
    expect(r.out).not.toContain("nothing to rebase");
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("Regenerated gen.txt at each commit with api's regenerate:");
    expect(await subjects()).toEqual(["SW-1 adds a", "SW-2 adds b"]);
    for (const c of (await git(wt, "rev-list", "origin/main..HEAD")).split("\n")) {
      const files = (await git(wt, "ls-tree", "--name-only", `${c}:src`)).split("\n");
      expect(await git(wt, "show", `${c}:gen.txt`)).toBe(String(files.length));
    }
  },
);

it("pr rebase, with or without --autosquash, still has nothing to do with no fold in range", async () => {
  const { cli, subjects } = await setup("SW-3 adds c");
  const plain = await cli("pr", "rebase", "app");
  expect(plain.out).toContain("nothing to rebase: HEAD already holds origin/main");
  const folds = await cli("pr", "rebase", "--autosquash", "app");
  expect(folds.out).toContain("nothing to fold: no fixup! commit since origin/main");
  expect(await subjects()).toEqual(["SW-1 adds a", "SW-2 adds b", "SW-3 adds c"]);
});

it("pr rebase without --autosquash leaves a fixup alone when HEAD holds origin/main", async () => {
  const { cli, subjects } = await setup("fixup! SW-1 adds a");
  const r = await cli("pr", "rebase", "app");
  expect(r.out).toContain("nothing to rebase: HEAD already holds origin/main");
  expect(await subjects()).toEqual(["SW-1 adds a", "SW-2 adds b", "fixup! SW-1 adds a"]);
});
