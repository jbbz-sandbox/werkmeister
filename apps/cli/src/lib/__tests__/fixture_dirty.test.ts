/** SW-1391: `--dirty` takes only paths `--change` would, as many as given. */

import { expect, it } from "vitest";

import { parse } from "../../commands/fixture.js";

it("takes repo-relative paths, repeated, beside --change", () => {
  const { opts } = parse(
    "--gate --dirty a/x.ts --change c.md --dirty b.ts pr gate".split(" "),
    null,
  );
  expect([opts?.dirty, opts?.change]).toEqual([["a/x.ts", "b.ts"], "c.md"]);
});

it("refuses a path outside the code repo or in its .git", () => {
  for (const p of ["/etc/x", "../x", "a/../../x", ".GIT/config", "a/.git/x", "--version", ""])
    expect(parse(["--gate", "--dirty", p, "pr", "gate"], null), p).toEqual({ bad: "--dirty" });
});
