// SW-1207: a real-claude probe under with-temp-home was "Not logged in". --claude-token logs in only the
// `claude` on PATH, with the caller's token, and keeps the temp HOME for it and all it starts; claude-probe reads its JSON.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { loadServices } from "../dist/config.js";
import { buildSandboxContextMd } from "../dist/harness/claude/claude_md.js";
import { workspaceDenyRules } from "../dist/harness/claude/hooks_gen.js";
import { HOST_SCRIPT_RULE } from "../dist/pr_rules.js";
import { templateFor } from "../dist/strategies/icm_templates.js";
import { claudeProbe, writeClaudeProbe, writeTempHomeWrapper } from "../dist/temp_home.js";
import { withSandboxHome } from "./fixtures.mjs";

process.env.WERKMEISTER_NO_WAIT = "1";
const TOKEN = "sk-ant-oat01-test-token";

/** A workspace root with both scripts, a stub bin dir, and a stand-in for the caller's real HOME. */
function setup(stubs) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "claude-token-"));
  const stub = path.join(root, "stub");
  const realHome = path.join(root, "real-home");
  fs.mkdirSync(stub);
  fs.mkdirSync(realHome);
  // No item, as security says when there is none: a no-token test on a mac never reads the real Keychain (SW-1497).
  for (const [name, body] of Object.entries({ security: "exit 44", ...stubs }))
    fs.writeFileSync(path.join(stub, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const env = {
    ...process.env,
    HOME: realHome,
    PATH: `${stub}:${process.env.PATH}`,
    CLAUDE_CODE_OAUTH_TOKEN: TOKEN,
  };
  return {
    root,
    realHome,
    env,
    wrapper: writeTempHomeWrapper(root),
    probe: writeClaudeProbe(root),
    done: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

// Each stub prints its HOME and the token it sees, and writes a file under its HOME.
const SEES = (name) =>
  `printf "${name} home=%s token=%s\\n" "$HOME" "\${CLAUDE_CODE_OAUTH_TOKEN:-}"; touch "$HOME/${name}-file"`;

test("--claude-token: only claude gets the token; it, what it starts and every other command keep the temp HOME", () => {
  const s = setup({
    claude: `${SEES("claude")}; sh -c '${SEES("tool").replaceAll("'", "'\\''")}'`,
    other: `${SEES("other")}; printf "temp %s\\n" "$WERKMEISTER_TEMP_HOME"; { env | grep -q "${TOKEN}" && echo LEAK; true; }`,
  });
  try {
    const r = spawnSync(s.wrapper, ["--claude-token", "--no-wait", "sh", "-c", "claude && other"], {
      encoding: "utf8",
      env: s.env,
    });
    assert.equal(r.status, 0, r.stderr);
    const tmp = r.stdout.match(/^temp (.+)$/m)?.[1];
    assert.ok(tmp, `the stubs ran: ${r.stdout}`);
    assert.notEqual(tmp, s.realHome);
    assert.match(r.stdout, new RegExp(`^claude home=${tmp} token=${TOKEN}$`, "m"));
    // A command claude starts (a Bash tool call, a hook) inherits the temp HOME, never the caller's.
    assert.match(r.stdout, new RegExp(`^tool home=${tmp} token=${TOKEN}$`, "m"));
    assert.match(r.stdout, new RegExp(`^other home=${tmp} token=$`, "m"));
    assert.doesNotMatch(
      r.stdout,
      /^LEAK$/m,
      "the token is in no other command's env, under any name",
    );
    assert.deepEqual(fs.readdirSync(s.realHome), [], "nothing written to the caller's HOME");
    assert.ok(!fs.existsSync(tmp), `${tmp} removed after exit`);
  } finally {
    s.done();
  }
});

test("without the flag, claude gets no token, whatever the caller exported", () => {
  const s = setup({ claude: SEES("claude") });
  try {
    const r = spawnSync(s.wrapper, ["--no-wait", "claude"], { encoding: "utf8", env: s.env });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^claude home=\S+ token=$/m);
  } finally {
    s.done();
  }
});

test("a with-temp-home nested under --claude-token, without it, logs nothing in", () => {
  const s = setup({ claude: SEES("claude") });
  try {
    const r = spawnSync(
      s.wrapper,
      ["--claude-token", "--no-wait", s.wrapper, "--no-wait", "sh", "-c", "claude; echo ran"],
      { encoding: "utf8", env: s.env },
    );
    assert.match(r.stdout, /^ran$/m, "the inner command ran");
    assert.doesNotMatch(r.stdout, new RegExp(TOKEN), "the inner claude never saw the token");
  } finally {
    s.done();
  }
});

test("--claude-token is read only first, and needs a token and a claude on PATH", () => {
  const s = setup({ claude: "true" });
  try {
    const late = spawnSync(s.wrapper, ["--no-wait", "--claude-token", "true"], {
      encoding: "utf8",
      env: s.env,
    });
    // Taken as the command (127 under macOS sh; Linux's setsid rejects it as its own option), so `true` never runs.
    assert.notEqual(late.status, 0, "taken as the command, not a flag");
    const noToken = spawnSync(s.wrapper, ["--claude-token", "--no-wait", "true"], {
      encoding: "utf8",
      env: { ...s.env, CLAUDE_CODE_OAUTH_TOKEN: "", CLAUDECODE: "" },
    });
    assert.equal(noToken.status, 2);
    assert.match(noToken.stderr, /--claude-token: export CLAUDE_CODE_OAUTH_TOKEN first/);
    assert.doesNotMatch(noToken.stderr, /own terminal/);
    const noClaude = spawnSync(s.wrapper, ["--claude-token", "--no-wait", "true"], {
      encoding: "utf8",
      env: { ...s.env, PATH: "/usr/bin:/bin" },
    });
    assert.equal(noClaude.status, 2);
    assert.match(noClaude.stderr, /--claude-token: no claude on PATH/);
  } finally {
    s.done();
  }
});

// SW-1325: a `!` run inside the agent's session (CLAUDECODE=1, no token) read as "export a token", not "use your own terminal".
test("--claude-token with no token inside a Claude session says to run it from your own terminal, not with !", () => {
  const s = setup({ claude: "true" });
  try {
    const r = spawnSync(s.wrapper, ["--claude-token", "--no-wait", "sh", "-c", "echo ran"], {
      encoding: "utf8",
      env: { ...s.env, CLAUDE_CODE_OAUTH_TOKEN: "", CLAUDECODE: "1" },
    });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--claude-token: export CLAUDE_CODE_OAUTH_TOKEN first/);
    assert.match(
      r.stderr,
      /run it from your own terminal with CLAUDE_CODE_OAUTH_TOKEN exported, not with ! in a Claude session/,
    );
    assert.equal(r.stdout, "", "the command never ran");
  } finally {
    s.done();
  }
});

// SW-1392: a person's run stopped three times on the bare "export it first", from a zsh assignment without export.
test("--claude-token with no token outside a Claude session names the likely cause and the one-line form", () => {
  const s = setup({ claude: "true" });
  try {
    const r = spawnSync(s.wrapper, ["--claude-token", "--no-wait", "sh", "-c", "echo ran"], {
      encoding: "utf8",
      env: { ...s.env, CLAUDE_CODE_OAUTH_TOKEN: "", CLAUDECODE: "" },
    });
    assert.equal(r.status, 2);
    assert.match(
      r.stderr,
      /CLAUDE_CODE_OAUTH_TOKEN is empty in this process: a zsh assignment without export does not reach it/,
    );
    assert.ok(r.stderr.includes('CLAUDE_CODE_OAUTH_TOKEN="$(pbpaste)" sh <script>'), r.stderr);
    assert.equal(r.stdout, "", "the command never ran");
  } finally {
    s.done();
  }
});

/** Run claude-probe against a stub claude that prints *body* on stdout and noise on stderr. */
function probe(body, { underWrapper = true, argv = ["--model", "haiku", "Say ok."] } = {}) {
  const s = setup({
    claude: `printf '%s\\n' "$*" > "$ARGS_FILE"; echo "warning: noise" >&2; cat "$BODY_FILE"`,
  });
  try {
    const bodyFile = path.join(s.root, "body");
    const argsFile = path.join(s.root, "args");
    fs.writeFileSync(bodyFile, body);
    const env = { ...s.env, BODY_FILE: bodyFile, ARGS_FILE: argsFile };
    if (underWrapper) env.WERKMEISTER_CLAUDE_TOKEN_FILE = "/token";
    else delete env.WERKMEISTER_CLAUDE_TOKEN_FILE;
    const r = spawnSync(s.probe, argv, {
      encoding: "utf8",
      env,
      cwd: s.realHome,
    });
    const args = fs.existsSync(argsFile) ? fs.readFileSync(argsFile, "utf8").trim() : null;
    return { ...r, args };
  } finally {
    s.done();
  }
}

test("claude-probe parses what a naive echo | jq choked on: escapes, stderr noise, repeated denials", () => {
  const body = JSON.stringify({
    is_error: false,
    num_turns: 3,
    result: 'line1\nline2 "quoted" \\ tab\there',
    permission_denials: [
      {
        tool_name: "Bash",
        tool_input: { command: "werkmeister feature up --service app\nsecond" },
      },
      { tool_name: "Bash", tool_input: { command: "werkmeister feature up --service app" } },
      { tool_name: "Write", tool_input: { file_path: "/x" } },
    ],
  });
  const r = probe(body);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.args, "-p --output-format json --strict-mcp-config --model haiku Say ok.");
  assert.equal(
    r.stdout,
    [
      "is_error: false",
      "num_turns: 3",
      'result: line1 line2 "quoted" \\ tab here',
      "denials: 2",
      "denied: Bash: werkmeister feature up --service app",
      "denied: Write",
      "",
    ].join("\n"),
  );
  assert.match(r.stderr, /warning: noise/, "claude's stderr passes through, outside the JSON");
});

test("claude-probe fails on Not logged in, and says so", () => {
  const r = probe(
    JSON.stringify({
      is_error: true,
      subtype: "success",
      num_turns: 1,
      result: "Not logged in · Please run /login",
      permission_denials: [],
    }),
  );
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^is_error: true$/m);
  assert.match(r.stdout, /^result: Not logged in · Please run \/login$/m);
});

test("claude-probe fails on output that is not JSON, never reading it as nothing denied", () => {
  const r = probe("Error: something broke\n");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /claude printed no JSON result \(exit 0\):\nError: something broke/);
  assert.doesNotMatch(r.stdout, /^denials:/m);
});

test("claude-probe prints denials: 0 for a clean run, so ^denied: matches only a real denial (SW-1483)", () => {
  const r = probe(JSON.stringify({ is_error: false, num_turns: 1, result: "ok" }));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^denials: 0$/m);
  assert.doesNotMatch(r.stdout, /^denied:/m);
});

const CLEAN = JSON.stringify({ is_error: false, num_turns: 2, result: "ok" });
const DENIED = JSON.stringify({
  is_error: false,
  num_turns: 2,
  result: "no",
  permission_denials: [{ tool_name: "Bash", tool_input: { command: "werkmeister issue create" } }],
});

test("claude-probe --expect grades the run itself: PASS exit 0 on a match, FAIL exit 1 on a mismatch (SW-1483)", () => {
  for (const [expect, body, status, verdict] of [
    ["allowed", CLEAN, 0, /^PASS: expected allowed, got allowed$/m],
    ["denied", DENIED, 0, /^PASS: expected denied, got denied$/m],
    ["denied", CLEAN, 1, /^FAIL: expected denied, got allowed$/m],
    ["allowed", DENIED, 1, /^FAIL: expected allowed, got denied$/m],
  ]) {
    const r = probe(body, { argv: ["--expect", expect, "--model", "haiku", "Say ok."] });
    assert.equal(r.status, status, `${expect}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, verdict);
    assert.equal(
      r.args,
      "-p --output-format json --strict-mcp-config --model haiku Say ok.",
      "--expect is not passed to claude",
    );
  }
});

test("claude-probe --expect fails, exit 1, on a probe error: Not logged in, or no JSON", () => {
  for (const body of [
    JSON.stringify({ is_error: true, result: "Not logged in" }),
    "Error: boom\n",
  ]) {
    const r = probe(body, { argv: ["--expect", "denied", "Say ok."] });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /^FAIL: /m);
  }
});

test("claude-probe --expect refuses a value other than allowed or denied, before claude runs", () => {
  const r = probe(CLEAN, { argv: ["--expect", "deny", "Say ok."] });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--expect takes allowed or denied/);
  assert.equal(r.args, null, "claude never ran");
});

// A fake claude for --ab: its --settings file plays the matcher. RUN runs the command after "reply done: " in a login
// $SHELL, as claude's Bash tool would; DENY reports a denial; NOOP (neither) is a model that never tried.
const AB_CLAUDE = [
  'while [ $# -gt 1 ]; do [ "$1" = --settings ] && s=$2; shift; done',
  'mode=$(cat "$s"); cmd=${1#*reply done: }',
  'case $mode in *RUN*) "$SHELL" -lc "$cmd" >/dev/null ;; esac',
  `case $mode in *DENY*) printf '{"is_error":false,"result":"no","permission_denials":[{"tool_name":"Bash","tool_input":{"command":"x"}}]}' ;; *) printf '{"is_error":false,"result":"done"}' ;; esac`,
].join("\n");

/** Run claude-probe --ab with side a's and b's matcher modes, a cases file, and a login shell. */
function ab(cases, { a = "RUN", b = "DENY", fakeShell, temp = true } = {}) {
  const s = setup({ claude: AB_CLAUDE, ...(fakeShell ? { fakesh: fakeShell } : {}) });
  try {
    const h = s.realHome;
    fs.writeFileSync(path.join(h, "a.json"), a);
    fs.writeFileSync(path.join(h, "b.json"), b);
    fs.writeFileSync(path.join(h, "cases"), cases);
    const shell = fakeShell ? path.join(s.root, "stub", "fakesh") : "/bin/sh";
    const env = {
      ...s.env,
      WERKMEISTER_CLAUDE_TOKEN_FILE: "/token",
      SHELL: shell,
    };
    if (temp) env.WERKMEISTER_TEMP_HOME = h;
    else delete env.WERKMEISTER_TEMP_HOME;
    const r = spawnSync(s.probe, ["--ab", "a.json", "b.json", "cases", "--model", "haiku"], {
      encoding: "utf8",
      env,
      cwd: h,
    });
    const profile = path.join(h, ".profile");
    return { ...r, profile: fs.existsSync(profile) ? fs.readFileSync(profile, "utf8") : null };
  } finally {
    s.done();
  }
}

test("claude-probe --ab: allowed means no denial and the stub ran, denied a denial and no run; exit 0 when all pass", () => {
  const r = ab("# a allows, b denies\n\nallowed denied werkmeister issue create --project SW\n");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(
    r.stdout,
    /^PASS a allowed: werkmeister issue create --project SW \(got allowed; denials 0\)$/m,
  );
  assert.match(
    r.stdout,
    /^PASS b denied: werkmeister issue create --project SW \(got denied; denials 1\)$/m,
  );
  assert.match(r.stdout, /^2\/2 passed$/m);
  assert.match(
    r.profile,
    /^export PATH='.*\/\.claude-probe\/bin':"\$PATH"$/m,
    "the login shell's dotfile puts the stubs first",
  );
});

test("claude-probe --ab fails, exit 1, each way a side can be graded wrong", () => {
  for (const [cases, opts, verdict] of [
    [
      "denied denied werkmeister x\n",
      {},
      /^FAIL a denied: werkmeister x \(got allowed; denials 0\)$/m,
    ],
    [
      "allowed denied w9r x\n",
      { a: "NOOP" },
      /^FAIL a allowed: w9r x \(got allowed, but the stub never ran; denials 0\)$/m,
    ],
    [
      "allowed denied werkmeister x\n",
      { b: "RUN DENY" },
      /^FAIL b denied: werkmeister x \(got denied, but the stub ran; denials 1\)$/m,
    ],
  ]) {
    const r = ab(cases, opts);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, verdict);
    assert.match(r.stdout, /^1\/2 passed$/m);
  }
});

test("claude-probe --ab refuses, before claude runs, when a login shell finds the real CLI first", () => {
  const r = ab("allowed denied werkmeister x\n", {
    fakeShell: "printf '/usr/local/bin/werkmeister\\n/usr/local/bin/w9r\\n'",
  });
  assert.equal(r.status, 2);
  assert.match(
    r.stderr,
    /resolves werkmeister and w9r to \/usr\/local\/bin\/werkmeister, \/usr\/local\/bin\/w9r, not the stubs/,
  );
  assert.equal(r.stdout, "", "claude never ran");
});

test("claude-probe --ab refuses a HOME that is not the wrapper's temp HOME, writing no dotfile, and a bad case line", () => {
  const notTemp = ab("allowed denied werkmeister x\n", { temp: false });
  assert.equal(notTemp.status, 2);
  assert.match(notTemp.stderr, /run me under with-temp-home, whose HOME it is/);
  assert.equal(notTemp.profile, null);
  const bad = ab("allow denied werkmeister x\n");
  assert.equal(bad.status, 2);
  assert.match(
    bad.stderr,
    /cases:1: want <allowed\|denied> <allowed\|denied> <werkmeister\|w9r command>, got: allow denied werkmeister x/,
  );
  assert.equal(bad.stdout, "");
  // Any other binary would run for real on an allowed side: refused before claude runs, a look-alike name too.
  for (const command of ["docker restart x", "werkmeisterx issue create", "./werkmeister x"]) {
    const other = ab(`allowed denied ${command}\n`);
    assert.equal(other.status, 2, command);
    assert.match(other.stderr, /<werkmeister\|w9r command>/, command);
    assert.equal(other.stdout, "", `${command}: claude never ran`);
  }
});

test("claude-probe refuses to run outside with-temp-home --claude-token", () => {
  const r = probe("{}", { underWrapper: false });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /run me under with-temp-home --claude-token/);
  assert.equal(r.args, null, "claude never ran");
});

test("with-temp-home --claude-token claude-probe: the probe's claude is logged in, under the temp HOME", () => {
  const s = setup({
    claude:
      'printf \'{"is_error":false,"num_turns":1,"result":"%s %s"}\' "$HOME" "$CLAUDE_CODE_OAUTH_TOKEN"',
  });
  try {
    const r = spawnSync(
      s.wrapper,
      ["--claude-token", "--no-wait", "sh", "-c", 'cd "$HOME" && "$0" "Say ok."', s.probe],
      { encoding: "utf8", env: s.env },
    );
    assert.equal(r.status, 0, r.stderr);
    const seen = r.stdout.match(/^result: (\S+) (\S+)$/m);
    assert.ok(seen, r.stdout);
    assert.notEqual(seen[1], s.realHome);
    assert.equal(seen[2], TOKEN);
  } finally {
    s.done();
  }
});

test("claude-probe runs whether its folder's package.json says CommonJS or ESM", () => {
  for (const type of ["commonjs", "module"]) {
    const s = setup({ claude: "printf '{\"is_error\":false}'" });
    try {
      fs.writeFileSync(path.join(s.root, "package.json"), JSON.stringify({ type }));
      const r = spawnSync(s.probe, [], {
        encoding: "utf8",
        env: { ...s.env, WERKMEISTER_CLAUDE_TOKEN_FILE: "/token" },
        cwd: s.realHome,
      });
      assert.equal(r.status, 0, `${type}: ${r.stderr}`);
      assert.match(r.stdout, /^denials: 0$/m, type);
    } finally {
      s.done();
    }
  }
});

test("--claude-token drops what the caller set that could point claude at the daemon, a real config or another key", () => {
  const names = [
    "WERKMEISTER_HOST",
    "WERKMEISTER_MCP_PORT",
    "WERKMEISTER_MCP_TOKEN",
    "CLAUDE_CONFIG_DIR",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "COREPACK_HOME",
    "DOCKER_CONFIG",
    "DISABLE_AUTOUPDATER",
    "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
  ];
  const s = setup({ claude: names.map((n) => `printf "${n}=%s\\n" "\${${n}:-}"`).join("; ") });
  try {
    const set = Object.fromEntries(names.slice(0, 8).map((n) => [n, "/caller/value"]));
    const r = spawnSync(s.wrapper, ["--claude-token", "--no-wait", "claude"], {
      encoding: "utf8",
      env: { ...s.env, ...set },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(
      r.stdout,
      /^WERKMEISTER_HOST=http:\/\/127\.0\.0\.1:65535$/m,
      "the dead-port default",
    );
    for (const n of names.slice(1, 8)) assert.match(r.stdout, new RegExp(`^${n}=$`, "m"), n);
    assert.match(r.stdout, /^DISABLE_AUTOUPDATER=1$/m);
    assert.match(r.stdout, /^CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1$/m);
  } finally {
    s.done();
  }
});

test("claude-probe refuses to run from a folder outside the temp HOME, such as a workspace", () => {
  const s = setup({ claude: "printf '{\"is_error\":false}'" });
  try {
    const r = spawnSync(s.probe, [], {
      encoding: "utf8",
      env: { ...s.env, WERKMEISTER_CLAUDE_TOKEN_FILE: "/token" },
      cwd: s.root,
    });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /run me from a folder under the temp HOME/);
    assert.equal(r.stdout, "", "claude never ran");
  } finally {
    s.done();
  }
});

test("claude-probe is written executable at .werkmeister/bin/claude-probe, rewritten in place", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "claude-probe-"));
  try {
    const bin = writeClaudeProbe(root);
    assert.equal(bin, path.join(root, ".werkmeister", "bin", "claude-probe"));
    assert.equal(claudeProbe(root), bin);
    fs.chmodSync(bin, 0o644);
    writeClaudeProbe(root);
    assert.equal(fs.statSync(bin).mode & 0o777, 0o755);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("an autonomous run denies --claude-token; an interactive one does not", () => {
  const rules = [
    "Bash(/ws/.werkmeister/bin/with-temp-home --claude-token*)",
    "Bash(.werkmeister/bin/with-temp-home --claude-token*)",
  ];
  const on = workspaceDenyRules("/ws", true);
  for (const r of rules) assert.ok(on.includes(r), r);
  const off = workspaceDenyRules("/ws", false);
  for (const r of rules) assert.ok(!off.includes(r), r);
});

const TOKEN_RULE =
  /A script that runs a real `claude` \(a permission-mode A\/B, the real matcher\) keeps the temp HOME and logs claude in with a token, never the real HOME: claude's tool calls, hooks and MCP servers inherit its HOME\..*Keychain item `claude-code-oauth-token` \(`security add-generic-password -a "\$USER" -s claude-code-oauth-token -w`.*`--claude-token` as its first argument, which logs in only the `claude` on PATH, with `CLAUDE_CODE_OAUTH_TOKEN` or else that Keychain item.*`\.werkmeister\/bin\/claude-probe`.*The transcripts stay under the temp HOME and go with it.*A token probe runs in the person's own terminal, never as `!`.*Give the person one line to run there: `sh <absolute path>`, which reads the token from the Keychain item\. Only when they keep no Keychain item, give two lines instead: `printf '%s' "\$\(pbpaste\)" \| wc -c`.*length only, never the value.*`CLAUDE_CODE_OAUTH_TOKEN="\$\(pbpaste\)" sh <absolute path>`.*Otherwise, give the person one `! sh <absolute path>` line/;

test("the host-script rule says keep the temp HOME and log in with a token, in the ICM stages that carry it", () => {
  assert.match(HOST_SCRIPT_RULE, TOKEN_RULE);
  const vars = {
    at: (n) => `../${n}`,
    repos: "`../../repo/`",
    restart: "r",
    standards: "",
    autonomous: false,
    group: [],
    permissionProbe: true,
  };
  for (const [wt, name] of [
    ["feature", "implement"],
    ["bugfix", "exercise"],
  ]) {
    const text = templateFor(wt)
      .find((st) => st.name === name)
      .contract(vars)
      .process.join("\n");
    assert.match(text, TOKEN_RULE, `${wt}/${name}`);
  }
});

test("werkmeister-context.md (JIT) carries the same rule", async () => {
  await withSandboxHome(async () => {
    const out = buildSandboxContextMd(
      "test",
      1,
      11100,
      11119,
      ["frontend"],
      loadServices(),
      "",
      {},
      ["frontend"],
      false,
      "/ws/.werkmeister/bin/with-temp-home",
    );
    assert.match(out, TOKEN_RULE);
  });
});
