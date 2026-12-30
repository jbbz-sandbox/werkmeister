/** SW-1667: links between standards resolve on disk, `standards check` names one that doesn't, and JIT skills render them. */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type LogEvent, withReporter } from "werkmeister-core/reporter";
import { generateSkills } from "werkmeister-core/skill_gen";
import { run } from "../standards.js";

let tmp: string;
let tree: string;
const put = (file: string, body: string) => {
  const target = path.join(tree, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const domain = path.basename(path.dirname(target));
  const front = `---\ndomain: ${domain}\nsummary: a module\napplies_to:\n  - '**/*.ts'\n---\n\n`;
  fs.writeFileSync(target, (file.endsWith("STANDARD.md") ? front : "") + body);
};

/** The check's warnings, once it has passed. */
async function warnings(args: Record<string, unknown>): Promise<string[]> {
  const exit = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
  const events: LogEvent[] = [];
  await withReporter({ emit: (e) => events.push(e), passthrough: false }, () => run(args));
  expect(events.some((e) => e.level === "ok")).toBe(true);
  expect(exit).not.toHaveBeenCalled();
  return events.filter((e) => e.level === "warn").map((e) => ("msg" in e ? e.msg : ""));
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "std-check-links-"));
  tree = path.join(tmp, "tree");
  fs.mkdirSync(path.join(tmp, "repos"));
  fs.writeFileSync(
    path.join(tmp, "config.yaml"),
    `version: 1\npaths:\n  repos_root: ${tmp}/repos\noverrides:\n  standards_dir: ${tree}\n  services_yaml: ${tmp}/services.yaml\n`,
  );
  fs.writeFileSync(path.join(tmp, "services.yaml"), "services: {}\n");
  vi.stubEnv("WERKMEISTER_CONFIG_FILE", path.join(tmp, "config.yaml"));
  put("comments/STANDARD.md", "# Comments\n");
  put("repos/app.md", "# app\n");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

it("names the file and target of a broken link, and still exits 0", async () => {
  put("data/STANDARD.md", "[ok](../comments/STANDARD.md) [ok](../repos/) [old](comments.md)\n");
  expect(await warnings({ tree })).toEqual([
    "data/STANDARD.md: link to `comments.md` points at nothing",
  ]);
});

it("checks a reference from its own folder and a link's file without its anchor", async () => {
  put("data/STANDARD.md", "[a](references/a.md)\n");
  put("data/references/a.md", "[b](../STANDARD.md#x) [c](gone.md#x)\n");
  expect(await warnings({ tree })).toEqual([
    "data/references/a.md: link to `gone.md#x` points at nothing",
  ]);
});

it("names a link that no path lookup can follow: through a file, or too long a name", async () => {
  const long = "x".repeat(300);
  put("data/STANDARD.md", `[a](../comments/STANDARD.md/rules) [b](${long})\n`);
  expect(await warnings({ tree })).toEqual([
    "data/STANDARD.md: link to `../comments/STANDARD.md/rules` points at nothing",
    `data/STANDARD.md: link to \`${long}\` points at nothing`,
  ]);
});

it("leaves URLs, anchors and links shown as code alone", async () => {
  put(
    "data/STANDARD.md",
    "[a](https://x.dev/y.md) [b](mailto:a@b.dev) [c](#rules) `[d](d.md)`\n\n```md\n[e](e.md)\n```\n",
  );
  expect(await warnings({ tree })).toEqual([]);
});

it.each([
  ["wraps", "Run `werkmeister\nstandards` and see [x](gone.md) or `z`.\n"],
  ["quotes a backtick", "- Use `` ` `` marks.\n- See [x](gone.md).\n- Run `z`.\n"],
  ["is never closed", "- A stray ` mark.\n- See [x](gone.md).\n- Run `z`.\n"],
])("sees a broken link after inline code that %s", async (_, body) => {
  put("data/STANDARD.md", body);
  expect(await warnings({ tree })).toEqual([
    "data/STANDARD.md: link to `gone.md` points at nothing",
  ]);
});

it("reports a link that leaves the repo even when its target exists, but not one that leaves only the tree", async () => {
  tree = path.join(tmp, "org/docs/standards");
  put("data/STANDARD.md", "[in](../../guide.md) [out](../../../../services.yaml)\n");
  fs.writeFileSync(path.join(tmp, "org/docs/guide.md"), "# guide\n");
  execFileSync("git", ["init", "-q"], { cwd: path.join(tmp, "org") });
  const out = [
    "data/STANDARD.md: link to `../../../../services.yaml` leaves the repo; use a full URL",
  ];
  expect(await warnings({ tree })).toEqual(out);
  fs.symlinkSync(tree, path.join(tmp, "linked"));
  expect(await warnings({ tree: path.join(tmp, "linked") })).toEqual(out);
});

it("says the same of a link through a symlink whether or not its target exists", async () => {
  put("data/STANDARD.md", "[a](../esc/services.yaml) [b](../esc/none.yaml)\n");
  fs.symlinkSync(tmp, path.join(tree, "esc"));
  expect(await warnings({ tree })).toEqual([]);
});

it("without --tree, checks a repo's own standards too and names the repo", async () => {
  const global = tree;
  tree = path.join(tmp, "repos/app/.werkmeister/standards");
  put("house/STANDARD.md", "[x](gone.md)\n");
  fs.mkdirSync(path.join(tmp, "repos/app/.git"));
  expect(await warnings({})).toEqual([
    "app: house/STANDARD.md: link to `gone.md` points at nothing",
  ]);
  expect(await warnings({ tree: global })).toEqual([]);
});

it("renders ../<domain>/STANDARD.md as the skill, and another ../ link as its own URL", () => {
  execFileSync("git", ["init", "-q"], { cwd: tree });
  execFileSync("git", ["remote", "add", "origin", "git@github.com:acme/std.git"], { cwd: tree });
  put(
    "data/STANDARD.md",
    "See [comments](../comments/STANDARD.md#why), [old](comments.md) and [repos](../repos/).\n",
  );
  expect(generateSkills()["w9r-data-standard"]["SKILL.md"]).toContain(
    "See `w9r-comments-standard`, `w9r-comments-standard` and [repos](https://github.com/acme/std/tree/HEAD/repos).",
  );
});
