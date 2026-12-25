// The icm strategy's init: the files icm-ws2 ran with, generated from
// InitContext alone, and the write-once rules that protect a run in progress.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { decide } from "../dist/gate.js";
import { generatedFileCheck } from "../dist/generated_file_check.js";
import { buildClaudeMd } from "../dist/harness/claude/claude_md.js";
import {
  buildPreToolUseGateEntry,
  buildPrGuardEntry,
  buildSessionStartEntry,
  ICM_SESSION_START_COMMAND,
  workspaceAllowRules,
  workspaceDenyRules,
} from "../dist/harness/claude/hooks_gen.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { RUN_LIMITS } from "../dist/run_start.js";
import { PLACEHOLDER_BRIEF_RE } from "../dist/strategies/icm.js";
import { templateFor } from "../dist/strategies/icm_templates.js";
import { strategyById } from "../dist/strategies/index.js";
import { discoverRepos } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withAgentState, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const PROMPT = "## Goal\n\nDocument the backend API.\n\n## Open questions\n\n1. UI or raw spec?";

function walk(root, rel = "") {
  const out = [];
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const child = path.join(rel, e.name);
    if (e.isDirectory()) out.push(...walk(root, child));
    else out.push(child);
  }
  return out.sort();
}

/** A workspace with one repo and a two-module standards tree; returns [root, ctx]. */
async function withIcmWorkspace(
  fn,
  {
    inputs = {},
    meta = { FEATURE: "demo", SERVICES: "backend" },
    dot = ".werkmeister",
    codeDir = false,
  } = {},
) {
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-std-"));
  fs.mkdirSync(path.join(std, "comments"));
  fs.writeFileSync(
    path.join(std, "comments", "STANDARD.md"),
    '---\ndomain: comments\nuniversal: 1\napplies_to:\n  - "**/*"\nsummary: why not what\n---\n\n# Comments\n',
  );
  fs.mkdirSync(path.join(std, "ui"));
  fs.writeFileSync(
    path.join(std, "ui", "STANDARD.md"),
    '---\ndomain: ui\napplies_to:\n  - "**/*.tsx"\nsummary: ui\n---\n\n# UI\n',
  );
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-ws-"));
  fs.mkdirSync(path.join(root, codeDir ? "code" : "", "demo-repo", ".git"), { recursive: true });
  fs.mkdirSync(path.join(root, dot));
  const allInputs = {
    context_strategy: "icm",
    work_type: "feature",
    starting_prompt: PROMPT,
    feature: meta.FEATURE,
    services: meta.SERVICES,
    ...inputs,
  };
  fs.writeFileSync(
    path.join(root, dot, "workspace.yml"),
    Object.entries(allInputs)
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
      .join("\n") + "\n",
  );
  const ctx = {
    workspaceRoot: root,
    workspaceName: path.basename(root),
    repos: [["demo-repo", "me/demo"]],
    task: "OpenAPI docs",
    meta,
    inputs: allInputs,
    hasServiceMap: false,
    configOverride: null,
  };
  try {
    return await withSandboxHome(
      () => withReporter(collectingReporter(), async () => fn(root, ctx)),
      { config: `overrides:\n  standards_dir: ${std}\n` },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
}

const icm = strategyById("icm");

for (const [codeDir, rel] of [
  [true, "code/demo-repo"],
  [false, "demo-repo"],
]) {
  test(`generated text names ${rel}/ in a ${codeDir ? "code/" : "root"} layout`, async () => {
    await withIcmWorkspace(
      async (root, ctx) => {
        icm.init(ctx);
        const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
        assert.ok(read("stages/01_research/CONTEXT.md").includes(`../../${rel}/`));
        assert.ok(read("AGENTS.md").includes(`| \`${rel}/\` | code worktree`));
        const claude = buildClaudeMd("ws", root, ctx.repos, "t", ctx.meta);
        assert.ok(claude.includes(`\n- ${rel}/ — branch`));
        assert.ok(read("_shared/pr-rules.md").includes("`code/<worktree>`"));
      },
      { codeDir },
    );
  });
}

test("init writes the icm layer and nothing of jit's", async () => {
  await withIcmWorkspace(async (root, ctx) => {
    icm.init(ctx);
    const files = walk(root).filter(
      (f) => !f.startsWith("demo-repo") && !f.startsWith(".werkmeister"),
    );
    assert.deepEqual(files, [
      ".claude/settings.json",
      ".claude/skills/w9r-ponytail-review/LICENSE",
      ".claude/skills/w9r-ponytail-review/SKILL.md",
      ".claude/skills/w9r-ponytail/LICENSE",
      ".claude/skills/w9r-ponytail/SKILL.md",
      "AGENTS.md",
      "BRIEF.md",
      "CLAUDE.md",
      "CONTEXT.md",
      "_shared/issues-report.md",
      "_shared/pr-rules.md",
      "_shared/standards.md",
      "stages/01_research/CONTEXT.md",
      "stages/01_research/output/.gitkeep",
      "stages/02_spec/CONTEXT.md",
      "stages/02_spec/output/.gitkeep",
      "stages/03_implement/CONTEXT.md",
      "stages/03_implement/output/.gitkeep",
      "stages/04_propose/CONTEXT.md",
      "stages/04_propose/output/.gitkeep",
    ]);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(root, ".claude", "settings.json"), "utf8")),
      {
        hooks: await withAgentState({
          SessionStart: [buildSessionStartEntry(ICM_SESSION_START_COMMAND)],
          PreToolUse: [buildPreToolUseGateEntry(), buildPrGuardEntry()],
        }),
        permissions: { allow: workspaceAllowRules(root), deny: workspaceDenyRules(root) },
      },
    );
    assert.ok(!fs.existsSync(path.join(root, ".werkmeister", "notes")));
    // The one standard that is not universal, ui, is not active here (SW-1535).
    assert.ok(!fs.existsSync(path.join(root, ".werkmeister", "standards.json")));

    assert.ok(fs.readFileSync(path.join(root, "BRIEF.md"), "utf8").endsWith(`\n${PROMPT}\n`));

    const standards = fs.readFileSync(path.join(root, "_shared", "standards.md"), "utf8");
    assert.match(
      standards,
      /^\| comments \| `<standards_dir>\/comments\/STANDARD\.md` \| any code edit \|$/m,
    );
    assert.match(
      standards,
      /^`<standards_dir>` is this machine's standards tree: `werkmeister standards check` prints its path/m,
    );
    assert.ok(!standards.includes(os.tmpdir()) && !standards.includes(os.homedir()), standards);
    assert.match(standards, /^\| ponytail \| invoke the `w9r-ponytail` skill/m);
    assert.match(standards, /do not load\): ui\./);

    const claude = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
    assert.ok(claude.split("\n").length <= 60, `AGENTS.md is ${claude.split("\n").length} lines`);
    assert.match(claude, /`docker restart demo-backend`/);
    assert.match(claude, /`stages\/02_spec\/CONTEXT\.md`/);
    assert.match(
      claude,
      /you hit a bug or need to log a feature\/task .*`_shared\/issues-report\.md`/,
    );
    assert.match(
      claude,
      /^\| this folder's git branch \| the run's record .*never open a PR from it or merge it \|$/m,
    );
    assert.match(
      claude,
      /^\| asked to open or create a PR — including `\/create-pr` .*`_shared\/pr-rules\.md`, then `werkmeister pr open` \(rule 5: `pr watch` is the auto-fix\) \| PR URL is in the PR file \|/m,
    );
    assert.match(
      fs.readFileSync(path.join(root, "_shared", "pr-rules.md"), "utf8"),
      /`stages\/04_propose\/output\/pr-<worktree>\[-<slug>\]\.md`/,
    );
    const rule5 = fs
      .readFileSync(path.join(root, "_shared", "pr-rules.md"), "utf8")
      .match(/^5\. .*$/m)[0];
    assert.match(rule5, /`werkmeister pr watch` wakes the session that opened the PR/);
    assert.doesNotMatch(rule5, /set_monitor|<pr-created>/, "no desktop Auto-fix (SW-160)");
    assert.match(
      rule5,
      /rebase onto `origin\/<base>`; never merge the base into the branch/,
      "SW-494",
    );
    assert.match(rule5, /take the base's copy and regenerate it/, "SW-494");
    assert.match(
      rule5,
      /push it with `werkmeister pr push \[repo\]`: it force-pushes with a lease/,
      "SW-717",
    );
    // SW-568: the pr open log goes to the absolute workspace path, so a drifted cwd cannot write it into a code worktree.
    assert.match(
      fs.readFileSync(path.join(root, "_shared", "pr-rules.md"), "utf8"),
      /`werkmeister pr open > <absolute workspace path>\/\.werkmeister\/logs\/pr-open\.log 2>&1`/,
      "SW-568",
    );
    assert.match(
      fs.readFileSync(path.join(root, "_shared", "pr-rules.md"), "utf8"),
      /\("decided", "approved", "proceed", "continue"\) counts as the approval/,
      "SW-493",
    );
    assert.match(
      fs.readFileSync(path.join(root, "_shared", "pr-rules.md"), "utf8"),
      /^\| `werkmeister pr gate \[repo\]` \| run the gate, change nothing; `pr open` runs it too and opens nothing when it fails, so use this only to check without opening \|$/m,
      "SW-116",
    );
    assert.ok(!fs.existsSync(path.join(root, "_shared", "bug-report.md")));
    const guide = fs.readFileSync(path.join(root, "_shared", "issues-report.md"), "utf8");
    assert.match(guide, /^# Filing an issue$/m);
    assert.match(guide, /gh issue create -R jbbz-sandbox\/werkmeister --label <label>/);
    // SW-844: § Bugs: new or existing? carries the three generated-file checks, naming the harness's question tool.
    const bugs = guide.slice(
      guide.indexOf("## Bugs: new or existing?"),
      guide.indexOf("## Features"),
    );
    assert.match(
      bugs,
      /\(1\) compare it with its record where one exists \(`\.werkmeister\/claude-permissions\.json`[^\n]*\(2\) compare the file's mtime with this session's own activity[^\n]*\(3\) Ask the person through `AskUserQuestion` whether they edited it, before naming a werkmeister writer\./,
    );

    const implement = fs.readFileSync(
      path.join(root, "stages", "03_implement", "CONTEXT.md"),
      "utf8",
    );
    assert.match(implement, /rows `comments`, `ponytail`/);
    assert.match(implement, /Invoke the `w9r-ponytail` skill/);
    assert.ok(implement.includes(generatedFileCheck("AskUserQuestion")), "SW-844");
    assert.doesNotMatch(implement, /`ui`/);
    // SW-135: a never-started container has no pnpm until `werkmeister feature up` bootstraps it; SW-1430: check `docker ps` first.
    assert.match(
      implement,
      /check `docker ps` and start the service's container with `werkmeister feature up --service <name>` if it is not running; `docker restart`/,
    );
    assert.match(implement, /`docker restart` only reloads one that is already running/);
    assert.match(
      implement,
      /never run `werkmeister feature restart` or `werkmeister workspace init`/i,
    );
    assert.doesNotMatch(implement, /never run `werkmeister feature up`/i);
    for (const f of walk(root)) {
      if (f.endsWith(".md"))
        assert.doesNotMatch(fs.readFileSync(path.join(root, f), "utf8"), /undefined/, f);
    }
  });
});

// SW-837: reproduce names the rows that can prescribe a fix, only those active here, and no longer says not to load them.
test("bugfix reproduce references only its named, active standards rows", async () => {
  await withIcmWorkspace(
    async (root, ctx) => {
      icm.init(ctx);
      const repro = fs.readFileSync(
        path.join(root, "stages", "01_reproduce", "CONTEXT.md"),
        "utf8",
      );
      assert.match(
        repro,
        /^- Reference \(every run\): `\.\.\/\.\.\/_shared\/standards\.md` — rows `comments`$/m,
      );
      assert.doesNotMatch(repro, /nothing is written here/);
      assert.match(repro, /name any rule that already prescribes it/);
    },
    { inputs: { work_type: "bugfix" } },
  );
});

test("rerunning init keeps an edited brief and a stage's output", async () => {
  await withIcmWorkspace(async (root, ctx) => {
    icm.init(ctx);
    fs.writeFileSync(path.join(root, "BRIEF.md"), "edited by a person\n");
    fs.writeFileSync(path.join(root, "stages", "01_research", "output", "x.md"), "artifact\n");
    fs.rmSync(path.join(root, "stages", "01_research", "output", ".gitkeep"));
    icm.init(ctx);
    assert.equal(fs.readFileSync(path.join(root, "BRIEF.md"), "utf8"), "edited by a person\n");
    assert.equal(
      fs.readFileSync(path.join(root, "stages", "01_research", "output", "x.md"), "utf8"),
      "artifact\n",
    );
    assert.ok(!fs.existsSync(path.join(root, "stages", "01_research", "output", ".gitkeep")));
  });
});

test("check is empty right after init, and sync repairs an edited contract", async () => {
  await withIcmWorkspace(async (root, ctx) => {
    icm.init(ctx);
    assert.deepEqual(icm.check(root), []);
    fs.writeFileSync(path.join(root, "stages", "02_spec", "CONTEXT.md"), "hand edit\n");
    fs.writeFileSync(path.join(root, "AGENTS.md"), "hand edit\n");
    assert.deepEqual(icm.check(root), ["stages/02_spec/CONTEXT.md"]);
    assert.deepEqual(icm.sync(root), { wrote: ["stages/02_spec/CONTEXT.md"] });
    assert.deepEqual(icm.check(root), []);
    assert.equal(fs.readFileSync(path.join(root, "AGENTS.md"), "utf8"), "hand edit\n");
  });
});

// SW-1091: a synced pr-rules.md redirects into .werkmeister/logs/, which a workspace from before it lacks.
test("sync that rewrites pr-rules.md creates the logs folder its redirects need", async () => {
  await withIcmWorkspace(async (root, ctx) => {
    icm.init(ctx);
    const logs = path.join(root, ".werkmeister", "logs");
    fs.rmSync(logs, { recursive: true, force: true });
    fs.writeFileSync(path.join(root, "_shared", "pr-rules.md"), "old rules\n");
    assert.deepEqual(icm.sync(root), { wrote: ["_shared/pr-rules.md"] });
    assert.ok(fs.statSync(logs).isDirectory());
  });
});

test("another machine's standards_dir: no drift for _shared/standards.md (#163)", async () => {
  await withIcmWorkspace(async (root, ctx) => {
    icm.init(ctx);
    const file = path.join(root, "_shared", "standards.md");
    const before = fs.readFileSync(file, "utf8");
    const cfg = process.env.WERKMEISTER_CONFIG_FILE;
    const here = fs.readFileSync(cfg, "utf8").match(/standards_dir: (.*)/)[1];
    const there = fs.mkdtempSync(path.join(os.tmpdir(), "icm-std-other-"));
    try {
      fs.cpSync(here, there, { recursive: true });
      fs.writeFileSync(cfg, `version: 1\noverrides:\n  standards_dir: ${there}\n`);
      assert.deepEqual(icm.check(root), []);
      assert.deepEqual(icm.sync(root), { wrote: [] });
      assert.equal(fs.readFileSync(file, "utf8"), before);
    } finally {
      fs.rmSync(there, { recursive: true, force: true });
    }
  });
});

test("init leaves a pre-rename stage layout alone: no new stage dirs, no rewritten contracts (#149)", async () => {
  await withIcmWorkspace(
    async (root, ctx) => {
      const old = ["01_reproduce", "02_fix", "03_verify", "04_ship"];
      const kept = [
        "AGENTS.md",
        "CLAUDE.md",
        "CONTEXT.md",
        "_shared/standards.md",
        "_shared/issues-report.md",
      ];
      for (const d of old) {
        fs.mkdirSync(path.join(root, "stages", d, "output"), { recursive: true });
        fs.writeFileSync(path.join(root, "stages", d, "CONTEXT.md"), `old ${d} contract\n`);
        fs.writeFileSync(path.join(root, "stages", d, "output", "artifact.md"), `${d} done\n`);
      }
      fs.mkdirSync(path.join(root, "_shared"));
      for (const f of kept) fs.writeFileSync(path.join(root, f), `old ${f}\n`);
      const reporter = collectingReporter();
      await withReporter(reporter, async () => icm.init(ctx));
      assert.deepEqual(fs.readdirSync(path.join(root, "stages")).sort(), old);
      for (const d of old) {
        assert.equal(
          fs.readFileSync(path.join(root, "stages", d, "CONTEXT.md"), "utf8"),
          `old ${d} contract\n`,
        );
        assert.equal(
          fs.readFileSync(path.join(root, "stages", d, "output", "artifact.md"), "utf8"),
          `${d} done\n`,
        );
      }
      for (const f of kept) assert.equal(fs.readFileSync(path.join(root, f), "utf8"), `old ${f}\n`);
      assert.ok(!fs.existsSync(path.join(root, "_shared", "pr-rules.md")));
      assert.match(reporter.text(), /03_verify, 04_ship/);
      assert.deepEqual(icm.check(root), []);
      assert.deepEqual(icm.sync(root), { wrote: [] });
      assert.deepEqual(fs.readdirSync(path.join(root, "stages")).sort(), old);
    },
    { inputs: { work_type: "bugfix" } },
  );
});

test("spike: pr-rules and the PR route point at 02_findings; findings may write a PR file (SW-83)", async () => {
  await withIcmWorkspace(
    async (root, ctx) => {
      icm.init(ctx);
      const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
      assert.match(
        read("_shared/pr-rules.md"),
        /`stages\/02_findings\/output\/pr-<worktree>\[-<slug>\]\.md`/,
      );
      assert.match(read("_shared/pr-rules.md"), /skip_exercise:/);
      assert.match(read("AGENTS.md"), /^\| asked to open or create a PR /m);
      const findings = read("stages/02_findings/CONTEXT.md");
      assert.match(
        findings,
        /write `output\/pr-<worktree>\.md` in the format of `_shared\/pr-rules\.md`/,
      );
      assert.match(findings, /If there is a `pr-\*\.md`, set `status: approved`/);
      assert.deepEqual(icm.check(root), []);
    },
    { inputs: { work_type: "spike" } },
  );
});

test("an empty starting prompt still gives the brief a body", async () => {
  await withIcmWorkspace(
    async (root, ctx) => {
      icm.init(ctx);
      assert.match(
        fs.readFileSync(path.join(root, "BRIEF.md"), "utf8"),
        /No starting prompt was given/,
      );
    },
    { inputs: { starting_prompt: "" } },
  );
});

test("discoverRepos ignores ICM directories when the workspace root itself is a git repo", async () => {
  await withIcmWorkspace(async (root, ctx) => {
    execFileSync("git", ["init", "-q"], { cwd: root });
    icm.init(ctx);

    const repos = discoverRepos(root);
    assert.deepEqual(
      repos.map(([name]) => name),
      ["demo-repo"],
    );
    // A rerun with the rediscovered repos must agree with contextFromDisk, or `check` reports drift.
    icm.init({ ...ctx, repos });
    assert.deepEqual(icm.check(root), []);
  });
});

test("discoverRepos and contextFromDisk agree on dot-prefixed and symlinked repo dirs (#110)", async () => {
  await withIcmWorkspace(async (root, ctx) => {
    fs.mkdirSync(path.join(root, ".hidden-repo", ".git"), { recursive: true });
    const real = fs.mkdtempSync(path.join(os.tmpdir(), "icm-linked-"));
    fs.mkdirSync(path.join(real, ".git"));
    fs.symlinkSync(real, path.join(root, "linked-repo"));
    try {
      const repos = discoverRepos(root);
      assert.deepEqual(
        repos.map(([name]) => name),
        ["demo-repo", "linked-repo"],
      );
      icm.init({ ...ctx, repos });
      assert.deepEqual(icm.check(root), []);
    } finally {
      fs.rmSync(real, { recursive: true, force: true });
    }
  });
});

test("no feature or services: the restart sentence points at werkmeister-context.md", async () => {
  await withIcmWorkspace(
    async (root, ctx) => {
      icm.init(ctx);
      const claude = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
      assert.doesNotMatch(claude, /docker restart/);
      assert.match(claude, /as `\.werkmeister\/werkmeister-context\.md` describes/);
    },
    { meta: { FEATURE: "", SERVICES: "" } },
  );
});

test("no feature (but services present): the restart sentence still points at werkmeister-context.md", async () => {
  await withIcmWorkspace(
    async (root, ctx) => {
      icm.init(ctx);
      const claude = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
      assert.doesNotMatch(claude, /docker restart/);
      assert.match(claude, /as `\.werkmeister\/werkmeister-context\.md` describes/);
    },
    { meta: { FEATURE: "", SERVICES: "backend" } },
  );
});

test("feature and services both present: the restart sentence uses docker restart", async () => {
  await withIcmWorkspace(
    async (root, ctx) => {
      icm.init(ctx);
      const claude = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
      assert.match(claude, /`docker restart demo-backend`/);
    },
    { meta: { FEATURE: "demo", SERVICES: "backend" } },
  );
});

test("an idle-type service is reloaded by docker exec, not restart (SW-32)", async () => {
  await withIcmWorkspace(
    async (root, ctx) => {
      fs.appendFileSync(
        path.join(process.env.WERKMEISTER_CONFIG_FILE, "..", "services.yaml"),
        "  tool:\n    type: cli\n    repo: demo-repo\n",
      );
      icm.init(ctx);
      const claude = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
      assert.match(claude, /`docker restart demo-backend`/);
      assert.doesNotMatch(claude, /docker restart demo-tool/);
      assert.match(claude, /`demo-tool` run no watcher, so a restart rebuilds nothing/);
    },
    { meta: { FEATURE: "demo", SERVICES: "backend,tool" } },
  );
});

test("the merged-or-released router row runs the post-mortem, then asks the person before close-out (SW-13, SW-108)", async () => {
  await withIcmWorkspace(async (root, ctx) => {
    icm.init(ctx);
    const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
    assert.match(
      read("AGENTS.md"),
      /^\| a PR merged or released, or asked to close out \| `werkmeister pr status`, then the werkmeister `postmortem` skill \(writes `postmortem\.md`\), then ask the person before `werkmeister workspace close` \| .* \|$/m,
    );
    assert.match(
      read("stages/04_propose/CONTEXT.md"),
      /then the post-mortem \(`postmortem` skill\), then ask the person before `werkmeister workspace close`/,
    );
    assert.match(read("_shared/pr-rules.md"), /^7\. .*`postmortem\.md`.*--skip-postmortem/m);
  });
});

test("templateFor falls back to feature for free text, and normalises case", () => {
  const feature = templateFor("feature").map((s) => s.name);
  assert.deepEqual(feature, ["research", "spec", "implement", "propose"]);
  assert.deepEqual(
    templateFor("constructor").map((s) => s.name),
    feature,
  );
  assert.deepEqual(
    templateFor(" Feature ").map((s) => s.name),
    feature,
  );
  assert.deepEqual(
    templateFor("").map((s) => s.name),
    feature,
  );
});

// SW-1535: ui is active only in a workspace that asks for it.
const UI = { inputs: { standards_override: { add: ["ui"] } } };
const manifestPath = (root) => path.join(root, ".werkmeister", "standards.json");

test("init writes a gate manifest naming each gated standard's file, with no phase_gate", async () => {
  await withIcmWorkspace(async (root, ctx) => {
    icm.init(ctx);
    const manifest = JSON.parse(fs.readFileSync(manifestPath(root), "utf8"));
    const file = manifest.domains.ui.path;
    assert.ok(path.isAbsolute(file) && file.startsWith(os.tmpdir()), file);
    assert.match(fs.readFileSync(file, "utf8"), /# UI/);
    assert.deepEqual(manifest, {
      generated_by: "werkmeister workspace init",
      universal: ["comments"],
      domains: { ui: { applies_to: ["**/*.tsx"], summary: "ui", path: file } },
      strategy: "icm",
    });
  }, UI);
});

test("compact and clear gate a delivered standard again; startup and resume don't", async () => {
  await withIcmWorkspace(async (root, ctx) => {
    icm.init(ctx);
    const edit = () => decide(root, "s1", path.join(root, "demo-repo", "a.tsx"));
    const start = (source) => icm.sessionContext(root, { session_id: "s1", source });
    assert.match(edit(), /# UI/);
    for (const source of ["startup", "resume"]) {
      assert.equal(start(source), null);
      assert.equal(edit(), null, source);
    }
    for (const source of ["compact", "clear"]) {
      assert.equal(start(source), null);
      assert.match(edit(), /# UI/, source);
      assert.equal(edit(), null);
    }
  }, UI);
});

test("check names a stale or missing gate manifest; sync fixes it and touches nothing else", async () => {
  await withIcmWorkspace(async (root, ctx) => {
    icm.init(ctx);
    const good = fs.readFileSync(manifestPath(root), "utf8");
    const brief = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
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
    assert.equal(fs.readFileSync(path.join(root, "AGENTS.md"), "utf8"), brief);
  }, UI);
});

test("a manifest nothing gates any more, such as jit's, is drift that sync removes", async () => {
  await withIcmWorkspace(async (root, ctx) => {
    icm.init(ctx);
    fs.writeFileSync(manifestPath(root), '{"domains":{},"phase_gate":{"note":"decision"}}');
    assert.deepEqual(icm.check(root), ["stale: .werkmeister/standards.json"]);
    assert.deepEqual(icm.sync(root), { wrote: [".werkmeister/standards.json"] });
    assert.ok(!fs.existsSync(manifestPath(root)));
  });
});

const ISSUE = {
  ref: "o/r#5",
  url: "https://github.com/o/r/issues/5",
  title: "Stale config",
  fetchedAt: "2026-10-11T18:04:00.000Z",
};

test("an issue puts the issue section in AGENTS.md and BRIEF.md", async () => {
  await withIcmWorkspace(
    async (root, ctx) => {
      icm.init({ ...ctx, issue: ISSUE });
      const claude = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
      assert.match(
        claude,
        /\n## Issue\n\n\[o\/r#5\]\(https:\/\/github.com\/o\/r\/issues\/5\): Stale config\./,
      );
      assert.match(
        claude,
        /\| `\.werkmeister\/issue\.md` \| the issue as fetched at creation; refresh with `werkmeister workspace init --refresh-issue` \|/,
      );
      const brief = fs.readFileSync(path.join(root, "BRIEF.md"), "utf8");
      assert.match(
        brief,
        /^---\nsource: \.werkmeister\/workspace\.yml \(description, starting_prompt\), \.werkmeister\/issue\.md\n---\n\n# Brief: /,
      );
      assert.match(brief, /## Issue\n[\s\S]*Fix the thing\.\n\n## Goal/);
      assert.doesNotMatch(brief, /No starting prompt was given/);
    },
    { inputs: { description: "Fix the thing.", starting_prompt: "## Goal\n\nGone." } },
  );
});

test("an issue with no description or prompt tells the agent to read the copy", async () => {
  await withIcmWorkspace(
    async (root, ctx) => {
      icm.init({ ...ctx, issue: ISSUE });
      assert.match(
        fs.readFileSync(path.join(root, "BRIEF.md"), "utf8"),
        /_Read `\.werkmeister\/issue\.md`, then write the goal, acceptance criteria and open questions here before starting the first stage\._/,
      );
    },
    { inputs: { starting_prompt: "" } },
  );
});

test("a placeholder brief is rebuilt once an issue exists; an edited brief is kept", async () => {
  await withIcmWorkspace(
    async (root, ctx) => {
      icm.init(ctx); // placeholder brief, as the 2026-10-11 workspaces got
      icm.init({ ...ctx, issue: ISSUE });
      assert.match(fs.readFileSync(path.join(root, "BRIEF.md"), "utf8"), /## Issue/);
      fs.writeFileSync(path.join(root, "BRIEF.md"), "hand edit\n");
      icm.init({ ...ctx, issue: ISSUE });
      assert.equal(fs.readFileSync(path.join(root, "BRIEF.md"), "utf8"), "hand edit\n");
    },
    { inputs: { starting_prompt: "" } },
  );
});

test("no issue: AGENTS.md and BRIEF.md are unchanged from before", async () => {
  await withIcmWorkspace(async (root, ctx) => {
    icm.init({ ...ctx, issue: null });
    const claude = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
    assert.doesNotMatch(claude, /## Issue|issue\.md/);
    assert.match(
      fs.readFileSync(path.join(root, "BRIEF.md"), "utf8"),
      /^---\nsource: \.werkmeister\/workspace\.yml \(starting_prompt\)\n---/,
    );
  });
});

test("an autonomous brief carries the run limits; an interactive one and the placeholder don't (SW-153)", async () => {
  const brief = async (inputs) => {
    let text;
    await withIcmWorkspace(
      async (root, ctx) => {
        icm.init({ ...ctx, issue: null });
        text = fs.readFileSync(path.join(root, "BRIEF.md"), "utf8");
      },
      { inputs },
    );
    return text;
  };
  assert.ok((await brief({ autonomous: "true" })).endsWith(`\n## Run limits\n\n${RUN_LIMITS}\n`));
  assert.doesNotMatch(await brief({}), /## Run limits/);
  assert.match(await brief({ autonomous: "true", starting_prompt: "" }), PLACEHOLDER_BRIEF_RE);
});

test("an autonomous brief's open questions are decided, not asked; an interactive one still asks (SW-235)", async () => {
  const starting_prompt =
    "## Goal\n\nShip it.\n\n## Open questions\n\n- A or B? The ticket says either works. Confirm with the user before choosing.\n- Prompt or rewrite? Ask the user before choosing.\n\n## Notes\n\nAsk the user about nothing else.";
  const brief = async (inputs) => {
    let text;
    await withIcmWorkspace(
      async (root, ctx) => {
        icm.init({ ...ctx, issue: null });
        text = fs.readFileSync(path.join(root, "BRIEF.md"), "utf8");
      },
      { inputs: { starting_prompt, ...inputs } },
    );
    return text;
  };
  const open = (t) => t.split("## Open questions")[1].split("\n## ")[0];
  const auto = await brief({ autonomous: "true" });
  assert.doesNotMatch(open(auto), /confirm with the user|ask the user/i);
  assert.match(open(auto), /- A or B\? The ticket says either works\.\n- Prompt or rewrite\?\n/);
  assert.match(open(auto), /## Recommendations for reviewer/);
  // SW-801: one rule for a question no option settles.
  assert.match(
    open(auto),
    /When no option meets the acceptance criteria, or the issue says to ask the person, leave that question `proposed` and ask: that is a stop point/,
  );
  assert.match(auto, /## Notes\n\nAsk the user about nothing else\./); // only the open questions change
  const interactive = await brief({});
  assert.match(open(interactive), /Confirm with the user before choosing\./);
  assert.doesNotMatch(interactive, /Recommendations for reviewer/);
});

test("an autonomous brief moves a registry sync step to after merge; an interactive one keeps it (SW-296)", async () => {
  const starting_prompt =
    "## Where to start\n\n- Edit the fragment. After editing, run `werkmeister registry sync` so the generated registry picks up the change.";
  const brief = async (inputs) => {
    let text;
    await withIcmWorkspace(
      async (root, ctx) => {
        icm.init({ ...ctx, issue: null });
        text = fs.readFileSync(path.join(root, "BRIEF.md"), "utf8");
      },
      { inputs: { starting_prompt, ...inputs } },
    );
    return text;
  };
  const auto = await brief({ autonomous: "true" });
  assert.doesNotMatch(auto, /run `werkmeister registry sync`/);
  assert.match(
    auto,
    /- Edit the fragment\.\n\n## After merge\n[\s\S]*- Registry sync: [\s\S]*\n## Run limits/,
  );
  assert.match(await brief({}), /run `werkmeister registry sync`/);
});

test("same context twice gives byte-identical files", async () => {
  const snap = async (ctxPatch) => {
    let files;
    await withIcmWorkspace(
      async (root, ctx) => {
        icm.init({ ...ctx, ...ctxPatch, issue: ISSUE });
        files = Object.fromEntries(
          walk(root)
            .filter((f) => !f.startsWith("demo-repo"))
            .map((f) => [
              f,
              fs
                .readFileSync(path.join(root, f), "utf8")
                .replace(/icm-(ws|std)-[A-Za-z0-9]+/g, "icm-$1-X"),
            ]),
        );
      },
      { inputs: { starting_prompt: "## Goal\n\nGone." } },
    );
    return files;
  };
  assert.deepEqual(await snap({}), await snap({}));
});

test("a no-copy issue keeps the placeholder brief; a fetched copy then rebuilds it", async () => {
  await withIcmWorkspace(
    async (root, ctx) => {
      const noCopy = { ...ISSUE, title: "", fetchedAt: null };
      icm.init(ctx);
      const placeholder = fs.readFileSync(path.join(root, "BRIEF.md"), "utf8");
      icm.init({ ...ctx, issue: noCopy });
      assert.equal(fs.readFileSync(path.join(root, "BRIEF.md"), "utf8"), placeholder);
      assert.doesNotMatch(
        fs.readFileSync(path.join(root, "AGENTS.md"), "utf8"),
        /\| `\.werkmeister\/issue\.md` \| the issue as fetched at creation; refresh with `werkmeister workspace init --refresh-issue` \|/,
      );
      icm.init({ ...ctx, issue: ISSUE });
      const brief = fs.readFileSync(path.join(root, "BRIEF.md"), "utf8");
      assert.match(brief, /Copy taken 2026-10-11: `\.werkmeister\/issue\.md`\./);
      assert.match(brief, /_Read `\.werkmeister\/issue\.md`, then/);
    },
    { inputs: { starting_prompt: "" } },
  );
});

// SW-7: a new workspace's dot-dir is .werkmeister/, and the generated docs point there.
test("a .werkmeister workspace gets docs that name it, and reads as in sync", async () => {
  await withIcmWorkspace(
    async (root, ctx) => {
      icm.init(ctx);
      assert.equal(fs.existsSync(path.join(root, ".sandbox")), false);
      const docs = walk(root).filter((f) => f.endsWith(".md") && !f.startsWith("demo-repo"));
      for (const f of docs) {
        const text = fs.readFileSync(path.join(root, f), "utf8");
        assert.doesNotMatch(
          text,
          /(^|[\s`'"([|]|\.\.\/)\.sandbox\//m,
          `${f} still names .sandbox/`,
        );
      }
      assert.match(
        fs.readFileSync(path.join(root, "AGENTS.md"), "utf8"),
        /\.werkmeister\/werkmeister-context\.md/,
      );
      assert.deepEqual(icm.check(root), []);
    },
    { dot: ".werkmeister" },
  );
});

test("the first stage contract, and only it, starts the issue when there is one (SW-27)", async () => {
  const start = /^0\. Run `werkmeister issue start`/m;
  await withIcmWorkspace(
    async (root, ctx) => {
      icm.init(ctx);
      const contract = (d) => fs.readFileSync(path.join(root, "stages", d, "CONTEXT.md"), "utf8");
      assert.match(contract("01_research"), start);
      // SW-500: a chained call misses the bare-command allow rule and goes to auto mode.
      assert.match(
        contract("01_research"),
        /issue start` alone, as its own Bash call: no `cd`, pipe, redirect or other command around it/,
      );
      // SW-515: a denied start stops the run instead of drafting on a stale tree.
      assert.match(
        contract("01_research"),
        /denied anyway .*do not carry on: write the denial .*stop, and tell the person/,
      );
      assert.match(contract("01_research"), /^1\. List what exists/m, "step numbers are kept");
      // SW-965: a stale CLI is asked as a choice; the agent never runs the fix (SW-1228).
      assert.match(
        contract("01_research"),
        /`CLI:` line.*stale, never run the fix it prints .*AskUserQuestion before step 1.*"you run it in your own terminal".*"proceed on the stale CLI and re-check before the next stage".*ask again if it still reads stale/,
      );
      // SW-410: an unchecked fetch is re-checked before the next stage, not passed over.
      assert.match(contract("01_research"), /could not check.*re-run `werkmeister issue start`/);
      assert.doesNotMatch(contract("01_research"), /say so and continue/);
      assert.doesNotMatch(contract("02_spec"), /`CLI:` line/);
      assert.doesNotMatch(contract("02_spec"), start);
      // SW-345: after starting the issue, step 0 fills the brief's goal and criteria.
      assert.match(
        contract("01_research"),
        /^0\. Run .*Then: If `\.\.\/\.\.\/BRIEF\.md` has no `## Acceptance criteria`/m,
      );
      assert.doesNotMatch(contract("02_spec"), /has no `## Acceptance criteria`/);
    },
    { meta: { FEATURE: "demo", SERVICES: "backend", ISSUE_ID: "o/r#5" } },
  );
  await withIcmWorkspace(async (root, ctx) => {
    icm.init(ctx);
    const first = fs.readFileSync(path.join(root, "stages", "01_research", "CONTEXT.md"), "utf8");
    assert.doesNotMatch(first, start);
    // SW-345: with no issue, step 0 is the brief step alone.
    assert.match(first, /^0\. If `\.\.\/\.\.\/BRIEF\.md` has no `## Acceptance criteria`/m);
    // SW-374: generated-text criteria use a fixture run; regenerating this workspace is post-release.
    assert.match(first, /^0\. .*a fixture run of the built generator.*post-release check/m);
    // SW-996: a criterion never reads the real ~/.werkmeister; a test assertion proves a temp-HOME write.
    assert.match(
      first,
      /^0\. .*Never write a criterion that reads or lists the real `~\/\.werkmeister`: the run may not read it\. Prove a write lands only under the test's temporary HOME with a test assertion \(the written path is under it\)\./m,
    );
    // SW-275: a root cause outside the brief's scope has a named action.
    assert.match(
      first,
      /^0\. .*outside the brief's stated scope: record it .*smallest change .*list it first under `## Recommendations for reviewer`/m,
    );
  });
});

test("an autonomous brief has one Run limits section even when the starting prompt brings its own (SW-308)", async () => {
  const starting_prompt =
    "## Goal\n\nShip it.\n\n## Run limits\n\n- Run `werkmeister up` and `werkmeister stop` freely.\n- Reload with `werkmeister proxy-reload`.";
  let text;
  await withIcmWorkspace(
    async (root, ctx) => {
      icm.init({ ...ctx, issue: null });
      text = fs.readFileSync(path.join(root, "BRIEF.md"), "utf8");
    },
    { inputs: { autonomous: "true", starting_prompt } },
  );
  assert.equal(text.match(/^## Run limits/gm)?.length, 1);
  assert.doesNotMatch(text, /werkmeister up|werkmeister stop|werkmeister proxy-reload/);
});

test("a Run limits block in the description is merged away too; an interactive brief keeps its own text (SW-308)", async () => {
  const own = "## Run limits\n\n- Run `werkmeister up`.";
  const brief = async (inputs) => {
    let text;
    await withIcmWorkspace(
      async (root, ctx) => {
        icm.init({ ...ctx, issue: null });
        text = fs.readFileSync(path.join(root, "BRIEF.md"), "utf8");
      },
      { inputs },
    );
    return text;
  };
  const auto = await brief({ autonomous: "true", description: `Why.\n\n${own}` });
  assert.equal(auto.match(/^## Run limits/gm)?.length, 1);
  assert.doesNotMatch(auto, /werkmeister up/);
  assert.match(await brief({ starting_prompt: `Do it.\n\n${own}` }), /werkmeister up/);
});

test("SW-807: each bugfix contract lists its own pre-approved commands and steers off python heredocs", async () => {
  await withIcmWorkspace(
    async (root, ctx) => {
      icm.init(ctx);
      const section = (d) =>
        fs
          .readFileSync(path.join(root, "stages", d, "CONTEXT.md"), "utf8")
          .split("## Pre-approved\n")[1]
          .split("\n\n")[0];
      // SW-958: each grant this test is about, not the whole list, so another grant breaks nothing here.
      assert.match(section("01_reproduce"), /^- `werkmeister issue start`$/m);
      assert.match(section("01_reproduce"), /^- `werkmeister issue view`$/m);
      assert.match(section("02_fix"), /^- Every other command asks\./);
      // SW-963: the browser check's static-page server.
      assert.match(section("03_exercise"), /^- `werkmeister workspace serve …`$/m);
      // SW-717: rule 5's conflict fix pushes the session's own rebased branch. SW-1059: the fixup fold.
      assert.match(section("04_propose"), /^- `werkmeister pr push …`$/m);
      assert.match(section("04_propose"), /^- `werkmeister pr autosquash …`$/m);
      for (const d of ["01_reproduce", "03_exercise", "04_propose"])
        assert.match(section(d), /^- Every other command asks\./m, d);
      for (const d of ["01_reproduce", "02_fix", "03_exercise", "04_propose"])
        assert.match(section(d), /never a `python3` heredoc or `python3 -c`/);
      // SW-1011: the router agrees with 04_propose: `pr open` pushes the record.
      const router = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
      assert.match(
        router,
        /\| this folder's git branch \| the run's record \(contracts \+ stage outputs\): commit it; `werkmeister pr open` and `werkmeister workspace close` push it;/,
      );
      assert.doesNotMatch(router, /commit and push it/i);
    },
    { inputs: { work_type: "bugfix" } },
  );
});

// SW-1145: a `!` command left mid-reply read as Idle; a hand-off asked through the tool reads Needs you.
for (const autonomous of ["true", "false"])
  test(`SW-1145: every stage contract routes a hand-off to the person through the question tool (autonomous: ${autonomous})`, async () => {
    await withIcmWorkspace(
      async (root, ctx) => {
        icm.init(ctx);
        for (const d of ["01_reproduce", "02_fix", "03_exercise", "04_propose"])
          assert.match(
            fs.readFileSync(path.join(root, "stages", d, "CONTEXT.md"), "utf8"),
            /^- A step only the person can take \(a manual step, a `!` command for them to run, a browser or host check you can't run\) is a hand-off: put each `!` or terminal command on its own line in your reply first, then ask for its result through `AskUserQuestion`; the question may repeat the command but never carries it alone\. A sentence in a reply, without the question, is not a hand-off\. When a decision rests on a hand-off, .* the other decisions may stay in one batch\.$/m,
            d,
          );
      },
      { inputs: { work_type: "bugfix", autonomous } },
    );
  });
