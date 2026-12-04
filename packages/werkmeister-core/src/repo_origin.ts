/**
 * Where each registry repo lives on GitHub, read from its clone's `origin` under
 * `paths.repos_root`. The repos belong to whichever owners they belong to: nothing
 * assumes one org for the machine.
 */

import * as path from "node:path";

import { getReposRoot, loadReposConfig } from "./config.js";
import { run } from "./proc.js";

/** `owner/repo` from an origin URL (SSH or HTTPS, with or without `.git`), or null. */
export function originSlug(url: string): string | null {
  return /[:/]([^/:]+\/[^/]+?)(?:\.git)?\/*$/.exec(url.trim())?.[1] ?? null;
}

// shortcut: cached for the process, so a long-lived daemon misses a changed origin until it restarts; key on mtime if that bites.
const slugs = new Map<string, string | null>();

/** `owner/name` of registry repo *repo* on GitHub, from its clone's origin under *root*; null without one. */
export function repoSlug(repo: string, root = getReposRoot()): string | null {
  const dir = path.join(root, repo);
  if (!slugs.has(dir)) {
    let slug: string | null = null;
    try {
      const r = run(["git", "-C", dir, "remote", "get-url", "origin"], {
        capture: true,
        timeout: 5,
      });
      if (r.status === 0 && /github\.com[:/]/.test(r.stdout)) slug = originSlug(r.stdout);
    } catch {
      // no git, or no clone: no slug
    }
    slugs.set(dir, slug);
  }
  return slugs.get(dir) ?? null;
}

/** `owner/name` of every registry repo with a GitHub origin, sorted. */
export function registryRepoSlugs(): string[] {
  let repos: string[];
  try {
    repos = Object.keys(loadReposConfig());
  } catch {
    repos = [];
  }
  return repos
    .map((r) => repoSlug(r))
    .filter((s): s is string => !!s)
    .sort();
}

/** The distinct GitHub owners of the registry repos, sorted. */
export function registryOwners(): string[] {
  return [...new Set(registryRepoSlugs().map((s) => s.split("/")[0]))].sort();
}
