/** SW-1516: `werkmeister standards edit` and `standards pr`: what each prints, and when it refuses. The git and gh work is core's standards-pr.test.mjs. */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withReporter } from "werkmeister-core/reporter";
import { openStandardsEdit, publishStandardsEdit } from "werkmeister-core/standards_pr";
import { run } from "../standards.js";

vi.mock("werkmeister-core/standards_pr", () => ({
  openStandardsEdit: vi.fn(),
  publishStandardsEdit: vi.fn(),
}));

let ws: string;
let out: string[];

async function call(args: Record<string, unknown>): Promise<string[]> {
  const msgs: string[] = [];
  const emit = (e: object) => msgs.push("msg" in e ? String(e.msg) : "");
  await withReporter({ emit, passthrough: false }, () => run(args)).catch((e: Error) =>
    msgs.push(e.message),
  );
  return msgs;
}

beforeEach(() => {
  ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "std-edit-")));
  fs.mkdirSync(path.join(ws, ".werkmeister"));
  fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "work_type: feature\n");
  vi.stubEnv("WERKMEISTER_CONFIG_FILE", path.join(ws, "config.yaml"));
  vi.spyOn(process, "cwd").mockReturnValue(ws);
  vi.spyOn(process, "exit").mockImplementation(((code: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
  out = [];
  vi.spyOn(console, "log").mockImplementation((s: string) => {
    out.push(s);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(ws, { recursive: true, force: true });
});

it("edit prints only the folder to edit", async () => {
  vi.mocked(openStandardsEdit).mockResolvedValue({
    dir: "/w",
    tree: "/w/docs",
    branch: "me/demo",
    opened: true,
  });
  expect(await call({ action: "edit" })).toEqual([]);
  expect(out).toEqual(["/w/docs"]);
  expect(openStandardsEdit).toHaveBeenCalledWith(ws);
});

it("edit exits 1 when there is no repo to open a PR on", async () => {
  vi.mocked(openStandardsEdit).mockResolvedValue(null);
  const msgs = await call({ action: "edit" });
  expect(msgs[0]).toMatch(/no repo to open a PR on/);
  expect(msgs).toContain("exit 1");
  expect(out).toEqual([]);
});

it("pr passes the title and body on, prints the URL and says when it is a draft", async () => {
  vi.mocked(publishStandardsEdit).mockResolvedValue({
    url: "https://example.test/pr/1",
    branch: "me/demo",
    draft: true,
  });
  const msgs = await call({ action: "pr", title: "A rule", body: "Why" });
  expect(publishStandardsEdit).toHaveBeenCalledWith(ws, { title: "A rule", body: "Why" });
  expect(out).toEqual(["https://example.test/pr/1"]);
  expect(msgs).toEqual([expect.stringMatching(/is a draft/)]);
});

it("pr needs a title, and a failure exits 1 with its message", async () => {
  expect(await call({ action: "pr" })).toEqual([expect.stringMatching(/--title/), "exit 1"]);
  expect(publishStandardsEdit).not.toHaveBeenCalled();
  vi.mocked(publishStandardsEdit).mockRejectedValue(new Error("push failed"));
  const msgs = await call({ action: "pr", title: "A rule" });
  expect(msgs[0]).toBe("push failed");
  expect(msgs).toContain("exit 1");
});

it("an autonomous workspace's check and match read no folder outside it, by a link either", async () => {
  const other = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "std-other-")));
  const demo = "---\ndomain: demo\nsummary: SECRET\napplies_to: ['**/*.ts']\n---\n\n# Demo\n";
  fs.writeFileSync(path.join(other, "demo.md"), demo);
  fs.mkdirSync(path.join(ws, "tree"));
  fs.writeFileSync(path.join(ws, "tree", "demo.md"), demo);
  fs.symlinkSync(other, path.join(ws, "link"));
  const yml = path.join(ws, ".werkmeister", "workspace.yml");
  try {
    fs.writeFileSync(yml, "work_type: feature\nautonomous: true\n");
    for (const action of ["check", "match"])
      for (const tree of [other, path.join(ws, "link"), path.join(ws, "..")])
        expect(await call({ action, tree }), `${action} ${tree}`).toEqual([
          expect.stringMatching(/--tree must be a folder inside the workspace/),
          "exit 1",
        ]);
    const repo = await call({ action: "match", tree: path.join(ws, "tree"), repo: other });
    expect(repo[0]).toMatch(/--repo must be a folder inside the workspace/);
    expect(out).toEqual([]);

    await call({ action: "match", tree: path.join(ws, "tree") });
    expect(out.join()).toContain("SECRET");
    out = [];

    // SW-1698: `check` reads the tree's projects.yaml, and names its keys.
    fs.writeFileSync(path.join(other, "projects.yaml"), "projects: { a: { api_token: x } }\n");
    fs.symlinkSync(other, path.join(ws, "tree", ".werkmeister"));
    for (const action of ["check", "match"])
      expect(await call({ action, tree: path.join(ws, "tree") }), action).toEqual([
        expect.stringMatching(/holds a symlink, which could lead out of the workspace/),
        "exit 1",
      ]);
    expect(out).toEqual([]);
    fs.writeFileSync(yml, "work_type: feature\n");
    await call({ action: "match", tree: other });
    expect(out.join()).toContain("SECRET");
  } finally {
    fs.rmSync(other, { recursive: true, force: true });
  }
});

it("both refuse outside a workspace", async () => {
  vi.mocked(process.cwd).mockReturnValue(os.tmpdir());
  expect((await call({ action: "edit" }))[0]).toMatch(/Not inside a workspace/);
  expect(openStandardsEdit).not.toHaveBeenCalled();
});
