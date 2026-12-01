// SW-1297: a group member verified with no code change ships no commit (Rebase and merge drops an
// empty one). The gate's group row accepts a member the PR body lists under "verified, no change:",
// and warns on an empty commit.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { dotDir } from "../dist/config.js";
import { verifiedNoChange } from "../dist/pr_lifecycle.js";
import {
  clean,
  DIFF_API,
  deps,
  failed,
  gate,
  icmWorkspace,
  PASS_BODY,
  prFile,
} from "./gate-helpers.mjs";

const LOG = /^git -C \S+ log --format=%s origin\/main\.\.HEAD$/;
const STAT = /^git -C \S+ log --no-merges --format=%x00%s --shortstat origin\/main\.\.HEAD$/;

async function groupRow({ subjects, stat = "", body = PASS_BODY }) {
  const ws = icmWorkspace({ files: { app: prFile({ body }) } });
  fs.appendFileSync(path.join(dotDir(ws), "workspace.yml"), "group:\n  - SW-2\n  - SW-3\n");
  try {
    const g = await gate(
      ws,
      deps([[LOG, { stdout: subjects }], [STAT, { stdout: stat }], DIFF_API]),
    );
    assert.deepEqual(failed(g), []);
    return g.checks.find((c) => c.name === "group")?.detail;
  } finally {
    clean(ws);
  }
}

test("a member listed under verified, no change needs no commit", async () => {
  const body = `${PASS_BODY}\nVerified, no change:\n- SW-3: already fixed by SW-2's change (exercise row 4)\n`;
  const detail = await groupRow({ subjects: "o/app#7 lead\nSW-2 member\n", body });
  assert.equal(
    detail,
    "every group: member has a commit or is listed as verified, no change (SW-3): SW-2, SW-3",
  );
});

test("an unlisted member with no commit still warns, and names the verified list", async () => {
  const detail = await groupRow({ subjects: "o/app#7 lead\nSW-2 member\n" });
  assert.match(detail, /^warning: SW-3 has no commit .*list it under "verified, no change:"/);
});

test("an empty commit warns that Rebase and merge drops it", async () => {
  const stat =
    "\0o/app#7 lead\n\n 1 file changed, 2 insertions(+)\n\0SW-3 nothing changed\n\0SW-2 member\n\n 1 file changed\n";
  const detail = await groupRow({
    subjects: "o/app#7 lead\nSW-3 nothing changed\nSW-2 member\n",
    stat,
  });
  assert.match(
    detail,
    /^warning: empty commit "SW-3 nothing changed" \(app\): Rebase and merge drops it/,
  );
  assert.match(detail, /every group: member has a commit: SW-2, SW-3$/);
});

test("verifiedNoChange reads the line and the list under it, up to a blank line", () => {
  const keys = verifiedNoChange(
    "Summary SW-9\n\nverified, no change: SW-4\n- sw-5 covered\n- SW-6\n\nSW-7 elsewhere\n",
  );
  assert.deepEqual([...keys].sort(), ["SW-4", "SW-5", "SW-6"]);
  // Named mid-line in a member list, it covers that line only, not the members after it.
  const mixed = verifiedNoChange(
    "Members:\n- SW-1300: verified, no change (exercise.md)\n- SW-1309: worktree guard\n- SW-1312: search\n",
  );
  assert.deepEqual([...mixed], ["SW-1300"]);
});
