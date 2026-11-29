// SW-1269: actionlint runs on .github/workflows from the gate's lint row and from CI, at one pinned version.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

const read = (rel) => readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8");
const RUN = "pnpm run lint:workflows";

test("the gate's lint row runs lint:workflows", () => {
  assert.ok(parse(read(".werkmeister/services.yaml")).repo.lint.split(" && ").includes(RUN));
});

test("CI's test job runs lint:workflows", () => {
  const steps = parse(read(".github/workflows/ci.yml")).jobs.test.steps;
  assert.ok(steps.some((s) => s.run === RUN));
});

test("lint:workflows is actionlint at an exact version", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.scripts["lint:workflows"], "node-actionlint");
  assert.match(pkg.devDependencies["@tktco/node-actionlint"], /^\d+\.\d+\.\d+$/);
});
