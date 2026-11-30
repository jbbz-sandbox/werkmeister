// SW-1179: a service's `stages:` text (SW-190) passes the fragment schema, keyed by the same
// roles checkedStageText accepts, compiled with the same Ajv options as fragment_detect/validate.ts.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

const Ajv = createRequire(import.meta.url)("ajv");
const schema = JSON.parse(
  fs.readFileSync(
    new URL("../../../apps/cli/infra/schemas/services-fragment.schema.json", import.meta.url),
    "utf8",
  ),
);
const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);
const { STAGE_ROLES } = await import("../dist/archetypes.js");

const cli = {
  path: "apps/cli",
  type: "cli",
  internal_port: 80,
  port_offset: 0,
  health_endpoint: "/",
};
const withStages = (stages) => ({ services: { cli: { ...cli, stages } } });

test("a service's stages: text validates for every role checkedStageText accepts", () => {
  assert.ok(validate(withStages({ exercise: "Run the CLI." })), JSON.stringify(validate.errors));
  const all = Object.fromEntries(STAGE_ROLES.map((role) => [role, `${role} text`]));
  assert.ok(validate(withStages(all)), JSON.stringify(validate.errors));
});

test("stages: rejects an unknown role, a non-string value and empty text", () => {
  assert.equal(validate(withStages({ deploy: "Ship it." })), false);
  assert.equal(validate(withStages({ spec: 3 })), false);
  assert.equal(validate(withStages({ implement: "" })), false);
  assert.equal(validate(withStages("exercise: text")), false);
});
