// SW-120: the Open PRs tab searches the registry repos' owners, read from each clone's
// origin, never all of GitHub. `gh` is withFakeGh's fake, reached through $WERKMEISTER_GH_BIN (SW-148);
// nothing reaches GitHub.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { getOpenPrs } from "../dist/sandbox.js";
import { runCapture } from "../dist/tool_bins.js";
import { cloneOrigins, withFakeGh, withSandboxHome } from "./fixtures.mjs";

const callsOf = (bin) =>
  fs
    .readFileSync(path.join(path.dirname(bin), "calls"), "utf8")
    .trim()
    .split("\n");

test("getOpenPrs searches every owner of the registry repos", async () => {
  const repos = cloneOrigins(fs.mkdtempSync(path.join(os.tmpdir(), "open-prs-")), {
    web: "acme-corp/web",
    api: "other-co/api",
  });
  try {
    await withSandboxHome(
      async () => {
        await withFakeGh({}, async (bin) => {
          await getOpenPrs();
          const calls = callsOf(bin);
          assert.equal(calls[0], "api user --jq .login");
          const searches = calls.filter((c) => c.startsWith("search prs"));
          assert.equal(searches.length, 2);
          for (const s of searches) {
            assert.match(s, /--owner=acme-corp --owner=other-co(\s|$)/);
          }
        });
      },
      {
        config: `paths:\n  repos_root: ${repos}\n`,
        services: "services: {}\nrepos:\n  web: {}\n  api: {}\n",
      },
    );
  } finally {
    fs.rmSync(repos, { recursive: true, force: true });
  }
});

test("getOpenPrs lists no PRs, says why once, and searches nothing when no registry repo has a GitHub origin", async () => {
  await withSandboxHome(
    async () => {
      await withFakeGh({}, async (bin) => {
        const reporter = collectingReporter();
        const r = await withReporter(reporter, () => getOpenPrs());
        assert.deepEqual({ mine: r.mine, others: r.others }, { mine: [], others: [] });
        assert.equal(reporter.text().match(/No registry repo has a GitHub origin/g)?.length, 1);
        assert.deepEqual(
          callsOf(bin).filter((c) => c.startsWith("search")),
          [],
        );
      });
    },
    {
      config: `paths:\n  repos_root: ${path.join(os.tmpdir(), "no-such-repos-root")}\n`,
      services: "services: {}\nrepos:\n  web: {}\n",
    },
  );
});

test("runCapture's gh is the fake, which fails closed on a subcommand it doesn't cover", async () => {
  await withFakeGh({}, async (bin) => {
    const res = await runCapture("gh", ["repo", "delete", "acme-corp/x"]);
    assert.equal(res.code, 1);
    assert.match(res.stderr, /fake gh: unhandled: repo delete/);
    assert.deepEqual(callsOf(bin), ["repo delete acme-corp/x"]);
  });
});
