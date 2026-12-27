// SW-1572: the text said a manual-dev-host run asks; an autonomous workspace denies it (`Bash(node:*)`).

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

const REPO = path.resolve(import.meta.dirname, "../../..");
const { services } = parse(fs.readFileSync(path.join(REPO, ".werkmeister/services.yaml"), "utf8"), {
  merge: true,
});

test("werkmeister-vscode's validate text hands manual-dev-host to the person in an autonomous workspace", () => {
  const text = services["werkmeister-vscode"].validate;
  assert.doesNotMatch(text, /\(a run asks;/);
  assert.match(text, /autonomous workspace.*the person launches it/);
  assert.match(text, /keeps the window open until every check is answered/);
  assert.match(text, /mid-run files under the printed `workspaces` path/);
});
