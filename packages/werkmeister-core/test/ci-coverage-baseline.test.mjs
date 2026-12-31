// SW-1716: the `coverage` job's baseline is the merge-queue run of the main commit the PR was merged
// into, or the nearest earlier one. Runs the step's own shell from ci.yml with a fake `gh`.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { parse } from "yaml";

const exec = promisify(execFile);
const CI = new URL("../../../.github/workflows/ci.yml", import.meta.url);
const step = parse(readFileSync(CI, "utf8")).jobs.coverage.steps.find((s) =>
  s.name?.startsWith("Baseline from"),
);

// `run list` answers with the newest run, as GitHub does. $FAIL names the call that fails; a failed
// `gh api` prints the error body on stdout. --jq isn't run (no jq in every test host), so the run
// lookup checks its filter's text.
const GH = `#!/bin/sh
down() { echo "$1" >> "$STUB/failed"; echo '{"message":"Server Error"}'; exit 1; }
case "$1 $2" in
  "run list") cat "$STUB/newest" ;;
  "run download")
    if [ "$FAIL" = download ]; then down download; fi
    mkdir -p base && printf '%s' "$3" > base/summary.json ;;
  "api "*"/commits?sha="*)
    if [ "$FAIL" = commits ]; then down commits; fi
    sha="\${2#*sha=}"; cat "$STUB/commits-\${sha%%&*}" ;;
  "api "*"/actions/runs?head_sha="*)
    if [ "$FAIL" = runs ]; then down runs; fi
    case "$4" in
      *'.path == ".github/workflows/ci.yml"'*'// empty') ;;
      *) echo "unexpected filter $4" >&2; exit 64 ;;
    esac
    sha="\${2#*head_sha=}"; f="$STUB/run-\${sha%%&*}"; if [ -e "$f" ]; then cat "$f"; fi ;;
  *) echo "unexpected gh $*" >&2; exit 64 ;;
esac
`;

/**
 * main is old → base → newer; the PR is merged into `base`, in a depth-1 clone as actions/checkout makes.
 * `runs` maps those names to the id of their successful merge-queue run.
 */
async function pickBaseline(runs, fail = "") {
  const root = mkdtempSync(join(tmpdir(), "cov-base-"));
  try {
    const [bin, stub, repo] = ["bin", "stub", "repo"].map((d) => join(root, d));
    for (const d of [bin, stub, repo]) mkdirSync(d);
    // Stub-only PATH, so the step can't reach a real gh.
    for (const tool of ["git", "sh", "sed", "head", "cat", "mkdir"]) {
      const { stdout } = await exec("sh", ["-c", `command -v ${tool}`]);
      symlinkSync(stdout.trim(), join(bin, tool));
    }
    writeFileSync(join(bin, "gh"), GH, { mode: 0o755 });
    const env = {
      PATH: bin,
      HOME: root,
      STUB: stub,
      FAIL: fail,
      GITHUB_REPOSITORY: "o/r",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    };
    const git = async (...args) => (await exec("git", args, { cwd: repo, env })).stdout.trim();
    const commit = async (name) => {
      await git("commit", "-q", "--allow-empty", "-m", name);
      return git("rev-parse", "HEAD");
    };

    await git("init", "-q", "-b", "main");
    const sha = { old: await commit("old") };
    await git("checkout", "-q", "-b", "pr");
    await commit("pr");
    await git("checkout", "-q", "main");
    sha.base = await commit("base");
    await git("checkout", "-q", "-b", "merged");
    await git("merge", "-q", "--no-ff", "-m", "Merge pr into base", "pr");
    await git("checkout", "-q", "main");
    sha.newer = await commit("newer");

    const history = ["newer", "base", "old"];
    for (const [i, name] of history.entries()) {
      const reachable = history.slice(i).map((n) => `${sha[n]}\n`);
      writeFileSync(join(stub, `commits-${sha[name]}`), reachable.join(""));
      if (runs[name]) writeFileSync(join(stub, `run-${sha[name]}`), `${runs[name]}\n`);
    }
    writeFileSync(join(stub, "newest"), `${runs.newer ?? runs.base ?? runs.old}\n`);

    const checkout = join(root, "checkout");
    await git("clone", "-q", "--depth", "1", "--branch", "merged", `file://${repo}`, checkout);
    // -e: Actions runs a step with `bash -e`.
    const { stdout } = await exec("sh", ["-e", "-c", step.run], {
      cwd: checkout,
      env,
      timeout: 30_000,
    });
    const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : null);
    return {
      picked: read(join(checkout, "base", "summary.json")),
      failed: read(join(stub, "failed")),
      stdout,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("the baseline is the run of the commit the PR was merged into, not a newer one", async () => {
  const { picked, stdout } = await pickBaseline({ old: 101, base: 102, newer: 103 });
  assert.equal(picked, "102");
  assert.match(stdout, /run 102\b/, "the log names the run");
});

test("a base commit with no successful run falls back to the nearest earlier one", async () => {
  const { picked } = await pickBaseline({ old: 101, newer: 103 });
  assert.equal(picked, "101");
});

test("only a newer commit has a run: no baseline", async () => {
  const { picked, stdout } = await pickBaseline({ newer: 103 });
  assert.equal(picked, null);
  assert.match(stdout, /no baseline/);
});

for (const call of ["commits", "runs", "download"]) {
  test(`a failed ${call} call means no baseline, not another commit's, and the step passes`, async () => {
    const { picked, failed, stdout } = await pickBaseline({ old: 101, base: 102 }, call);
    assert.equal(failed, `${call}\n`, "the call was made once and not retried on another commit");
    assert.equal(picked, null);
    assert.match(stdout, /no baseline/);
  });
}
