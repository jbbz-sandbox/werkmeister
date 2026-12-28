/** SW-922: --gh-mergeable and --gh-head set the fake gh's pr view; any other value is refused with exit 2. */

import { expect, it, vi } from "vitest";

import { run } from "../../commands/fixture.js";
import { parse } from "../fixture_parse.js";

const SHA = "0123456789abcdef0123456789abcdef01234567";

it("takes GitHub's mergeable states and a full sha or origin", () => {
  const p = parse(["--session", "--gh-mergeable", "CONFLICTING", "--gh-head", "origin", "status"]);
  expect("bad" in p).toBe(false);
  if (!("bad" in p)) {
    expect(p.opts.ghMergeable).toBe("CONFLICTING");
    expect(p.opts.ghHead).toBe("origin");
    expect(p.opts.session).toBe(true);
    expect(p.steps).toEqual([["status"]]);
  }
  const s = parse(["--gh-head", SHA, "status"]);
  expect(!("bad" in s) && s.opts.ghHead).toBe(SHA);
});

it.each([
  [["--gh-mergeable", "conflicting", "status"], "--gh-mergeable"],
  [["--gh-mergeable"], "--gh-mergeable"],
  [["--gh-head", "abc123", "status"], "--gh-head"],
  [["--gh-head", `${SHA}"`, "status"], "--gh-head"],
  [["--gh-head"], "--gh-head"],
])("refuses %j", (argv, flag) => {
  expect(parse(argv)).toMatchObject({ bad: flag });
});

it("exits 2 with the flag's hint", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await run(["--gh-head", "HEAD", "status"], null);
    expect(process.exitCode).toBe(2);
    expect(String(error.mock.calls[0]?.[0])).toMatch(/--gh-head: a 40-hex commit sha, or origin/);
  } finally {
    error.mockRestore();
    process.exitCode = 0;
  }
});
