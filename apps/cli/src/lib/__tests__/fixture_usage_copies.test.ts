/**
 * SW-1524: with-fixture-workspace's usage line is copied by hand; a new flag missed copies with no test failing.
 * The generated script's `# usage:` line is the source. Core tests pin the services.yaml and snapshot copies to it.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { expect, it } from "vitest";

const REPO = path.resolve(import.meta.dirname, "../../../../..");
const FIXTURE = "apps/cli/src/commands/fixture.ts";
const SCRIPT = "packages/werkmeister-core/src/temp_home.ts";
const line = (file: string, re: RegExp) =>
  re.exec(fs.readFileSync(path.join(REPO, file), "utf8"))?.[1] ?? `no match in ${file}`;

const source = line(SCRIPT, /^# usage: with-fixture-workspace (.*)$/m);

it("fixture.ts's USAGE lists the flags the generated script's usage line lists", () => {
  expect(line(FIXTURE, /"usage: with-fixture-workspace (.*?)\\n/)).toBe(source);
});

it("fixture.ts's header comment lists them too", () => {
  // It documents `internal fixture`, which --no-wait (with-temp-home's own) never reaches.
  const inner = source.replace("[--no-wait] ", "").replaceAll("<werkmeister args>", "<args>");
  expect(line(FIXTURE, /^ \* werkmeister internal fixture (.*)$/m)).toBe(inner);
});

it("the service's validate text names every copy a new flag must update", () => {
  const rule = line(
    ".werkmeister/services.yaml",
    /(A new `with-fixture-workspace` flag updates all five copies.*)/,
  );
  for (const copy of [
    "`USAGE`",
    "header comment",
    FIXTURE,
    SCRIPT,
    "packages/werkmeister-core/test/strategy-jit.snapshot.json",
    "`Usage:` line",
  ])
    expect(rule).toContain(copy);
});
