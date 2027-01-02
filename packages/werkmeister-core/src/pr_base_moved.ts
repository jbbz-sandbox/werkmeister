/** What `werkmeister pr push` says of new base commits in the code the branch relies on (SW-1782). */

import * as path from "node:path";
import YAML from "yaml";

import { fetchBase } from "./pr_common.js";
import type { Run } from "./pr_state.js";

const PNPM = "pnpm-workspace.yaml";

/**
 * Each inner package folder in HEAD, with its name and what it depends on. None when the repo declares no workspaces:
 * a `package.json` in a test fixture or a docs folder makes no monorepo.
 */
function readPackages(grep: string): Map<string, { name: string; deps: string[] }> {
  const files = new Map<string, string>();
  for (const line of grep.split("\n")) {
    const [at, text] = line.split("\0");
    const file = at?.replace(/^HEAD:/, "");
    if (file && text !== undefined) files.set(file, `${files.get(file) ?? ""}${text}\n`);
  }
  const packages = new Map<string, { name: string; deps: string[] }>();
  let declared = false;
  for (const [file, text] of files) {
    let data: Record<string, unknown> | null = null;
    try {
      data = file === PNPM ? YAML.parse(text) : JSON.parse(text);
    } catch {} // a test fixture can be broken on purpose: its folder still counts
    // pnpm keeps plain settings in its file too.
    if (data?.[file === PNPM ? "packages" : "workspaces"] && !file.includes("/")) declared = true;
    if (!file.includes("/")) continue;
    const deps = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
    packages.set(path.posix.dirname(file), {
      name: String(data?.["name"] ?? ""),
      deps: deps.flatMap((k) => Object.keys((data?.[k] as object | undefined) ?? {})),
    });
  }
  return declared ? packages : new Map();
}

/** The folders of the packages that hold *changed*, and of the repo's packages those depend on, at any depth. */
function relevantFolders(changed: string[], grep: string): string[] {
  const packages = readPackages(grep);
  // A repo with no inner package is one package. Git takes "" as its root; a literal "." matches no file.
  if (!packages.size) return changed.length ? [""] : [];
  const byName = new Map([...packages].map(([dir, p]) => [p.name, dir]));
  const folders = new Set<string>();
  for (const file of changed) {
    let dir = path.posix.dirname(file);
    while (dir !== "." && !packages.has(dir)) dir = path.posix.dirname(dir);
    if (dir !== ".") folders.add(dir);
  }
  // A Set's loop also visits what is added on the way.
  for (const dir of folders)
    for (const name of packages.get(dir)?.deps ?? []) {
      const dep = byName.get(name);
      if (dep) folders.add(dep);
    }
  return [...folders];
}

/** *text* on one line, with no escape sequence: anyone who can merge to the base writes its subjects. */
const plainLine = (text: string) => text.trim().replace(/[\p{Cc}\p{Cf}]+/gu, " ");

/**
 * Lines naming each commit *base* gained on origin in the packages this branch changes or those they depend on, or
 * why that can't be told; "" when there is none. Fetches, so it moves `origin/<base>`: call it after the push's checks.
 */
export async function baseMoved(dir: string, base: string, run: Run): Promise<string> {
  const git = async (...args: string[]) => {
    const r = await run("git", ["-C", dir, ...args]);
    // git grep exits 1 only when nothing matches, as in a repo with no package.json.
    if (r.code && !(args[0] === "grep" && r.code === 1))
      throw new Error(r.stderr.trim() || `git ${args[0]} failed`);
    return r.stdout;
  };
  const tip = `origin/${base}`;
  try {
    const fetched = await fetchBase(dir, base, { run }, 60_000);
    if (fetched.code) throw new Error(fetched.stderr.trim() || "the fetch failed");
    const diff = await git("diff", "--name-only", "--no-renames", "-z", `${tip}...HEAD`);
    const manifests = [PNPM, "package.json", "**/package.json"].map((p) => `:(top,glob)${p}`);
    const plain = ["--no-color", "--no-line-number", "--no-column", "--no-recurse-submodules"];
    // -a: .gitattributes can mark a package.json as binary.
    const grep = await git("grep", "-a", "-z", ...plain, "-e", "", "HEAD", "--", ...manifests);
    const folders = relevantFolders(diff.split("\0").filter(Boolean), grep);
    if (!folders.length) return "";
    const paths = folders.map((f) => `:(top,literal)${f}`);
    const log = await git("log", "--no-merges", "--format=%h %s", `HEAD..${tip}`, "--", ...paths);
    const commits = log.split("\n").filter(Boolean);
    if (!commits.length) return "";
    return `${tip} has new commits in packages this branch changes or depends on. CI tests the PR merged with them, so check them, and rebase if one matters:\n${commits.map((c) => `  ${plainLine(c)}`).join("\n")}`;
  } catch (e) {
    return `can't tell whether ${tip} has new commits that matter to this branch: ${plainLine((e as Error).message)}`;
  }
}
