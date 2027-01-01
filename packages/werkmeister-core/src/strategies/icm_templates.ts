/**
 * ICM stage templates, keyed by work_type. Each stage is a contract the agent
 * reads by itself — the pipeline carries sequencing, not a hook. Generalised
 * from the hand-built ~/features/icm-ws2 after its run-2 fixes: a `decided`
 * status is the approval, reloads use `docker restart` (`docker exec` for idle
 * services), and the test command is quoted from werkmeister-context.md rather than
 * restated.
 *
 * The templates are app-agnostic: app-specific text goes in a service's `test:`, `validate:` or
 * `stages:`, or its archetype's (SW-143, SW-190), never here.
 */

import { askAnything, NOT_ASKED } from "../ask_anything.js";
import { COMPOSE_FILE } from "../compose_file.js";
import type { StageRole } from "../config.js";
import { generatedFileCheck } from "../generated_file_check.js";
import { HANDOVER_PHRASE } from "../icm_stage.js";
import {
  APPROVAL_NOTE,
  CHAT_APPROVAL,
  DEPENDENT_TESTS,
  HOST_CODE_READS,
  HOST_SCRIPT_RULE,
  HOST_SCRIPT_RULE_NO_PROBE,
  STOP_PATCHING,
} from "../pr_rules.js";
import { warn } from "../reporter.js";
import { findWorkflow, loadWorkflow, WorkflowError } from "./icm_external.js";

export interface IcmVars {
  /** Path from one stage dir to another stage's dir, by stage name: `../01_research`. */
  at(name: string): string;
  /** The code worktrees, as paths from a stage dir. */
  repos: string;
  /** How to reload running code without `werkmeister`. */
  restart: string;
  /** This stage's standards Reference line, or "" — the renderer fills it. */
  standards: string;
  /** The `autonomous` input: every human check renders as a self-check. */
  autonomous: boolean;
  /** Claude Code, whose Stop hook can open the build stage in a new session (SW-1708). */
  claude?: boolean;
  /** Member issue keys of a grouped PR (`group` in workspace.yml); empty when it is not one. */
  group: string[];
  /** The harness's question tool (`HarnessLayout.questionTool`); absent → plain text. */
  questionTool?: string;
  /** `HarnessLayout.permissionProbe`: the host-script rule names claude-probe; absent → says there is none. */
  permissionProbe?: boolean;
  /** The harness runs hooks, so the standards gate brings a file's standards; absent → the stage reads every row. */
  gated?: boolean;
}

export interface Contract {
  oneJob: string;
  inputs: string[];
  doNotLoad: string;
  process: string[];
  outputs: string[];
  humanCheck: string;
  /** What replaces `humanCheck` under `autonomous`; default {@link SELF_CHECK}. */
  selfCheck?: string;
}

export interface Stage {
  name: string;
  /** Heading and CONTEXT.md "Job" cell. */
  job: string;
  /** CONTEXT.md "Output" cell. */
  writes: string;
  /** CONTEXT.md "Human check" cell. */
  check: string;
  /** AGENTS.md route-table "If" cell; default "`<previous dir>` output approved", or its {@link Stage.gate} reading decided. */
  enter?: string;
  /** The `output/` file whose `status: proposed` line the human check flips, when the stage has no other gate. */
  gate?: string;
  /** Roles whose service `stages:` text this stage adds, in this order (SW-190); none: no service text. */
  roles?: StageRole[];
  /** Which _shared/standards.md rows the contract names; a list names rows, kept only when active. */
  standards: "none" | "all" | string[];
  /** SW-807: `werkmeister` subcommands this stage runs, pre-approved for the whole run; init reads them from here, never from the rendered CONTEXT.md, which the agent can edit. */
  grants?: string[];
  contract(v: IcmVars): Contract;
}

// SW-135: a container that never started has no `pnpm` in /opt/werkmeister-tools until `werkmeister feature up`
// bootstraps it, so `docker restart` on it loops on "pnpm: not found".
// SW-1430: sw-1412's container was reaped while the person read stage 01; the next stage's first `docker exec` failed.
const RELOAD_RULE =
  "Before the first container test, check `docker ps` and start the service's container with `werkmeister feature up --service <name>` if it is not running; `docker restart` only reloads one that is already running. " +
  "Never run `werkmeister feature restart` or `werkmeister workspace init` to reload — " +
  "they are slower, and init rewrites the stage contracts.";

// SW-612: sw-588 fell back to a published port after `feature up` warned a routed hostname did not resolve.
const HOSTNAME_RULE =
  "If `werkmeister feature up` warns that a routed hostname does not resolve to 127.0.0.1 (its last warning line points to `werkmeister machine setup`), stop before any browser check and ask the person to run `werkmeister machine setup` (it needs sudo for the hosts entries and certificate trust). Never click through or bypass a certificate warning. Use the container's published port instead only when the person says to skip setup, and record it in `exercise.md` as a deviation.";

// SW-791: sw-772 hand-ran http.server to check a docs page; the Chrome tool refuses file://.
// SW-963: a werkmeister command, since AUTONOMOUS_DENY denies `python3:*`; SERVE_GRANTS allows it.
const STATIC_PAGE_RULE =
  "A static HTML page with no service to load it from is served for the browser check, since the Chrome tool refuses `file://`: run `werkmeister workspace serve <dir>` as a background Bash job, with `<dir>` a folder inside this workspace such as `stages`, never the workspace folder itself or a dot-folder (it refuses both, and serves on 127.0.0.1 only; never run `python3 -m http.server` yourself), open the port its first line prints, and stop the job by its task ID when the check ends. Record it in `exercise.md` as the method.";
const SERVE_GRANTS = ["workspace serve:*"];

// SW-792: Chrome won't size its window below 477 px, so sw-772's 375 px check ran at 477.
const NARROW_VIEWPORT_RULE =
  'The Chrome window does not size below 477 px, so check a narrower width in an iframe on the same origin: open the server\'s root, then with the JS tool replace the body with `<iframe src="<page>" width="375" height="812">`, screenshot it, and check `frame.contentDocument.documentElement.scrollWidth === frame.contentDocument.documentElement.clientWidth`. A page on another origin can\'t be read in the frame: ask the person for that row.';

// SW-143: a library or CLI has nothing to restart. How to exercise one is the service's (or its archetype's)
// `validate:` text, so app-specific steps stay out of the generic templates.
const NO_SERVICE_RULE =
  "A library or CLI has no service to restart: build it, then exercise the built artifact exactly as its Validation text in `werkmeister-context.md` § How to validate says.";

// SW-720: sw-700 had host `node`, a compound line and `docker exec … node <script>` each denied before a probe ran.
const PROBE_RULE =
  "A one-off probe is a `node --test` file run through `.werkmeister/bin/with-temp-home --no-wait node --test <file>`, in the service's container when the host has no node_modules, as `werkmeister-context.md` § How to validate says; never host `node <script>`, a compound shell line or `docker exec … node <script>`. A probe that writes under `~/.werkmeister` or runs the CLI starts with a load-time guard, `if (process.env.WERKMEISTER_TEMP_HOME !== process.env.HOME) throw new Error(\"run me through with-temp-home\")`, never a `test()` check: node:test runs the other tests after a failed one (SW-1049). Put the guard first and load everything else after it with `await import()`, the repo's test helpers above all: static imports run before the module body, so a helper that re-points HOME when it loads trips the guard (SW-1339). That guard is for a one-off probe run directly through `with-temp-home`, never for a test file in the repo: the repo's suite sets its own temp HOME (`werkmeister-context.md` § How to validate), and the runner may not pass `WERKMEISTER_TEMP_HOME` through, so the guard fails the file there (SW-1103).";

// SW-691: sw-681's replay filtered out the very lines that showed its bug, and recorded nothing.
const EXERCISE_WORKAROUND =
  "A filter, workaround or special case the exercise needs before the change passes is a finding: write it into `exercise.md` as a `FAIL` row until the code is fixed, or until the row says why it reflects real use rather than a defect.";

// SW-1535: reading every row here too would put each standard's text in the context twice.
const implementStep = ({ gated }: IcmVars) =>
  "Invoke the `w9r-ponytail` skill (see `_shared/standards.md`), then read the standards rows above" +
  (gated
    ? " whose Applies-when is any code edit. Do not read the other rows up front: the standards gate gives you each one in full at your first edit of a file it governs. If such an edit goes through and you have not been given its standard, read that row before you go on."
    : ".");

// SW-1021: sw-1008's person asked "I don't see the logs from the running tests"; the agent's own `tail -f` never returns.
// SW-1288: a `!` command's output enters the session, so `! tail -f` held the prompt and then dumped a 10–16 min gate log into it.
const BACKGROUND_LOG =
  "In the reply that starts a background test or gate job, give the person the log's absolute path, a bare `tail -f <absolute log path>` line to follow it in their own terminal, and `! tail -n 50 <absolute log path>` for a quick look in this session (a `!` command's output enters the session, and a follow holds the prompt until Ctrl-C); never run `tail -f` from your own Bash: it never returns.";

// SW-619: sw-597's decision rested on a ticket that merged to main between research and implement; only `issue start` fetched the base.
const baseCheck = (doc: string) =>
  `Before writing code, fetch the base and list \`git log --oneline HEAD..origin/<base> -- <the files \`${doc}\` changes>\` (\`<base>\` is \`main\` unless the workspace's PR base differs; name those files, never the whole tree), and run \`werkmeister issue view <KEY>\` for each ticket a decided question names. ` +
  "If the branch has no commits of its own and the tree is clean, rebase onto the base; with uncommitted changes, never stash (the stash stack is shared) — commit them first or leave the rebase to the person. When a new commit or a ticket change bears on a decided question, stop and ask the person before writing code.";

// SW-124: one wrapper, so no session or subagent hand-rolls (or forgets) its temp HOME.
// SW-316: a host run misses the container's env; the tests-only gate runs where pr open will.
// SW-547: sw-526's over-width test lines surfaced only at the lint chain, after 7 commits.
const HOST_TESTS =
  // SW-646: the command is the repo's `format:` (registry `repo:`), so no toolchain is named here.
  "If `../../.werkmeister/werkmeister-context.md` gives the repo a format command (`Format:` under its repo commands), first run it on the files you touched (never a folder), where the service's tests run (its container when its How-to-validate text says so), so formatting lands in the ticket's own commit. " +
  // SW-1238: sw-1185 ran the ~10-16 min test row by hand, then the gate ran it again.
  "Before `werkmeister pr gate --tests`, run the tests the change reaches (the service's fast route in `werkmeister-context.md` § How to validate, when it names one) and the repo's `Lint:` command (under its repo commands), each through `.werkmeister/bin/with-temp-home`, which gives it a fresh temporary HOME — never hand-roll `HOME=…`. Don't run the full test row by hand: the gate runs it once. When the repo has no `Lint:` line, or the service no narrower route, run the test command exactly as `../../.werkmeister/werkmeister-context.md` states it. " +
  "That run is on the host, without the container's env (`HOST`, `WERKMEISTER_SLOT`, `NODE_ENV`, `<SVC>_URL`, …), and the PR gate runs the same commands in the workspace container. " +
  // SW-506: werkmeister's host checkout has no node_modules; the recipe is its services.yaml text (SW-190), not this generic step.
  // SW-1430: the idle reaper stops the container while a run waits on a human check.
  "When a service's How-to-validate text in `werkmeister-context.md` says to run in its container (`docker exec`), follow that text instead: before the first container test, check `docker ps` and start the service's container with `werkmeister feature up --service <name>` if it is not running; starting this workspace's own container is expected for it and allowed. " +
  // SW-846: sw-829 ran only a one-file fast route in the container; the gate's lint row then failed on formatting.
  "Never leave out the `Lint:` command, and fix what it fails: a fast route that runs one test file skips the lint chain, and the gate's lint row then fails on it. ";
const TEST_TAIL =
  "A subagent you brief to run tests or the CLI gets that wrapped command verbatim in its brief. " +
  // SW-125: a host-skipped test still asserted removed behaviour; only the gate's container run found it.
  "A skipped test is not a pass: name each one with its skip reason, and run it where it can run (the workspace container) or say where it will (the gate, CI). " +
  // SW-334: `cmd1 && cmd2 > log` redirects only cmd2; the group sends the whole chain to the log.
  // SW-526: a background job's notice carries the exit code; a trailing echo would make it always read 0.
  'Redirect output to a file as one group, so every command in an `&&` chain lands there. For a background job (`run_in_background`) write background: `{ <test command>; } > <log> 2>&1` and read the exit code from the job\'s completion notice; for a foreground call write foreground: `{ <test command>; } > <log> 2>&1; echo "exit $?"`. ' +
  // SW-764: a stalled background job sends no notice, so waiting on one never ends by itself.
  "For a background test or gate job you wait on, check its log's last-write time: after 10 minutes with no write, stop it and rerun it once, then tell the person if it stalls again; stop a `--detach` gate with the `kill <pid>` its log prints. " +
  BACKGROUND_LOG;
// SW-1021: per-row gate logs reached the record only at `pr open` (sw-1008); SW-1244: stage record files by name.
const GATE_LOGS =
  " Each record commit after a gate run stages the gate's logs by name, `git -C <absolute workspace path> add '.werkmeister/logs/gate-*.log'` (`gate-run.log` and the per-row `gate-<repo>-<row>.log` the gate writes beside it), never `git commit -a`.";
// SW-1395: sw-1365 lost two gate runs to a stale man page and an older test whose mock lacked a new import.
// SW-1650: sw-1444 (a feature run) reworded a gate row; the one test quoting the old words failed the full gate.
const TEST_REACH =
  "After editing a command's help text or docs, regenerate what the repo builds from them (man pages, a CLI reference) with its own docs command and run its docs check, where its tests run. Before `pr gate --tests`, when the change rewords text a program prints or a value it exports, first search the tests for the old text and for readers of that value (`git grep -nF '<old text>'`) and update or run what matches; also run every test file that mocks or covers the touched command or module (`git grep -l <module or command>` in the tests), not only the new test file: an older test's mock can lack a new import. ";
// SW-1601: the full gate ran here, before the review; each review fix then wasted a 12-16 min run.
const FIX_TEST_STEP =
  HOST_TESTS +
  TEST_REACH +
  "Record its exit code. The full gate (`werkmeister pr gate --tests`) runs once, in the exercise stage after the review, not here. " +
  `${DEPENDENT_TESTS} ` +
  TEST_TAIL;
const HOST_TEST_STEP = `${HOST_TESTS}${TEST_REACH}Record its exit code. ${TEST_TAIL}`;
// SW-1659: sw-1516 noticed the missing assertion only in the PR file, after the full gate, which then ran again.
const mappedPartsCheck = (doc: string) =>
  `Once all the changes are in, before the review and the gate, go through each part that \`${doc}\` maps to a test: open that test, find the assertion that proves it, and add a missing one now.`;
// SW-825: sw-798's check after the gate hit "container … is not running". SW-1046: a passing gate keeps its starts.
const GATE_CONTAINERS =
  "a failing `werkmeister pr gate --tests` stops the containers it started (a passing one leaves them running for `pr open`), and the idle reaper stops containers left idle past `idle_stop_minutes`: before testing anything after the gate, check `docker ps` and start the service's container with `werkmeister feature up --service <name>` if it is not running.";
// SW-1203: sw-1099's idle containers held 5 of 8 budgeted CPUs for 6.5 h, mostly during reviews.
const IDLE_STOP =
  "Before the review below, and before a browser check that doesn't use the test containers, run `werkmeister feature stop`: nothing tests meanwhile, and idle containers hold CPUs that other workspaces wait for. The gate starts the containers it needs itself; before any other test, start the container again as the gate step says.";
// SW-430: the gate runs once, on reviewed code; a Must fix found after it forced a rerun (SW-344).
// SW-1203: sw-1099 started six gates in implement; one ran beside a review whose fix then changed the code.
const GATE_STEP =
  "Run `werkmeister pr gate --tests` once, after the last review round has no open finding the person wants fixed (from the workspace, as a background job with its log, as rule 3 of `_shared/pr-rules.md` shows), and never while a review runs: a fix the review then finds wastes the run. Before it, fetch the base and rebase a branch that is behind it and not pushed yet (commit any uncommitted changes first, then `git -C <worktree> rebase --no-update-refs origin/<base>`), then rerun the host test step: `pr open` would rebase it and run the whole gate again. Fix what it fails; record its exit code. A fix here reruns the host test step first. " +
  `Then: ${GATE_CONTAINERS}${GATE_LOGS}`;

// SW-1695: sw-1557's review fix added a site check nobody reviewed; it refused a create it should allow.
const LOGIC_FIX =
  "a review fix changes a refusal, a permission check or other branching logic (wording, tests and one-line fixes are exempt)";
// SW-534: sw-385's exercise on the real harness fixed ~40 lines after the review; they shipped unreviewed.
// SW-678: a docs fix rerun with one service's tests skipped docs-site's, and the first `pr open` failed on it.
const REVIEW_DELTA = `When ${LOGIC_FIX}, before the gate below, and again if the exercise below changes code, rerun the review on that delta: a fresh subagent with the same brief, over every change made since the code the last review read, that round's own fixes included. Fix its **Must fix** findings, rerun \`werkmeister pr gate --tests\` (not one service's test command: the gate retests every service the diff touches) if it has already run, and record the result in \`output/review.md\` as a new round, and update the table's row for that worktree: the gate reads only the table.`;

// SW-351: one of five parallel Edits reported success but never reached the file; tests did not cover it.
const diffCheck = (doc: string) =>
  `Before running tests, read \`git diff\` in each repo you touched and tick off each edit \`${doc}\` settled against it: an edit reported as applied can be missing.`;

// SW-562: sw-499's two MANUAL rows (a real VS Code window) were approved unrun and shipped as MANUAL, never recorded.
// SW-613: sw-594's browser row listed pages only ("what am I looking for?"); sw-601 saw another workspace's copy with no cookie set.
// SW-1066: the review briefs code worktrees only, and the host script is written after it; review the script itself.
const HOST_SCRIPT_REVIEW =
  // SW-1647: sw-1502's script was tried only where node_modules is; on the host it saved bad screenshots and exited 0.
  // The review stays first: the container can mount the Docker socket and the real home, and a temp HOME blocks neither.
  " Before giving the person a host script, start a fresh subagent with the review step's brief over that script file (its path in place of the worktree's commits), asking it also to list every absolute path, Docker call and host process the script reaches, and fix its **Must fix** findings. Only then try it under the host's conditions: in the container, with a temporary `HOME` (through `.werkmeister/bin/with-temp-home` when the container mounts the workspace folder), from a copy of the files it needs with no `node_modules` (outside the worktree, where none is found in a parent folder either). Read what it wrote, not only its exit code; when the trial leads to a fix, review that fix before you try the script again. Name each step that can't run there (a browser, a login) in the hand-off, and record both results in `review.md`: a script the person runs on the host is reviewed code first.";
// SW-1438: sw-1429's browser check opened `localhost:<port>`, which skips Caddy, routing and TLS; the routed host is the standard.
const manualStep = ({ permissionProbe }: IcmVars) =>
  "Before asking for approval, list the exercise rows only a person can run (a real VS Code window, a device, a browser). " +
  // SW-1585: sw-1556's person ran exercise.sh after review round 1; rounds 2 and 3 changed the code, so they ran it again.
  "Ask for them once, after the last review round's fixes are in and the agent-run rows pass; ask earlier only when the result decides the design, and say so in the question. A **Should fix** that only such a row can settle stays `pending exercise` until then. When a fix follows an answer, ask again only for the rows it reaches. " +
  "Ask the person for each one's result, one question per row (pass / fail / not run). Each question states the URL to open, how to reach this workspace's copy and the visible before → after that means PASS; a question that only lists pages to open is not asked. The URL is the routed host, `https://<service>.<local domain>/` (name https: Caddy answers http with a redirect to it), with this workspace's `X-Feature=<feature>` cookie (the `feature:` in `workspace.yml`, not the folder name), set by the werkmeister `open-feature` tool called with an explicit `url:` or by the `/__werkmeister` selector on that host; without the cookie the host serves another workspace's copy. Use the container's published port, `localhost:<port>` from `werkmeister-context.md`, only as a deviation recorded in `exercise.md` with its reason. Write the answer into `exercise.md`: PASS or FAIL in the table, and for a row not run a `MANUAL: not run (person's reason)` line under it (the table's result cell stays PASS or FAIL). An approval that skips this keeps those rows MANUAL, and the PR file says why. " +
  (permissionProbe ? HOST_SCRIPT_RULE : HOST_SCRIPT_RULE_NO_PROBE) +
  HOST_SCRIPT_REVIEW;

const SKIPPED = "every skipped test by name with its skip reason and where it ran instead";
// SW-126: the stages already ran each service's tests in its container before propose (SW-316, SW-430, SW-506); record them per service.
const PER_SERVICE =
  "the `pr gate --tests` result for each service it tested (one line per service row)";

// SW-438: a grouped PR commits per ticket as it goes; the uncommitted-diff contracts contradicted it (sw-323).
const keys = (group: string[]) => group.map((k) => `\`${k}\``).join(", ");
// SW-1059: auto mode denies `git -c sequence.editor=…` and refuses `GIT_SEQUENCE_EDITOR=…`, so the fold is a pre-approved command.
// SW-1426: sw-1419's help-text fixup changed generated files, and `pr autosquash` refused it (SW-1346).
const FOLD =
  "`git commit --fixup <sha>`, then `werkmeister pr autosquash` (it rebases onto the merge-base with the base, so nothing moves onto an untested base; on a pushed branch, then `werkmeister pr push`); when the fixup changes a file `.gitattributes` marks `linguist-generated` (a man page, `docs/cli-reference.md`, a snapshot) and a service of the repo has a registry `regenerate:`, run `werkmeister pr rebase --autosquash <repo>` instead: it asks first, folds the same way and regenerates at each commit, where `pr autosquash` refuses";
const AUTOSQUASH_GRANTS = ["pr autosquash:*"];
// SW-669: the gate's base row fails a branch behind its base; a rebase after the first push needs a force-push the agent can't run.
const REBASE =
  " Then, in each worktree, `git fetch origin <base>`; if `git rev-list --count HEAD..origin/<base>` is not 0, `git rebase origin/<base>` (keeping one commit per ticket) and rerun the tests before the PR file.";
// SW-1355: an unformatted fixup's lines were reformatted by a later ticket's fixup, so revert-alone failed.
const FORMAT_FIXUP =
  " For each fixup, run the repo's `Format:` command on that fixup's own files before you commit it, so the formatting lands in the commit that owns those lines and never in a later ticket's.";
// SW-1297: a verify-only member shipped as an empty commit, which Rebase and merge dropped.
const VERIFIED_NO_CHANGE =
  " A member verified with no code change ships no commit (Rebase and merge drops an empty one): the PR body lists it on a `verified, no change:` line with its evidence, and the gate's group row accepts it there.";
const groupStep = (v: IcmVars) =>
  v.group.length
    ? [
        `This workspace is a grouped PR (\`group\` in \`workspace.yml\`): one commit per ticket, for the workspace's issue and each member, ${keys(v.group)}, so each can be reverted alone. ` +
          "Take the tickets one at a time: make that ticket's changes and tests, run the diff check below on them, then commit on the worktree's branch with a message that starts with its key (`<KEY> <summary>`) before starting the next. " +
          "Each commit builds and passes the host tests on its own. " +
          // SW-1139: sw-1116 appended three tickets' tests to one file, so two commits would not revert alone.
          "Put each ticket's new tests in a test file of its own, not one another ticket's tests also go in, and keep one ticket's edits off lines next to another ticket's where you can: `werkmeister pr gate --tests` reverts each commit alone in a throwaway worktree and fails naming the one that conflicts. " +
          // SW-904: sw-856 split nine tickets' mixed diff by hunk afterwards; `git apply --cached -U0` misplaced code.
          `Commit each ticket as soon as its change, test and release entry pass, before starting the next; a later fix to an earlier ticket goes in as ${FOLD}.${FORMAT_FIXUP} ` +
          // SW-1337: sw-411 found 6 commits that would not revert alone only after the full test run.
          "After each ticket's commit, run `werkmeister pr gate --revert-only` alone, as its own Bash call, and fix a commit that does not revert alone before starting the next ticket. " +
          "Never split a mixed diff afterwards by hunk (`git apply --cached` with small context or `--unidiff-zero`, `git add -p`); if a split can't be avoided, stage whole-file versions per commit, then build each commit alone: the gate's revert row only looks for conflicts. " +
          // SW-503: a changeset folded into the lead's commit survives a revert of the member that earned it (sw-481).
          "A ticket that changes a released package carries its release entry in its own commit. " +
          // SW-466: SW-462's brief said to regenerate the snapshot once for the PR, so three commits failed it alone.
          "When a ticket's change alters a generated snapshot (e.g. `strategy-jit.snapshot.json`), regenerate it in that ticket's commit, so the commit passes the snapshot test alone; a brief that says to regenerate once for the whole PR does not override this. " +
          // SW-497: a scripted reorder to match the spec dropped a commit (sw-406); rebase-and-merge keeps any order.
          "Commit order across tickets is free; a ticket whose change depends on another's evidence (a measurement) can come last. Never reorder commits to match the spec.",
      ]
    : [];

// SW-388: in sw-386 a must-fix passed the tests, the exercise and the gate; only a separate review caught it.
// SW-505: sw-469 wrote review.md as prose and lost a gate pass; the gate reads the `result` column of every table.
const REVIEW_FORMAT =
  "a `| criterion | result | evidence |` table whose result cell is exactly `PASS` or `FAIL` — nothing else in the cell — with the proof in the evidence column";

const FALSE_WORDING =
  "shows the change's own docs, comments, help text or release entry state something false";

// SW-1776: a dependency being down, overlapping calls and a test that could not fail reached the PR's reviewers.
const FAILURE_STATES =
  'Also add: "for each changed path, say what the person sees when something it depends on is down, and whether that worked before the change; what happens when two calls overlap, and whether a request is lost; and which state files it writes. Also, for each new test, say whether it fails when the code it covers is taken out". ' +
  "After a second finding of the same kind, the next round's brief asks the reviewer to cover the whole kind, not only the reported case. ";

const reviewStep = (rerun: string, { group, questionTool }: IcmVars) =>
  "Review the diff: for each code worktree you touched, start a fresh subagent and brief it with only the worktree path and " +
  `"run the \`w9r-ponytail-review\` skill over this worktree's ${
    group.length
      ? "commits in `origin/main...HEAD` (the PR's base in place of `main` when it differs), plus any uncommitted changes and untracked files"
      : "uncommitted changes, untracked files included"
  }" — not how you built it, so the review is not anchored on your reasoning. ` +
  // SW-764: sw-753's background review wrote its transcript once and never reported; the session waited 3.5 h.
  "Run that subagent in the foreground when nothing else is pending. When it runs in the background, check its transcript's last-write time; after 10 minutes with no write, stop it and relaunch it once, and tell the person if the relaunch stalls too. " +
  // SW-1416: sw-1402's reviewer got "Unknown skill" and improvised; a workspace initialised before the skill was vendored still lacks it.
  `Add to the brief: "if that skill is not available to you (an 'Unknown skill' reply), review the same changes by hand instead: read ${
    group.length ? "`git diff origin/main...HEAD`, `git diff HEAD`" : "`git diff HEAD`"
  } and each untracked file, group your findings as **Must fix**, **Should fix** and **Nice to have**, and say at the top of your report which route you took". ` +
  "`review.md` names the route the review took: the skill, or the hand review. " +
  // SW-431: a diff-scoped review missed two trust-boundary holes in a newly pre-approved wrapper (sw-292).
  // SW-1743: three rounds missed that a copied file could be the agent's own settings and a task text an option (sw-1682).
  `If the change adds or widens an allow rule or another pre-approved command, or passes files or text from another repo, a workspace or a config file to a program or agent on the host, add to the brief each of these that applies: "this change pre-approves a command: list every file, env var, network address or process it can reach from its arguments, and treat each that leaves the workspace or its temp HOME as Must fix. ${FILE_WRITE_REACH}"; "this change hands outside files or text to a program or agent on the host: list each value and what it can control there (a file the program loads by itself, such as settings, hooks or instructions; the start of an argument; a path; an environment variable), and treat each one that is not refused as Must fix". ` +
  // SW-1688: sw-1641 reviewed deltas for nine rounds; round 10's comparison found 304 commands the changed guard newly let through.
  'If the change alters a check that refuses things (a guard, a hook, a permission rule), add to the first round\'s brief: "compare the built check with the base build over many commands, and list what the base refuses and the branch allows". ' +
  // SW-479: an exercise script that could restart the host daemon was rated Should fix and left open (sw-439).
  'Always add: "any finding where the change can restart or write the host daemon, the real `~/.werkmeister` or another workspace, whether through an allow rule, a script or a test, is Must fix". ' +
  // SW-1188: sw-1158's reviewer read the real ~/.werkmeister metrics to size a finding; the brief only forbade writes.
  'Also add: "never read, list or write the real `~/.werkmeister`, the host daemon or another workspace; anything you need from them, ask for or reproduce under a temp HOME". ' +
  // SW-1686: the skill already asks for missing tests; two reviews skipped it and nothing in the report showed that.
  "Also add: \"list each new branch of logic in the diff with the test that fails when it breaks, or 'none'; a 'none' is a **Should fix**\". " +
  FAILURE_STATES +
  // SW-1575: this came after the rerun, so sw-1563's and sw-1501's gate runs failed on a review.md with no table yet.
  `Once the last round's fixes land, and before the gate run that follows the last round, append to \`output/review.md\` ${REVIEW_FORMAT}, with one row per worktree (\`PASS\` means no Must fix left open): the final round only, never one table per round, and no pipe-delimited PASS or FAIL cell outside it. ` +
  // SW-1564: sw-1536 ran each review fix's test after `feature up`, which had rebuilt dist/ with the fix; none was seen to fail.
  "A container start can rebuild the packages (`dist/`) from the working tree, a review fix included. So run a review fix's new test before the fix, in the already-running container, and see it fail; when the container is down, write the test before starting the container and the fix after that failing run. " +
  "Fix or leave each finding as the list at the end of this step says for its group, " +
  `${group.length ? `fold each fix into the commit of the ticket it belongs to (${FOLD}), ` : ""}then ${rerun}. ` +
  // SW-1311: sw-627's review proposed `|| reason(skips[svc])` in a gate refusal loop; it would have let a branch-rewritten `test:` run.
  "Before applying a review fix that adds an exception to a refusal, deny rule or permission check (a new `continue`, an early `return`, a skipped case), write a test that tries to use the exception as a bypass, and apply the fix only if that test shows the guarded action still does not run. Keep that test in the ticket's commit; when the action does run, narrow the exception until the test passes, or leave the finding open with the test's output. " +
  `${generatedFileCheck(questionTool)} ` +
  // SW-1498: sw-1222's session stopped after a round's fixes, before review.md existed; the next session reran the review and the gate.
  "Record each round in `output/review.md` as soon as that round's fixes land, before any gate or test run: append a `## Round N` section (a list, not a table) with, per worktree, the findings as the review grouped them, each marked `fixed` or `left: <why>`. Create the file with `status: proposed` as its first line on round 1; keep it `proposed` until the stage ends. " +
  "A session that finds a `review.md` with earlier rounds builds on them: it reviews only what changed since the last recorded round, and never discards or rewrites a recorded round. " +
  `${STOP_PATCHING} ` +
  "The PR gate refuses to open a PR while `review.md` is missing or has a row that is not `PASS`; a file of prose alone fails with `has no PASS row`. " +
  // SW-1662: mid-paragraph, "Leave Nice to have findings as they are" was missed by three runs, and one of their fixes was a bug.
  "What to do with each group of findings:" +
  "\n   - **Must fix**: fix every one in place." +
  // SW-449: a left Should fix shipped a false "every key is checked" in a changeset (sw-412).
  `\n   - **Should fix**: fix one that ${FALSE_WORDING} (fix the code, or reword that text so it is true). Before leaving another **Should fix**, check it in the exercise when the exercise reaches the behaviour it describes (a browser check, a CLI run), and fix it when the exercise confirms it (when the exercise step comes after this review, mark it \`pending exercise\` and settle it there, updating its \`review.md\` row; a fix there takes the delta review); leave it only when the exercise doesn't reach it or doesn't confirm it, and say which in \`review.md\` (SW-1093). A finding that something which worked before the change now fails, with an older installed CLI included, is at least a **Should fix** and counts as a correctness defect. ` +
  // SW-1146: sw-190's Should fix #1 was a correctness bug the change introduced; the contract would have shipped it.
  `A **Should fix** that is a correctness or security defect in this change's own code is never left without asking: before \`review.md\`'s status flips, ask the person about each one (fix now / file a ticket / leave), ${questionTool ? `through \`${questionTool}\`` : "as one numbered block at the end of your reply"}, and record the answer beside the finding. Style and simplification findings stay as they are.` +
  `\n   - **Nice to have**: leave it as it is, however small the fix. The one exception is a finding that ${FALSE_WORDING}: reword that text so it is true, and change no code for it. This group never holds a finding with a concrete case where code this change adds does or prints the wrong thing, whatever the review called it: fix that as a **Should fix**, with a test that fails first.`;
const CHEAP_RERUN =
  "rerun only the test files the fix reaches and the cheap rows (the repo's lint chain, a service's test row that runs in about a minute or less), not the full gate, which runs once below";
const implementReview = (v: IcmVars) => reviewStep(CHEAP_RERUN, v);

// SW-1301: sw-1258 listed the one file `--then-write` wrote, not that `pr status` and `workspace close` act on a PR file's front matter.
const FILE_WRITE_REACH =
  "For a value that writes or edits a file, also list which later commands read that file and what its content can steer them to (paths, branches, statuses, commands), and treat each as reachable.";

// SW-687: sw-634 decided a blocklist for a pre-approved wrapper's input; one key it let through sent auth to any host.
const PREAPPROVED_INPUT =
  "When the change adds or widens an input to a pre-approved command (an allow rule, or a wrapper an allow rule covers), the decision defaults to an allowlist of accepted values and lists what each accepted value can reach: files, env vars, network addresses, processes. A blocklist needs a stated reason. " +
  FILE_WRITE_REACH;

// SW-1208: sw-1156 carried auto mode into headless turns with no deny list; only the 03 review caught it.
const UNATTENDED_PATH =
  " Does the widened path run with no person present (headless, unattended, a relay or callback)? If so, it gets the unattended deny floor (the deny list an autonomous run gets) unless the design says why not.";

// SW-1307: sw-1283's core-ops socket took every op with no token; only the 03 review asked who could connect.
const LOCAL_ENDPOINT =
  " When the change opens a socket, port, pipe or other local endpoint, the decision lists who can reach it (the file mode or bind address, and whether a shared tmp, a container or another user can), the calls it serves, as an allowlist, and how a caller authenticates, or why it doesn't need to.";

// SW-1356: sw-1272 pre-approved `pr rebase` in stage 01; only the 03 review listed that it runs branch code with the docker socket and real home.
const BRANCH_CODE_GRANT =
  " A new or changed command proposed for an allow rule lists its reach in the form the review step's brief uses: its arguments, the files and env vars it reads, the files it writes, the processes it starts, and the later commands that read what it writes. A command that runs the branch's own code (a build, a test, a script from the worktree), or reaches the docker socket or the real `~/.werkmeister`, is not pre-approved: it asks each time.";

// SW-853: sw-843 probed only the rule it changed; the kept `feature up <own-feature> --service:*` still let `-w <other workspace>` through.
const KEPT_RULE_PROBES =
  "Every rule the fix keeps on the same command gets the same trailing-argument probes as the changed one (another feature or workspace name, `-w`/`--workspace <path>`, extra positional args), and the failing test covers them.";

// SW-901: sw-855's gate passed with 11 Must-fix escapes in allowed commands' own options (`--upl=`, `-lO<cmd>`, `--output`).
const OPTION_REACH =
  "For any change to an allow or deny rule, list each pre-approved command's options that read, write or run anything outside the workspace, in every form the tool accepts (unique-prefix long options, bundled short flags, `--opt=value`). Give each a deny, an exact rule, or a recorded reason it stays open, and check each listed escape as a must-deny case under the real permission matcher (the How-to-validate text in `werkmeister-context.md` names the recipe), not only a model of it.";

// SW-533: the harness-adapter research rule lives in werkmeister-core's validate text, which the research contract never pointed to.
const SERVICE_RESEARCH_RULES =
  "Read the Validation text of each service the change touches in `../../.werkmeister/werkmeister-context.md` § How to validate: a research-stage rule there (for example for a harness-adapter change) applies before any decision reads `decided`.";

// SW-516: sw-484's version-and-command rule for external-tool facts had no check; a run that skipped it passed every gate.
const TOOL_FACT_CHECK =
  "Before the check below flips anything, read `decisions.md` once more: every fact about an external tool's behaviour names the tool's version and, beside it, the command that confirmed it, or is marked `unverified`. A fact with neither fails this check: fix it first.";

// SW-875: sw-578 edited before `feature up`, whose rebuild baked the fix into the dist its fail-first runs used.
// SW-983: the stash stack is shared by every worktree on the machine; a bare pop takes another session's changes.
// SW-990: building first held a 5-CPU container through all the editing; a wave queued at once on entering stage 03.
const BASE_BUILD_RED =
  "A container start can rebuild from the working tree (`werkmeister feature up` reruns the install and build), so see each new test fail against a build of the unfixed code. Write the change and its tests with no container, and start it at the first fail-first run, not at the start of the stage: park the change in a temporary WIP commit (never the shared stash), check out the unfixed source (`git checkout HEAD~ -- <source files>`; `rm` a source file the change adds; the tests stay), run `werkmeister feature up --service <name>` and the new tests, then restore the change (`git checkout HEAD -- <source files>`, then `git reset --soft HEAD~`; `rm` again a file the change deletes) and build and test. Run `werkmeister feature stop` when a long stretch of editing follows. Record which build each fail-first run used.";

// SW-905: sw-856 showed tests red by editing dist/; an incremental tsc didn't re-emit and the edit leaked into the CLI bundle.
// SW-1430: this is 02_fix's first container test, so the container check goes here.
const RED_BY_SOURCE =
  "To show a test red, revert the fix in source without losing it (save it with `git diff -- <files> > <scratch>/fix.patch`, or `git show <its commit> -- <files> > <scratch>/fix.patch` when it is committed; revert with `git apply -R`, restore with `git apply`; never the shared stash), rebuild with a forced rebuild that reuses no cache (`--force`), run the test (where the service's tests run: when that is its container, before the first container test, check `docker ps` and start the service's container with `werkmeister feature up --service <name>` if it is not running), then restore the source and force-rebuild again. Never edit `dist/` or another build output by hand.";

// SW-914: sw-899's unformatted, untracked reproduce probe failed the fix stage's lint chain and the clean-worktree check.
// SW-1417: sw-1402's Format needed the container, which the run limits keep down until the gate.
const PROBE_FORMAT =
  " Run the repo's `Format:` command (`werkmeister-context.md`) on it. When that command runs in a container that is not up, don't start the container for it: the fix stage's format step runs it on the files you touched, the test included, once the container is up. Note the deferral in `repro.md`.";
const PROBE_HOME =
  "Before the lint chain, fold the reproduce stage's failing test into the ticket's committed test, or move it to `stages/01_reproduce/output/`: an untracked file in the worktree fails the lint chain and the gate's clean-worktree check.";

// SW-898: SW-795's commit made SW-887's flake fix without citing it; SW-887's own PR then conflicted and needed a force-push.
const CITE_OUT_OF_SCOPE =
  "Before fixing a problem outside this run's tickets, find or file its ticket and cite it, as `../../_shared/issues-report.md` § Bugs: new or existing? says.";

// SW-1330: sw-1268 inserted between two sentences a test pinned as one string; research grepped only the new text.
const INSERTION_NEIGHBOURS =
  "For every insertion point, also grep tests and fixtures for the existing sentence before it and the sentence after it, not only the changed text: a test can pin the two as one string.";

// SW-908: sw-903 and sw-890 grepped one package for the old wording and missed restatements in apps/ and docs.
// SW-1413: sw-1403 and sw-1488 took the list literally and missed the rule's copy in `.werkmeister/services.yaml`.
const WHOLE_REPO_GREP =
  " Find them, and any user-facing or generated text that restates the rule being changed (help, docs, man pages, snapshots, expected-text tests), with one `git grep` across the whole repo (`apps/`, `packages/`, tests, and the repo's own `.werkmeister/` fragment: `.werkmeister/services.yaml`, its `validate:` text included), not one package, and record the command. " +
  INSERTION_NEIGHBOURS;

// SW-1360: sw-1306 moved SCRIPT out of register.tsx; a core test read it there by path and failed only at the gate.
const MOVED_FILE_READERS =
  " When the change moves code to another file or renames a file, `git grep` the old path, and each moved name, across the whole repo, tests included, and list every file that reads it as a touch-point: a test can read a file by its path.";

// SW-1380: sw-1356 found three tests that read its change indirectly only at the gate.
// Generic per SW-143; a repo's own file names (werkmeister's spellings snapshot) live in its services.yaml.
const INDIRECT_READERS =
  " List the tests that read the change indirectly: for a new or changed CLI flag, the snapshot tests of parsed options; for a new export another package calls, each test there that mocks the whole module; for text added to a stage, the tests that pin which stages carry that text.";

// SW-966: sw-888 was scoped "macOS" and native Windows, with the same gap, surfaced mid-implement.
const PLATFORM_WALK =
  " When the change touches code behind a `process.platform` check or any other OS-specific branch, or the ticket names one platform, `inventory.md` lists every platform the repo supports (as its docs state them; macOS, Linux and WSL when they say nothing), plus native Windows wherever the code can run there, and what the code does on each. Each platform where the ticket's problem also exists gets its own question in `decisions.md`.";

// SW-885: sw-707 changed sandboxRoot() and listed only template callers; the daemon plist entry it also roots was missed.
const RESOLVER_CALLERS =
  " When the fix changes a shared root or path resolver (a function that picks the tool's root, home or infra folder), list every caller that writes or starts something outside the workspace (a daemon or launchd entry, a proxy config, shared infra, the tool's home folder) and settle how the change reaches each before the fix is decided.";

// SW-1414: sw-1403's fix dropped NODE_TEST_CONTEXT; the grep listed its readers, but nothing asked what they guard.
const DROPPED_ENV_READERS =
  "When the proposed fix unsets, drops or overrides an env var or flag, list every place that reads it (`git grep`) and what each one guards, and settle each before the fix is decided: the proposed fix says how the change reaches each guard.";

// SW-960: sw-891 gated on CLAUDECODE; the daemon behind the workspace-pr MCP tool and the pane ran the same gate without it.
const GATE_ROUTES =
  " For a change that gates or refuses a command, every route that runs it is a caller to check: the CLI, daemon or MCP tools, the pane, headless wakes, and other harnesses. When the change writes text that tells the agent to run a command or use a tool, check that it works on each harness that gets the text, and say in the text what the agent does where it doesn't." +
  // SW-1737: sw-1715 changed one hand-off line; three other generated lines still said the opposite.
  " When the change adds or edits an instruction for agents, search all generated text and hook messages for what the instruction is about, not for one sentence, and list each line that says the opposite and each case the new text matches or leaves out.";

// SW-931: sw-909's admit reservation file named one clear point; startService never cleared it.
// SW-1584: sw-1556's hold clock listed both but was shared by all items, so it carried over to a later one; three extra review rounds.
// SW-1607: sw-1577's approved feature spec wrote a tracker label that stayed on a ticket after it joined another group.
const STATE_CLEAR_POINTS =
  " When the change adds persisted state (a file, a record field, a marker, a label or field written to an outside system, such as a tracker), list each write and each clear point (every path that ends what the state stands for: success, failure, the other entry points to the same lifecycle) and give each clear point a test." +
  " Also say what the state is keyed to (the item, the holder, the session) and, before the decision or spec is proposed, walk it through four sequences: a second item while the first holder still runs, a second holder after the first has expired, an item that never clears, and an item that changes after the write (it joins a group, moves or is renamed). Write down what the state does in each, and give each sequence that applies a test.";

// SW-1050: sw-1024's reaper hold waited on a nudge a session might never take, holding capacity for a day.
// SW-1373: sw-1363's 10-minute lock bound was shorter than `start-<feature>`'s hold over a whole compose up.
const HOLD_BOUND =
  " When the fix keeps, holds or defers something until another party acts (a reaper keep, a queue hold, a wait), give the hold a time bound, name what happens when it expires, and test a case past the bound. List each caller that the bound applies to with its longest legitimate hold and the source line that shows it, and check the bound against the longest; a bound shorter than a real hold needs a refresh or a different bound.";

// SW-1160: sw-1140 listed `machine migrate` as a caller of the shared writer but not that it writes other workspaces' files.
const SHARED_WRITER_CALLERS =
  " When the fix changes a shared writer or adds persisted state, list each caller that writes another workspace's files or the machine's (a migrate or sweep across workspaces, a daemon, close-out), and settle how the change reaches each before the fix is decided; give each such caller a test that the new state is or isn't written there.";

// SW-821: sw-807 designed a stage-grant allow list in 02_fix without the reach check; review found 6 Must-fix routes.
// SW-1658: sw-1516 added `standards edit` and `standards pr` under a bare `standards` rule; its spec said "None added".
const PREAPPROVED_IN_STAGE = `When this stage adds an allow rule or another pre-approved command, or adds a command, subcommand or action: for each new command, subcommand or action, name the existing allow rule that already matches it, or say that none does, after checking \`AUTONOMOUS_RULES\` and the other pre-approved lists (in the werkmeister repo, \`harness/claude/hooks_gen.ts\` and the stage grants in \`strategies/icm_templates.ts\`; in another repo, the allow rules in its settings files). One that a rule matches is pre-approved, so the rest of this step applies to it; when it should ask, narrow the rule. ${PREAPPROVED_INPUT}${BRANCH_CODE_GRANT} Write that list into this stage's output and into the question that asks the person to approve it.`;

// SW-789: sw-751 named the build chain as the critical path from task start/end times; the row held all 3 CPUs for ~170 s, so only a CPU cut shortens it.
const CPU_PROFILE =
  "When the ticket is about gate, test or build speed, sample the container cgroup `cpu.stat` `usage_usec` every 5 s across a cold run and report the cores in use per phase before naming a critical path or any lever. " +
  "Task start and end times alone do not show whether a path matters. If the run holds all its CPUs, only a CPU cut shortens it, and the decision says so.";

// SW-796: sw-752 decided on one "−40% CPU-s" run under host load 4–7; a paired, alternating A/B under the load wait showed it 30% slower.
const TIMING_CLAIM =
  "A CPU or wall-time number that a decision or acceptance criterion rests on comes from paired, alternating A/B runs (A1 B1 A2 B2 A3 B3, at least 3 each) through `.werkmeister/bin/with-temp-home` with its load wait on, in a Linux container (on macOS the wrapper waits on the Docker VM's load, not the run's own container), never from a single run or `--no-wait`; record every run's numbers and the host load beside them.";

// SW-967: sw-888's person decided a 10 s cap; over 7 reads and a 90 s wait it passed the agent's 2 min Bash timeout.
const TIME_LIMIT_BOUNDS =
  "A recommended timeout, poll interval or wait cap is checked against every bound it races (the caller's own timeout, such as an agent's 2 min Bash default, a wrapper's wait, a retry count times the cap). Write the worst-case sum beside the recommendation in `decisions.md`; a sum past a bound means a different number.";

// SW-810: sw-800's spec promised a byte-for-byte skill copy; the docs checks failed it only at the gate.
const COPIED_MARKDOWN =
  "When the change adds or moves markdown into a repo (a copied skill, doc or reference), copy it into the worktree, run the repo's lint command on it (the `<lint> &&` head of its test command in `werkmeister-context.md`, in the service's container, where the repo's docs checks run) and record each failure in `inventory.md`; then remove the copy. `decisions.md` names the edits the text needs, or that the copy passed unchanged.";

// SW-1455: sw-1426's spec copied a cookie value from its ticket and restated a refusal's condition; the code said otherwise.
// SW-1634: sw-1517's spec gave readers a sample that threw when its optional `signal` was left out; only the other cases had run.
const LITERAL_VALUES_AT_SOURCE =
  "When the change adds or edits generated or user-facing text, cite beside that text in `spec.md` the code line (file and line) that defines each literal value it states (a cookie name, a flag, a path) and each condition it states. A value copied from the ticket is checked there too, not taken as given. Read each defining line in the source even when `inventory.md` summarises its file: the do-not-load rule above does not cover it. A value the change itself introduces has no line yet: name the file and symbol in `spec.md` that will define it, and cite that instead. A code sample in that text (a standard, a doc, help text) is run before the spec is approved, once with every optional value given and once with each left out; `spec.md` names the command and its result.";

// SW-106 decision 7 renamed a legacy alias that `git log -S` would have shown was meant to be removed.
const NAME_HISTORY_STEP =
  "For each decision that renames, keeps or removes a name, a fallback or an alias, record its definition site (file and line) and the commit that introduced it (`git log -S <name>`, in the repo that defines it). " +
  'When that commit marks it as a transition or legacy alias, list "remove" as an option beside rename and keep.';

// SW-478: a stage gate must be a status line, so /check-in can flip it with its note and the waiting session acts on the file.
const statusGate = (file: string, read: string) =>
  `${read} Then change \`status: proposed\` at the top of \`output/${file}\` to \`status: decided\`: that flip is the approval, and the next session starts without asking again. ${CHAT_APPROVAL}`;
const FIRST_LINE = ", its first line `status: proposed`";

// SW-709: sw-614's criterion was checked in the Linux container, where the decided macOS-only row never runs.
const CRITERION_REACH =
  "Before writing a recommended answer or proposed fix, name for each acceptance criterion in `BRIEF.md` how its stated verification runs on that design (which command, which platform or container). A criterion whose verification cannot reach the design is an open question, not a decided one.";

// SW-1783: a stage's uncommitted output was deleted and git could not restore it.
const COMMIT_OUTPUT = "commit this stage's `output/` on the record branch, each file by name";

// SW-1157: sw-404's and sw-783's question calls were interrupted as the session ended; the gate went unasked.
const ASK_EVERY_HIT =
  ` Before every stop for the person, ${COMMIT_OUTPUT}.` +
  ' Before ending the turn, `grep -l "status: proposed" stages/*/output/*.md` and ask every hit. If the question call errors or is interrupted, ask it again.';
// SW-1693: sw-1642 stood at 61% and 72% at its first two checks, ran on in one session and compacted mid-build.
const NEW_SESSION =
  " When another stage follows, also run `werkmeister workspace context` and read this session's `peak %` in its `## Sessions` table: past about 60%, commit the record and offer to start the next stage in a new session, which picks the run up from the stage files. When it shows no figure for this session (it reads only Claude Code transcripts), make the offer anyway.";
// SW-1708: sw-1644 stood at 55% before implement, got no offer and was compacted during the build.
const BUILD_SESSION =
  " The next stage is the build: offer to start it in a new session, however full this one is; that session picks the run up from the stage files.";
// SW-517: a check left as a sentence at the end of a long reply is easy to miss; the question tool makes it a prompt.
// `checkOnly`: an autonomous run asks for its PR file only and records every other decision (SW-1624).
export const askLine = (tool?: string, checkOnly = false, beforeBuild = false) =>
  (tool
    ? `${checkOnly ? `Ask this check through \`${tool}\`` : `${askAnything(tool)}, this check included (a step that names a later moment to ask keeps it)`}: at most 4 questions per call (more than 4: batches of 4, one call after another), each standing on its own (what was checked, 2–3 concrete options with the exact wording or behaviour, the recommended one first; "Other" takes edits). Write each answer into the output file as its status, noted \`${APPROVAL_NOTE.chat}\` (a PR file: \`${APPROVAL_NOTE.chatPr}\`). ${checkOnly ? "A check left as a sentence at the end of a reply is not asked." : NOT_ASKED}`
    : `Ask this check as one numbered block at the end of your reply: each question stands on its own, options lettered with the recommended one first, then "reply with the letters, or your edits". Write each answer into the output file as its status, noted \`${APPROVAL_NOTE.chat}\` (a PR file: \`${APPROVAL_NOTE.chatPr}\`).`) +
  (checkOnly ? "" : beforeBuild ? BUILD_SESSION : NEW_SESSION) +
  ASK_EVERY_HIT;

// SW-1145: a `!` command asked mid-reply read as Idle for two hours; the question tool makes it a Needs you prompt.
export const handoffLine = (tool?: string) =>
  // SW-1407: a `!` command given only inside the question can't be run from the dialog; "Done" came back and nothing had run.
  `A step only the person can take (a manual step, a \`!\` command for them to run, a browser or host check you can't run) is a hand-off: put each \`!\` or terminal command on its own line in your reply first, for copying, then follow the case that fits. Before asking the person to run something, ${COMMIT_OUTPUT}. A \`!\` command for this same session: say what it should print, then end the turn with no question, since an open question can take over the prompt the command is typed into (SW-1724); leave every open \`status:\` item as it is, and if a Stop hook asks for one, stop again. This wins over every line that says to ask before ending the turn, in this file or another. An optional \`!\` line you don't wait on, such as \`! tail -n 50 <log>\` for a quick look, is not a hand-off: ask as usual. When the person replies, check the result yourself before anything that depends on it. Any other hand-off (a command for another terminal or machine, a manual step, or a browser, device or host check with no \`!\` command): ask for its result ${tool ? `through \`${tool}\`` : "as one numbered block at the end of your reply"}; the question must repeat the exact, complete command, never shortened or replaced by a pointer to the reply (the dialog can cover it), and say where to run it (which machine, which terminal), but never carries it alone. When the command writes a log, ask only whether it finished, gave an error or was skipped, and never offer the hoped-for result as an option; read the result from the log yourself: a missing log means it did not run (SW-1566). In this second case a sentence in a reply, without the question, is not a hand-off.` +
  // SW-1371: sw-1325 asked a `!` check as the 4th question of a decision batch; it took two extra rounds.
  ` When a decision rests on a hand-off, do that hand-off first, alone: a same-session \`!\` command as above, with no question, any other ${tool ? `in its own \`${tool}\` call` : "in a reply of its own"} that gives the exact command or check. Ask the decisions that depend on it only after its result is in; the other decisions may stay in one batch.`;

export const SELF_CHECK =
  // SW-1673: it named BRIEF.md, which four stages must not load: their inputs carry the settled scope.
  "Review `output/` once against the files under Inputs and the live issue (`werkmeister issue view`). " +
  "Flip every `status: proposed` to `status: decided` yourself, and record each decision — and anything you " +
  "would have asked a person — under `## Recommendations for reviewer` in the PR body. " +
  // SW-801: the self-flip and the "question only a person can answer" stop point conflicted once a question was put to the person.
  "A question no option settles (none meets the acceptance criteria, or the issue says to ask the person) stays `status: proposed`: ask the person (a stop point) and wait. Never flip a question you have put to the person. " +
  "Then start the next stage without asking.";

/** SELF_CHECK's last sentence, and what the stage before the build says in its place (SW-1708). */
export const NEXT_STAGE = "Then start the next stage without asking.";
export const HANDOVER_STAGE = `Then ${COMMIT_OUTPUT}, and end your turn: ${HANDOVER_PHRASE}.`;

// Decision 11 (sandbox-133): "ship" means reaching a release, so the stage that // name-check: ignore
// ends at an approved PR file is "propose".
// The gate reads every `result` column and rejects any other cell text (SW-247, SW-286).
const exerciseFormat = (col: string) =>
  `a \`| check | result | ${col} |\` table whose result cell is exactly \`PASS\` or \`FAIL\` — nothing else in the cell — with the captured output in the ${col} column. The rule holds for every table in \`exercise.md\`; describe a superseded run in prose, not as a \`FAIL\` row. A run before the fix that records the bug goes under a heading that starts \`Baseline\` (e.g. \`## Baseline before the fix\`): the gate skips that section, down to the next heading of its level or higher, so the results table goes under its own heading (e.g. \`## After the fix\`), never under the Baseline heading`;

// SW-736: `changeset status --since` reads git history, so before the commit it failed on an entry just written (sw-699, sw-755).
const RELEASE_AFTER_COMMIT =
  "Run the repo's release check (the `Release check:` command in `werkmeister-context.md`) after the commit, not before: a check that compares the branch with its base in git history does not see an uncommitted release entry. " +
  `When it runs in a service's container: ${GATE_CONTAINERS}`;

const LINT =
  "the repo's lint command (the `<lint> &&` head of the test command in `werkmeister-context.md`, when it has one, which the PR gate's lint row runs) and fix what it fails, release entry included.";

// SW-793: sw-772 filed ten follow-ups with no epic; grouping them after the PR meant editing 12 tickets again.
const followUpGroup = (tool?: string) =>
  `Before filing 3 or more follow-up tickets, ask the person where they go${tool ? ` (through \`${tool}\`)` : ""}: an existing epic (by name), a new epic (with a proposed title), a label, or none. File each with that parent or label, and record the choice in this stage's output.`;

// SW-807: exact, this workspace's own issue only. The feature, gate and status commands keep asking:
// each can reach shared infra, another workspace or the real ~/.werkmeister from agent-editable input.
const START_GRANTS = ["issue start", "issue view"];

const propose: Stage = {
  name: "propose",
  // SW-717: rule 5's conflict fix pushes its own rebased branch; pr push refuses any other.
  // Granted for the whole run (stageGrants), so the build stages' FOLD runs too.
  // SW-1458: the woken session resolves review threads on its own PR only; pr thread refuses any other.
  // SW-1696: it puts that PR on hold too; pr hold refuses any other, and never merges or queues.
  grants: ["pr push:*", "pr thread:*", "pr hold:*", ...AUTOSQUASH_GRANTS],
  job: "acceptance walk and PR files",
  writes:
    "the code commits (one per repo, or one per ticket in a grouped PR), `output/pr-<worktree>.md` per repo",
  check: "approve each PR file; `werkmeister pr open` opens it",
  standards: "none",
  contract: (v) => ({
    // SW-771: the person approves the PR file in every mode; the auto-mode classifier blocks a self-approval.
    oneJob: `One job: prove each acceptance criterion, ${v.group.length ? "check the per-ticket commits in" : "commit in"} each code worktree, and write one PR file per repo touched. Approving is the person's act; opening is \`werkmeister pr open\`.`,
    inputs: [
      "Working (this run): `../../BRIEF.md` § Acceptance criteria",
      "Working (this run): `../*/output/` — every prior stage's artifacts",
      "Working (this run): `git status` and `git diff --stat` in each repo you touched",
      "Reference (every run): `../../_shared/pr-rules.md` — the PR file format and the gate",
    ],
    doNotLoad: "`_shared/standards.md` (no code is written here), source files, `.werkmeister/`.",
    process: [
      "Walk every acceptance criterion in `BRIEF.md`. For each, write a row whose result cell is exactly PASS or FAIL (MANUAL for a criterion only the reviewer can check, e.g. it needs a real PR or the desktop app, with why in the evidence; never PASS for a check nobody ran), with the file and line in a prior `output/` that proves it in a separate evidence column. A FAIL routes back to the owning stage — do not fix it here.",
      v.group.length
        ? // Lint before the fold, so a lint fix lands in a commit and the gate's clean row holds.
          `The commits are already made, one per ticket: keep them, never squash to one per repo. For a repo with \`ship: tag\` and a \`release_check\` in the registry, write the release entry it needs (the \`Release check:\` line in \`werkmeister-context.md\` names its command). Run ${LINT} Then fold everything uncommitted into its ticket's commit (${FOLD}), each ticket's release entry into that ticket's own commit, and check that \`git log --oneline origin/main..HEAD\` in each worktree shows one commit per ticket (the workspace's issue and ${keys(v.group)}), each message starting with its key.${FORMAT_FIXUP} ${RELEASE_AFTER_COMMIT}${REBASE}`
        : "In each code worktree you touched (`git -C <worktree path>`), commit on its branch with a message that names the change, not the stage. For a repo with `ship: tag` and a `release_check` in the registry, add the release entry it needs (the `Release check:` line in `werkmeister-context.md` names its command) in the same commit. " +
          // SW-399: a changeset written after the last lint run failed the gate only at `pr open`.
          `Before committing, run ${LINT} ${RELEASE_AFTER_COMMIT}${REBASE}`,
      // SW-535: sw-385 promised a follow-up in decisions.md; nothing said to file it, so the first `pr open` stopped at the gate.
      "Before the PR file: for each follow-up a decided question in `decisions.md` promises, file it through `../../_shared/issues-report.md` and write its issue key beside that decision. The gate's follow-ups check stays as the backstop. " +
        followUpGroup(v.questionTool),
      "Write `output/pr-<worktree>.md` per repo touched, in the format of `_shared/pr-rules.md`, at `status: draft`, with `repo:` taken from `git -C <worktree path> remote get-url origin` (as `owner/repo`; the gate rejects any other value). Title: `<type>(<scope>): <ISSUE-ID> <summary>`. Body: summary, the test and exercise results from prior outputs (every table with a `result` column — the gate reads them all — has a result cell of exactly `PASS` and the output in its own column: a FAIL cell anywhere in the PR file stops the PR, so describe a pre-fix reproduction in prose, not as a FAIL row), the acceptance table from step 1, and `Fixes <issue>` when the tracker is GitHub." +
        (v.group.length
          ? ` Start the body with \`Rebase and merge, not squash: one commit per ticket, each revertable alone.\` and list each member under the summary.${VERIFIED_NO_CHANGE}`
          : ""),
      // SW-1011: `pr push` refuses before a PR is open; `pr open` pushes the record.
      "Commit this folder's branch — the record. Don't push it yourself: `werkmeister pr open` pushes it (`werkmeister pr push` is only rule 5's conflict push). Never open a PR for it.",
    ],
    outputs: [
      v.group.length
        ? "The per-ticket commits, kept, on each worktree's branch"
        : "One commit per code repo touched, on that worktree's branch",
      "`output/pr-<worktree>.md` per repo",
    ],
    humanCheck: `Read each \`pr-*.md\`. Set \`status: approved\` on each one to open — that flip is the approval. Ask it in the same turn you write the file, even while \`werkmeister pr gate --tests\` still runs, and say so in the question (\`pr open\` runs the gate again anyway); never end the turn on a draft PR file with nothing asked. Then \`werkmeister pr open\`, run detached as \`_shared/pr-rules.md\` rule 3 shows, runs the gate and opens it. Merging is yours. After the release, \`werkmeister pr status\`, then ${v.group.length ? `check each member reads Done — \`werkmeister issue view <KEY>\` for ${keys(v.group)}; \`pr status\` moves them with the workspace's issue, so move one by hand only if it didn't — then ` : ""}the post-mortem (\`postmortem\` skill), then ask the person before \`werkmeister workspace close\`. Code written after a PR merged (e.g. found at release) is a follow-up: \`werkmeister pr new <worktree> --slug <slug>\`. ${CHAT_APPROVAL}`,
    selfCheck:
      `Review each \`pr-*.md\` once against \`../../BRIEF.md\` and the live issue. Add \`## Recommendations for reviewer\` to its body — every decision and question collected on the way — then ask the person to approve each PR file. ${askLine(v.questionTool, true)} On their yes, run \`werkmeister pr open\` detached, as \`_shared/pr-rules.md\` rule 3 shows. Stop at the PR URL. Merging is the person's.` +
      (v.group.length
        ? ` When the PR ships, check each member reads Done (\`werkmeister issue view <KEY>\` for ${keys(v.group)}) before the post-mortem; \`pr status\` moves them with the workspace's issue, so move one by hand only if it didn't.`
        : ""),
  }),
};

// SW-653: a spec planned "commit each batch"; 02_spec cannot see that commits belong to a later stage.
const noCommitPlan = (group: string[]) =>
  group.length
    ? " The implement stage makes those commits; plan the work and its checks, not finer commits."
    : " Code changes stay uncommitted until the propose stage, so plan the work and its checks, not commits.";

// SW-1337: sw-411's 44-file rename sat in a 14-ticket group; 6 of 21 commits failed the revert row after the full test run.
const WIDE_RENAME =
  " This is a grouped PR: when a ticket renames or moves code across 10 or more files, say so in `decisions.md` and plan its commit last, or propose taking it out of the group.";

// SW-1268: sw-1266 and sw-1162 decided fixes with two tickets on adjacent lines; the gate's revert check failed and both commits were rebuilt.
const groupTouchPoints = (group: string[]) =>
  group.length
    ? ` This is a grouped PR: the proposed fix names, for each ticket (the workspace's issue, then ${keys(group)}), the files, functions and workflow steps it edits, and states that no two tickets edit the same or adjacent lines, so each commit reverts alone (\`werkmeister pr gate --tests\` reverts each in a throwaway worktree and fails on a conflict). Where tickets must touch one line (one \`if:\`), give each condition a step or file of its own.`
    : "";

const feature: Stage[] = [
  {
    name: "research",
    roles: ["research"],
    grants: START_GRANTS,
    job: "inventory the code, surface decisions",
    writes: "`output/inventory.md`, `output/decisions.md`",
    check: "answer every open question in `decisions.md`",
    standards: "none",
    contract: (v) => ({
      oneJob:
        "One job: establish what the code the brief touches does today, and turn the brief's open questions into an editable decision sheet. No code is written in this stage.",
      inputs: [
        "Working (this run): `../../BRIEF.md`",
        `Working (this run): the files in ${v.repos} that \`BRIEF.md\` names — grep for call sites, don't read whole trees`,
      ],
      doNotLoad: `\`_shared/standards.md\` (nothing is written here), other stages' contracts, \`.werkmeister/*.yml\`, \`${COMPOSE_FILE}\`.`,
      process: [
        // SW-365: a whole-module mock breaks on every new export of that module (8 failures in sw-341).
        "List what exists that the brief touches: entry points, routes or exports, data shapes, and the tests that cover them. " +
          'For each module the change adds an export to, grep the tests for whole-module mocks of it (e.g. `vi.mock("<module>"`, `mock.module`) and list every hit as a fixture the change must update. ' +
          // SW-242: "no test covers it" was written without a grep; a test pinned the exact old string.
          // SW-1002: sw-777 grepped one package and missed apps/cli's test of the same value.
          "For each value the change alters (a string, a default, a command), grep tests and fixtures for that exact value with one `git grep` from the repo root across every package and app, not only the package the change touches, and list the hits; `inventory.md` records the command and its scope. Never write that no test covers it without that grep. " +
          INSERTION_NEIGHBOURS +
          MOVED_FILE_READERS +
          INDIRECT_READERS +
          GATE_ROUTES +
          PLATFORM_WALK,
        `Find the test command in \`../../.werkmeister/werkmeister-context.md\` and copy it verbatim — do not restate it from memory. ${SERVICE_RESEARCH_RULES}`,
        "Check what is already installed that could do the job before recommending anything new. " +
          // Moved from docs/harnesses.md: adapter runs kept deciding from a harness's docs, not its binary.
          "When a decision rests on how an external tool behaves (a CLI command or flag, a plugin API, an event name), check it against the installed tool, not only its docs: record `<bin> --version`, and confirm each fact with `<bin> <cmd> --help` or a real run or plugin load. `decisions.md` names the version and, beside each fact, the command that confirmed it; a fact only the docs support is marked `unverified: docs only`, and no decision rests on it. If the tool cannot be installed, say so and mark every such fact `unverified`. " +
          // SW-605: sw-583 recommended a GitHub API call as `unverified` only in the file; the person approved it and a read-only call later returned 403.
          "A recommended answer that rests on an external API, permission or platform behaviour (a token scope, a hosted API's response, a cloud permission) is checked live, read-only (a list, get, `--help` or dry run, never a write), before it goes into `decisions.md`, with the command and its result beside it. When it cannot be checked read-only, write `unverified` in the option text itself, so the question the person is asked carries the word, not only the file. " +
          // SW-765: sw-753's host scratch probe got npm's .gitignore handling and the turbo cache dir wrong for the real repo.
          "A probe of tool behaviour runs in the service's container, with the repo's own layout; starting it with `werkmeister feature up --service <svc>` is allowed for that. A probe in a host scratch project is marked `host scratch` beside the fact, and re-checked in the container before a decision rests on it. " +
          PREAPPROVED_INPUT +
          UNATTENDED_PATH +
          BRANCH_CODE_GRANT +
          ` ${HOST_CODE_READS} Record both in this stage's output. ` +
          CPU_PROFILE +
          " " +
          TIMING_CLAIM +
          " " +
          COPIED_MARKDOWN,
        "Write `output/inventory.md`: steps 1–3.",
        NAME_HISTORY_STEP,
        `Write \`output/decisions.md\`: every open question in \`BRIEF.md\`, each as a heading with \`status: proposed\`, your recommended answer, each option not chosen on a line that starts \`Alternative:\`, and the evidence from steps 1–3 and 5. Leave the answer blank when only a person can give it (a ticket key, a preference). ${CRITERION_REACH} ${TIME_LIMIT_BOUNDS} ${TOOL_FACT_CHECK}${v.group.length ? WIDE_RENAME : ""}`,
      ],
      outputs: ["`output/inventory.md`", "`output/decisions.md`"],
      humanCheck: `Open \`output/decisions.md\`. Edit each answer as needed and change its \`status: proposed\` to \`status: decided\`. The next stage must not start while any question is still \`proposed\`. When every question reads \`decided\`, that is the approval — the next session starts the next stage without asking for confirmation. ${CHAT_APPROVAL}`,
    }),
  },
  {
    name: "spec",
    roles: ["spec"],
    job: "write the spec for the change",
    gate: "spec.md",
    writes: "`output/spec.md`, any checkable artifact in the repo",
    check: "the spec covers every acceptance criterion",
    enter:
      "every question in `stages/01_research/output/decisions.md` reads `status: decided` — the flip *is* the approval, do not ask again",
    // SW-288: every active row, so step 4 can load the ones whose files the spec changes.
    standards: "all",
    contract: (v) => ({
      oneJob:
        "One job: turn the settled decisions into a spec precise enough that the next stage needs no judgment calls, and prove any machine-checkable part of it.",
      inputs: [
        `Working (this run): \`${v.at("research")}/output/inventory.md\``,
        `Working (this run): \`${v.at("research")}/output/decisions.md\` — every entry must read \`status: decided\`; if not, stop and route back to that stage's human check`,
        "Reference (every run): `../../BRIEF.md` § Acceptance criteria",
      ],
      doNotLoad:
        "source files already summarised in `inventory.md` (if it looks wrong, fix `inventory.md` and tell the person), `.werkmeister/*.yml`, other stages.",
      process: [
        `Write \`output/spec.md\`: what changes, file by file; the interfaces or schemas added; the tests that will prove it; what is explicitly out of scope.${MOVED_FILE_READERS} Promise an unchanged (byte-for-byte) copy of markdown only when \`inventory.md\` records the repo's lint passing on it; otherwise list the edits.${v.group.length ? " This is a grouped PR: list one commit per ticket (`<KEY> …`) and what each holds, but do not fix their order. Put each ticket's new tests in a test file of its own, so `werkmeister pr gate --tests` can revert each commit alone." + VERIFIED_NO_CHANGE : ""}${noCommitPlan(v.group)}${groupTouchPoints(v.group)}`,
        "If the change has a machine-checkable artifact (a schema, an API document, a migration), write it in the repo and validate it with a command that needs no new dependency. Record the exact command in `spec.md`.",
        // SW-1659: sw-1516's map had one row per ticket, naming a test file; one of a criterion's four assertions was missing.
        "Map each part of each acceptance criterion in `BRIEF.md` (one row for each thing it asks for) to the step or test in `spec.md` that satisfies it. A row for a test names the test itself, not only its file. A part with no mapping is a defect in this stage.",
        // SW-288: a ticket-vs-standard conflict surfaced only in implement, after the code was written.
        "Load every `_shared/standards.md` row whose Applies-when matches a file `spec.md` changes, not only the universal ones. Under `## Conflicts` in `spec.md`, write one line per place the ticket's proposed shape breaks a loaded standard (the rule, and the shape that would satisfy it), or `none`.",
        // SW-111: SW-104's spec defined a config shape but not how a machine that already had one adds a second.
        "In `spec.md`, answer: how does an existing user turn this on? Name the setup or config path (a setup command, a config key or file) and the doc that describes it, or say none is needed. Map the answer to a criterion as in step 3; a missing answer is a defect in this stage.",
        LITERAL_VALUES_AT_SOURCE,
        `Settle stored state in \`spec.md\`, or say the change adds none; a missing answer is a defect in this stage.${STATE_CLEAR_POINTS}`,
        // SW-1750: sw-496's spec missed unknown and second sessions; one warning was then found wrong four times.
        "When the change looks something up and acts on the answer, list in `spec.md` what the lookup can return: none, one, the one asked for, another one, several, and unknown because it failed or was not recorded. Give the result and a test for each, and name each situation you leave out as out of scope.",
        PREAPPROVED_IN_STAGE,
      ],
      outputs: [`\`output/spec.md\`${FIRST_LINE}`, "Any artifact from step 2, in the repo"],
      humanCheck: statusGate(
        "spec.md",
        "Read `output/spec.md` against the brief. Edit it directly — the next stage builds whatever is on disk.",
      ),
    }),
  },
  {
    name: "implement",
    roles: ["implement", "exercise"],
    grants: SERVE_GRANTS,
    job: "build it and prove it",
    gate: "review.md",
    writes: "code diff, `output/exercise.md`, `output/review.md`",
    check: "read the diff and `review.md`; tests green",
    standards: "all",
    contract: (v) => ({
      oneJob:
        "One job: make the changes `spec.md` lists, add the tests it names, and prove them against the running service.",
      inputs: [
        `Working (this run): \`${v.at("spec")}/output/spec.md\` and the files it names`,
        `Working (this run): \`${v.at("research")}/output/decisions.md\``,
        "Reference (every run): `../../.werkmeister/werkmeister-context.md` — container names, published ports, test command",
      ],
      doNotLoad: `\`BRIEF.md\` (\`decisions.md\` and \`spec.md\` carry the settled scope), \`inventory.md\`, \`.werkmeister/*.yml\`, \`${COMPOSE_FILE}\`, other stages.`,
      process: [
        implementStep(v),
        baseCheck("spec.md"),
        ...groupStep(v),
        "Make the changes `spec.md` lists, and only those. No new runtime dependency unless `decisions.md` justified one in a line.",
        PREAPPROVED_IN_STAGE,
        "Add the tests `spec.md` names. Match the style of the nearest existing test; no new test framework.",
        BASE_BUILD_RED,
        diffCheck("spec.md"),
        `${HOST_TEST_STEP} ${mappedPartsCheck("spec.md")}`,
        IDLE_STOP,
        implementReview(v),
        REVIEW_DELTA,
        GATE_STEP,
        `Reload the running code: ${v.restart}. ${RELOAD_RULE} ${HOSTNAME_RULE} ${STATIC_PAGE_RULE} ${NARROW_VIEWPORT_RULE} Then exercise the change as the How-to-validate section of \`werkmeister-context.md\` describes for each service touched, and capture the output. ${NO_SERVICE_RULE} ${PROBE_RULE} ${EXERCISE_WORKAROUND} ${TIMING_CLAIM}`,
        `Write \`output/exercise.md\`: \`git diff --stat\` for each repo you touched, the host and \`pr gate --tests\` exit codes and summary lines, ${PER_SERVICE}, ${SKIPPED}, any deviation from \`spec.md\` with its reason, and the exercise checks as ${exerciseFormat("evidence")}.`,
        manualStep(v),
      ],
      outputs: [
        v.group.length
          ? "Code changes, one commit per ticket (`<KEY> …`), on the worktree's branch — the next stage keeps them"
          : "Code changes, uncommitted — the next stage commits after the person reads the diff",
        "`output/exercise.md`",
        `\`output/review.md\`: a \`| criterion | result | evidence |\` table, result exactly \`PASS\` or \`FAIL\`${FIRST_LINE}`,
      ],
      humanCheck: statusGate(
        "review.md",
        v.group.length
          ? "Read each ticket's commit (`git log -p origin/main..HEAD` in each worktree) and `review.md`. Run the tests yourself. Edit the code in place if something is off and fold it into that ticket's commit — the next stage keeps the commits as they are."
          : "Read the diff and `review.md`. Run the tests yourself. Edit the code in place if something is off — the next stage commits what is on disk.",
      ),
    }),
  },
  propose,
];

const bugfix: Stage[] = [
  {
    name: "reproduce",
    roles: ["research"],
    grants: START_GRANTS,
    job: "reproduce and locate the root cause",
    writes: "`output/repro.md`",
    check: "agree the root cause",
    // SW-837: sw-744's reproduce decided "retry only"; the testing standard already named the fix.
    standards: ["testing", "engineering", "comments"],
    contract: (v) => ({
      oneJob:
        "One job: make the failure happen on demand and name its root cause. No fix is written in this stage.",
      inputs: [
        "Working (this run): `../../BRIEF.md`",
        `Working (this run): the files in ${v.repos} on the failing path — follow the call chain, don't read whole trees`,
        "Reference (every run): `../../.werkmeister/werkmeister-context.md` — container names, published ports, logs, test command",
      ],
      doNotLoad: "other stages' contracts, `.werkmeister/*.yml`.",
      process: [
        // SW-392: a grep for a line the reporter never prints read "0/25 failures" for a flake nobody reproduced.
        // SW-1583: sw-1503 reproduced a crashing `docs:check` with a unit test only; the command still crashed after the fix.
        `Reproduce the failure. When the issue names a command, run that command and record its failure; a unit test is in addition to it, never instead of it. Run it where and how the service's How-to-validate text says (its container, \`with-temp-home\`), and when it can't run, say why in \`repro.md\`. When the issue names no command, reproduce against the running service or with a test. Record the exact command and its output. Judge each run by its exit code, or by a check you have shown fails on a known-bad run — never by grepping the output for a line that may not be printed. ${PROBE_RULE}`,
        "Write the smallest failing test that captures it, in the style of the nearest existing test. Do not commit it yet." +
          // SW-1340: sw-1329 put its tests in a shared file; 02_fix's grouped rule then moved them out again.
          (v.group.length
            ? " This is a grouped PR: write each ticket's failing test in a test file of its own from the start, as the fix stage's grouped-PR rule requires."
            : "") +
          PROBE_FORMAT,
        "Trace to the root cause: the first place the code does something other than intended. A symptom site is not a root cause.",
        // SW-543: sw-520 grepped one call shape and missed the calls through other helpers; review caught them a round later.
        // SW-566: sw-545's fix changed a return shape its one caller treated as "stop"; only the exercise caught it.
        // SW-1734: sw-1712 let a refresh be skipped; a caller's fixed "now served via …" line then printed a falsehood.
        "List every other caller of the function at the root cause and what each does with the result (an early return, a printed value, a stored state), so the fix's return shape is checked against every caller before the fix stage — a fix there reaches them too. When the fix adds a \"this didn't happen\" result (a skip, a `false`), also list each message a caller prints after the call that assumes it did happen, up to the CLI command's closing line. When the fix belongs in shared code, list its call sites through every helper or entry point that reaches that code, not one argument shape, and record the search commands (greps) you used in `repro.md`." +
          WHOLE_REPO_GREP +
          RESOLVER_CALLERS +
          GATE_ROUTES +
          SHARED_WRITER_CALLERS,
        // SW-442: sessionBusy had two true cases; stage 01 listed callers, so only review caught the second (sw-418).
        `When the proposed fix branches on a predicate, list each condition that makes it true and give each one a test. ${DROPPED_ENV_READERS} ${PREAPPROVED_INPUT}${UNATTENDED_PATH}${BRANCH_CODE_GRANT} ${HOST_CODE_READS} Record both in this stage's output.${STATE_CLEAR_POINTS}${HOLD_BOUND}${LOCAL_ENDPOINT}`,
        NAME_HISTORY_STEP,
        // SW-564: sw-521's root cause was a permission rule; step 4 listed the callers of one builder and missed two other sources of a matching rule.
        "When the root cause is a permission rule (allow, deny, ask), step 4 lists every source of a matching rule: each builder, each rule derived from a registered command (its `&&` segments included), rules recorded in existing workspaces and how a refresh or migrate removes them, and the list a headless wake passes (`--allowedTools` / `--disallowedTools`). The failing test probes each source. Also `git grep -F` the exact old rule text across the whole repo, tests and `apps/` included, and list each hit as a site the fix must update (SW-820). " +
          KEPT_RULE_PROBES +
          " " +
          OPTION_REACH,
        // SW-1243: sw-955's fix stage, which never loads BRIEF.md, put a criterion's test in the wrong package's suite.
        `Write \`output/repro.md\`: steps 1–7, an \`## Acceptance evidence\` list (for each acceptance criterion in \`BRIEF.md\`, the evidence it asks for: test kind, command, file), and a proposed fix in one paragraph under a \`status: proposed\` line.${noCommitPlan(v.group)}${groupTouchPoints(v.group)} Check the proposed fix against the standards rows above and name any rule that already prescribes it. ${CRITERION_REACH}`,
      ],
      outputs: [
        "`output/repro.md`, with its `## Acceptance evidence` list",
        "One failing test, uncommitted",
      ],
      humanCheck: `Read \`output/repro.md\`. Correct the root cause or the proposed fix if needed, then change \`status: proposed\` to \`status: decided\`. That is the approval — the next session starts the fix without asking again. ${CHAT_APPROVAL}`,
    }),
  },
  {
    name: "fix",
    roles: ["implement"],
    job: "fix it at the root cause",
    gate: "fix.md",
    writes: "code diff, `output/fix.md`",
    check: "read the diff; the failing test now passes",
    enter:
      "`stages/01_reproduce/output/repro.md` reads `status: decided` — the flip *is* the approval, do not ask again",
    standards: "all",
    contract: (v) => ({
      oneJob:
        "One job: make the failing test pass by changing the code at the root cause, and nothing else.",
      inputs: [
        `Working (this run): \`${v.at("reproduce")}/output/repro.md\` — must read \`status: decided\`; if not, stop and route back`,
        "Working (this run): the failing test and the files at the root cause",
        "Reference (every run): `../../.werkmeister/werkmeister-context.md` — test command",
      ],
      doNotLoad:
        "`BRIEF.md` (`repro.md` carries the settled scope), `.werkmeister/*.yml`, other stages.",
      process: [
        implementStep(v),
        baseCheck("repro.md"),
        ...groupStep(v),
        "Apply the fix `repro.md` settled, at the root cause. Every caller `repro.md` lists gets the fix through the shared function — do not patch callers one by one. Produce each item in its `## Acceptance evidence` list, of the kind and in the file it names; an item only the exercise stage can produce is named as such in `fix.md`.",
        CITE_OUT_OF_SCOPE,
        PREAPPROVED_IN_STAGE,
        `${OPTION_REACH}${LOCAL_ENDPOINT} Write the endpoint's three answers into \`fix.md\`; when \`repro.md\` already gives them, check the code matches.`,
        diffCheck("repro.md"),
        RED_BY_SOURCE,
        PROBE_HOME,
        FIX_TEST_STEP,
        `Write \`output/fix.md\`: \`git diff --stat\` per repo, the failing test's name, the test exit code and summary line, and ${SKIPPED}.`,
      ],
      outputs: [
        v.group.length
          ? "Code changes plus the test, one commit per ticket"
          : "Code changes plus the test, uncommitted",
        `\`output/fix.md\`${FIRST_LINE}`,
      ],
      humanCheck: statusGate(
        "fix.md",
        `${v.group.length ? "Read each ticket's commit (`git log -p origin/main..HEAD`)" : "Read the diff"}. Confirm the fix sits where \`repro.md\` put the root cause. Edit in place if not.`,
      ),
    }),
  },
  {
    name: "exercise",
    roles: ["exercise"],
    grants: SERVE_GRANTS,
    job: "prove it against the running service or the built CLI",
    gate: "review.md",
    writes: "`output/exercise.md`, `output/review.md`",
    check: "the original reproduction no longer fails",
    standards: "all",
    contract: (v) => ({
      oneJob:
        "One job: show the original failure is gone in the running service or the built binary, not just in the test. Then review the diff and fix what must be fixed.",
      inputs: [
        `Working (this run): \`${v.at("reproduce")}/output/repro.md\` — the reproduction steps and the \`## Acceptance evidence\` list`,
        `Working (this run): \`${v.at("fix")}/output/fix.md\``,
        "Reference (every run): `../../.werkmeister/werkmeister-context.md` — container names, published ports, test command",
      ],
      doNotLoad: "`BRIEF.md` (`repro.md` carries the settled scope), `.werkmeister/*.yml`.",
      process: [
        `Reload the running code: ${v.restart}. ${RELOAD_RULE} ${HOSTNAME_RULE} ${STATIC_PAGE_RULE} ${NARROW_VIEWPORT_RULE} ${NO_SERVICE_RULE} ${PROBE_RULE}`,
        // SW-1404: sw-1387's moved probe imported @modelcontextprotocol/sdk and failed from 01_reproduce/output.
        "Rerun the reproduction steps from `repro.md` exactly. Capture the output. A probe the fix stage moved to `stages/01_reproduce/output/` that imports package dependencies fails there with `ERR_MODULE_NOT_FOUND` (node resolves bare imports from the file's own folder, which has no `node_modules`): copy it back into the package folder it was written in (the path `repro.md`'s command ran it from), run it there with that same command, then delete the copy so the worktree stays clean.",
        `Exercise one neighbouring path through each caller \`repro.md\` listed. Capture the output. ${EXERCISE_WORKAROUND} ${TIMING_CLAIM}`,
        `Write \`output/exercise.md\`: steps 2–3 as ${exerciseFormat("detail")}.`,
        reviewStep(`${CHEAP_RERUN}. Then rerun steps 2–3 and update \`exercise.md\``, v),
        `${GATE_STEP} The host test step is the fix stage's (\`${v.at("fix")}/CONTEXT.md\`); after a fix here, rerun steps 2–3 too. A code change made after the last review round (a gate fix, or a fix that follows a person's answer below) gets a review of that delta, with the same brief and a fresh subagent, recorded in \`output/review.md\` as a new round, and update the table's row for that worktree, then the gate again. When ${LOGIC_FIX}, that fix gets the same review of its delta before the gate. ${TEST_TAIL}`,
        `Add to \`output/exercise.md\`, as a list: the \`pr gate --tests\` exit code and summary line, ${PER_SERVICE}, and ${SKIPPED}.`,
        // SW-1066: a host script for the person is reviewed code first (sw-1016's listed real workspaces); the review's exercise.md rewrite (SW-579) now precedes every MANUAL answer.
        manualStep(v),
      ],
      outputs: [
        "`output/exercise.md`",
        `\`output/review.md\`: a \`| criterion | result | evidence |\` table, result exactly \`PASS\` or \`FAIL\`${FIRST_LINE}`,
        v.group.length
          ? "Code changes from Must fix findings, folded into their tickets' commits"
          : "Code changes from Must fix findings, uncommitted",
      ],
      humanCheck: statusGate(
        "review.md",
        "Read `exercise.md` and `review.md`. A FAIL sends the run back to the fix stage.",
      ),
    }),
  },
  propose,
];

const refactor: Stage[] = [
  {
    name: "scope",
    roles: ["research"],
    grants: START_GRANTS,
    job: "fix the boundary and the invariants",
    writes: "`output/scope.md`",
    check: "agree what must not change",
    standards: "none",
    contract: (v) => ({
      oneJob:
        "One job: pin down what the refactor may touch and what behaviour must not change. No code is written in this stage.",
      inputs: [
        "Working (this run): `../../BRIEF.md`",
        `Working (this run): the files in ${v.repos} that \`BRIEF.md\` names, and their callers`,
      ],
      doNotLoad:
        "`_shared/standards.md` (nothing is written here), other stages' contracts, `.werkmeister/*.yml`.",
      process: [
        "List the files in scope and every caller outside it.",
        "State the invariants: observable behaviour that must be identical after the refactor.",
        `Name the existing test, not only its file, that pins each part of each invariant and of each acceptance criterion in \`BRIEF.md\`, and the gaps no test covers. Grep the tests for the text the refactor changes. ${INSERTION_NEIGHBOURS}`,
        // SW-467: the grouped 02_implement takes "its scope.md steps" per ticket, so scope.md nests them that way.
        `Write \`output/scope.md\`: steps 1–3, the sequence of small steps you propose${v.group.length ? ` under one heading per ticket key (the workspace's issue, then ${keys(v.group)})` : ""}, and a \`status: proposed\` line.${noCommitPlan(v.group)}${groupTouchPoints(v.group)}`,
      ],
      outputs: ["`output/scope.md`"],
      humanCheck: `Read \`output/scope.md\`. Correct the scope or invariants, then change \`status: proposed\` to \`status: decided\`. That is the approval — the next session starts without asking again. ${CHAT_APPROVAL}`,
    }),
  },
  {
    name: "implement",
    roles: ["implement", "exercise"],
    grants: SERVE_GRANTS,
    job: "refactor in green steps",
    gate: "review.md",
    writes: "code diff, `output/exercise.md`, `output/review.md`",
    check: "read the diff and `review.md`; tests green at every step",
    enter:
      "`stages/01_scope/output/scope.md` reads `status: decided` — the flip *is* the approval, do not ask again",
    standards: "all",
    contract: (v) => ({
      oneJob:
        "One job: carry out the steps `scope.md` settled, keeping every invariant true after each one.",
      inputs: [
        `Working (this run): \`${v.at("scope")}/output/scope.md\` — must read \`status: decided\``,
        "Working (this run): the files in scope",
        "Reference (every run): `../../.werkmeister/werkmeister-context.md` — test command",
      ],
      doNotLoad:
        "`BRIEF.md` (`scope.md` carries the settled scope), `.werkmeister/*.yml`, other stages.",
      process: [
        implementStep(v),
        baseCheck("scope.md"),
        ...groupStep(v),
        "First add a test for each invariant gap `scope.md` named. They must pass before any code moves.",
        PREAPPROVED_IN_STAGE,
        // SW-460: groupStep commits per ticket; say how scope.md's steps nest so no step gets its own commit.
        `${v.group.length ? "For each ticket, take its `scope.md` steps in order, then commit it before the next ticket; do not commit after every step. After each step" : "Take the steps in order. After each one"}: ${diffCheck("scope.md")} ${HOST_TEST_STEP} ${mappedPartsCheck("scope.md")}`,
        IDLE_STOP,
        implementReview(v),
        REVIEW_DELTA,
        GATE_STEP,
        `After the last step, reload and exercise the service: ${v.restart}. ${RELOAD_RULE} ${HOSTNAME_RULE} ${STATIC_PAGE_RULE} ${NARROW_VIEWPORT_RULE} ${NO_SERVICE_RULE} ${PROBE_RULE} ${EXERCISE_WORKAROUND} ${TIMING_CLAIM}`,
        `Write \`output/exercise.md\`: \`git diff --stat\` per repo, the test result after each step, the \`pr gate --tests\` exit code, ${PER_SERVICE}, ${SKIPPED}, and the final exercise checks as ${exerciseFormat("evidence")}.`,
        manualStep(v),
      ],
      outputs: [
        v.group.length
          ? "Code changes, one commit per ticket (`<KEY> …`)"
          : "Code changes, uncommitted",
        "`output/exercise.md`",
        `\`output/review.md\`: a \`| criterion | result | evidence |\` table, result exactly \`PASS\` or \`FAIL\`${FIRST_LINE}`,
      ],
      humanCheck: statusGate(
        "review.md",
        `Read the diff against \`scope.md\`. Anything outside scope goes back.${v.group.length ? " Read it per commit: `git log -p origin/main..HEAD`." : ""}`,
      ),
    }),
  },
  propose,
];

const spike: Stage[] = [
  {
    name: "questions",
    grants: START_GRANTS,
    job: "frame what the spike must answer",
    writes: "`output/questions.md`",
    check: "agree the questions and what settles them",
    standards: "none",
    contract: () => ({
      oneJob:
        "One job: turn the brief into questions, each with the evidence that would settle it. No code is written in this stage.",
      inputs: ["Working (this run): `../../BRIEF.md`"],
      doNotLoad: "source trees, `_shared/standards.md`, `.werkmeister/*.yml`.",
      process: [
        "List the questions the brief asks or implies, most decision-relevant first.",
        "For each: how it will be answered (read code, measure, prototype) and what result settles it.",
        "Write `output/questions.md`: steps 1–2 and a `status: proposed` line.",
      ],
      outputs: ["`output/questions.md`"],
      humanCheck: `Edit the questions, then change \`status: proposed\` to \`status: decided\`. That is the approval — the next session starts without asking again. ${CHAT_APPROVAL}`,
    }),
  },
  {
    name: "findings",
    job: "answer them with evidence",
    writes: "`output/findings.md`",
    check: "decide the next piece of work",
    enter:
      "`stages/01_questions/output/questions.md` reads `status: decided` — the flip *is* the approval, do not ask again",
    standards: "none",
    contract: (v) => ({
      oneJob:
        "One job: answer each settled question with evidence, and recommend what to build next.",
      inputs: [
        `Working (this run): \`${v.at("questions")}/output/questions.md\` — must read \`status: decided\``,
        `Working (this run): whatever each question's method names, in ${v.repos}`,
        "Reference (every run): `../../.werkmeister/werkmeister-context.md` — ports, containers",
        "Reference (when the brief asks for a repo deliverable): `../../_shared/pr-rules.md` — the PR file format and the gate",
      ],
      doNotLoad: "`_shared/standards.md` (prototype code is throwaway), `.werkmeister/*.yml`.",
      process: [
        "Answer each question by its method. Prototype code lives in `output/` or on a scratch branch, never on the workspace branch.",
        "Write `output/findings.md`: per question, the answer, the evidence (commands and output), and confidence.",
        `End \`findings.md\` with a recommendation: the next work item and its work type. ${followUpGroup(v.questionTool)}`,
        "If the brief asks for a deliverable in a code repo (e.g. a doc opened as a PR): commit it on that worktree's branch, and write `output/pr-<worktree>.md` in the format of `_shared/pr-rules.md` at `status: draft`, with `repo:` taken from `git -C <worktree path> remote get-url origin` (as `owner/repo`; the gate rejects any other value), an acceptance table and `skip_exercise: <reason>` when there is nothing to exercise.",
      ],
      outputs: [
        "`output/findings.md`",
        "`output/pr-<worktree>.md` per repo — only when the brief asks for a repo deliverable",
      ],
      humanCheck:
        "Read `findings.md`. The recommendation becomes the brief of the next workspace, or the spike ends here. If there is a `pr-*.md`, set `status: approved`; `werkmeister pr open` runs the gate and opens it, and close-out waits for it to ship. Otherwise, when the recommendation is recorded where it is needed, the post-mortem (`postmortem` skill), then `werkmeister workspace close`.",
    }),
  },
];

// SW-1150/SW-1164: declarative extensions (skill, ICM workflow, services.yaml fragment); code extensions stay on feature.
const w9rExtension: Stage[] = [
  {
    name: "design",
    roles: ["research", "spec"],
    grants: START_GRANTS,
    gate: "design.md",
    job: "pin the extension's kind, home, name and proof",
    writes: "`output/design.md`",
    check: "approve `design.md`",
    standards: "none",
    contract: (v) => ({
      oneJob:
        "One job: decide what the extension is, where it lives and how it will be proved. Write no extension files in this stage.",
      inputs: [
        "Working (this run): `../../BRIEF.md` — the issue and its acceptance criteria",
        "Working (this run): the live issue, `werkmeister issue view`",
        "Reference (every run): the doc for the kind, in the werkmeister repo: `docs/icm-workflows.md` § Adding your own workflow (workflow), `docs/registry-fragments.md` (fragment, stage text), `plugins/werkmeister/skills/*/SKILL.md` (skill: the one nearest existing example)",
        "Reference (every run): `../../.werkmeister/werkmeister-context.md` — the test and lint commands",
      ],
      doNotLoad:
        "source trees beyond the one nearest example of the same kind, `_shared/standards.md`, `.werkmeister/*.yml`.",
      process: [
        "Name the kind: skill, ICM workflow or services.yaml fragment (including a new archetype under `archetypes:`, a service's `archetype:` choice and `stages:` text). If the issue needs TypeScript (a pane mod, a hook, an MCP tool, a CLI command, a harness adapter, an issue-tracker backend, a change to a built-in archetype in `scaffold.ts`), stop: write that in `output/design.md` under `status: proposed` and recommend the feature workflow.",
        `Name where it lives, from ${v.repos}: the werkmeister repo (\`plugins/werkmeister/skills/<name>/\`, a built-in), or an app repo's \`.werkmeister/\` (\`workflows/<type>/\`, \`services.yaml\`). An extension for your own \`~/.werkmeister/\` only is not this workflow: it has no repo to open a PR in. With no werkmeister worktree in the workspace, \`with-fixture-workspace\` proves it on the installed CLI.`,
        "Read the one nearest existing extension of the same kind and list what the new one copies from it and what differs.",
        // One line: workflow export keeps a step's first line only.
        "For each acceptance criterion in `BRIEF.md`, name the proof that settles it, by kind, and the exact command. " +
          "ICM workflow: `with-fixture-workspace --workflow <dir> workspace init --no-build --then skills check`, with no `[err]` and `skills check` clean. " +
          "services.yaml fragment: `with-fixture-workspace --fragment <file> registry sync`, printing `Registry generated.` with no error. " +
          "Skill: the repo's lint command, then one run in a fresh Claude session started with `claude --plugin-dir <werkmeister worktree>/plugins/werkmeister` (so it loads the worktree's copy), from a prompt that should trigger it, with a transcript excerpt in `exercise.md`. " +
          "None of these needs `werkmeister feature up`. A criterion no proof here reaches is an open question.",
        `Write \`output/design.md\`: steps 1–4${FIRST_LINE}.`,
      ],
      outputs: [`\`output/design.md\`${FIRST_LINE}`],
      humanCheck: statusGate(
        "design.md",
        "Read `output/design.md`. Correct the kind, home, name or proofs.",
      ),
    }),
  },
  {
    name: "build",
    roles: ["implement", "exercise"],
    job: "write the extension and prove it loads and works",
    writes: "the extension files, `output/exercise.md`",
    check: "read the diff and `exercise.md`",
    standards: "all",
    contract: (v) => ({
      oneJob:
        "One job: write the extension that `design.md` describes and run each proof it names. Do not commit here: commits are made in the propose stage.",
      inputs: [
        `Working (this run): \`${v.at("design")}/output/design.md\` — must read \`status: decided\``,
        "Working (this run): the nearest existing example that `design.md` names",
        "Reference (every run): `../../.werkmeister/werkmeister-context.md` — lint and test commands",
      ],
      doNotLoad:
        "source trees outside the extension's own folder and its example, and the docs for kinds other than this one.",
      process: [
        implementStep(v),
        `Write the extension files at the home \`design.md\` names, in ${v.repos}. Copy the example's shape. Add only what the issue asks for.`,
        "If the change touches docs that list extensions of this kind (a skills index, a work-type table), update them in the same change.",
        "Run each proof from `design.md` exactly as written, through `../../.werkmeister/bin/with-fixture-workspace`. It uses a temporary HOME, never the real `~/.werkmeister`. It runs the werkmeister worktree's built CLI, which needs its `node_modules`, or the installed CLI when the workspace has no werkmeister worktree. Every file flag must point inside this workspace: a path relative to one of its worktrees or to the workspace folder (e.g. a file in this stage's `output/`), or an absolute one. For a skill, also run the repo's lint command, then ask the person to run the trigger prompt in a fresh session started with `claude --plugin-dir <werkmeister worktree>/plugins/werkmeister`, so it loads the worktree's copy and leaves the installed plugin alone, and paste the result.",
        "Fix what a proof fails, then run it again. Record only the final run.",
        HOST_TEST_STEP,
        `Write \`output/exercise.md\`: one row per proof, as ${exerciseFormat("output")}.`,
      ],
      outputs: ["The extension files, uncommitted, in the worktree", "`output/exercise.md`"],
      humanCheck: `Read the diff (\`git -C <worktree path> diff\`) and \`output/exercise.md\`. Approve, or say what to change. ${CHAT_APPROVAL}`,
    }),
  },
  propose,
];

export const ICM_TEMPLATES: Record<string, Stage[]> = {
  feature,
  bugfix,
  incident: bugfix,
  refactor,
  spike,
  "w9r-extension": w9rExtension,
};

/**
 * The stage list for *workType*: an external workflow found from *workspaceRoot* (SW-1071, icm_external.ts)
 * replaces the built-in of that name; free text and unknown types get `feature`.
 */
export function templateFor(workType: string, workspaceRoot?: string): Stage[] {
  const wt = workType.trim().toLowerCase();
  const ext = findWorkflow(workspaceRoot, wt);
  if (ext) return loadWorkflow(ext);
  return Object.hasOwn(ICM_TEMPLATES, wt) ? ICM_TEMPLATES[wt] : ICM_TEMPLATES["feature"];
}

export function stageDirs(stages: Stage[]): string[] {
  return stages.map((s, i) => `${String(i + 1).padStart(2, "0")}_${s.name}`);
}

/** The stage dir that holds PR files, or null for a template with no propose stage (spike). */
export function proposeDir(stages: Stage[]): string | null {
  const i = stages.findIndex((s) => s.name === "propose");
  return i < 0 ? null : stageDirs(stages)[i];
}

/** The stage dir whose output holds PR files: propose, else the last stage (spike, SW-83). */
export function prDir(stages: Stage[]): string {
  return proposeDir(stages) ?? stageDirs(stages)[stages.length - 1];
}

const warnedGrants = new Set<string>();

/** Every stage's grants for *workType*, once each: granted for the whole run (SW-807). */
export function stageGrants(workType: string, workspaceRoot?: string): string[] {
  try {
    return [...new Set(templateFor(workType, workspaceRoot).flatMap((s) => s.grants ?? []))];
  } catch (e) {
    if (!(e instanceof WorkflowError)) throw e;
    // Fail closed (SW-1077): a workflow broken after init pre-approves nothing, and permission rendering goes on.
    if (!warnedGrants.has(e.message)) warn(`${e.message}; no grants from it`);
    warnedGrants.add(e.message);
    return [];
  }
}
