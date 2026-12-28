// SW-1633: a PR file's `base:` reached `git fetch` with nothing before it to end the options, so
// `base: "--upload-pack=<program>"` ran that program. Real git against a local origin.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { claimCallbacks, defaultDeps, gatePrs, newPr, readPrFiles } from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

/** *fn* in a gate fixture whose PR file's base is an option naming a script; the script must never run. */
const withOptionBase = (fn, prFields = {}) =>
  withFixtureWorkspace(
    async (fx) => {
      const ran = path.join(fx.root, "ran");
      const script = path.join(fx.root, "marker.sh");
      fs.writeFileSync(script, `#!/bin/sh\ntouch ${ran}\nexit 1\n`, { mode: 0o755 });
      const option = `--upload-pack=${script}`;
      assert.throws(() =>
        execFileSync("git", ["-C", fx.repo, "fetch", "-q", "origin", option], { stdio: "pipe" }),
      );
      assert.equal(fs.existsSync(ran), true, "git runs the script when nothing ends the options");
      fs.rmSync(ran);
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      const pr = readPrFiles(fx.workspace)[0].path;
      const text = fs.readFileSync(pr, "utf8").replace(/^base: .*$/m, `base: "${option}"`);
      assert.ok(text.includes(option), text);
      fs.writeFileSync(pr, text);
      await fn(fx, option);
      assert.equal(fs.existsSync(ran), false, "git ran the program base: names");
    },
    { gate: true, prFields },
  );

test("pr gate: a base: that is a git option fails the base row and runs nothing (SW-1633)", async () => {
  await withOptionBase(async (fx, option) => {
    const { ok, lines } = await gatePrs(fx.workspace);
    const out = lines.join("\n");
    assert.equal(ok, false, out);
    assert.ok(out.includes(`✗ base: cannot check against origin/${option}`), out);
    assert.match(out, /✗ tests: not run/);
  });
});

test("pr new: a base: that is a git option fails the fetch and runs nothing (SW-1633)", async () => {
  await withOptionBase(
    async (fx) => {
      await assert.rejects(newPr(fx.workspace, "app", "next"), /git fetch failed/);
    },
    { status: "shipped" },
  );
});

test("pr watch: with no base name from GitHub, the conflict check's fetch runs nothing (SW-1633)", async () => {
  await withOptionBase(
    async (fx, option) => {
      const view = JSON.stringify({
        state: "OPEN",
        mergeable: "CONFLICTING",
        headRefOid: "a".repeat(40),
        statusCheckRollup: [],
        reviews: [],
        comments: [],
      });
      const real = defaultDeps();
      const fetches = [];
      const deps = {
        ...real,
        run: async (bin, args, ...rest) => {
          if (bin === "gh")
            return { code: 0, stderr: "", stdout: args[1] === "view" ? view : "[]" };
          if (args.includes("fetch")) fetches.push(args.join(" "));
          return real.run(bin, args, ...rest);
        },
      };
      const lock = path.join(fx.root, "pr-callbacks.lock");
      await claimCallbacks([fx.workspace], { desktop: true }, deps, lock);
      assert.ok(
        fetches.some((f) => f.includes(option)),
        `the conflict check fetched: ${JSON.stringify(fetches)}`,
      );
    },
    { status: "open", url: "https://github.com/o/app/pull/1", session: "s1" },
  );
});
