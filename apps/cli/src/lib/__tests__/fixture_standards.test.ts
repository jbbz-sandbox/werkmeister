/** SW-1629: `--config`'s `overrides.standards_dir` runs a fixture against an organization folder, read under the file flags' rules. */

import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { writeFixtureWrapper, writeTempHomeWrapper } from "werkmeister-core/temp_home";
import YAML from "yaml";

import { run } from "../../commands/fixture.js";
import { workspaceField } from "../fixture_field.js";
import { withStandards } from "../fixture_global_config.js";

const REPO = path.resolve(import.meta.dirname, "../../../../..");

let tmp: string;
let ws: string;
let org: string;

const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const standard = (name: string) =>
  `---\ndomain: ${name}\nuniversal: 1\napplies_to:\n  - "**/*"\nphase: [implement]\nsummary: ${name}\n---\n\n# ${name}\n`;

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fixture-org-")));
  ws = path.join(tmp, "ws");
  org = path.join(ws, "org");
  put(path.join(org, "house.md"), standard("house"));
  put(path.join(org, "dropped.md"), standard("dropped"));
  put(
    path.join(org, ".werkmeister/skills/our-skill/SKILL.md"),
    "---\nname: our-skill\n---\nours\n",
  );
  fs.cpSync(
    path.join(import.meta.dirname, "fixtures/workflows/review"),
    path.join(org, ".werkmeister/workflows/org-review"),
    { recursive: true },
  );
  put(path.join(tmp, "outside/house.md"), "outside");
  vi.stubEnv("WERKMEISTER_FIXTURE_WORKSPACE", ws);
});
afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const given = (standards_dir: string) => ({ config: { overrides: { standards_dir } } });

/** What `run()` prints first for a `--config` naming *dir*, which must exit 2. */
async function refusal(dir: string): Promise<string> {
  put(path.join(ws, "refused.yaml"), YAML.stringify(given(dir).config));
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await run(["--config", "refused.yaml", "--version"], null);
    expect(process.exitCode, dir).toBe(2);
    return String(error.mock.calls[0]?.[0]);
  } finally {
    error.mockRestore();
    process.exitCode = 0;
  }
}

describe("the folder overrides.standards_dir names", () => {
  it("is found under a worktree or the workspace, by a relative or an absolute path", () => {
    const wt = path.join(tmp, "wt");
    put(path.join(wt, "standards/a.md"), "a");
    expect(withStandards(given("org"), null).standards?.dir).toBe(org);
    expect(withStandards(given(org), null).standards?.dir).toBe(org);
    expect(withStandards(given("standards"), wt).standards?.dir).toBe(path.join(wt, "standards"));
  });

  it("is left to the fixture for a placeholder path, and with no overrides", () => {
    for (const opts of [given("{{repos_root}}/app"), { config: { budget: {} } }, {}])
      expect(withStandards(opts, null)).toBe(opts);
  });

  it("is refused outside, missing, a file, or a link out", async () => {
    fs.symlinkSync(path.join(tmp, "outside"), path.join(ws, "linked"));
    for (const dir of [
      path.join(tmp, "outside"),
      "../outside",
      "linked",
      "missing",
      "org/house.md",
    ])
      expect(await refusal(dir), dir).toMatch(
        /^--config overrides\.standards_dir: a folder under the worktree or the workspace; .* is not one/,
      );
    expect(await refusal("{{home}}/../../x")).toMatch(/is outside the fixture/);
  });

  it("names a link inside it that leads out", async () => {
    const dir = path.join(ws, "org-link");
    put(path.join(dir, "house.md"), standard("house"));
    fs.symlinkSync(path.join(tmp, "outside/house.md"), path.join(dir, "leak.md"));
    const { standards } = withStandards(given(dir), null);
    expect(standards?.keep(path.join(dir, "house.md"))).toBe(true);
    expect(() => standards?.keep(path.join(dir, "leak.md"))).toThrow(/leak\.md links to a file/);
  });

  it("gives up no secret and no node_modules", () => {
    const { standards } = withStandards(given(org), null);
    for (const rel of [".env", ".env.local", ".git"]) {
      const file = path.join(ws, "org-secret", rel);
      put(file, "secret");
      expect(standards?.keep(file), rel).toBe(false);
    }
    expect(standards?.keep(path.join(org, "node_modules"))).toBe(false);
    expect(standards?.keep(path.join(org, "house.md"))).toBe(true);
  });
});

it("--workspace-field takes a mapping for standards_override only", () => {
  expect(workspaceField("standards_override={ remove: [comments] }")).toEqual({
    standards_override: { remove: ["comments"] },
  });
  expect(workspaceField("task=fix: x")).toBeNull();
});

it("init in the fixture gets the organization's skill, work type and standards, less an overridden one", async () => {
  fs.symlinkSync(REPO, path.join(ws, "werkmeister"));
  writeTempHomeWrapper(ws);
  const wrapper = writeFixtureWrapper(ws);
  put(path.join(ws, "org.yaml"), YAML.stringify(given("org").config));
  put(
    path.join(ws, "services.yaml"),
    "services:\n  lib:\n    repo: app\n    type: library\n    path: packages/lib\n    archetype: org-lib\n" +
      "repos:\n  app:\n    services: [lib]\narchetypes:\n  org-lib:\n    test: 'true'\n    skills: [our-skill]\n",
  );
  const skill = ".claude/skills/our-skill/SKILL.md";
  const { stdout } = await promisify(execFile)(
    wrapper,
    [
      ...["--no-wait", "--config", "org.yaml", "--services", "services.yaml"],
      ...["--workspace-field", "context_strategy=icm", "--workspace-field", "work_type=org-review"],
      ...["--workspace-field", "standards_override={ remove: [dropped] }"],
      ...["--print", skill, "--print", "_shared/standards.md", "workspace", "init", "--no-build"],
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  expect(stdout).toMatch(/work_type "org-review": workflow from \S+\/standards\//);
  expect(stdout).toContain(`--- ${skill}\n---\nname: our-skill`);
  expect(stdout).toContain("| house | `<standards_dir>/house.md` |");
  expect(stdout).toContain("Not applicable to this workspace (do not load): dropped.");
}, 60_000);
