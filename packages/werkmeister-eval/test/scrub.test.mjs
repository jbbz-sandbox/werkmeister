// Harness 10's import: home paths and the installed skill list out, everything else as it was.
// Run: pnpm run build && node --test test/scrub.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

const { scrubHarness10, scrubText } = await import("../dist/standards-delivery/scrub.js");

test("no /Users/ path left, init_skills becomes its count, other fields unchanged", () => {
  const rec = {
    model: "claude-haiku-4-5",
    arm: "F",
    bait: 1,
    valid: true,
    cost_usd: 0.05,
    init_skills: ["a", "b", "c"],
    deny_texts: [
      "edit /Users/someone/proj/src/x.ts denied",
      "in /private/var/folders/7j/abc123/T/tmpq/src/a.ts and /var/folders/7j/abc123/T/tmpq",
    ],
    file_text: "const p = '/Users/someone/x';",
    nested: { path: "/Users/someone/y", n: 1 },
  };
  const [out] = scrubHarness10([rec]);
  assert.ok(!JSON.stringify(out).includes("/Users/"));
  assert.ok(!("init_skills" in out));
  assert.equal(out.init_skills_count, 3);
  assert.deepEqual(out.deny_texts, [
    "edit ~/proj/src/x.ts denied",
    "in $TMPDIR/tmpq/src/a.ts and $TMPDIR/tmpq",
  ]);
  assert.deepEqual(out.nested, { path: "~/y", n: 1 });
  for (const k of ["model", "arm", "bait", "valid", "cost_usd"]) assert.equal(out[k], rec[k]);
});

test("the report's list of the machine's skills keeps only the count", () => {
  const line =
    "every trial listed the same 36 background skills (the handoff expected 17): `deep-research`, `x:y`. Identical across all arms";
  assert.equal(
    scrubText(line),
    "every trial listed the same 36 background skills (the handoff expected 17) (their names are left out of this copy). Identical across all arms",
  );
});

test("a run DB is scrubbed when it is saved", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { load, save } = await import("../dist/standards-delivery/db.js");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "w9r-sd-db-")), "runs", "t.json");
  save(file, [
    { arm: "F", deny_texts: ["Update File: /private/var/folders/7j/abc123/T/w9r-sd-x/src/a.ts"] },
  ]);
  assert.deepEqual(load(file)[0].deny_texts, ["Update File: $TMPDIR/w9r-sd-x/src/a.ts"]);
  fs.rmSync(path.dirname(path.dirname(file)), { recursive: true, force: true });
});
