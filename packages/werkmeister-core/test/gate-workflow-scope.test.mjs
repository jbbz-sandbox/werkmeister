// SW-1735: GitHub refuses a push that changes .github/workflows/ from a login without the `workflow` scope, and a
// dry run never shows it. The push row reads the login's scopes instead. git, gh and docker are stubs.

import assert from "node:assert/strict";
import { test } from "node:test";

import { gateTests } from "../dist/pr_lifecycle.js";
import { withSandboxHome } from "./fixtures.mjs";
import { API_EXEC, clean, deps, gate, icmWorkspace } from "./gate-helpers.mjs";

const WORKFLOW = ".github/workflows/ci.yml";
const GH_HELPER = "!/usr/bin/gh auth git-credential\n";
const scopes = (list) => ({
  stdout: `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\nX-Oauth-Scopes: ${list}\r\n\r\n{"login":"octo"}`,
});

/** The gate on a branch that changes *files*, pushed to *origin* with what *api* says of the login. */
async function pushRow({
  files = [WORKFLOW, "apps/api/x.ts"],
  origin = "https://github.com/o/app.git",
  helper = GH_HELPER,
  api = scopes("gist, read:org, repo"),
} = {}) {
  const ws = icmWorkspace();
  try {
    const d = deps([
      [/diff --name-only origin\/main\.\.\.HEAD/, { stdout: `${files.join("\n")}\n` }],
      [/remote get-url --push origin$/, { stdout: `${origin}\n` }],
      [/config --get-urlmatch credential\.helper /, { stdout: helper, code: helper ? 0 : 1 }],
      [/^gh api .*\buser$/, api],
    ]);
    const { run } = d;
    let waits;
    d.run = (bin, args, ...rest) => {
      if (bin === "gh" && args.at(-1) === "user") waits = rest[2];
      return run(bin, args, ...rest);
    };
    const g = await gate(ws, d);
    return {
      g,
      waits,
      row: g.checks.find((c) => c.name === "push"),
      tested: d.calls.some((c) => API_EXEC.test(c)),
      asked: d.calls.some((c) => c.startsWith("gh api") && c.endsWith(" user")),
    };
  } finally {
    clean(ws);
  }
}

test("a workflow change and a login without the workflow scope fails the push row before any test (SW-1735)", async () => {
  const { g, row, tested } = await pushRow();
  assert.equal(row.ok, false, JSON.stringify(g.checks));
  assert.match(row.detail, /gh auth refresh -h github\.com -s workflow/);
  assert.ok(row.detail.includes(WORKFLOW), row.detail);
  assert.equal(g.ok, false);
  assert.equal(tested, false, "no test row ran");
});

test("a login with no scopes at all lacks the workflow scope too (SW-1735)", async () => {
  const { row } = await pushRow({ api: scopes("") });
  assert.equal(row.ok, false, row.detail);
});

test("with the workflow scope the push row passes and the tests run (SW-1735)", async () => {
  const { row, tested, asked, waits } = await pushRow({ api: scopes("repo, workflow") });
  assert.equal(waits, 60_000, "a GitHub that stops answering holds the gate a minute, not 30");
  assert.deepEqual([row.ok, row.detail], [true, "can push me/ws to origin"]);
  assert.ok(asked, "the scopes were read");
  assert.ok(tested);
});

for (const [why, opts] of Object.entries({
  "a fine-grained token reports none": {
    api: { stdout: 'HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n{"login":"octo"}' },
  },
  "gh fails": { api: { code: 1, stderr: "gh: not logged in" } },
  "git uses another credential helper": { helper: "osxkeychain\n" },
  "git has no credential helper": { helper: "" },
  "the URL carries its own token": {
    origin: "https://x-access-token:test-token@github.com/o/app.git",
  },
}))
  test(`unknown scopes pass the push row with a note: ${why} (SW-1735)`, async () => {
    const { row, tested } = await pushRow(opts);
    assert.equal(row.ok, true, row.detail);
    assert.match(row.detail, /^can push me\/ws to origin.*could not read.*`workflow` scope/);
    assert.doesNotMatch(row.detail, /test-token/);
    assert.ok(tested);
  });

/** `pr gate --tests` with an uncommitted workflow file and a login holding *held*; *push* is the dry run's answer. */
async function testsGate({ held = "repo", push = {} } = {}) {
  const ws = icmWorkspace();
  try {
    const d = deps([
      [/push --dry-run /, push],
      [/merge-base origin\/main HEAD$/, { stdout: "base1\n" }],
      [/diff --name-only base1$/, { stdout: "apps/api/x.ts\n" }],
      [/ls-files --others --exclude-standard$/, { stdout: `${WORKFLOW}\n` }],
      [/remote get-url --push origin$/, { stdout: "https://github.com/o/app.git\n" }],
      [/config --get-urlmatch credential\.helper /, { stdout: GH_HELPER }],
      [/^gh api .*\buser$/, held === null ? { code: 1 } : scopes(held)],
    ]);
    const g = await withSandboxHome(() => gateTests(ws, undefined, d));
    return { ok: g.ok, out: g.lines.join("\n"), tested: d.calls.some((c) => API_EXEC.test(c)) };
  } finally {
    clean(ws);
  }
}

test("pr gate --tests fails the push row on an uncommitted workflow file too, and still runs the tests (SW-1735)", async () => {
  const { ok, out, tested } = await testsGate();
  assert.equal(ok, false, out);
  assert.match(out, /✗ push: .*gh auth refresh -h github\.com -s workflow/);
  assert.ok(tested);
});

test("a branch rewritten since its last push needs the scope too under --tests (SW-1735)", async () => {
  const push = { code: 1, stderr: " ! [rejected]  me/ws -> me/ws (non-fast-forward)" };
  const lacks = await testsGate({ push });
  assert.equal(lacks.ok, false, lacks.out);
  assert.match(lacks.out, /✗ push: .*gh auth refresh -h github\.com -s workflow/);
  const has = await testsGate({ push, held: "repo, workflow" });
  assert.match(
    has.out,
    /✓ push: can push .*\(rewritten since the last push: `werkmeister pr push`\)$/m,
  );
  const unknown = await testsGate({ push, held: null });
  assert.match(unknown.out, /✓ push: can push .*\(rewritten since .*could not read/);
});

for (const [why, opts] of Object.entries({
  "no workflow file changed": { files: ["apps/api/x.ts", ".github/CODEOWNERS"] },
  "origin is GitHub over SSH": { origin: "git@github.com:o/app.git" },
  "origin is another host": { origin: "https://gitlab.example/o/app.git" },
}))
  test(`the scope check does not apply when ${why} (SW-1735)`, async () => {
    const { row, asked, tested } = await pushRow(opts);
    assert.deepEqual([row.ok, row.detail], [true, "can push me/ws to origin"]);
    assert.equal(asked, false, "the login was not asked about");
    assert.ok(tested, "the gate went on to the tests");
  });
