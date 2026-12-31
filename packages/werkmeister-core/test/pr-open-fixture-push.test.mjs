// SW-381: under WERKMEISTER_FIXTURE, `pr open` must not push to a real remote. It pushes to a
// local origin (the fixture's bare repo), skips any other, and is unchanged outside fixtures.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

import { FIXTURE_RECORD_BRANCH } from "../dist/fixture_workspace.js";
import { defaultDeps, openPrs } from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** The gate fixture, inited, with every git push (and, with *origin*, fetch) recorded and answered instead of run. */
async function withGateFixture(fn, { origin, pushCode = 0, pushErr = "denied" } = {}) {
  await withFixtureWorkspace(
    async (fx) => {
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      if (origin) git(fx.repo, "remote", "set-url", "origin", origin);
      const deps = defaultDeps();
      deps.sleep = async () => {};
      const real = deps.run;
      const pushes = [];
      const fetches = [];
      deps.run = async (bin, args, cwd) => {
        if (bin === "git" && args.includes("push") && !args.includes("--delete")) {
          pushes.push(args);
          // The gate's dry run (SW-408) passes; the real push answers pushCode (an array: one per try).
          const code = args.includes("--dry-run") ? 0 : [pushCode].flat()[0];
          if (!args.includes("--dry-run") && Array.isArray(pushCode)) pushCode.shift();
          if (origin) return { code, stdout: "", stderr: code ? pushErr : "" };
        }
        // SW-669: the gate's base row fetches; a GitHub origin here is fake, so answer it offline.
        if (origin && bin === "git" && args.includes("fetch")) {
          fetches.push(args);
          return { code: 0, stdout: "", stderr: "" };
        }
        return real(bin, args, cwd);
      };
      await fn(fx, deps, pushes, fetches);
    },
    { gate: true },
  );
}

test("a fixture with a local origin pushes there and opens through the fake gh", async () => {
  await withGateFixture(async (fx, deps, pushes) => {
    const { ok, lines } = await openPrs(fx.workspace, undefined, deps);
    assert.equal(ok, true, lines.join("\n"));
    assert.deepEqual(pushes, [
      ["-C", fx.repo, "push", "--dry-run", "--no-verify", "origin", "--", "me/demo"],
      ["-C", fx.repo, "push", "-u", "origin", "--", "me/demo"],
    ]);
    assert.equal(
      git(`${fx.root}/remotes/o/app.git`, "rev-parse", "me/demo"),
      git(fx.repo, "rev-parse", "HEAD"),
    );
    assert.ok(lines.includes("app: open https://github.com/o/app/pull/1"), lines.join("\n"));
    // SW-437: every run that opens a PR says whether pr watch will wake this session.
    assert.match(lines.join("\n"), /^pr watch: (scheduled|NOT scheduled)/m);
    // The record (the opened PR file) is committed and pushed to the workspace's own origin.
    assert.equal(
      git(`${fx.root}/remotes/o/ws.git`, "log", "-1", "--format=%s", FIXTURE_RECORD_BRANCH),
      "chore: record opened PR(s)",
    );
  });
});

test("a fixture whose origin is GitHub skips the push and the gate's dry run, and says so", async () => {
  await withGateFixture(
    async (fx, deps, pushes, fetches) => {
      const { lines } = await openPrs(fx.workspace, undefined, deps);
      assert.deepEqual(pushes, []);
      assert.deepEqual(fetches, [], "the base row counts against the local ref, no fetch (SW-669)");
      assert.match(lines.join("\n"), /✓ base: up to date with origin\/main/);
      assert.ok(lines.includes("app: push skipped (fixture)"), lines.join("\n"));
      assert.match(lines.join("\n"), /✓ push: skipped \(fixture, origin is not local\)/);
    },
    { origin: "git@github.com:o/app.git" },
  );
});

test("outside a fixture the push to GitHub runs as before, and its failure ends that PR file", async () => {
  await withGateFixture(
    async (fx, deps, pushes) => {
      delete process.env.WERKMEISTER_FIXTURE;
      const { ok, lines } = await openPrs(fx.workspace, undefined, deps);
      assert.equal(ok, false);
      assert.deepEqual(pushes, [
        ["-C", fx.repo, "push", "--dry-run", "--no-verify", "origin", "--", "me/demo"],
        ["-C", fx.repo, "push", "-u", "origin", "--", "me/demo"],
      ]);
      assert.ok(lines.includes("app: push failed — denied"), lines.join("\n"));
    },
    { origin: "git@github.com:o/app.git", pushCode: 1 },
  );
});

test("a push GitHub refuses once with publickey is retried, and the PR opens (SW-410)", async () => {
  await withGateFixture(
    async (fx, deps, pushes) => {
      delete process.env.WERKMEISTER_FIXTURE;
      deps.run = (
        (run) => async (bin, args, cwd) =>
          bin === "gh" && args[1] === "list"
            ? { code: 0, stdout: "https://github.com/o/app/pull/1\n", stderr: "" }
            : run(bin, args, cwd)
      )(deps.run);
      const { ok, lines } = await openPrs(fx.workspace, undefined, deps);
      assert.equal(ok, true, lines.join("\n"));
      assert.equal(pushes.filter((a) => !a.includes("--dry-run")).length, 2);
    },
    {
      origin: "git@github.com:o/app.git",
      pushCode: [1, 0],
      pushErr: "git@github.com: Permission denied (publickey).",
    },
  );
});

test("a push GitHub keeps refusing stops after 3 tries and points at GitHub's status (SW-410)", async () => {
  await withGateFixture(
    async (fx, deps, pushes) => {
      delete process.env.WERKMEISTER_FIXTURE;
      const { ok, lines } = await openPrs(fx.workspace, undefined, deps);
      assert.equal(ok, false);
      assert.equal(pushes.filter((a) => !a.includes("--dry-run")).length, 3);
      assert.match(lines.join("\n"), /push failed — git@github\.com: Permission denied/);
      assert.match(lines.join("\n"), /githubstatus\.com/);
    },
    {
      origin: "git@github.com:o/app.git",
      pushCode: [1, 1, 1],
      pushErr: "git@github.com: Permission denied (publickey).",
    },
  );
});

// SW-1198: a failed push or gh pr create adds githubstatus.com's verdict, and nothing when it says nothing.
const OUTAGE =
  "GitHub Pull Requests: partial_outage; nothing was created; retry when https://www.githubstatus.com shows it operational";

const failingCreate = (deps) => {
  const run = deps.run;
  deps.run = async (bin, args, cwd) =>
    bin === "gh" && args[1] === "list"
      ? { code: 0, stdout: "", stderr: "" }
      : bin === "gh" && args[1] === "create"
        ? { code: 1, stdout: "", stderr: "GraphQL: Something went wrong" }
        : run(bin, args, cwd);
};

for (const [name, status, want] of [
  ["an outage line", OUTAGE, `  ${OUTAGE}`],
  ["no extra line when status reads operational or fails", null, null],
]) {
  test(`a failed push gets ${name} (SW-1198)`, async () => {
    await withGateFixture(
      async (fx, deps) => {
        delete process.env.WERKMEISTER_FIXTURE;
        deps.githubStatus = async () => status;
        const { ok, lines } = await openPrs(fx.workspace, undefined, deps);
        assert.equal(ok, false);
        const i = lines.findIndex((l) => l.includes("push failed — denied"));
        assert.ok(i >= 0, lines.join("\n"));
        assert.equal(
          lines.includes(OUTAGE) || lines.includes(`  ${OUTAGE}`),
          !!want,
          lines.join("\n"),
        );
        if (want) assert.equal(lines[i + 1], want);
      },
      { origin: "git@github.com:o/app.git", pushCode: 1 },
    );
  });

  test(`a failed gh pr create gets ${name} (SW-1198)`, async () => {
    await withGateFixture(
      async (fx, deps) => {
        delete process.env.WERKMEISTER_FIXTURE;
        failingCreate(deps);
        deps.githubStatus = async () => status;
        const { ok, lines } = await openPrs(fx.workspace, undefined, deps);
        assert.equal(ok, false);
        const i = lines.findIndex((l) =>
          l.includes("gh pr create failed — GraphQL: Something went wrong"),
        );
        assert.ok(i >= 0, lines.join("\n"));
        assert.equal(lines.includes(`  ${OUTAGE}`), !!want, lines.join("\n"));
        if (want) assert.equal(lines[i + 1], want);
      },
      { origin: "git@github.com:o/app.git" },
    );
  });
}

test("the default githubStatus makes no network call under a fixture (SW-1198)", async () => {
  await withGateFixture(async (_fx, deps) => {
    assert.ok(process.env.WERKMEISTER_FIXTURE);
    assert.equal(await deps.githubStatus(), null);
  });
});
