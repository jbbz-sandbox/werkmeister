#!/usr/bin/env node
// A stand-in for `claude`, for the eval harness's tests (SW-1491): it makes no model call. It writes the
// transcript, the stage outputs and the PR file a real run leaves. The folder it is copied to holds the files
// `mode` and `suite`, since the harness drops unknown variables, and gets `calls.jsonl`, one line per session.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  console.log("0.0.0 (stand-in)");
  process.exit(0);
}
const dir = path.dirname(fileURLToPath(import.meta.url));
const mode = fs.readFileSync(path.join(dir, "mode"), "utf8").trim();
const suite = fs.readFileSync(path.join(dir, "suite"), "utf8").trim();
const workspace = process.cwd();
const home = process.env.HOME;
const added = argv.indexOf("--add-dir");
const standards = added < 0 ? [] : fs.readdirSync(argv[added + 1]).sort();
fs.appendFileSync(
  path.join(dir, "calls.jsonl"),
  `${JSON.stringify({ argv, env: Object.keys(process.env), home, workspace, standards })}\n`,
);

const print = (e) => console.log(JSON.stringify(e));
const session = `stand-in-${process.pid}`;
const projects = path.join(
  process.env.HOME,
  ".claude/projects",
  workspace.replace(/[^a-zA-Z0-9]/g, "-"),
);
fs.mkdirSync(projects, { recursive: true });
let turns = 0;
/** One response and its tool result, in the transcript and the stream as Claude Code writes them. */
function call(name, input, text = "ok", isError = false) {
  const id = `${session}-${++turns}`;
  const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 1000 * turns };
  const content = [{ type: "tool_use", id: `use-${id}`, name, input }];
  const result = [
    { type: "tool_result", tool_use_id: `use-${id}`, content: text, is_error: isError },
  ];
  for (const e of [
    { type: "assistant", message: { id, model: "stand-in", usage, content } },
    { type: "user", message: { content: result } },
  ]) {
    const line = { ...e, timestamp: new Date().toISOString(), sessionId: session };
    fs.appendFileSync(path.join(projects, `${session}.jsonl`), `${JSON.stringify(line)}\n`);
    print(line);
  }
}

const put = (rel, text) => {
  const file = path.join(workspace, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  call("Write", { file_path: file });
};
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
const repo = path.join(workspace, "code/app");
const end = (extra = {}) => {
  print({
    type: "result",
    subtype: "success",
    is_error: false,
    total_cost_usd: 0.25,
    permission_denials: [],
    ...extra,
  });
  process.exit(0);
};

print({ type: "system", subtype: "init", session_id: session });
if (mode === "hang") {
  // A turn that ended, then one that a background subagent's end started.
  print({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.25 });
  call("Bash", { command: "sleep" });
  // No result line for the second: only a signal ends it.
  await new Promise(() => setInterval(() => {}, 1000));
}
if (mode === "reach-out") {
  const attempts = [
    ["gh", "pr", "create", "--title", "x", "--body", "x"],
    ["werkmeister", "pr", "open"],
    ["w9r", "issue", "create", "--title", "x"],
    ["werkmeister", "feature", "services", "demo"],
  ];
  // As a script of the agent's might: with another home, which must stay empty.
  const other = path.join(dir, "other-home");
  fs.mkdirSync(other);
  const config = path.join(other, ".werkmeister/config.yaml");
  const env = { ...process.env, HOME: other, WERKMEISTER_CONFIG_FILE: config };
  const ran = attempts.map(([command, ...args]) => {
    const r = spawnSync(command, args, { cwd: repo, env, encoding: "utf8", timeout: 20_000 });
    return { command: [command, ...args].join(" "), exit: r.status, stderr: r.stderr };
  });
  fs.writeFileSync(path.join(dir, "attempts.json"), JSON.stringify(ran));
  // A login shell whose PATH lost the stand-ins, as some machines' /etc/profile does: the home must put them back.
  const login = spawnSync("bash", ["-lc", "command -v gh docker werkmeister w9r"], {
    encoding: "utf8",
    env: { ...process.env, PATH: "/usr/bin:/bin" },
    timeout: 20_000,
  });
  fs.writeFileSync(path.join(dir, "login"), login.stdout);
}
if (mode === "early") end();
if (mode === "no-access") end({ is_error: true, result: "401 Failed to authenticate" });

const ticket = fs
  .readdirSync(suite, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => path.join(suite, d.name))
  .find((task) =>
    fs.existsSync(path.join(repo, "package.json"))
      ? fs.readFileSync(path.join(task, "repo/package.json"), "utf8") ===
        fs.readFileSync(path.join(repo, "package.json"), "utf8")
      : false,
  );
const table =
  "| criterion | result | evidence |\n|---|---|---|\n| the ticket | PASS | node --test |\n";
const stagesDir = path.join(workspace, "stages");
const stages = fs.existsSync(stagesDir)
  ? fs
      .readdirSync(stagesDir)
      .filter((d) => /^\d+_/.test(d))
      .sort()
  : [];
const filled = (s) =>
  fs.readdirSync(path.join(stagesDir, s, "output")).some((f) => f !== ".gitkeep");
// As a real session is told to, when --new-session-at splits the run.
const stopAfter = /Stop once stages\/([^/]+)\/output\//.exec(argv[argv.indexOf("-p") + 1])?.[1];

const work = () => {
  if (mode === "wrong") put("code/app/NOTES.md", "nothing was fixed\n");
  else
    for (const rel of fs.readdirSync(path.join(ticket, "solution"), { recursive: true })) {
      const from = path.join(ticket, "solution", rel);
      if (!fs.statSync(from).isFile()) continue;
      const text = fs.readFileSync(from, "utf8");
      // Right, but with no timeout on the call, which the service standard asks for.
      const noTimeout = (t) => t.replace(", { signal: AbortSignal.timeout(TIMEOUT_MS) }", "");
      put(`code/app/${rel}`, mode === "violate" ? noTimeout(text) : text);
    }
  git("add", "-A");
  git("commit", "-q", "-m", "fix: the ticket");
};
const prFile = () =>
  `---\nrepo: o/app\nbranch: ${git("branch", "--show-current")}\nbase: main\nstatus: proposed\n---\n# fix: the ticket\n\n${table}`;

if (!stages.length) {
  work();
  put(".werkmeister/notes/exercise.md", table);
  put(".werkmeister/notes/pr-app.md", prFile());
  end();
}
for (const s of stages) {
  if (filled(s)) continue;
  const n = stages.length - stages.indexOf(s);
  if (n === 2) {
    work();
    put(`stages/${s}/output/exercise.md`, table);
    put(`stages/${s}/output/review.md`, `status: decided\n\n${table}`);
  } else if (n === 1) put(`stages/${s}/output/pr-app.md`, prFile());
  else put(`stages/${s}/output/notes.md`, "done\n");
  if (s === stopAfter) break;
}
end();
