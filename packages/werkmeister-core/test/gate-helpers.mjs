// Gate test helpers shared by pr-lifecycle.test.mjs and the per-ticket test/gate-*.test.mjs files (SW-1248):
// a temp ICM workspace, a stubbed `deps` seam (git, gh, docker, HTTP, tracker) and the runGate/openPrs wrappers.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { dotDir } from "../dist/config.js";
import { resolveIssueStatuses } from "../dist/issue_status.js";
import { openPrs, readPrFiles, runGate } from "../dist/pr_lifecycle.js";
import { TEMP_HOME_SCRIPT } from "../dist/temp_home.js";
import { withSandboxHome } from "./fixtures.mjs";

// The host-load wait tests need it to wait; a caller exporting it for a quick run would skip it (SW-425).
delete process.env.WERKMEISTER_NO_WAIT;
// A status pass over finished checks logs ci.result (SW-1172): under a temp HOME, never the runner's real ~/.werkmeister.
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "pr-life-home-"));

export const PASS_BODY = "## Acceptance\n| criterion | result |\n|---|---|\n| works | PASS |\n";

export function prFile({ status = "approved", body = PASS_BODY, extra = "" } = {}) {
  return `---\nrepo: o/app\nbranch: me/ws\nbase: main\nstatus: ${status}\n${extra}---\n# feat: the title\n\n${body}`;
}

/** A temp ICM workspace: stages 01_research (done), 02_implement (exercise.md), 03_propose. */
export function icmWorkspace({
  files = { app: prFile() },
  exercise = "| smoke | PASS |\n",
  researchDone = true,
  postmortem = "Problems: none\n",
  codeDir = false,
} = {}) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "pr-life-"));
  // The workspace root is a record worktree; the gate fails a folder with no .git (SW-1309).
  fs.mkdirSync(path.join(ws, ".git"));
  const out = (d) => path.join(ws, "stages", d, "output");
  for (const d of ["01_research", "02_implement", "03_propose"])
    fs.mkdirSync(out(d), { recursive: true });
  if (researchDone) fs.writeFileSync(path.join(out("01_research"), "decisions.md"), "x");
  if (exercise !== null) fs.writeFileSync(path.join(out("02_implement"), "exercise.md"), exercise);
  for (const [dir, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(out("03_propose"), `pr-${dir}.md`), text);
    // A PR file must name one of the workspace's worktrees: a folder directly in it holding a .git (SW-1300).
    const worktree = /^worktree: *(\S+)$/m.exec(text)?.[1] ?? dir;
    if (worktree === path.basename(worktree) && worktree !== "..")
      fs.mkdirSync(path.join(ws, codeDir ? "code" : "", worktree, ".git"), { recursive: true });
  }
  fs.mkdirSync(dotDir(ws), { recursive: true });
  fs.writeFileSync(
    path.join(dotDir(ws), "workspace.yml"),
    "feature: feat\nservices: api,lib\nissue_id: o/app#7\nwork_type: feature\n",
  );
  fs.writeFileSync(path.join(ws, ".env"), "FEATURE=feat\nSANDBOX_SLOT=1\n");
  if (postmortem !== null) fs.writeFileSync(path.join(ws, "postmortem.md"), postmortem);
  return ws;
}

/** Stub `run`: the first [pattern, result] whose pattern matches `bin args…` wins; records every call. */
export function stubRun(table) {
  const calls = [];
  const raw = [];
  const run = async (bin, args) => {
    raw.push([bin, ...args].join(" "));
    const line = [bin, ...bare(args)].join(" ");
    calls.push(line);
    for (const [re, res] of table)
      if (re.test(line)) return { stdout: "", stderr: "", code: 0, ...res };
    // The origin the PR file's `repo: o/app` must match (SW-194).
    const origin = /remote get-url origin$/.test(line) ? "git@github.com:o/app.git\n" : "";
    return { stdout: origin, stderr: "", code: 0 };
  };
  return { run, calls, raw };
}

// SW-329 wraps each gate exec in the inline temp-HOME script, SW-1552 that in the stdin guard, and SW-1101 sets TURBO_RUN_SUMMARY; matchers read the bare `sh -c <cmd>`.
export function bare(args) {
  const i = args.indexOf(TEMP_HOME_SCRIPT);
  if (i < 0) return args;
  const head = args
    .slice(0, i - 4)
    .filter(
      (a, j, all) =>
        a !== "-i" && a !== "TURBO_RUN_SUMMARY=true" && all[j + 1] !== "TURBO_RUN_SUMMARY=true",
    );
  const tail = args.slice(i + 4);
  // A test row's `timeout -k <k> <n>` (SW-1338): T3–T5 in gate-timeout.test.mjs read it from `raw`.
  return [...head, ...(tail[0] === "timeout" ? tail.slice(4) : tail)];
}

export const REGISTRY = {
  services: {
    api: { type: "api", port_offset: 2, health_endpoint: "/health", test: "npm test -w api" },
    lib: { type: "library", port_offset: 3 },
  },
  repos: {
    app: {
      services: ["api", "lib"],
      path_mappings: { "apps/api": "api", "packages/lib": "lib" },
      no_service_paths: ["docs", ".changeset/", "README.md"],
      ship: "tag",
      release_tag: "v*",
      release_check: "npx changeset status",
    },
  },
};

export function deps(table, over = {}) {
  const r = stubRun([[/^docker ps/, { stdout: "feat-api\nfeat-lib\n" }], ...table]);
  const stopped = [];
  const stoppedBy = [];
  const started = [];
  return {
    calls: r.calls,
    raw: r.raw,
    stopped,
    stoppedBy,
    started,
    run: r.run,
    probe: async () => ({ ok: true, detail: "HTTP 200" }),
    services: REGISTRY.services,
    archetypes: {},
    repos: REGISTRY.repos,
    tracker: {
      fetchIssue: async () => ({ ref: "o/app#7", status: "OPEN" }),
      updateIssue: async () => {},
    },
    statuses: resolveIssueStatuses({ in_review: "Peer Review" }, "github"),
    commitRecord: async () => ({ ok: true, message: "record pushed" }),
    checkRemovable: async () => {},
    remove: async () => ({ output: "removed" }),
    terminals: async () => [],
    sourceOf: async () => "/src/app",
    session: async () => ({}),
    sessionBusy: async () => false,
    branchRegistry: () => null,
    syncRegistry: () => {
      throw new Error("unexpected registry sync");
    },
    runningServices: () => [],
    stop: async (ws, by) => {
      stopped.push(ws);
      stoppedBy.push(by);
      return "containers stopped";
    },
    prWatch: () => ({
      kind: "launchd",
      installed: true,
      current: true,
      where: "/p",
      logFile: "/l",
    }),
    reapIdle: async () => ({ lines: [] }),
    startService: async (_ws, feature, service, composeName) => {
      started.push(`${feature}-${service}`);
      r.calls.push(`start ${feature}-${service} from ${composeName ?? "compose.yml"}`);
    },
    gateCompose: () => [],
    portHolders: async () => [],
    hostLoad: () => ({ load: [0.5, 0.5, 0.5], cores: 4 }),
    vmLoad: async () => ({ load: [0.5, 0.5, 0.5], cores: 4 }),
    hostMemory: () => ({ free: 8 * 2 ** 30, total: 16 * 2 ** 30 }),
    sleep: async () => {},
    ...over,
  };
}

export const clean = (ws) => fs.rmSync(ws, { recursive: true, force: true });
// The baseline check reads ports.yaml for host ports; CI has no ~/.werkmeister.
export const gate = (ws, d) => withSandboxHome(() => runGate(ws, readPrFiles(ws)[0], d));
export const open = (ws, d) => withSandboxHome(() => openPrs(ws, undefined, d));
export const failed = (g) => g.checks.filter((c) => !c.ok).map((c) => c.name);

export const DIFF_API = [
  /git -C \S+ diff --name-only origin\/main\.\.\.HEAD/,
  { stdout: "apps/api/x.ts\n" },
];

/** A host whose 1-min load reads *loads* in turn (the last one repeats), on 4 cores: limit 8. */
export const plentyMemory = () => ({ free: 8 * 2 ** 30, total: 16 * 2 ** 30 });

export function loaded(loads) {
  const slept = [];
  let i = 0;
  const read = () => {
    const l = loads[Math.min(i++, loads.length - 1)];
    return { load: [l, l, l], cores: 4 };
  };
  return {
    slept,
    hostLoad: read,
    vmLoad: async () => read(), // the Docker VM, read in place of hostLoad on macOS and Windows (SW-888)
    hostMemory: plentyMemory,
    sleep: async (ms) => {
      slept.push(ms);
    },
  };
}
export const testRow = (g) => g.checks.find((c) => c.name === "test api");

/** Answer the calls matching *re* with *results* in turn (the last repeats), before *d*'s own table. */
export function answer(d, re, results) {
  const run = d.run;
  let i = 0;
  d.run = async (bin, args) => {
    const line = [bin, ...bare(args)].join(" ");
    if (!re.test(line)) return run(bin, args);
    d.calls.push(line);
    return { stdout: "", stderr: "", code: 0, ...results[Math.min(i++, results.length - 1)] };
  };
  return d;
}
export const API_EXEC = /^docker exec feat-api sh -c npm test -w api$/;

export const VITEST_RPC_TIMEOUT = [
  " Test Files  96 passed (96)",
  "      Tests  744 passed | 2 skipped (746)",
  "     Errors  1 error",
  'Error: [vitest-worker]: Timeout calling "onTaskUpdate"',
  " ❯ Object.onTimeoutError …/vitest@3.2.7/dist/chunks/rpc.-pEldfrD.js:53:10",
].join("\n");
