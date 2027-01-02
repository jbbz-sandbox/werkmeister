/**
 * `werkmeister metrics rebuild` (SW-780, design SW-772 § Q4): backfill the metrics event log from
 * record branches (`usage.json`, stage commits), GitHub PR times and steps, CI coverage artifacts (SW-405) and the transcripts still on disk.
 * Re-running adds nothing, but tags in place a stage or PR line logged without the run_id it now has (SW-1182);
 * the shared workspace repo is only read, through a temporary bare clone.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { getReposRoot, sandboxHome, workspacesRoot } from "./config.js";
import { coverageRows, type PackageCoverage } from "./coverage.js";
import { appInstallationToken } from "./github_app.js";
import { loadWorkspaceRepo } from "./global_config.js";
import { findClaudeProjectDir, listSessionFiles } from "./harness/claude/transcript.js";
import { originMismatch, recordCheckout, workspaceRepoUrl } from "./machine_setup.js";
import {
  appendLogLine,
  branchFiles,
  type MetricsEvent,
  postmortemProblems,
  recordEvent,
  runTagOf,
  usageCachePath,
  WORK_TYPE_UNKNOWN,
  workTypeOf,
} from "./metrics.js";
import { readMetricsEvents } from "./metrics_report.js";
import { execRun } from "./pr_state.js";
import { type PrTimeline, prTimeline, releaseQueuedAt } from "./pr_timeline.js";
import { warn } from "./reporter.js";
import { firstFill } from "./run_history.js";
import { runCapture } from "./tool_bins.js";
import { type ClosedRun, escapedDefects } from "./tracker_defects.js";

export type TimedEvent = { e: MetricsEvent; at: string };
export interface RebuildResult {
  added: Record<string, number>;
  total: number;
  /** Record branches whose `usage.json` was cached, with its author, for the `metrics` report. */
  usages: number;
  /** The temporary clone, removed before this returns. */
  clone: string;
}

const ASK_KINDS: Record<string, "question" | "plan"> = {
  AskUserQuestion: "question",
  ExitPlanMode: "plan",
};

/** ask/answer pairs in one transcript; the answer is the tool_result of the ask's tool_use. */
export function transcriptAsks(text: string, workspace: string, session: string): TimedEvent[] {
  const out: TimedEvent[] = [];
  const open = new Map<string, string>();
  for (const line of text.split("\n")) {
    let m: { timestamp?: string; message?: { content?: unknown } };
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    const at = m?.timestamp;
    const content = m?.message?.content;
    if (typeof at !== "string" || Number.isNaN(Date.parse(at)) || !Array.isArray(content)) continue;
    for (const c of content) {
      const kind = c?.type === "tool_use" ? ASK_KINDS[c.name] : undefined;
      if (kind && typeof c.id === "string") {
        open.set(c.id, at);
        out.push({ e: { event: "ask", workspace, session, kind }, at });
      }
      const asked = c?.type === "tool_result" ? open.get(c.tool_use_id) : undefined;
      if (asked) {
        open.delete(c.tool_use_id);
        const waited_s = Math.max(0, Math.round((Date.parse(at) - Date.parse(asked)) / 1000));
        out.push({ e: { event: "answer", workspace, session, waited_s }, at });
      }
    }
  }
  return out;
}

/** Live `ask`/`answer` lines carry hook time, not transcript time, so a session already logged is skipped whole. */
const keyOf = (e: Record<string, unknown>): string | null =>
  e["event"] === "stage.done"
    ? `stage.done|${e["workspace"]}|${e["stage"]}|${e["commit"]}` // a reused workspace name is a new run
    : e["event"] === "pr.open" || e["event"] === "pr.merged"
      ? `${e["event"]}|${e["pr"]}`
      : e["event"] === "release.queue"
        ? `release.queue|${e["pr"]}`
        : e["id"] // SW-1211: a PR step, by its GitHub node id
          ? `${e["event"]}|${e["id"]}`
          : null;

function loggedKeys(): {
  keys: Set<string>;
  sessions: Set<string>;
  lines: Set<string>;
  runs: Set<string>;
  /** Keyed lines with no run_id, by key, with their month file: a rebuild that has the run_id tags them (SW-1182). */
  untagged: Map<string, Untagged>;
} {
  const keys = new Set<string>();
  const untagged = new Map<string, Untagged>();
  const tagged = new Set<string>();
  const sessions = new Set<string>();
  const lines = new Set<string>();
  // CI runs whose coverage is logged: each run's artifact is read once (SW-405).
  const runs = new Set<string>();
  const dir = path.join(sandboxHome(), "metrics");
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^events-.*\.jsonl$/.test(f));
  } catch {}
  for (const f of files)
    for (const line of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) {
      let e: Record<string, unknown>;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      lines.add(line);
      const k = keyOf(e);
      if (k) keys.add(k);
      if (k && e["run_id"] === undefined)
        untagged.set(k, {
          file: path.join(dir, f),
          line,
          workspace: e["workspace"],
          tagged: false,
        });
      else if (k) tagged.add(k);
      if (e["event"] === "ask" || e["event"] === "answer") sessions.add(String(e["session"]));
      if (e["event"] === "coverage" && e["run"]) runs.add(String(e["run"]));
    }
  for (const k of tagged) {
    const u = untagged.get(k);
    if (u) u.tagged = true;
  }
  return { keys, sessions, lines, runs, untagged };
}

/** An untagged keyed line; *tagged*: the log also holds a tagged copy, so the untagged one is dropped, not tagged. */
type Untagged = { file: string; line: string; workspace: unknown; tagged: boolean };

/**
 * Rewrites *file* with each line in *runIds* tagged with its run_id, or dropped for `null`, through a temp file
 * and a rename so a crash never leaves half a log. A live line appended meanwhile changes the size: retry, then leave the file.
 */
function retag(file: string, runIds: Map<string, string | null>): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    for (let tries = 0; tries < 3; tries++) {
      const text = fs.readFileSync(file, "utf8");
      const next = text
        .split("\n")
        .flatMap((l) => {
          const run_id = runIds.get(l);
          if (run_id === undefined) return [l];
          return run_id === null ? [] : [JSON.stringify({ ...JSON.parse(l), run_id })];
        })
        .join("\n");
      fs.writeFileSync(tmp, next);
      // shortcut: a line appended between this size check and the rename is lost; lock the log if live writers ever race rebuild often.
      if (fs.statSync(file).size === Buffer.byteLength(text)) {
        fs.renameSync(tmp, file);
        return;
      }
      fs.rmSync(tmp, { force: true });
    }
    warn(`metrics rebuild: ${file} kept growing; its untagged lines stay untagged`);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    warn(`metrics rebuild: could not tag lines in ${file}: ${(err as Error).message}`);
  }
}

function git(dir: string, ...args: string[]): string | null {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 1 << 26 });
  return r.status === 0 ? r.stdout : null;
}

function originUrl(): string {
  const slug = loadWorkspaceRepo();
  const checkout = recordCheckout(getReposRoot(), slug);
  // Another repo has no usage on its branches: reading it would empty the cached figures.
  const other = slug && originMismatch(checkout, workspaceRepoUrl(slug));
  if (other)
    throw new Error(
      `${checkout}'s origin is ${other}, but the configured workspace repo is ${slug}: ` +
        "`werkmeister machine config --check` says how to fix it",
    );
  const url = fs.existsSync(checkout) ? git(checkout, "remote", "get-url", "origin")?.trim() : "";
  if (url) return url;
  if (slug) return workspaceRepoUrl(slug);
  throw new Error("no workspace repo: run `werkmeister machine setup`");
}

const repoOf = (pr: string) => /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(pr)?.[1];

async function prEvents(
  url: string,
  workspace: string,
  ticket: string | undefined,
  tag: { run_id?: string },
): Promise<TimedEvent[]> {
  let view: PrTimeline;
  try {
    const slug = repoOf(url) ?? "";
    view = await prTimeline(url, slug, execRun, await appInstallationToken(slug));
  } catch (err) {
    warn(`metrics rebuild: ${url}: ${(err as Error).message}`);
    return [];
  }
  const base = { workspace, ...(ticket && { ticket }), pr: url, ...tag };
  const out: TimedEvent[] = [];
  if (view.createdAt) out.push({ e: { event: "pr.open", ...base }, at: view.createdAt });
  if (view.mergedAt) out.push({ e: { event: "pr.merged", ...base }, at: view.mergedAt });
  for (const { at, ...step } of view.steps) out.push({ e: { ...step, ...base }, at });
  return out;
}

/** SW-1211: a `release.queue` for each logged `release` without one, from one query per repo and tag. */
async function releaseBatches(keys: Set<string>): Promise<TimedEvent[]> {
  const out: TimedEvent[] = [];
  const batches = new Map<string, Awaited<ReturnType<typeof releaseQueuedAt>>>();
  for (const r of readMetricsEvents()) {
    const { event, workspace, ticket, run_id, pr, tag } = r as Record<string, string | undefined>;
    const slug = repoOf(pr ?? "");
    if (event !== "release" || !workspace || !pr || !tag || !slug) continue;
    if (keys.has(`release.queue|${pr}`)) continue;
    const key = `${slug}|${tag}`;
    if (!batches.has(key)) {
      let batch: Awaited<ReturnType<typeof releaseQueuedAt>> = null;
      try {
        batch = await releaseQueuedAt(slug, tag, execRun, await appInstallationToken(slug));
      } catch (err) {
        warn(`metrics rebuild: ${slug} ${tag}: ${(err as Error).message}`);
      }
      batches.set(key, batch);
    }
    const batch = batches.get(key);
    if (!batch) continue;
    const base = { workspace, ...(ticket && { ticket }), pr, ...(run_id && { run_id }) };
    out.push({
      e: { event: "release.queue", ...base, tag, version_pr: batch.versionPr },
      at: batch.at,
    });
  }
  return out;
}

async function branchEvents(
  repo: string,
  branch: string,
  seenSessions: Set<string>,
  /** The branch's run (SW-1158) for its stage and PR lines; transcripts are found by name, not run, so asks stay untagged. */
  tag: { run_id?: string },
): Promise<TimedEvent[]> {
  let workspace = branch.slice(branch.indexOf("/") + 1);
  let ticket: string | undefined;
  try {
    const usage = JSON.parse(git(repo, "show", `${branch}:usage.json`) ?? "");
    if (typeof usage.workspace === "string") workspace = usage.workspace;
    if (typeof usage.ticket === "string") ticket = usage.ticket;
  } catch {}

  const out: TimedEvent[] = [];
  const paths = (git(repo, "ls-tree", "-r", "--name-only", branch) ?? "").split("\n");
  const stages = new Set(
    paths.flatMap((p) => /^stages\/(\d+_[a-z_]+)\/output\/(?!\.gitkeep$)[^/]/.exec(p)?.[1] ?? []),
  );
  for (const stage of [...stages].sort()) {
    const fill = firstFill(repo, stage, branch);
    if (fill)
      out.push({
        e: { event: "stage.done", workspace, stage, commit: fill.commit, ...tag },
        at: fill.at,
      });
  }
  for (const p of paths.filter((p) =>
    /^(stages\/[^/]+\/output|\.werkmeister\/notes)\/pr-[^/]+\.md$/.test(p),
  )) {
    const url = /^url:\s*["']?([^\s"']+)/m.exec(git(repo, "show", `${branch}:${p}`) ?? "")?.[1];
    if (url) out.push(...(await prEvents(url, workspace, ticket, tag)));
  }

  const projects = await findClaudeProjectDir(path.join(workspacesRoot(), workspace));
  for (const { file } of projects ? await listSessionFiles(projects) : []) {
    const session = path.basename(file, ".jsonl");
    if (seenSessions.has(session)) continue;
    seenSessions.add(session); // two branches with one workspace name share its transcripts
    out.push(...transcriptAsks(fs.readFileSync(file, "utf8"), workspace, session));
  }
  return out;
}

/**
 * `coverage` rows from each code repo's CI `coverage-summary` artifacts (SW-405), one per package per
 * run, skipping runs already logged. gh failing warns and imports nothing from that repo.
 */
async function ciCoverage(repos: Set<string>, runs: Set<string>): Promise<TimedEvent[]> {
  const out: TimedEvent[] = [];
  for (const slug of repos) {
    let list: { artifacts?: Array<{ expired?: boolean; workflow_run?: { id?: number } }> };
    try {
      // shortcut: the newest 100 only; page when a repo makes more than that between rebuilds.
      const r = await runCapture("gh", [
        "api",
        `repos/${slug}/actions/artifacts?name=coverage-summary&per_page=100`,
      ]);
      if (r.code !== 0) throw new Error(r.stderr.trim() || `gh exit ${r.code}`);
      list = JSON.parse(r.stdout);
    } catch (err) {
      warn(`metrics rebuild: CI coverage of ${slug}: ${(err as Error).message}`);
      continue;
    }
    for (const a of list.artifacts ?? []) {
      const run = String(a.workflow_run?.id ?? "");
      if (!run || a.expired || runs.has(run)) continue;
      runs.add(run);
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "werkmeister-coverage-"));
      try {
        const args = ["run", "download", run, "-R", slug, "-n", "coverage-summary", "-D", dir];
        const r = await runCapture("gh", args);
        if (r.code !== 0) throw new Error(r.stderr.trim() || `gh exit ${r.code}`);
        const s = JSON.parse(fs.readFileSync(path.join(dir, "summary.json"), "utf8"));
        // The artifact's own fields: a bad time or commit would break the log's month file or every row.
        if (typeof s.generatedAt !== "string" || Number.isNaN(Date.parse(s.generatedAt)))
          throw new Error("summary.json has no valid generatedAt");
        if (typeof s.commit !== "string" || !/^[0-9a-f]{7,40}$/.test(s.commit))
          throw new Error("summary.json has no valid commit");
        s.generatedAt = new Date(s.generatedAt).toISOString();
        // A merge-queue run tests what main becomes, so it counts as main.
        const source = s.ci?.event === "pull_request" ? "ci-pr" : "ci-main";
        const pkgs = Object.entries(s.packages ?? {}).map(([name, p]) => ({
          ...(p as Omit<PackageCoverage, "name">),
          name,
        }));
        for (const e of coverageRows(pkgs, { source, commit: String(s.commit), repo: slug, run }))
          out.push({ e, at: s.generatedAt });
      } catch (err) {
        warn(`metrics rebuild: CI coverage of ${slug} run ${run}: ${(err as Error).message}`);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }
  return out;
}

/** Backfills the event log; throws when the workspace repo can't be found or cloned. */
export async function rebuildMetrics(): Promise<RebuildResult> {
  const { keys, sessions, lines, runs, untagged } = loggedKeys();
  /** Month file → untagged line → the run_id its rebuilt copy carries, or null to drop it beside a tagged copy. */
  const retags = new Map<string, Map<string, string | null>>();
  const usages: string[] = [];
  const closed: ClosedRun[] = [];
  const url = originUrl();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "werkmeister-records-"));
  const repo = path.join(tmp, "repo");
  const added: Record<string, number> = {
    "stage.done": 0,
    "pr.open": 0,
    "pr.merged": 0,
    ask: 0,
    answer: 0,
    coverage: 0,
  };
  // The code repos, from the PR links on record branches: where CI coverage is (SW-405).
  const repos = new Set<string>();
  try {
    // Never fetch into the shared checkout (SW-780): a bare clone of its origin, removed below.
    const clone = spawnSync("git", ["clone", "--bare", "--quiet", url, repo], {
      encoding: "utf8",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    if (clone.status !== 0)
      throw new Error(`could not clone ${url}: ${clone.stderr.trim() || clone.error?.message}`);
    const head = git(repo, "symbolic-ref", "--short", "HEAD")?.trim();
    // Each tip's author in the same call (SW-1128): one git process, not one `git log` per branch.
    const authors = new Map<string, string>();
    for (const row of (
      git(repo, "for-each-ref", "refs/heads", "--format=%(refname:short) %(authoremail)") ?? ""
    ).split("\n")) {
      const [b = "", email = ""] = row.split(" ");
      if (b && b !== head) authors.set(b, email.replace(/^<|>$/g, ""));
    }
    const branches = [...authors.keys()];
    const slices = branchFiles(repo, branches, "metrics.jsonl");
    const usageFiles = branchFiles(repo, branches, "usage.json");
    const postmortems = branchFiles(repo, branches, "postmortem.md");
    // A failed read keeps the counts the last rebuild cached, as a failed usage.json read keeps the cache (SW-1127).
    const keptProblems = postmortems ? null : cachedProblems();
    const ymls = branchFiles(repo, branches, ".werkmeister/workspace.yml");
    /** *line*: a slice line, appended as is (SW-1116); re-serialised, a later `v` or key order would miss `lines` next run. */
    const log = ({ e, at }: TimedEvent, line?: string) => {
      const k = keyOf(e);
      if (k && keys.has(k)) {
        // Tagged in place, not added beside: the untagged line would still match a same-named run by name.
        // Same workspace only: two branches can name one PR, and a wrong tag can't be told from a right one.
        const old = untagged.get(k);
        if (old && e.run_id && old.workspace === e.workspace) {
          untagged.delete(k);
          const m = retags.get(old.file) ?? new Map<string, string | null>();
          retags.set(old.file, m.set(old.line, old.tagged ? null : e.run_id));
        }
        return;
      }
      if (k) keys.add(k);
      const ok = line === undefined ? recordEvent(e, at) : appendLogLine(line, at, e.event);
      if (ok) added[e.event] = (added[e.event] ?? 0) + 1;
    };
    for (const branch of branches) {
      // The slice first (SW-1104): its live times beat the ones rebuilt below, which keyOf then skips.
      for (const line of (slices?.get(branch) ?? "").split("\n")) {
        if (!line || lines.has(line)) continue; // close-out copies lines verbatim, so the owner's are here
        lines.add(line);
        const t = sliceEvent(line);
        if (!t) continue;
        if (t.e.event === "ask" || t.e.event === "answer") sessions.add(t.e.session);
        log(t, line);
      }
      for (const t of await branchEvents(repo, branch, sessions, runTagOf(ymls?.get(branch)))) {
        const slug = "pr" in t.e ? repoOf(t.e.pr) : undefined;
        if (slug) repos.add(slug);
        log(t);
      }
      const usage = parseUsage(usageFiles?.get(branch));
      if (usage) {
        const by = authors.get(branch) || undefined;
        const work_type = workTypeOf(ymls?.get(branch)) ?? WORK_TYPE_UNKNOWN; // SW-1212
        const problems = keptProblems // SW-403
          ? keptProblems.get(`${usage["workspace"]}|${usage["closedAt"]}`)
          : postmortemProblems(postmortems?.get(branch));
        usages.push(JSON.stringify({ ...usage, by, work_type, postmortemProblems: problems }));
        const shipped = usage["outcome"] === "shipped";
        closed.push({ workspace: String(usage["workspace"]), yml: ymls?.get(branch), shipped });
      }
    }
    for (const t of await escapedDefects(closed)) log(t);
    for (const [file, runIds] of retags) retag(file, runIds);
    if (usageFiles) {
      fs.mkdirSync(path.dirname(usageCachePath()), { recursive: true });
      fs.writeFileSync(usageCachePath(), usages.map((u) => `${u}\n`).join(""));
    } else warn(`metrics rebuild: keeping the old ${usageCachePath()}`);
    for (const t of await ciCoverage(repos, runs)) log(t);
    for (const t of await releaseBatches(keys)) log(t);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return {
    added,
    total: Object.values(added).reduce((a, b) => a + b, 0),
    usages: usages.length,
    clone: tmp,
  };
}

/** A teammate's slice line as an event; null unless it names its time, event and workspace. */
function sliceEvent(line: string): TimedEvent | null {
  try {
    const { v: _v, at, ...e } = JSON.parse(line);
    // *at* names the month file the line is copied to, so it must be a real time.
    return typeof at === "string" &&
      /^\d{4}-\d{2}-/.test(at) &&
      !Number.isNaN(Date.parse(at)) &&
      typeof e.event === "string" &&
      typeof e.workspace === "string"
      ? { e: e as MetricsEvent, at }
      : null;
  } catch {
    return null;
  }
}

/** `workspace|closedAt` → the post-mortem problem count the usage cache holds; a row without one is left out. */
function cachedProblems(): Map<string, unknown> {
  const out = new Map<string, unknown>();
  let text = "";
  try {
    text = fs.readFileSync(usageCachePath(), "utf8");
  } catch {
    return out;
  }
  for (const line of text.split("\n")) {
    try {
      const u = JSON.parse(line);
      if (u?.postmortemProblems !== undefined)
        out.set(`${u.workspace}|${u.closedAt}`, u.postmortemProblems);
    } catch {}
  }
  return out;
}

function parseUsage(text: string | undefined): Record<string, unknown> | null {
  try {
    const u = JSON.parse(text ?? "");
    return typeof u?.workspace === "string" && typeof u?.closedAt === "string" ? u : null;
  } catch {
    return null;
  }
}
