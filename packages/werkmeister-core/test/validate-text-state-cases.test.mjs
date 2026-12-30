// SW-1685: SW-1648's plan missed three container states and SW-1654's a way past its argument check,
// each found in PR review; werkmeister-core's validate text names those cases for the next plan.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

const { validate } = parse(
  fs.readFileSync(new URL("../../../.werkmeister/services.yaml", import.meta.url), "utf8"),
).services["werkmeister-core"];

test("core validate text lists the container states a state-reading change tests", () => {
  assert.ok(
    validate.includes(
      "A change that picks or reports a container by its state tests each of these: `created`, `starting`, `unhealthy`, `restarting`, `exited` 0, `exited` non-zero from this start, `exited` left by an earlier stop, and a failed setup container. Test each one alone, beside an independent service, and behind a dependency two levels down, or say why one doesn't apply (SW-1685).",
    ),
  );
});

test("core validate text asks a new argument check for an accept list and a bypass test", () => {
  assert.ok(
    validate.includes(
      "A new check on CLI arguments lists what it accepts and refuses the rest, and has a test that tries to get another target past it, program-wide options (`--log-level`) included (SW-1685).",
    ),
  );
});
