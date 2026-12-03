// SW-1399: runs and post-mortems filed 43% of six weeks' tickets. A ticket only for a real cost or a recurrence;
// one-off friction goes to KNOWN-ISSUES; a filing is typed by what happened.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { buildIssuesReportMd } from "../dist/issues_report.js";
import { RUN_LIMITS } from "../dist/run_start.js";

const REPO = path.resolve(import.meta.dirname, "../../..");
const COST = /cost real time \(one extra gate run or more, a fixup, or a person's time\)/;

test("the run limits file a follow-up only for a real cost with no open match", () => {
  assert.match(RUN_LIMITS, COST);
  assert.match(RUN_LIMITS, /could lose data or is a security gap/); // matches the issues guide's bar
  assert.match(RUN_LIMITS, /`werkmeister issue search` finds no open ticket for it/);
  assert.match(
    RUN_LIMITS,
    /a match, or one-off friction, goes in the stage output for the post-mortem/,
  );
});

test("the issues guide carries the bar and types by what happened", () => {
  const tracker = {
    label: "Jira",
    issueTypes: { bug: "Bug", feature: "Story", task: "Task" },
    filingGuide: () => ({
      row: "| app code | Jira | x |",
      search: "Search first.",
      werkmeister: { where: "Jira", command: "x" },
    }),
  };
  const md = buildIssuesReportMd("ws", "SW-1", tracker);
  const when = md.slice(md.indexOf("## When to file"), md.indexOf("## Bugs: new or existing?"));
  assert.match(when, COST);
  assert.match(when, /comment on that issue instead of filing a new one/);
  assert.match(
    when,
    /an autonomous run, whose run limits allow no comment, notes the match in its stage output/,
  );
  assert.match(when, /`KNOWN-ISSUES.md`; a second occurrence is filed then, linking the first/);
  assert.match(
    md,
    /^\| bug \| something behaves wrong today .*even when the fix reads as "make X do Y" \|/m,
  );
  assert.match(md, /^\| feature \| new behavior that nothing promised before \|/m);
  assert.match(md, /when it meets § When to file, then carry on/);
});

test("the post-mortem files for a cost or a recurrence, and bounds new contract rules", () => {
  const skill = fs.readFileSync(
    path.join(REPO, "plugins/werkmeister/skills/postmortem/SKILL.md"),
    "utf8",
  );
  const step3 = skill.slice(
    skill.indexOf("3. **For each problem**"),
    skill.indexOf("4. **Triage each"),
  );
  assert.match(
    step3.replace(/\s+/g, " "),
    /cost real time in this run \(one extra gate run or more, a fixup, or a person's time\)/,
  );
  assert.match(step3, /has\s+happened before \(`werkmeister issue search` finds it/);
  assert.match(step3, /the ticket then links the first\s+occurrence/);
  assert.match(step3, /one-off friction: a known-issue row/);
  const step6 = skill.slice(skill.indexOf("6. **Do each accepted action**")).replace(/\s+/g, " ");
  assert.match(step6, /is a bug, even when the fix reads as "make X do Y"/);
  assert.match(step6, /names the failure it prevents and the run where it happened/);
  assert.match(step6, /sharpens that rule instead of adding one/);
});
