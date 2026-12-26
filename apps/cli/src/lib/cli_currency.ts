/**
 * Is the installed werkmeister current (SW-290)? Current = the latest release, or a
 * link whose checkout is on `main` and contains the recorded wave's start commit, else
 * (no wave recorded, or no `focus` workspace left open in it) `origin/main`.
 *
 * shortcut: no dist-vs-src freshness check, so a pulled but unbuilt link reads current;
 * add one if a stale build bites again.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { sandboxHome } from "werkmeister-core/config";
import { run as procRun } from "werkmeister-core/proc";

type Run = (
  cmd: string[],
  opts: { capture: true; timeout: number },
) => { status: number; stdout: string; stderr?: string };

export interface CliCurrency {
  /** `null` when the check could not run (offline, no git). */
  current: boolean | null;
  text: string;
}

export interface CurrencyDeps {
  run?: Run;
  cliDir?: string;
  version?: string;
  /** The wave's start commit; `null` for none. Default: read from `wave.json` beside the machine config. */
  wave?: string | null;
  /** Is the wave still running (core `waveRunning`)? Default true: the wave applies. */
  waveOpen?: boolean;
}

// SW-1547: this module is in dist/ when bundled (one folder below the package), in src/lib/ otherwise (two).
const above = path.resolve(import.meta.dirname, "..");
const cliRoot = fs.existsSync(path.join(above, "package.json")) ? above : path.dirname(above);

/** `install-check`'s `check.sh --pull` writes it at a wave's start; the next wave's overwrites it. */
export const waveFile = () => path.join(sandboxHome(), "wave.json");

/** The recorded wave's start commit, or null when none is recorded or the file is unreadable. */
export function readWaveCommit(): string | null {
  try {
    const commit = JSON.parse(fs.readFileSync(waveFile(), "utf8"))?.commit;
    return typeof commit === "string" && /^[0-9a-f]{7,40}$/.test(commit) ? commit : null;
  } catch {
    return null;
  }
}

/** Dotted numeric compare: negative when a < b. */
const cmp = (a: string, b: string): number => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};

/**
 * SW-719: is this `git log -p` only what a changesets "version packages" commit writes? Judged by
 * the files, not the message: CHANGELOG.md files, deleted `.changeset/*.md`, and package.json
 * files whose only changed lines are `"version"`.
 */
function versionOnly(patch: string): boolean {
  const blocks = patch.split(/^diff --git /m).slice(1);
  return (
    blocks.length > 0 &&
    blocks.every((b) => {
      const file = b.slice(0, b.indexOf("\n")).split(" b/").pop() ?? "";
      if (/(^|\/)CHANGELOG\.md$/.test(file)) return true;
      if (/^\.changeset\/[^/]+\.md$/.test(file)) return /^deleted file mode /m.test(b);
      if (!/(^|\/)package\.json$/.test(file)) return false;
      const at = b.search(/^@@/m);
      if (at < 0) return false; // a mode change, no hunk
      const hunks = b.slice(at);
      return hunks
        .split("\n")
        .filter((l) => /^[+-]/.test(l))
        .every((l) => /^[+-]\s*"version": "[^"]*",?$/.test(l));
    })
  );
}

/** When the newest pull left HEAD where it still is; a reset since (rollback) says nothing. */
function pulledAt(git: (...args: string[]) => ReturnType<Run> | null): string | undefined {
  const entry = git(
    "reflog",
    "-1",
    "--grep-reflog=^pull",
    "--date=iso",
    "--format=%H%x09%gd",
    "HEAD",
  );
  const [commit, ref] = entry?.status === 0 ? entry.stdout.trim().split("\t") : [];
  return commit && commit === git("rev-parse", "HEAD")?.stdout.trim()
    ? /\{(.+)\}/.exec(ref ?? "")?.[1]
    : undefined;
}

export function checkCliCurrent(deps: CurrencyDeps = {}): CliCurrency {
  const sh: Run = deps.run ?? ((cmd, o) => procRun(cmd, o));
  const safe = (cmd: string[], timeout: number) => {
    try {
      return sh(cmd, { capture: true, timeout });
    } catch {
      return null;
    }
  };
  const dir = deps.cliDir ?? fs.realpathSync(cliRoot);
  const top = safe(["git", "-C", dir, "rev-parse", "--show-toplevel"], 10);

  if (top?.status === 0) {
    const repo = top.stdout.trim();
    const git = (...a: string[]) => safe(["git", "-C", repo, ...a], 60);
    // SW-1261: mid-wave, main moves on but rebuilding is not allowed (SW-1228), so the wave's start commit is the bar.
    const wave = deps.wave === undefined ? readWaveCommit() : deps.wave;
    // SW-1293: once the wave has ended, a single ticket between waves is checked against origin/main.
    const ended = !!wave && deps.waveOpen === false;
    const midWave = !!wave && !ended;
    // check.sh picks its checkout from env and config, not from where it lives.
    const check = `WERKMEISTER_REPO=${repo} bash ${repo}/plugins/werkmeister/skills/install-check/check.sh`;
    // SW-1228: mid-wave, no --pull: its registry sync, daemon restart and wave write reach every running workspace.
    const fix = midWave
      ? `git -C ${repo} pull --ff-only origin main && ${check} --fix`
      : `${check} --pull`;
    const branch = git("rev-parse", "--abbrev-ref", "HEAD")?.stdout.trim();
    if (branch !== "main")
      return {
        current: false,
        text: `stale: linked checkout ${repo} is on '${branch}', not main. Fix: git -C ${repo} checkout main && ${fix}`,
      };
    const behind = git("rev-list", "--count", "HEAD..origin/main")?.stdout.trim();
    if (midWave)
      return git("merge-base", "--is-ancestor", wave, "HEAD")?.status === 0
        ? {
            current: true,
            text: `current: linked checkout ${repo} contains this wave's start commit ${wave.slice(0, 12)} (origin/main is ${behind || "some"} commits ahead; the next wave rebuilds)`,
          }
        : {
            current: false,
            text: `stale: linked checkout ${repo} is older than this wave's start commit ${wave.slice(0, 12)}. Fix: ${fix}`,
          };
    // SW-1281: read origin's main without fetching: this checkout is outside every workspace.
    const remote = git("ls-remote", "origin", "refs/heads/main");
    const tip = remote?.status === 0 ? /^([0-9a-f]{40})\s/.exec(remote.stdout)?.[1] : undefined;
    if (!tip) {
      const why =
        remote?.stderr?.trim().split("\n")[0] || (remote ? "no main branch" : "timed out");
      return {
        current: null,
        text: `could not check: ls-remote of origin main in ${repo} failed (${why}); re-check with \`werkmeister issue start\``,
      };
    }
    if (git("merge-base", "--is-ancestor", tip, "HEAD")?.status === 0)
      return { current: true, text: `current: linked checkout ${repo} contains origin/main` };
    if (git("cat-file", "-e", `${tip}^{commit}`)?.status !== 0) {
      const at = pulledAt(git);
      return {
        current: null,
        text: `can't tell: origin/main is at ${tip.slice(0, 12)}, which ${repo} hasn't fetched (this check fetches nothing). ${at ? `main moved since your pull at ${at}. ` : ""}If it is stale, fix: ${fix}`,
      };
    }
    const ahead = git("rev-list", "--count", `HEAD..${tip}`)?.stdout.trim();
    const log = git("log", "-p", "--format=", `HEAD..${tip}`);
    if (log?.status === 0 && versionOnly(log.stdout))
      return {
        current: true,
        text: `current: linked checkout ${repo} is ${ahead || "some"} commits behind origin/main, only version bumps (no code change)`,
      };
    const at = pulledAt(git);
    const gap = at
      ? `main moved: ${ahead || "some"} new merges since your pull at ${at} (linked checkout ${repo})`
      : `linked checkout ${repo} is ${ahead || "some"} commits behind origin/main`;
    return {
      current: false,
      text: `stale: ${gap}${ended ? ` (wave ${wave?.slice(0, 12)} has ended: no open \`focus\` workspace)` : ""}. Fix: ${fix}`,
    };
  }

  const have =
    deps.version ??
    (JSON.parse(fs.readFileSync(path.join(cliRoot, "package.json"), "utf8")).version as string);
  const latest = safe(["npm", "view", "werkmeister", "version"], 30);
  if (latest?.status !== 0 || !latest.stdout.trim())
    return {
      current: null,
      text: `could not look up the latest release (installed ${have}), currency not checked`,
    };
  const want = latest.stdout.trim();
  return cmp(have, want) >= 0
    ? { current: true, text: `current: ${have} is the latest release` }
    : {
        current: false,
        text: `stale: installed ${have}, latest release ${want}. Fix: npm i -g werkmeister@latest`,
      };
}
