// SW-1281: pre-approved `issue start` fetched origin main into the CLI's linked checkout, a write
// outside every workspace. The check reads origin with ls-remote and leaves the checkout's refs alone.
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

import { checkCliCurrent } from "../cli_currency.js";

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) =>
  (
    await exec(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
      { cwd },
    )
  ).stdout.trim();

const tmps: string[] = [];
afterEach(() => {
  for (const t of tmps.splice(0)) fs.rmSync(t, { recursive: true, force: true });
});

/** A CLI checkout on main, with origin one commit ahead of it. */
async function behindByOne(root = os.tmpdir()) {
  const tmp = fs.mkdtempSync(path.join(root, "cli-currency-"));
  tmps.push(tmp);
  const origin = path.join(tmp, "origin.git");
  const seed = path.join(tmp, "seed");
  const cli = path.join(tmp, "cli");
  await git(tmp, "init", "-q", "--bare", "-b", "main", origin);
  await git(tmp, "clone", "-q", origin, seed);
  fs.writeFileSync(path.join(seed, "a"), "a");
  await git(seed, "add", "a");
  await git(seed, "commit", "-qm", "a");
  await git(seed, "push", "-q", "origin", "main");
  await git(tmp, "clone", "-q", origin, cli);
  fs.writeFileSync(path.join(seed, "b"), "b");
  await git(seed, "add", "b");
  await git(seed, "commit", "-qm", "feat: b");
  await git(seed, "push", "-q", "origin", "main");
  return { cli, seed };
}

describe("checkCliCurrent reads origin without writing the checkout", () => {
  it("origin ahead with a commit never fetched: can't tell, and the checkout's refs are unchanged", async () => {
    const { cli } = await behindByOne();
    const refs = () => git(cli, "for-each-ref", "--format=%(refname) %(objectname)");
    const before = await refs();
    const r = checkCliCurrent({ cliDir: cli, wave: null });
    expect(await refs()).toBe(before);
    expect(r.current).toBeNull();
    expect(r.text).toMatch(/^can't tell: origin\/main is at/);
  });

  it("origin's main already in the checkout reads current, still without a fetch", async () => {
    const { cli } = await behindByOne();
    await git(cli, "pull", "-q", "--ff-only", "origin", "main");
    const refs = () => git(cli, "for-each-ref", "--format=%(refname) %(objectname)");
    const before = await refs();
    const r = checkCliCurrent({ cliDir: cli, wave: null });
    expect(await refs()).toBe(before);
    expect(r.current).toBe(true);
  });
});

// SW-965: main moving again after a pull read as the same stale line, so the pull looked undone.
describe("checkCliCurrent after a pull", () => {
  it("says main moved since the pull, and by how much once the commits are here", async () => {
    const { cli, seed } = await behindByOne(os.homedir());
    await git(cli, "pull", "-q", "--ff-only", "origin", "main");
    fs.writeFileSync(path.join(seed, "c"), "c");
    await git(seed, "add", "c");
    await git(seed, "commit", "-qm", "feat: c");
    await git(seed, "push", "-q", "origin", "main");
    const check = () => checkCliCurrent({ cliDir: cli, wave: null }).text;

    expect(check()).toMatch(/^can't tell: .*main moved since your pull at \d{4}-\d\d-\d\d /);

    await git(cli, "fetch", "-q", "origin");
    expect(check()).toMatch(
      /^stale: main moved: 1 new merges since your pull at \d{4}-\d\d-\d\d [\d:]+ [+-]\d{4} \(linked checkout \S+\)\. Fix: WERKMEISTER_REPO=/,
    );

    // HEAD no longer where the pull left it (a rollback): the pull says nothing about this gap.
    await git(cli, "reset", "-q", "--hard", "HEAD~1");
    expect(check()).toMatch(/^stale: linked checkout \S+ is 2 commits behind origin\/main\./);
  });
});
