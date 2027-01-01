/**
 * Decides which rows one PR file's gate runs, in what order, and which containers it starts for them.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  changedStartFields,
  hostAccess,
  serviceNoTests,
  serviceTestCommand,
  withComposeMounts,
} from "./archetypes.js";
import {
  type ArchetypeRegistry,
  containerOf,
  healthEndpointOf,
  IDLE_SERVICE_TYPES,
} from "./config.js";
import { coverageDetail } from "./gate_coverage.js";
import { gateExec, hostFailure } from "./gate_exec.js";
import { cellsOf, type GateResult, passTable, type TableRow } from "./gate_files.js";
import {
  groupCheck,
  inStandardsTree,
  LOCKFILES,
  mergeCheck,
  pushCheck,
  relocked,
  repoCheck,
  revertAloneCheck,
  testsPushRow,
  treeOrNone,
  uncommittedDiff,
  warnBehindBase,
} from "./gate_git.js";
import {
  coveredRows,
  fragmentTouched,
  LOCKFILE,
  lockfileTouched,
  mappingFor,
  mapTouched,
  unmappedFiles,
} from "./gate_mapping.js";
import { type GateRunInput, gateRowLog } from "./gate_row_log.js";
import {
  commandsSha,
  DEFAULT_TEST_TIMEOUT_S,
  gatePassPath,
  type PassState,
  pastVersionBumps,
  readGatePass,
  readGateRows,
  recordGateStop,
  touchExecMarker,
} from "./gate_state.js";
import { GATE_COMPOSE_FILE } from "./generate.js";
import { groupOf } from "./issue_tracker.js";
import {
  countFolds,
  FOLD_ADVICE,
  fetchBase,
  handRebaseSteps,
  mergesFromBase,
} from "./pr_common.js";
import { type Deps, readEnv } from "./pr_deps.js";
import {
  inWorktreeCopy,
  RegenerateDropped,
  regenerateEntry,
  regenerateRebased,
} from "./pr_regenerate.js";
import { type PrFile, type Run, reason, statusOf } from "./pr_state.js";
import { FRAGMENT_REL, type MergedRegistry } from "./registry_sync.js";
import { serviceStarts } from "./scheduler_state.js";
import { getServicePort } from "./slots.js";
import { shellQuote } from "./tool_bins.js";
import { repoDir, repoRel } from "./workspace_layout.js";
import { loadConfigFile, readAutonomous } from "./workspace_prompts.js";

// ponytail: reads changesets' wording, since its status exits 0 either way; another release tool never matches and waits for a tag.
const nothingToBump = (out: string): boolean =>
  /NO packages to be bumped/.test(out) && !/\bPackages to be bumped at \w+:/.test(out);

export async function gateChecks(
  ws: string,
  file: PrFile,
  deps: Deps,
  started: string[],
  recreated: string[],
  // SW-316: the lint and test rows only, on the uncommitted tree, so implement sees container-only failures.
  testsOnly = false,
  rebase = false,
  run: string,
  reuse = false,
  pass: PassState = {},
  leftUp: string[] = [],
): Promise<GateResult> {
  const input: GateRunInput = {
    ws,
    file,
    deps,
    run,
    started,
    leftUp,
    testsOnly,
    stopLeftUp: (svc) => stopLeftUp(svc),
  };
  const rows = gateRowLog(input);
  const { add, began, checks, done, flags, lowOnMemory, push, putOff, tableRows, turnStops } = rows;
  const { DOCKER_RERUN, dockerCause, startFailed, startOrPutOff, startTimed } = rows;
  const execCheck = gateExec(input, rows);

  const dir = repoDir(ws, file.dir);
  const base = String(file.fm["base"] ?? "main");
  const cfg = loadConfigFile(ws, null);
  const feature = String(cfg["feature"] ?? readEnv(ws, "FEATURE")).trim();
  if (!testsOnly) {
    const manual: TableRow[] = [];
    const table = passTable(file.body, manual);
    add(
      "acceptance",
      table === null,
      table
        ? `PR file ${table}`
        : `all PASS${manual.length ? `; MANUAL, for the reviewer: ${manual.map((r) => cellsOf(r.row)[0]).join("; ")}` : ""}`,
    );
    add("approved", statusOf(file) === "approved", `status: ${statusOf(file)}`);
    add("repo", ...(await repoCheck(ws, repoDir(ws, file.dir), file, deps)));
    const wsCfg = loadConfigFile(ws, null);
    if (groupOf(wsCfg).length) {
      add("merge", true, await mergeCheck(dir, file, deps));
      add("group", true, await groupCheck(ws, wsCfg, file, deps));
    }
    // exercise.md is a file read too, so a malformed table fails before the tests (SW-286).
    tableRows(false);
    const branch = String(file.fm["branch"] ?? "") || "HEAD";
    // A diff that fails is the tests row's to report, below.
    const range = `origin/${base}...HEAD`;
    const sent = await deps.run("git", ["-C", dir, "diff", "--name-only", range]);
    const push = await pushCheck(dir, branch, sent.stdout.split("\n"), deps);
    add("push", push.ok, push.detail);
    // SW-669: a stale origin/<base> hides a conflict until the PR is open; rebasing before the first push needs no force-push.
    // A fixture whose origin is not local never reaches it (SW-381): count against the ref it has.
    const fetched = push.skipped
      ? { code: 0, stdout: "", stderr: "" }
      : await fetchBase(dir, base, deps);
    const behind = fetched.code
      ? fetched
      : await deps.run("git", ["-C", dir, "rev-list", "--count", `HEAD..origin/${base}`]);
    const count = Number(behind.stdout.trim() || 0);
    const commits = `${count} commit${count === 1 ? "" : "s"} behind origin/${base}`;
    // A pushed branch can't be rebased without a force-push, so it never blocks a rerun or an open PR.
    const pushed =
      count > 0 &&
      branch !== "HEAD" &&
      (
        await deps.run("git", [
          "-C",
          dir,
          "rev-parse",
          "--verify",
          "-q",
          `refs/remotes/origin/${branch}`,
        ])
      ).code === 0;
    // SW-191: base commits in files this branch touches made a spec or test route stale mid-run. Warns only.
    const names = async (range: string) => {
      const r = await deps.run("git", ["-C", dir, "diff", "--name-only", range]);
      return r.code ? [] : r.stdout.split("\n").filter(Boolean);
    };
    const theirs = count > 0 ? new Set(await names(`HEAD...origin/${base}`)) : new Set<string>();
    const overlap = theirs.size
      ? (await names(`origin/${base}...HEAD`)).filter((f) => theirs.has(f))
      : [];
    const changedToo = overlap.length
      ? `; origin/${base} also changed ${overlap.join(", ")} — `
      : "";
    const also =
      changedToo &&
      `${changedToo}rebase onto origin/${base}, recheck the spec and tests that name them, rerun`;
    const status = await deps.run("git", ["-C", dir, "status", "--porcelain"]);
    // SW-857: unpushed, so a rebase needs no force-push; the rows below then test the rebased HEAD.
    // Only this workspace's own checked-out branch, and only when nothing above already failed the gate.
    const canRebase =
      behind.code === 0 &&
      count > 0 &&
      !pushed &&
      status.code === 0 &&
      !status.stdout.trim() &&
      checks.every((c) => c.ok) &&
      branch !== "HEAD" &&
      file.dir === path.basename(file.dir) &&
      (await deps.run("git", ["-C", dir, "rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim() ===
        branch;
    // SW-1415: `pr gate` asks whether `pr open`'s rebase would apply, moving no ref, index or file.
    // shortcut: merge-tree checks the final trees, not each replayed commit; a middle-commit conflict then fails at `pr open`'s rebase, which aborts safely.
    const clean =
      !rebase &&
      canRebase &&
      (
        await deps.run("git", [
          "-C",
          dir,
          "merge-tree",
          "--write-tree",
          "--no-messages",
          `origin/${base}`,
          "HEAD",
        ])
      ).code === 0;
    // Before the rebase: a rerun after a kill finds the branch up to date and would skip the regenerate (SW-1279).
    if (rebase && canRebase && lowOnMemory()) return done();
    let unmerged: string[] = [];
    let rebased: Awaited<ReturnType<Run>> | null = null;
    if (rebase && canRebase) {
      // The copy has no origin/ refs.
      const onto = await deps.run("git", ["-C", dir, "rev-parse", `origin/${base}`]);
      // SW-1586: in a copy, since `rebase --abort` here would erase an edit made since the status check above.
      rebased = await inWorktreeCopy(ws, dir, undefined, deps, async ({ tryGit, land }) => {
        const r = await tryGit("rebase", "-q", "--no-update-refs", onto.stdout.trim());
        if (r.code)
          unmerged = (await tryGit("diff", "--name-only", "--diff-filter=U")).stdout
            .split("\n")
            .filter(Boolean);
        else await land("the rebase ran");
        return r;
      }).catch((e: Error) => ({ code: 1, stdout: "", stderr: e.message }));
    }
    // SW-987: a clean rebase line-merges a generated file both sides changed and can leave it stale.
    const attrs =
      (rebased?.code === 0 || clean) && overlap.length
        ? await deps.run("git", ["-C", dir, "check-attr", "linguist-generated", "--", ...overlap])
        : null;
    const generated = attrs?.code
      ? []
      : (attrs?.stdout ?? "")
          .split("\n")
          .map((l) => /^(.*): linguist-generated: (?:set|true)$/.exec(l)?.[1])
          .filter((f): f is string => Boolean(f));
    // SW-1279: a lockfile is linguist-generated too, but `regenerate:` does not write it.
    const regen =
      generated.length && !generated.some((f) => LOCKFILES.test(f))
        ? regenerateEntry(file.dir, deps)
        : undefined;
    let regenerated = "";
    let notRegenerated = "";
    let undone = "";
    if (regen && rebased) {
      const container = containerOf(feature, regen[0]);
      let up = false;
      const at = async (ref: string) =>
        (await deps.run("git", ["-C", dir, "rev-parse", ref])).stdout.trim();
      const [rebasedTo, before] = [await at("HEAD"), await at("ORIG_HEAD")];
      try {
        const ps = await deps.run("docker", ["ps", "--format", "{{.Names}}\t{{.State}}"]);
        touchExecMarker(ws);
        // Up or not: its setup one-shot reinstalls for the rebased lockfile before the build runs.
        await startTimed(ws, feature, regen[0]);
        up = true;
        if (!ps.stdout.split("\n").some((l) => l.split("\t")[0] === container))
          started.push(container);
        const files = await regenerateRebased(ws, dir, `origin/${base}`, container, regen, deps);
        regenerated = `; both sides changed generated ${generated.join(", ")}: ran ${regen[0]}'s regenerate:, ${files.length ? `amended ${files.join(", ")} into the commit that last touched each` : "no diff"}`;
      } catch (e) {
        // A rerun on the rebased branch would find it up to date and skip this, so a failure that may pass
        // later undoes the rebase. --keep: an edit made during the wait survives. A commit made meanwhile stays.
        if (
          (!up || e instanceof RegenerateDropped) &&
          (await at("HEAD")) === rebasedTo &&
          (await deps.run("git", ["-C", dir, "reset", "-q", "--keep", before])).code === 0
        )
          undone = up
            ? `the regenerate of ${generated.join(", ")} did not finish`
            : `${regen[0]} did not start to regenerate ${generated.join(", ")}`;
        if (undone) await startFailed(`${up ? "regenerate" : "start"} ${regen[0]}`, e);
        else
          notRegenerated = `. \`pr open\` could not regenerate it: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    const current = !generated.length || Boolean(regenerated) || Boolean(clean && regen);
    let conflict = "";
    if (rebased?.code)
      conflict =
        `${commits}; auto-rebase onto origin/${base} ` +
        (unmerged.length
          ? `conflicts in ${unmerged.join(", ")}`
          : `failed: ${(rebased.stderr || rebased.stdout).trim()}`) +
        ` — aborted, branch unchanged.${unmerged.length ? `\n${handRebaseSteps(repoRel(ws, file.dir), base)}\nThen rerun the tests and the gate.` : ""}`;
    add(
      "base",
      behind.code === 0 && (count === 0 || pushed || ((rebased?.code === 0 || clean) && current)),
      behind.code
        ? `cannot check against origin/${base}: ${(behind.stderr || behind.stdout).trim()}`
        : pushed
          ? `${commits}; ${branch} is already pushed, so \`pr watch\` flags a conflict; after a rebase \`werkmeister pr push\` force-pushes it with a lease (rule 5)${also}`
          : undone
            ? `${commits}; not run — fix the rows above first: ${undone}, so the rebase was undone`
            : !current
              ? `${rebased ? `rebased onto origin/${base} (was ${commits})` : `${commits} — \`git -C ${repoRel(ws, file.dir)} rebase --no-update-refs origin/${base}\``}; both sides changed generated ${generated.join(", ")}: regenerate it with the repo's generator (\`.werkmeister/werkmeister-context.md\` names it), amend it into its ticket's commit, then rerun (rule 5)${notRegenerated}`
              : rebased?.code === 0
                ? `rebased onto origin/${base} (was ${commits})${regenerated}; the rows below check the rebased branch${changedToo && `${changedToo}recheck the spec and tests that name them`}${relocked(theirs, base)}`
                : clean
                  ? `${commits}; it rebases with no conflict, so \`werkmeister pr open\` rebases it${regen ? `, regenerates ${generated.join(", ")}` : ""} and reruns the tests on the result; the tests below run on HEAD as is${changedToo && `${changedToo}recheck the spec and tests that name them`}`
                  : conflict ||
                    (count
                      ? `${commits} — \`git -C ${repoRel(ws, file.dir)} rebase --no-update-refs origin/${base}\` (keeps one commit per ticket), rerun the tests, then rerun; \`werkmeister pr open\` does this rebase by itself when it applies cleanly${also}${canRebase && !rebase ? `\n${handRebaseSteps(repoRel(ws, file.dir), base)}` : ""}`
                      : `up to date with origin/${base}`),
    );
    if (behind.code === 0) {
      const merges = await mergesFromBase(dir, base, deps.run);
      add(
        "merges",
        merges === 0,
        merges === null
          ? `cannot count merge commits in origin/${base}..HEAD`
          : merges
            ? `${merges} merge commit${merges === 1 ? "" : "s"} in origin/${base}..HEAD — a rebase merge queue replays only non-merge commits, so a conflict a merge resolved comes back. ` +
              `Rebase instead: \`git -C ${repoRel(ws, file.dir)} rebase --no-update-refs origin/${base}\` (rule 5), rerun the tests, then rerun`
            : "no merge commits",
      );
    }
    add(
      "clean",
      status.code === 0 && status.stdout.trim() === "",
      status.code
        ? status.stderr.trim()
        : status.stdout.trim()
          ? `uncommitted:\n${status.stdout.trimEnd()}`
          : "clean",
    );
    // These rows take seconds; lint and the tests can take ten minutes cold (SW-150, SW-364).
    if (checks.some((c) => !c.ok)) {
      add("tests", false, "not run — fix the rows above first");
      return { ...done(), ok: false };
    }
  }
  if (testsOnly) await warnBehindBase(ws, file, dir, base, deps);
  // SW-1459: an unfolded fixup fails the revert row after ten minutes of tests, with the wrong advice.
  const folds = await countFolds(dir, `origin/${base}`, deps);
  if (folds) {
    add("fixups", false, FOLD_ADVICE(folds));
    add("tests", false, "not run — fix the rows above first");
    return { ...done(), ok: false };
  }

  // Outside the block above, so `pr gate --tests` in the stage that commits catches it (SW-1139).
  if (groupOf(loadConfigFile(ws, null)).length)
    add("revert", ...(await revertAloneCheck(dir, base, deps)));
  // SW-1397: a table check stops the rows, as in the full gate (pr-rules rule 3); the revert row does not.
  if (testsOnly) {
    tableRows(true);
    if (checks.some((c) => !c.ok && (c.name === "exercise" || c.name === "review"))) {
      add("tests", false, "not run — fix the rows above first");
      return { ...done(), ok: false };
    }
  }

  // The shared registry holds main's fragment; a branch that renames packages
  // must be tested with its own `test:` filters and path mappings (SW-25).
  let services = deps.services;
  let archetypes = deps.archetypes;
  let repo = deps.repos[file.dir] ?? {};
  let own: MergedRegistry | null = null;
  try {
    own = deps.branchRegistry(file.dir, dir);
    if (own) {
      services = own.services;
      archetypes = own.archetypes as ArchetypeRegistry;
      repo = own.repos[file.dir] ?? {};
    }
  } catch (e) {
    add("registry", false, `branch fragment: ${e instanceof Error ? e.message : String(e)}`);
  }

  const local = new Set(
    String(cfg["services"] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const ps = async () =>
    (await deps.run("docker", ["ps", "--format", "{{.Names}}\t{{.State}}"])).stdout
      .split("\n")
      .map((l) => l.trim().split("\t"))
      .filter(([name]) => name);
  const listed = await ps();
  // `docker ps` lists paused containers too: they stay in `running` (their ports are held) but are no ✓ (SW-391).
  const running = new Set(listed.map(([name]) => name));
  const upBefore = new Set([...running].filter((c) => !leftUp.includes(c)));
  const paused = new Set(listed.filter(([, state]) => state === "paused").map(([name]) => name));
  // SW-1070: a start that waited for capacity stops the containers read above while it waits (SW-675),
  // and they stay stopped when it gives up; a row run in one fails and blames an outside stop.
  const dropStopped = async () => {
    if (!flags.released) return;
    const now = new Set((await ps()).map(([name]) => name));
    for (const c of [...running]) if (!now.has(c)) running.delete(c);
  };
  // compose.yml is rendered from the machine registry, which can still carry ids the
  // branch has renamed (SW-87); containers and on-demand starts use its ids.
  const machineRepo = deps.repos[file.dir] ?? {};
  const rendered = (machineRepo["services"] ?? []) as string[];
  const containerFor = (svc: string): string | null => {
    const own = containerOf(feature, svc);
    if (running.has(own)) return own;
    // Every container of a repo mounts the same worktree at /app with its node_modules.
    const sibling = [...((repo["services"] ?? []) as string[]), ...rendered]
      .map((s) => containerOf(feature, s))
      .find((c) => running.has(c));
    return sibling ?? null;
  };
  /** *svc*'s container is up by this gate's own start, with what compose started beside it (a database). */
  const startedHere = async (svc: string) => {
    const [own, ...beside] = serviceStarts(ws, svc).map((s) => containerOf(feature, s));
    running.add(own);
    const now = beside.length ? (await ps()).map(([name]) => name) : [];
    for (const c of [own, ...beside.filter((b) => now.includes(b) && !upBefore.has(b))])
      if (!started.includes(c)) started.push(c);
  };
  /** Stop *containers*, all of them this command's own starts, to make room for *svc* (SW-1640). */
  const stopForRoom = async (containers: string[], svc: string) => {
    const now = new Set((await ps()).map(([name]) => name));
    const mine = [...new Set(containers)].filter((c) => now.has(c));
    if (!mine.length) return;
    turnStops.push(...mine);
    recordGateStop(ws, turnStops, began);
    const stop = await deps.run("docker", ["stop", ...mine]);
    const list = mine.join(", ");
    add(
      "containers",
      true,
      stop.code
        ? `could not stop ${list} to make room for ${svc} — ${stop.stderr.trim()}`
        : `stopped ${list} to make room for ${svc}`,
    );
    if (stop.code) return;
    for (const held of [started, leftUp])
      held.splice(0, held.length, ...held.filter((c) => !mine.includes(c)));
    for (const c of mine) running.delete(c);
  };
  /** Stop what earlier worktrees' gates left up, but not what this repo's own rows use. */
  const stopLeftUp = async (svc: string) => {
    const used = [...((repo["services"] ?? []) as string[]), ...rendered]
      .flatMap((s) => serviceStarts(ws, s))
      .map((s) => containerOf(feature, s));
    await stopForRoom(
      leftUp.filter((c) => !used.includes(c)),
      svc,
    );
  };

  // Fails before any test runs: a start that hits a bound port fails ten minutes late otherwise (SW-173).
  const portsFree = async (svcs: string[]): Promise<boolean> => {
    const clash = svcs.length ? await deps.portHolders(ws, feature, svcs) : [];
    if (!clash.length) return true;
    add(
      "ports",
      false,
      `${clash.map((c) => `port ${c.port} held by ${c.holder}`).join("; ")} — free them, then rerun`,
    );
    add("tests", false, "not run — a port this workspace starts on is taken");
    return false;
  };

  // One merge-base per gate for the diff and both base-file lookups, so a fix to it reaches all three (SW-724).
  let mergeBase: ReturnType<Run> | undefined;
  const mergeBaseOnce = () =>
    (mergeBase ??= deps.run("git", ["-C", dir, "merge-base", `origin/${base}`, "HEAD"]));
  /** *rel*'s text at the merge-base with origin/<base>, or null when it has none or git fails. */
  const baseText = async (rel: string): Promise<string | null> => {
    const mb = await mergeBaseOnce();
    if (mb.code) return null;
    const show = await deps.run("git", ["-C", dir, "show", `${mb.stdout.trim()}:${rel}`]);
    return show.code ? null : show.stdout;
  };
  const diff = testsOnly
    ? await uncommittedDiff(dir, await mergeBaseOnce(), deps)
    : await deps.run("git", ["-C", dir, "diff", "--name-only", `origin/${base}...HEAD`]);
  if (diff.code !== 0) {
    add("tests", false, `cannot diff against origin/${base}: ${diff.stderr.trim()}`);
  }
  const diffed = diff.code === 0 ? diff.stdout.split("\n").filter(Boolean) : [];
  if (testsOnly && diffed.length) push(await testsPushRow(dir, file, diffed, deps));
  // The repo's own fragment maps to what its rendered entries change, not to every service (SW-573).
  // Against the diff's own base, not the machine registry, which `registry --from` may have synced from this branch.
  const baseRegistry = async (): Promise<MergedRegistry | null> => {
    const text = await baseText(FRAGMENT_REL);
    if (text === null) return null;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gate-base-"));
    try {
      fs.mkdirSync(path.dirname(path.join(tmp, FRAGMENT_REL)));
      fs.writeFileSync(path.join(tmp, FRAGMENT_REL), text);
      return deps.branchRegistry(file.dir, tmp);
    } catch {
      return null;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  };
  const before =
    own && diffed.includes(FRAGMENT_REL) && mappingFor(FRAGMENT_REL, repo) === undefined
      ? await baseRegistry()
      : null;
  // No base fragment (new, or unreadable): the file stays unmapped and every service runs.
  const fragment = own && before ? fragmentTouched(file.dir, diffed, own, before) : null;
  // The lockfile maps to the importers its diff changes, not to every service (SW-696).
  // Against the worktree's copy: the gate's containers bind-mount the worktree, not HEAD.
  const lockChange = async () => {
    const text = await baseText(LOCKFILE);
    if (text === null) return null;
    try {
      return lockfileTouched(text, fs.readFileSync(path.join(dir, LOCKFILE), "utf8"));
    } catch {
      return null;
    }
  };
  // No base lockfile, or either side unreadable: the file stays unmapped and every service runs.
  const lock =
    diffed.includes(LOCKFILE) && mappingFor(LOCKFILE, repo) === undefined
      ? await lockChange()
      : null;
  const files = diffed.filter(
    (f) => !(fragment && f === FRAGMENT_REL) && !(lock && f === LOCKFILE),
  );
  // An importer maps like a file under it, so the root importer `.` touches every service.
  const importerFile = (i: string) => path.posix.join(i, "package.json");
  const lockImporters = lock && !lock.all ? lock.importers : [];
  const lockServices = mapTouched(lockImporters.map(importerFile), repo);
  // Named like an unmapped file (SW-563), so the importer gets mapped rather than every service started again.
  const lockUnmapped = lockImporters.filter((i) => mappingFor(importerFile(i), repo) === undefined);
  const touched =
    fragment?.all || lock?.all
      ? [...((repo["services"] ?? []) as string[])].sort()
      : [
          ...new Set([...mapTouched(files, repo), ...(fragment?.services ?? []), ...lockServices]),
        ].sort();
  const skips = { ...((file.fm["skip_tests"] ?? {}) as Record<string, unknown>) };
  if (fragment)
    add(
      "tests",
      true,
      fragment.all
        ? `every service: ${FRAGMENT_REL} changes ${fragment.all}`
        : `fragment: ${FRAGMENT_REL} changes ${fragment.services.join(", ") || "no service entry"}`,
    );
  if (lock)
    add(
      "tests",
      true,
      lock.all
        ? `every service: ${LOCKFILE} changes ${lock.all}`
        : lockUnmapped.length
          ? `every service: ${LOCKFILE} changes importer ${lockUnmapped.join(", ")}, which no path_mappings or no_service_paths entry covers`
          : `lockfile: ${LOCKFILE} changes importers ${lock.importers.join(", ") || "none"} → ${lockServices.join(", ") || "no service"}`,
    );
  const unmapped = unmappedFiles(files, repo);
  const unmappedList = `${unmapped.slice(0, 5).join(", ")}${unmapped.length > 5 ? ", …" : ""}`;
  // Nothing touched yet unmapped files: the repo has no services to map to
  // (no `repos:` entry), so zero tests would run unannounced (SW-278).
  if (unmapped.length && !touched.length) {
    const why = reason(skips["tests"]);
    const docsOnly = !why && (await inStandardsTree(dir, unmapped, deps));
    add(
      "tests",
      Boolean(why) || docsOnly,
      why
        ? `skipped: ${why}`
        : docsOnly
          ? `docs only: ${file.dir} is a worktree of the standards tree, no tests to run`
          : `no service maps to ${unmappedList} — ` +
            `add a \`repos: { ${file.dir}: { services, path_mappings } }\` registry entry, or \`skip_tests: { tests: <reason> }\``,
    );
  } else if (unmapped.length) {
    // Name what made every service run, so the next such folder gets mapped, not started (SW-563).
    add(
      "tests",
      true,
      `every service: no path_mappings or no_service_paths entry for ${unmappedList}`,
    );
  }
  // Name what the diff left out, so a short gate isn't read as a skipped one (SW-450).
  const rest = touched.length
    ? ((repo["services"] ?? []) as string[]).filter((s) => !touched.includes(s))
    : [];
  if (rest.length) add("tests", true, `not touched, not run: ${rest.join(", ")}`);

  // SW-1197: the key a passing run records, and `pr open` matches before it runs any lint or test row.
  const commands = [
    `lint: ${repo["lint"] ?? ""}`,
    ...touched.map((s) => {
      const why = reason(skips[s]);
      const none = serviceNoTests(services[s]);
      const cmd = serviceTestCommand(s, services[s], archetypes) ?? "";
      return `${s}: ${why ? `skipped: ${why}` : none ? `no tests: ${none}` : cmd}`;
    }),
  ];
  const rev = async (ref: string) => {
    const r = await deps.run("git", ["-C", dir, "rev-parse", "--verify", "-q", ref]);
    return r.code ? "" : r.stdout.trim();
  };
  const tree = await treeOrNone(dir, deps);
  const baseSha = await rev(`origin/${base}`);
  if (tree && baseSha) {
    const key = {
      tree,
      base,
      base_sha: baseSha,
      commands,
      commands_sha256: commandsSha(commands),
    };
    pass.key = key;
    const note = (detail: string) => add("tests", true, detail);
    const was = reuse
      ? await pastVersionBumps(readGatePass(ws, file.dir), key, dir, deps, note)
      : null;
    const stale = !was
      ? null
      : was.base !== base || was.base_sha !== baseSha
        ? `origin/${base} moved`
        : was.tree !== tree
          ? "the files changed"
          : was.commands_sha256 !== key.commands_sha256
            ? "test commands changed"
            : null;
    if (was && !stale) {
      pass.reused = true;
      add(
        "tests",
        true,
        `reused the passing gate from ${was.at} (${was.by}): same files (tree ${tree.slice(0, 12)}), origin/${base} ${baseSha.slice(0, 12)}, same lint and test commands; ${path.relative(ws, gatePassPath(ws, file.dir))}`,
      );
    } else if (stale) add("tests", true, `rerunning — ${stale} since the recorded pass`);
  }
  pass.since = new Date(began).toISOString();
  const reused = Boolean(pass.reused);
  // SW-1626: the rows that passed in a run that ended `retry later` don't run again on the same key.
  if (pass.key && !reused) {
    const { key } = pass;
    const was = await pastVersionBumps(readGateRows(ws, file.dir), key, dir, deps, () => {});
    const same = (["tree", "base", "base_sha", "commands_sha256"] as const).every(
      (k) => was?.[k] === key[k],
    );
    pass.kept = was && same ? was.rows : {};
    if (was?.since && same) pass.since = was.since;
    const from = (at: string) =>
      `passed in the gate run of ${at}, which ended \`retry later\`: same files, base and commands`;
    for (const [row, at] of Object.entries(pass.kept)) {
      if (row === "lint") {
        repo = { ...repo, lint: undefined };
        add(row, true, `skipped: ${from(at)}`);
        continue;
      }
      const svc = row.slice("test ".length);
      // Its baseline row needs its container up, and may never have passed.
      const served = local.has(svc) && ["api", "web"].includes(services[svc]?.["type"] ?? "");
      if (served && !testsOnly) continue;
      if (!reason(skips[svc])) skips[svc] = `its test ${from(at)}`;
    }
  }

  const releaseRuns =
    repo["ship"] === "tag" && Boolean(repo["release_check"]) && !reason(file.fm["skip_release"]);

  // A branch id maps to the compose id that owns the same path.
  const toRendered = (s: string): string | undefined => {
    if (rendered.includes(s)) return s;
    // The service's own path first: a repo: block's paths (SW-450) come earlier in path_mappings, and the
    // machine registry may not know them (SW-498).
    const ownPath = String(services[s]?.["path"] ?? "").replace(/^\/+|\/+$/g, "");
    // A list mapping (SW-1087) names no one owner, so only a one-service path renames.
    const paths = Object.entries(repo["path_mappings"] ?? {})
      .filter(([, name]) => name === s)
      .map(([at]) => at)
      .sort((a, b) => Number(b === ownPath) - Number(a === ownPath));
    return paths
      .map((at) => machineRepo["path_mappings"]?.[at])
      .find((id): id is string => typeof id === "string");
  };
  const repoServices = (repo["services"] ?? []) as string[];
  const repoContainer = () =>
    touched.map(containerFor).find(Boolean) ?? containerFor(repoServices[0] ?? "");
  // An earlier start failed on capacity that has since freed; this one runs the rows (SW-552).
  const clearEarlierStart = (svc: string) => {
    const earlier = checks.find((c) => c.name === `start ${svc}` && !c.ok);
    if (earlier) {
      earlier.ok = true;
      earlier.detail = `started on the second attempt (first: ${earlier.detail})`;
    }
  };
  // SW-1602: *svc*'s own failed start, unless a rerun may fix it: `add` would blame another service's capacity wait.
  const startError = (svc: string): string | null => {
    const own = `start ${toRendered(svc) ?? svc}`;
    const start = checks.find((c) => c.name === own && !c.ok && !c.retry);
    return start
      ? `not run: its container could not start: ${start.detail.split("\n")[0]} (see the start row)`
      : null;
  };
  // Running containers come from compose.yml, rendered from the machine registry; a
  // touched service whose branch settings render differently runs from compose.gate.yml (SW-118).
  let changed: string[] = [];
  if (own && !reused)
    try {
      // A skip_tests service runs no row, so its branch settings need no container either (SW-734).
      changed = deps
        .gateCompose(ws, feature, services)
        .filter((s) => touched.includes(s) && !reason(skips[s]));
    } catch (e) {
      add("containers", false, `branch compose: ${e instanceof Error ? e.message : String(e)}`);
    }
  // SW-891: an agent's gate in an autonomous workspace never starts a host-mounted service with the branch's
  // start fields. SW-854's allow rules can't stop it: they are written before the agent edits the fragment.
  // An agent's shell has CLAUDECODE; the daemon (MCP, pane) and wrappers have no TTY. A person's terminal has one.
  const refused = new Set<string>();
  // SW-627: the repo rows (format, lint, release_check) the branch rewrites, and the containers that must not run them.
  const rewritten = new Set<string>();
  const hostMounted = new Set<string>();
  const notHere = `it mounts the docker socket, the werkmeister home or a workspaces root, and this gate did not run in a person's terminal — run \`werkmeister pr gate\` yourself, in a terminal outside Claude Code`;
  if (readAutonomous(ws) && (process.env["CLAUDECODE"] || !process.stdin.isTTY)) {
    // Branch-only ids too, so a new service's `${WORKSPACE}` mounts are resolved before the check.
    const mounted = withComposeMounts({ ...services, ...deps.services }, ws, services);
    for (const svc of changed) {
      const fields = changedStartFields(deps.services, services, svc);
      if (!fields.length || !hostAccess(mounted[svc], ws)) continue;
      refused.add(svc);
      add(`start ${svc}`, false, `not started with the branch's ${fields.join(", ")}: ${notHere}`);
    }
    // SW-627: a rewritten `test:` changes no compose field, so every touched service is checked, not only `changed`.
    // A reused pass is the same files and commands a person's terminal gated, so nothing branch-supplied runs here (SW-1197).
    for (const svc of reused ? [] : touched) {
      // No skip_tests exception: a branch-rewritten `test:` is refused even for a skipped service.
      if (refused.has(svc) || !hostAccess(mounted[svc], ws)) continue;
      const branchCmd = serviceTestCommand(svc, services[svc], archetypes);
      if (branchCmd === serviceTestCommand(svc, deps.services[svc], deps.archetypes)) continue;
      refused.add(svc);
      add(`test ${svc}`, false, `not run with the branch's test: command: ${notHere}`);
    }
    for (const s of Object.keys(mounted))
      if (hostAccess(mounted[s], ws)) hostMounted.add(containerOf(feature, s));
    for (const key of ["format", "lint", "release_check"] as const)
      if (String(repo[key] ?? "") !== String(machineRepo[key] ?? "")) rewritten.add(key);
    changed = changed.filter((s) => !refused.has(s));
  }
  /** SW-627: a failed row instead of the branch's rewritten *key* in a host-mounted *container*. */
  const refuseRow = (row: string, key: string, container: string): boolean => {
    if (!rewritten.has(key) || !hostMounted.has(container)) return false;
    // Release runs under a reused pass too, and `pr gate --tests` never ran it, so only a person's `pr open` gets past.
    const msg = key === "release_check" ? notHere.replace("pr gate", "pr open") : notHere;
    add(row, false, `not run with the branch's ${key}: command: ${msg}`);
    return true;
  };

  // A refused one gets no container or row: a compose.yml start would clear its failed row (SW-891).
  const withCommand = touched.filter(
    (s) =>
      !reused &&
      !reason(skips[s]) &&
      !refused.has(s) &&
      serviceTestCommand(s, services[s], archetypes),
  );
  const covers = coveredRows(
    Object.fromEntries(
      withCommand.map((s) => [
        s,
        {
          cmd: serviceTestCommand(s, services[s], archetypes) ?? "",
          coveredBy: services[s]?.["test_covered_by"] as string | undefined,
        },
      ]),
    ),
  );
  // A local api/web service's baseline needs its own container, and a changed one starts from compose.gate.yml
  // anyway: covering either saves no start, and the changed one's branch settings would go untested (SW-808).
  for (const s of Object.keys(covers))
    if (
      changed.includes(s) ||
      (local.has(s) && ["api", "web"].includes(services[s]?.["type"] ?? ""))
    )
      delete covers[s];
  // Out of the release pick and the starts too, so a covered service's container never starts (SW-574).
  const tested = withCommand.filter((s) => !covers[s]);
  // A sibling can differ in image, toolchain and node_modules, so each test gets its own container (SW-336).
  const testedIds = [...new Set(tested.map(toRendered).filter((s): s is string => Boolean(s)))];
  // SW-1553: a service only an unmapped file reached, and whose secret this machine lacks, is skipped by name.
  const noSecret = new Map<string, string>();
  const mapped = new Set([
    ...mapTouched(
      [...files, ...lockImporters.map(importerFile)].filter((f) => mappingFor(f, repo)),
      repo,
    ),
    ...(fragment?.services ?? []),
  ]);
  const startFailedOrSkipped = async (svc: string, e: unknown) => {
    const ids = touched.filter((s) => toRendered(s) === svc);
    // A service this row covers counts too: skipping it would leave that one's change untested.
    const needed = touched.some(
      (s) => (ids.includes(s) || ids.includes(covers[s] ?? "")) && (local.has(s) || mapped.has(s)),
    );
    if ((e as { code?: string }).code !== "MISSING_SECRETS" || needed)
      return startFailed(`start ${svc}`, e);
    noSecret.set(svc, (e as Error).message.split("\n")[0]);
  };
  // False when its port is taken: the ports row is written and the gate stops.
  const startRepoContainer = async (prefer?: string): Promise<boolean> => {
    const all = [...touched.map(toRendered).filter((s): s is string => Boolean(s)), ...rendered];
    // Last resort: starting it, and the install it needs, is what skip_tests was to avoid (SW-734).
    const skipped = touched.filter((s) => reason(skips[s])).map(toRendered);
    const candidates = all.filter((s) => !skipped.includes(s) && !noSecret.has(s));
    // Lint and release are repo-wide, so any one container serves them; an
    // idle one only sleeps, where a web service would start its dev server.
    const pick =
      prefer ??
      candidates.find((s) => IDLE_SERVICE_TYPES.includes(deps.services[s]?.["type"] ?? "")) ??
      candidates[0] ??
      all[0];
    if (!pick) return true;
    if (!(await portsFree([pick]))) return false;
    touchExecMarker(ws);
    try {
      await startTimed(ws, feature, pick);
      await startedHere(pick);
      clearEarlierStart(pick);
    } catch (e) {
      await startFailedOrSkipped(pick, e);
    }
    return true;
  };

  if (lowOnMemory()) return done();

  let release: GateResult["release"];
  const runRelease = async (container: string): Promise<boolean> => {
    if (refuseRow("release", "release_check", container)) return false;
    const res = await execCheck("release", container, String(repo["release_check"]), 5);
    if (res.code === 0 && nothingToBump(res.stdout + res.stderr)) release = "none";
    return res.code === 0;
  };
  // SW-638: before any test container starts, so a missing changeset fails in seconds, not after
  // the tests. A paused container or a failed start leaves it for after the tests, as before.
  let setupRerun = false;
  if (!testsOnly && repo["ship"] === "tag" && repo["release_check"]) {
    const why = reason(file.fm["skip_release"]);
    if (why) add("release", true, `skipped: ${why}`);
    else {
      const up = [...testedIds, ...rendered].filter((s) => running.has(containerOf(feature, s)));
      // Not one compose.gate.yml recreates below: the check would see its old settings.
      const kept = up.find((s) => !changed.includes(s));
      let container: string | null = null;
      if (!up.length) {
        // A test's own container: the tests start it anyway, so a pass costs no extra one. Not one
        // that starts from compose.gate.yml below, which would then be recreated (SW-118).
        if (!(await startRepoContainer(testedIds.find((s) => !changed.includes(s)))))
          return { ...done(), ok: false };
        container = repoContainer();
      } else if (kept && !paused.has(containerOf(feature, kept))) {
        // Its setup one-shot first, so the check sees this branch's node_modules (SW-362, SW-541).
        touchExecMarker(ws);
        try {
          await startTimed(ws, feature, kept);
          setupRerun = true;
          container = containerOf(feature, kept);
        } catch {
          // Left for after the tests, whose own `up` re-runs it and reports a failure.
        }
      }
      if (container && !(await runRelease(container))) {
        add("tests", false, "not run — fix the rows above first");
        return { ...done(), ok: false };
      }
    }
  }

  if (own) {
    if (!(await portsFree(changed))) return { ...done(), ok: false };
    for (const svc of changed) {
      const container = containerOf(feature, svc);
      const wasRunning = running.has(container);
      // Before the start: a recreate that fails halfway still needs compose.yml's container back.
      if (wasRunning) recreated.push(svc);
      touchExecMarker(ws);
      try {
        // A running one is only recreated, in the room it already holds.
        if (wasRunning) await startTimed(ws, feature, svc, GATE_COMPOSE_FILE);
        else if (!(await startOrPutOff(feature, svc, GATE_COMPOSE_FILE))) continue;
        if (!wasRunning) await startedHere(svc);
      } catch (e) {
        await startFailed(`start ${svc}`, e, "with the branch's container settings: ");
      }
    }
  }

  const renamed = touched.filter((s) => toRendered(s) && toRendered(s) !== s);
  if (renamed.length)
    add(
      "registry",
      true,
      `compose.yml still names ${renamed.map((s) => `${s} as ${toRendered(s)}`).join(", ")} — ` +
        "resync the machine registry with `werkmeister registry`",
    );
  const ownStarts = testedIds.filter(
    (s) => !running.has(containerOf(feature, s)) && !putOff.has(s),
  );
  // Services whose startService call is skipped because a container is up; a recreated one was restarted
  // above, and one the release check started (SW-638) is the gate's own.
  const alreadyUp = testedIds
    .map((s) => [s, containerOf(feature, s)])
    .filter(([s, c]) => running.has(c) && !recreated.includes(s) && !started.includes(c))
    .map(([, c]) => c);
  if (!(await portsFree(ownStarts))) return { ...done(), ok: false };
  for (const svc of ownStarts) {
    touchExecMarker(ws);
    try {
      if (!(await startOrPutOff(feature, svc))) continue;
      await startedHere(svc);
      clearEarlierStart(svc);
    } catch (e) {
      await startFailedOrSkipped(svc, e);
    }
  }
  await dropStopped();

  const needsContainer =
    releaseRuns ||
    (Boolean(repo["lint"] || repo["format"]) && !reused) ||
    tested.some((s) => !toRendered(s));
  const serving = needsContainer ? repoServices.map(containerFor).find(Boolean) : null;
  // Not one this run started or recreated for the gate (SW-118): only a container left up counts.
  if (
    serving &&
    !started.includes(serving) &&
    !recreated.some((s) => containerOf(feature, s) === serving) &&
    !alreadyUp.includes(serving)
  )
    alreadyUp.push(serving);
  if (alreadyUp.length) {
    // A kept container's rows run only after its setup one-shot ran again: `up` of a running
    // service leaves it as is and re-runs the exited one-shot, whose install re-checks the
    // node_modules volume (SW-362), unless that install is current for its lockfile (SW-541).
    // An `up` above, even a failed one, already covered it.
    const kept = [...testedIds, ...repoServices].find((s) =>
      alreadyUp.includes(containerOf(feature, s)),
    );
    const upped = ownStarts.length || started.length || recreated.length;
    const frozen = alreadyUp.filter((c) => paused.has(c));
    const rerun = upped || frozen.length || setupRerun ? undefined : kept;
    if (rerun) {
      touchExecMarker(ws);
      try {
        await startTimed(ws, feature, rerun);
      } catch (e) {
        await startFailed(`start ${rerun}`, e);
      }
      await dropStopped();
    }
    const lost = alreadyUp.filter((c) => !running.has(c));
    const up = alreadyUp.filter((c) => running.has(c));
    if (lost.length)
      push({
        name: "containers",
        ok: false,
        detail: `${lost.join(", ")} stopped while a start above waited, so no row runs in it (see the start row)`,
        ...(flags.capacityShort || flags.dockerDropped ? { retry: true as const } : {}),
      });
    if (up.length)
      add(
        "containers",
        !frozen.length,
        frozen.length
          ? `kept (${up.join(", ")} already up; ${frozen.join(", ")} paused)`
          : `kept (${up.join(", ")} already running${rerun || setupRerun ? ", setup one-shot re-run unless current" : ""})`,
      );
  }
  if (needsContainer && !repoServices.some(containerFor) && !(await startRepoContainer()))
    return { ...done(), ok: false };

  // SW-1496: the agent runs `format:` once, but review and exercise edits after it failed lint here.
  const formatFiles = diffed.filter((f) => fs.existsSync(path.join(dir, f)));
  if (repo["format"] && !reused && formatFiles.length) {
    const container = repoContainer();
    if (!container)
      add("format", false, "no running container for this repo — run `werkmeister feature up`");
    else if (!refuseRow("format", "format", container)) {
      // Hashes, not `git status`: a file already dirty that the command rewrites again still counts.
      const hashes = () => deps.run("git", ["-C", dir, "hash-object", "--", ...formatFiles]);
      const was = await hashes();
      const quoted = formatFiles.map(shellQuote).join(" ");
      await execCheck(
        "format",
        container,
        // A function, so a `$&` or `$'` in a file name is not read as a replacement pattern.
        String(repo["format"]).replaceAll("{files}", () => quoted),
        15,
      );
      const now = await hashes();
      const row = checks[checks.length - 1];
      const after = now.stdout.split("\n");
      const rewrote =
        was.code || now.code
          ? []
          : was.stdout.split("\n").flatMap((h, i) => (h === after[i] ? [] : [formatFiles[i]]));
      if (row?.name === "format" && rewrote.length) {
        const list = rewrote.join(", ");
        if (testsOnly) {
          row.detail = `rewrote ${list}: left in the tree, commit them with the change\n${row.detail}`;
          // The rows below test the rewrite, so the pass is for its tree: a discarded rewrite reruns the gate.
          if (pass.key) pass.key.tree = await treeOrNone(dir, deps);
        } else {
          // The tree must be clean and committed here, so lint and tests on it would test the wrong commit.
          // shortcut: the row's gate.row event was already recorded ok; record rows after a post-check if the dashboard's per-row counts matter.
          row.ok = false;
          row.detail = `rewrote ${list}: amend them into the ticket's commit, then rerun\n${row.detail}`;
          add("tests", false, "not run — fix the rows above first");
          return { ...done(), ok: false };
        }
      }
    }
  }

  if (repo["lint"] && !reused) {
    const container = repoContainer();
    if (!container)
      add("lint", false, "no running container for this repo — run `werkmeister feature up`");
    else if (!refuseRow("lint", "lint", container)) {
      await execCheck("lint", container, repo["lint"], 15);
    }
  }

  const slot = Number(readEnv(ws, "WERKMEISTER_SLOT"));
  // Only a served endpoint has a baseline; the test check already proved a container ran the rest.
  const isServed = (s: string) => ["api", "web"].includes(services[s]?.["type"] ?? "");
  const probed = new Set<string>();
  /** The baseline rows not written yet; with *onlyUp*, those a turn is about to take the container from (SW-1640). */
  const baselines = async (onlyUp = false) => {
    if (testsOnly || reused) return;
    for (const svc of touched.filter((s) => local.has(s) && isServed(s) && !probed.has(s))) {
      const up = running.has(containerOf(feature, svc));
      if (onlyUp && !up) continue;
      probed.add(svc);
      const def = services[svc] ?? {};
      const why = reason(skips[svc]);
      if (why) {
        add(`baseline ${svc}`, true, `skipped: ${why}`);
        continue;
      }
      if (!up) {
        add(
          `baseline ${svc}`,
          false,
          startError(svc) ?? "container not running — run `werkmeister feature up`",
        );
        continue;
      }
      const port = getServicePort(slot, def["port_offset"] ?? 0);
      const health = healthEndpointOf(def);
      const what = health.startsWith("/")
        ? `GET http://localhost:${port}${health}`
        : `${health || "tcp"} localhost:${port}`;
      let r = await deps.probe(port, health);
      // SW-1590: a busy host or an idle page answers late once; a page that is down times out again.
      const retried = r.detail === "timeout";
      if (retried) r = await deps.probe(port, health);
      const detail = `${what} → ${r.detail}${retried ? ", retried once after timeout" : ""}`;
      // A daemon that dropped earlier in the run took this endpoint with it, back or not (SW-1606).
      if (!r.ok && (flags.dockerDropped || (await dockerCause())))
        push({
          name: `baseline ${svc}`,
          ok: false,
          detail: `${detail}\nDocker dropped during this gate. ${DOCKER_RERUN}`,
          retry: true,
        });
      else add(`baseline ${svc}`, r.ok, detail);
    }
  };

  /** Stop what this gate started, never what was up before it, then start the put-off *svc* (SW-1640). */
  const takeTurn = async (svc: string) => {
    await baselines(true);
    await stopForRoom([...started, ...leftUp], svc);
    const composeName = putOff.get(svc);
    touchExecMarker(ws);
    try {
      await startTimed(ws, feature, svc, composeName);
      await startedHere(svc);
      clearEarlierStart(svc);
    } catch (e) {
      if (composeName)
        await startFailed(`start ${svc}`, e, "with the branch's container settings: ");
      else await startFailedOrSkipped(svc, e);
    }
    await dropStopped();
  };
  const turnOf = (svc: string) => [svc, toRendered(svc)].find((id) => id && putOff.has(id));
  const inOrder = [
    ...touched.filter((s) => !turnOf(s)),
    ...[...putOff.keys()].flatMap((id) => touched.filter((s) => turnOf(s) === id)),
  ];
  const turnsTaken = new Set<string>();

  for (const svc of reused ? [] : inOrder) {
    // A refused one's row would test compose.yml's container, not the branch's (SW-891).
    if (covers[svc] || refused.has(svc)) continue;
    const turn = turnOf(svc);
    if (turn && !turnsTaken.has(turn)) {
      turnsTaken.add(turn);
      await takeTurn(turn);
    }
    const cmd = serviceTestCommand(svc, services[svc], archetypes);
    const why = reason(skips[svc]);
    const noTests = serviceNoTests(services[svc]);
    if (noTests) {
      add(`test ${svc}`, true, `skipped: registry says no tests: ${noTests}`);
      continue;
    }
    // SW-1437: an approved skip holds whether its container is up or down, here and on the baseline row.
    if (why) {
      add(`test ${svc}`, true, `skipped: ${why}`);
      continue;
    }
    if (!cmd) {
      add(
        `test ${svc}`,
        false,
        "no test command registered — add `test:` to its registry entry, or `skip_tests: { " +
          svc +
          ": <reason> }`",
      );
      continue;
    }
    const own = toRendered(svc);
    const secret = own && noSecret.get(own);
    if (secret) {
      add(`test ${svc}`, true, `skipped: no changed file and no secret here (${secret})`);
      continue;
    }
    // Only a service compose.yml doesn't define falls back to a sibling's container.
    const container = own
      ? running.has(containerOf(feature, own))
        ? containerOf(feature, own)
        : null
      : containerFor(svc);
    if (!container) {
      add(
        `test ${svc}`,
        false,
        startError(svc) ?? "no running container for this repo — run `werkmeister feature up`",
      );
      continue;
    }
    // SW-1168: a service the branch renames or adds runs in another service's container, whose mounts the SW-627 check above never saw.
    const machineId = own ?? svc;
    if (
      hostMounted.has(container) &&
      cmd !== serviceTestCommand(machineId, deps.services[machineId], deps.archetypes)
    ) {
      add(`test ${svc}`, false, `not run with the branch's test: command: ${notHere}`);
      continue;
    }
    const set = services[svc]?.["test_timeout"];
    if (set !== undefined && !(Number.isInteger(set) && (set as number) >= 1)) {
      add(
        `test ${svc}`,
        false,
        `test_timeout: ${JSON.stringify(set)} in the registry is not a whole number of seconds ≥ 1`,
      );
      continue;
    }
    await execCheck(
      `test ${svc}`,
      container,
      cmd,
      15,
      hostFailure,
      true,
      set === undefined
        ? {
            s: DEFAULT_TEST_TIMEOUT_S,
            from: "default; set test_timeout: in the service's registry entry to change it",
          }
        : { s: set as number, from: `test_timeout: ${set} in the registry` },
    );
  }
  for (const [svc, by] of Object.entries(covers).sort()) {
    const row = checks.find((c) => c.name === `test ${by}`);
    checks.push({
      name: `test ${svc}`,
      ok: Boolean(row?.ok),
      detail: !row
        ? `covered by ${by}, which did not run`
        : row.ok
          ? `covered by ${by}${noSecret.has(toRendered(by) ?? "") ? ", which was skipped" : ""}`
          : `covered by ${by}, which failed`,
      ...(row?.retry && { retry: true as const }),
    });
  }

  const coverageCheck = repo["coverage_check"];
  // A failed row's report covers only the tests that ran.
  if (coverageCheck && !checks.some((c) => c.name.startsWith("test ") && !c.ok)) {
    const mergeBase = (await mergeBaseOnce()).stdout.trim();
    const since = Date.parse(pass.since);
    const detail = await coverageDetail(dir, mergeBase, coverageCheck, since, deps);
    if (detail) add("coverage", true, detail);
  }

  if (testsOnly) return done();

  await baselines();

  // Only when no container could run it before the tests (SW-638).
  if (releaseRuns && !checks.some((c) => c.name === "release")) {
    const container = repoContainer();
    if (!container)
      add("release", false, "no running container for this repo — run `werkmeister feature up`");
    else await runRelease(container);
  }

  return done(release ? { release } : {});
}
