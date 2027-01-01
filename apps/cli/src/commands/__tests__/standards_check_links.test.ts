/** SW-1667: links between standards resolve on disk, `standards check` fails on one that doesn't, and JIT skills render them. */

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
const configure = () =>
  fs.writeFileSync(
    path.join(tmp, "config.yaml"),
    `version: 1\npaths:\n  repos_root: ${tmp}/repos\noverrides:\n  standards_dir: ${tree}\n  services_yaml: ${tmp}/services.yaml\n`,
  );

/** The problems the check lists, once it has exited 1 on them, or passed with none. */
async function problems(args: Record<string, unknown>): Promise<string[]> {
  const exit = vi.spyOn(process, "exit").mockImplementation(((code: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
  const events: LogEvent[] = [];
  const outcome = await withReporter(
    { emit: (e) => events.push(e), passthrough: false },
    async () => run(args),
  ).then(
    () => "passed",
    (e: Error) => e.message,
  );
  exit.mockRestore();
  const found = events.flatMap((e) =>
    e.level === "info" && e.msg.startsWith("  - ") ? e.msg.slice(4) : [],
  );
  expect(events.filter((e) => e.level === "warn")).toEqual([]);
  expect(outcome).toBe(found.length ? "exit 1" : "passed");
  return found;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "std-check-links-"));
  tree = path.join(tmp, "tree");
  fs.mkdirSync(path.join(tmp, "repos"));
  configure();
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

it("names the file and target of a broken link, and exits 1 on that alone", async () => {
  put("data/STANDARD.md", "[ok](../comments/STANDARD.md) [ok](../repos/) [old](comments.md)\n");
  expect(await problems({ tree })).toEqual([
    "data/STANDARD.md: link to `comments.md` points at nothing",
  ]);
});

it("checks a reference from its own folder and a link's file without its anchor", async () => {
  put("data/STANDARD.md", "[a](references/a.md)\n");
  put("data/references/a.md", "[b](../STANDARD.md#x) [c](gone.md#x)\n");
  expect(await problems({ tree })).toEqual([
    "data/references/a.md: link to `gone.md#x` points at nothing",
  ]);
});

it("names a link that no path lookup can follow: through a file, or too long a name", async () => {
  const long = "x".repeat(300);
  put("data/STANDARD.md", `[a](../comments/STANDARD.md/rules) [b](${long})\n`);
  expect(await problems({ tree })).toEqual([
    "data/STANDARD.md: link to `../comments/STANDARD.md/rules` points at nothing",
    `data/STANDARD.md: link to \`${long}\` points at nothing`,
  ]);
});

it("leaves URLs, anchors, and links in code or HTML comments alone", async () => {
  put(
    "data/STANDARD.md",
    "[a](https://x.dev/y.md) [b](mailto:a@b.dev) [c](#rules) [h](//x.dev/y.md) `[d](d.md)`\n\n```md\n[e](e.md)\n```\n\n<!-- [f](f.md) -->\n",
  );
  expect(await problems({ tree })).toEqual([]);
});

it("reads a link as GitHub does: URL-encoded, from the repo root with a leading /, with a query, by reference", async () => {
  execFileSync("git", ["init", "-q"], { cwd: tmp });
  put("data/my file.md", "# notes\n");
  put("data/100%.md", "# notes\n");
  put(
    "data/STANDARD.md",
    "[a](my%20file.md) [b](/tree/repos/app.md) [c](my%20file.md?plain=1#x) [d](100%.md)\n" +
      "[e](no%20file.md) [f](/repos/app.md) ![g](gone.png) [h](gödel.md) [i][i] Old.[^1]\n\n" +
      "[i]: gone.md\n[^1]: Deprecated\n",
  );
  expect(await problems({ tree })).toEqual([
    "data/STANDARD.md: link to `no%20file.md` points at nothing",
    "data/STANDARD.md: link to `/repos/app.md` points at nothing",
    "data/STANDARD.md: link to `gone.png` points at nothing",
    "data/STANDARD.md: link to `gödel.md` points at nothing",
    "data/STANDARD.md: link to `gone.md` points at nothing",
  ]);
});

it.each([
  ["wraps", "Run `werkmeister\nstandards` and see [x](gone.md) or `z`.\n"],
  ["quotes a backtick", "- Use `` ` `` marks.\n- See [x](gone.md).\n- Run `z`.\n"],
  ["is never closed", "- A stray ` mark.\n- See [x](gone.md).\n- Run `z`.\n"],
  ["is a block on a list bullet", "- ```sh\n  z\n  ```\n\nSee [x](gone.md).\n\n```sh\nz\n```\n"],
  ["starts with an escaped backtick", "A \\` mark, see [x](gone.md) or `z`.\n"],
  ["is open before a heading", "A stray ` mark.\n# See [x](gone.md)\nRun `z`.\n"],
  ["is open before a table row", "| a |\n|---|\n| stray ` |\n| [x](gone.md) |\n| `z` |\n"],
  ["is open before a blank quote line", "> A stray ` mark.\n>\n> See [x](gone.md) or `z`.\n"],
  ["is open before a 2) item", "1) A stray ` mark.\n2) See [x](gone.md).\n3) Run `z`.\n"],
])("sees a broken link after code that %s", async (_, body) => {
  put("data/STANDARD.md", body);
  expect(await problems({ tree })).toEqual([
    "data/STANDARD.md: link to `gone.md` points at nothing",
  ]);
});

it.each([
  ["a paragraph", "Old.[^1]\n\n[^1]: Deprecated\n"],
  ["a quote", "Old.[^1]\n\n> [^1]: Deprecated\n"],
  ["a list item", "Old.[^1]\n\n- [^1]: Deprecated\n"],
  ["a quote in a 2) item", "Old.[^1]\n\n2) > [^1]: Deprecated\n"],
])(
  "does not read a footnote in %s as a link, and still reads the links in one",
  async (_, body) => {
    put("data/STANDARD.md", body);
    expect(await problems({ tree })).toEqual([]);
    put("data/STANDARD.md", body.replace("Deprecated", "See [x](gone.md)"));
    expect(await problems({ tree })).toEqual([
      "data/STANDARD.md: link to `gone.md` points at nothing",
    ]);
  },
);

it("sees a broken link whose text looks like a footnote", async () => {
  put("data/STANDARD.md", "[see [^1]: x](gone.md)\n");
  expect(await problems({ tree })).toEqual([
    "data/STANDARD.md: link to `gone.md` points at nothing",
  ]);
});

it("leaves text between HTML tags alone, as GitHub does, up to the next blank line", async () => {
  put(
    "data/STANDARD.md",
    "<pre>\n[a](a.md)\n</pre>\n\n<div>\n[b](b.md)\n</div>\n\n<div>\n\n[x](gone.md)\n\n</div>\n",
  );
  expect(await problems({ tree })).toEqual([
    "data/STANDARD.md: link to `gone.md` points at nothing",
  ]);
});

it("reports a link that leaves the repo even when its target exists, but not one that leaves only the tree", async () => {
  tree = path.join(tmp, "org/docs/standards");
  const out = ["../../../../services.yaml", "%2e%2e/../../../services.yaml", "/../services.yaml"];
  put("data/STANDARD.md", `[in](../../guide.md) ${out.map((to) => `[out](${to})`).join(" ")}\n`);
  fs.writeFileSync(path.join(tmp, "org/docs/guide.md"), "# guide\n");
  execFileSync("git", ["init", "-q"], { cwd: path.join(tmp, "org") });
  const leaves = out.map(
    (to) => `data/STANDARD.md: link to \`${to}\` leaves the repo; use a full URL`,
  );
  expect(await problems({ tree })).toEqual(leaves);
  fs.symlinkSync(tree, path.join(tmp, "linked"));
  expect(await problems({ tree: path.join(tmp, "linked") })).toEqual(leaves);
});

it("says the same of a link through a symlink whether or not its target exists", async () => {
  put("data/STANDARD.md", "[a](../esc/services.yaml) [b](../esc/none.yaml)\n");
  fs.symlinkSync(tmp, path.join(tree, "esc"));
  expect(await problems({ tree })).toEqual([]);
});

it("without --tree, checks a repo's own standards too and names the repo", async () => {
  const global = tree;
  tree = path.join(tmp, "repos/app/.werkmeister/standards");
  put("house/STANDARD.md", "[x](gone.md)\n");
  fs.mkdirSync(path.join(tmp, "repos/app/.git"));
  expect(await problems({})).toEqual([
    "app: house/STANDARD.md: link to `gone.md` points at nothing",
  ]);
  expect(await problems({ tree: global })).toEqual([]);
});

it("renders a link to a standard as its skill, and any other relative link as its own URL", () => {
  const repo = path.join(tmp, "std");
  tree = path.join(repo, "docs");
  configure();
  put("comments/STANDARD.md", "# Comments\n");
  execFileSync("git", ["init", "-q"], { cwd: repo });
  execFileSync("git", ["remote", "add", "origin", "git@github.com:acme/std.git"], { cwd: repo });
  const url = "https://github.com/acme/std";
  const skill = "`w9r-comments-standard`";
  const links = [
    ["[a](../comments/STANDARD.md#why)", skill],
    ["[a](comments.md)", skill],
    ["[a](/docs/comments/STANDARD.md)", skill],
    ["[a](../repos/)", `[a](${url}/tree/HEAD/docs/repos)`],
    ["[a](notes.md#x)", `[a](${url}/blob/HEAD/docs/data/notes.md#x)`],
    ["[a](/guide.md)", `[a](${url}/blob/HEAD/guide.md)`],
    ["[a](#rules)", "[a](#rules)"],
    ["[a](mailto:a@b.dev)", "[a](mailto:a@b.dev)"],
    ["[a](references/a.md)", "[a](references/a.md)"],
  ];
  put("data/STANDARD.md", links.map(([from]) => from).join("\n"));
  expect(generateSkills()["w9r-data-standard"]["SKILL.md"]).toContain(
    links.map(([, to]) => to).join("\n"),
  );
});
