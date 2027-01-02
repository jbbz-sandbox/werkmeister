// SW-1736: `pr push` marked a held PR ready in the same second as the push, before GitHub showed the new head on it,
// so the automated review of the fix saw a draft and was skipped.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { getReposRoot } from "../dist/config.js";
import { holdPr } from "../dist/pr_hold.js";
import { pushPrs, readPrFiles, writePrFields } from "../dist/pr_lifecycle.js";
import { buildPrRulesMd } from "../dist/pr_rules.js";
import { pinWerkmeisterRoot } from "./fixtures.mjs";
import { clean, deps, icmWorkspace, prFile } from "./gate-helpers.mjs";

pinWerkmeisterRoot();
process.env.WERKMEISTER_WORKSPACES_ROOT = os.tmpdir(); // where icmWorkspace puts its workspaces

const URL9 = "https://github.com/o/app/pull/9";
const [OLD, NEW] = ["abc123", "new777"];

/** `pr push`, or *lift* instead, on a held PR whose GitHub head reads *heads* in turn (the last repeats). */
async function push(heads, prFields = {}, { lift = pushPrs, origin = { stdout: OLD } } = {}) {
  const ws = icmWorkspace({ files: { app: prFile({ status: "open", extra: `url: ${URL9}\n` }) } });
  try {
    const branch = `${os.userInfo().username}/${path.basename(ws)}`;
    const gitdir = path.join(getReposRoot(), "app", ".git", "worktrees", "app");
    fs.mkdirSync(gitdir, { recursive: true });
    fs.rmSync(path.join(ws, "app", ".git"), { recursive: true });
    fs.writeFileSync(path.join(ws, "app", ".git"), `gitdir: ${gitdir}\n`);
    writePrFields(readPrFiles(ws)[0], {
      branch,
      conflict_head: OLD,
      fixing: "a race",
      ...prFields,
    });
    const d = deps([
      [/rev-parse --abbrev-ref HEAD$/, { stdout: `${branch}\n` }],
      [/rev-list --merges --count /, { stdout: "0\n" }],
      [/rev-parse HEAD$/, { stdout: `${NEW}\n` }],
      [/log -g -n 500 /, { stdout: `${OLD}\n` }],
      [
        new RegExp(`ls-remote origin refs/heads/${branch}$`),
        origin.stdout ? { stdout: `${origin.stdout}\trefs/heads/${branch}\n` } : origin,
      ],
    ]);
    const events = [];
    let reads = 0;
    const { run } = d;
    d.run = async (bin, args, ...rest) => {
      const line = [bin, ...args].join(" ");
      if (line.includes("isInMergeQueue")) {
        const headRefOid = heads[Math.min(reads++, heads.length - 1)];
        events.push(`read ${headRefOid}`);
        const resource = {
          ...{ id: "PR_9", state: "OPEN", isDraft: true, isCrossRepository: false },
          ...{ headRefName: branch, isInMergeQueue: false, headRefOid },
        };
        return { code: 0, stdout: JSON.stringify({ data: { resource } }), stderr: "" };
      }
      if (/ push .*--force-with-lease/.test(line)) events.push("push");
      if (line.startsWith("gh pr ready")) events.push("ready");
      // The look for the base's new commits: it can take a minute, so it comes after the PR is ready.
      if (/ fetch /.test(line)) events.push("fetch the base");
      return run(bin, args, ...rest);
    };
    d.sleep = async (ms) => {
      events.push("wait");
      assert.ok(ms > 0);
      assert.ok(events.length < 500, "the wait has no limit");
    };
    const r = await lift(ws, "app", d);
    return { ...r, out: r.lines.join("\n"), events, fixing: readPrFiles(ws)[0].fm.fixing };
  } finally {
    clean(ws);
  }
}

test("pr push marks a held PR ready only once GitHub shows the pushed head (SW-1736)", async () => {
  const r = await push([OLD, OLD, NEW]);
  assert.equal(r.ok, true, r.out);
  assert.deepEqual(r.events, [
    "push",
    `read ${OLD}`,
    "wait",
    `read ${OLD}`,
    "wait",
    `read ${NEW}`,
    "ready",
    "fetch the base",
  ]);
  assert.equal(r.fixing, undefined);
});

test("when GitHub never shows the pushed head, the PR stays on hold and the line says how to lift it (SW-1736)", async () => {
  const r = await push([OLD]);
  assert.equal(r.ok, false);
  assert.ok(r.events.includes("wait"), "it waited");
  assert.ok(!r.events.includes("ready"), r.events.join(", "));
  assert.equal(r.fixing, "a race");
  assert.match(r.out, /pushed .*\n.*still on hold: .*abc123.*new777.*pr hold app --done/s);
});

test("a PR that stays a draft for another reason is not waited for (SW-1736)", async () => {
  const r = await push([OLD], { hold: "the ruleset" });
  assert.equal(r.ok, true, r.out);
  assert.deepEqual(r.events, ["push", `read ${OLD}`, "fetch the base"]);
  assert.equal(r.fixing, undefined);
});

const done = (ws, repo, d) => holdPr(ws, repo, { done: true }, d);

test("pr hold --done after a git push waits until GitHub shows origin's commit (SW-1736)", async () => {
  const r = await push([OLD, OLD, NEW], {}, { lift: done, origin: { stdout: NEW } });
  assert.equal(r.ok, true, r.out);
  assert.deepEqual(r.events, [
    ...[`read ${OLD}`, "wait", `read ${OLD}`, "wait", `read ${NEW}`],
    "ready",
  ]);
  assert.equal(r.fixing, undefined);
  const late = await push([OLD], {}, { lift: done, origin: { stdout: NEW } });
  assert.equal(late.ok, false);
  assert.ok(!late.events.includes("ready"), late.events.join(", "));
  assert.match(late.out, /still on hold: .*abc123.*new777.*pr hold app --done/s);
});

test("pr hold --done with nothing pushed doesn't wait (SW-1736)", async () => {
  const r = await push([OLD], {}, { lift: done });
  assert.deepEqual([r.ok, r.events], [true, [`read ${OLD}`, "ready"]], r.out);
});

test("pr hold --done keeps the hold when it can't read origin's branch (SW-1736)", async () => {
  const r = await push([OLD], {}, { lift: done, origin: { code: 128, stderr: "no route" } });
  assert.deepEqual([r.ok, r.events, r.fixing], [false, [`read ${OLD}`], "a race"], r.out);
  assert.match(r.out, /still on hold: cannot read .* on origin: no route/);
});

test("rule 5 says a skipped review of a PR that is no longer a draft is not 'no automated review' (SW-1736)", () => {
  const rule5 = buildPrRulesMd("p/")
    .split("\n")
    .find((l) => l.startsWith("5. "));
  assert.match(
    rule5,
    /skipped on a PR that is no longer a draft does not count as "no automated review"/,
  );
});
