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
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { isFixture } from "werkmeister-core/config";
import { standardsDirPath, standardsDirProblem } from "werkmeister-core/global_config";
import {
  checkStandards,
  fnmatch,
  loadStandardsModules,
  repoStandardsDir,
  universalStandards,
} from "werkmeister-core/standards";
import { error, info, success, warn } from "../lib/config.js";
import { flagBases, resolveFlag } from "../lib/fixture_paths.js";

/** Why `check` may not read *tree* in a fixture run, or null: with-fixture-workspace is pre-approved, so what it checks stays in the workspace. */
function fixtureRefusal(tree: string): string | null {
  if (!resolveFlag([process.cwd(), ...flagBases()], tree).file)
    return `${tree} is not a folder below the workspace or the fixture`;
  if (!fs.statSync(tree, { throwIfNoEntry: false })?.isDirectory()) return null;
  // The loader follows links, and prints the file names it finds.
  const entries = fs.readdirSync(tree, { recursive: true, withFileTypes: true });
  return entries.some((e) => e.isSymbolicLink())
    ? `${tree} holds a symlink, which could lead out of the workspace`
    : null;
}

export async function run(args: Record<string, unknown>): Promise<void> {
  if (args["action"] === "match") return match(args);
  if (args["repo"] || (args["files"] as string[] | undefined)?.length) {
    error("--repo and file arguments are for `standards match` only");
    process.exit(1);
  }
  const tree = args["tree"] as string | undefined;
  const refused = tree !== undefined && isFixture() ? fixtureRefusal(path.resolve(tree)) : null;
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
  // The loader reads a missing tree as "no standards"; here that would report every file uncovered.
  if (!fs.statSync(tree, { throwIfNoEntry: false })?.isDirectory()) {
    error(args["tree"] ? `${tree} is not a standards tree` : standardsDirProblem());
    process.exit(1);
  }
  const repo = args["repo"] ? path.resolve(String(args["repo"])) : null;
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
  const repoTree = repo ? repoStandardsDir(repo) : null;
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
