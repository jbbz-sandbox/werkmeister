/**
 * werkmeister internal fixture [--help] [--gate] [--bare] [--daemon] [--exec-runs] [--merged] [--released] [--create-fails] [--tty] [--gh-mergeable MERGEABLE|CONFLICTING|UNKNOWN] [--gh-head <sha>|origin] [--gh-files <path>[,<path>]...] [--session] [--behind] [--slots-full] [--postmortem] [--workspace-repo] [--worktrees] [--jira] [--jira-statuses <name>[,<name>]...] [--engine] [--running <file>] [--queue <feature>[,<feature>]... | --queue <feature>:<waitedMin>[:<service>,...]]... [--issue <ref>] [--pr-field <key>=<value>]... [--pr-line '<key>: <value>']... [--workspace <file>] [--workspace-field <key>=<value>]... [--config <file>] [--services <file>] [--fragment <file>] [--change <path>] [--change-base <file>] [--change-branch <file>] [--fragment-change <file>] [--stale-compose] [--workflow <dir> [--workflow-in repo]] [--print <file>]... [<option --help lists>]... <args> [--then <args> | --then-anyway <args> | --then-append <path> <text> | --then-write <path> <text>]...
 *
 * What `.werkmeister/bin/with-fixture-workspace` runs (SW-292): seeds a fixture in a temp folder,
 * runs this same build with each `<args>` from the fixture workspace (after a
 * failure only what follows `--then-anyway`), prints each `--print` file and the fake gh/docker (and, with --daemon, daemon; with --jira, Jira; with --engine, Engine) calls,
 * then deletes the folder.
 * main.ts hands it raw argv, so a werkmeister flag like `--services` never reaches commander here.
 */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  type FakeDaemon,
  startFakeDaemon,
  startFakeEngine,
  startFakeJira,
  stopContainers,
} from "werkmeister-core/fixture_fakes";
import {
  FIXTURE_FEATURE,
  type FixtureContainer,
  type FixtureOptions,
  type FixtureWorkflow,
  fixturePreset,
  GH_FILE,
  GH_HEAD,
  GH_MERGEABLE,
  JIRA_STATUS,
  printedWorkspace,
  seedFixture,
} from "werkmeister-core/fixture_workspace";
import YAML from "yaml";
import { MAC_LOAD, macArgs } from "../lib/fixture_darwin.js";
import { workspaceField } from "../lib/fixture_field.js";
import { servicesFrom } from "../lib/fixture_fragment.js";
import { BAD_HINT, outsideHint } from "../lib/fixture_hints.js";
import { flagBases, inside, resolveFlag, stagesDir } from "../lib/fixture_paths.js";
import { restoreRecord } from "../lib/fixture_record.js";
import { append, appendable, show, write } from "../lib/fixture_steps.js";

const USAGE =
  "usage: with-fixture-workspace [--no-wait] [--help] [--gate] [--bare] [--daemon] [--exec-runs] [--merged] [--released] [--create-fails] [--tty] [--gh-mergeable MERGEABLE|CONFLICTING|UNKNOWN] [--gh-head <sha>|origin] [--gh-files <path>[,<path>]...] [--session] [--behind] [--slots-full] [--postmortem] [--workspace-repo] [--worktrees] [--jira] [--jira-statuses <name>[,<name>]...] [--engine] [--running <file>] [--queue <feature>[,<feature>]... | --queue <feature>:<waitedMin>[:<service>,...]]... [--issue <ref>] [--pr-field <key>=<value>]... [--pr-line '<key>: <value>']... [--workspace <file>] [--workspace-field <key>=<value>]... [--config <file>] [--services <file>] [--fragment <file>] [--change <path>] [--change-base <file>] [--change-branch <file>] [--fragment-change <file>] [--stale-compose] [--workflow <dir> [--workflow-in repo]] [--print <file>]... [<option --help lists>]... <werkmeister args> [--then <werkmeister args> | --then-anyway <werkmeister args> | --then-append <path> <text> | --then-write <path> <text>]...\n(fixture options come first: the first other argument starts the werkmeister args)";

/** PR-file keys the pre-approved wrapper may set: none reaches a git or Claude call (SW-514). */
const PR_KEYS = "skip_release|skip_exercise|skip_review|release|status|url";
// url reaches only the fixture's fake gh and the metrics log: a PR on the fixture's own o/ repos (SW-1126).
const PR_URL = /^https:\/\/github\.com\/o\/[A-Za-z0-9][\w.-]*\/pull\/\d+$/;
// Not status: the PR file always has its own status line, and --pr-field status= already writes it verbatim.
const PR_LINE_KEYS = "skip_release|skip_exercise|skip_review|release";
const LINE_BREAK = /[\r\n\u2028\u2029\u0085]/;

export function parse(argv: string[], base: string | string[] | null = flagBases()) {
  const bases = base === null ? [] : [base].flat();
  const opts = {
    gate: false,
    bare: false,
    daemon: false,
    execRuns: false,
    merged: false,
    released: false,
    createFails: false,
    tty: false,
    ghFiles: undefined as string[] | undefined,
    session: false,
    ghMergeable: undefined as FixtureOptions["ghMergeable"],
    ghHead: undefined as string | undefined,
    behind: false,
    slotsFull: false,
    darwin: false,
    macLoad: undefined as string | undefined,
    postmortem: false,
    workspaceRepo: false,
    worktrees: false,
    jira: false,
    jiraStatuses: undefined as string[] | undefined,
    engine: false,
    issue: undefined as string | undefined,
    issueTitle: undefined as string | undefined,
    issueBody: undefined as string | undefined,
    issueComments: undefined as string | undefined,
    prFields: undefined as Record<string, string> | undefined,
    prLines: undefined as string[] | undefined,
    services: undefined as string | undefined,
    servicesFrom: undefined as { fragment: string; names: string[] } | undefined,
    fragment: undefined as string | undefined,
    fragmentChange: undefined as string | undefined,
    staleCompose: false,
    changeBase: undefined as string | undefined,
    changeBranch: undefined as string | undefined,
    dirty: undefined as string[] | undefined,
    change: undefined as string | undefined,
    workspace: undefined as Record<string, unknown> | undefined,
    config: undefined as Record<string, unknown> | undefined,
    containers: undefined as FixtureContainer[] | undefined,
    queue: undefined as string[] | undefined,
    workflow: undefined as FixtureWorkflow | undefined,
    workflowIn: undefined as "repo" | undefined,
  };
  let fields: Record<string, unknown> | undefined;
  const print: string[] = [];
  let i = 0;
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--gate") opts.gate = true;
    else if (a === "--bare") opts.bare = true;
    else if (a === "--daemon") opts.daemon = true;
    // First only, so the workspace's prefix ask rule sees it (workspaceAskRules); later, it is a werkmeister arg.
    else if (a === "--exec-runs" && i === 0) opts.execRuns = true;
    else if (a === "--merged") opts.merged = true;
    else if (a === "--released") {
      opts.released = true;
      // Only --gate seeds the PR file that ships.
      opts.gate = true;
    } else if (a === "--create-fails") opts.createFails = true;
    else if (a === "--tty") opts.tty = true;
    else if (a === "--session") opts.session = true;
    else if (a === "--gh-mergeable") {
      const v = argv[++i] ?? "";
      if (!GH_MERGEABLE.includes(v)) return { bad: a };
      opts.ghMergeable = v as FixtureOptions["ghMergeable"];
    } else if (a === "--platform") {
      if (argv[++i] !== "darwin") return { bad: a };
      opts.darwin = true;
    } else if (a === "--mac-load") {
      opts.macLoad = argv[++i] ?? "";
      if (!/^\d{1,4}(\.\d+)?$/.test(opts.macLoad)) return { bad: a };
    } else if (a === "--gh-head") {
      const v = argv[++i] ?? "";
      if (!GH_HEAD.test(v)) return { bad: a };
      opts.ghHead = v;
    } else if (a === "--gh-files") {
      const v = (argv[++i] ?? "").split(",");
      if (v.some((f) => !GH_FILE.test(f))) return { bad: a };
      opts.ghFiles = [...(opts.ghFiles ?? []), ...v];
    } else if (a === "--services-from" && argv[i + 2] !== undefined) {
      const { file, refusal } = resolveFlag(bases, argv[++i] as string);
      if (!file || !fs.existsSync(file)) return { bad: a, ...refusal };
      const names = (argv[++i] as string).split(",");
      opts.servicesFrom = { fragment: fs.readFileSync(file, "utf8"), names };
    } else if (a === "--behind") opts.behind = true;
    else if (a === "--slots-full") opts.slotsFull = true;
    else if (a === "--postmortem") opts.postmortem = true;
    else if (a === "--workspace-repo") opts.workspaceRepo = true;
    else if (a === "--worktrees") opts.worktrees = true;
    else if (a === "--jira") opts.jira = true;
    else if (a === "--jira-statuses") {
      const v = (argv[++i] ?? "").split(",");
      if (v.length > 8 || v.some((s) => !JIRA_STATUS.test(s))) return { bad: a };
      // A workflow with no fake Jira would check nothing and pass (SW-926).
      opts.jiraStatuses = v;
      opts.jira = true;
    } else if (a === "--engine") opts.engine = true;
    else if (a === "--stale-compose") opts.staleCompose = true;
    else if (a === "--queue" && argv[i + 1] !== undefined) {
      // An entry with a wait is one waiter whose commas list its services (SW-809).
      const v = argv[++i] as string;
      opts.queue = [...(opts.queue ?? []), ...(v.includes(":") ? [v] : v.split(","))];
    } else if (a === "--running" && argv[i + 1] !== undefined) {
      // fixturePreset checks each value; here only the shape: five tab-separated columns a line, six with the running execs (SW-856), seven with asking 0|1 (SW-1147).
      const p = argv[++i] as string;
      const { file, refusal } = resolveFlag(bases, p, stagesDir());
      if (!file || !fs.existsSync(file)) return { bad: a, ...refusal };
      const rows = fs
        .readFileSync(file, "utf8")
        .split("\n")
        .filter((l) => l.trim())
        .map((l) => l.split("\t"));
      if (
        rows.some(
          (r) => r.length < 5 || r.length > 7 || (r.length === 7 && !/^[01]$/.test(r[6] as string)),
        )
      )
        return { bad: a };
      opts.containers = rows.map(
        ([feature, workspace, startedAt, memory, nanoCpus, execs, asking]) => ({
          feature: feature as string,
          workspace: workspace as string,
          startedAt: startedAt as string,
          memory: Number(memory),
          nanoCpus: Number(nanoCpus),
          ...(execs !== undefined && { execs: Number(execs) }),
          ...(asking === "1" && { asking: true }),
        }),
      );
    } else if (a === "--issue") {
      // Input hygiene: no leading dash or whitespace in what becomes gh's `-R <repo>` (gh is the fake here; `--workspace` refs are unchecked).
      const ref = argv[++i] ?? "";
      if (!/^([A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*#|[A-Z][A-Z0-9]+-)\d+$/.test(ref))
        return { bad: a };
      opts.issue = ref;
    } else if (a === "--issue-title" && argv[i + 1] !== undefined) opts.issueTitle = argv[++i];
    else if ((a === "--issue-body" || a === "--issue-comments") && argv[i + 1] !== undefined) {
      const { file, refusal } = resolveFlag(bases, argv[++i] as string);
      if (!file || !fs.existsSync(file)) return { bad: a, ...refusal };
      const key = a === "--issue-body" ? "issueBody" : "issueComments";
      opts[key] = fs.readFileSync(file, "utf8");
      opts.workspaceRepo = true; // `workspace new`, which reads them, needs it
    } else if (a === "--pr-field") {
      // Only fields that reach no git or Claude call: branch, base, session… do from the allowed wrapper.
      // status is one line, written verbatim, so a newline can't add one of those (SW-549).
      const m = new RegExp(`^(${PR_KEYS})=(.*)$`, "s").exec(argv[++i] ?? "");
      if (
        !m ||
        (m[1] === "status" && LINE_BREAK.test(m[2] ?? "")) ||
        (m[1] === "url" && !PR_URL.test(m[2] ?? ""))
      )
        return { bad: a };
      opts.prFields = { ...opts.prFields, [m[1] as string]: m[2] as string };
      // SW-1262: only --gate seeds the PR file the field goes in.
      opts.gate = true;
    } else if (a === "--pr-line") {
      // Written unquoted, so a test can seed what YAML.stringify would quote (SW-851); --pr-field's keys but status, one line.
      const l = argv[++i] ?? "";
      if (!new RegExp(`^(${PR_LINE_KEYS}): \\S`).test(l) || LINE_BREAK.test(l)) return { bad: a };
      opts.prLines = [...(opts.prLines ?? []), l];
      opts.gate = true;
    } else if (a === "--print" && argv[i + 1] !== undefined) print.push(argv[++i] as string);
    else if (
      (a === "--services" ||
        a === "--fragment" ||
        a === "--fragment-change" ||
        a === "--change-base" ||
        a === "--change-branch") &&
      argv[i + 1] !== undefined
    ) {
      const p = argv[++i] as string;
      const { file, refusal } = resolveFlag(bases, p);
      if (!file || !fs.existsSync(file)) return { bad: a, ...refusal };
      const keys = {
        "--services": "services",
        "--fragment": "fragment",
        "--fragment-change": "fragmentChange",
        "--change-base": "changeBase",
        "--change-branch": "changeBranch",
      } as const;
      opts[keys[a]] = fs.readFileSync(file, "utf8");
    } else if (a === "--change" || a === "--dirty") {
      // Written under the fixture's code repo: no absolute path, `..` or `.git` can reach outside it or its hooks.
      const p = argv[++i] ?? "";
      // Any part, any case: `./.git/x` and (case-insensitive disk) `.GIT/x` reach the same folder.
      const parts = p.split(/[\\/]/);
      if (
        !p ||
        path.isAbsolute(p) ||
        p.startsWith("-") ||
        parts.some((s) => s === ".." || s.toLowerCase() === ".git")
      )
        return { bad: a };
      if (a === "--dirty") opts.dirty = [...(opts.dirty ?? []), p];
      else opts.change = p;
    } else if ((a === "--workspace" || a === "--config") && argv[i + 1] !== undefined) {
      const p = argv[++i] as string;
      const { file, refusal } = resolveFlag(bases, p, stagesDir());
      if (!file) return { bad: a, ...refusal };
      let yml: unknown = null;
      try {
        if (file && fs.existsSync(file)) yml = YAML.parse(fs.readFileSync(file, "utf8"));
      } catch {}
      if (!yml || typeof yml !== "object" || Array.isArray(yml)) return { bad: a };
      opts[a === "--workspace" ? "workspace" : "config"] = yml as Record<string, unknown>;
    } else if (a === "--workspace-field") {
      const field = workspaceField(argv[++i] ?? "");
      if (!field) return { bad: a };
      fields = { ...fields, ...field };
    } else if (a === "--workflow" && argv[i + 1] !== undefined) {
      const { file: dir, base: wt, refusal } = resolveFlag(bases, argv[++i] as string);
      if (!dir) return { bad: a, ...refusal };
      // Missing: inside(dir, …) would realpath it and throw ENOENT (SW-1167).
      if (!fs.existsSync(dir)) return { bad: a, file: dir, base: fs.realpathSync(wt as string) };
      const yml = inside(dir, "workflow.yaml");
      if (!yml || !fs.existsSync(yml)) return { bad: a };
      // Resolved before listing: a symlinked stages/ must not list a folder out of the worktree.
      const stages = inside(wt, path.join(dir, "stages"));
      if (!stages && fs.existsSync(path.join(dir, "stages"))) return { bad: a };
      const names =
        stages && fs.existsSync(stages)
          ? fs.readdirSync(stages).filter((f) => f.endsWith(".md"))
          : [];
      const files: Record<string, string> = { "workflow.yaml": fs.readFileSync(yml, "utf8") };
      for (const n of names) {
        // Each file again: a symlinked stage file could point out of the worktree.
        const f = inside(wt, path.join(dir, "stages", n));
        // A dangling link is not realpath'd by inside(), so it passes and the read would throw (SW-1119).
        if (!f || !fs.existsSync(f)) return { bad: a };
        files[`stages/${n}`] = fs.readFileSync(f, "utf8");
      }
      opts.workflow = { type: path.basename(dir), files };
    } else if (a === "--workflow-in") {
      if (argv[++i] !== "repo") return { bad: a };
      opts.workflowIn = "repo";
    } else break;
  }
  // A Jira key resolves only on the fake Jira (SW-1013).
  if (opts.issue && !opts.issue.includes("#") && !opts.jira) return { bad: "--issue" };
  const steps: Step[] = [[]];
  const anyway = new Set<number>();
  for (let j = i; j < argv.length; j++) {
    const a = argv[j] as string;
    const last = steps.at(-1) as Step;
    if (a === "--then" || a === "--then-anyway") {
      if (a === "--then-anyway") anyway.add(steps.length);
      steps.push([]);
    } else if (a === "--then-append" || a === "--then-write") {
      const [target, text] = [argv[j + 1], argv[j + 2]];
      // --then-write: a stage output only, never a PR file, whose front matter (worktree:, branch:) sends pr steps out of the fixture.
      if (
        target === undefined ||
        text === undefined ||
        !appendable(target) ||
        (a === "--then-write" && !/^stages\/[\w.-]+\/output\/(?!pr)[\w.-]+\.md$/i.test(target))
      )
        return { bad: a };
      steps.push(a === "--then-append" ? { append: target, text } : { write: target, text });
      j += 2;
    } else if (a === "--then-stop" && argv[j + 1] !== undefined) {
      steps.push({ stop: argv[++j] as string });
    } else if (Array.isArray(last)) last.push(a);
    // Werkmeister args right after an edit or a stop, with no --then between them.
    else return { bad: `--then-${Object.keys(last)[0]}` };
  }
  if (fields) opts.workspace = { ...opts.workspace, ...fields };
  if (opts.workflow && opts.workflowIn) opts.workflow.in = opts.workflowIn;
  return { opts, print, steps, anyway };
}

/** A werkmeister step's args, a `--then-append` edit (SW-1108), a `--then-write` file (SW-1247), or a `--then-stop` feature (SW-859). */
type Step =
  | string[]
  | { append: string; text: string }
  | { write: string; text: string }
  | { stop: string };

const runStep = (args: string[], cwd: string, env: NodeJS.ProcessEnv, tty: boolean) =>
  new Promise<number>((resolve) => {
    const child = spawn(process.execPath, [...macArgs(env), process.argv[1] as string, ...args], {
      cwd,
      env,
      // A non-TTY stdin makes `workspace init` read fd 0 and hang (SW-323); --tty passes only a real terminal (SW-959).
      stdio: [tty ? "inherit" : "ignore", "inherit", "inherit"],
    });
    child.on("error", () => resolve(1));
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });

// SW-1255: only init writes compose.yml (and .env's FEATURE), so a bare first step fails twice.
const INIT_FIRST =
  "feature up, pr gate and pr open need init's compose.yml: put init first, e.g. `workspace init --no-build --then feature up` (`--gate` runs init itself)";

export async function run(argv: string[], base?: string | string[] | null): Promise<void> {
  if (argv[0] === "--help") {
    console.log([USAGE, INIT_FIRST, "", ...Object.values(BAD_HINT)].join("\n"));
    return;
  }
  const parsed = parse(argv, base);
  if ("bad" in parsed || parsed.steps.some((s) => Array.isArray(s) && s.length === 0)) {
    if ("bad" in parsed)
      console.error(
        "matches" in parsed && parsed.matches
          ? `${parsed.bad}: that path is in more than one place (${parsed.matches.join(", ")}): pass the absolute path of one`
          : "file" in parsed && parsed.file
            ? parsed.bad === "--workflow"
              ? `--workflow: ${parsed.file} is not a folder under ${parsed.base} (the worktree, as this process sees it): pass a folder under it holding workflow.yaml`
              : outsideHint(parsed.bad, parsed.file, parsed.base as string)
            : parsed.bad.startsWith("--then-") && !BAD_HINT[parsed.bad]
              ? "--then-append|--then-write <path> <text>: after a werkmeister step, followed by --then or the end; <path> a .md in the fixture workspace (no .git), an existing file for --then-append, a stage output, stages/<stage>/output/<name>.md (not pr-*), in an existing folder for --then-write; --then-append also takes workflow:workflow.yaml / workflow:stages/<name>.md"
              : (BAD_HINT[parsed.bad] ?? `${parsed.bad}: a file under the worktree`),
      );
    console.error(`${USAGE}\n${INIT_FIRST}`);
    process.exitCode = 2;
    return;
  }
  const {
    opts: { workflowIn, tty, ...opts },
    print,
    steps,
    anyway,
  } = parsed;
  let seed: ReturnType<typeof fixturePreset>;
  try {
    if (tty && !process.stdin.isTTY)
      throw new Error("--tty: stdin is not a terminal (in a container: `docker exec -it`)");
    if (workflowIn && !opts.workflow) throw new Error("--workflow-in needs --workflow");
    if (opts.macLoad && !opts.darwin) throw new Error("--mac-load needs --platform darwin");
    if (!opts.workflow && steps.some((s) => "append" in s && s.append.startsWith("workflow:")))
      throw new Error("--then-append workflow:<path> needs --workflow");
    if (opts.servicesFrom) {
      if (opts.services !== undefined) throw new Error("--services-from replaces --services");
      opts.services = servicesFrom(opts.servicesFrom.fragment, opts.servicesFrom.names);
    }
    seed = fixturePreset({ ...opts, daemon: undefined, jira: undefined, engine: undefined });
    for (const s of steps)
      if ("stop" in s && !opts.containers?.some((c) => c.feature === s.stop))
        throw new Error(`--then-stop ${s.stop}: no such feature in the --running file`);
    // Both shape the change --gate's PR file gates; without one they would go unexercised.
    if ((opts.change || opts.fragmentChange !== undefined) && !opts.gate)
      throw new Error("--change and --fragment-change need --gate");
    if (opts.staleCompose && opts.fragmentChange === undefined)
      throw new Error("--stale-compose needs --fragment-change");
    if ((opts.changeBase !== undefined || opts.changeBranch !== undefined) && !opts.change)
      throw new Error("--change-base and --change-branch need --change");
  } catch (e) {
    console.error((e as Error).message);
    console.error(`${USAGE}\n${INIT_FIRST}`);
    process.exitCode = 2;
    return;
  }
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "werkmeister-fixture-")));
  let daemon: FakeDaemon | null = null;
  let jira: FakeDaemon | null = null;
  let engine: FakeDaemon | null = null;
  // Its own short folder: a socket under macOS's long TMPDIR passes the 104-byte limit (EINVAL).
  const sockDir = opts.engine ? fs.mkdtempSync("/tmp/wfe-") : null;
  try {
    // Inside the try, so a fake that fails to start still closes the others and removes root.
    daemon = opts.daemon ? await startFakeDaemon() : null;
    jira = opts.jira ? await startFakeJira(opts.jiraStatuses) : null;
    engine = sockDir
      ? await startFakeEngine(
          path.join(sockDir, "e.sock"),
          FIXTURE_FEATURE,
          seed.workspaceServices ?? ["lib"],
        )
      : null;
    const fx = seedFixture(root, {
      ...seed,
      daemon: daemon?.url,
      jira: jira?.url,
      engine: engine?.url,
    });
    const env = {
      ...process.env,
      ...fx.env,
      // This build's own root, never one the shell exported (the main checkout's, say).
      WERKMEISTER_ROOT: path.resolve(path.dirname(process.argv[1] as string), ".."),
      [MAC_LOAD]: opts.darwin ? (opts.macLoad ?? "0") : undefined,
    };
    let code = 0;
    // compose.yml from the base fragment, then the branch's lands: a workspace inited before its change (SW-817).
    // --gate promises demo-lib running, and the gate re-runs its setup one-shot from compose.yml, which only init writes (SW-1367).
    const [first] = steps;
    const initFirst =
      Array.isArray(first) &&
      (first[0] === "workspace" || first[0] === "ws") &&
      first[1] === "init";
    if (fx.applyFragmentChange || (opts.gate && !initFirst)) {
      const setupEnv = { ...env, [MAC_LOAD]: undefined };
      code = await runStep(["workspace", "init", "--no-build"], fx.workspace, setupEnv, tty);
      if (code === 0) fx.applyFragmentChange?.();
    }
    for (const [n, step] of code === 0 ? steps.entries() : []) {
      if (code !== 0 && !anyway.has(n)) continue;
      // Close-out deletes the workspace folder; a later step runs from the fixture root (SW-1126).
      const cwd = fs.existsSync(fx.workspace) ? fx.workspace : fx.root;
      if ("stop" in step) {
        stopContainers(fx.dockerLog, step.stop);
        continue;
      }
      code = Array.isArray(step)
        ? await runStep(step, cwd, env, tty)
        : "append" in step
          ? append(step, fx)
          : write(step, fx);
      if (anyway.size) console.log(`--- exit ${code}: ${Object.values(step).join(" ")}`);
    }
    if (print.length && !restoreRecord(fx)) code ||= 1;
    for (const p of print) {
      const file = inside(printedWorkspace(fx.workspace), p);
      if (file) show(p, file);
      else process.stdout.write(`--- ${p}\n(outside the fixture workspace; not printed)\n`);
    }
    show("gh calls", fx.ghLog);
    show("docker calls", fx.dockerLog);
    if (daemon)
      process.stdout.write(
        `--- daemon calls\n${daemon.calls.map((c) => `${c}\n`).join("") || "(none)\n"}`,
      );
    if (jira)
      process.stdout.write(
        `--- jira calls\n${jira.calls.map((c) => `${c}\n`).join("") || "(none)\n"}`,
      );
    if (engine)
      process.stdout.write(
        `--- engine calls\n${engine.calls.map((c) => `${c}\n`).join("") || "(none)\n"}`,
      );
    process.exitCode = code;
  } finally {
    await daemon?.close();
    await jira?.close();
    await engine?.close();
    fs.rmSync(root, { recursive: true, force: true });
    if (sockDir) fs.rmSync(sockDir, { recursive: true, force: true });
  }
}
