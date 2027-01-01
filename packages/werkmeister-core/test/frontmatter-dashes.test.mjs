// SW-1774: frontmatter ends at a `---` that starts a line, as parsePrFile reads it. One inside a value or a comment
// must not end it when a field is written.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { updateNoteStatus } from "../dist/graduate.js";
import { parsePrFile } from "../dist/pr_state.js";

const BODY = "\n# Title --- with dashes\n\n---\n\nstatus: not a field\n--- end";

/** What a file with *frontmatter* and *body* reads as once `status: open` is written to it. */
function written(frontmatter, body = BODY) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "frontmatter-"));
  const file = path.join(dir, "pr-app.md");
  try {
    fs.writeFileSync(file, `---\n${frontmatter}\n---\n${body}`);
    updateNoteStatus(file, { status: "open" });
    const text = fs.readFileSync(file, "utf8");
    assert.ok(text.endsWith(`\n---\n${body}`), `the body changed:\n${text}`);
    return parsePrFile(file).fm;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const why = "docs only --- no code";
for (const [what, frontmatter, fields] of [
  ["a quoted value", `skip_review: "${why}"\nbranch: b`, { skip_review: why, branch: "b" }],
  ["a plain value", `skip_review: ${why}\nbranch: b`, { skip_review: why, branch: "b" }],
  ["a comment", "# --- where ---\nworktree: app", { worktree: "app" }],
])
  test(`writing a field keeps the others when ${what} holds --- (SW-1774)`, () => {
    assert.deepEqual(written(`status: draft\n${frontmatter}`), { ...fields, status: "open" });
  });

test("writing a field to plain frontmatter keeps the body, --- and all (SW-1774)", () => {
  assert.deepEqual(written("status: draft\nbranch: b"), { status: "open", branch: "b" });
});

// YAML folds a long value over several lines: none of them may start with the dashes in it.
test("a long value full of --- reads back whole after the next write (SW-1774)", () => {
  const fixing = "--- a word ".repeat(40).trim();
  assert.deepEqual(written(`fixing: "${fixing}"\nstatus: draft`), { fixing, status: "open" });
});

test("a file with Windows line ends keeps its fields and body (SW-1774)", () => {
  const body = "\r\n# Title\r\n---\r\nend";
  const frontmatter = `status: draft\r\nskip_review: ${why}\r\nbranch: b\r`;
  assert.deepEqual(written(frontmatter, body), { status: "open", skip_review: why, branch: "b" });
});

for (const [what, text, after] of [
  [
    "a space after its opening ---",
    "--- \nstatus: draft\nbranch: b\n---\n# T\n---\nend",
    "---\nstatus: open\nbranch: b\n---\n# T\n---\nend",
  ],
  ["empty frontmatter", "---\n---\n# T\n---\nend", "---\nstatus: open\n---\n# T\n---\nend"],
])
  test(`a note with ${what} can still be written (SW-1774)`, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "frontmatter-"));
    const file = path.join(dir, "001-note.md");
    try {
      fs.writeFileSync(file, text);
      updateNoteStatus(file, { status: "open" });
      assert.equal(fs.readFileSync(file, "utf8"), after);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

// Its frontmatter is empty to the writer, which would put the fields in the body.
test("a PR file with its opening --- doubled is refused when it is read (SW-1774)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "frontmatter-"));
  const file = path.join(dir, "pr-app.md");
  try {
    fs.writeFileSync(file, "---\n---\nrepo: x\nbranch: b\n---\n# T\n");
    assert.throws(() => parsePrFile(file), /needs YAML frontmatter/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a file whose frontmatter never closes is refused and left as it was (SW-1774)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "frontmatter-"));
  const file = path.join(dir, "pr-app.md");
  const text = "---\nstatus: draft # --- not the end\n\n# Title\n";
  try {
    fs.writeFileSync(file, text);
    assert.throws(() => updateNoteStatus(file, { status: "open" }), /no frontmatter between ---/);
    assert.equal(fs.readFileSync(file, "utf8"), text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
