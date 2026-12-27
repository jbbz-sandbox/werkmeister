// SW-1573: SW-1528 stated a failure read only from code as fact, and a whole workspace run found it does not happen.

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildIssuesReportMd } from "../dist/issues_report.js";

test("a bug found only by reading code says so in any body, and names the command that would confirm it", () => {
  const md = buildIssuesReportMd("ws", "", null);
  const how = md.slice(md.indexOf("## How"), md.indexOf("## Body template: bug"));
  assert.match(how, /"read from code, not run"/);
  assert.match(how, /problem statement, whatever headings the body uses/);
  assert.match(how, /names? the command that would confirm it/);
});
