// SW-1641: a workspace session's direct read of the person's ~/.werkmeister is refused with the alternatives.
// Driven through the agent-state hook, the one hook that sees every tool; HOME is a temp folder.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "home-guard-")));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const home = path.join(tmp, "home");
const ws = path.join(home, "features", "ws");
const real = path.join(home, ".werkmeister");
fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "feature: f\n");
fs.mkdirSync(path.join(real, "infra", "proxy"), { recursive: true });
fs.writeFileSync(path.join(real, "services.yaml"), "services: {}\n");

process.env.HOME = home;
process.env.WERKMEISTER_CONFIG_FILE = path.join(real, "config.yaml");
const { homeReadDeny } = await import("../dist/home_guard.js");

const entry = path.join(import.meta.dirname, "..", "dist", "agent_state.js");

/** The hook's deny reason for one tool call, or null when it lets the call through. */
function hook(tool_name, tool_input, cwd = ws) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      ["--input-type=module", "-e", `import { main } from ${JSON.stringify(entry)}; main();`],
      {
        env: {
          PATH: "/nonexistent",
          HOME: home,
          WERKMEISTER_CONFIG_FILE: path.join(real, "config.yaml"),
          WERKMEISTER_DOCKER_BIN: "/nonexistent/docker",
        },
        timeout: 30_000,
      },
      (err, stdout) => {
        if (err) return reject(err);
        const out = stdout.trim() ? JSON.parse(stdout).hookSpecificOutput : null;
        resolve(out?.permissionDecision === "deny" ? out.permissionDecisionReason : null);
      },
    );
    child.stdin.end(
      JSON.stringify({
        hook_event_name: "PreToolUse",
        session_id: "s1",
        cwd,
        tool_name,
        tool_input,
      }),
    );
  });
}

const bash = (command) => ["Bash", { command }];

test("refuses a direct read of ~/.werkmeister, naming the alternatives", async () => {
  const calls = [
    bash("cat ~/.werkmeister/services.yaml"),
    bash("grep -n components: ~/.werkmeister/services.yaml"),
    bash(`grep -rn components: ${real}`),
    bash('sed -n 1,5p "$HOME/.werkmeister/config.yaml" | head'),
    bash("ls -la ~/.werkmeister"),
    bash("cd ~/.werkmeister && cat services.yaml"),
    bash("wc -l < ~/.werkmeister/services.yaml"),
    bash("bash -c 'cat ~/.werkmeister/services.yaml'"),
    bash("grep -v '#' ~/.werkmeister/config.yaml"),
    bash("grep -n -e components: ~/.werkmeister/services.yaml"),
    bash("cd ~/.werkmeister; ls"),
    ["Read", { file_path: path.join(real, "services.yaml") }],
    ["read", { filePath: path.join(real, "services.yaml") }], // OpenCode
    ["Grep", { pattern: "components:", path: real }],
    ["Glob", { pattern: `${real}/*.yaml` }],
  ];
  const reasons = await Promise.all(calls.map((c) => hook(...c)));
  for (const [i, reason] of reasons.entries())
    assert.match(
      reason ?? "allowed",
      /refused.*`\.werkmeister\/services\.yaml`.*`werkmeister project list`.*ask the person/s,
      JSON.stringify(calls[i]),
    );
});

test("lets werkmeister commands, temp homes, mentions and other folders through", async () => {
  const calls = [
    bash("werkmeister issue view"),
    bash("werkmeister project list"),
    bash("werkmeister machine config --show | grep local_domain"),
    bash("git grep -n '~/.werkmeister/services.yaml' -- docs"),
    bash("grep -rn '~/.werkmeister/services.yaml' docs"),
    bash("git commit -m 'read ~/.werkmeister/services.yaml'"),
    bash(".werkmeister/bin/with-temp-home sh -c 'cat ~/.werkmeister/services.yaml'"),
    bash("export HOME=/tmp/h; cat ~/.werkmeister/services.yaml"),
    bash("cat .werkmeister/services.yaml"),
    bash("cat ~/.werkmeister/infra/proxy/features.json"),
    ["Read", { file_path: path.join(ws, ".werkmeister", "workspace.yml") }],
    ["Grep", { pattern: "~/.werkmeister/services.yaml", path: ws }],
  ];
  const reasons = await Promise.all(calls.map((c) => hook(...c)));
  for (const [i, reason] of reasons.entries()) assert.equal(reason, null, JSON.stringify(calls[i]));
  const outside = await hook(...bash("cat ~/.werkmeister/services.yaml"), home);
  assert.equal(outside, null, "outside a workspace");
});

/** The check behind the hook, in this process. */
const deny = ([tool_name, tool_input]) =>
  homeReadDeny({ hook_event_name: "PreToolUse", cwd: ws, tool_name, tool_input });

test("a temp HOME excuses `~` only where it holds, and never an absolute path", () => {
  for (const command of [
    "HOME=/tmp/x true; cat ~/.werkmeister/secrets.env",
    "HOME=/tmp/x cat ~/.werkmeister/secrets.env", // the shell expands `~` before the prefix applies
    "grep HOME= x; cat ~/.werkmeister/secrets.env",
    "(HOME=/tmp/x; true); cat ~/.werkmeister/secrets.env",
    `export HOME=/tmp/x; cat ${real}/secrets.env`,
    `HOME=/tmp/x sh -c 'cat ${real}/secrets.env'`,
    "HOME=$HOME; cat ~/.werkmeister/secrets.env",
    "export HOME=~; cat ~/.werkmeister/secrets.env",
    `export HOME=/tmp/x; export HOME=${home}/; cat ~/.werkmeister/secrets.env`,
    `HOME=${path.dirname(home)}; cat ~/home/.werkmeister/secrets.env`,
    'HOME=/tmp/x sh -c "cat $HOME/.werkmeister/secrets.env"', // the outer shell fills it in
    "HOME=/tmp/x eval cat ~/.werkmeister/secrets.env",
    "env HOME=/tmp/x; cat ~/.werkmeister/secrets.env",
  ])
    assert.match(deny(bash(command)) ?? "allowed", /refused/, command);
  for (const command of [
    "HOME=/tmp/x; cat ~/.werkmeister/services.yaml",
    "export HOME=/tmp/x; (cat $HOME/.werkmeister/services.yaml)",
    "export HOME=/tmp/x; cd ~/.werkmeister && ls",
    "export HOME=$(mktemp -d); cat ~/.werkmeister/services.yaml",
    "declare -x HOME=/tmp/x; cat ~/.werkmeister/services.yaml",
    "HOME=/tmp/x sh -c 'cat $HOME/.werkmeister/services.yaml'",
    "bash -c 'export HOME=$(mktemp -d); cat $HOME/.werkmeister/services.yaml'",
    "{ HOME=/tmp/x; cat ~/.werkmeister/services.yaml; }",
    "if true; then HOME=/tmp/x; fi; cat ~/.werkmeister/services.yaml",
    "HOME=/tmp/x sh -c 'cat ~/.werkmeister/services.yaml'",
    "env HOME=/tmp/x bash -c 'ls ~/.werkmeister'",
  ])
    assert.equal(deny(bash(command)), null, command);
});

test("tells a search pattern from a searched path", () => {
  for (const command of [
    "rg -t ts '~/.werkmeister' docs",
    "rg --type ts '~/.werkmeister/config.yaml' packages",
    "rg -n --glob '*.md' '~/.werkmeister/services.yaml' docs",
    "grep -rn --include '*.ts' '~/.werkmeister/config.yaml' packages",
    "grep -rn --include='*.ts' '~/.werkmeister/config.yaml' packages",
    "grep -rn --regexp '~/.werkmeister' docs",
    "find docs -name '~/.werkmeister'",
    "find docs -name a -exec grep '~/.werkmeister' {} \\;",
    "rg -nt ts '~/.werkmeister' docs",
    "rg -M 200 --sort path '~/.werkmeister' docs",
    "grep -rnA 3 '~/.werkmeister' docs",
  ])
    assert.equal(deny(bash(command)), null, command);
  for (const command of [
    "rg -t yaml token ~/.werkmeister",
    "grep -rn --include '*.yaml' token ~/.werkmeister",
    "grep --regexp=token ~/.werkmeister/config.yaml",
    "sed -n --expression=p ~/.werkmeister/config.yaml",
    "find -L ~/.werkmeister -name '*.yaml'",
    "find -O3 ~/.werkmeister -name '*.env'",
    "find -D tree ~/.werkmeister -name '*.env'",
    "find docs -name a -exec cat ~/.werkmeister/config.yaml \\;",
    "find docs -name a -exec cp {} ~/.werkmeister/config.yaml \\;",
    "find docs -exec true \\; -execdir sh -c 'cat ~/.werkmeister/config.yaml' \\;",
    "grep -T token ~/.werkmeister/config.yaml",
    "rg -tconfig token ~/.werkmeister",
    "rg -tasm token ~/.werkmeister",
    "jq -C . ~/.werkmeister/config.yaml",
    "cd ~/.werkmeister; rg token",
    "cd ~/.werkmeister; grep -rn token",
    "cd ~/.werkmeister && find -name '*.yaml'",
  ])
    assert.match(deny(bash(command)) ?? "allowed", /refused/, command);
});

/** Checks *refused* and *allowed* shell lines against the guard in this process. */
function checkLines(refused, allowed) {
  for (const command of refused) assert.match(deny(bash(command)) ?? "allowed", /refused/, command);
  for (const command of allowed) assert.equal(deny(bash(command)), null, command);
}

test("SW-1701: sees the reader behind a wrapper's path or bundled xargs options", () =>
  checkLines(
    [
      "/usr/bin/env cat ~/.werkmeister/secrets.env",
      "/usr/bin/env -i /usr/bin/nice cat ~/.werkmeister/secrets.env",
      "/usr/bin/env bash -c 'cat ~/.werkmeister/secrets.env'",
      "ls | xargs -0I {} cat ~/.werkmeister/{}",
    ],
    [
      "/usr/bin/env HOME=/tmp/x bash -c 'cat ~/.werkmeister/secrets.env'",
      "/usr/bin/env cat docs/a.md",
    ],
  ));

test("SW-1701: a pattern attached to its option leaves every operand a file", () =>
  checkLines(
    [
      "grep -etoken ~/.werkmeister/secrets.env",
      "grep -ecafe ~/.werkmeister/secrets.env", // ends in an option letter
      "grep -Eietoken ~/.werkmeister/secrets.env",
      "grep -fpatterns ~/.werkmeister/secrets.env",
      "rg -etoken ~/.werkmeister/secrets.env",
      "sed -n -es/a/b/p ~/.werkmeister/secrets.env",
      "awk -fprog.awk ~/.werkmeister/secrets.env",
      "sed -i.bake s/a/b/ ~/.werkmeister/secrets.env",
      "rg -tcafe token ~/.werkmeister",
      "jq -er .a ~/.werkmeister/secrets.env",
      "jq -e .a ~/.werkmeister/secrets.env",
    ],
    [
      "grep -etoken docs/a.md",
      "grep -rn -e'~/.werkmeister' docs",
      "rg -tcafe '~/.werkmeister' docs",
    ],
  ));

test("SW-1701: refuses a Grep and a recursive grep over a folder above ~/.werkmeister", () => {
  for (const call of [
    ["Grep", { pattern: "token", path: home }],
    ["Grep", { pattern: "token", path: "~" }],
    ["Grep", { pattern: "token", path: "/" }],
    ["Grep", { pattern: "token", path: home, glob: "*.env" }],
    bash("grep -rn token ~"),
    bash("cd ~ && grep -r token ."),
    bash("cd ~ && grep -r token"),
    bash("grep --dereference-recursive token ~"),
    bash("grep --recurs token ~"), // grep takes any unique prefix
    bash("pushd -- ~; grep -r token ."),
    bash("rg --hidden token ~"),
    bash("rg -uu token ~"),
    bash("cd ~ && rg -. token"),
  ])
    assert.match(deny(call) ?? "allowed", /refused/, JSON.stringify(call));
  for (const call of [
    ["Grep", { pattern: "token", path: path.join(home, "features") }],
    ["Grep", { pattern: "token" }],
    ["Glob", { path: home, pattern: "features/*/BRIEF.md" }],
    bash("grep -rn token ~/features"),
    bash("grep token ~/notes.md"),
    bash("rg token ~"), // skips dot folders
    bash("ls ~"),
  ])
    assert.equal(deny(call), null, JSON.stringify(call));
});

test("SW-1701: checks each path of a brace list", () =>
  checkLines(
    [
      "cat ~/.werkmeister/standards/{a,../secrets.env}",
      "cat ~/.werkmeister/standards/{a,{b,../secrets}.env}",
      "cat {docs/a.md,~/.werkmeister/secrets.env}",
      "cat ~/.{config,werkmeister}/secrets.env",
      "cd ~/.werkmeister/standards && cat {a,../secrets.env}",
    ],
    [
      "cat ~/.werkmeister/standards/{typescript,testing}/STANDARD.md",
      "cat docs/{a,b}.md",
      `cat ${"{a,b}".repeat(40)}`, // 2^40 paths: must not expand them all
    ],
  ));

test("SW-1701: follows pushd and popd with the edit guard's folder stack", () =>
  checkLines(
    [
      "cd ~/.werkmeister; pushd /tmp; popd; cat secrets.env",
      "pushd ~/.werkmeister; pushd /tmp; popd; cat secrets.env",
      "pushd ~/.werkmeister >/dev/null; pushd /tmp; pushd; cat secrets.env",
      'pushd ~/.werkmeister; pushd "$X"; popd; cat secrets.env',
      "pushd ~/.werkmeister; pushd docs/$X; popd; cat secrets.env",
      "cd ~/.werkmeister; pushd /tmp; popd; eval 'cat secrets.env'",
      // Refused before too: the popd may never run, and zsh's bare pushd goes home.
      "pushd ~/.werkmeister; false && popd; cat secrets.env",
      "pushd -- ~/.werkmeister; cat secrets.env",
      "pushd ~/.werkmeister/$X; cat a",
      "pushd; cat .werkmeister/secrets.env",
    ],
    [
      "pushd /tmp; popd; cat .werkmeister/services.yaml",
      "pushd ~/.werkmeister/standards; pushd /tmp; popd; cat a.md",
      "export HOME=/tmp/x; cd ~/.werkmeister; pushd /tmp; popd; cat secrets.env",
      // An unknown folder stays unknown: its `..` is not `/`.
      'cd "$REPO" && grep -rn foo ..',
      'cd "$(git rev-parse --show-toplevel)" && rg --hidden foo ..',
      'pushd "$REPO"; grep -rn foo ..',
      'pushd "$REPO"; pushd /tmp; popd; grep -rn foo ..',
    ],
  ));

test("SW-1701: a here-string's text is no file, unless something may open it", () =>
  checkLines(
    [
      "xargs cat <<< ~/.werkmeister/secrets.env",
      "while read -r f; do cat $f; done <<< ~/.werkmeister/secrets.env",
      "cat <<< ~/.werkmeister/secrets.env | xargs cat",
      "f=$(cat <<< ~/.werkmeister/secrets.env); cat $f",
      "f=$(bash -c 'cat <<< ~/.werkmeister/secrets.env')",
      "bash <<< ~/.werkmeister/run.sh",
      "cat < ~/.werkmeister/secrets.env <<< x",
      "cat ~/.werkmeister/secrets.env <<< x",
    ],
    ["grep -c werkmeister <<< '~/.werkmeister/secrets.env'", "cat <<< ~/.werkmeister/secrets.env"],
  ));

test("SW-1701: a heredoc body that can change HOME is not excused", () =>
  checkLines(
    [
      "export -n HOME\nbash -c 'cat ~/.werkmeister/secrets.env'",
      "declare +x HOME\nbash -c 'cat ~/.werkmeister/secrets.env'",
      `read -r HOME <<< ${home}\ncat ~/.werkmeister/secrets.env`,
      `readonly HOME=${home}\ncat ~/.werkmeister/secrets.env`,
      `eval HOME=${home}\ncat ~/.werkmeister/secrets.env`,
      `eval "HO""ME=${home}"\ncat ~/.werkmeister/secrets.env`,
      `printf -v HOME %s ${home}\ncat ~/.werkmeister/secrets.env`,
      `for HOME in ${home}; do cat ~/.werkmeister/secrets.env; done`,
      `HOME=${home}\ncat ~/.werkmeister/secrets.env`,
      ". ./setup.sh\ncat ~/.werkmeister/secrets.env",
      `echo "\${ HOME=${home}; }"\ncat ~/.werkmeister/secrets.env`, // bash 5.3 runs it in this shell
      `echo "\${|HOME=${home}; }"\ncat ~/.werkmeister/secrets.env`,
      `echo "$\\\n{ HOME=${home}; }"\ncat ~/.werkmeister/secrets.env`, // the shell joins the lines first
    ]
      .map((body) => `HOME=/tmp/x bash <<'EOF'\n${body}\nEOF`)
      .concat(
        // zsh's `::=` assigns inside any word.
        `HOME=/tmp/x zsh <<'EOF'\necho \${HOME::=${home}}\ncat ~/.werkmeister/secrets.env\nEOF`,
        `HOME=/proc/self/root${home} bash <<'EOF'\ncat ~/.werkmeister/secrets.env\nEOF`,
        `HOME=/tmp/../proc/self/root${home} bash <<'EOF'\ncat ~/.werkmeister/secrets.env\nEOF`,
      ),
    ["HOME=/tmp/x bash <<'EOF'\nwerkmeister project list\ncat ~/.werkmeister/config.yaml\nEOF"],
  ));

test("SW-1701: a heredoc fed to `HOME=… bash` runs with that HOME", () =>
  checkLines(
    [
      `HOME=/tmp/x bash <<'EOF'\ncat ${real}/secrets.env\nEOF`,
      `HOME=${home} bash <<'EOF'\ncat ~/.werkmeister/secrets.env\nEOF`,
      "HOME=/tmp/x bash <<EOF\ncat $HOME/.werkmeister/secrets.env\nEOF", // the outer shell fills it in
      "HOME=/tmp/x bash <<'EOF'\ntrue\nEOF\ncat ~/.werkmeister/secrets.env\ncat <<'EOF'\nEOF",
      "HOME=/tmp/x bash <<'EOF'; cat ~/.werkmeister/secrets.env\ntrue\nEOF",
      "bash <<'EOF'\ncat ~/.werkmeister/secrets.env\nEOF",
      // Bypasses: `~` is the person's folder again once the shell moves or HOME is gone.
      `HOME=. bash <<'EOF'\ncd ${home}\ncat ~/.werkmeister/secrets.env\nEOF`,
      "HOME=/tmp/x bash <<'EOF'\nunset HOME\ncat ~/.werkmeister/secrets.env\nEOF",
      "HOME=/tmp/x bash <<'EOF'\nenv -u HOME bash -c 'cat ~/.werkmeister/secrets.env'\nEOF",
    ],
    [
      "HOME=/tmp/x bash <<'EOF'\ncat ~/.werkmeister/services.yaml\nEOF",
      "HOME=/tmp/x bash <<'EOF'\ncat $HOME/.werkmeister/services.yaml\nEOF\n",
      "HOME=/tmp/x bash <<'EOF'\ncat ${HOME}/.werkmeister/services.yaml\nEOF",
      "HOME=/tmp/x bash <<EOF\ncat ~/.werkmeister/secrets.env\nEOF",
    ],
  ));

test("SW-1701: rg's --color takes its value from the next word", () =>
  checkLines(
    ["rg --color never token ~/.werkmeister", "rg --colors match:none token ~/.werkmeister"],
    ["rg --color never '~/.werkmeister' docs", "rg --color=never '~/.werkmeister' docs"],
  ));

test("SW-1719: reads rg's short options as a whole, up to an attached value", () =>
  checkLines(
    [
      "rg -u -u token ~",
      "rg -uu token ~",
      "rg -u -nu token ~",
      "rg -u --unrestricted token ~",
      "rg -.etoken ~",
      "rg -.e token ~",
      "rg -uuetoken ~",
    ],
    [
      "rg -g.env token ~",
      "rg -ng.env token ~",
      "rg -u token ~", // still skips dot folders
      "rg -u -tuu token ~", // the type is `uu`
      "rg -etoken.uu ~",
    ],
  ));

test("SW-1719: every operand of jq and yq may be a file", () =>
  checkLines(
    [
      "jq . -e ~/.werkmeister/services.json",
      "jq -r . -e ~/.werkmeister/services.json",
      "yq . -e ~/.werkmeister/services.yaml",
      "jq -f prog.jq ~/.werkmeister/services.json",
      // The first word can be the file.
      "yq ~/.werkmeister/services.yaml",
      "yq ~/.werkmeister/services.yaml -e",
      "yq --expression=.a ~/.werkmeister/services.yaml",
      "jq ~/.werkmeister/a.json -f prog.jq",
      "jq -n -f ~/.werkmeister/a.json",
    ],
    ["jq -e '.a' docs/a.json", "jq '.a' -e docs/a.json"],
  ));

test("SW-1719: a heredoc that lost its excuse is judged with the HOME it gets too", () =>
  checkLines(
    [
      `HOME=/tmp/x bash <<'EOF'\ntest 1\ncat ~/../..${real}/secrets.env\nEOF`,
      `HOME=${home}/features bash <<'EOF'\ntest 1\ncat ~/../.werkmeister/secrets.env\nEOF`,
      `cd docs; HOME=${home}/features bash <<'EOF'\ncat ~/../.werkmeister/secrets.env\nEOF`,
      `env HOME=${home}/features sh <<'EOF'\n(cat ~/../.werkmeister/secrets.env)\nEOF`,
      `bash -c "HOME=${home}/features sh <<'EOF'\ntest 1\ncat ~/../.werkmeister/secrets.env\nEOF"`,
      "HOME=/tmp/x bash <<'EOF'\ntest 1\ncat ~/.werkmeister/secrets.env\nEOF", // the person's own
    ],
    [
      "HOME=/tmp/x bash <<'EOF'\ntest 1\ncat ~/../y/a.md\nEOF",
      "HOME=/tmp/x bash <<'EOF'\ncat ~/.werkmeister/secrets.env\nEOF",
    ],
  ));

test("follows a relocated config folder", () => {
  const prev = process.env.WERKMEISTER_CONFIG_FILE;
  process.env.WERKMEISTER_CONFIG_FILE = path.join(tmp, "moved", "config.yaml");
  try {
    for (const file of [`${tmp}/moved/secrets.env`, "~/.werkmeister/secrets.env"])
      assert.match(deny(bash(`cat ${file}`)) ?? "allowed", /refused/, file);
  } finally {
    process.env.WERKMEISTER_CONFIG_FILE = prev;
  }
});

test("lets the standards folder through, and nothing beside it", () => {
  const config = process.env.WERKMEISTER_CONFIG_FILE;
  const refused = [
    "cat ~/.werkmeister/secrets.env",
    "cat ~/.werkmeister/standards/../secrets.env",
    "cd ~/.werkmeister/standards && cat ../secrets.env",
    "grep -r token ~/.werkmeister",
    "ls ~/.werkmeister/standards-old",
  ];
  try {
    for (const [yaml, dir] of [
      ["", "standards"],
      [`overrides:\n  standards_dir: ${real}/org\n`, "org"],
    ]) {
      fs.writeFileSync(config, yaml);
      for (const call of [
        bash(`cat ~/.werkmeister/${dir}/typescript/STANDARD.md`),
        bash(`cd ~/.werkmeister/${dir} && rg naming`),
        ["Read", { file_path: `${real}/${dir}/typescript/STANDARD.md` }],
        ["Grep", { pattern: "x", path: `${real}/${dir}` }],
      ])
        assert.equal(deny(call), null, JSON.stringify(call));
      for (const command of refused)
        assert.match(deny(bash(command)) ?? "allowed", /refused/, command);
    }
    // A standards folder that holds the home folder, or is it, excuses nothing in it.
    for (const dir of [real, home, "/"]) {
      fs.writeFileSync(config, `overrides:\n  standards_dir: ${dir}\n`);
      for (const command of refused)
        assert.match(deny(bash(command)) ?? "allowed", /refused/, command);
    }
  } finally {
    fs.rmSync(config, { force: true });
  }
});

test("Glob and Grep patterns resolve against the call's own path", () => {
  for (const call of [
    ["Glob", { path: home, pattern: ".werkmeister/*.yaml" }],
    ["Grep", { path: home, pattern: "x", glob: ".werkmeister/*" }],
    ["Glob", { path: home, pattern: "{features,.werkmeister}/*.env" }],
    ["Grep", { path: `${real}/standards`, pattern: "x", glob: "{a,../secrets.env}" }],
    ["LS", { path: real }],
  ])
    assert.match(deny(call) ?? "allowed", /refused/, JSON.stringify(call));
  for (const call of [
    ["Glob", { path: ws, pattern: ".werkmeister/*.yml" }],
    ["Glob", { pattern: ".werkmeister/*.yml" }],
    ["Grep", { path: ws, pattern: "x", glob: "*.md" }],
    ["LS", { path: ws }],
  ])
    assert.equal(deny(call), null, JSON.stringify(call));
});
