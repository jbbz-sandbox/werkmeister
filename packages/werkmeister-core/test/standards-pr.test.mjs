// SW-1516: a graduation wrote straight into the standards checkout every workspace reads live; now it goes by PR.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { graduateNoteByPr, reconcileGraduating } from "../dist/graduate.js";
import { AUTONOMOUS_RULES } from "../dist/harness/claude/hooks_gen.js";
import { parseNote } from "../dist/notes.js";
import { closeOut } from "../dist/pr_lifecycle.js";
import { removalBlockers } from "../dist/pr_state.js";
import { openStandardsEdit, publishStandardsEdit, standardsEditDir } from "../dist/standards_pr.js";
import { claudeAllows, withSandboxHome } from "./fixtures.mjs";

const MODULE =
  '---\ndomain: widgets\nsummary: Widget rules\napplies_to: ["**/*.widget.ts"]\n---\n\n' +
  "# Widgets\n\n## Rules\n\n- Something\n\n## Don't\n\n- Not that\n";
const PR = "https://example.test/pr/1";
const git = (dir, ...args) =>
  execFileSync("git", ["-C", dir, ...args], { stdio: "pipe", encoding: "utf8" }).trim();

/** One open PR at most, its draft flag in `<dir>/draft`; fails while `<dir>/fail` exists. */
const GH = (dir) => `#!/bin/sh
echo "$*" >> ${dir}/calls
[ -f ${dir}/fail ] && { echo "gh is down" >&2; exit 1; }
case "$*" in *--draft*|*--undo*) draft=true;; *) draft=false;; esac
case "$2" in
  list) if [ -f ${dir}/draft ]; then echo "[{\\"url\\":\\"${PR}\\",\\"isDraft\\":$(cat ${dir}/draft)}]"; else echo "[]"; fi;;
  create) echo $draft > ${dir}/draft; echo ${PR};;
  ready) echo $draft > ${dir}/draft;;
  view) cat ${dir}/state;;
  *) exit 1;;
esac
`;

/** Run *fn* with a clean standards checkout (its folder is `std`), a bare origin, a workspace with one decision and a fake gh. */
async function fixture(fn, { sub = "" } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "std-pr-")));
  const checkout = path.join(tmp, "standards");
  const std = path.join(checkout, sub);
  const ws = path.join(tmp, "demo");
  const fake = path.join(tmp, "gh");
  const prevGh = process.env.WERKMEISTER_GH_BIN;
  try {
    await withSandboxHome(
      async (home) => {
        fs.writeFileSync(
          path.join(home, "home", ".gitconfig"),
          "[user]\n\tname = t\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n",
        );
        fs.mkdirSync(path.join(std, "widgets"), { recursive: true });
        fs.writeFileSync(path.join(std, "widgets", "STANDARD.md"), MODULE);
        git(tmp, "init", "-q", "--bare", "origin.git");
        git(checkout, "init", "-q");
        git(checkout, "add", "-A");
        git(checkout, "commit", "-qm", "base");
        git(checkout, "remote", "add", "origin", path.join(tmp, "origin.git"));
        git(checkout, "push", "-q", "-u", "origin", "main");
        const notes = path.join(ws, ".werkmeister", "notes");
        fs.mkdirSync(notes, { recursive: true });
        fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "work_type: feature\n");
        const notePath = path.join(notes, "001-decision-size-it.md");
        fs.writeFileSync(notePath, "---\ntype: decision\nstatus: open\n---\n# Size it\n");
        fs.mkdirSync(fake);
        fs.writeFileSync(path.join(fake, "gh"), GH(fake), { mode: 0o755 });
        process.env.WERKMEISTER_GH_BIN = path.join(fake, "gh");

        const before = [git(checkout, "rev-parse", "HEAD"), git(checkout, "status", "--porcelain")];
        const branch = `${os.userInfo().username}/demo-standards`;
        await fn({
          tmp,
          checkout,
          std,
          ws,
          fake,
          branch,
          edit: standardsEditDir(ws),
          note: () => parseNote(notePath),
          calls: () => fs.readFileSync(path.join(fake, "calls"), "utf8").trim().split("\n"),
          draft: () => fs.readFileSync(path.join(fake, "draft"), "utf8").trim(),
          onOrigin: (file) =>
            git(path.join(tmp, "origin.git"), "show", `${branch}:${path.join(sub, file)}`),
          checkoutUntouched: () => {
            assert.equal(git(checkout, "branch", "--show-current"), "main");
            assert.deepEqual(
              [git(checkout, "rev-parse", "HEAD"), git(checkout, "status", "--porcelain")],
              before,
            );
          },
          gone: () => {
            assert.equal(fs.existsSync(standardsEditDir(ws)), false);
            assert.equal(git(checkout, "branch", "--list", branch), "");
          },
        });
      },
      { config: `paths:\n  workspaces_root: ${tmp}\noverrides:\n  standards_dir: ${std}\n` },
    );
  } finally {
    if (prevGh === undefined) delete process.env.WERKMEISTER_GH_BIN;
    else process.env.WERKMEISTER_GH_BIN = prevGh;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const RULE = { domain: "widgets", kind: "rule" };

test("a graduation opens a draft PR, and filling it in makes the PR ready", () =>
  fixture(async (f) => {
    const result = await graduateNoteByPr(f.ws, f.note(), RULE);
    assert.equal(result.pr_url, PR);
    assert.equal(f.draft(), "true");
    assert.match(f.onOrigin("widgets/STANDARD.md"), /TODO\(graduate\)/);
    assert.equal(f.note().frontmatter.status, "graduating");
    f.checkoutUntouched();
    f.gone();

    const { dir, tree } = await openStandardsEdit(f.ws);
    // Everything written: the scaffold, the note, the worktree, the repo that holds its commits, and where they are pushed.
    const written = [
      result.standard_path,
      result.scaffold_path,
      result.note_path,
      dir,
      tree,
      git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir"),
      git(dir, "remote", "get-url", "--push", "origin"),
    ].filter(Boolean);
    assert.ok(written.length >= 6, written.join("\n"));
    for (const p of written) assert.ok(p.startsWith(f.tmp + path.sep), `${p} is outside ${f.tmp}`);
    assert.ok(os.homedir().startsWith(path.join(os.tmpdir(), "werkmeister-home-")), os.homedir());

    const file = path.join(tree, "widgets", "STANDARD.md");
    const filled = fs.readFileSync(file, "utf8").replace(/- \*\*TODO\(graduate\).*/, "- Size it.");
    assert.match(filled, /- Size it\./);
    fs.writeFileSync(file, filled);
    assert.deepEqual(await publishStandardsEdit(f.ws, { title: "Fill it in" }), {
      url: PR,
      branch: f.branch,
      draft: false,
    });
    assert.equal(f.draft(), "false");
    assert.match(f.onOrigin("widgets/STANDARD.md"), /- Size it\./);
    assert.equal(f.calls().filter((c) => c.startsWith("pr create")).length, 1);
    f.checkoutUntouched();
    f.gone();
  }));

test("a standards folder below its repo's root is edited at the same place in the worktree", () =>
  fixture(
    async (f) => {
      const { dir, tree } = await openStandardsEdit(f.ws);
      assert.equal(dir, f.edit);
      assert.equal(tree, path.join(f.edit, "docs/standards/"));
      assert.ok(fs.existsSync(path.join(tree, "widgets", "STANDARD.md")));
    },
    { sub: "docs/standards" },
  ));

test("a failed push or PR keeps the edit, and a rerun finishes it", () =>
  fixture(async (f) => {
    const { tree, opened } = await openStandardsEdit(f.ws);
    assert.equal(opened, true);
    fs.appendFileSync(path.join(tree, "widgets", "STANDARD.md"), "- More\n");
    const origin = path.join(f.tmp, "origin.git");

    fs.renameSync(origin, `${origin}.away`);
    const kept =
      /The edit is kept in .*standards-edit; rerun `werkmeister standards pr --title "More"`/;
    await assert.rejects(publishStandardsEdit(f.ws, { title: "More" }), kept);
    fs.renameSync(`${origin}.away`, origin);

    fs.writeFileSync(path.join(f.fake, "fail"), "");
    await assert.rejects(publishStandardsEdit(f.ws, { title: "More" }), /gh is down[\s\S]*kept in/);
    fs.rmSync(path.join(f.fake, "fail"));
    assert.equal((await openStandardsEdit(f.ws)).opened, false);

    const { url, draft } = await publishStandardsEdit(f.ws, { title: "More" });
    assert.deepEqual([url, draft], [PR, false]);
    assert.equal(git(origin, "rev-list", "--count", `main..${f.branch}`), "1");
    f.checkoutUntouched();
    f.gone();
  }));

test("commits whose worktree was deleted by hand come back with the next edit", () =>
  fixture(async (f) => {
    const { dir, tree } = await openStandardsEdit(f.ws);
    fs.appendFileSync(path.join(tree, "widgets", "STANDARD.md"), "- Kept\n");
    git(dir, "commit", "-qam", "kept");
    fs.rmSync(dir, { recursive: true });
    const again = await openStandardsEdit(f.ws);
    assert.match(
      fs.readFileSync(path.join(again.tree, "widgets", "STANDARD.md"), "utf8"),
      /- Kept/,
    );
  }));

test("a rule's note is graduated once its PR is merged, not while it is open or unpublished", () =>
  fixture(async (f) => {
    const mergedAt = (at) => fs.writeFileSync(path.join(f.fake, "state"), `${at}\n`);
    // An earlier PR of the same branch.
    mergedAt("2026-01-01T00:00:00Z");
    fs.writeFileSync(path.join(f.fake, "fail"), "");
    await assert.rejects(graduateNoteByPr(f.ws, f.note(), RULE), /kept in/);
    fs.rmSync(path.join(f.fake, "fail"));
    assert.deepEqual(reconcileGraduating(f.ws), []);
    const away = `${f.edit}.away`;
    fs.renameSync(f.edit, away);
    assert.deepEqual(reconcileGraduating(f.ws), [], "the edit was dropped by deleting its folder");
    fs.renameSync(away, f.edit);

    await publishStandardsEdit(f.ws, { title: "Size it" });
    mergedAt("");
    assert.deepEqual(reconcileGraduating(f.ws), []);
    assert.equal(f.note().frontmatter.status, "graduating");
    mergedAt("2999-01-01T00:00:00Z");
    assert.equal(reconcileGraduating(f.ws).length, 1);
    assert.equal(f.note().frontmatter.status, "graduated");
  }));

test("GitHub is asked once for all notes, about the workspace's own branch whatever a note says", () =>
  fixture(async (f) => {
    const dir = path.join(f.ws, ".werkmeister", "notes");
    for (const n of ["002", "003"])
      fs.writeFileSync(
        path.join(dir, `${n}-decision-x.md`),
        "---\ntype: decision\nstatus: graduating\ngraduated_to: widgets/STANDARD.md\n" +
          "branch: https://github.com/other/repo/pull/1\npr_since: 2026-01-01T00:00:00Z\n---\n# X\n",
      );
    fs.writeFileSync(path.join(f.fake, "state"), "2999-01-01T00:00:00Z\n");
    assert.equal(reconcileGraduating(f.ws).length, 2);
    assert.deepEqual(f.calls(), [`pr view ${f.branch} --json mergedAt --jq .mergedAt`]);
  }));

test("a workspace whose code worktree is of the standards repo can still open an edit", () =>
  fixture(async (f) => {
    const own = `${os.userInfo().username}/demo`;
    git(f.checkout, "worktree", "add", "-q", "-b", own, path.join(f.ws, "code", "standards"));
    const { tree } = await openStandardsEdit(f.ws);
    assert.ok(fs.existsSync(path.join(tree, "widgets", "STANDARD.md")));
  }));

test("publishing an edit with no changes closes it", () =>
  fixture(async (f) => {
    await openStandardsEdit(f.ws);
    await assert.rejects(publishStandardsEdit(f.ws, { title: "Nothing" }), (e) => {
      assert.match(e.message, /Nothing to publish/);
      assert.doesNotMatch(e.message, /rerun/);
      return true;
    });
    f.gone();
  }));

test("an unattended run is not pre-approved to change the standards", () => {
  for (const name of ["werkmeister", "w9r"]) {
    for (const ok of ["check", "match"])
      assert.ok(claudeAllows(AUTONOMOUS_RULES, `${name} standards ${ok}`), `${name} ${ok}`);
    for (const asks of ["edit", "pr --title x"])
      assert.ok(!claudeAllows(AUTONOMOUS_RULES, `${name} standards ${asks}`), `${name} ${asks}`);
  }
});

test("a graduation refuses to publish someone's unfinished edit", () =>
  fixture(async (f) => {
    const { tree } = await openStandardsEdit(f.ws);
    fs.appendFileSync(path.join(tree, "widgets", "STANDARD.md"), "- Half done\n");
    await assert.rejects(graduateNoteByPr(f.ws, f.note(), RULE), {
      name: "GraduationError",
      message: /has uncommitted changes/,
    });
    assert.equal(f.note().frontmatter.status, "open");
    assert.match(fs.readFileSync(path.join(tree, "widgets", "STANDARD.md"), "utf8"), /Half done/);
  }));

test("a graduation that fails its checks leaves no worktree", () =>
  fixture(async (f) => {
    await assert.rejects(graduateNoteByPr(f.ws, f.note(), { ...RULE, domain: "nope" }), {
      name: "GraduationError",
      message: /no `nope` module/,
    });
    f.gone();
    f.checkoutUntouched();
  }));

test("an unreachable origin is an error, not a reason to write in place", () =>
  fixture(async (f) => {
    fs.rmSync(path.join(f.tmp, "origin.git"), { recursive: true });
    await assert.rejects(graduateNoteByPr(f.ws, f.note(), RULE), { name: "GraduationError" });
    f.checkoutUntouched();
    f.gone();
  }));

test("with no origin a graduation is written in place, with no PR", () =>
  fixture(async (f) => {
    git(f.checkout, "remote", "remove", "origin");
    assert.equal(await openStandardsEdit(f.ws), null);
    const result = await graduateNoteByPr(f.ws, f.note(), RULE);
    assert.equal(result.pr_url, null);
    assert.equal(result.scaffold_path, path.join(f.std, "widgets", "STANDARD.md"));
    assert.match(fs.readFileSync(result.scaffold_path, "utf8"), /TODO\(graduate\)/);
  }));

test("an unpublished edit blocks removing or closing out the workspace", () =>
  fixture(async (f) => {
    assert.deepEqual(await removalBlockers(f.ws, []), []);
    await openStandardsEdit(f.ws);
    const [blocker, ...rest] = await removalBlockers(f.ws, []);
    assert.match(blocker, /an unpublished standards edit is in .*standards-edit/);
    assert.deepEqual(rest, []);
    fs.writeFileSync(path.join(f.ws, "closeout.md"), "");
    assert.deepEqual(await removalBlockers(f.ws, []), [blocker]);
    await assert.rejects(closeOut("demo"), /is not closed out: an unpublished standards edit/);
    assert.ok(fs.existsSync(f.edit));
  }));
