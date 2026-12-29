// SW-1484: nothing searched or audited the known-issues file, so rows went stale and repeats got new rows.
// The post-mortem greps it before adding a row; triage prunes and files its rows each week, approved first.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

const REPO = path.resolve(import.meta.dirname, "../../..");
const read = (skill) =>
  fs.readFileSync(path.join(REPO, `plugins/werkmeister/skills/${skill}/SKILL.md`), "utf8");
const flat = (s) => s.replace(/\s+/g, " ");
const postmortem = read("postmortem");
const triage = read("triage");

test("postmortem step 3 searches the known-issues file before choosing, and a match is filed", () => {
  const step3 = flat(
    postmortem.slice(
      postmortem.indexOf("3. **For each problem**"),
      postmortem.indexOf("4. **Triage each"),
    ),
  );
  assert.match(step3, /^3\. \*\*For each problem\*\* first search the known-issues file/);
  assert.match(step3, /for the problem's key words and the file it touches/);
  assert.match(step3, /grep -n -i -E '<key words>\|<file name>' \.\.\/KNOWN-ISSUES\.md/);
  assert.match(step3, /\(no file: no match\)\. A matching row means it has happened before/);
  // the match is filed only after the person accepts it, and the ticket keeps the row's text
  assert.match(step3, /Then show the problem/);
  assert.doesNotMatch(
    step3.slice(0, step3.indexOf("Then show the problem")),
    /file it \(below\)|replace/,
  );
  assert.match(
    step3,
    /links the first occurrence, quoting the row in its body, and that row is replaced with the new key/,
  );
});

test("postmortem steps 4 and 6 add a row only after step 3's search", () => {
  const step4 = flat(
    postmortem.slice(postmortem.indexOf("4. **Triage each"), postmortem.indexOf("5. **Write")),
  );
  assert.match(step4, /run step 3's search for it first: a matching row meets it/);
  assert.match(step4, /Only after step 3's search found no row for it; a match is filed instead/);
  const step6 = flat(postmortem.slice(postmortem.indexOf("6. **Do each accepted action**")));
  assert.match(
    step6,
    /\*\*Known issue\*\* \(a row in `\.\.\/KNOWN-ISSUES\.md`, as in step 4, after step 3's search found no match\)/,
  );
});

test("triage audits the workspaces root's known-issues file, approved before it acts", () => {
  const t = flat(triage);
  assert.match(t, /`KNOWN-ISSUES\.md` in the workspaces root \(`paths\.workspaces_root`/);
  const pass = flat(
    triage.slice(
      triage.indexOf("Then the **known-issues pass**"),
      triage.indexOf("4. **Wait for approval.**"),
    ),
  );
  assert.match(
    pass,
    /\*\*delete:\*\* a Done ticket or a shipped release already fixed it\. Name that ticket or release/,
  );
  assert.match(pass, /\*\*file:\*\* it has come up again/);
  assert.match(
    pass,
    /now meets the filing bar: it cost real time \(one extra gate run or more, a fixup, or a person's time\)/,
  );
  assert.match(pass, /\*\*keep:\*\* the rest/);
  assert.match(
    t,
    /4\. \*\*Wait for approval\.\*\* It's a bulk edit: the order, the groups, the machines, the wave plan and the known-issues pass are approved together/,
  );
  const apply = flat(triage.slice(triage.indexOf("The known-issues pass, on either tracker")));
  assert.match(
    apply,
    /Then replace the row with the key\. For each approved \*\*delete\*\*, remove the row/,
  );
  assert.match(apply, /Edit only the rows the person approved/);
});

test("neither skill names a user's or the werkmeister repo's path for the file (SW-143)", () => {
  for (const text of [postmortem, triage]) {
    assert.doesNotMatch(
      text,
      /~\/features|\/Users\/|features\/KNOWN-ISSUES|plugins\/[^ ]*KNOWN-ISSUES/,
    );
  }
});
