// SW-1312: at release, `pr status` looks for open tickets the shipped change may have covered. One
// that names a file the PR changed gets a comment; one matching only the words is printed. Only on
// the move to Done, so a rerun comments nothing.

import assert from "node:assert/strict";
import { test } from "node:test";

import { refreshPrStatus } from "../dist/pr_lifecycle.js";
import { clean, deps, icmWorkspace, prFile } from "./gate-helpers.mjs";

function tracker() {
  const updates = [];
  const searches = [];
  return {
    updates,
    searches,
    fetchIssue: async () => ({ ref: "o/app#7", status: "Open", title: "Feature flags reload" }),
    searchOpen: async (terms) => {
      searches.push(terms);
      return [
        { ref: "o/app#7", title: "Feature flags reload" },
        { ref: "o/app#8", title: "Flags go stale", description: "See src/feature_flags.ts:40" },
        { ref: "o/app#9", title: "Reload feature flags on SIGHUP", description: "no file named" },
        { ref: "o/app#10", title: "Flag docs", description: "feature_flags.ts needs a comment" },
      ];
    },
    updateIssue: async (ref, u) => updates.push([ref, u.status, u.comment]),
  };
}

test("pr status comments on an open ticket naming a shipped file, prints a word match, once", async () => {
  const ws = icmWorkspace({
    files: { app: prFile({ status: "open", extra: "url: https://x/pr/9\n" }) },
  });
  try {
    const t = tracker();
    const table = [
      [/^gh pr view/, { stdout: JSON.stringify({ state: "MERGED", mergeCommit: { oid: "abc" } }) }],
      [/tag --contains abc/, { stdout: "v1.2.0\n" }],
      [
        /diff --name-only origin\/main\.\.\.HEAD$/,
        { stdout: "src/feature_flags.ts\n.changeset/x.md\n" },
      ],
    ];
    const r = await refreshPrStatus(ws, deps(table, { tracker: t }));
    const out = r.lines.join("\n");
    assert.deepEqual(t.searches, ["Feature flags reload"]);
    assert.deepEqual(
      t.updates.map(([ref]) => ref),
      ["o/app#7", "o/app#8"],
    );
    assert.match(
      t.updates[1][2],
      /^Part of this may have shipped in o\/app#7: its PR changed src\/feature_flags\.ts/,
    );
    assert.match(out, /o\/app#8 names src\/feature_flags\.ts, which shipped: commented on it/);
    assert.match(out, /o\/app#9 may overlap \(same words, no file in common\)/);
    // The basename alone is in many tickets: printed for the person, never commented on.
    assert.match(out, /o\/app#10 may overlap \(names feature_flags\.ts, not its path\)/);
    assert.doesNotMatch(out, /o\/app#7 (names|may overlap)/);

    // A rerun: the issue is already Done, nothing moves, nothing is commented again.
    await refreshPrStatus(ws, deps(table, { tracker: t }));
    assert.equal(t.updates.length, 2);
  } finally {
    clean(ws);
  }
});
