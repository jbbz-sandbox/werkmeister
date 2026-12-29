// SW-1642: a code repo with a branch to review, for the tests and the fixture dev host. Three commits, nothing
// pushed, no PR, and an origin/main that is one commit ahead of where the branch started.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

// Python, not JavaScript: a .js diff starts two TypeScript servers, which made each step in CI take seconds.
const BASE = "def session(user):\n    return {'user': user}\n";
const EXPIRES = "def session(user):\n    return {'user': user, 'expires': now() + 3600}\n";
const NAMED =
  "HOUR = 3600\n\ndef session(user):\n    return {'user': user, 'expires': now() + HOUR}\n";

/** Git with none of the caller's config, so a signing key or a hook of theirs never runs. */
export function git(dir, ...args) {
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.com",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.com",
  };
  // As core's gitEnv: a git that started us (a hook, rebase --exec) sets these, and they beat -C.
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"]) delete env[k];
  return execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf8" }).trim();
}

/** Writes *files* and commits everything; returns the commit id. */
export function commit(dir, message, files = {}) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

/** Seeds *dir* and returns the branch's commit ids, oldest first. */
export function seedRepo(dir) {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "base", {
    "src/session.py": BASE,
    "docs/old name.md": "# Sessions\n\nHow a session starts.\nHow it ends.\n",
    "legacy.txt": "not used any more\n",
  });
  git(dir, "checkout", "-q", "-b", "feature");
  const first = commit(dir, "SW-1 session: return when it expires\n\nThe web client shows it.", {
    "src/session.py": EXPIRES,
  });
  git(dir, "rm", "-q", "legacy.txt");
  git(dir, "mv", "docs/old name.md", "docs/sessions #é.md");
  const second = commit(dir, "SW-2 docs: rename the session page, drop the legacy file", {
    "docs/icon.png": Buffer.from(PNG, "base64"),
    "docs/expiry.md": "# Expiry\n\nA session lasts an hour.\n",
  });
  const third = commit(dir, "session: name the lifetime", { "src/session.py": NAMED });
  git(dir, "checkout", "-q", "main");
  const ahead = commit(dir, "main only: must not be listed", { "main.txt": "main\n" });
  git(dir, "update-ref", "refs/remotes/origin/main", ahead);
  git(dir, "checkout", "-q", "feature");
  return [first, second, third];
}
