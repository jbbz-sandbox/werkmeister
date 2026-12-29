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
  fixturePreset,
  printedWorkspace,
  seedFixture,
} from "werkmeister-core/fixture_workspace";
import { MAC_LOAD, macArgs } from "../lib/fixture_darwin.js";
import { servicesFrom } from "../lib/fixture_fragment.js";
import { withStandards } from "../lib/fixture_global_config.js";
import { BAD_HINT, outsideHint } from "../lib/fixture_hints.js";
import { parse } from "../lib/fixture_parse.js";
import { inside } from "../lib/fixture_paths.js";
import { restoreRecord } from "../lib/fixture_record.js";
import { append, show, write } from "../lib/fixture_steps.js";

const USAGE =
  "usage: with-fixture-workspace [--no-wait] [--help] [--gate] [--bare] [--daemon] [--exec-runs] [--merged] [--released] [--create-fails] [--tty] [--gh-mergeable MERGEABLE|CONFLICTING|UNKNOWN] [--gh-head <sha>|origin] [--gh-files <path>[,<path>]...] [--session] [--behind] [--slots-full] [--postmortem] [--workspace-repo] [--worktrees] [--jira] [--jira-statuses <name>[,<name>]...] [--engine] [--running <file>] [--queue <feature>[,<feature>]... | --queue <feature>:<waitedMin>[:<service>,...]]... [--issue <ref>] [--pr-field <key>=<value>]... [--pr-line '<key>: <value>']... [--workspace <file>] [--workspace-field <key>=<value>]... [--config <file>] [--services <file>] [--fragment <file>] [--change <path>] [--change-base <file>] [--change-branch <file>] [--fragment-change <file>] [--stale-compose] [--workflow <dir> [--workflow-in repo]] [--print <file>]... [<option --help lists>]... <werkmeister args> [--then <werkmeister args> | --then-anyway <werkmeister args> | --then-append <path> <text> | --then-write <path> <text>]...\n(fixture options come first: the first other argument starts the werkmeister args)";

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
              : (BAD_HINT[parsed.bad] ??
                `${parsed.bad}: a file under the worktree or the workspace`),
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
    const given = withStandards(opts, base);
    seed = fixturePreset({ ...given, daemon: undefined, jira: undefined, engine: undefined });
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
  // What `demo` has up at the start.
  const own = opts.engine
    ? (seed.workspaceServices ?? ["lib"]).map((s) => `${FIXTURE_FEATURE}-${s}`)
    : (seed.running ?? []);
  const ownRow = seed.containers?.some((c) => c.feature === FIXTURE_FEATURE);
  // The slot init gives `demo`: seedFixture leases the ones before it to the queued features that wait.
  const slot = 1 + (seed.queue ?? []).filter((q) => q.includes(":")).length;
  // A gate and a `demo` in --running need the Engine too: a service start asks it what is up (SW-1652). Not with
  // --slots-full, where `demo` holds no slot. In its own short folder: a socket under macOS's long TMPDIR passes the
  // 104-byte limit (EINVAL).
  const sockDir =
    opts.engine || ((own.length || ownRow) && !opts.slotsFull) ? fs.mkdtempSync("/tmp/wfe-") : null;
  try {
    // Inside the try, so a fake that fails to start still closes the others and removes root.
    daemon = opts.daemon ? await startFakeDaemon() : null;
    jira = opts.jira ? await startFakeJira(opts.jiraStatuses) : null;
    engine = sockDir
      ? await startFakeEngine(
          path.join(sockDir, "e.sock"),
          FIXTURE_FEATURE,
          path.join(root, "bin"),
          String(slot),
        )
      : null;
    const fx = seedFixture(root, {
      ...seed,
      running: own,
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
    if (engine && opts.engine)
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
