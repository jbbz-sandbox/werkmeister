/** SW-1255: the usage says feature up, pr gate and pr open need the compose.yml only init writes, with the working forms. */

import { expect, it, vi } from "vitest";

import { run } from "../../commands/fixture.js";

it("the usage names init before feature up, pr gate and pr open (SW-1255)", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await run(["--issue", "bad", "status"], null);
    const usage = String(error.mock.calls.at(-1)?.[0]);
    expect(usage).toMatch(/feature up, pr gate and pr open need init's compose\.yml/);
    expect(usage).toMatch(/workspace init --no-build --then feature up\b/);
    expect(usage).toMatch(/--gate workspace init --no-build --then pr open\b/);
  } finally {
    error.mockRestore();
    process.exitCode = 0;
  }
});
