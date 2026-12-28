// SW-1624: a decision found mid-stage sat in a status update; the question tool was tied to the stage check.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const ASK = (tool) =>
  `Ask anything you need from the person through \`${tool}\`, in the turn you find out you need it`;
const NOT_ASKED = "A question or a decision left in a reply, or announced for later, is not asked.";

/** Init a workspace with these workspace.yml lines; returns its stage contracts and AGENTS.md. */
async function generate(...lines) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ask-anything-"));
  try {
    fs.mkdirSync(path.join(root, ".werkmeister"));
    fs.writeFileSync(
      path.join(root, ".werkmeister", "workspace.yml"),
      `${["task: Ask", "work_type: feature", ...lines].join("\n")}\n`,
    );
    await withSandboxHome(() => withReporter(collectingReporter(), () => initWorkspace({}, root)));
    const stages = path.join(root, "stages");
    return {
      contracts: fs.existsSync(stages)
        ? fs
            .readdirSync(stages)
            .sort()
            .map((d) => fs.readFileSync(path.join(stages, d, "CONTEXT.md"), "utf8"))
        : [],
      agents: fs.readFileSync(path.join(root, "AGENTS.md"), "utf8"),
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("interactive icm: every human check asks anything, when it comes up, through the question tool", async () => {
  const { contracts } = await generate("context_strategy: icm");
  assert.equal(contracts.length, 4);
  for (const c of contracts) {
    const check = c.slice(c.indexOf("## Human check"));
    assert.ok(check.includes(`${ASK("AskUserQuestion")}, this check included`), c.split("\n")[0]);
    assert.ok(check.includes(NOT_ASKED), c.split("\n")[0]);
  }
});

test("autonomous icm keeps its own rule: record the decision, ask only for the PR file", async () => {
  const { contracts } = await generate("context_strategy: icm", "autonomous: true");
  assert.equal(contracts.length, 4);
  for (const c of contracts) assert.doesNotMatch(c, /Ask anything you need/, c.split("\n")[0]);
  assert.match(contracts[0], /record each decision — and anything you would have asked a person —/);
  assert.match(contracts.at(-1), /Ask this check through `AskUserQuestion`: at most 4 questions/);
});

test("icm with no question tool keeps the plain-text block", async () => {
  const { contracts } = await generate("context_strategy: icm", "harness: cursor");
  assert.equal(contracts.length, 4);
  for (const c of contracts) {
    assert.match(c, /Ask this check as one numbered block at the end of your reply/);
    assert.doesNotMatch(c, /Ask anything you need/);
  }
});

test("interactive jit: AGENTS.md says it with the harness's own tool", async () => {
  for (const [line, tool] of [
    ["harness: claude", "AskUserQuestion"],
    ["harness: opencode", "question"],
  ]) {
    const { agents } = await generate("context_strategy: jit", line);
    assert.ok(agents.includes(`${ASK(tool)}. ${NOT_ASKED}`), line);
  }
});

test("jit leaves it out with no question tool, and in an autonomous run", async () => {
  for (const line of ["harness: cursor", "autonomous: true"]) {
    const { agents } = await generate("context_strategy: jit", line);
    assert.doesNotMatch(agents, /Ask anything you need/, line);
  }
});
