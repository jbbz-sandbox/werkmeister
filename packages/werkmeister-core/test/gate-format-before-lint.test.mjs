// SW-1496: a file edited after the agent last ran the repo's `format:` command failed the gate's lint row on
// formatting, and each time cost a full rerun. The gate now runs `format:` on the branch's changed files before lint.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { gateTests } from "../dist/pr_lifecycle.js";
import { withSandboxHome } from "./fixtures.mjs";
import { clean, DIFF_API, deps, failed, gate, icmWorkspace, REGISTRY } from "./gate-helpers.mjs";

const FORMAT = "pnpm fmt {files}";
const WITH_FORMAT = {
  repos: { app: { ...REGISTRY.repos.app, lint: "pnpm lint", format: FORMAT } },
};

/** deps whose `git hash-object` answers *before* until the format exec ran, then *after*. */
function formatting(table, { before = "aaa\n", after = "bbb\n", over = WITH_FORMAT } = {}) {
  const d = deps(table, over);
  const inner = d.run;
  let formatted = false;
  d.run = async (bin, args, ...rest) => {
    const r = await inner(bin, args, ...rest);
    const line = d.calls.at(-1);
    if (line.includes("pnpm fmt")) formatted = true;
    if (bin === "git" && args.includes("hash-object"))
      return { ...r, stdout: formatted ? after : before };
    return r;
  };
  return d;
}

const execs = (d) => d.calls.filter((c) => c.startsWith("docker exec "));

/** The changed file on disk: the gate formats only files that still exist. */
function withFile(ws) {
  fs.mkdirSync(path.join(ws, "app", "apps", "api"), { recursive: true });
  fs.writeFileSync(path.join(ws, "app", "apps", "api", "x.ts"), "export const x = 1;\n");
  return ws;
}

function implementWorkspace() {
  const ws = icmWorkspace({ files: {}, exercise: null, researchDone: false });
  fs.mkdirSync(path.join(ws, "app", ".git"), { recursive: true });
  return withFile(ws);
}
const MERGE_BASE = [/merge-base origin\/main HEAD$/, { stdout: "abc\n" }];
const UNCOMMITTED = [/diff --name-only abc$/, { stdout: "apps/api/x.ts\n" }];

test("gate --tests: format runs on the changed files before lint and names what it rewrote (SW-1496)", async () => {
  const ws = implementWorkspace();
  try {
    const d = formatting([MERGE_BASE, UNCOMMITTED]);
    const g = await withSandboxHome(() => gateTests(ws, undefined, d));
    const run = execs(d);
    const fmt = run.findIndex((c) => c.endsWith("sh -c pnpm fmt 'apps/api/x.ts'"));
    const lint = run.findIndex((c) => c.endsWith("sh -c pnpm lint"));
    assert.ok(fmt >= 0, `format ran on the changed file:\n${run.join("\n")}`);
    assert.ok(fmt < lint, "format ran before lint");
    assert.equal(g.ok, true, g.lines.join("\n"));
    assert.ok(
      g.lines.some((l) => /✓ format: .*rewrote apps\/api\/x\.ts/.test(l)),
      g.lines.join("\n"),
    );
  } finally {
    clean(ws);
  }
});

test("gate: format rewriting a committed file fails its row, names the file, and runs no test row (SW-1496)", async () => {
  const ws = withFile(icmWorkspace());
  try {
    const d = formatting([DIFF_API]);
    const g = await gate(ws, d);
    assert.ok(failed(g).includes("format"), JSON.stringify(g.checks));
    assert.match(
      g.checks.find((c) => c.name === "format").detail,
      /^rewrote apps\/api\/x\.ts: amend them into the ticket's commit, then rerun\n/,
    );
    assert.ok(!execs(d).some((c) => c.endsWith("sh -c pnpm lint")), "no lint row ran");
    assert.ok(!d.calls.some((c) => c.includes("npm test -w api")), "no test row ran");
  } finally {
    clean(ws);
  }
});

test("gate: format that rewrites nothing passes its row and lint runs as before (SW-1496)", async () => {
  const ws = withFile(icmWorkspace());
  try {
    const d = formatting([DIFF_API], { after: "aaa\n" });
    const g = await gate(ws, d);
    assert.deepEqual(failed(g), []);
    assert.ok(execs(d).some((c) => c.endsWith("sh -c pnpm fmt 'apps/api/x.ts'")));
    assert.ok(execs(d).some((c) => c.endsWith("sh -c pnpm lint")));
  } finally {
    clean(ws);
  }
});

test("gate: a non-zero format exit fails its row and lint still runs (SW-1496)", async () => {
  const ws = withFile(icmWorkspace());
  try {
    const d = formatting([DIFF_API, [/sh -c pnpm fmt/, { code: 1, stderr: "x.ts lint error" }]], {
      after: "aaa\n",
    });
    const g = await gate(ws, d);
    assert.deepEqual(failed(g), ["format"]);
    assert.ok(execs(d).some((c) => c.endsWith("sh -c pnpm lint")));
  } finally {
    clean(ws);
  }
});

test("gate: a changed file that no longer exists is not passed, and none left runs no format (SW-1496)", async () => {
  const ws = icmWorkspace();
  try {
    const d = formatting([DIFF_API]);
    const g = await gate(ws, d);
    assert.ok(!g.checks.some((c) => c.name === "format"), JSON.stringify(g.checks));
    assert.ok(!d.calls.some((c) => c.includes("pnpm fmt")));
  } finally {
    clean(ws);
  }
});

test("gate: a $& or $' in a changed file's name is passed as written (SW-1496)", async () => {
  const ws = icmWorkspace();
  const name = "apps/api/a$&b$'c.ts";
  fs.mkdirSync(path.join(ws, "app", "apps", "api"), { recursive: true });
  fs.writeFileSync(path.join(ws, "app", name), "");
  try {
    const diff = [DIFF_API[0], { stdout: `${name}\n` }];
    const d = formatting([diff], { after: "aaa\n" });
    await gate(ws, d);
    assert.ok(
      execs(d).some((c) => c.endsWith(`sh -c pnpm fmt 'apps/api/a$&b$'\\''c.ts'`)),
      execs(d).join("\n"),
    );
  } finally {
    clean(ws);
  }
});

test("gate: a format: without {files} runs as written (SW-1496)", async () => {
  const ws = withFile(icmWorkspace());
  try {
    const over = { repos: { app: { ...REGISTRY.repos.app, format: "./gradlew spotlessApply" } } };
    const d = formatting([DIFF_API], { after: "aaa\n", over });
    await gate(ws, d);
    assert.ok(execs(d).some((c) => c.endsWith("sh -c ./gradlew spotlessApply")));
  } finally {
    clean(ws);
  }
});

test("gate: a repo with no format: runs no format step and has no format row (SW-1496)", async () => {
  const ws = withFile(icmWorkspace());
  try {
    const d = deps([DIFF_API], { repos: { app: { ...REGISTRY.repos.app, lint: "pnpm lint" } } });
    const g = await gate(ws, d);
    assert.ok(!g.checks.some((c) => c.name === "format"));
    assert.ok(!d.calls.some((c) => c.includes("pnpm fmt")));
  } finally {
    clean(ws);
  }
});
