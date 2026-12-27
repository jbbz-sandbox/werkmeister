import type { On } from "claude-code";
import { test as baseTest, expect, mock } from "claude-code/testing";

// The engine's 5 s default timed out cases on a loaded host (SW-666).
const test: typeof baseTest = (name, ...rest) => {
  const [options, body] = rest.length === 1 ? [{}, rest[0]] : rest;
  baseTest(name, { timeoutMs: 30_000, ...options }, body);
};

const WS = "/features/ws";
const NOW = Date.parse("2026-11-25T12:00:00Z");
const file = (name: string, mtimeMs = 0) => ({
  name,
  kind: "file" as const,
  size: 0,
  mtimeMs,
  isLink: false,
});

/** A workspace at WS with one proposed review.md, and `.werkmeister/gate-running` beaten at *beat* (none if undefined). */
function seed(on: On, beat?: number) {
  mock.clock(on, { now: NOW });
  on("classic.Stop", () => ({}));
  on("fs.exists", (_$, e) => ({ value: e.path === `${WS}/.werkmeister/workspace.yml` }));
  on("fs.list", (_$, e) => ({
    value:
      e.path === `${WS}/stages`
        ? [{ ...file("03_exercise"), kind: "dir" as const }]
        : e.path === `${WS}/stages/03_exercise/output`
          ? [file("review.md")]
          : e.path === `${WS}/.werkmeister`
            ? [file("last-exec", NOW), ...(beat === undefined ? [] : [file("gate-running", beat)])]
            : [],
  }));
  on("fs.read", (_$, e) => ({
    value: e.path === `${WS}/stages/03_exercise/output/review.md` ? "status: proposed\n" : "",
  }));
}

test("a turn that ends while the gate runs gets no proposed-item prompt (SW-1213)", async ($, on) => {
  seed(on, NOW - 30_000);
  expect((await $.classic.Stop({ stop_hook_active: false, cwd: WS })).block).toBeUndefined();
});

test("a marker a killed gate left stops counting after 3 missed beats (SW-1213)", async ($, on) => {
  seed(on, NOW - 3 * 60_000);
  expect((await $.classic.Stop({ stop_hook_active: false, cwd: WS })).block).toMatch(
    /^1 proposed item in stages\/03_exercise\/output\/review\.md/,
  );
});

test("with no gate running, a proposed item blocks; a fresh last-exec alone does not count (SW-1213)", async ($, on) => {
  seed(on);
  expect((await $.classic.Stop({ stop_hook_active: false, cwd: WS })).block).toMatch(
    /^1 proposed item/,
  );
});

// SW-1240: a draft PR file does not wait on the gate, so a running gate must not hide it.
test("while a gate runs, a draft PR file still blocks and a proposed item still does not (SW-1240)", async ($, on) => {
  mock.clock(on, { now: NOW });
  on("classic.Stop", () => ({}));
  on("fs.exists", (_$, e) => ({ value: e.path === `${WS}/.werkmeister/workspace.yml` }));
  on("fs.list", (_$, e) => ({
    value:
      e.path === `${WS}/stages`
        ? [{ ...file("04_propose"), kind: "dir" as const }]
        : e.path === `${WS}/stages/04_propose/output`
          ? [file("review.md"), file("pr-werkmeister.md")]
          : e.path === `${WS}/.werkmeister`
            ? [file("gate-running", NOW - 30_000)]
            : [],
  }));
  on("fs.read", (_$, e) => ({
    value: e.path.endsWith("review.md")
      ? "status: proposed\n"
      : e.path.endsWith("pr-werkmeister.md")
        ? "repo: o/r\nstatus: draft\n"
        : "",
  }));
  const r = await $.classic.Stop({ stop_hook_active: false, cwd: WS });
  expect(r.block).toMatch(/^Draft PR file stages\/04_propose\/output\/pr-werkmeister\.md: /);
  expect(r.block).not.toContain("proposed item");
});

// SW-1556: the draft's approval left as many items as were asked, so the freed review read as deferred.
for (const held of ["gate", "background task"])
  test(`a review a ${held} held back is asked after the draft PR file, in the same turn (SW-1556)`, async ($, on) => {
    let running = true;
    let draft = "draft";
    mock.clock(on, { now: NOW });
    on("classic.Stop", () => ({}));
    on("fs.exists", (_$, e) => ({ value: e.path === `${WS}/.werkmeister/workspace.yml` }));
    on("fs.list", (_$, e) => ({
      value:
        e.path === `${WS}/stages`
          ? [{ ...file("04_propose"), kind: "dir" as const }]
          : e.path === `${WS}/stages/04_propose/output`
            ? [file("review.md"), file("pr-werkmeister.md")]
            : e.path === `${WS}/.werkmeister` && held === "gate" && running
              ? [file("gate-running", NOW)]
              : [],
    }));
    on("fs.read", (_$, e) => ({
      value: e.path.endsWith("review.md")
        ? "status: proposed\n"
        : e.path.endsWith("pr-werkmeister.md")
          ? `repo: o/r\nstatus: ${draft}\n`
          : "",
    }));
    const stop = (stop_hook_active: boolean) =>
      $.classic.Stop({
        stop_hook_active,
        cwd: WS,
        background_tasks:
          held !== "gate" && running
            ? [{ id: "t1", type: "subagent", status: "running", description: "review" }]
            : [],
      });
    expect((await stop(false)).block).toMatch(/^Draft PR file /);
    draft = "approved";
    running = false;
    expect((await stop(true)).block).toMatch(/^1 proposed item/);
  });
