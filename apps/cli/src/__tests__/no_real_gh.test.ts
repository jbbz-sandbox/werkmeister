/**
 * SW-1702: a CLI test that called `gh` without faking it started the machine's real one, which wrote
 * under the test's temp HOME after it exited. vitest.config.ts points WERKMEISTER_GH_BIN at a stub that fails.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { run } from "werkmeister-core/proc";

let dir: string;
const fakeGh = (name: string, says: string) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/bin/sh\necho "${says}"\n`, { mode: 0o755 });
  return file;
};
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "no-real-gh-"));
  // Stands in for the machine's gh, so an unfixed config fails here without reaching GitHub.
  fakeGh("gh", "real gh");
  vi.stubEnv("PATH", `${dir}${path.delimiter}${process.env.PATH}`);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

const ghUser = () => run(["gh", "api", "user"], { capture: true });

it("gh without a fake is a failing stub that names the call, never the one on PATH", () => {
  const r = ghUser();
  expect(r.stdout).toBe("");
  expect(r.status).toBe(1);
  expect(r.stderr).toContain("gh called outside withFakeGh: api user");
});

it("a test's own fake gh still answers", () => {
  vi.stubEnv("WERKMEISTER_GH_BIN", fakeGh("fake-gh", "octocat"));
  expect(ghUser()).toMatchObject({ status: 0, stdout: "octocat\n" });
});
