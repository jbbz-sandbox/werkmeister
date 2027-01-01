// Every work type the wizard offers (WORK_TYPE_PHASES) has an icm template,
// and each renders without holes.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { ICM_TEMPLATES, templateFor } from "../dist/strategies/icm_templates.js";
import { strategyById } from "../dist/strategies/index.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { WORK_TYPE_PHASES } from "../dist/workspace_prompts.js";
import { pinWerkmeisterRoot, withFixtureWorkspace, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const EXPECTED = {
  feature: ["research", "spec", "implement", "propose"],
  bugfix: ["reproduce", "fix", "exercise", "propose"],
  incident: ["reproduce", "fix", "exercise", "propose"],
  refactor: ["scope", "implement", "propose"],
  spike: ["questions", "findings"],
  "w9r-extension": ["design", "build", "propose"],
};

test("every wizard work type has its template", () => {
  for (const wt of Object.keys(WORK_TYPE_PHASES)) {
    assert.ok(Object.hasOwn(ICM_TEMPLATES, wt), `no icm template for ${wt}`);
    assert.deepEqual(
      templateFor(wt).map((s) => s.name),
      EXPECTED[wt],
      wt,
    );
  }
});

// Task 3's trim/lowercase normalisation was only pinned by `feature` while it
// was the only template. Now that `bugfix` exists too, this fails if the
// normalisation is ever dropped.
test("templateFor normalises free-text casing and whitespace", () => {
  assert.deepEqual(
    templateFor(" Bugfix ").map((s) => s.name),
    EXPECTED["bugfix"],
  );
});

test("init with an unknown work_type warns and names the valid keys (SW-874)", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-wt-"));
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "icm-wt-standards-"));
  try {
    const log = collectingReporter();
    await withSandboxHome(
      () =>
        withReporter(log, async () =>
          strategyById("icm").init({
            workspaceRoot: root,
            workspaceName: "demo",
            repos: [["repo", "me/demo"]],
            task: "t",
            meta: { FEATURE: "demo", SERVICES: "api" },
            inputs: { work_type: "bug", starting_prompt: "p", autonomous: "false" },
            configOverride: null,
          }),
        ),
      { config: `overrides:\n  standards_dir: ${std}\n` },
    );
    assert.match(log.text(), /work_type "bug".*feature, bugfix, incident, refactor, spike/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
});

// SW-1286: the stages that must carry a step, by stage-dir suffix; a text guard skipped its asserts once the wording changed.
const EXERCISE_STAGES = ["_implement", "_exercise"];
const TEST_STAGES = ["_implement", "_fix"];
/** True when *d* is one of *suffixes*' stages, whose contract *c* must then hold *anchor* (a string or RegExp). */
const stageHas = (c, d, wt, anchor, suffixes) => {
  if (!suffixes.some((s) => d.endsWith(s))) return false;
  const found = typeof anchor === "string" ? c.includes(anchor) : anchor.test(c);
  assert.ok(found, `${wt}/${d}: missing ${anchor}`);
  return true;
};

test("each template renders with no undefined and a route per stage", async () => {
  for (const wt of Object.keys(EXPECTED)) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `icm-${wt}-`));
    // Empty standards tree in a temp dir: without this override, withSandboxHome
    // would fall through to the developer's real standards_dir and read their
    // actual standards tree instead of a hermetic empty one.
    const standardsDir = fs.mkdtempSync(path.join(os.tmpdir(), `icm-${wt}-standards-`));
    try {
      await withSandboxHome(
        () =>
          withReporter(collectingReporter(), async () =>
            strategyById("icm").init({
              workspaceRoot: root,
              workspaceName: "demo",
              repos: [["repo", "me/demo"]],
              task: "t",
              meta: { FEATURE: "demo", SERVICES: "api" },
              inputs: { work_type: wt, starting_prompt: "p" },
              hasServiceMap: false,
              configOverride: null,
            }),
          ),
        { config: `overrides:\n  standards_dir: ${standardsDir}\n` },
      );
      const dirs = fs.readdirSync(path.join(root, "stages")).sort();
      assert.deepEqual(
        dirs,
        EXPECTED[wt].map((n, i) => `0${i + 1}_${n}`),
        wt,
      );
      const claude = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
      assert.ok(claude.split("\n").length <= 60, `${wt}: AGENTS.md over 60 lines`);
      for (const d of dirs) {
        assert.match(claude, new RegExp(`stages/${d}/CONTEXT\\.md`), `${wt}: no route to ${d}`);
        const c = fs.readFileSync(path.join(root, "stages", d, "CONTEXT.md"), "utf8");
        assert.doesNotMatch(c, /undefined/, `${wt}/${d}`);
        // SW-123: only the two stages that settle decisions carry the name-history step.
        if (d.endsWith("_research") || d.endsWith("_reproduce")) {
          assert.match(c, /definition site \(file and line\)/, `${wt}/${d}`);
          assert.match(c, /`git log -S <name>`/, `${wt}/${d}`);
          assert.match(c, /list "remove" as an option/, `${wt}/${d}`);
          // SW-1380: feature research step 1 lists the tests that read the change indirectly.
          if (wt === "feature" && d.endsWith("_research"))
            assert.match(
              c,
              /^1\. .*a test can read a file by its path\. List the tests that read the change indirectly: for a new or changed CLI flag, the snapshot tests of parsed options; for a new export another package calls, each test there that mocks the whole module; for text added to a stage, the tests that pin which stages carry that text\./m,
              `${wt}/${d}`,
            );
          assert.match(
            c,
            d.endsWith("_research")
              ? /evidence from steps 1–3 and 5/
              : /`output\/repro\.md`: steps 1–7/,
            `${wt}/${d}`,
          );
        } else {
          assert.doesNotMatch(c, /git log -S/, `${wt}/${d}`);
        }
        // SW-1421: every first stage (Reproduce included) learns a generated ~/.werkmeister file from its generator.
        if (d.startsWith("01_"))
          assert.match(
            c,
            /^0\. .*To learn what a generated file under `~\/\.werkmeister` holds \(`env\.sh`, `config\.yaml`, the Caddyfile …\), read its generator in the werkmeister source \(for `env\.sh`, `_ENV_MAP` in `packages\/werkmeister-core\/src\/global_config\.ts`\) or generate one under a temp HOME; never read the person's real file\. A code comment or release note \(a changeset, in changesets repos\) that says what such a file holds cites the generator's file:line\./m,
            `${wt}/${d}`,
          );
        // SW-442: reproduce lists each case of a fix's predicate, each with a test.
        if (d.endsWith("_reproduce"))
          assert.match(
            c,
            /When the proposed fix branches on a predicate, list each condition that makes it true and give each one a test\./,
            `${wt}/${d}`,
          );
        // SW-365: research lists whole-module mocks of a module that gains an export.
        if (d.endsWith("_research"))
          assert.match(
            c,
            /^1\. List what exists.*whole-module mocks.*fixture the change must update/m,
            `${wt}/${d}`,
          );
        // SW-242: research greps tests and fixtures for the exact value being changed.
        // SW-1002: from the repo root, every package and app, with the command in inventory.md.
        if (d.endsWith("_research"))
          assert.match(
            c,
            /^1\. List what exists.*grep tests and fixtures for that exact value with one `git grep` from the repo root across every package and app, not only the package the change touches, and list the hits; `inventory\.md` records the command and its scope/m,
            `${wt}/${d}`,
          );
        // Research checks an external tool's facts against the installed tool, not its docs.
        if (d.endsWith("_research"))
          assert.match(
            c,
            /^3\. Check what is already installed.*against the installed tool.*`unverified: docs only`/m,
            `${wt}/${d}`,
          );
        // SW-605: an external API or permission claim is checked live, read-only, or the option text says unverified.
        if (d.endsWith("_research"))
          assert.match(
            c,
            /^3\. .*external API, permission or platform behaviour.*checked live, read-only.*never a write\).*`unverified` in the option text itself/m,
            `${wt}/${d}`,
          );
        // SW-687: the stages that settle a design default a pre-approved command's input to an allowlist.
        if (/_(research|reproduce)$/.test(d))
          assert.match(
            c,
            /input to a pre-approved command .*defaults to an allowlist of accepted values and lists what each accepted value can reach: files, env vars, network addresses, processes\. A blocklist needs a stated reason\./,
            `${wt}/${d}`,
          );
        // SW-821: fix and implement carry it too, for rules the stage itself adds; SW-1356: so does spec.
        else if (!/_(fix|implement|spec)$/.test(d))
          assert.doesNotMatch(c, /defaults to an allowlist/, `${wt}/${d}`);
        // SW-789: the feature research stage samples CPU over time before a speed ticket names a lever.
        if (d.endsWith("_research"))
          assert.match(
            c,
            /^3\. .*`usage_usec` every 5 s.*cores in use per phase.*only a CPU cut shortens it/m,
            `${wt}/${d}`,
          );
        // SW-765: research probes tool behaviour in the container; a host scratch probe is marked and re-checked.
        if (d.endsWith("_research"))
          assert.match(
            c,
            /^3\. .*probe of tool behaviour runs in the service's container.*marked `host scratch`.*re-checked in the container/m,
            `${wt}/${d}`,
          );
        // SW-810: copied markdown meets the repo's lint (its docs checks) before the spec fixes the text.
        if (d.endsWith("_research"))
          assert.match(
            c,
            /^3\. .*adds or moves markdown into a repo.*run the repo's lint command on it.*record each failure in `inventory\.md`/m,
            `${wt}/${d}`,
          );
        if (d.endsWith("_spec"))
          assert.match(
            c,
            /byte-for-byte\) copy of markdown only when `inventory\.md` records the repo's lint passing on it/,
            `${wt}/${d}`,
          );
        // SW-796: a timing number behind a decision or criterion comes from a paired A/B under the load wait.
        const timing =
          /paired, alternating A\/B runs \(A1 B1 A2 B2 A3 B3, at least 3 each\).*load wait on, in a Linux container .*never from a single run or `--no-wait`; record every run's numbers and the host load/;
        if (d.endsWith("_research"))
          assert.match(c, new RegExp(`^3\\. .*${timing.source}`, "m"), `${wt}/${d}`);
        if (stageHas(c, d, wt, "Write `output/exercise.md`", EXERCISE_STAGES))
          assert.match(c, timing, `${wt}/${d}`);
        // SW-612: the exercise step stops for `machine setup` on the unresolved-hostname warning, and names no service.
        if (
          stageHas(
            c,
            d,
            wt,
            /Reload the running code|reload and exercise the service/,
            EXERCISE_STAGES,
          )
        ) {
          assert.match(
            c,
            /warns that a routed hostname does not resolve to 127\.0\.0\.1.*stop before any browser check and ask the person to run `werkmeister machine setup`.*Never click through or bypass a certificate warning/,
            `${wt}/${d}`,
          );
          // SW-791, SW-963: a static page is served on loopback by the pre-approved command, stopped by its task ID.
          assert.match(
            c,
            /`werkmeister workspace serve <dir>` as a background Bash job.*never run `python3 -m http\.server` yourself.*stop the job by its task ID/,
            `${wt}/${d}`,
          );
          // SW-792: below the window's 477 px floor, the width is checked in a same-origin iframe.
          assert.match(
            c,
            /does not size below 477 px.*iframe on the same origin.*width="375" height="812".*scrollWidth === /,
            `${wt}/${d}`,
          );
          assert.doesNotMatch(c, /docs-site/, `${wt}/${d}`);
        }
        // SW-619: the build stages re-check the base for the files their input doc changes, before any code.
        if (/_(implement|fix)$/.test(d)) {
          const doc = { feature: "spec", bugfix: "repro", refactor: "scope" }[wt];
          if (doc)
            assert.match(
              c,
              new RegExp(
                `^\\d+\\. Before writing code, fetch the base and list .git log --oneline HEAD\\.\\.origin/<base> -- <the files .${doc}\\.md. changes>.*ask the person before writing code\\.`,
                "m",
              ),
              `${wt}/${d}`,
            );
        }
        // SW-126, SW-1601: the stage that runs the gate records its test result per service.
        if (/_(implement|exercise)$/.test(d))
          assert.match(c, /`pr gate --tests` result for each service it tested/, `${wt}/${d}`);
        // SW-764: a background review subagent or test job that goes quiet is stopped and relaunched once.
        if (stageHas(c, d, wt, "Review the diff: for each code worktree", EXERCISE_STAGES)) {
          // SW-844: the review checks a dirty generated file's record, mtime and the person before blaming werkmeister.
          assert.match(
            c,
            /Before filing a bug about a generated file [^\n]*\(1\) compare it with its record [^\n]*\(2\) compare the file's mtime with this session's own activity[^\n]*\(3\) Ask the person[^\n]* whether they edited it, before naming a werkmeister writer/,
            `${wt}/${d}`,
          );
          assert.match(
            c,
            /review is not anchored on your reasoning\. Run that subagent in the foreground/,
            `${wt}/${d}`,
          );
          assert.match(
            c,
            /after 10 minutes with no write, stop it and relaunch it once/,
            `${wt}/${d}`,
          );
        }
        if (/_(implement|fix|exercise)$/.test(d))
          assert.match(
            c,
            /background test or gate job you wait on, check its log.s last-write time: after 10 minutes with no write, stop it and rerun it once/,
            `${wt}/${d}`,
          );
        // SW-793: 3+ follow-ups get an epic or label the person picks before they are filed.
        if (/_(propose|findings)$/.test(d))
          assert.match(
            c,
            /Before filing 3 or more follow-up tickets, ask the person where they go.*an existing epic \(by name\), a new epic \(with a proposed title\), a label, or none/,
            `${wt}/${d}`,
          );
        // SW-746: a host-only check is a logged script the person runs with one `! sh` line.
        if (stageHas(c, d, wt, "Write `output/exercise.md`", EXERCISE_STAGES))
          assert.match(
            c,
            /one `! sh <absolute path>` line with the script.s commands shown beside it, then read the log.*Never ask the person to copy commands out of the transcript/,
            `${wt}/${d}`,
          );
        // SW-534: an exercise that changes code gets the review rerun on its delta.
        if (d.endsWith("_implement"))
          assert.match(c, /rerun the review on that delta/, `${wt}/${d}`);
        // SW-678: an edit made after the gate reruns the gate's tests, not one service's test command.
        if (d.endsWith("_implement"))
          assert.match(
            c,
            /Fix its \*\*Must fix\*\* findings, rerun `werkmeister pr gate --tests` \(not one service's test command/,
            `${wt}/${d}`,
          );
        // SW-1601: a bugfix review fix reruns the cheap rows; the one full gate follows the last round.
        if (d.endsWith("_exercise")) {
          assert.match(
            c,
            /then rerun only the test files the fix reaches .*not the full gate, which runs once below\. Then rerun steps 2–3/,
            `${wt}/${d}`,
          );
          assert.doesNotMatch(c, /rerun the test command exactly/, `${wt}/${d}`);
        }
        // SW-535: follow-ups promised in decisions.md are filed before the PR file.
        if (d.endsWith("_propose"))
          assert.match(
            c,
            /^\d+\. Before the PR file: .*file it through `\.\.\/\.\.\/_shared\/issues-report\.md`/m,
            `${wt}/${d}`,
          );
        // SW-1011: `pr push` refuses before a PR is open, so the record step names `pr open` as its push.
        if (d.endsWith("_propose")) {
          assert.match(
            c,
            /^\d+\. Commit this folder's branch — the record\. Don't push it yourself: `werkmeister pr open` pushes it \(`werkmeister pr push` is only rule 5's conflict push\)\. Never open a PR for it\.$/m,
            `${wt}/${d}`,
          );
          assert.doesNotMatch(c, /Commit and push this folder's branch/, `${wt}/${d}`);
        }
        // SW-415: a repo without repo.lint has no `<lint> &&` head.
        if (d.endsWith("_propose"))
          assert.match(
            c,
            /the `<lint> &&` head of the test command in `werkmeister-context\.md`, when it has one,/,
            `${wt}/${d}`,
          );
        // SW-288: spec loads the standards its files hit and lists ticket-vs-standard conflicts.
        if (d.endsWith("_spec"))
          assert.match(
            c,
            /^4\. Load every `_shared\/standards\.md` row whose Applies-when matches a file `spec\.md` changes.*`## Conflicts`/m,
            `${wt}/${d}`,
          );
        // SW-111: spec asks how an existing user turns the change on.
        if (d.endsWith("_spec"))
          assert.match(c, /^5\. .*how does an existing user turn this on\?/m, `${wt}/${d}`);
        // SW-543: call sites come from every entry point, with the greps recorded; the generic text names no werkmeister helper.
        if (d.endsWith("_reproduce")) {
          assert.match(
            c,
            /^4\. .*list its call sites through every helper or entry point that reaches that code, not one argument shape, and record the search commands \(greps\) you used in `repro\.md`/m,
            `${wt}/${d}`,
          );
          assert.doesNotMatch(c, /runCapture|execRun|childEnv|execFileSync|runAsync/, `${wt}/${d}`);
        }
        // SW-691: a workaround the exercise needs is a FAIL row, not a silent filter.
        if (stageHas(c, d, wt, "Write `output/exercise.md`", EXERCISE_STAGES))
          assert.match(
            c,
            /A filter, workaround or special case the exercise needs before the change passes is a finding: write it into `exercise\.md` as a `FAIL` row/,
            `${wt}/${d}`,
          );
        // SW-562: stages that write exercise.md collect each MANUAL row's result before approval.
        // SW-1585: once, on code the review has settled.
        if (stageHas(c, d, wt, "Write `output/exercise.md`", EXERCISE_STAGES))
          assert.match(
            c,
            /Before asking for approval, list the exercise rows only a person can run \(a real VS Code window, a device, a browser\)\. Ask for them once, after the last review round's fixes are in and the agent-run rows pass; ask earlier only when the result decides the design, and say so in the question\. .* one question per row \(pass \/ fail \/ not run\).*`MANUAL: not run \(person's reason\)`/,
            `${wt}/${d}`,
          );
        // SW-613: each manual-row question names the URL, how to reach this workspace's copy, and what PASS looks like.
        // SW-1438: the URL is the routed https host with the X-Feature cookie.
        if (stageHas(c, d, wt, "Write `output/exercise.md`", EXERCISE_STAGES))
          assert.match(
            c,
            /Each question states the URL to open, how to reach this workspace's copy and the visible before → after that means PASS; a question that only lists pages to open is not asked\. The URL is the routed host, `https:\/\/<service>\.<local domain>\/`/,
            `${wt}/${d}`,
          );
        // SW-1066: the MANUAL step (and its host script for the person) follows the review and the exercise.md write in every stage.
        if (stageHas(c, d, wt, "Write `output/exercise.md`", EXERCISE_STAGES)) {
          const manual = c.indexOf("Before asking for approval, list the exercise rows");
          const review = c.indexOf("Review the diff: for each code worktree");
          assert.ok(review > -1 && manual > review, `${wt}/${d}: MANUAL after review`);
          assert.ok(manual > c.indexOf("Write `output/exercise.md`"), `${wt}/${d}`);
          assert.match(
            c,
            /Before giving the person a host script, start a fresh subagent with the review step's brief over that script file .* Only then try it under the host's conditions:/,
            `${wt}/${d}: host script reviewed`,
          );
        }
        // SW-653: the plan stages say commits belong to a later stage (the grouped text is asserted in the group test).
        if (/_(spec|reproduce|scope)$/.test(d))
          assert.match(
            c,
            /Code changes stay uncommitted until the propose stage, so plan the work and its checks, not commits\./,
            `${wt}/${d}`,
          );
        // SW-564: a permission-rule root cause lists every source of a matching rule.
        if (d.endsWith("_reproduce"))
          assert.match(
            c,
            /^7\. When the root cause is a permission rule \(allow, deny, ask\), step 4 lists every source of a matching rule:.*`--allowedTools` \/ `--disallowedTools`\)\. The failing test probes each source\./m,
            `${wt}/${d}`,
          );
        // SW-820: a permission-rule root cause also greps the old rule text repo-wide.
        if (d.endsWith("_reproduce"))
          assert.match(
            c,
            /^7\. .*`git grep -F` the exact old rule text across the whole repo/m,
            `${wt}/${d}`,
          );
        // SW-853: the rules a permission fix keeps get the changed rule's probes too.
        if (d.endsWith("_reproduce"))
          assert.match(
            c,
            /^7\. .*Every rule the fix keeps on the same command gets the same trailing-argument probes as the changed one \(another feature or workspace name, `-w`\/`--workspace <path>`, extra positional args\), and the failing test covers them\./m,
            `${wt}/${d}`,
          );
        // SW-821: an allow rule added while fixing or implementing gets the research-stage allowlist check too.
        if (/_(fix|implement)$/.test(d))
          assert.match(
            c,
            /^\d+\. When this stage adds an allow rule or another pre-approved command, .* When the change adds or widens an input to a pre-approved command .* Write that list into this stage's output and into the question that asks the person to approve it\./m,
            `${wt}/${d}`,
          );
        // SW-901: a rule change lists each option that reaches outside the workspace, in every accepted form.
        if (d.endsWith("_reproduce"))
          assert.match(
            c,
            /^7\. .*unique-prefix long options, bundled short flags.*must-deny case under the real permission matcher/m,
            `${wt}/${d}`,
          );
        if (wt === "bugfix" && d.endsWith("_fix"))
          assert.match(
            c,
            /^\d+\. For any change to an allow or deny rule, .*unique-prefix long options, bundled short flags.*must-deny case under the real permission matcher/m,
            `${wt}/${d}`,
          );
        // SW-533: research reads each touched service's How-to-validate text for a research-stage rule.
        if (d.endsWith("_research"))
          assert.match(
            c,
            /^2\. .*Read the Validation text of each service the change touches .* a research-stage rule there \(for example for a harness-adapter change\) applies before any decision reads `decided`\./m,
            `${wt}/${d}`,
          );
        // SW-516: research re-reads decisions.md for external-tool facts without a version and a confirming command.
        if (d.endsWith("_research"))
          assert.match(
            c,
            /^6\. .*every fact about an external tool's behaviour names the tool's version and, beside it, the command that confirmed it, or is marked `unverified`\. A fact with neither fails this check: fix it first\./m,
            `${wt}/${d}`,
          );
        // SW-875: a feature's new tests fail against a build of the unfixed code; refactor's must pass first.
        if (wt === "feature" && d.endsWith("_implement"))
          assert.match(
            c,
            /^\d+\. A container start can rebuild from the working tree .*see each new test fail against a build of the unfixed code\. Write the change and its tests with no container, and start it at the first fail-first run, not at the start of the stage: park the change in a temporary WIP commit \(never the shared stash\), check out the unfixed source \(`git checkout HEAD~ -- <source files>`; `rm` a source file the change adds; the tests stay\), run `werkmeister feature up --service <name>` and the new tests, then restore the change \(`git checkout HEAD -- <source files>`, then `git reset --soft HEAD~`; `rm` again a file the change deletes\) and build and test\. Run `werkmeister feature stop` when a long stretch of editing follows\. Record which build each fail-first run used\./m,
            `${wt}/${d}`,
          );
        else assert.doesNotMatch(c, /fail against a build of the unfixed code/, `${wt}/${d}`);
        // SW-905: the fix stage shows a test red by reverting source and force-rebuilding, never by editing dist.
        if (d.endsWith("_fix"))
          assert.match(
            c,
            /^\d+\. To show a test red, revert the fix in source without losing it \(save it with `git diff -- <files> > <scratch>\/fix\.patch`, or `git show <its commit> -- <files> > <scratch>\/fix\.patch` when it is committed; revert with `git apply -R`, restore with `git apply`; never the shared stash\), rebuild with a forced rebuild that reuses no cache \(`--force`\).*Never edit `dist\/` or another build output by hand\./m,
            `${wt}/${d}`,
          );
        // SW-914: the reproduce probe is formatted, and folded or moved before the fix stage's lint chain.
        if (d.endsWith("_reproduce"))
          assert.match(
            c,
            /^2\. .*Run the repo's `Format:` command \(`werkmeister-context\.md`\) on it\./m,
            `${wt}/${d}`,
          );
        if (d.endsWith("_fix"))
          assert.match(
            c,
            /^\d+\. Before the lint chain, fold the reproduce stage's failing test into the ticket's committed test, or move it to `stages\/01_reproduce\/output\/`: an untracked file in the worktree fails the lint chain and the gate's clean-worktree check\./m,
            `${wt}/${d}`,
          );
        // SW-898: a fix outside the run's tickets finds or files its ticket and cites it.
        if (d.endsWith("_fix"))
          assert.match(
            c,
            /^\d+\. Before fixing a problem outside this run's tickets, find or file its ticket and cite it, as `\.\.\/\.\.\/_shared\/issues-report\.md` § Bugs: new or existing\? says\./m,
            `${wt}/${d}`,
          );
        // SW-908: step 4 finds the call sites and restated text with one whole-repo grep.
        if (d.endsWith("_reproduce"))
          assert.match(
            c,
            /^4\. .* Find them, and any user-facing or generated text that restates the rule being changed \(help, docs, man pages, snapshots, expected-text tests\), with one `git grep` across the whole repo \(`apps\/`, `packages\/`, tests, .*\), not one package, and record the command\./m,
            `${wt}/${d}`,
          );
        // SW-885: a shared root/path resolver change lists its callers outside the workspace.
        if (d.endsWith("_reproduce"))
          assert.match(
            c,
            /^4\. .* When the fix changes a shared root or path resolver \(a function that picks the tool's root, home or infra folder\), list every caller that writes or starts something outside the workspace .* and settle how the change reaches each before the fix is decided\./m,
            `${wt}/${d}`,
          );
        // SW-960: a change that gates a command checks every route that runs it.
        if (d.endsWith("_reproduce"))
          assert.match(
            c,
            /^4\. .* For a change that gates or refuses a command, every route that runs it is a caller to check: the CLI, daemon or MCP tools, the pane, headless wakes, and other harnesses\./m,
            `${wt}/${d}`,
          );
        // SW-931: new persisted state lists each write and each clear point, with a test per clear point.
        // SW-1584: and what it is keyed to, walked through a second item, a second holder and an item that never clears.
        if (d.endsWith("_reproduce"))
          assert.match(
            c,
            /^5\. .* When the change adds persisted state \(a file, a record field, a marker, a label or field written to an outside system, such as a tracker\), list each write and each clear point \(every path that ends what the state stands for: success, failure, the other entry points to the same lifecycle\) and give each clear point a test\. Also say what the state is keyed to \(the item, the holder, the session\) and, before the decision or spec is proposed, walk it through four sequences: a second item while the first holder still runs, a second holder after the first has expired, an item that never clears, and an item that changes after the write \(it joins a group, moves or is renamed\)\. Write down what the state does in each, and give each sequence that applies a test\. When the fix keeps, holds or defers something until another party acts \(a reaper keep, a queue hold, a wait\), give the hold a time bound, name what happens when it expires, and test a case past the bound\. List each caller that the bound applies to with its longest legitimate hold and the source line that shows it, and check the bound against the longest; a bound shorter than a real hold needs a refresh or a different bound\./m,
            `${wt}/${d}`,
          );
        // SW-566: step 4 also lists what each caller does with the result.
        if (d.endsWith("_reproduce"))
          assert.match(
            c,
            /^4\. List every other caller .* and what each does with the result \(an early return, a printed value, a stored state\), so the fix's return shape is checked against every caller before the fix stage/m,
            `${wt}/${d}`,
          );
        // SW-709: each criterion's verification is checked against the decided design before it is written.
        if (/_(research|reproduce)$/.test(d))
          assert.match(
            c,
            /name for each acceptance criterion in `BRIEF\.md` how its stated verification runs on that design \(which command, which platform or container\)\. A criterion whose verification cannot reach the design is an open question/,
            `${wt}/${d}`,
          );
        // SW-392: a repro is judged by exit code, not an output grep.
        if (d.endsWith("_reproduce"))
          assert.match(c, /^1\. Reproduce .*Judge each run by its exit code/m, `${wt}/${d}`);
        // SW-124: every test step, and the subagents it briefs, go through the wrapper.
        if (stageHas(c, d, wt, "run the tests the change reaches", TEST_STAGES)) {
          assert.match(c, /through `\.werkmeister\/bin\/with-temp-home`/, `${wt}/${d}`);
          assert.match(c, /A subagent you brief to run tests/, `${wt}/${d}`);
          // SW-316: the host run misses the container env; the tests-only gate runs where pr open will.
          assert.match(c, /without the container's env \(`HOST`, `WERKMEISTER_SLOT`/, `${wt}/${d}`);
          // SW-1601: 02_fix only names it; the exercise stage runs it after the review.
          const gate = c.indexOf(
            d === "02_fix"
              ? "The full gate (`werkmeister pr gate --tests`) runs once, in the exercise stage"
              : "run `werkmeister pr gate --tests`",
          );
          assert.ok(gate > 0, `${wt}/${d}: gate`);
          // SW-334: the redirect wraps the whole && chain, not its last command.
          // SW-526: a background job's notice carries the exit code, so its pattern has no trailing echo.
          assert.ok(c.includes("background: `{ <test command>; } > <log> 2>&1`"), `${wt}/${d}`);
          assert.match(c, /read the exit code from the job's completion notice/, `${wt}/${d}`);
          assert.ok(
            c.includes('foreground: `{ <test command>; } > <log> 2>&1; echo "exit $?"`'),
            `${wt}/${d}`,
          );
          // SW-351: the diff is read against the settled edits before the tests run.
          assert.match(
            c,
            /read `git diff` in each repo you touched and tick off each edit `(spec|repro|scope)\.md` settled/,
            `${wt}/${d}`,
          );
          assert.ok(
            c.indexOf("tick off each edit") < c.indexOf("run the tests the change reaches"),
            `${wt}/${d}: diff check before tests`,
          );
          // SW-547, SW-646: the repo's own format command runs on the touched files before the tests.
          assert.match(
            c,
            /gives the repo a format command[^\n]*first run it on the files you touched \(never a folder\)/,
            `${wt}/${d}`,
          );
          assert.doesNotMatch(c, /\b(pnpm|biome|turbo|changesets?)\b/, `${wt}/${d}`);
          assert.ok(
            c.indexOf("format command") < c.indexOf("run the tests the change reaches"),
            `${wt}/${d}: format before tests`,
          );
          // SW-846: format and lint run where the service's tests run, and lint runs before the gate.
          assert.match(
            c,
            /first run it on the files you touched \(never a folder\), where the service's tests run \(its container when its How-to-validate text says so\)/,
            `${wt}/${d}`,
          );
          const lint = c.indexOf(
            "Never leave out the `Lint:` command, and fix what it fails: a fast route that runs one test file skips the lint chain",
          );
          // SW-1238: targeted tests and lint before the gate; the gate runs the full row once.
          assert.match(
            c,
            /run the tests the change reaches .* and the repo's `Lint:` command .* Don't run the full test row by hand: the gate runs it once\./,
            `${wt}/${d}`,
          );
          assert.ok(lint > 0, `${wt}/${d}: lint step`);
          assert.ok(lint < gate, `${wt}/${d}: lint before gate`);
          // SW-1395: the fix stage regenerates docs after help edits and runs every test of the touched command before the gate.
          if (d === "02_fix") {
            assert.match(
              c,
              /^10\. .*After editing a command's help text or docs, regenerate what the repo builds from them \(man pages, a CLI reference\) with its own docs command and run its docs check, where its tests run\. Before `pr gate --tests`, when the change rewords text .*; also run every test file that mocks or covers the touched command or module \(`git grep -l <module or command>` in the tests\), not only the new test file/m,
              `${wt}/${d}`,
            );
            assert.ok(
              c.indexOf("its own docs command") < gate,
              `${wt}/${d}: docs regeneration before gate`,
            );
          }
          // SW-125: skips are named in the test step and in the file that records the run.
          assert.match(c, /A skipped test is not a pass: name each one/, `${wt}/${d}`);
          assert.match(
            c,
            /Write `output\/(fix|exercise)\.md`:[^\n]*every skipped test by name with its skip reason and where it ran instead/,
            `${wt}/${d}`,
          );
        }
        // SW-143: every exercise step defers a library/CLI to its Validation text, and the
        // templates stay app-agnostic — the werkmeister recipe lives in its services.yaml.
        if (
          stageHas(
            c,
            d,
            wt,
            /Reload the running code|reload and exercise the service/,
            EXERCISE_STAGES,
          )
        ) {
          assert.match(c, /A library or CLI has no service to restart/, `${wt}/${d}`);
          assert.match(c, /as its Validation text in `werkmeister-context\.md`/, `${wt}/${d}`);
          // SW-720: and names the one probe form that is not denied.
          assert.match(
            c,
            /A one-off probe is a `node --test` file run through `\.werkmeister\/bin\/with-temp-home --no-wait node --test <file>`/,
            `${wt}/${d}`,
          );
        }
        if (d.endsWith("_reproduce")) {
          assert.match(c, /A one-off probe is a `node --test` file/, `${wt}/${d}`);
          // SW-1049: a probe refuses a real HOME at load time, not in a test() that the rest outlive.
          assert.match(
            c,
            /`if \(process\.env\.WERKMEISTER_TEMP_HOME !== process\.env\.HOME\) throw [^`]*`, never a `test\(\)` check/,
            `${wt}/${d}`,
          );
        }
        // SW-506: the host-test step yields to a container recipe in the service's validate text.
        if (
          stageHas(c, d, wt, "through `.werkmeister/bin/with-temp-home`, which gives", TEST_STAGES)
        )
          assert.match(
            c,
            /says to run in its container \(`docker exec`\), follow that text instead/,
            `${wt}/${d}`,
          );
        // SW-388: each build stage ends with the review step and lists review.md; spike has none.
        const build = { feature: "03_implement", refactor: "02_implement" }[wt] ?? "03_exercise";
        if (wt !== "spike" && d === build) {
          assert.match(c, /`w9r-ponytail-review`/, `${wt}/${d}`);
          // SW-505: the gate reads review.md as a result table; say so where it is named.
          assert.match(
            c,
            /`\| criterion \| result \| evidence \|`[^\n]*`PASS` or `FAIL`/,
            `${wt}/${d}`,
          );
          assert.match(c, /has no PASS row/, `${wt}/${d}`);
          // SW-431: the brief asks what a newly pre-approved command can reach, in generic text (SW-143).
          assert.match(
            c,
            /If the change adds or widens an allow rule or another pre-approved command, or passes files or text from another repo, a workspace or a config file to a program or agent on the host, add to the brief each of these that applies: "this change pre-approves a command: list every file, env var, network address or process it can reach from its arguments/,
            `${wt}/${d}`,
          );
          // SW-1743: the same condition covers what outside content can control in a host program.
          assert.match(
            c,
            /"this change hands outside files or text to a program or agent on the host: list each value and what it can control there \(a file the program loads by itself, such as settings, hooks or instructions; the start of an argument; a path; an environment variable\), and treat each one that is not refused as Must fix"/,
            `${wt}/${d}`,
          );
          assert.doesNotMatch(c, /buildAllowRules|\.werkmeister\/bin\/\*/, `${wt}/${d}`);
          // SW-479: reaching the host daemon, the real ~/.werkmeister or another workspace is Must fix.
          assert.match(
            c,
            /Always add: "any finding where the change can restart or write the host daemon, the real `~\/\.werkmeister` or another workspace, whether through an allow rule, a script or a test, is Must fix"/,
            `${wt}/${d}`,
          );
          // SW-449: a Should fix that shows the change's own text is false is fixed, not left.
          assert.match(
            c,
            /\*\*Should fix\*\*: fix one that shows the change's own docs, comments, help text or release entry state something false \(fix the code, or reword that text so it is true\)/,
            `${wt}/${d}`,
          );
          // SW-1498: each round is recorded as its fixes land; the table is the final round's only.
          assert.match(
            c,
            /Record each round in `output\/review\.md` as soon as that round's fixes land, before any gate or test run: append a `## Round N` section/,
            `${wt}/${d}`,
          );
          assert.match(c, /keep it `proposed` until the stage ends/, `${wt}/${d}`);
          assert.match(c, /finds a `review\.md` with earlier rounds builds on them/, `${wt}/${d}`);
          assert.match(
            c,
            /before the gate run that follows the last round, append to `output\/review\.md` a `\| criterion \| result \| evidence \|` table[^.]*the final round only/,
            `${wt}/${d}`,
          );
          assert.match(
            c,
            /## Outputs[\s\S]*^- `output\/review\.md`: a `\| criterion \| result \| evidence \|` table, result exactly `PASS` or `FAIL`, its first line `status: proposed`$/m,
            `${wt}/${d}`,
          );
          if (d.endsWith("_implement")) {
            // SW-430: host tests → review and fix → the gate, once → exercise.md.
            // SW-1203: containers stopped before the review; the full gate only after it settles.
            const order = [
              "run the tests the change reaches",
              "Before the review below, and before a browser check that doesn't use the test containers, run `werkmeister feature stop`",
              "Review the diff",
              "Run `werkmeister pr gate --tests` once, after the last review round has no open finding the person wants fixed",
              "Write `output/exercise.md`",
            ].map((s) => c.indexOf(s));
            assert.ok(
              order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])),
              `${wt}/${d}: ${order}`,
            );
            assert.match(
              c,
              /then rerun only the test files the fix reaches and the cheap rows \(the repo's lint chain, a service's test row that runs in about a minute or less\), not the full gate/,
              `${wt}/${d}`,
            );
            assert.match(
              c,
              /no open finding the person wants fixed .*and never while a review runs/,
              `${wt}/${d}`,
            );
            assert.match(
              c,
              /Then: a failing `werkmeister pr gate --tests` stops the containers it started \(a passing one leaves them running for `pr open`\).*before testing anything after the gate, check `docker ps` and start the service's container with `werkmeister feature up --service <name>` if it is not running/,
              `${wt}/${d}`,
            );
          } else
            assert.ok(
              c.indexOf("Review the diff") > c.indexOf("Write `output/exercise.md`"),
              `${wt}/${d}: review after exercise.md`,
            );
          assert.match(
            c,
            /Reference \(every run\): `\.\.\/\.\.\/_shared\/standards\.md`/,
            `${wt}/${d}`,
          );
        } else {
          assert.doesNotMatch(c, /review\.md/, `${wt}/${d}`);
        }
        // SW-1164: w9r-extension builds werkmeister extensions, so its proof names werkmeister's own `skills check`.
        assert.doesNotMatch(
          c,
          wt === "w9r-extension"
            ? /WERKMEISTER_CONFIG_FILE/
            : /WERKMEISTER_CONFIG_FILE|skills check/,
          `${wt}/${d}`,
        );
        // SW-286: every exercise.md writer states the exact-cell rule the gate enforces.
        if (stageHas(c, d, wt, "Write `output/exercise.md`", EXERCISE_STAGES)) {
          const col = d.endsWith("_exercise") ? "detail" : "evidence";
          assert.ok(c.includes(`\`| check | result | ${col} |\``), `${wt}/${d}`);
          assert.match(c, /result cell is exactly `PASS` or `FAIL` — nothing else/, `${wt}/${d}`);
          assert.match(c, /every table in `exercise\.md`/, `${wt}/${d}`);
          assert.match(c, /superseded run in prose, not as a `FAIL` row/, `${wt}/${d}`);
          assert.match(c, /heading that starts `Baseline`.*the gate skips/, `${wt}/${d}`); // SW-941
          // SW-1393: a results table left under the Baseline heading was skipped: `has no PASS row`.
          assert.match(
            c,
            /results table goes under its own heading \(e\.g\. `## After the fix`\), never under the Baseline heading/,
            `${wt}/${d}`,
          );
        }
        // SW-399: lint runs after the release entry is added, before the commit.
        if (d.endsWith("_propose"))
          assert.match(
            c,
            /^2\. .*add the release entry.*Before committing, run the repo's lint command/m,
            `${wt}/${d}`,
          );
        // SW-736: `changeset status --since` cannot see an uncommitted entry.
        if (d.endsWith("_propose"))
          assert.match(
            c,
            /^2\. .*Before committing, run the repo's lint command.*Run the repo's release check .*after the commit, not before: a check that compares the branch with its base in git history does not see an uncommitted release entry/m,
            `${wt}/${d}`,
          );
        // SW-825: the check runs in a container the gate (or the idle reaper) may have stopped. SW-1046: not a passing gate.
        if (d.endsWith("_propose"))
          assert.match(
            c,
            /^2\. .*Run the repo's release check .*When it runs in a service's container: a failing `werkmeister pr gate --tests` stops the containers it started.*`werkmeister feature up --service <name>` if it is not running/m,
            `${wt}/${d}`,
          );
        if (d.endsWith("_propose"))
          assert.match(
            c,
            /the gate reads them all — has a result cell of exactly `PASS` and .*a FAIL cell anywhere in the PR file stops the PR/,
            `${wt}/${d}`,
          );
      }
      // SW-331: a stage that reads `BRIEF.md` § Acceptance criteria has a first stage that writes it.
      const first = fs.readFileSync(path.join(root, "stages", dirs[0], "CONTEXT.md"), "utf8");
      assert.match(
        first,
        /^0\. If `\.\.\/\.\.\/BRIEF\.md` has no `## Acceptance criteria` section, write/m,
        wt,
      );
      if (EXPECTED[wt].includes("exercise")) {
        const ex = fs.readFileSync(path.join(root, "stages", "03_exercise", "CONTEXT.md"), "utf8");
        assert.match(ex, /A library or CLI has no service to restart/, `${wt}/03_exercise`);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(standardsDir, { recursive: true, force: true });
    }
  }
});

/** Init an icm workspace (feature unless *extra* says otherwise) at *root* with *autonomous*; returns what it wrote. */
async function initIcm(root, standardsDir, autonomous, extra = {}) {
  await withSandboxHome(
    () =>
      withReporter(collectingReporter(), async () =>
        strategyById("icm").init({
          workspaceRoot: root,
          workspaceName: "demo",
          repos: [["repo", "me/demo"]],
          task: "t",
          meta: { FEATURE: "demo", SERVICES: "api" },
          inputs: { work_type: "feature", starting_prompt: "p", autonomous, ...extra },
          configOverride: null,
        }),
      ),
    { config: `overrides:\n  standards_dir: ${standardsDir}\n` },
  );
  const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
  const stages = fs.readdirSync(path.join(root, "stages")).sort();
  return {
    claude: read(fs.existsSync(path.join(root, "AGENTS.md")) ? "AGENTS.md" : "CLAUDE.md"),
    pipeline: read("CONTEXT.md"),
    prRules: read("_shared/pr-rules.md"),
    contracts: stages.map((d) => read(`stages/${d}/CONTEXT.md`)),
  };
}

// #175: autonomous moves the person's review to the PR; flipping it off restores every human check.
test("autonomous renders self-checks and stop points, and turning it off restores the human checks", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-autonomous-"));
  const standardsDir = fs.mkdtempSync(path.join(os.tmpdir(), "icm-autonomous-standards-"));
  try {
    const on = await initIcm(root, standardsDir, "true");
    for (const c of on.contracts) {
      assert.match(c, /^## Self-check$/m);
      assert.doesNotMatch(c, /## Human check/);
    }
    assert.match(
      on.contracts.at(-1),
      /then ask the person to approve each PR file\. Ask this check .*On their yes, run `werkmeister pr open` detached, as `_shared\/pr-rules\.md` rule 3 shows\. Stop at the PR URL\./,
    );
    // SW-771: no stage tells the agent to approve its own PR file.
    assert.doesNotMatch(on.contracts.at(-1), /approved` yourself|You approve it/);
    assert.match(on.contracts[0], /## Recommendations for reviewer/);
    // SW-801: a question no option settles stops the run instead of being self-flipped.
    assert.match(
      on.contracts[0],
      /stays `status: proposed`: ask the person \(a stop point\) and wait\. Never flip a question you have put to the person\./,
    );
    assert.match(on.claude, /## Stop points/);
    assert.doesNotMatch(on.claude, /The one rule|a person has read/);
    assert.deepEqual(
      on.claude.split("\n").filter((l) => /^\d\. /.test(l)),
      [
        "1. each PR file's approval, then the PR URL from `werkmeister pr open`",
        "2. a question only a person can answer",
        "3. a gate failure outside this issue's scope",
      ],
    );
    assert.match(on.pipeline, /\| Self-check \|/);
    assert.match(on.prRules, /The person sets `draft → approved` after the agent's self-check/);
    assert.match(on.prRules, /\| Approve \| the person sets `status: approved` \|/);

    const off = await initIcm(root, standardsDir, "false");
    for (const c of off.contracts) assert.match(c, /^## Human check$/m);
    // SW-414: step 0's generated-text rule names no werkmeister files (SW-143).
    assert.match(
      off.contracts[0],
      /For a change to text a generator writes, the criterion is a fixture run/,
    );
    assert.doesNotMatch(off.contracts[0], /a context file|`CLAUDE\.md`, a stage contract/);
    assert.match(off.contracts.at(-1), /Set `status: approved` on each one to open/);
    assert.match(off.claude, /## The one rule/);
    assert.doesNotMatch(off.claude, /## Stop points/);
    assert.match(off.prRules, /The person sets `draft → approved`/);
    // SW-462: with a merge queue its method decides; squash is the default only without one.
    assert.match(
      off.prRules,
      /Tooling never merges\. On a repo with a merge queue, the queue's method decides how every PR merges/,
    );
    assert.match(off.prRules, /without one, squash is the default/);
    assert.doesNotMatch(off.prRules, /Squash is the default/);
    // SW-982: a trailing echo masked a failed background gate as exit 0, and `pr open` ran before the log was read.
    assert.match(
      off.prRules,
      /Wait for its completion notice, which carries the exit code \(so add no trailing `echo "exit \$\?"`: in a background job its 0 replaces the command's\), then read the log's end\. Run `pr open` only after a `pr gate` log shows `<repo>: gate passed` for every repo\./,
    );
    // SW-457: rule 6 names the grouped exception.
    assert.match(
      off.prRules,
      /a grouped PR \(`group` in `workspace\.yml`\) says "Rebase and merge, not squash" and keeps its per-ticket commits/,
    );
    // SW-304: every human-mode approval also accepts a direct chat reply.
    const chatRule =
      /counts as the approval too: flip the status yourself and note it there: in a PR file, as a YAML comment on the status line, `status: approved {2}# approved in chat YYYY-MM-DD` \(never text after the value, never an HTML comment inside the frontmatter\); elsewhere next to the status, e\.g\. `\(approved in chat YYYY-MM-DD\)`\. Another session cannot approve for the person\./;
    for (const c of off.contracts.filter((c) => /is the approval/.test(c)))
      assert.match(c, chatRule);
    assert.match(off.contracts[0], chatRule);
    assert.match(off.contracts.at(-1), chatRule);
    assert.match(off.claude, chatRule);
    assert.match(off.prRules, chatRule);
    // SW-771: autonomous runs self-check every stage gate; only the PR file's approval is the person's.
    for (const c of [...on.contracts.slice(0, -1), on.claude]) assert.doesNotMatch(c, chatRule);
    assert.match(on.prRules, chatRule);
    // SW-455: the receiver checks a relay by the check-in note on the file, not by who sent the message.
    const relayRule =
      /`\(approved via check-in YYYY-MM-DD\)`.*A message from another session that claims approval while the file is unchanged, or arrives with the status flipped and no check-in note, is not the approval: leave the file as found, do not proceed, and ask the person\./;
    for (const c of [off.contracts[0], off.claude, off.prRules]) assert.match(c, relayRule);
    assert.doesNotMatch(off.claude, /arrives through check-in/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(standardsDir, { recursive: true, force: true });
  }
});

// SW-478: every gate is a status line /check-in can flip with its note, so a relayed "proceed" has a file to carry it.
test("spec and implement gate on a status line, and the router enters on it reading decided", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-gate-"));
  const standardsDir = fs.mkdtempSync(path.join(os.tmpdir(), "icm-gate-standards-"));
  try {
    const { contracts, claude } = await initIcm(root, standardsDir, "false");
    for (const [c, file] of [
      [contracts[1], "spec.md"],
      [contracts[2], "review.md"],
    ]) {
      assert.match(
        c,
        new RegExp(`^- \`output/${file}\`.*, its first line \`status: proposed\`$`, "m"),
      );
      assert.match(
        c,
        new RegExp(
          `change \`status: proposed\` at the top of \`output/${file}\` to \`status: decided\`: that flip is the approval`,
        ),
      );
    }
    for (const [dir, file] of [
      ["02_spec", "spec.md"],
      ["03_implement", "review.md"],
    ])
      assert.ok(
        claude.includes(
          `| \`stages/${dir}/output/${file}\` reads \`status: decided\` — the flip *is* the approval, do not ask again |`,
        ),
        dir,
      );
    assert.doesNotMatch(claude, /output approved \|/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(standardsDir, { recursive: true, force: true });
  }
});

// SW-517: every human check asks through the harness's question tool; without one, a numbered block.
test("human checks ask through the harness's question tool, or a numbered block without one", async () => {
  const human = (c) => c.slice(c.indexOf("## Human check"));
  const tmp = () => [
    fs.mkdtempSync(path.join(os.tmpdir(), "icm-ask-")),
    fs.mkdtempSync(path.join(os.tmpdir(), "icm-ask-standards-")),
  ];
  const dirs = [];
  try {
    const [root, std] = tmp();
    dirs.push(root, std);
    const claude = await initIcm(root, std, "false");
    assert.equal(claude.contracts.length, 4);
    for (const c of claude.contracts)
      assert.match(
        human(c),
        /Ask anything you need from the person through `AskUserQuestion`, .*: at most 4 questions per call/,
      );

    const [bugRoot, bugStd] = tmp();
    dirs.push(bugRoot, bugStd);
    // SW-1371: a hand-off a decision rests on goes first, alone; its dependent decisions wait for its result.
    const handoffFirst = (call) =>
      `When a decision rests on a hand-off, do that hand-off first, alone: a same-session \`!\` command as above, with no question, any other ${call} that gives the exact command or check. Ask the decisions that depend on it only after its result is in; the other decisions may stay in one batch.`;
    assert.match(claude.contracts[0], /^# 01_research/);
    // SW-1240: the PR file's approval is asked in the turn it is written, even while the gate runs.
    assert.match(
      human(claude.contracts.at(-1)),
      /Ask it in the same turn you write the file, even while `werkmeister pr gate --tests` still runs, and say so in the question \(`pr open` runs the gate again anyway\)/,
    );
    for (const c of claude.contracts)
      assert.ok(c.includes(handoffFirst("in its own `AskUserQuestion` call")), c.split("\n")[0]);
    // SW-1783: the stage's output is committed before the person is kept waiting.
    for (const c of claude.contracts)
      assert.match(human(c), /commit this stage's `output\/` on the record branch/);

    const bugfix = await initIcm(bugRoot, bugStd, "false", { work_type: "bugfix" });
    for (const c of bugfix.contracts) assert.match(human(c), /`AskUserQuestion`/);
    for (const c of bugfix.contracts)
      assert.ok(c.includes(handoffFirst("in its own `AskUserQuestion` call")), c.split("\n")[0]);

    const [codexRoot, codexStd] = tmp();
    dirs.push(codexRoot, codexStd);
    fs.mkdirSync(path.join(codexRoot, ".werkmeister"), { recursive: true });
    fs.writeFileSync(path.join(codexRoot, ".werkmeister", "workspace.yml"), "harness: codex\n");
    const codex = await initIcm(codexRoot, codexStd, "false");
    for (const c of codex.contracts) {
      assert.match(human(c), /Ask this check as one numbered block at the end of your reply/);
      assert.doesNotMatch(c, /AskUserQuestion/);
      assert.ok(c.includes(handoffFirst("in a reply of its own")), c.split("\n")[0]);
    }

    const [autoRoot, autoStd] = tmp();
    dirs.push(autoRoot, autoStd);
    const auto = await initIcm(autoRoot, autoStd, "true");
    for (const c of auto.contracts.slice(0, -1)) assert.doesNotMatch(c, /Ask this check/);
    for (const c of auto.contracts)
      assert.ok(c.includes(handoffFirst("in its own `AskUserQuestion` call")), c.split("\n")[0]);
    // SW-771: the propose self-check asks for the PR file's approval through the question tool.
    assert.match(auto.contracts.at(-1), /Ask this check through `AskUserQuestion`/);
  } finally {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  }
});

// SW-438: `group` in workspace.yml marks a grouped PR; unset keeps the uncommitted-diff contracts.
test("group renders per-ticket commits, a range review and kept commits; unset keeps today's text", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-group-"));
  const standardsDir = fs.mkdtempSync(path.join(os.tmpdir(), "icm-group-standards-"));
  try {
    const on = await initIcm(root, standardsDir, "false", { group: "SW-2,SW-3" });
    const [, , implement, propose] = on.contracts;
    assert.match(
      implement,
      /one commit per ticket, for the workspace's issue and each member, `SW-2`, `SW-3`/,
    );
    assert.match(implement, /commits in `origin\/main\.\.\.HEAD`/);
    // SW-466: each ticket's commit carries its own snapshot regeneration.
    assert.match(implement, /regenerate it in that ticket's commit/);
    // SW-503: each ticket's release entry goes in that ticket's own commit, in the build and propose stages.
    assert.match(implement, /carries its release entry in its own commit/);
    assert.match(propose, /each ticket's release entry into that ticket's own commit/);
    // SW-497: order across tickets is free; the spec does not fix it.
    assert.match(implement, /Commit order across tickets is free/);
    assert.match(
      implement,
      /Commit each ticket as soon as its change, test and release entry pass, before starting the next; a later fix to an earlier ticket goes in as .*Never split a mixed diff afterwards by hunk \(`git apply --cached` with small context or `--unidiff-zero`, `git add -p`\); if a split can.t be avoided, stage whole-file versions per commit, then build each commit alone/,
    );
    assert.match(
      on.contracts[1],
      /list one commit per ticket \(`<KEY> …`\) and what each holds, but do not fix their order\. Put each ticket's new tests in a test file of its own, so `werkmeister pr gate --tests` can revert each commit alone\./,
    );
    assert.match(
      implement,
      /fold each fix into the commit of the ticket it belongs to \(`git commit --fixup <sha>`/,
    );
    assert.match(implement, /^- Code changes, one commit per ticket/m);
    assert.match(implement, /Read each ticket's commit/);
    assert.doesNotMatch(
      implement,
      /uncommitted changes, untracked files included|Code changes, uncommitted/,
    );
    assert.doesNotMatch(propose, /One commit per code repo touched/);
    assert.match(propose, /never squash to one per repo/);
    // SW-1059: the fold is the pre-approved command, which keeps the base; lint runs before it so its fixes land in a commit.
    assert.match(propose, /`git commit --fixup <sha>`, then `werkmeister pr autosquash`/);
    for (const c of [implement, propose]) assert.doesNotMatch(c, /git rebase --autosquash/);
    assert.ok(
      propose.indexOf("Run the repo's lint command") <
        propose.indexOf("Then fold everything uncommitted"),
      "lint before fold",
    );
    // SW-736: the release check reads git history, so it runs after the per-ticket commits.
    assert.ok(
      propose.indexOf("Then fold everything uncommitted") <
        propose.indexOf("Run the repo's release check"),
      "release check after fold",
    );
    assert.match(propose, /Rebase and merge, not squash/);
    assert.match(
      propose,
      /check each member reads Done — `werkmeister issue view <KEY>` for `SW-2`, `SW-3`/,
    );
    assert.match(on.pipeline, /one per ticket in a grouped PR/);
    // SW-653: a grouped spec leaves the per-ticket commits to implement and never says code stays uncommitted.
    assert.match(
      on.contracts[1],
      /The implement stage makes those commits; plan the work and its checks, not finer commits\./,
    );
    assert.doesNotMatch(on.contracts[1], /stay uncommitted until the propose stage/);
    // SW-460: a grouped refactor nests scope.md's steps inside each ticket's commit.
    const refactorRoot = fs.mkdtempSync(path.join(os.tmpdir(), "icm-group-refactor-"));
    try {
      const refactor = await initIcm(refactorRoot, standardsDir, "false", {
        group: "SW-2,SW-3",
        work_type: "refactor",
      });
      const implement = refactor.contracts.find((c) => /^# 02_implement/m.test(c));
      assert.match(
        implement,
        /For each ticket, take its `scope\.md` steps in order, then commit it before the next ticket; do not commit after every step\./,
      );
      assert.doesNotMatch(implement, /Take the steps in order\. After each one/);
      for (const c of refactor.contracts) assert.doesNotMatch(c, /once,? at the end/);
      // SW-467: 01_scope nests the steps under each ticket key.
      const scope = refactor.contracts.find((c) => /^# 01_scope/m.test(c));
      assert.match(
        scope,
        /under one heading per ticket key \(the workspace's issue, then `SW-2`, `SW-3`\)/,
      );
    } finally {
      fs.rmSync(refactorRoot, { recursive: true, force: true });
    }

    const auto = await initIcm(root, standardsDir, "true", { group: "SW-2" });
    assert.match(auto.contracts.at(-1), /When the PR ships, check each member reads Done/);

    const bugRoot = fs.mkdtempSync(path.join(os.tmpdir(), "icm-group-bugfix-"));
    try {
      const bug = await initIcm(bugRoot, standardsDir, "false", {
        group: "SW-2",
        work_type: "bugfix",
      });
      assert.match(bug.contracts[1], /one commit per ticket/);
      // SW-904: commit each ticket as it passes; never split a mixed diff by hunk.
      assert.match(bug.contracts[1], /Never split a mixed diff afterwards by hunk/);
      assert.match(bug.contracts[2], /commits in `origin\/main\.\.\.HEAD`/);
      for (const c of bug.contracts) assert.doesNotMatch(c, /once,? at the end/);
    } finally {
      fs.rmSync(bugRoot, { recursive: true, force: true });
    }

    const off = await initIcm(root, standardsDir, "false");
    assert.match(off.contracts[2], /uncommitted changes, untracked files included/);
    assert.match(off.contracts[2], /^- Code changes, uncommitted/m);
    assert.match(off.contracts[3], /One commit per code repo touched/);
    assert.doesNotMatch(off.contracts[1], /do not fix their order/);
    for (const c of [...on.contracts, ...off.contracts])
      assert.doesNotMatch(c, /once,? at the end/);
    for (const c of off.contracts)
      assert.doesNotMatch(
        c,
        /grouped PR|origin\/main\.\.\.HEAD|each member reads Done|split a mixed diff/,
      );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(standardsDir, { recursive: true, force: true });
  }
});

// SW-1355: formatting a later fixup's files reformatted an earlier ticket's unformatted lines, so the
// earlier commit no longer reverted alone. Each fixup's own files are formatted before it is committed.
test("group: each fixup's own files are formatted before it is committed; unset says nothing", async () => {
  const dirs = [0, 1, 2, 3].map((i) => fs.mkdtempSync(path.join(os.tmpdir(), `icm-fmt-${i}-`)));
  try {
    const on = await initIcm(dirs[0], dirs[1], "false", { group: "SW-2" });
    const [, , implement, propose] = on.contracts;
    const rule = /run the repo's `Format:` command on that fixup's own files before you commit it/;
    for (const c of [implement, propose]) assert.match(c, rule);
    const off = await initIcm(dirs[2], dirs[3], "false");
    for (const c of off.contracts) assert.doesNotMatch(c, rule);
  } finally {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  }
});

test("w9r-extension reuses the built-in propose, not a copy (SW-1164)", () => {
  assert.equal(ICM_TEMPLATES["w9r-extension"].at(-1), ICM_TEMPLATES.feature.at(-1));
});

test("w9r-extension: design gates on design.md, build proves by kind, skills check clean (SW-1164)", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      const stages = path.join(fx.workspace, "stages");
      const dirs = fs.readdirSync(stages).sort();
      assert.deepEqual(dirs, ["01_design", "02_build", "03_propose"]);
      const ctx = Object.fromEntries(
        dirs.map((d) => [d, fs.readFileSync(path.join(stages, d, "CONTEXT.md"), "utf8")]),
      );
      assert.match(ctx["01_design"], /`output\/design\.md`, its first line `status: proposed`/);
      assert.match(ctx["01_design"], /with-fixture-workspace --workflow <dir> workspace init/);
      assert.match(ctx["01_design"], /with-fixture-workspace --fragment <file> registry sync/);
      assert.match(ctx["01_design"], /fragment \(including a new archetype under `archetypes:`/);
      assert.match(
        fs.readFileSync(path.join(fx.workspace, "AGENTS.md"), "utf8"),
        /`stages\/01_design\/output\/design\.md` reads `status: decided`/,
      );
      assert.match(ctx["02_build"], /`\.\.\/01_design\/output\/design\.md` — must read/);
      assert.match(ctx["02_build"], /\.\.\/\.\.\/\.werkmeister\/bin\/with-fixture-workspace/);
      assert.match(ctx["02_build"], /`output\/exercise\.md`: one row per proof/);
      // The gate's review row turns on when any contract names review.md (pr_lifecycle reviewRequired).
      for (const d of dirs) assert.doesNotMatch(ctx[d], /review\.md/, d);
      assert.deepEqual(strategyById("icm").check(fx.workspace), []);
    },
    { workspace: { context_strategy: "icm", work_type: "w9r-extension" } },
  );
});
