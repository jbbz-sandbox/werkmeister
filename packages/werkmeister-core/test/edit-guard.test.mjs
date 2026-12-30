// SW-1357: inside a workspace the Bash hook refuses shell edits of code-worktree files, and git
// restores that would overwrite unstaged edits. Driven through the PR guard's decide(), as the hook runs it.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { decide } from "../dist/pr_guard.js";

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    stdio: "ignore",
  });

/** A workspace (itself a git repo) with a code worktree at code/app, src/a.ts committed twice. */
function withWorkspace(fn) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "edit-guard-")));
  const ws = path.join(tmp, "ws");
  const app = path.join(ws, "code", "app");
  try {
    fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
    fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "feature: f\n");
    fs.mkdirSync(path.join(ws, "stages", "01_x", "output"), { recursive: true });
    fs.mkdirSync(path.join(app, "src"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "scratch"));
    git(ws, "init", "-q");
    git(app, "init", "-q");
    for (const text of ["one\n", "two\n"]) {
      fs.writeFileSync(path.join(app, "src", "a.ts"), text);
      git(app, "add", ".");
      git(app, "commit", "-qm", text.trim());
    }
    const run = (command, cwd = app) => decide({ cwd, tool_name: "Bash", tool_input: { command } });
    fn({ tmp, ws, app, run, file: path.join(app, "src", "a.ts") });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test("refuses sed -i, perl -pi, redirects and heredocs into a code worktree, naming Edit and Write", () =>
  withWorkspace(({ ws, app, run, file }) => {
    for (const cmd of [
      "sed -i '' 's/a/b/' src/a.ts",
      "sed -i.bak s/a/b/ src/a.ts",
      "sed -E -i -e 's/a/b/' src/a.ts",
      "sed -Ei 's/a/b/' src/a.ts",
      "sed --in-place 's/a/b/' src/a.ts",
      "gsed -i 's/a/b/' src/a.ts",
      "perl -pi -e 's/a/b/' src/a.ts",
      "perl -0pi -e 's/a/b/' src/a.ts",
      "perl -i -pe 's/a/b/' src/a.ts",
      "echo x > src/a.ts",
      "echo x >> src/a.ts",
      "echo x >src/new.ts 2>&1",
      "pnpm test &> out.log",
      "> src/a.ts",
      "cat > src/a.ts <<'EOF'\nx\nEOF",
      "cat >> src/a.ts <<EOF\nx\nEOF",
      "cat <<EOF >> src/a.ts\nx\nEOF",
      `cat > ${file} <<EOF\nx\nEOF`,
      "git status && sed -i '' s/a/b/ src/a.ts",
      'for f in src/*.ts; do sed -i "" s/a/b/ "$f"; done',
      "grep -rl a src | xargs sed -i '' s/a/b/",
      "grep -rl a src | xargs sed -i '' '/foo/d'",
      "sed -i s/a/b/ $(grep -rl a src)",
      "(( n > 3 )) && echo x > src/a.ts",
      "[[ $a > b ]] && echo x > src/a.ts",
      "find src -name '*.ts' -exec sed -i '' s/a/b/ {} \\;",
      "bash -c \"sed -i '' s/a/b/ src/a.ts\"",
      "eval 'echo x > src/a.ts'",
    ])
      assert.match(run(cmd) ?? "allowed", /refused.*Edit or Write tool/, cmd);
    for (const cmd of [
      "cd code/app && sed -i '' s/a/b/ src/a.ts",
      "cd code/app/src; cat >> a.ts <<EOF\nx\nEOF",
      "sed -i '' s/a/b/ code/app/src/a.ts",
      "echo x > code/app/src/a.ts",
      "find code/app/src -name '*.ts' -exec sed -i '' s/a/b/ {} +",
    ])
      assert.match(run(cmd, ws) ?? "allowed", /refused.*Edit or Write tool/, cmd);
    assert.equal(fs.readFileSync(path.join(app, "src", "a.ts"), "utf8"), "two\n");
  }));

test("lets reads and writes outside the code worktrees through", () =>
  withWorkspace(({ tmp, ws, run }) => {
    const scratch = path.join(tmp, "scratch");
    for (const cmd of [
      "sed -n '1,5p' src/a.ts",
      "sed -ne '/i/p' src/a.ts",
      "sed 's/a/b/' src/a.ts",
      "perl -ne 'print if /i/' src/a.ts",
      "perl -Mstrict -e 'print 1' src/a.ts",
      `echo x > ${scratch}/x`,
      `cat >> ${scratch}/x <<EOF\nsed -i '' s/a/b/ src/a.ts\nEOF`,
      `sed -i '' s/a/b/ ${scratch}/x`,
      `git diff -- src/a.ts > ${scratch}/fix.patch && git apply -R ${scratch}/fix.patch`,
      'git diff > "$SCRATCH/fix.patch"',
      "pnpm test > /dev/null 2>&1",
      "pnpm test 2>&1 | tail",
      "sort < src/a.ts",
      "echo $((count > limit))",
      "if (( (count) > limit )); then ls; fi",
      "if [[ $a > main ]]; then ls; fi",
      'cd "$(mktemp -d)" && echo x > y',
      `cd src && sed -i '' s/a/b/ ${scratch}/x`,
      "git commit -m 'sed -i and a > b'",
      `cd ${scratch} && echo x > y`,
      "cd ../.. && echo x > stages/01_x/output/x.md",
      "cd - && echo x > y",
    ])
      assert.equal(run(cmd), null, cmd);
    for (const cmd of [
      "sed -i '' s/a/b/ stages/01_x/output/x.md",
      "cat > stages/01_x/output/x.md <<EOF\nx\nEOF",
      // A subshell's cd ends with it.
      "(cd code/app && ls); echo x > stages/01_x/output/x.md",
      "n=$(cd code/app && git log | wc -l); echo $n > stages/01_x/output/x.md",
    ])
      assert.equal(run(cmd, ws), null, cmd);
    assert.equal(run("echo x > y", tmp), null, "outside a workspace");
  }));

test("SW-1655: resolves a variable set to a literal path earlier in the command", () =>
  withWorkspace(({ tmp, ws, app, run }) => {
    const scratch = path.join(tmp, "scratch");
    for (const cmd of [
      `C=${app}; cat > $C/src/x.test.mjs <<'EOF'\nx\nEOF`,
      `C=${app} && echo x > "\${C}/src/a.ts"`,
      `export C=${app}; echo x > $C/src/a.ts`,
      `W=${ws}; C=$W/code/app; echo x > $C/src/a.ts`,
      `C=${app}; (echo x > $C/src/a.ts)`,
      `C=${app}; cd $C && echo x > src/a.ts`,
      `C=${app}; sed -i '' s/a/b/ $C/src/a.ts`,
    ])
      assert.match(run(cmd, ws) ?? "allowed", /in a code worktree.*Edit or Write tool/, cmd);
    for (const cmd of [
      `S=${scratch}; echo x > $S/x`,
      `S=${scratch}; sed -i '' 's/a/b/' $S/opts.test.mjs`,
      `S=${scratch}; perl -pi -e 's/a/b/' $S/opts.test.mjs`,
      `S=${ws}; sed -i '' s/a/b/ $S/stages/01_x/output/x.md`,
      "echo x > $UNKNOWN/src/a.ts",
      `C=${app}; C=$(mktemp -d); echo x > $C/a.ts`,
      `(C=${app}); echo x > $C/a.ts`,
    ])
      assert.equal(run(cmd), null, cmd);
  }));

test("SW-1655: a variable reaches the script of `bash -c` and `eval`", () =>
  withWorkspace(({ tmp, ws, app, run }) => {
    for (const cmd of [
      `C=${app}; bash -c "echo x > $C/src/a.ts"`,
      `C=${app}; bash -c "cp x $C/src/a.ts"`,
      `C=${app}; eval "echo x > $C/src/a.ts"`,
    ])
      assert.match(run(cmd, ws) ?? "allowed", /in a code worktree/, cmd);
    for (const cmd of [
      `S=${tmp}/scratch; bash -c "sed -i s/a/b/ $S/x"`,
      `S=${tmp}/scratch; eval "sed -i s/a/b/ $S/x"`,
      `C=${app}; bash -c 'C=${tmp}/scratch; echo x > $C/x'`,
    ])
      assert.equal(run(cmd), null, cmd);
  }));

test("SW-1655: a variable without one certain value stays unknown", () =>
  withWorkspace(({ tmp, app, run, file }) => {
    const out = `${tmp}/scratch/x.ts`;
    for (const cmd of [
      `f=${out}; for f in src/*.ts; do sed -i s/a/b/ $f; done`,
      "f=; for f in src/*.ts; do sed -i s/a/b/ $f; done",
      `f=${out}; while read -r f; do sed -i s/a/b/ "$f"; done`,
      `if [ -z "$Q" ]; then F=src/a.ts; else F=${out}; fi; sed -i s/a/b/ $F`,
      `F=src/a.ts; F=src/b.ts; F=${out}; sed -i s/a/b/ $F`,
      `F=${out}; F+=" src/a.ts"; sed -i s/a/b/ $F`,
      "F=(src/a.ts src/b.ts); sed -i s/a/b/ $F",
      `F="${out} src/a.ts"; sed -i s/a/b/ $F`,
      `F=${out}; printf -v F src/a.ts; sed -i s/a/b/ $F`,
      `for r in app; do F=${path.dirname(app)}/$r/src/a.ts; sed -i s/a/b/ "$F"; done`,
      `F=${path.dirname(app)}/$(basename "$PWD")/src/a.ts; sed -i s/a/b/ "$F"`,
      "F=`pwd`/src/a.ts; sed -i s/a/b/ $F",
    ])
      assert.match(run(cmd) ?? "allowed", /refused/, cmd);
    fs.writeFileSync(file, "a fix\n");
    for (const cmd of [
      'F="src/a.ts src/b.ts"; git checkout -- $F',
      'F="src/a.ts\nsrc/b.ts"; git restore $F',
      "F='src/{a,b}.ts'; git restore $F",
      `F=${out}; for F in src/*.ts; do git restore "$F"; done`,
    ])
      assert.match(run(cmd) ?? "allowed", /WIP commit/, cmd);
    const prev = process.env.HOME;
    process.env.HOME = path.dirname(app);
    try {
      const cmd = "W=~/app; git checkout -- $W/src/a.ts";
      assert.match(run(cmd) ?? "allowed", /WIP commit/, cmd);
    } finally {
      process.env.HOME = prev;
    }
  }));

test("SW-1655: git -C through a variable is checked too", () =>
  withWorkspace(({ ws, app, run, file }) => {
    fs.writeFileSync(file, "a fix\n");
    const cmd = `C=${app}; git -C $C checkout -- src/a.ts`;
    assert.match(run(cmd, ws) ?? "allowed", /WIP commit/, cmd);
  }));

test("SW-1655: an in-place edit of a path it can't resolve says so", () =>
  withWorkspace(({ run }) => {
    for (const cmd of [
      "sed -i '' 's/a/b/' $UNKNOWN/opts.test.mjs",
      "perl -pi -e 's/a/b/' $UNKNOWN/opts.test.mjs",
      'for f in src/*.ts; do sed -i "" s/a/b/ "$f"; done',
    ]) {
      const reason = run(cmd) ?? "allowed";
      assert.match(reason, /refused.*can't be resolved.*Edit or Write tool/, cmd);
      assert.doesNotMatch(reason, /it edits a file in a code worktree/, cmd);
    }
  }));

test("SW-1655: refuses cp and mv into a code worktree, not out of it or elsewhere", () =>
  withWorkspace(({ tmp, ws, app, run }) => {
    const scratch = path.join(tmp, "scratch");
    for (const cmd of [
      `cp ${scratch}/a.ts src/a.ts`,
      `cp ${scratch}/a.ts src/`,
      `cp ${scratch}/a.ts .`,
      `cp -t src ${scratch}/a.ts`,
      `cp -rtsrc ${scratch}/a`,
      `find ${scratch} -name '*.ts' -exec cp {} src/{} \\;`,
      "find . -name '*.ts' -exec cp {} {}.bak \\;",
      `cp --target-directory=src ${scratch}/a.ts`,
      `mv -f ${scratch}/a.ts ${app}/src/new.ts`,
      `S=${scratch}; F=${app}/src/a.ts; cp $S/a.ts $F`,
    ])
      assert.match(run(cmd) ?? "allowed", /in a code worktree.*Edit or Write tool/, cmd);
    for (const cmd of [
      `cp src/a.ts ${scratch}/a.ts`,
      `S=${scratch}; cp src/a.ts $S/`,
      `mv ${scratch}/a ${scratch}/b`,
      "cp src/a.ts $UNKNOWN",
      `cp -t${scratch} src/a.ts src/b.ts`,
      `cp src/a.ts ${scratch}/ --suffix .bak`,
      `find ${scratch} -name '*.ts' -exec cp {} {}.bak \\;`,
      `find ${scratch} -name '*.ts' -exec sh -c 'mv {} {}.bak' \\;`,
      "cp --help",
    ])
      assert.equal(run(cmd), null, cmd);
    assert.equal(run("cp code/app/src/a.ts stages/01_x/output/", ws), null);
  }));

test("SW-1655: xargs with a placeholder adds no file at the end", () =>
  withWorkspace(({ tmp, run }) => {
    const scratch = path.join(tmp, "scratch");
    for (const cmd of [
      `ls ${scratch} | xargs -I{} cp {} src/`,
      `ls ${scratch} | xargs -I {} mv ${scratch}/{} src/{}`,
      `ls ${scratch} | xargs -0 -n 1 -I % cp % src/`,
      `ls ${scratch} | xargs -i cp {} src/`,
      `ls ${scratch} | xargs --replace=F cp F src/`,
      `ls ${scratch} | xargs -I{} sh -c 'cp {} src/'`,
      "git ls-files | xargs -I{} sh -c 'sed s/a/b/ {} > {}.tmp && mv {}.tmp {}'",
      "ls src/*.ts | xargs -I{} sh -c 'echo x >> {}'",
      "ls src/*.ts | xargs -I{} sh -c '>{}'",
      "ls src/*.ts | xargs -I{} sh -c 'cp {} {}.bak'",
      `ls ${scratch} | xargs cp -t src`,
      "ls src | xargs -I{} sed -i s/a/b/ {}",
      `ls src/*.ts | xargs -I{} cp ${scratch}/x.ts {}`,
      `ls src/*.ts | xargs -I{} mv ${scratch}/x.ts {}`,
      "ls src/*.ts | xargs -I{} cp {} {}.bak",
      `ls src/*.ts | xargs cp ${scratch}/x.ts`,
    ])
      assert.match(run(cmd) ?? "allowed", /refused.*Edit or Write tool/, cmd);
    // The file may be outside the worktree, so the message must not say it is inside.
    for (const cmd of [
      `ls ${scratch}/*.ts | xargs -I{} mv {} {}.old`,
      `ls ${scratch}/*.ts | xargs -I{} sh -c 'mv {} {}.old'`,
    ])
      assert.match(run(cmd) ?? "allowed", /can't be resolved/, cmd);
    for (const cmd of [
      `ls src | xargs -I{} cp src/{} ${scratch}/`,
      `ls src | xargs -I{} cp src/{} ${scratch}/{}.bak`,
      `ls src | xargs cp -t ${scratch}`,
    ])
      assert.equal(run(cmd), null, cmd);
  }));

test("SW-1655: follows pushd like cd", () =>
  withWorkspace(({ tmp, ws, run }) => {
    assert.equal(run(`pushd ${tmp}/scratch && echo x > y`), null);
    const there = `pushd ${tmp}/scratch >/dev/null; ./gen; popd >/dev/null`;
    for (const cmd of [
      `${there}; echo x > src/a.ts`,
      `${there}; sed -i s/a/b/ src/a.ts`,
      `pushd ${tmp}; pushd scratch; popd; popd; echo x > src/a.ts`,
      `pushd ${tmp}; (popd; echo x > src/a.ts)`,
      `pushd ${tmp}; cd scratch; popd; echo x > src/a.ts`,
      `pushd ${tmp}; pushd; echo x > src/a.ts`,
      // Bash stays, or the guard can't tell: both count as staying.
      "popd 2>/dev/null || true; echo x > src/a.ts",
      'pushd "$(git rev-parse --show-toplevel)"; echo x > src/a.ts',
      "pushd +1; echo x > src/a.ts",
      `pushd -n ${tmp}; echo x > src/a.ts`,
    ])
      assert.match(run(cmd) ?? "allowed", /in a code worktree/, cmd);
    for (const cmd of [
      `pushd ${tmp}; pushd scratch; popd; echo x > y`,
      `pushd ${tmp}; (popd); echo x > y`,
      `cd ${tmp}; pushd scratch; popd; echo x > y`,
      `pushd ${tmp}; pushd ${tmp}/scratch; pushd; echo x > y`,
    ])
      assert.equal(run(cmd), null, cmd);
    assert.match(run("pushd code/app && echo x > y", ws) ?? "allowed", /shell redirect into `y`/);
  }));

test("SW-1701: reads bundled xargs options and a wrapper named by its path", () =>
  withWorkspace(({ tmp, run }) => {
    const scratch = path.join(tmp, "scratch");
    for (const cmd of [
      `ls ${scratch} | xargs -0I {} cp {} src/`,
      `ls ${scratch} | xargs -0rI % mv ${scratch}/% src/%`,
      "ls src/*.ts | xargs -0I {} sed -i s/a/b/ {}",
      "/usr/bin/env sed -i s/a/b/ src/a.ts",
    ])
      assert.match(run(cmd) ?? "allowed", /refused.*Edit or Write tool/, cmd);
    assert.equal(run(`ls src | xargs -0I {} cp src/{} ${scratch}/`), null);
  }));

test("SW-1701: refuses xargs cp and mv with both paths piped in", () =>
  withWorkspace(({ tmp, run }) => {
    for (const cmd of [
      `echo ${tmp}/scratch/a.ts src/a.ts | xargs cp`,
      `echo ${tmp}/scratch/a.ts src/a.ts | xargs -n 2 mv -f`,
    ])
      assert.match(run(cmd) ?? "allowed", /can't be resolved/, cmd);
    assert.equal(run(`ls src | xargs cp -t ${tmp}/scratch`), null);
  }));

test("SW-1701: a variable changed later in a loop or through eval is not its first value", () =>
  withWorkspace(({ tmp, app, run }) => {
    const out = `${tmp}/scratch/x.ts`;
    for (const cmd of [
      `F=${out}; for i in 1 2; do sed -i s/a/b/ $F; F=src/a.ts; done`,
      `F=${out}; while read -r x; do\n  sed -i s/a/b/ $F\n  F=src/a.ts\ndone < list`,
      `F=${out}; for i in 1 2; do for j in 1 2; do sed -i s/a/b/ $F; done; F=src/a.ts; done`,
      "for i in 1 2; do cp x $F; F=src/a.ts; done",
      // The condition runs again too.
      `F=${out}; while sed -i s/a/b/ $F; do F=src/a.ts; done`,
      `F=${out}; until true; ! sed -i s/a/b/ $F; do F=src/a.ts; done`,
      `F=${out}; if true; then while sed -i s/a/b/ $F; do F=src/a.ts; done; fi`,
      `F=${out}; eval F=src/a.ts; sed -i s/a/b/ $F`,
      `F=${out}; eval "F=src/a.ts"; perl -pi -e s/a/b/ $F`,
      "eval F=src/a.ts; cp x $F",
      // Refused before too: the later value may never be set.
      `F=${app}/src/a.ts; for i in 1 2; do cp x $F; F=${out}; done`,
      `F=${app}/src/a.ts; false && eval F=${out}; cp x $F`,
      // Reading the body twice must not swap the folders twice for what follows.
      `pushd ${tmp}/scratch; while read -r x; do pushd; done; cp x y`,
    ])
      assert.match(run(cmd) ?? "allowed", /refused/, cmd);
    for (const cmd of [
      `F=${out}; for i in 1 2; do sed -i s/a/b/ $F; done`,
      `for i in 1 2; do F=${out}; sed -i s/a/b/ $F; done`,
      `F=${out}; eval G=src/a.ts; sed -i s/a/b/ $F`,
    ])
      assert.equal(run(cmd), null, cmd);
  }));

test("SW-1701: a fresh `mktemp -d` folder is outside the worktree", () =>
  withWorkspace(({ app, run }) => {
    for (const cmd of [
      `pushd "$(mktemp -d)" && cp -r ${app}/src .`,
      `pushd $(mktemp -d) >/dev/null; cp ${app}/src/a.ts b.ts`,
      "mktemp -d | xargs -I{} cp -r src {}",
      "mktemp -d | xargs -I {} cp -r src {}/copy",
    ])
      assert.equal(run(cmd), null, cmd);
    for (const cmd of [
      `pushd "$(mktemp -d)"; cp x ${app}/src/a.ts`,
      'pushd "$(mktemp -d)"; popd; cp x src/a.ts',
      'pushd "$(git rev-parse --show-toplevel || mktemp -d)"; cp x src/a.ts',
      'pushd "$(mktemp -d -p src)"; cp x a.ts',
      "mktemp -d | xargs -I{} cp {}/x src/a.ts",
      "mktemp -d | xargs -I{} cp x src/{}",
      "(git ls-files; mktemp -d) | xargs -I{} cp x {}",
      "mktemp -d; git ls-files | xargs -I{} cp x {}",
      // Bypasses: the pushd never takes effect, the folder is in the worktree, or xargs runs something else.
      'false && pushd "$(mktemp -d)"; cp x src/a.ts',
      'if [ -n "$X" ]; then pushd "$(mktemp -d)"; fi; cp x src/a.ts',
      'pushd "$(mktemp -d)" | cat; cp x src/a.ts',
      'pushd "$(mktemp -d)" & cp x src/a.ts',
      'export TMPDIR=$PWD/src; pushd "$(mktemp -d)"; cp x a.ts',
      "export TMPDIR=$PWD/src; mktemp -d | xargs -I{} cp x {}",
      "export TMPDIR=$PWD/src; bash -c 'mktemp -d | xargs -I{} cp x {}'",
      'pushd "$(mktemp -d)" && true & cp x src/a.ts',
      'pushd "$(mktemp -d)" && cp x y & cp x src/a.ts',
      'pushd "$(mktemp -d)"; pushd +1; cp x src/a.ts',
      'pushd "$(mktemp -d)"; popd +0; cp x src/a.ts',
      'pushd "$(mktemp -d)"; cp x ~-/src/a.ts',
      'pushd "$(mktemp -d)"; cp x ~1/src/a.ts',
      'pushd "$(mktemp -d)"; cp x $OLDPWD/src/a.ts; cp x src/a.ts',
      'pushd "$(mktemp -d)"; cd ~-; cp x src/a.ts',
      // An option's value is not the destination.
      `pushd "$(mktemp -d)"; cp /tmp/x ${app}/src/a.ts --sparse always`,
      `pushd "$(mktemp -d)"; cp --target-dir ${app}/src ./x`,
      `pushd "$(mktemp -d)"; cp -Zt${app}/src ./x ./y`,
      "mktemp -d | xargs -I{} cp -r --target-dir src {}",
      "mktemp -d | xargs -I{} cp -r -Ztsrc {} {}",
      "mktemp -d | xargs -I{} cp -b x src/a.ts --suff {}",
      "mktemp -d | xargs -I{} -t cp x src/a.ts",
      "mktemp -d | xargs -I{} cd {}; cp x src/a.ts",
    ])
      assert.match(run(cmd) ?? "allowed", /refused/, cmd);
  }));

test("SW-1701: `command -v` only looks its names up", () =>
  withWorkspace(({ run }) => {
    assert.equal(run("command -v cp mv rsync"), null);
    assert.equal(run("command -pv cp mv rsync"), null);
    assert.equal(run("if command -v cp mv rsync; then ls; fi"), null);
    for (const cmd of ["env -u command -v cp x src/a.ts", "xargs -a command -v cp x src/a.ts"])
      assert.match(run(cmd) ?? "allowed", /refused/, cmd);
    assert.match(run("command cp x src/a.ts") ?? "allowed", /refused/);
    assert.match(run("command -p cp x src/a.ts") ?? "allowed", /refused/);
  }));

// Kept refused: the arguments come from the same command, so letting it through would open a miss.
test('SW-1701: a hand-written "$@" destination stays refused', () =>
  withWorkspace(({ run }) => {
    for (const cmd of ['set -- src/a.ts; cp x "$@"', "ls src/*.ts | xargs sh -c 'cp x \"$@\"' _"])
      assert.match(run(cmd) ?? "allowed", /can't be resolved/, cmd);
  }));

test("SW-1655: reads $'…' with an escaped apostrophe as one word", () =>
  withWorkspace(({ run }) => {
    const msg = "fix: don\\'t\\n\\nCo-Authored-By: A <a@b.c>\\nClaude-Session: x";
    assert.equal(run(`git commit -m $'${msg}'`), null);
    assert.match(run(`echo $'it\\'s' > src/a.ts`) ?? "allowed", /shell redirect into `src\/a\.ts`/);
  }));

const RESTORES = [
  "git checkout -- src/a.ts",
  "git checkout src/a.ts",
  "git checkout .",
  "git checkout HEAD -- src/a.ts",
  "git restore src/a.ts",
  "git restore -- src/a.ts",
  "git restore --source HEAD~ src/a.ts",
  "git restore --staged --worktree src/a.ts",
  "git restore -SW src/a.ts",
  "git checkout --ours -- .",
  "git checkout -- $(git diff --name-only)",
  'for f in src/a.ts; do git checkout -- "$f"; done',
  "git diff --name-only | xargs git checkout --",
  "git diff --name-only | xargs git restore",
  "git diff --name-only | xargs -I{} git checkout -- {}",
];

test("refuses git checkout/restore of a path with unstaged edits, suggesting a WIP commit", () =>
  withWorkspace(({ ws, app, run, file }) => {
    for (const cmd of RESTORES) assert.equal(run(cmd), null, `clean: ${cmd}`);
    fs.writeFileSync(file, "a fix\n");
    for (const cmd of RESTORES)
      assert.match(run(cmd) ?? "allowed", /refused.*uncommitted changes.*WIP commit/, cmd);
    for (const cmd of ["git -C code/app checkout -- src/a.ts", "cd code/app && git restore ."])
      assert.match(run(cmd, ws) ?? "allowed", /WIP commit/, cmd);
    for (const cmd of [
      "git restore --staged src/a.ts",
      "git restore -S src/a.ts",
      "git checkout -b src",
      "git checkout main",
      "git checkout -- src/other.ts",
      "git diff -- src/a.ts",
    ])
      assert.equal(run(cmd), null, cmd);
    assert.equal(fs.readFileSync(file, "utf8"), "a fix\n");
    git(app, "commit", "-qam", "wip");
    assert.equal(run("git checkout -- src/a.ts"), null, "after the WIP commit");
  }));

test("lets the contracts' own restore recipes and a deleted file through", () =>
  withWorkspace(({ app, run, file }) => {
    // BASE_BUILD_RED: check out the unfixed source, then restore it over the staged result.
    git(app, "checkout", "HEAD~", "--", "src/a.ts");
    assert.equal(run("git checkout HEAD -- src/a.ts"), null);
    git(app, "checkout", "HEAD", "--", "src/a.ts");
    fs.rmSync(file);
    assert.equal(run("git checkout -- src/a.ts"), null);
  }));

test("lets a conflicted file be resolved, but not other edits beside it be lost", () =>
  withWorkspace(({ app, run, file }) => {
    fs.writeFileSync(path.join(app, "b.ts"), "b\n");
    git(app, "add", ".");
    git(app, "commit", "-qm", "b");
    git(app, "branch", "side");
    for (const [text, to] of [
      ["main\n", "side"],
      ["side\n", null],
    ]) {
      fs.writeFileSync(file, text);
      git(app, "commit", "-qam", text.trim());
      if (to) git(app, "checkout", "-q", to);
    }
    assert.throws(() => git(app, "merge", "-"), "the merge conflicts");
    const all = ["git checkout --theirs -- .", "git checkout HEAD -- .", "git restore --ours ."];
    for (const cmd of [...all, "git checkout HEAD -- src/a.ts"]) assert.equal(run(cmd), null, cmd);
    fs.writeFileSync(path.join(app, "b.ts"), "an edit\n");
    for (const cmd of all) assert.match(run(cmd) ?? "allowed", /changes in `b\.ts`/, cmd);
  }));

test("the hook entry prints a deny for a refused command and nothing for an allowed one", () =>
  withWorkspace(({ app }) => {
    const entry = path.join(import.meta.dirname, "..", "dist", "pr_guard.js");
    const hook = (command) =>
      spawnSync(
        process.execPath,
        ["--input-type=module", "-e", `import { main } from ${JSON.stringify(entry)}; main();`],
        {
          input: JSON.stringify({ cwd: app, tool_name: "Bash", tool_input: { command } }),
          encoding: "utf8",
        },
      ).stdout;
    const out = JSON.parse(hook("sed -i '' s/a/b/ src/a.ts")).hookSpecificOutput;
    assert.equal(out.permissionDecision, "deny");
    assert.match(out.permissionDecisionReason, /`sed -i` on `src\/a\.ts`/);
    assert.equal(hook("sed -n 1p src/a.ts"), "");
  }));
