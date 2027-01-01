/**
 * What a status pass does once a PR has merged: find its release, sync the registry, and move the
 * issue, with a notice of open tickets that may overlap.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { servicesYamlPath } from "./config.js";
import { eachIssue, moveIssue } from "./issue_status.js";
import { issueRefsOf } from "./issue_tracker.js";
import { currentLogger } from "./logger.js";
import { recordEvent } from "./metrics.js";
import { type PrView, prEventBase, shippedComment, trackingOf, withTracking } from "./pr_common.js";
import type { Deps } from "./pr_deps.js";
import {
  lifecycleOf,
  PAST_MERGE,
  type PrFile,
  readPrFiles,
  reason,
  statusOf,
  writePrFields,
} from "./pr_state.js";
import { releaseQueuedAt } from "./pr_timeline.js";
import { registryChanges } from "./registry_sync.js";
import { repoDir } from "./workspace_layout.js";
import { loadConfigFile, readAutonomous } from "./workspace_prompts.js";

/** SW-1211: logs when the version PR that released *f*'s PR as *tag* entered the merge queue; nothing when it can't be resolved. */
export async function recordReleaseQueue(
  ws: string,
  f: PrFile,
  tag: string,
  deps: Deps,
): Promise<void> {
  const repo = String(f.fm["repo"] ?? "");
  try {
    const batch = await releaseQueuedAt(repo, tag, deps.run, await deps.ghToken?.(repo));
    if (batch)
      recordEvent(
        {
          event: "release.queue",
          ...prEventBase(ws, String(f.fm["url"] ?? "")),
          tag,
          version_pr: batch.versionPr,
        },
        batch.at,
      );
  } catch (e) {
    currentLogger().warn(
      `${f.stem}: could not log ${tag}'s release batch: ${(e as Error).message}`,
    );
  }
}

/** Why a merged `ship: tag` PR has no tag yet: the latest matching tag against the merge date (SW-389). */
export async function notShippedWhy(
  dir: string,
  f: PrFile,
  pattern: string,
  deps: Deps,
): Promise<string> {
  const sha = f.fm["merge_sha"] ? String(f.fm["merge_sha"]) : "";
  let why = "merge commit unknown";
  if (sha) {
    const latest = (
      await deps.run("git", [
        "-C",
        dir,
        "for-each-ref",
        "--sort=-creatordate",
        "--count=1",
        "--format=%(refname:short) %(creatordate:iso-strict)",
        `refs/tags/${pattern}`,
      ])
    ).stdout.trim();
    why = `no release tag contains ${sha.slice(0, 7)}; `;
    if (!latest) why += `no tag matches ${pattern} yet`;
    else {
      const [tag, tagDate = ""] = latest.split(" ");
      const merged = (
        await deps.run("git", ["-C", dir, "log", "-1", "--format=%cI", sha])
      ).stdout.trim();
      why += `latest tag ${tag} (${tagDate})`;
      if (merged)
        why += ` ${Date.parse(tagDate) < Date.parse(merged) ? "predates" : "does not contain"} the merge (${merged})`;
    }
  }
  // skip_release can't tell a change that ships nothing from one checked on the host (#145, SW-393).
  if (reason(f.fm["skip_release"]))
    why += `; if it ships nothing, set \`release: none\` in ${path.basename(f.path)} and rerun \`werkmeister pr status\``;
  return why;
}

/**
 * SW-712: the public packages a merged PR's own changesets name, read at its head, comma-joined;
 * "" outside a changesets `ship: tag` repo or when none can be read. Private packages are left out:
 * changesets tags only what it publishes.
 */
export async function releasePackages(
  dir: string,
  repo: Record<string, unknown>,
  v: PrView,
  deps: Deps,
): Promise<string> {
  const head = v.headRefOid;
  if (repo["ship"] !== "tag" || !String(repo["release_check"] ?? "").includes("changeset") || !head)
    return "";
  const names = new Set<string>();
  for (const { path: p = "" } of v.files ?? []) {
    if (!/^\.changeset\/(?!README\.md$)[^/]+\.md$/.test(p)) continue;
    const r = await deps.run("git", ["-C", dir, "show", `${head}:${p}`]);
    const front = r.code === 0 ? (r.stdout.split(/^---\s*$/m)[1] ?? "") : "";
    for (const m of front.matchAll(/^\s*["']?([^"':\s]+)["']?\s*:/gm)) names.add(m[1]);
  }
  // SW-952: a `fixed` group versions and publishes together, so naming one member releases them all.
  if (names.size) {
    const cfg = await deps.run("git", ["-C", dir, "show", `${head}:.changeset/config.json`]);
    let fixed: unknown = [];
    try {
      fixed = cfg.code === 0 ? JSON.parse(cfg.stdout).fixed : [];
    } catch {
      // unreadable config: no groups to widen by
    }
    for (const group of Array.isArray(fixed) ? fixed : [])
      if (Array.isArray(group) && group.some((g) => names.has(g)))
        // shortcut: glob members are not expanded, so a changeset naming only a glob-matched package doesn't widen its group; expand against the repo's package names if a glob-fixed repo needs it (SW-1232).
        for (const g of group) if (typeof g === "string" && !/[*?{[]/.test(g)) names.add(g);
  }
  const named: string[] = [];
  for (const name of names) {
    // shortcut: matches biome's `"name": "x"` formatting only; a differently spaced private package.json reads public.
    const hits = await deps.run("git", [
      "-C",
      dir,
      "grep",
      "-l",
      "-F",
      `"name": "${name}"`,
      head,
      "--",
      "*package.json",
    ]);
    let priv = false;
    for (const hit of hits.code === 0 ? hits.stdout.split("\n").filter(Boolean) : []) {
      try {
        const pj = JSON.parse((await deps.run("git", ["-C", dir, "show", hit])).stdout);
        if (pj.name === name && pj.private === true) priv = true;
      } catch {
        // unreadable package.json: not this package
      }
    }
    if (!priv) named.push(name);
  }
  return named.join(", ");
}

// skip_release alone also covers a changeset checked on the host (#145), so only a merged diff
// with no changeset ships nothing (SW-514). gh lists at most 100 files: a list that long may hide one.
export const shipsNothing = (f: PrFile, repo: Record<string, unknown>, v: PrView): boolean =>
  Boolean(reason(f.fm["skip_release"])) &&
  !f.fm["release"] &&
  repo["ship"] === "tag" &&
  String(repo["release_check"] ?? "").includes("changeset") &&
  v.files !== undefined &&
  v.files.length < 100 &&
  !v.files.some((x) => /^\.changeset\/(?!README\.md$)[^/]+\.md$/.test(x.path ?? ""));

const readText = (file: string): string | null =>
  fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;

/**
 * A merged PR changed its repo's registry fragment (SW-340): with `repo.sync_on_merge: auto`,
 * fast-forward the clean source checkout and sync; otherwise, or when that can't run, flag
 * the card. `pending` runs once; `needed` retries only under auto. Never throws.
 */
export async function syncRegistryOnMerge(ws: string, f: PrFile, deps: Deps): Promise<string[]> {
  const state = f.fm["registry_sync"];
  // SW-892: an autonomous run can write this PR file, so the pull and sync wait for the person (as `warn`).
  const auto = deps.repos[f.dir]?.["sync_on_merge"] === "auto" && !readAutonomous(ws);
  if (state !== "pending" && !(state === "needed" && auto)) return [];
  const url = String(f.fm["url"] ?? "");
  const notice = `registry sync needed: ${f.dir} fragment changed in ${url}`;
  const fail = (why?: string): string[] => {
    // The card reads `registry_sync: needed` itself (SW-487).
    writePrFields(f, { registry_sync: "needed" });
    return [why ? `${notice} (${why})` : notice];
  };
  if (!auto) return fail();
  try {
    const src = await deps.sourceOf(repoDir(ws, f.dir));
    if (!src) return fail("no source checkout");
    const base = String(f.fm["base"] ?? "");
    const branch = (
      await deps.run("git", ["-C", src, "rev-parse", "--abbrev-ref", "HEAD"])
    ).stdout.trim();
    if (branch !== base) return fail(`checkout is on ${branch || "?"}, not ${base}`);
    const dirty = await deps.run("git", [
      "-C",
      src,
      "status",
      "--porcelain",
      "--untracked-files=no",
    ]);
    if (dirty.code !== 0 || dirty.stdout.trim()) return fail("checkout has uncommitted changes");
    const pull = await deps.run("git", ["-C", src, "pull", "--ff-only"]);
    if (pull.code !== 0) return fail(`pull failed: ${pull.stderr.trim().split("\n")[0]}`);
    const target = servicesYamlPath();
    const before = readText(target);
    const [step] = deps.syncRegistry();
    if (!step?.ok) return fail(`sync failed: ${step?.detail ?? "no result"}`);
    const c = registryChanges(before, readText(target) ?? "");
    writePrFields(f, { registry_sync: "synced" });
    const groups = (["added", "removed", "changed"] as const)
      .filter((k) => c[k].length)
      .map((k) => `${k} ${c[k].join(", ")}`);
    const lines = [
      `registry synced for ${f.dir} (${url}): ${groups.join("; ") || "no service changes"}`,
    ];
    const stale = new Set(
      [...c.changed, ...c.removed]
        .filter((l) => l.startsWith("services.") || l.startsWith("setup_services."))
        .map((l) => l.slice(l.indexOf(".") + 1)),
    );
    for (const r of deps.runningServices()) {
      const hit = r.services.filter((s) => stale.has(s));
      // `feature up`, not `restart`: only up re-renders compose.yml from the new registry.
      if (hit.length)
        lines.push(
          `${r.feature} runs changed ${hit.join(", ")}: run werkmeister feature up ${r.feature} to apply`,
        );
    }
    return lines;
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}

// Basenames too common to say a ticket is about this PR's file.
const GENERIC_FILES = new Set([
  "index.ts",
  "index.js",
  "README.md",
  "package.json",
  "CHANGELOG.md",
]);

/**
 * SW-1312: once the issue moves to Done, other open tickets the release may have covered. Searches
 * the lead issue's title; a ticket whose text names a file the PR changed gets a comment, one
 * matching only the words is printed. Runs only on the move to Done, so a rerun comments nothing.
 * Never fails the move.
 */
async function overlapNotice(
  ws: string,
  refs: string[],
  shipped: PrFile[],
  wsCfg: Record<string, unknown> | null,
  deps: Deps,
): Promise<string> {
  const lead = refs[0];
  try {
    const { tracker } = trackingOf(wsCfg, lead, deps);
    if (typeof tracker.searchOpen !== "function") return "";
    const title = (await tracker.fetchIssue(lead))?.title?.trim();
    if (!title) return "";
    const changed = new Set<string>();
    for (const f of shipped) {
      const r = await deps.run("git", [
        "-C",
        repoDir(ws, f.dir),
        "diff",
        "--name-only",
        `origin/${String(f.fm["base"] ?? "main")}...HEAD`,
      ]);
      for (const p of r.stdout.split("\n").filter((p) => p && !p.startsWith(".changeset/")))
        changed.add(p);
    }
    // Only a full repo path is evidence enough to comment; a basename (pr_lifecycle.ts) is in many tickets.
    const names = (text: string) => [...changed].find((p) => p.includes("/") && text.includes(p));
    const nameOnly = (text: string) =>
      [...changed].find(
        (p) =>
          !GENERIC_FILES.has(path.basename(p)) &&
          path.basename(p).length >= 8 &&
          text.includes(path.basename(p)),
      );
    const own = new Set(refs);
    const lines: string[] = [];
    for (const i of await tracker.searchOpen(title)) {
      if (own.has(i.ref)) continue;
      const text = `${i.title ?? ""}\n${i.description ?? ""}`;
      const file = names(text);
      const base = file ? undefined : nameOnly(text);
      if (base)
        lines.push(
          `  ${i.ref} may overlap (names ${path.basename(base)}, not its path): ${i.title ?? ""}`,
        );
      else if (file) {
        await tracker.updateIssue(i.ref, {
          comment: `Part of this may have shipped in ${lead}: its PR changed ${file} (${shipped.map((f) => f.fm["url"]).join(", ")}). Check what is left before starting it.`,
        });
        lines.push(`  ${i.ref} names ${file}, which shipped: commented on it`);
      } else lines.push(`  ${i.ref} may overlap (same words, no file in common): ${i.title ?? ""}`);
    }
    return lines.length ? `Open tickets that may overlap ${lead}:\n${lines.join("\n")}` : "";
  } catch (e) {
    return `could not look for open tickets overlapping ${lead}: ${(e as Error).message}`;
  }
}

/** The one issue move a `pr status` pass owes, first rule that holds; "" when none. */
export async function moveIssueForPrs(
  ws: string,
  seen: {
    shipped: PrFile[];
    merged: string[];
    closed: string[];
    changesRequested: string[];
    reReview: string[];
  },
  deps: Deps,
): Promise<string> {
  const anything = Object.values(seen).some((v) => v.length);
  const wsCfg = anything ? loadConfigFile(ws, null) : null;
  const refs = issueRefsOf(wsCfg);
  if (!refs.length) return "";
  const files = readPrFiles(ws);
  const state = lifecycleOf(ws).state;
  const move = (point: Parameters<typeof moveIssue>[2], comment: string, back = false) =>
    eachIssue(refs, (ref) =>
      withTracking(wsCfg, ref, deps, ({ tracker, statuses }) =>
        moveIssue(tracker, ref, point, statuses, { comment, back }),
      ),
    );
  // A multi-repo workspace is done only when every PR has settled.
  if (seen.shipped.length && state === "shipped") {
    const shipped = files.filter((f) => statusOf(f) === "shipped");
    const moved = await move("done", shippedComment(shipped));
    const notice = await overlapNotice(ws, refs, shipped, wsCfg, deps);
    return [moved, notice].filter(Boolean).join("\n");
  }
  if (seen.merged.length && files.every((f) => PAST_MERGE.has(statusOf(f))))
    return move("merged", `Merged: ${seen.merged.join(", ")}`);
  if (seen.changesRequested.length)
    return move("in_progress", `Changes requested: ${seen.changesRequested.join(", ")}`, true);
  if (seen.closed.length && !files.some((f) => statusOf(f) === "open"))
    return move("in_progress", `PR closed without merging: ${seen.closed.join(", ")}`, true);
  if (seen.reReview.length) return move("in_review", `Back in review: ${seen.reReview.join(", ")}`);
  return "";
}
