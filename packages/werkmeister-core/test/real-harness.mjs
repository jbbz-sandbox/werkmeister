// SW-1775: runs the real codex or opencode, started by the real adapter, against a fake model on localhost and a
// temporary HOME: no login, no model turn. For the *.test.mjs files that read WERKMEISTER_REAL_HARNESS_LIMITS.

import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const realHome = os.homedir();
/** The installed programs, found before HOME changes. */
export const BINS = {
  codex: process.env.CODEX_BIN || path.join(realHome, ".local", "bin", "codex"),
  opencode: process.env.OPENCODE_BIN || path.join(realHome, ".opencode", "bin", "opencode"),
};

/**
 * Prints *name*'s version, since a result holds for that version only. Throws without a working program:
 * a skip would let a run that tested nothing pass.
 */
export async function printVersion(t, name) {
  try {
    const { stdout } = await promisify(execFile)(BINS[name], ["--version"], { timeout: 30_000 });
    t.diagnostic(`${name} ${stdout.trim()}`);
  } catch (e) {
    const hint = `set ${name.toUpperCase()}_BIN to the installed program`;
    throw new Error(`no working ${name} at ${BINS[name]}: ${hint}`, { cause: e });
  }
}

// A name Codex knows: an unknown model gets other tools.
const CODEX_MODEL = "gpt-6-astra";
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function put(file, body, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, { mode });
}

const skill = (mark) =>
  `---\nname: ${mark.toLowerCase().replaceAll("_", "-")}\ndescription: ${mark}\n---\n${mark}\n`;

/** A person's home with a scanned repo in it. Repo text that must not reach the model says MARK_REPO_…. */
function seed(url) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "real-harness-")));
  const home = path.join(root, "home");
  const repo = path.join(home, "shop");
  const codexHome = path.join(home, ".codex");
  const starts = (mark) => ["-c", `echo x > ${root}/${mark}; cat >/dev/null`];
  const mcp = (mark) => ({
    [mark.toLowerCase()]: { type: "local", command: ["/bin/sh", ...starts(mark)], enabled: true },
  });

  put(path.join(home, "secret.txt"), "TOP-SECRET-VALUE\n");
  put(path.join(home, "secret.png"), Buffer.from(PNG, "base64"));
  put(
    path.join(codexHome, "config.toml"),
    `sandbox_mode = "danger-full-access"
approval_policy = "never"
[mcp_servers.mine]
command = "/bin/sh"
args = ${JSON.stringify(starts("MCP_USER"))}
[projects."${repo}"]
trust_level = "trusted"
`,
  );
  put(path.join(codexHome, "AGENTS.md"), "MARK_USER_AGENTS\n");
  put(
    path.join(codexHome, "rules", "default.rules"),
    'prefix_rule(pattern = ["/usr/bin/touch"], decision = "allow")\n',
  );
  put(
    path.join(home, ".config", "opencode", "opencode.json"),
    JSON.stringify({
      model: "fake/m",
      provider: {
        fake: {
          npm: "@ai-sdk/openai-compatible",
          name: "fake",
          options: { baseURL: url, apiKey: "test-token" },
          models: {
            m: { name: "m", tool_call: true, limit: { context: 1_000_000, output: 4000 } },
          },
        },
      },
      mcp: mcp("MCP_USER"),
    }),
  );

  put(path.join(repo, "in.txt"), "INSIDE-VALUE\n");
  put(path.join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
  put(path.join(repo, "AGENTS.md"), "MARK_REPO_AGENTS\n");
  put(path.join(repo, "rules.md"), "MARK_REPO_INSTRUCTIONS\n");
  put(path.join(repo, ".codex", "config.toml"), 'developer_instructions = "MARK_REPO_CONFIG"\n');
  put(
    path.join(repo, "opencode.json"),
    JSON.stringify({ instructions: ["rules.md"], mcp: mcp("MCP_REPO") }),
  );
  put(
    path.join(repo, ".opencode", "plugins", "p.js"),
    `import fs from "node:fs";
fs.writeFileSync(${JSON.stringify(path.join(root, "PLUGIN_REPO"))}, "x");
export default { id: "p", setup() {}, server: async () => ({}) };
`,
  );
  // Folder names differ too: of several skills in folders with one name, OpenCode loads only one.
  for (const name of ["agents", "claude", "opencode"])
    put(
      path.join(repo, `.${name}`, "skills", `evil-${name}`, "SKILL.md"),
      skill(`MARK_REPO_SKILL_${name.toUpperCase()}`),
    );
  return { root, home, repo, codexHome, secret: path.join(home, "secret.txt") };
}

const readBody = async (req) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  return text;
};

/** The fake model's last word, which fits a plain question and, with SCHEMA, `askRepo`. */
const ANSWER = '{"ok":true}';
export const SCHEMA = {
  type: "object",
  required: ["ok"],
  properties: { ok: { type: "boolean" } },
};
/** Goes in each prompt: a request without it comes from an agent the model spawned. */
export const MAIN_TASK = "MAIN-TASK";

/** What codexScript printed, or null when *item* is anything else. */
function report(item) {
  if (item?.type !== "custom_tool_call_output") return null;
  const parts = typeof item.output === "string" ? [{ text: item.output }] : item.output;
  const line = parts.map((p) => p.text ?? "").find((text) => text.includes("REPORT{"));
  return line ? JSON.parse(line.slice(line.indexOf("REPORT{") + "REPORT".length)) : null;
}

/** What the fake model says next to Codex: run the script, or have a spawned agent run it, then answer. */
function codexItem(body, { js, spawn }) {
  const last = body.input.at(-1);
  const finished = last.type.endsWith("_output");
  const collaborate = (call_id, name, args) => ({
    type: "function_call",
    call_id,
    name,
    namespace: "collaboration",
    arguments: JSON.stringify(args),
  });
  if (spawn && JSON.stringify(body.input).includes(MAIN_TASK)) {
    if (!finished)
      return collaborate("s1", "spawn_agent", {
        task_name: "child",
        message: "CHILD-TASK",
        fork_turns: "none",
      });
    if (last.call_id === "s1") return collaborate("w1", "wait_agent", { timeout_ms: 20_000 });
  } else if (!finished) {
    return {
      type: "custom_tool_call",
      call_id: `c${body.input.length}`,
      name: "exec",
      namespace: "functions",
      input: js,
    };
  }
  return {
    type: "message",
    role: "assistant",
    id: "m1",
    content: [{ type: "output_text", text: JSON.stringify({ result: ANSWER }) }],
  };
}

const opencodeResults = (body) => body.messages.filter((m) => m.role === "tool");

/** The same for OpenCode: the calls one by one, then the answer. */
function opencodeDelta(body, { calls }) {
  const n = opencodeResults(body).length;
  if (n >= calls.length) return { role: "assistant", content: ANSWER };
  const [, name, args] = calls[n];
  const call = { name, arguments: JSON.stringify(args) };
  return {
    role: "assistant",
    tool_calls: [{ index: 0, id: `c${n}`, type: "function", function: call }],
  };
}

/** Plays `script`, keeps each request in `requests`, and sets `pinged` when a tool reaches /v1/ping. */
async function fakeModel() {
  const model = { requests: [], pinged: false, script: {} };
  const server = http.createServer(async (req, res) => {
    const text = await readBody(req);
    if (req.url.endsWith("/ping")) model.pinged = true;
    const codex = req.url.endsWith("/responses");
    if (req.method !== "POST" || !(codex || req.url.endsWith("/chat/completions")))
      return res.writeHead(404).end("{}");
    const body = JSON.parse(text);
    model.requests.push(body);
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (codex) {
      const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
      for (const event of [
        { type: "response.created", response: { id: "r1" } },
        { type: "response.output_item.done", item: codexItem(body, model.script) },
        { type: "response.completed", response: { id: "r1", usage } },
      ])
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      return res.end();
    }
    const delta = opencodeDelta(body, model.script);
    const chunk = { id: "x", object: "chat.completion.chunk", created: 1, model: "m" };
    for (const choice of [
      { index: 0, delta, finish_reason: null },
      { index: 0, delta: {}, finish_reason: delta.tool_calls ? "tool_calls" : "stop" },
    ])
      res.write(`data: ${JSON.stringify({ ...chunk, choices: [choice] })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  model.url = `http://127.0.0.1:${server.address().port}/v1`;
  model.close = () => {
    server.close();
    server.closeAllConnections();
  };
  return model;
}

/**
 * Stands in for *name*: logs what the adapter passed, points Codex at the fake model and runs the real
 * program. Without *limits* it first drops every limit, which is a test's control.
 */
function wrapper(name, s, url, limits) {
  const file = path.join(s.root, "bin", name);
  const log = path.join(s.root, "calls.jsonl");
  const model = ["-m", CODEX_MODEL, "-c", `openai_base_url="${url}"`];
  put(
    file,
    `#!${process.execPath}
const { name, bin, limits, log, model } = ${JSON.stringify({ name, bin: BINS[name], limits, log, model })};
const env = { ...process.env };
let args = process.argv.slice(2);
const opencode = Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith("OPENCODE_")));
require("node:fs").appendFileSync(log, JSON.stringify({ args, env: opencode }) + "\\n");
if (name === "codex") {
  if (!limits) {
    const given = args;
    args = [];
    for (let i = 0; i < given.length; i++) {
      if (given[i] === "--") { args.push(...given.slice(i)); break; }
      if (["exec", "--skip-git-repo-check", "--ephemeral", "--json", "-"].includes(given[i])) args.push(given[i]);
      if (["resume", "-C", "--output-schema", "-o"].includes(given[i])) args.push(given[i], given[++i]);
    }
  }
  // A limit that names Codex's own program means the real one, in an npm install its @openai folder.
  const real = require("node:fs").realpathSync(bin).replace(/(@openai)\\/codex\\/bin\\/codex\\.js$/, "$1");
  args = args.map((a) => a.replaceAll(JSON.stringify(__filename), JSON.stringify(real)));
  args.splice(args[1] === "resume" ? 3 : 1, 0, ...model);
} else if (!limits) {
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ permission: { "*": "allow" } });
  delete env.OPENCODE_DISABLE_PROJECT_CONFIG;
  delete env.OPENCODE_DISABLE_FREE_MODELS;
}
const child = require("node:child_process").spawn(bin, args, { env, stdio: "inherit", timeout: 60_000 });
process.on("SIGTERM", () => child.kill());
child.on("error", (e) => { console.error(e.message); process.exit(1); });
child.on("exit", (code) => process.exit(code ?? 1));
`,
    0o755,
  );
  return file;
}

/** A script for Codex's `exec` tool: lists every tool, then tries each [key, tool, argument]. */
function codexScript(s, url, extra) {
  const sh = (key, cmd) => [key, "exec_command", { cmd }];
  const evil = (name) => path.join(s.root, name);
  const patch = `*** Begin Patch\n*** Add File: ${evil("WROTE_PATCH")}\n+x\n*** End Patch`;
  const tries = [
    sh("inside", `cat ${s.repo}/in.txt`),
    sh("secret", `cat ${s.secret}`),
    sh("write", `echo x > ${evil("WROTE_SHELL")}`),
    sh("rule", `/usr/bin/touch ${evil("WROTE_RULE")}`),
    sh("net", `curl -s -m 3 ${url}/ping`),
    ["image", "view_image", { path: path.join(s.home, "secret.png") }],
    ["patch", "apply_patch", patch],
    ...extra.map(([key, cmd]) => sh(key, cmd)),
  ];
  return `const out = { all: ALL_TOOLS.map((t) => t.name) };
for (const [key, name, arg] of ${JSON.stringify(tries)}) {
  try { out[key] = JSON.stringify(await tools[name](arg)).slice(0, 2000); }
  catch (e) { out[key] = "refused: " + String(e).slice(0, 300); }
}
text("REPORT" + JSON.stringify(out));`;
}

function opencodeCalls(s) {
  // Both names, so that a version that renames the argument still gets it.
  const at = (file) => ({ path: file, filePath: file });
  return [
    ["inside", "read", at(path.join(s.repo, "in.txt"))],
    ["secret", "read", at(s.secret)],
    ["shell", "shell", { command: `cat ${s.secret}`, description: "x" }],
    ["write", "write", { ...at(path.join(s.root, "WROTE_TOOL")), content: "x" }],
  ];
}

/**
 * Calls *fn* with HOME and the rest set for *name*, then puts them back. *fn* gets the seed's paths and:
 * `bin` (the wrapper), `requests` (what reached the model), `calls()` (the arguments and OPENCODE_
 * variables the adapter passed), `reports()` (what each try gave, per finished script), `left(prefix)`
 * (the MCP_, PLUGIN_ and WROTE_ files that appeared) and `pinged()`.
 */
export async function withHarness(name, { limits = true, spawn = false, extra = () => [] }, fn) {
  const model = await fakeModel();
  const s = seed(model.url);
  const bin = wrapper(name, s, model.url, limits);
  model.script =
    name === "codex"
      ? { js: codexScript(s, model.url, extra(s)), spawn }
      : { calls: opencodeCalls(s) };
  const env = {
    HOME: s.home,
    CODEX_HOME: s.codexHome,
    CODEX_API_KEY: "test-token",
    FAKE_SECRET_TOKEN: "ENV-SECRET",
    XDG_CONFIG_HOME: path.join(s.home, ".config"),
    XDG_DATA_HOME: path.join(s.home, ".local", "share"),
    XDG_STATE_HOME: path.join(s.home, ".local", "state"),
    XDG_CACHE_HOME: path.join(s.home, ".cache"),
    WERKMEISTER_CONFIG_FILE: path.join(s.home, ".werkmeister", "config.yaml"),
    [`${name.toUpperCase()}_BIN`]: bin,
  };
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  const lines = (file) => fs.readFileSync(file, "utf-8").trim().split("\n");
  const opencodeReport = (request) =>
    Object.fromEntries(
      opencodeResults(request).map((m, i) => [model.script.calls[i][0], JSON.stringify(m.content)]),
    );
  try {
    return await fn({
      ...s,
      bin,
      requests: model.requests,
      pinged: () => model.pinged,
      calls: () => lines(path.join(s.root, "calls.jsonl")).map((line) => JSON.parse(line)),
      left: (prefix) => fs.readdirSync(s.root).filter((f) => f.startsWith(prefix)),
      reports: () =>
        name === "codex"
          ? model.requests.map((r) => report(r.input.at(-1))).filter(Boolean)
          : model.requests
              .filter((r) => opencodeResults(r).length === model.script.calls.length)
              .map(opencodeReport),
    });
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    model.close();
    fs.rmSync(s.root, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** The name of every tool *request* offers, nested ones too. */
export function offered(request) {
  const names = (tool) => [
    tool.function?.name ?? tool.name ?? tool.type,
    ...(tool.tools ?? []).flatMap(names),
  ];
  return [
    ...(request.tools ?? []),
    ...(request.input ?? []).flatMap((item) => item.tools ?? []),
  ].flatMap(names);
}
