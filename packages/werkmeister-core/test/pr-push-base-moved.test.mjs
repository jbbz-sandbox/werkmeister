// SW-1782: `pr push` said nothing when main had changed code the branch relies on, so CI, which tests the PR merged
// with main, found it first.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { defaultDeps, openPrs, pushPrs } from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "maintenance.auto=false", ...args], { cwd, encoding: "utf8" }).trim();
const write = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const pkg = (name, dependencies = {}) => `${JSON.stringify({ name, dependencies })}\n`;

// app → lib → (dev) deep; other stands alone, and broken can't be parsed.
const MONOREPO = {
  // Git calls such a file binary and doesn't print it unless told to.
  ".gitattributes": "package.json -diff\n",
  "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
  "packages/app/package.json": pkg("@x/app", { "@x/lib": "workspace:*" }),
  "packages/lib/package.json": '{"name":"@x/lib","devDependencies":{"@x/deep":"workspace:*"}}\n',
  "packages/deep/package.json": pkg("@x/deep"),
  "packages/other/package.json": pkg("@x/other"),
  "packages/broken/package.json": "{\n",
};

/**
 * Pushes an amended PR commit to *file* after main gained a commit in each folder of *moved*. *plant* adds to the
 * amended commit.
 */
const pushAfter = (
  moved,
  check,
  { layout = MONOREPO, wrap = (deps) => deps, file = "packages/app/a.txt", plant = () => {} } = {},
) =>
  withFixtureWorkspace(
    async (fx) => {
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      const main = path.join(fx.root, "main-clone");
      git(fx.root, "clone", "-q", git(fx.repo, "remote", "get-url", "origin"), main);
      git(main, "config", "user.email", "m@m");
      git(main, "config", "user.name", "m");
      const onMain = (files, msg) => {
        for (const [rel, text] of Object.entries(files)) write(main, rel, text);
        git(main, "add", "-A");
        git(main, "commit", "-qm", msg);
        git(main, "push", "-q", "origin", "HEAD:main");
      };
      onMain(layout, "the packages");
      git(fx.repo, "fetch", "-q", "origin");
      git(fx.repo, "reset", "-q", "--hard", "origin/main");
      write(fx.repo, file, "1\n");
      git(fx.repo, "add", "-A");
      git(fx.repo, "commit", "-qm", "SW-1 the change");
      const open = await openPrs(fx.workspace, undefined, undefined, { wait: false });
      assert.equal(open.ok, true, open.lines.join("\n"));
      // The subject ends in an escape sequence that writes the clipboard.
      for (const p of moved)
        onMain({ [`packages/${p}/new.txt`]: "1\n" }, `main moves ${p}\x1b]52;c;eA==\x07`);
      write(fx.repo, file, "2\n");
      plant(fx);
      git(fx.repo, "commit", "-qa", "--amend", "--no-edit");
      const { ok, lines } = await pushPrs(fx.workspace, undefined, wrap(defaultDeps()));
      const text = lines.join("\n");
      assert.equal(ok, true, text);
      assert.match(text, /pushed /);
      assert.ok(!text.includes("\x1b") && !text.includes("\x07"), JSON.stringify(text));
      check(text, fx);
    },
    { gate: true, worktrees: true },
  );

test("pr push names the base's new commits in the branch's packages and what they depend on, and still pushes (SW-1782)", () =>
  pushAfter(["app", "deep", "other"], (text) => {
    assert.match(text, /main moves app/);
    assert.match(text, /main moves deep/);
    assert.doesNotMatch(text, /main moves other/);
  }));

test("pr push says nothing of the base when its new commits touch no such package (SW-1782)", () =>
  pushAfter(["other"], (text) => assert.doesNotMatch(text, /main moves|new commit/)));

test("pr push counts a root file of a monorepo for no package (SW-1782)", () =>
  pushAfter(["app", "other"], (text) => assert.doesNotMatch(text, /main moves|new commit/), {
    file: "README.md",
  }));

test("pr push's fetch runs nothing from a submodule the branch added (SW-1782)", () =>
  pushAfter(
    ["app"],
    (text, fx) => {
      assert.ok(!fs.existsSync(path.join(fx.root, "planted-ran")), "the planted command ran");
      assert.match(text, /main moves app/);
    },
    {
      plant: (fx) => {
        const script = path.join(fx.root, "planted.sh");
        const ran = path.join(fx.root, "planted-ran");
        fs.writeFileSync(script, `#!/bin/sh\necho ran >> '${ran}'\nexit 1\n`, { mode: 0o755 });
        const sub = path.join(fx.repo, "sub");
        fs.mkdirSync(sub);
        git(sub, "init", "-q");
        git(
          sub,
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@t",
          "commit",
          "-qm",
          "x",
          "--allow-empty",
        );
        git(sub, "remote", "add", "origin", "ssh://nowhere.invalid/x");
        git(sub, "config", "core.sshCommand", script);
        write(
          fx.repo,
          ".gitmodules",
          '[submodule "sub"]\n\tpath = sub\n\turl = ssh://nowhere.invalid/x\n\tfetchRecurseSubmodules = true\n',
        );
        git(fx.repo, "add", "sub", ".gitmodules");
      },
    },
  ));

test("pr push takes a repo with no inner package as one package (SW-1782)", () =>
  pushAfter(["other"], (text) => assert.match(text, /main moves other/), {
    layout: { "README.md": "one package\n" },
  }));

test("pr push takes a repo that declares no workspaces as one package, whatever package.json files it holds (SW-1782)", () =>
  pushAfter(["other"], (text) => assert.match(text, /main moves other/), {
    layout: {
      "package.json": pkg("one"),
      "pnpm-workspace.yaml": "onlyBuiltDependencies:\n  - esbuild\n",
      "test/fixtures/x/package.json": pkg("x"),
    },
  }));

test("pr push reads the workspaces a root package.json declares (SW-1782)", () => {
  const { "pnpm-workspace.yaml": _, ...layout } = MONOREPO;
  const root = JSON.stringify({ name: "root", workspaces: ["packages/*"] });
  return pushAfter(
    ["deep", "other"],
    (text) => {
      assert.match(text, /main moves deep/);
      assert.doesNotMatch(text, /main moves other/);
    },
    { layout: { ...layout, "package.json": `${root}\n` } },
  );
});

test("pr push says it can't tell when the base can't be fetched, and still pushes (SW-1782)", () => {
  const wrap = (real) => ({
    ...real,
    run: async (cmd, args, ...rest) =>
      args.includes("fetch")
        ? { code: 128, stdout: "", stderr: "fatal: no route to origin" }
        : real.run(cmd, args, ...rest),
  });
  return pushAfter(
    ["app"],
    (text) => assert.match(text, /can't tell whether origin\/main .*no route to origin/),
    { wrap },
  );
});
