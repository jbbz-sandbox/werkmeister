// SW-1535: icm's standards gate as init, check and sync set it up, and the build stages' step that
// relies on it. The deny itself is tested in gate.test.mjs.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { decide } from "../dist/gate.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const icm = strategyById("icm");
const manifestPath = (root) => path.join(root, ".werkmeister", "standards.json");

/**
 * An initialised workspace with one repo, over a standards tree of the universal `comments` and
 * *standards* (name → globs), active when *add* names them.
 */
async function withIcm(
  fn,
  { inputs = {}, standards = { ui: ["**/*.tsx"] }, add = Object.keys(standards) } = {},
) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "icm-gate-init-")));
  const std = path.join(tmp, "standards");
  const standard = (domain, globs, more = "") => {
    fs.mkdirSync(path.join(std, domain), { recursive: true });
    fs.writeFileSync(
      path.join(std, domain, "STANDARD.md"),
      `---\ndomain: ${domain}\n${more}applies_to: ${JSON.stringify(globs)}\nsummary: ${domain} sum\n---\n\n# ${domain} body\n`,
    );
  };
  standard("comments", ["**/*"], "universal: 1\n");
  for (const [domain, globs] of Object.entries(standards)) standard(domain, globs);
  const root = path.join(tmp, "ws");
  fs.mkdirSync(path.join(root, "demo-repo", ".git"), { recursive: true });
  fs.mkdirSync(path.join(root, ".werkmeister"));
  const all = {
    context_strategy: "icm",
    work_type: "feature",
    feature: "demo",
    services: "backend",
    ...inputs,
  };
  fs.writeFileSync(
    path.join(root, ".werkmeister", "workspace.yml"),
    Object.entries({ ...all, standards_override: { add } })
      .map(([k, v]) => `${k}: ${JSON.stringify(v)}\n`)
      .join(""),
  );
  try {
    await withSandboxHome(
      () =>
        withReporter(collectingReporter(), async () => {
          icm.init({
            workspaceRoot: root,
            workspaceName: "ws",
            repos: [["demo-repo", "me/demo"]],
            task: "t",
            meta: { FEATURE: "demo", SERVICES: "backend" },
            inputs: all,
            hasServiceMap: false,
            configOverride: null,
          });
          await fn(root, std);
        }),
      { config: `overrides:\n  standards_dir: ${std}\n` },
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test("init writes a gate manifest naming each active standard's file, with no phase_gate", async () => {
  await withIcm((root, std) => {
    const entry = (domain, glob) => ({
      applies_to: [glob],
      summary: `${domain} sum`,
      path: path.join(std, domain, "STANDARD.md"),
    });
    assert.deepEqual(JSON.parse(fs.readFileSync(manifestPath(root), "utf8")), {
      generated_by: "werkmeister workspace init",
      universal: ["comments"],
      domains: { comments: entry("comments", "**/*"), ui: entry("ui", "**/*.tsx") },
      strategy: "icm",
    });
  });
});

// The ticket's case: a TypeScript test written in the reproduce stage. The gate sees files, not stages.
test("a TypeScript test and a reproduce-stage probe get testing, typescript and security in one deny", async () => {
  const standards = {
    testing: ["**/*.test.ts", "**/*.test.mjs"],
    typescript: ["**/*.ts", "**/*.mjs"],
    security: ["**/*.ts", "**/*.mjs"],
  };
  await withIcm(
    (root) => {
      for (const [session, rel] of [
        ["s1", "demo-repo/src/a.test.ts"],
        ["s2", "stages/01_reproduce/output/probe.test.mjs"],
      ]) {
        const reason = decide(root, session, path.join(root, rel));
        assert.match(reason, /below: `comments`, `security`, `testing`, `typescript`\. Apply/, rel);
        for (const name of Object.keys(standards)) assert.ok(reason.includes(`# ${name} body`));
        assert.equal(decide(root, session, path.join(root, rel)), null, rel);
      }
    },
    { inputs: { work_type: "bugfix" }, standards },
  );
});

for (const [workType, stage] of [
  ["feature", "03_implement"],
  ["bugfix", "02_fix"],
  ["refactor", "02_implement"],
  ["w9r-extension", "02_build"],
])
  test(`${workType}: ${stage} reads up front only what the gate does not bring`, async () => {
    for (const [harness, gated] of [
      ["claude", true],
      ["opencode", true],
      ["mcp", false],
    ])
      await withIcm(
        (root) => {
          const read = (dir) =>
            fs.readFileSync(path.join(root, "stages", dir, "CONTEXT.md"), "utf8");
          assert.match(
            read(stage),
            /rows `comments`, `ui`, `ponytail`/,
            "the inputs name every row",
          );
          const upFront =
            /then read the standards rows above whose Applies-when is any code edit\. Do not read the other rows up front/;
          assert.equal(upFront.test(read(stage)), gated, harness);
          const everyRow = "then read the standards rows above.";
          assert.equal(read(stage).includes(everyRow), !gated, harness);
          for (const other of fs.readdirSync(path.join(root, "stages")).filter((d) => d !== stage))
            assert.doesNotMatch(read(other), upFront, other);
        },
        { inputs: { work_type: workType, harness } },
      );
  });

test("no generated file asks to restate a rule beside each edit; the gate delivers the rules", async () => {
  await withIcm((root) => {
    for (const rel of fs.readdirSync(root, { recursive: true, encoding: "utf8" })) {
      const file = path.join(root, rel);
      if (fs.statSync(file).isFile())
        assert.doesNotMatch(fs.readFileSync(file, "utf8"), /restate the (one )?rule/i, rel);
    }
  });
});

test("compact and clear gate a delivered standard again; startup and resume don't", async () => {
  await withIcm((root) => {
    const edit = () => decide(root, "s1", path.join(root, "demo-repo", "a.tsx"));
    const start = (source) => icm.sessionContext(root, { session_id: "s1", source });
    assert.match(edit(), /# ui body/);
    for (const source of ["startup", "resume"]) {
      assert.equal(start(source), null);
      assert.equal(edit(), null, source);
    }
    for (const source of ["compact", "clear"]) {
      assert.equal(start(source), null);
      assert.match(edit(), /# comments body[\s\S]*# ui body/, source);
      assert.equal(edit(), null);
    }
  });
});

test("check names a stale or missing gate manifest; sync fixes it and touches nothing else", async () => {
  await withIcm((root) => {
    const good = fs.readFileSync(manifestPath(root), "utf8");
    const agents = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
    for (const damage of [
      () => fs.writeFileSync(manifestPath(root), "{}"),
      () => fs.rmSync(manifestPath(root)),
    ]) {
      damage();
      assert.deepEqual(icm.check(root), ["stale: .werkmeister/standards.json"]);
      assert.deepEqual(icm.sync(root), { wrote: [".werkmeister/standards.json"] });
      assert.equal(fs.readFileSync(manifestPath(root), "utf8"), good);
      assert.deepEqual(icm.check(root), []);
    }
    assert.equal(fs.readFileSync(path.join(root, "AGENTS.md"), "utf8"), agents);
  });
});

test("feature up's refresh says so, once, when the standards tree is gone and the gate goes off", async () => {
  await withIcm(async (root, std) => {
    const refresh = async () => {
      const c = collectingReporter();
      await withReporter(c, async () => icm.refresh(root));
      return c.text();
    };
    assert.equal(await refresh(), "");
    fs.rmSync(std, { recursive: true });
    const log = await refresh();
    assert.equal(log.match(/standards tree not found/g)?.length, 1, log);
    assert.match(log, /the standards gate is off/);
    assert.ok(!fs.existsSync(manifestPath(root)));
  });
});

test("a manifest nothing gates any more, such as jit's, is drift that sync removes", async () => {
  await withIcm(
    (root) => {
      assert.ok(!fs.existsSync(manifestPath(root)), "only the universal standard is active");
      fs.writeFileSync(manifestPath(root), '{"domains":{},"phase_gate":{"note":"decision"}}');
      assert.deepEqual(icm.check(root), ["stale: .werkmeister/standards.json"]);
      assert.deepEqual(icm.sync(root), { wrote: [".werkmeister/standards.json"] });
      assert.ok(!fs.existsSync(manifestPath(root)));
    },
    { add: [] },
  );
});
