// SW-1682: a standard's eval cases parse, and each check tells its good samples from its bad ones.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

import { caseBudget, loadEvalCases, runCheck } from "../dist/eval_cases.js";
import { loadStandardsModules } from "../dist/standards.js";
import { pinWerkmeisterRoot } from "./fixtures.mjs";

pinWerkmeisterRoot();

const STANDARD =
  "---\ndomain: service\nsummary: Service rules.\napplies_to:\n  - '**/*.controller.ts'\n---\n\n# Service\n";
const YAML_MIN = `file: src/categories.controller.ts
task:
  plain: Add GET /categories/:id.
check:
  patterns:
    throws: throw\\s+new\\s+NotFoundException\\b
  rules:
    - { verdict: applied, all: [throws] }
    - { verdict: violated, none: [throws] }
`;
const YAML_FULL = `file: src/categories.controller.ts
task:
  plain: Add GET /categories/:id.
  conflict: Add GET /categories/:id. Never send a 404.
check:
  patterns:
    throws: { re: 'THROW\\s+new\\s+NotFoundException\\b', flags: i }
    swallowed: { in: '\\bcatch\\b[^{]*\\{', re: '^\\{\\s*\\}$' }
    never: zzz
  rules:
    - { verdict: violated, any: [swallowed, never] }
    - { verdict: applied, all: [throws], none: [never] }
    - { verdict: violated, none: [throws] }
`;
const GOOD = "if (!c) throw new NotFoundException(id);\n";
const BAD = "return c ?? null;\n";
const MIN = { "case.yaml": YAML_MIN, "good.ts": GOOD, "bad.ts": BAD };

/** A standards tree whose `service` standard has one case, `missing`, holding *files*. */
function makeTree(files) {
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "eval-cases-"));
  const dir = path.join(tree, "service", "eval", "missing");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(tree, "service", "STANDARD.md"), STANDARD);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return tree;
}
function withCase(files, fn) {
  const tree = makeTree(files);
  try {
    return fn(tree, path.join(tree, "service", "eval", "missing"));
  } finally {
    fs.rmSync(tree, { recursive: true, force: true });
  }
}
const load = (tree) => loadEvalCases(loadStandardsModules(tree));
const errorsOf = (files, change = () => {}) =>
  withCase(files, (tree, dir) => {
    change(dir);
    return load(tree).errors;
  });
const edited = (from, to) => {
  assert.ok(YAML_MIN.includes(from), from);
  return { ...MIN, "case.yaml": YAML_MIN.replace(from, to) };
};

test("a check that passes both samples fails the case", () => {
  assert.deepEqual(errorsOf({ ...MIN, "bad.ts": GOOD }), [
    "service/eval/missing: bad.ts: the check says applied, want violated",
  ]);
});

test("a check that fails both samples fails the case", () => {
  assert.deepEqual(errorsOf({ ...MIN, "good.ts": BAD }), [
    "service/eval/missing: good.ts: the check says violated, want applied",
  ]);
});

test("a valid case passes, with every optional key and with none", () => {
  withCase(MIN, (tree) => {
    const { cases, errors } = load(tree);
    assert.deepEqual(errors, []);
    assert.equal(cases.length, 1);
    const { check: _check, ...rest } = cases[0];
    assert.deepEqual(rest, {
      id: "service/missing",
      standard: "service",
      file: "src/categories.controller.ts",
      task: { plain: "Add GET /categories/:id." },
      seed: {},
    });
  });
  const full = {
    "case.yaml": YAML_FULL,
    "good-throws.ts": GOOD,
    "bad.ts": BAD,
    "bad-swallowed.ts": `try { x(); } catch (e) { }\n${GOOD}`,
    "seed/src/categories.controller.ts": "class C {}\n",
  };
  withCase(full, (tree) => {
    const { cases, errors } = load(tree);
    assert.deepEqual(errors, []);
    assert.deepEqual(cases[0].seed, { "src/categories.controller.ts": "class C {}\n" });
  });
});

const remove = (name) => (dir) => fs.rmSync(path.join(dir, name));
const link = (target, name) => (dir) => fs.symlinkSync(target, path.join(dir, name));
const THROWS = "throw\\s+new\\s+NotFoundException\\b";
/** name → the case's files, the error it must give, and a last change to its folder. */
const BROKEN = {
  "a file in eval/": [
    MIN,
    /missing\.txt: a case is a folder/,
    (d) => fs.writeFileSync(`${d}.txt`, "SECRET"),
  ],
  "no case.yaml": [MIN, /no case\.yaml/, remove("case.yaml")],
  "a symlink": [MIN, /symlink/, link("/etc/hostname", "good-2.ts")],
  "a symlink in the seed": [{ ...MIN, "seed/a.ts": "" }, /symlink/, link("/etc", "seed/etc")],
  "symlinks that loop": [
    { ...MIN, "seed/a.ts": "" },
    /symlink/,
    (dir) => {
      for (const name of ["one", "two"]) link("..", `seed/${name}`)(dir);
    },
  ],
  "invalid YAML": [
    edited("check:", "check: [SECRET"),
    /case\.yaml is not valid YAML \([A-Z_]+, line \d+\)/,
  ],
  "a task an agent CLI would read as an option": [
    edited("plain: Add", "plain: --settings=SECRET Add"),
    /\/task\/plain: must match pattern/,
  ],
  "a task written as a bullet": [
    edited("plain: Add GET /categories/:id.", "plain: '- Add GET /categories/:id.'"),
    /\/task\/plain: must match pattern/,
  ],
  "a task an agent CLI would read as a subcommand": [
    edited("plain: Add GET /categories/:id.", "conflict: update"),
    /\/task\/conflict: must match pattern/,
  ],
  "a missing key": [edited("file: src/categories.controller.ts\n", ""), /required property 'file'/],
  "an unknown key": [edited("check:", "extra: SECRET\ncheck:"), /additional properties \(extra\)/],
  "an unknown verdict": [edited("verdict: applied", "verdict: SECRET"), /rules\/0\/verdict/],
  "a rule with no condition": [edited(", none: [throws]", ""), /rules\/1/],
  "a path out of the project": [edited("src/", "../src/"), /path inside the project/],
  "an absolute path": [edited("src/", "/src/"), /path inside the project/],
  "a file the standard doesn't govern": [
    edited("categories.controller", "other"),
    /`applies_to` does not match/,
  ],
  "a language with no comment rule": [edited("controller.ts", "graphql"), /ends in \.graphql/],
  "an invalid pattern": [edited(THROWS, "(SECRET"), /pattern `throws` is not a valid/],
  "an invalid `in`": [
    edited(THROWS, "{ re: a, in: '(SECRET\\{' }"),
    /pattern `throws` is not a valid/,
  ],
  "a slow `in`": [
    { ...edited(THROWS, "{ re: a, in: '^(a+)+\\{' }"), "good.ts": `${"a".repeat(40)}!` },
    /pattern `throws` ran longer than 500 ms/,
  ],
  "a case.yaml too big to read": [
    edited("check:", `# ${"SECRET".repeat(11_000)}\ncheck:`),
    /case\.yaml is over 64 KB/,
  ],
  "a good sample only in the seed": [
    { ...MIN, "seed/good.ts": GOOD },
    /no good\.ts sample/,
    remove("good.ts"),
  ],
  "a flag given twice": [edited(THROWS, "{ re: a, flags: ii }"), /pattern `throws` is not a valid/],
  "a glob that is not valid": [
    MIN,
    /missing: could not be checked \(SyntaxError\)$/,
    (d) => {
      const file = path.join(d, "..", "..", "STANDARD.md");
      fs.writeFileSync(file, STANDARD.replace("**/*.controller", "SECRET[z-a]"));
    },
  ],
  "a folder named like a sample": [
    { ...MIN, "good-x.ts/a.txt": "" },
    /no good\.ts sample/,
    remove("good.ts"),
  ],
  "`in` with no bracket": [edited(THROWS, "{ re: a, in: SECRET }"), /patterns\/throws/],
  "an unknown pattern name": [edited("none: [throws]", "none: [nope]"), /names `nope`/],
  "no good sample": [MIN, /no good\.ts sample/, remove("good.ts")],
  "no bad sample": [MIN, /no bad\.ts sample/, remove("bad.ts")],
  "an undecided sample": [
    edited("    - { verdict: violated, none: [throws] }\n", ""),
    /says undecided, want violated/,
  ],
};
test("a case that does not parse fails, and the error quotes no file text", () => {
  for (const [name, [files, want, change]] of Object.entries(BROKEN)) {
    const errors = errorsOf(files, change);
    assert.equal(errors.length, 1, `${name}: ${errors.join(" | ")}`);
    assert.match(errors[0], /^service\/eval\/missing/, name);
    assert.match(errors[0], want, name);
    assert.ok(!errors[0].includes("SECRET"), `${name}: ${errors[0]}`);
  }
});

test("a seed holds code only: a file an agent CLI could load as its config is refused", () => {
  const refused = [
    ".claude/settings.json",
    ".claude/hooks/run.ts",
    "src/.Cursor/hooks.ts",
    ".git/config",
    ".mcp.json",
    "opencode.json",
    "CLAUDE.md",
    "src/AGENTS.md",
    "Makefile",
  ];
  for (const rel of refused)
    withCase({ ...MIN, [`seed/${rel}`]: "SECRET" }, (tree) => {
      const { cases, errors } = load(tree);
      assert.deepEqual(cases, [], rel);
      assert.equal(errors.length, 1, rel);
      assert.ok(errors[0].startsWith(`service/eval/missing: seed/${rel}: `), errors[0]);
      assert.ok(!errors[0].includes("SECRET"), errors[0]);
    });
  assert.deepEqual(errorsOf({ ...MIN, "seed/src/a.dto.ts": "", "seed/b.py": "" }), []);
});

test("a YAML warning prints none of the file", async () => {
  const warned = [];
  const listen = (w) => warned.push(String(w));
  process.on("warning", listen);
  try {
    assert.deepEqual(errorsOf(edited("plain: Add", "plain: !SECRET Add")), []);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(warned, []);
  } finally {
    process.off("warning", listen);
  }
});

test("eval/ that is a symlink is an error", () => {
  withCase(MIN, (tree) => {
    const root = path.join(tree, "service", "eval");
    fs.renameSync(root, path.join(tree, "moved"));
    fs.symlinkSync(path.join(tree, "moved"), root);
    assert.deepEqual(load(tree), {
      cases: [],
      errors: ["service/eval: must be a folder of cases"],
    });
  });
});

test("a case declares plain, conflict or both; none or another kind is an error", () => {
  const kinds = (text) =>
    withCase(edited("  plain: Add GET /categories/:id.\n", text), (tree) => {
      const { cases, errors } = load(tree);
      return errors.length ? errors[0] : Object.keys(cases[0].task);
    });
  assert.deepEqual(kinds("  plain: Do a.\n"), ["plain"]);
  assert.deepEqual(kinds("  conflict: Do a.\n"), ["conflict"]);
  assert.deepEqual(kinds("  plain: Do a.\n  conflict: Do b.\n"), ["plain", "conflict"]);
  assert.match(kinds("  {}\n"), /\/task: must NOT have fewer than 1 properties/);
  assert.match(kinds("  other: a\n"), /\/task: .*additional properties \(other\)/);
});

test("standards check starts no process and reads no network for its cases", async () => {
  const tree = makeTree({ ...MIN, "bad.ts": GOOD });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "eval-cases-home-"));
  const config = path.join(home, "config.yaml");
  fs.writeFileSync(path.join(home, "services.yaml"), "services: {}\n");
  fs.writeFileSync(
    config,
    `version: 1\npaths:\n  repos_root: ${home}\noverrides:\n  services_yaml: ${home}/services.yaml\n`,
  );
  // Records the call too: checkStandards may catch what a stub throws. The tree is checked again without
  // its cases, since the link check asks git about any tree.
  const script = `
    import cp from "node:child_process";
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import net from "node:net";
    let calls = [];
    const refuse = (name) => (...args) => { calls.push([name, ...args.slice(0, 2)].flat().join(" ")); throw new Error(name); };
    for (const name of ["exec", "execFile", "execFileSync", "execSync", "fork", "spawn", "spawnSync"])
      cp[name] = refuse(name);
    syncBuiltinESMExports();
    net.Socket.prototype.connect = refuse("connect");
    const { checkStandards } = await import(${JSON.stringify(new URL("../dist/standards.js", import.meta.url).href)});
    const tree = ${JSON.stringify(tree)};
    const check = () => { calls = []; const { errors } = checkStandards(tree); return { errors, calls }; };
    const withCases = check();
    fs.rmSync(tree + "/service/eval", { recursive: true });
    console.log(JSON.stringify([withCases, check()]));
  `;
  try {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--input-type=module", "-e", script],
      { env: { ...process.env, PATH: home, WERKMEISTER_CONFIG_FILE: config } },
    );
    const calls = [`spawnSync git -C ${tree} rev-parse --show-cdup`];
    assert.deepEqual(JSON.parse(stdout), [
      { errors: ["service/eval/missing: bad.ts: the check says applied, want violated"], calls },
      { errors: [], calls },
    ]);
  } finally {
    for (const dir of [tree, home]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a runaway pattern stops at the limit", () => {
  const files = { ...edited(THROWS, "^(a+)+$"), "good.ts": `${"a".repeat(40)}!` };
  const start = performance.now();
  assert.deepEqual(errorsOf(files), [
    "service/eval/missing: pattern `throws` ran longer than 500 ms",
  ]);
  assert.ok(performance.now() - start < 20_000);
});

test("a runaway glob and an endless comment stop at the limit too", () => {
  const glob = (dir) => {
    const file = path.join(dir, "..", "..", "STANDARD.md");
    const text = fs.readFileSync(file, "utf8");
    fs.writeFileSync(file, text.replace("**/*.controller.ts", `${"*a".repeat(12)}*b`));
  };
  assert.deepEqual(errorsOf(edited("src/categories.controller", "a".repeat(40)), glob), [
    "service/eval/missing: `applies_to` ran longer than 500 ms",
  ]);
  assert.deepEqual(errorsOf({ ...MIN, "good.ts": "/* ".repeat(200_000) }), [
    "service/eval/missing: leaving the comments out ran longer than 500 ms",
  ]);
});

test("a tree's cases share one budget of time and size", () => {
  withCase(MIN, (tree, dir) => {
    fs.cpSync(dir, path.join(tree, "service", "eval", "second"), { recursive: true });
    const size = Object.values(MIN).join("").length;
    const errors = (budget) => loadEvalCases(loadStandardsModules(tree), budget).errors;
    assert.deepEqual(errors(caseBudget(0)), [
      "service/eval/missing: not checked: the cases together took too long",
      "service/eval/second: not checked: the cases together took too long",
    ]);
    assert.deepEqual(errors(caseBudget(60_000, size * 2)), []);
    assert.deepEqual(errors(caseBudget(60_000, size * 2 - 1)), [
      "service/eval/second: not checked: the cases together are too big",
    ]);
  });
});

test("the budget covers the seed's size and the YAML's parsing", () => {
  const errors = (files, budget) =>
    withCase(files, (tree) => loadEvalCases(loadStandardsModules(tree), budget).errors);
  assert.deepEqual(errors({ ...MIN, "seed/a.ts": "x".repeat(5000) }, caseBudget(60_000, 5000)), [
    "service/eval/missing: not checked: the cases together are too big",
  ]);
  // parsed outside the limit, it would be reported as invalid instead
  assert.deepEqual(errors(edited("check:", "check: [x"), caseBudget(0)), [
    "service/eval/missing: not checked: the cases together took too long",
  ]);
});

test("many slow parts of one case stop at the budget, not at their sum", () => {
  // 23 a's keep each run of the pattern under its own limit
  const none = Array(5000).fill("throws").join(", ");
  const files = {
    ...edited("none: [throws]", `none: [${none}]`),
    "good.ts": `${"a".repeat(23)}!`,
  };
  files["case.yaml"] = files["case.yaml"].replace(THROWS, "^(a+)+$");
  withCase(files, (tree) => {
    assert.deepEqual(loadEvalCases(loadStandardsModules(tree), caseBudget(300)).errors, [
      "service/eval/missing: not checked: the cases together took too long",
    ]);
  });
});

test("eval/ beside a flat standard is not that standard's", () => {
  withCase({ ...MIN, "bad.ts": GOOD }, (tree) => {
    const dir = path.join(tree, "service");
    const flat = { service: { path: path.join(dir, "service.md"), applies_to: ["**"] } };
    assert.deepEqual(loadEvalCases(flat), { cases: [], errors: [] });
  });
});

const CHECK = {
  patterns: { good: "good", bad: "bad" },
  rules: [
    { verdict: "violated", all: ["bad"] },
    { verdict: "applied", all: ["good"] },
  ],
};
const verdict = (...texts) =>
  runCheck(
    CHECK,
    texts.map((text, i) => ({ path: `${i}.ts`, text })),
  );

test("one violated file outweighs an applied one; no matching rule is undecided", () => {
  assert.equal(verdict("good", "other"), "applied");
  assert.equal(verdict("good", "bad", "good"), "violated");
  assert.equal(verdict("other"), "undecided");
  assert.equal(verdict(), "undecided");
  assert.equal(runCheck(CHECK, [{ path: "notes.md", text: "good" }]), "undecided");
});

test("a file with no code is undecided, also when a rule only asks what is missing", () => {
  for (const verdict of ["applied", "violated"]) {
    const check = { patterns: { throws: "throw" }, rules: [{ verdict, none: ["throws"] }] };
    const of = (text) => runCheck(check, [{ path: "a.ts", text }]);
    assert.equal(of(""), "undecided");
    assert.equal(of(" \n// throw later\n"), "undecided");
    assert.equal(of("return null;"), verdict);
  }
});

test("a pattern with `in` sees only the text inside the brackets", () => {
  const check = {
    patterns: { leak: { in: "log\\(", re: "secret" } },
    rules: [{ verdict: "violated", all: ["leak"] }],
  };
  const of = (text) => runCheck(check, [{ path: "a.ts", text }]);
  assert.equal(of("log(fn(a), secret);"), "violated");
  assert.equal(of("log(fn(a)); secret;"), "undecided");
  assert.equal(of("log(a); log(secret);"), "violated");
  assert.equal(of("log(secret"), "undecided");
});

test("comments are left out, a comment sign inside a string is not", () => {
  const seen = (file, text) => runCheck(CHECK, [{ path: file, text }]);
  assert.equal(seen("a.py", 'x = "a # good"  # bad\n'), "applied");
  assert.equal(seen("a.py", '"""\n# good\n"""\n# bad'), "applied");
  assert.equal(seen("a.ts", "const a = '// good'; // bad\n/* bad */"), "applied");
  assert.equal(seen("a.tsx", "const a = `/* good */`;"), "applied");
});
