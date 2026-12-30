/**
 * werkmeister standards check — structural regression gate over the configured
 * standards tree (docs/jit-context-system.md §7).
 *
 * Renders `checkStandards()` and maps any error to exit 1, so a malformed
 * standards edit fails loudly instead of silently dropping out of
 * loadStandardsModules. Separate from `werkmeister skills check`, which is
 * workspace-scoped (projection staleness).
 *
 * werkmeister standards match — the standards and the applies_to domains each
 * given path matches, as JSON, for the `standards-coverage` skill (SW-1222).
 *
 * werkmeister standards edit | pr — change the standards by PR from the workspace's
 * own worktree of their repo (SW-1516).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { isFixture } from "werkmeister-core/config";
import { standardsDirPath, standardsDirProblem } from "werkmeister-core/global_config";
import { findRecordRoot } from "werkmeister-core/pr_guard";
import {
  checkStandards,
  fnmatch,
  loadStandardsModules,
  repoStandardsDir,
  universalStandards,
} from "werkmeister-core/standards";
import { openStandardsEdit, publishStandardsEdit } from "werkmeister-core/standards_pr";
import { readAutonomous } from "werkmeister-core/workspace_prompts";
import { error, info, success, warn } from "../lib/config.js";
import { flagBases, inside, resolveFlag } from "../lib/fixture_paths.js";

/** Why a fixture run may not read *tree*, or null: with-fixture-workspace is pre-approved, so what it prints stays in the workspace. */
function fixtureRefusal(tree: string): string | null {
  if (!isFixture()) return null;
  if (!resolveFlag([process.cwd(), ...flagBases()], tree).file)
    return `${tree} is not a folder below the workspace or the fixture`;
  return symlinkRefusal(tree);
}

/** The loader follows links, and prints the file names it finds; `check` also names the keys of projects.yaml. */
function symlinkRefusal(tree: string): string | null {
  if (!fs.statSync(tree, { throwIfNoEntry: false })?.isDirectory()) return null;
  const entries = fs.readdirSync(tree, { recursive: true, withFileTypes: true });
  return entries.some((e) => e.isSymbolicLink())
    ? `${tree} holds a symlink, which could lead out of the workspace`
    : null;
}

/** `edit` prints only the folder to edit on stdout, so a caller can read it; `pr` the PR's address. */
async function changeByPr(args: Record<string, unknown>): Promise<void> {
  const fail = (msg: string): never => {
    error(msg);
    process.exit(1);
  };
  const ws = findRecordRoot(process.cwd());
  if (!ws) return fail("Not inside a workspace — run this from a workspace folder or below.");
  const title = String(args["title"] ?? "").trim();
  if (args["action"] === "pr" && !title) return fail('`standards pr` needs --title "<title>"');
  try {
    if (args["action"] === "pr") {
      const body = args["body"] as string | undefined;
      const { url, draft } = await publishStandardsEdit(ws, { title, body });
      if (draft) warn("The PR is a draft: an added line still holds TODO(graduate).");
      console.log(url);
      return;
    }
    const edit = await openStandardsEdit(ws);
    if (!edit)
      return fail(
        `${standardsDirPath()} is not in a git checkout with an origin, so there is no repo to open a PR on. Edit it in place.`,
      );
    console.log(edit.tree);
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
}

/** SW-1516: an autonomous workspace's `check` and `match` are pre-approved and print what they read, so they read no folder outside it. */
function unattendedRefusal(args: Record<string, unknown>): string | null {
  const ws = findRecordRoot(process.cwd());
  if (!ws || !readAutonomous(ws)) return null;
  const flag = ["tree", "repo"].find((k) => args[k] && !inside(ws, path.resolve(String(args[k]))));
  if (flag)
    return `An autonomous workspace's --${flag} must be a folder inside the workspace, not '${args[flag]}'.`;
  const held = args["tree"] ? symlinkRefusal(path.resolve(String(args["tree"]))) : null;
  return held && `--tree: ${held}`;
}

export async function run(args: Record<string, unknown>): Promise<void> {
  const outside = unattendedRefusal(args);
  if (outside) {
    error(outside);
    process.exit(1);
  }
  if (args["action"] === "match") return match(args);
  if (args["action"] === "edit" || args["action"] === "pr") return changeByPr(args);
  if (args["repo"] || (args["files"] as string[] | undefined)?.length) {
    error("--repo and file arguments are for `standards match` only");
    process.exit(1);
  }
  const tree = args["tree"] as string | undefined;
  const refused = tree !== undefined ? fixtureRefusal(path.resolve(tree)) : null;
  if (refused) {
    error(`--tree: ${refused}`);
    process.exit(1);
  }
  const { dir, repoTrees, moduleCount, errors, warnings } = checkStandards(tree);
  for (const w of warnings) warn(w);

  if (errors.length) {
    // A zero module count means the tree itself is unusable (missing, or empty)
    // — one message that stands on its own, rather than a "1 problem(s)" header
    // over a list of one. Anything else is per-module and reads as a list.
    if (!moduleCount) {
      error(errors[0]);
    } else {
      error(`${dir} has ${errors.length} problem(s):`);
      for (const e of errors) {
        info(`  - ${e}`);
      }
    }
    process.exit(1);
  }

  const trees = repoTrees.length ? ` and ${repoTrees.length} repo tree(s)` : "";
  success(
    `${dir}${trees} ${trees ? "are" : "is"} well-formed (${moduleCount} standard module(s) checked).`,
  );
}

function match(args: Record<string, unknown>): void {
  const tree = args["tree"] ? path.resolve(String(args["tree"])) : standardsDirPath();
  const repo = args["repo"] ? path.resolve(String(args["repo"])) : null;
  const badTree = args["tree"] ? fixtureRefusal(tree) : null;
  // Of a repo only its standards folder is read. Refused outside even when missing, so the answer tells nothing of it.
  const repoTree = repo ? repoStandardsDir(repo) : null;
  const badRepo = repoTree ? fixtureRefusal(repoTree) : null;
  if (badTree || badRepo) {
    error(badTree ? `--tree: ${badTree}` : `--repo: ${badRepo}`);
    process.exit(1);
  }
  // The loader reads a missing tree as "no standards"; here that would report every file uncovered.
  if (!fs.statSync(tree, { throwIfNoEntry: false })?.isDirectory()) {
    error(args["tree"] ? `${tree} is not a standards tree` : standardsDirProblem());
    process.exit(1);
  }
  const modules = loadStandardsModules(tree, repo ? [repo] : []);
  const universal = universalStandards(modules);
  const domains = Object.keys(modules)
    .filter((d) => !universal.includes(d))
    .sort();
  const standards = domains.map((domain) => {
    const m = modules[domain];
    return {
      domain,
      summary: m.summary ?? null,
      applies_to: m.applies_to ?? [],
      task_signatures: m.task_signatures ?? [],
      path: m.path ?? null,
      references_dir: m.references_dir ?? null,
      repo: m.repo ?? null,
    };
  });
  const files: Record<string, string[]> = {};
  for (const file of (args["files"] as string[] | undefined) ?? []) {
    // The gate matches workspace-relative paths (gate.ts decide), so a repo folder always leads:
    // without one, a repo-root `server.ts` misses `**/server.ts` here but not in the gate.
    files[file] = domains.filter((d) =>
      (modules[d].applies_to ?? []).some((g) => fnmatch(`repo/${file}`, String(g))),
    );
  }
  console.log(
    JSON.stringify(
      {
        tree,
        repo_tree: repoTree && fs.existsSync(repoTree) ? repoTree : null,
        standards,
        files,
      },
      null,
      2,
    ),
  );
}
