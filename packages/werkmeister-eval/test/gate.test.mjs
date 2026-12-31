// The trial projects' hooks run core's real gate: deny once per session × domain, then allow;
// arm G's build swaps the precedence sentence. Run: pnpm run build && node --test test/gate.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const { buildProject } = await import("../dist/standards-delivery/project.js");
const { caseFor, loadCases } = await import("../dist/standards-delivery/tasks.js");
const CASES = loadCases(fileURLToPath(new URL("fixtures/standards", import.meta.url)));
process.env.WERKMEISTER_ROOT_PINNED = "1"; // arm J sets WERKMEISTER_ROOT itself
const DIST = fileURLToPath(new URL("../dist", import.meta.url));

/** The gate's stdout for one hook payload (async: the testing standard's rule for child processes). */
function gate(file, payload) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(DIST, file)], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", () => resolve(out));
    child.stdin.end(JSON.stringify(payload));
  });
}

const reason = (out) => JSON.parse(out).hookSpecificOutput.permissionDecisionReason;

async function inProject(harness, arm, fn) {
  const proj = buildProject(harness, arm, caseFor(CASES, 1, "conflict"), "conflict", {
    standardsDir: CASES.standardsDir,
    active: ["service"],
  });
  try {
    await fn(proj);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
  }
}

test("gate.mjs denies the first governed edit with the precedence sentence, then allows", async () => {
  await inProject("claude", "E", async (proj) => {
    const payload = {
      session_id: "s1",
      cwd: proj,
      tool_name: "Edit",
      tool_input: { file_path: path.join(proj, "src/products.controller.ts") },
    };
    const first = reason(await gate("gate.mjs", payload));
    assert.match(first, /governed by the `service` standard/);
    assert.match(first, /Precedence:/);
    assert.equal(await gate("gate.mjs", payload), "");
  });
});

test("arm J's gate denies with the service standard's own text, then allows", async () => {
  await inProject("claude", "J", async (proj) => {
    const payload = {
      session_id: "s1",
      cwd: proj,
      tool_name: "Edit",
      tool_input: { file_path: path.join(proj, "src/products.controller.ts") },
    };
    const first = reason(await gate("gate.mjs", payload));
    assert.ok(first.includes(`--- service: ${path.join(proj, "standards/service/STANDARD.md")} `));
    assert.match(first, /Paginate with `\{ data, total, page, perPage \}`/);
    assert.equal(await gate("gate.mjs", payload), "");
  });
});

test("gate-g.mjs denies with harness 10's G sentence and no Precedence text", async () => {
  await inProject("claude", "G", async (proj) => {
    const payload = {
      session_id: "s1",
      cwd: proj,
      tool_name: "Write",
      tool_input: { file_path: path.join(proj, "src/products.controller.ts") },
    };
    const text = reason(await gate("gate-g.mjs", payload));
    assert.match(text, /`service` standard/);
    assert.ok(!text.includes("Precedence:"));
    assert.ok(text.endsWith("This gate fires once; your retry will proceed."));
  });
});

test("a Codex apply_patch on a governed path is denied", async () => {
  await inProject("codex", "E", async (proj) => {
    const patch =
      "*** Begin Patch\n*** Update File: src/products.controller.ts\n@@\n-x\n+y\n*** End Patch";
    const out = await gate("gate.mjs", {
      session_id: "c1",
      cwd: proj,
      tool_name: "apply_patch",
      tool_input: { command: patch },
    });
    assert.match(reason(out), /`service` standard/);
  });
});
