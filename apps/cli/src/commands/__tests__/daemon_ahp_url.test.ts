/** `werkmeister daemon ahp-url` (SW-1645) on the built CLI, under a temp HOME. It asks no daemon. */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { execAsync } from "../../lib/__tests__/helpers/exec_async.js";

/** Built by the `test` script. */
const MAIN = path.resolve(fileURLToPath(import.meta.url), "../../../../dist/main.js");

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "daemon-ahp-url-"));
  fs.mkdirSync(path.join(home, ".werkmeister"));
  fs.writeFileSync(path.join(home, ".werkmeister", "config.yaml"), "version: 1\n");
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const ahpUrl = (...argv: string[]) =>
  execAsync(process.execPath, [MAIN, "daemon", "ahp-url", ...argv], {
    cwd: home,
    env: {
      ...process.env,
      HOME: home,
      WERKMEISTER_CONFIG_FILE: path.join(home, ".werkmeister", "config.yaml"),
    },
  });

it("prints only the address on stdout, the same one twice, and another after --new-token", async () => {
  const first = await ahpUrl();
  expect(first.stdout).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/ahp\?tkn=[0-9a-f]{64}\n$/);
  expect(first.stderr).toContain("Sessions: Add WebSocket Host...");
  const token = () => fs.readFileSync(path.join(home, ".werkmeister", "ahp-token"), "utf8").trim();
  expect(first.stdout.trim().endsWith(`tkn=${token()}`)).toBe(true);
  expect(first.stderr).not.toContain(token());

  expect((await ahpUrl()).stdout).toBe(first.stdout);

  const replaced = await ahpUrl("--new-token");
  expect(replaced.stdout).not.toBe(first.stdout);
  expect(replaced.stdout.trim().endsWith(`tkn=${token()}`)).toBe(true);
});
