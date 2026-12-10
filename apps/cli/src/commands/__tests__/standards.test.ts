/**
 * `werkmeister standards check` fails only on an archetype some service uses
 * (SW-1446): a registry default whose module this checkout lacks yet warns and
 * exits 0. Runs the real checkStandards against a temp config, never ~/.werkmeister.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, type MockInstance, vi } from "vitest";
import { type LogEvent, withReporter } from "werkmeister-core/reporter";
import { run } from "../standards.js";

let tmp: string;
let exit: MockInstance<typeof process.exit>;

function setup(service: string): void {
  const tree = path.join(tmp, "standards");
  const repos = path.join(tmp, "repos");
  fs.mkdirSync(tree);
  fs.mkdirSync(repos);
  fs.writeFileSync(
    path.join(tree, "demo.md"),
    "---\ndomain: demo\nsummary: a well-formed module\napplies_to:\n  - '**/*.ts'\n---\n\n# Demo\n",
  );
  fs.writeFileSync(
    path.join(tmp, "config.yaml"),
    // services_yaml pinned: the override beats a WERKMEISTER_SERVICES_YAML exported by env.sh.
    `version: 1\npaths:\n  repos_root: ${repos}\noverrides:\n  standards_dir: ${tree}\n  services_yaml: ${path.join(tmp, "services.yaml")}\n`,
  );
  fs.writeFileSync(
    path.join(tmp, "services.yaml"),
    `archetypes:\n  newbie:\n    standards: [missing]\nservices:\n  web:\n${service}`,
  );
}

async function check(): Promise<LogEvent[]> {
  const events: LogEvent[] = [];
  await withReporter({ emit: (e) => events.push(e), passthrough: false }, () => run({}));
  return events;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "std-check-"));
  process.env.WERKMEISTER_CONFIG_FILE = path.join(tmp, "config.yaml");
  exit = vi.spyOn(process, "exit").mockImplementation(((code: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.WERKMEISTER_CONFIG_FILE;
  fs.rmSync(tmp, { recursive: true, force: true });
});

it("warns about an unused archetype's missing module and exits 0", async () => {
  setup("    type: api\n");
  const events = await check();
  expect(exit).not.toHaveBeenCalled();
  const warns = events.filter((e) => e.level === "warn").map((e) => ("msg" in e ? e.msg : ""));
  expect(warns).toHaveLength(1);
  expect(warns[0]).toContain("archetype 'newbie'");
  expect(warns[0]).toContain("'missing'");
  expect(events.some((e) => e.level === "ok")).toBe(true);
});

it("fails when a service uses the archetype", async () => {
  setup("    archetype: newbie\n");
  await expect(check()).rejects.toThrow("exit 1");
});
